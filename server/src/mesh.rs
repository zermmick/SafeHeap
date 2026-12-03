//! Anchor-free mesh positioning.
//!
//! The hub prints one JSON line per neighbour round and the USB bridge forwards
//! it to `POST /api/mesh-round`. There are no lattice slots in this contract:
//! every node is placed from the radio distances the round reported, with the
//! hub pinned at the origin. A node that hears nobody is reported with the
//! same uncertainty fields as the rest, so the dashboard can draw a halo
//! instead of pretending it is a crisp fix.
//!
//! Distances use the usual log-distance path-loss model. Wet biomass inflates
//! the apparent distance, so the solver deliberately keeps the *worst* of two
//! directional reports for a pair and the caller can average several rounds.

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// One hub round, exactly as the bridge forwards it.
///
/// Both shapes in the briefs are accepted:
/// * `{ "node_id": "SH-01", "neighbors": [{ "label": "SH-02", "rssi": -61 }] }`
/// * `{ "neighbors": [{ "a": "SH-01", "b": "SH-02", "rssi": -61 }] }`
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeshRoundRequest {
    #[serde(default, alias = "hub_id")]
    pub hub_id: Option<String>,
    #[serde(default, alias = "node_id")]
    pub node_id: Option<String>,
    #[serde(default, alias = "links")]
    pub neighbors: Vec<Value>,
    #[serde(default)]
    pub round: Option<u64>,
    /// More rounds from the same POST. Each entry is a link array or an object
    /// carrying `neighbors`/`links`; RSSI is averaged per pair so one
    /// fast-fading packet cannot drag a sphere across the yard.
    #[serde(default)]
    pub rounds: Vec<Value>,
    /// The last fix per node (`[x, y, z]` or `{x, z}`) in the frame the caller
    /// was shown, i.e. already mirrored when `mirror` was set. Nodes whose
    /// links still agree with it are pinned, so a rake only re-solves movers.
    #[serde(default)]
    pub previous: BTreeMap<String, Value>,
    /// Dry-round coordinates used as the fixed geometry for the wet-pocket
    /// residual. Without a baseline a solve stretches to absorb the extra
    /// loss, so tomography is only reported when this is supplied.
    #[serde(default)]
    pub baseline: BTreeMap<String, Value>,
    /// One-click handedness: mirror the solved cloud through the x/z plane.
    /// Distance-only radio data cannot distinguish a heap from its mirror.
    #[serde(default)]
    pub mirror: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeshNeighbor {
    pub label: String,
    pub rssi: f64,
    pub bore: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeshNode {
    pub label: String,
    /// Scene metres: +x east, +y up, +z north. The hub is `[0, 0, 0]`.
    pub position: [f64; 3],
    pub x: f64,
    pub y: f64,
    pub z: f64,
    /// Metres from the hub.
    pub distance_m: f64,
    pub neighbors: Vec<MeshNeighbor>,
    /// Mean absolute residual of this node's links, in metres.
    pub fix_error_m: f64,
    /// 0..1; low values mean "draw a halo, not a dot".
    pub fix_confidence: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeshSolution {
    pub positions: Vec<MeshNode>,
    /// RMS residual over every link in the round, under the name the
    /// positioning brief uses.
    pub localization_error_m: f64,
    pub node_count: usize,
    pub link_count: usize,
    pub round: Option<u64>,
    /// How many round bodies were averaged into the link matrix.
    pub rounds: usize,
    /// True when a previous fix pinned the stationary majority.
    pub delta_solve: bool,
    /// Nodes a delta solve re-solved because their links disagreed with the
    /// previous fix; empty after a cold solve, which re-solved everything.
    pub moved: Vec<String>,
    pub mirror: bool,
    /// Coarse RF residual heat map, empty until a dry baseline is supplied.
    pub wet_pockets: Vec<WetPocket>,
    pub tomography: bool,
}

/// One coarse cell of the wet-pocket residual map. `wetness` is relative
/// excess path loss (0..1), not a moisture percentage.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WetPocket {
    pub x: f64,
    pub z: f64,
    pub wetness: f64,
    pub links: usize,
}

#[derive(Clone, Debug)]
struct Link {
    a: String,
    b: String,
    rssi: f64,
    bore: bool,
}

impl Link {
    fn distance_m(&self) -> f64 {
        distance_for_rssi(self.rssi)
    }

    fn key(&self) -> (String, String) {
        if self.a <= self.b {
            (self.a.clone(), self.b.clone())
        } else {
            (self.b.clone(), self.a.clone())
        }
    }
}

/// Solve one round, or explain why the payload cannot be placed.
pub fn solve(request: &MeshRoundRequest) -> Result<MeshSolution, String> {
    let hub = request
        .hub_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("HUB")
        .to_string();
    let (links, rounds_used) = parse_links(request, &hub);
    if links.is_empty() {
        return Err("a mesh round needs at least one neighbour RSSI reading".into());
    }
    // Every endpoint is a node except the pinned hub. `parse_links` already
    // returns the links in pair order.
    let mut labels: Vec<String> = Vec::new();
    for link in &links {
        for label in [&link.a, &link.b] {
            if label != &hub && !labels.iter().any(|known| known == label) {
                labels.push(label.clone());
            }
        }
    }
    if labels.is_empty() {
        return Err("a mesh round needs at least one sphere besides the hub".into());
    }
    labels.sort();

    let mut index: HashMap<&str, usize> = HashMap::new();
    for (position, label) in labels.iter().enumerate() {
        index.insert(label.as_str(), position);
    }
    // The hub is the frame: pinned at the origin, every hub link is an
    // absolute distance and the graph has no translation freedom.
    let cold = initial_positions(&labels, &links, &hub);
    let mut points = cold.clone();
    // `previous` was reported in the displayed frame; map it back into the
    // solve frame so the mirror flip below lands it where the caller saw it.
    let mut previous = previous_points(&request.previous, &hub);
    if request.mirror {
        for point in previous.values_mut() {
            point[1] = -point[1];
        }
    }
    let mut pinned = vec![false; labels.len()];
    let mut delta_solve = false;
    let mut movers: Vec<String> = Vec::new();
    if !previous.is_empty() {
        for (position, label) in labels.iter().enumerate() {
            if let Some(point) = previous.get(label) {
                points[position] = *point;
            }
        }
        movers = moved_labels(&labels, &links, &index, &points, &previous);
        // A pinned delta solve is only valid while the movers are a minority.
        // Above 40 % the heap was re-tossed and a cold solve is the honest fix.
        if movers.len() * 10 <= labels.len() * 4 {
            delta_solve = true;
            for (position, label) in labels.iter().enumerate() {
                pinned[position] = !movers.iter().any(|mover| mover == label);
                if !pinned[position] && previous.get(label).is_none() {
                    points[position] = cold[position];
                }
            }
        }
    }

    // Gradient descent on the stress between measured and placed distances.
    for iteration in 0..4_000 {
        let mut gradient = vec![[0.0_f64; 2]; points.len()];
        for link in &links {
            accumulate(link, &index, &points, &mut gradient);
        }
        let learning_rate = 0.03 / (1.0 + iteration as f64 / 1_500.0);
        for (position, point) in points.iter_mut().enumerate() {
            if pinned[position] {
                continue;
            }
            point[0] -= learning_rate * gradient[position][0];
            point[1] -= learning_rate * gradient[position][1];
        }
    }

    // Never re-rotate a pinned delta solve: its frame came from the previous
    // fix, which is already aligned to the yard.
    if !delta_solve {
        fix_frame(&mut points);
    }
    if request.mirror {
        for point in points.iter_mut() {
            point[1] = -point[1];
        }
    }

    let mut fix_errors = vec![0.0_f64; labels.len()];
    let mut squared_error = 0.0;
    let mut measured_links = 0usize;
    for (position, label) in labels.iter().enumerate() {
        let mut total = 0.0;
        let mut count = 0usize;
        for link in &links {
            let other = if &link.a == label {
                link.b.as_str()
            } else if &link.b == label {
                link.a.as_str()
            } else {
                continue;
            };
            let distance = match index.get(other) {
                Some(other_position) => distance_between(points[position], points[*other_position]),
                // Anything outside `labels` is the hub, pinned at the origin.
                None => norm(points[position]),
            };
            let error = (distance - link.distance_m()).abs();
            total += error;
            count += 1;
            squared_error += error * error;
            measured_links += 1;
        }
        if count > 0 {
            fix_errors[position] = total / count as f64;
        }
    }
    let localization_error_m = if measured_links == 0 {
        0.0
    } else {
        (squared_error / measured_links as f64).sqrt()
    };

    // Only a delta solve re-solves a subset; a cold solve re-solved everything.
    let moved = if delta_solve { movers } else { Vec::new() };

    let wet_pockets = if request.baseline.is_empty() {
        Vec::new()
    } else {
        let baseline = previous_points(&request.baseline, &hub);
        wet_pockets(&links, &baseline, &hub)
    };

    let mut positions = Vec::with_capacity(labels.len());
    for (position, label) in labels.iter().enumerate() {
        let neighbours = links
            .iter()
            .filter_map(|link| {
                if &link.a == label {
                    Some(MeshNeighbor {
                        label: link.b.clone(),
                        rssi: link.rssi,
                        bore: link.bore,
                    })
                } else if &link.b == label {
                    Some(MeshNeighbor {
                        label: link.a.clone(),
                        rssi: link.rssi,
                        bore: link.bore,
                    })
                } else {
                    None
                }
            })
            .collect::<Vec<_>>();
        let fix_error_m = fix_errors[position];
        let confidence = confidence(neighbours.len(), fix_error_m);
        positions.push(MeshNode {
            label: label.clone(),
            position: [points[position][0], 0.0, points[position][1]],
            x: points[position][0],
            y: 0.0,
            z: points[position][1],
            distance_m: norm(points[position]),
            neighbors: neighbours,
            fix_error_m,
            fix_confidence: confidence,
        });
    }

    Ok(MeshSolution {
        node_count: positions.len(),
        positions,
        localization_error_m,
        link_count: links.len(),
        round: request.round,
        rounds: rounds_used.max(1),
        delta_solve,
        moved,
        mirror: request.mirror,
        tomography: !request.baseline.is_empty(),
        wet_pockets,
    })
}

fn confidence(neighbour_count: usize, residual_m: f64) -> f64 {
    let connect = neighbour_count as f64 / (neighbour_count as f64 + 2.0);
    let error = 1.0 / (1.0 + residual_m / 0.5);
    (connect * error).clamp(0.0, 1.0)
}

fn parse_links(request: &MeshRoundRequest, hub: &str) -> (Vec<Link>, usize) {
    let mut sets: Vec<(Option<String>, Vec<Value>)> = Vec::new();
    if !request.neighbors.is_empty() {
        sets.push((request.node_id.clone(), request.neighbors.clone()));
    }
    for round in &request.rounds {
        match round {
            Value::Array(items) => sets.push((request.node_id.clone(), items.clone())),
            Value::Object(object) => {
                let reporter =
                    text(object, &["node_id", "nodeId"]).or_else(|| request.node_id.clone());
                let items = object
                    .get("neighbors")
                    .or_else(|| object.get("links"))
                    .and_then(Value::as_array)
                    .cloned();
                if let Some(items) = items {
                    sets.push((reporter, items));
                }
            }
            _ => {}
        }
    }

    // Each round contributes one worst-direction reading per pair; the rounds
    // are then averaged, so one fast-fading packet cannot move a sphere.
    let mut totals: BTreeMap<(String, String), (f64, usize, bool)> = BTreeMap::new();
    let mut rounds_used = 0;
    for (reporter, items) in sets {
        let links = parse_link_set(&items, reporter.as_deref(), hub);
        if links.is_empty() {
            continue;
        }
        rounds_used += 1;
        for (key, link) in links {
            totals
                .entry(key)
                .and_modify(|(sum, count, bore)| {
                    *sum += link.rssi;
                    *count += 1;
                    *bore |= link.bore;
                })
                .or_insert((link.rssi, 1, link.bore));
        }
    }

    let links = totals
        .into_iter()
        .map(|((a, b), (sum, count, bore))| Link {
            a,
            b,
            rssi: sum / count as f64,
            bore,
        })
        .collect();
    (links, rounds_used)
}

/// One round's links, worst direction per pair. Both brief shapes are accepted:
/// `{a, b, rssi}` and a reporter object with a `neighbors` array.
fn parse_link_set(
    items: &[Value],
    reporter: Option<&str>,
    hub: &str,
) -> BTreeMap<(String, String), Link> {
    let mut links: BTreeMap<(String, String), Link> = BTreeMap::new();
    for item in items {
        let Some(object) = item.as_object() else {
            continue;
        };
        // A per-node report bundles that node's neighbours under `neighbors`.
        if let Some(neighbours) = object.get("neighbors").and_then(Value::as_array) {
            let reporter = text(object, &["node_id", "nodeId", "node", "label", "id"])
                .or_else(|| reporter.map(str::to_string))
                .unwrap_or_else(|| hub.to_string());
            for neighbour in neighbours {
                let Some(neighbour) = neighbour.as_object() else {
                    continue;
                };
                let label = text(
                    neighbour,
                    &[
                        "label",
                        "node",
                        "node_id",
                        "nodeId",
                        "neighbour",
                        "neighbor",
                        "id",
                    ],
                );
                let rssi = number(
                    neighbour,
                    &[
                        "rssi",
                        "rssiMean",
                        "rssi_mean",
                        "rssiMax",
                        "rssi_max",
                        "hub_rssi",
                    ],
                );
                if let (Some(label), Some(rssi)) = (label, rssi) {
                    insert_link(&mut links, &reporter, &label, rssi, false);
                }
            }
            continue;
        }

        let a = text(
            object,
            &[
                "a", "from", "source", "tx", "reporter", "node_id", "nodeId", "node",
            ],
        );
        let b = text(
            object,
            &["b", "to", "target", "rx", "neighbor", "neighbour", "label"],
        );
        let rssi = number(
            object,
            &[
                "rssi",
                "rssiMean",
                "rssi_mean",
                "rssiMax",
                "rssi_max",
                "hub_rssi",
            ],
        );
        let bore = object.get("bore").and_then(Value::as_bool).unwrap_or(false);
        match (a, b, rssi) {
            (Some(a), Some(b), Some(rssi)) => insert_link(&mut links, &a, &b, rssi, bore),
            // A bare neighbour entry inherits the request's reporter.
            (None, Some(b), Some(rssi)) => {
                let a = reporter
                    .map(str::to_string)
                    .unwrap_or_else(|| hub.to_string());
                insert_link(&mut links, &a, &b, rssi, bore);
            }
            (Some(a), None, Some(rssi)) => insert_link(&mut links, &a, hub, rssi, bore),
            _ => {}
        }
    }
    links
}

fn insert_link(
    links: &mut BTreeMap<(String, String), Link>,
    a: &str,
    b: &str,
    rssi: f64,
    bore: bool,
) {
    let a = a.trim();
    let b = b.trim();
    if a.is_empty() || b.is_empty() || a == b {
        return;
    }
    if !rssi.is_finite() {
        return;
    }
    let mut link = Link {
        a: a.to_string(),
        b: b.to_string(),
        rssi,
        bore,
    };
    let key = link.key();
    match links.get_mut(&key) {
        Some(existing) => {
            // The brief says take the worst direction: the weakest RSSI is the
            // most conservative distance when wet biomass attenuates one side.
            if link.rssi < existing.rssi {
                existing.rssi = link.rssi;
            }
            existing.bore |= link.bore;
        }
        None => {
            link.a = key.0.clone();
            link.b = key.1.clone();
            links.insert(key, link);
        }
    }
}

fn text(object: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<String> {
    for key in keys {
        let Some(value) = object.get(*key) else {
            continue;
        };
        if let Some(text) = value.as_str() {
            let text = text.trim();
            if !text.is_empty() {
                return Some(text.to_string());
            }
        }
        if let Some(number) = value.as_u64() {
            return Some(number.to_string());
        }
        if let Some(number) = value.as_i64() {
            return Some(number.to_string());
        }
    }
    None
}

fn number(object: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<f64> {
    for key in keys {
        let Some(value) = object.get(*key) else {
            continue;
        };
        if let Some(number) = value.as_f64() {
            return Some(number);
        }
        if let Some(text) = value.as_str() {
            if let Ok(number) = text.trim().parse::<f64>() {
                return Some(number);
            }
        }
    }
    None
}

/// Read a previous fix or a dry baseline. A scene point is `[x, y, z]` in the
/// API's wire shape or `{x, z}` in a hand-written round; `y` is up, so the
/// solver's ground plane is x/z.
fn previous_points(values: &BTreeMap<String, Value>, hub: &str) -> BTreeMap<String, [f64; 2]> {
    let mut points = BTreeMap::new();
    for (label, value) in values {
        let label = label.trim();
        if label.is_empty() || label == hub {
            continue;
        }
        let point = if let Some(array) = value.as_array() {
            match (
                array.first().and_then(Value::as_f64),
                array.get(2).and_then(Value::as_f64),
            ) {
                (Some(x), Some(z)) => Some([x, z]),
                _ => None,
            }
        } else {
            value.as_object().and_then(|object| {
                Some([
                    number(object, &["x", "east"])?,
                    number(object, &["z", "north", "y"])?,
                ])
            })
        };
        if let Some(point) = point {
            if point[0].is_finite() && point[1].is_finite() {
                points.insert(label.to_string(), point);
            }
        }
    }
    points
}

/// A node moved if its links no longer agree with the position it had last
/// round. New nodes always move.
fn moved_labels(
    labels: &[String],
    links: &[Link],
    index: &HashMap<&str, usize>,
    points: &[[f64; 2]],
    previous: &BTreeMap<String, [f64; 2]>,
) -> Vec<String> {
    labels
        .iter()
        .filter(|label| {
            let Some(old) = previous.get(*label) else {
                return true;
            };
            let mut total = 0.0;
            let mut count = 0usize;
            for link in links {
                let other = if &link.a == *label {
                    link.b.as_str()
                } else if &link.b == *label {
                    link.a.as_str()
                } else {
                    continue;
                };
                let distance = match index.get(other) {
                    Some(other_position) => distance_between(*old, points[*other_position]),
                    // The hub is the only endpoint outside `labels`.
                    None => norm(*old),
                };
                total += (distance - link.distance_m()).abs();
                count += 1;
            }
            total / count as f64 > 0.6
        })
        .cloned()
        .collect()
}

/// Back-project each link's excess path loss onto a coarse x/z grid. The dry
/// baseline pins the geometry, so a wet pocket cannot be hidden by stretching
/// the coordinates. This is a relative RF residual map, not a moisture value.
fn wet_pockets(links: &[Link], baseline: &BTreeMap<String, [f64; 2]>, hub: &str) -> Vec<WetPocket> {
    let mut points = baseline.clone();
    points.entry(hub.to_string()).or_insert([0.0, 0.0]);
    if points.len() < 2 {
        return Vec::new();
    }

    let min_x = points
        .values()
        .map(|point| point[0])
        .fold(f64::INFINITY, f64::min)
        - 0.5;
    let max_x = points
        .values()
        .map(|point| point[0])
        .fold(f64::NEG_INFINITY, f64::max)
        + 0.5;
    let min_z = points
        .values()
        .map(|point| point[1])
        .fold(f64::INFINITY, f64::min)
        - 0.5;
    let max_z = points
        .values()
        .map(|point| point[1])
        .fold(f64::NEG_INFINITY, f64::max)
        + 0.5;
    // The brief's 1 m x 1 m cells, capped so a bad coordinate cannot allocate
    // an unbounded grid.
    let columns = ((max_x - min_x).ceil() as usize).clamp(1, 8);
    let rows = ((max_z - min_z).ceil() as usize).clamp(1, 8);
    let cell_x = (max_x - min_x) / columns as f64;
    let cell_z = (max_z - min_z) / rows as f64;
    if !cell_x.is_finite() || !cell_z.is_finite() || cell_x <= 0.0 || cell_z <= 0.0 {
        return Vec::new();
    }

    // Each row is one link: the cells its path crosses and the extra distance
    // the RSSI implies over the baseline geometry.
    let mut observed: Vec<(Vec<(usize, f64)>, f64)> = Vec::new();
    for link in links {
        let (Some(a), Some(b)) = (points.get(&link.a), points.get(&link.b)) else {
            continue;
        };
        let geometric = distance_between(*a, *b);
        if geometric < 1e-3 {
            continue;
        }
        let residual = link.distance_m() - geometric;
        if residual < 0.15 || !residual.is_finite() {
            continue;
        }
        let steps = (geometric / 0.05).ceil().max(1.0) as usize;
        let step_length = geometric / steps as f64;
        let mut cells: BTreeMap<usize, f64> = BTreeMap::new();
        for step in 0..=steps {
            let t = step as f64 / steps as f64;
            let x = a[0] + (b[0] - a[0]) * t;
            let z = a[1] + (b[1] - a[1]) * t;
            let column =
                (((x - min_x) / cell_x).floor() as isize).clamp(0, columns as isize - 1) as usize;
            let row =
                (((z - min_z) / cell_z).floor() as isize).clamp(0, rows as isize - 1) as usize;
            *cells.entry(row * columns + column).or_default() += step_length;
        }
        observed.push((cells.into_iter().collect(), residual));
    }
    if observed.is_empty() {
        return Vec::new();
    }

    // Tikhonov least squares, as the manual specifies: (A'A + lambda I) w =
    // A'r, one row per link and one column per cell. The grid is at most
    // 8 x 8, so a dense pivoted solve is exact, deterministic and short.
    let unknowns = columns * rows;
    let mut normal = vec![vec![0.0_f64; unknowns + 1]; unknowns];
    for (cells, residual) in &observed {
        for (left, left_length) in cells {
            normal[*left][unknowns] += left_length * residual;
            for (right, right_length) in cells {
                normal[*left][*right] += left_length * right_length;
            }
        }
    }
    // 0.2 m^2 of ridge keeps cells no link crosses at zero without flattening
    // a real pocket at these metre-scale path lengths.
    for (cell, row) in normal.iter_mut().enumerate() {
        row[cell] += 0.2;
    }
    let Some(solution) = solve_dense(normal, unknowns) else {
        return Vec::new();
    };
    let weights: Vec<f64> = solution.into_iter().map(|weight| weight.max(0.0)).collect();

    let strongest = weights.iter().cloned().fold(0.0_f64, f64::max);
    if strongest <= 1e-6 {
        return Vec::new();
    }
    let mut link_count = vec![0usize; columns * rows];
    for (cells, _) in &observed {
        for (cell, _) in cells {
            link_count[*cell] += 1;
        }
    }
    let mut pockets = Vec::new();
    for row in 0..rows {
        for column in 0..columns {
            let index = row * columns + column;
            let wetness = (weights[index] / strongest).clamp(0.0, 1.0);
            if wetness < 0.35 || link_count[index] == 0 {
                continue;
            }
            pockets.push(WetPocket {
                x: min_x + (column as f64 + 0.5) * cell_x,
                z: min_z + (row as f64 + 0.5) * cell_z,
                wetness,
                links: link_count[index],
            });
        }
    }
    pockets.sort_by(|left, right| {
        right
            .wetness
            .partial_cmp(&left.wetness)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    pockets.truncate(12);
    pockets
}

/// Gaussian elimination with partial pivoting on an `unknowns x (unknowns + 1)`
/// augmented matrix. Returns `None` if the system is singular.
fn solve_dense(mut matrix: Vec<Vec<f64>>, unknowns: usize) -> Option<Vec<f64>> {
    for column in 0..unknowns {
        let pivot = (column..unknowns).max_by(|left, right| {
            matrix[*left][column]
                .abs()
                .partial_cmp(&matrix[*right][column].abs())
                .unwrap_or(std::cmp::Ordering::Equal)
        })?;
        if matrix[pivot][column].abs() < 1e-9 {
            return None;
        }
        matrix.swap(column, pivot);
        let divisor = matrix[column][column];
        for row in (column + 1)..unknowns {
            let factor = matrix[row][column] / divisor;
            for cell in column..=unknowns {
                matrix[row][cell] -= factor * matrix[column][cell];
            }
        }
    }
    let mut solution = vec![0.0_f64; unknowns];
    for row in (0..unknowns).rev() {
        let mut total = matrix[row][unknowns];
        for column in (row + 1)..unknowns {
            total -= matrix[row][column] * solution[column];
        }
        solution[row] = total / matrix[row][row];
    }
    Some(solution)
}

/// Log-distance path loss with the brief's dry-yard defaults. Clamped so a
/// missing or absurd RSSI cannot throw a node across the scene.
fn distance_for_rssi(rssi: f64) -> f64 {
    const RSSI_AT_ONE_METRE: f64 = -40.0;
    const PATH_LOSS_EXPONENT: f64 = 2.2;
    let distance = 10_f64.powf((RSSI_AT_ONE_METRE - rssi) / (10.0 * PATH_LOSS_EXPONENT));
    distance.clamp(0.15, 8.0)
}

fn initial_positions(labels: &[String], links: &[Link], hub: &str) -> Vec<[f64; 2]> {
    let mean_distance = links.iter().map(Link::distance_m).sum::<f64>() / links.len().max(1) as f64;
    let mut points = Vec::with_capacity(labels.len());
    if labels.len() == 1 {
        let distance = link_distance(links, &labels[0], hub).unwrap_or(mean_distance);
        points.push([distance.max(0.15), 0.0]);
        return points;
    }
    // Two nodes plus the hub are a triangle with a closed-form placement; use
    // it so the common demo case lands on the tape measure exactly.
    if labels.len() == 2 {
        let first = link_distance(links, &labels[0], hub);
        let second = link_distance(links, &labels[1], hub);
        let between = link_distance(links, &labels[0], &labels[1]);
        if let (Some(first), Some(second), Some(between)) = (first, second, between) {
            let cos = ((first * first + between * between - second * second)
                / (2.0 * first * between))
                .clamp(-1.0, 1.0);
            let sin = (1.0 - cos * cos).max(0.0).sqrt();
            points.push([first, 0.0]);
            points.push([first - between * cos, between * sin]);
            return points;
        }
    }
    let radius = mean_distance.max(0.15);
    for index in 0..labels.len() {
        let angle = std::f64::consts::TAU * index as f64 / labels.len() as f64;
        points.push([radius * angle.cos(), radius * angle.sin()]);
    }
    points
}

fn link_distance(links: &[Link], left: &str, right: &str) -> Option<f64> {
    links.iter().find_map(|link| {
        if (link.a == left && link.b == right) || (link.a == right && link.b == left) {
            Some(link.distance_m())
        } else {
            None
        }
    })
}

fn accumulate(
    link: &Link,
    index: &HashMap<&str, usize>,
    points: &[[f64; 2]],
    gradient: &mut [[f64; 2]],
) {
    let target = link.distance_m();
    match (index.get(link.a.as_str()), index.get(link.b.as_str())) {
        (Some(a), Some(b)) => {
            let dx = points[*a][0] - points[*b][0];
            let dy = points[*a][1] - points[*b][1];
            let distance = (dx * dx + dy * dy).sqrt().max(1e-4);
            let factor = 2.0 * (distance - target) / distance;
            gradient[*a][0] += factor * dx;
            gradient[*a][1] += factor * dy;
            gradient[*b][0] -= factor * dx;
            gradient[*b][1] -= factor * dy;
        }
        (Some(a), None) => {
            let distance = norm(points[*a]).max(1e-4);
            let factor = 2.0 * (distance - target) / distance;
            gradient[*a][0] += factor * points[*a][0];
            gradient[*a][1] += factor * points[*a][1];
        }
        (None, Some(b)) => {
            let distance = norm(points[*b]).max(1e-4);
            let factor = 2.0 * (distance - target) / distance;
            gradient[*b][0] += factor * points[*b][0];
            gradient[*b][1] += factor * points[*b][1];
        }
        _ => {}
    }
}

/// Pin the solved cloud's rotation deterministically: the farthest node from
/// the hub lies on +x, and a second node chooses the upper half-plane so the
/// same round always draws the same picture.
fn fix_frame(points: &mut [[f64; 2]]) {
    let Some(pivot) = (0..points.len()).max_by(|left, right| {
        norm(points[*left])
            .partial_cmp(&norm(points[*right]))
            .unwrap_or(std::cmp::Ordering::Equal)
    }) else {
        return;
    };
    let pivot_angle = points[pivot][1].atan2(points[pivot][0]);
    let (sin, cos) = (-pivot_angle).sin_cos();
    for point in points.iter_mut() {
        let x = point[0] * cos - point[1] * sin;
        let y = point[0] * sin + point[1] * cos;
        point[0] = x;
        point[1] = y;
    }
    if points.len() > 1 {
        let mut second = None;
        for (position, point) in points.iter().enumerate() {
            if position != pivot && norm(*point) > 0.05 {
                second = Some(position);
                break;
            }
        }
        if let Some(second) = second {
            if points[second][1] < 0.0 {
                for point in points.iter_mut() {
                    point[1] = -point[1];
                }
            }
        }
    }
}

fn distance_between(left: [f64; 2], right: [f64; 2]) -> f64 {
    ((left[0] - right[0]).powi(2) + (left[1] - right[1]).powi(2)).sqrt()
}

fn norm(point: [f64; 2]) -> f64 {
    (point[0] * point[0] + point[1] * point[1]).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request(value: Value) -> MeshRoundRequest {
        serde_json::from_value(value).expect("mesh request")
    }

    #[test]
    fn a_triangle_solves_to_the_measured_distances() {
        let solution = solve(&request(json!({
            "hubId": "HUB-1",
            "neighbors": [
                {"node": "SH-01", "label": "HUB-1", "rssi": -40.0},
                {"node": "SH-02", "label": "HUB-1", "rssi": -46.0},
                {"a": "SH-01", "b": "SH-02", "rssi": -47.3}
            ]
        })))
        .expect("solve");
        assert_eq!(solution.node_count, 2);
        assert!(
            solution.localization_error_m < 0.15,
            "error {:.3}",
            solution.localization_error_m
        );
        let first = solution
            .positions
            .iter()
            .find(|node| node.label == "SH-01")
            .expect("SH-01");
        let second = solution
            .positions
            .iter()
            .find(|node| node.label == "SH-02")
            .expect("SH-02");
        let measured = distance_between([first.x, first.z], [second.x, second.z]);
        let expected = distance_for_rssi(-47.3);
        assert!(
            (measured - expected).abs() < 0.2,
            "{measured} vs {expected}"
        );
    }

    #[test]
    fn per_node_reports_and_symmetric_links_are_accepted() {
        let solution = solve(&request(json!({
            "node_id": "SH-01",
            "neighbors": [
                {"label": "SH-02", "rssi": -58.0, "bore": true},
                {"label": "HUB", "rssi": -42.0}
            ]
        })))
        .expect("solve");
        assert_eq!(solution.link_count, 2);
        let first = solution
            .positions
            .iter()
            .find(|node| node.label == "SH-01")
            .expect("SH-01");
        assert!(
            first
                .neighbors
                .iter()
                .any(|neighbor| neighbor.label == "SH-02" && neighbor.bore)
        );
    }

    #[test]
    fn the_worst_direction_wins_for_a_pair() {
        let solution = solve(&request(json!({
            "hubId": "HUB",
            "neighbors": [
                {"a": "SH-01", "b": "SH-02", "rssi": -50.0},
                {"a": "SH-02", "b": "SH-01", "rssi": -70.0},
                {"a": "SH-01", "b": "HUB", "rssi": -45.0}
            ]
        })))
        .expect("solve");
        assert_eq!(solution.link_count, 2);
        let link = solution
            .positions
            .iter()
            .find(|node| node.label == "SH-01")
            .and_then(|node| {
                node.neighbors
                    .iter()
                    .find(|neighbor| neighbor.label == "SH-02")
            })
            .expect("SH-01 to SH-02");
        assert_eq!(link.rssi, -70.0);
    }

    #[test]
    fn an_empty_round_is_rejected() {
        assert!(solve(&MeshRoundRequest::default()).is_err());
    }

    #[test]
    fn several_rounds_are_averaged_per_link() {
        let solution = solve(&request(json!({
            "hubId": "HUB",
            "rounds": [
                [
                    {"a": "SH-01", "b": "HUB", "rssi": -45.0},
                    {"a": "SH-01", "b": "SH-02", "rssi": -50.0},
                    {"a": "SH-02", "b": "HUB", "rssi": -52.0}
                ],
                [
                    {"a": "SH-01", "b": "HUB", "rssi": -45.0},
                    {"a": "SH-01", "b": "SH-02", "rssi": -70.0},
                    {"a": "SH-02", "b": "HUB", "rssi": -52.0}
                ]
            ]
        })))
        .expect("solve");
        assert_eq!(solution.rounds, 2);
        let link = solution
            .positions
            .iter()
            .find(|node| node.label == "SH-01")
            .and_then(|node| {
                node.neighbors
                    .iter()
                    .find(|neighbor| neighbor.label == "SH-02")
            })
            .expect("SH-01 to SH-02");
        assert!((link.rssi + 60.0).abs() < 0.001, "mean {}", link.rssi);
    }

    #[test]
    fn one_click_mirror_flips_the_handedness() {
        let payload = json!({
            "hubId": "HUB",
            "neighbors": [
                {"a": "SH-01", "b": "HUB", "rssi": -40.0},
                {"a": "SH-02", "b": "HUB", "rssi": -46.0},
                {"a": "SH-01", "b": "SH-02", "rssi": -47.3}
            ]
        });
        let plain = solve(&request(payload.clone())).expect("plain solve");
        let mut mirrored_payload = payload;
        mirrored_payload["mirror"] = json!(true);
        let mirrored = solve(&request(mirrored_payload)).expect("mirrored solve");
        assert!(mirrored.mirror);
        assert!(plain.positions.iter().any(|node| node.z.abs() > 0.05));
        for node in &plain.positions {
            let other = mirrored
                .positions
                .iter()
                .find(|other| other.label == node.label)
                .expect("same node");
            assert!((node.x - other.x).abs() < 1e-9);
            assert!((node.z + other.z).abs() < 1e-9);
        }
    }

    #[test]
    fn a_previous_fix_pins_the_stationary_majority() {
        let payload = json!({
            "hubId": "HUB",
            "neighbors": [
                {"a": "SH-01", "b": "HUB", "rssi": -40.0},
                {"a": "SH-02", "b": "HUB", "rssi": -46.0},
                {"a": "SH-01", "b": "SH-02", "rssi": -47.3}
            ]
        });
        let first = solve(&request(payload.clone())).expect("cold solve");
        let previous: BTreeMap<String, Value> = first
            .positions
            .iter()
            .map(|node| (node.label.clone(), json!([node.x, 0.0, node.z])))
            .collect();
        let mut next = payload;
        next["previous"] = serde_json::to_value(previous).expect("previous map");
        let second = solve(&request(next)).expect("delta solve");
        assert!(second.delta_solve);
        assert!(second.moved.is_empty(), "moved: {:?}", second.moved);
        for node in &first.positions {
            let other = second
                .positions
                .iter()
                .find(|other| other.label == node.label)
                .expect("same node");
            assert!((node.z - other.z).abs() < 1e-9);
        }
    }

    #[test]
    fn a_mirrored_delta_solve_keeps_the_reported_frame() {
        let payload = json!({
            "hubId": "HUB",
            "neighbors": [
                {"a": "SH-01", "b": "HUB", "rssi": -40.0},
                {"a": "SH-02", "b": "HUB", "rssi": -46.0},
                {"a": "SH-01", "b": "SH-02", "rssi": -47.3}
            ],
            "mirror": true
        });
        let first = solve(&request(payload.clone())).expect("cold solve");
        let previous: BTreeMap<String, Value> = first
            .positions
            .iter()
            .map(|node| (node.label.clone(), json!([node.x, 0.0, node.z])))
            .collect();
        let mut next = payload;
        next["previous"] = serde_json::to_value(previous).expect("previous map");
        let second = solve(&request(next)).expect("delta solve");
        assert!(second.delta_solve && second.mirror);
        for node in &first.positions {
            let other = second
                .positions
                .iter()
                .find(|other| other.label == node.label)
                .expect("same node");
            assert!((node.x - other.x).abs() < 1e-9);
            assert!((node.z - other.z).abs() < 1e-9);
        }
    }

    #[test]
    fn a_dry_baseline_turns_residual_loss_into_a_wet_pocket() {
        let solution = solve(&request(json!({
            "hubId": "HUB",
            "neighbors": [
                {"a": "SH-01", "b": "HUB", "rssi": -40.0},
                {"a": "SH-02", "b": "HUB", "rssi": -40.0},
                {"a": "SH-01", "b": "SH-02", "rssi": -55.0}
            ],
            "baseline": {"SH-01": [1.0, 0.0, 0.0], "SH-02": [0.0, 0.0, 1.0]}
        })))
        .expect("solve");
        assert!(solution.tomography);
        assert!(!solution.wet_pockets.is_empty());
        let pocket = &solution.wet_pockets[0];
        assert!(pocket.wetness > 0.0 && pocket.wetness <= 1.0);
        assert!(pocket.links >= 1);
    }
}

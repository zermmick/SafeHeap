import type { LiveBond, LiveNode, SphereNode } from "./data";

/**
 * Lattice helpers live outside the 3D module so the yard, worker and record
 * can label a sphere without pulling three.js into the first download.
 */
export type Layer = "all" | "surface" | "mid" | "bottom";
export type NodeState = "unknown" | "stable" | "risk" | "critical" | "drying";

export function nodeLayer(node: SphereNode): Exclude<Layer, "all"> {
  if (node.layer === "SURFACE") return "surface";
  if (node.layer === "MID") return "mid";
  return "bottom";
}

export function nodeLayerLabel(node: SphereNode): string {
  if (node.layer === "SURFACE") return "TOP";
  if (node.layer === "MID") return "MIDDLE";
  return "BOTTOM";
}

export function nodeState(node: SphereNode): NodeState {
  if (node.riskLevel === "UNKNOWN") return "unknown";
  if (node.riskLevel === "CRITICAL") return node.raked ? "drying" : "critical";
  if (node.riskLevel === "RISK") return node.raked ? "drying" : "risk";
  if (node.riskLevel === "NORMAL") return "stable";
  return "unknown";
}

/**
 * The rods a freshly solved heap has earned: one per pair of spheres that
 * actually heard each other. `latticeBonds` connects plan indices; this
 * connects radio links, so a moved sphere detaches and re-links on screen.
 * Tone uses link budget, because the hub does not upload a per-pair baseline.
 */
export function meshBonds(nodes: LiveNode[]): LiveBond[] {
  const known = new Map(nodes.map((node) => [node.nodeId, node]));
  const seen = new Set<string>();
  const bonds: LiveBond[] = [];
  for (const node of nodes) {
    for (const neighbour of node.neighbors ?? []) {
      if (!known.has(neighbour.label)) continue;
      const key = [node.nodeId, neighbour.label].sort().join("::");
      if (seen.has(key)) continue;
      seen.add(key);
      bonds.push({
        from: node.nodeId,
        to: neighbour.label,
        rssiDropDb: null,
        tone: neighbour.rssi <= -75 ? "alert" : neighbour.rssi <= -65 ? "watch" : "ok",
      });
    }
  }
  return bonds;
}

export function nodeWord(node: SphereNode): string {
  const state = nodeState(node);
  if (node.simulated) {
    if (state === "stable") return "Simulated reading";
    if (state === "drying") return "Simulated rake";
    return state === "critical" ? "Simulated critical" : "Simulated watch";
  }
  if (state === "stable") return "Within prototype band";
  if (state === "unknown") return "Awaiting moisture";
  if (state === "drying") return "Raked · drying";
  if (state === "critical") return "Prototype critical line";
  return "Prototype watch line";
}

import { Suspense, useEffect, useMemo, useRef } from "react";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { Billboard, ContactShadows, Edges, Html, Line, OrbitControls, RoundedBox, Text } from "@react-three/drei";
import * as THREE from "three";
import type { LiveBond, LiveNode, LiveTotem, LiveYard, SphereNode, TotemCommand, WetPocket, Zone } from "../data";
import { meshBonds, nodeLayer, nodeState, nodeWord, type Layer } from "../lattice";

const SOLID = {
  green: "#2b6a4f",
  yellow: "#6e560b",
  orange: "#8e5b0b",
  red: "#96291f",
  unknown: "#6c726b",
};

/** Overview framing used when nothing is selected. */
const OVERVIEW_POSITION = new THREE.Vector3(6.9, 5.1, 8.0);
const OVERVIEW_TARGET = new THREE.Vector3(0.35, 1.45, 0);
/** How close the camera parks to an inspected sphere, in scene units. */
const FOCUS_DISTANCE = 4.3;

/**
 * Brick courses: alternate depth layers sit half a cell to the side of the one
 * below, so no sphere hides straight under the one above it. The half-cell is
 * taken from the drawn column pitch, so a resized simulation lattice staggers
 * by its own spacing. This composes the scene only; the plan offsets the API
 * reports stay on the configured 20 cm grid.
 */
function brickCourses(nodes: SphereNode[]): SphereNode[] {
  if (!nodes.some((node) => node.grid[2] % 2 === 1)) return nodes;
  const xs = [...new Set(nodes.filter((node) => node.grid[2] === 0).map((node) => node.position[0]))].sort(
    (a, b) => a - b,
  );
  if (xs.length < 2) return nodes;
  const half = (xs[xs.length - 1] - xs[0]) / (xs.length - 1) / 2;
  return nodes.map((node) => {
    if (node.grid[2] % 2 === 0) return node;
    const [x, y, z] = node.position;
    return { ...node, position: [x + half, y, z] as [number, number, number] };
  });
}

export function nodeColor(node: SphereNode): string {
  const state = nodeState(node);
  if (state === "stable") return SOLID.green;
  if (state === "unknown") return SOLID.unknown;
  if (state === "drying") return node.riskLevel === "CRITICAL" ? SOLID.red : SOLID.yellow;
  if (state === "critical") return SOLID.red;
  return SOLID.orange;
}

/** Only a short, stationary press counts as a tap, so orbiting never selects. */
const TAP_MS = 550;
const TAP_PX = 7;
/**
 * Overlapping spheres all receive the same pointerup, and React Three Fiber
 * runs them nearest-first. Claim the native event on the first (nearest) hit so
 * a sphere hidden behind the one under your finger can never take the tap.
 */
const claimedTaps = new WeakSet<Event>();

function LatticeNode({
  node,
  selected,
  onPick,
  pingAt,
}: {
  node: SphereNode;
  selected: boolean;
  onPick: (id: string) => void;
  pingAt: number | null;
}) {
  const body = useRef<THREE.Group>(null);
  const halo = useRef<THREE.MeshBasicMaterial>(null);
  const hoverRing = useRef<THREE.MeshBasicMaterial>(null);
  const ripple = useRef<THREE.Mesh>(null);
  const press = useRef<{ x: number; y: number; at: number } | null>(null);
  const state = nodeState(node);
  const color = nodeColor(node);
  const alerting = state === "risk" || state === "critical";

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (body.current) {
      const pulse = alerting ? 1.15 + Math.sin(t * 4.2) * 0.15 : 1;
      body.current.scale.setScalar(pulse * (selected ? 1.3 : 1));
    }
    if (halo.current) {
      halo.current.opacity = 0.16 + (Math.sin(t * 4.2) + 1) * 0.07;
    }
    if (hoverRing.current) {
      hoverRing.current.opacity = alerting ? 0.5 + (Math.sin(t * 4.2) + 1) * 0.2 : selected ? 0.6 : 0.3;
    }
    if (ripple.current) {
      if (!pingAt) {
        ripple.current.visible = false;
      } else {
        const age = (Date.now() - pingAt) / 1000;
        const progress = Math.min(1, age / 1.5);
        ripple.current.visible = progress < 1;
        ripple.current.scale.setScalar(1 + progress * 2.8);
        (ripple.current.material as THREE.MeshBasicMaterial).opacity = 0.55 * (1 - progress);
      }
    }
  });

  return (
    <group position={node.position}>
      <group ref={body}>
        <mesh
          onPointerDown={(event: ThreeEvent<PointerEvent>) => {
            event.stopPropagation();
            press.current = {
              x: event.nativeEvent.clientX,
              y: event.nativeEvent.clientY,
              at: Date.now(),
            };
          }}
          onPointerUp={(event: ThreeEvent<PointerEvent>) => {
            const started = press.current;
            press.current = null;
            if (!started || Date.now() - started.at > TAP_MS) return;
            const moved = Math.hypot(event.nativeEvent.clientX - started.x, event.nativeEvent.clientY - started.y);
            if (moved > TAP_PX) return;
            event.stopPropagation();
            if (claimedTaps.has(event.nativeEvent)) return;
            claimedTaps.add(event.nativeEvent);
            // Tapping the inspected sphere again returns to the yard view.
            onPick(selected ? "" : node.id);
          }}
          onPointerOver={(event) => {
            event.stopPropagation();
            document.body.style.cursor = "pointer";
          }}
          onPointerOut={() => {
            press.current = null;
            document.body.style.cursor = "auto";
          }}
          castShadow
        >
          <sphereGeometry args={[0.36, 22, 22]} />
          <meshStandardMaterial
            color={color}
            emissive={color}
            emissiveIntensity={alerting ? 0.95 : selected ? 0.8 : 0.26}
            roughness={0.3}
            metalness={0.1}
          />
        </mesh>
        {state === "critical" && (
          <mesh raycast={() => {}}>
            <sphereGeometry args={[0.62, 18, 18]} />
            <meshBasicMaterial ref={halo} color={SOLID.red} transparent opacity={0.22} depthWrite={false} />
          </mesh>
        )}
      </group>

      {selected && (
        <Billboard>
          <mesh raycast={() => {}}>
            <ringGeometry args={[0.5, 0.56, 48]} />
            <meshBasicMaterial color="#ffffff" transparent opacity={0.9} depthWrite={false} />
          </mesh>
        </Billboard>
      )}

      <mesh ref={ripple} raycast={() => {}} visible={false}>
        <sphereGeometry args={[0.46, 16, 16]} />
        <meshBasicMaterial color="#fff4d8" transparent opacity={0.5} depthWrite={false} />
      </mesh>

      <mesh rotation-x={-Math.PI / 2} position={[0, 0.03 - node.position[1], 0]} raycast={() => {}}>
        <ringGeometry args={[0.5, 0.62, 40]} />
        <meshBasicMaterial
          ref={hoverRing}
          color={color}
          transparent
          opacity={0.4}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>

      {node.host && (
        <mesh rotation-x={-Math.PI / 2} position={[0, 0.035 - node.position[1], 0]} raycast={() => {}}>
          <ringGeometry args={[0.74, 0.86, 48]} />
          <meshBasicMaterial color="#1F4D3A" transparent opacity={0.55} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      )}

      {!selected && state === "critical" && (
        <Html position={[0, 0.86, 0]} center distanceFactor={11} zIndexRange={[20, 0]} style={{ pointerEvents: "none" }}>
          <div className={`node-label ${state}`}>
            <b>{node.id}</b>
            <span>{nodeWord(node)}</span>
          </div>
        </Html>
      )}
    </group>
  );
}

const LIVE_TONE = {
  ok: "#8d795c",
  watch: SOLID.orange,
  alert: SOLID.red,
};

function liveColor(node: LiveNode): string {
  if (node.stale) return SOLID.unknown;
  if (node.latest.riskLevel === "CRITICAL") return SOLID.red;
  if (node.latest.riskLevel === "RISK") return SOLID.orange;
  if (node.latest.riskLevel === "NORMAL") return SOLID.green;
  return SOLID.unknown;
}

/**
 * One sphere at the place its hub RSSI implies. There is no plan slot here: the
 * position is an estimate from the radio, and a silent sphere keeps its last
 * place with a grey dashed ring instead of vanishing.
 */
function LiveSphere({
  node,
  selected,
  onPick,
}: {
  node: LiveNode;
  selected: boolean;
  onPick: (id: string) => void;
}) {
  const body = useRef<THREE.Group>(null);
  const color = liveColor(node);
  const alerting = !node.stale && (node.latest.riskLevel === "RISK" || node.latest.riskLevel === "CRITICAL");
  // A poorly connected sphere is a soft halo, not a confident dot.
  const fixHalo =
    node.posSource === "mesh" && (node.fixConfidence ?? 0) < 0.4
      ? Math.max(0.18, node.fixErrorM ?? 0.6)
      : null;
  const label = node.stale
    ? "Stale packet"
    : node.latest.moistureWetBasisPct == null
      ? "No moisture"
      : `${node.latest.moistureWetBasisPct.toFixed(1)}% wb`;
  // Only the selected sphere and the ones a worker must act on carry a tag;
  // three dozen permanent labels overlap each other on a small canvas.
  const showLabel = selected || node.stale || alerting || node.latest.riskLevel === "UNKNOWN";
  const staleRing = useMemo(
    () =>
      Array.from({ length: 33 }, (_, index) => {
        const angle = (index / 32) * Math.PI * 2;
        return new THREE.Vector3(Math.cos(angle) * 0.55, 0.03 - node.position[1], Math.sin(angle) * 0.55);
      }),
    [node.position],
  );

  useFrame(({ clock }) => {
    if (!body.current) return;
    body.current.scale.setScalar(alerting ? 1.12 + Math.sin(clock.getElapsedTime() * 4.2) * 0.14 : 1);
  });

  return (
    <group position={node.position}>
      {fixHalo != null && (
        <mesh raycast={() => {}}>
          <sphereGeometry args={[fixHalo, 18, 18]} />
          <meshBasicMaterial color={SOLID.unknown} transparent opacity={0.14} depthWrite={false} />
        </mesh>
      )}
      <group ref={body}>
        <mesh
          onClick={(event: ThreeEvent<MouseEvent>) => {
            event.stopPropagation();
            onPick(selected ? "" : node.nodeId);
          }}
          onPointerOver={(event) => {
            event.stopPropagation();
            document.body.style.cursor = "pointer";
          }}
          onPointerOut={() => {
            document.body.style.cursor = "auto";
          }}
        >
          <sphereGeometry args={[0.34, 22, 22]} />
          <meshStandardMaterial
            color={color}
            emissive={color}
            emissiveIntensity={alerting ? 0.95 : 0.35}
            roughness={0.3}
            metalness={0.1}
          />
        </mesh>
      </group>
      {selected && (
        <Billboard>
          <mesh raycast={() => {}}>
            <ringGeometry args={[0.5, 0.56, 48]} />
            <meshBasicMaterial color="#ffffff" transparent opacity={0.9} depthWrite={false} />
          </mesh>
        </Billboard>
      )}
      <mesh rotation-x={-Math.PI / 2} raycast={() => {}}>
        <ringGeometry args={[0.46, 0.58, 40]} />
        <meshBasicMaterial
          color={color}
          transparent
          opacity={node.stale ? 0.28 : 0.48}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>
      {node.stale && (
        <Line points={staleRing} color={SOLID.unknown} dashed dashSize={0.1} gapSize={0.09} lineWidth={1.4} transparent opacity={0.8} />
      )}
      {showLabel && (
        <Html position={[0, 0.74, 0]} center distanceFactor={11} zIndexRange={[20, 0]} style={{ pointerEvents: "none" }}>
          <div className={`node-label ${node.stale ? "unknown" : alerting ? "critical" : "stable"}`}>
            <b>{node.nodeId}</b>
            <span>{label}</span>
          </div>
        </Html>
      )}
    </group>
  );
}

/** The hub pillar sits at the origin its distances are measured from. */
function LiveHub({ totem }: { totem: LiveTotem }) {
  const color = totem.color === "RED" ? SOLID.red : totem.color === "ORANGE" ? SOLID.orange : SOLID.green;
  return (
    <group position={[0, 0, 0]}>
      <mesh position={[0, 0.12, 0]} castShadow>
        <cylinderGeometry args={[0.3, 0.38, 0.24, 20]} />
        <meshStandardMaterial color="#17241d" roughness={0.65} />
      </mesh>
      <mesh position={[0, 0.82, 0]} castShadow>
        <cylinderGeometry args={[0.1, 0.13, 1.2, 16]} />
        <meshStandardMaterial color="#1f4d3a" roughness={0.55} />
      </mesh>
      <mesh position={[0, 1.48, 0]} raycast={() => {}}>
        <sphereGeometry args={[0.18, 18, 18]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={totem.alertActive ? 2.2 : 1.1} roughness={0.2} />
      </mesh>
      {totem.alertActive && (
        <mesh position={[0, 1.48, 0]} raycast={() => {}}>
          <sphereGeometry args={[0.34, 16, 16]} />
          <meshBasicMaterial color={color} transparent opacity={0.2} depthWrite={false} />
        </mesh>
      )}
      <Text position={[0, 1.88, 0]} fontSize={0.24} color="#4b5348" anchorX="center">
        HUB
      </Text>
    </group>
  );
}

/** The radio bond between neighbouring spheres, dashed so it never reads as wire. */
function LiveBonds({ bonds, nodes }: { bonds: LiveBond[]; nodes: LiveNode[] }) {
  const positions = new Map(nodes.map((node) => [node.nodeId, node.position]));
  return (
    <>
      {bonds.map((bond) => {
        const from = positions.get(bond.from);
        const to = positions.get(bond.to);
        if (!from || !to) return null;
        return (
          <Line
            key={`${bond.from}-${bond.to}`}
            points={[new THREE.Vector3(...from), new THREE.Vector3(...to)]}
            color={LIVE_TONE[bond.tone]}
            dashed
            dashSize={0.16}
            gapSize={0.12}
            lineWidth={bond.tone === "ok" ? 1.2 : 2}
            transparent
            opacity={bond.tone === "ok" ? 0.55 : 0.9}
          />
        );
      })}
    </>
  );
}

/**
 * Coarse RF residual cells from the dry-pinned solve. A red haze is excess
 * path loss between spheres, not a moisture reading; it marks where to look.
 */
function LiveWetPockets({ pockets }: { pockets: WetPocket[] }) {
  return (
    <>
      {pockets.map((pocket, index) => (
        <mesh
          key={`${pocket.x}:${pocket.z}:${index}`}
          position={[pocket.x, 0.18, pocket.z]}
          raycast={() => {}}
        >
          <boxGeometry args={[0.92, 0.3, 0.92]} />
          <meshBasicMaterial
            color={SOLID.red}
            transparent
            opacity={0.05 + pocket.wetness * 0.18}
            depthWrite={false}
          />
        </mesh>
      ))}
    </>
  );
}

interface OrbitControlsHandle {
  target: THREE.Vector3;
  update: () => void;
  addEventListener: (type: "start" | "end", handler: () => void) => void;
  removeEventListener: (type: "start" | "end", handler: () => void) => void;
}

/**
 * Flies the camera to the inspected sphere and back out again. The animation
 * is abandoned the moment the visitor drags, so orbiting is never fought.
 */
function CameraRig({ focus, resetView = 0 }: { focus: SphereNode | null; resetView?: number }) {
  const camera = useThree((state) => state.camera);
  const controls = useThree((state) => state.controls) as unknown as OrbitControlsHandle | null;
  const focusRef = useRef<SphereNode | null>(focus);
  const animation = useRef<{
    from: THREE.Vector3;
    to: THREE.Vector3;
    fromTarget: THREE.Vector3;
    toTarget: THREE.Vector3;
    t: number;
  } | null>(null);
  const focusId = focus?.id ?? "";

  // Keep the latest node data without restarting the flight on every poll.
  focusRef.current = focus;

  useEffect(() => {
    if (!controls) return;
    const handler = () => {
      animation.current = null;
    };
    controls.addEventListener("start", handler);
    return () => controls.removeEventListener("start", handler);
  }, [controls]);

  // Explicit reset: fly back to the overview even while a sphere is selected.
  const lastReset = useRef(resetView);
  useEffect(() => {
    if (!controls || resetView === lastReset.current) return;
    lastReset.current = resetView;
    animation.current = {
      from: camera.position.clone(),
      to: OVERVIEW_POSITION.clone(),
      fromTarget: controls.target.clone(),
      toTarget: OVERVIEW_TARGET.clone(),
      t: 0,
    };
  }, [resetView, controls, camera]);

  useEffect(() => {
    if (!controls) return;
    const node = focusRef.current;
    const toTarget = node ? new THREE.Vector3(...node.position) : OVERVIEW_TARGET.clone();
    let to: THREE.Vector3;
    if (node) {
      const direction = camera.position.clone().sub(toTarget);
      if (direction.y < 0.32) direction.y = 0.32;
      direction.normalize();
      to = toTarget.clone().add(direction.multiplyScalar(FOCUS_DISTANCE));
    } else {
      to = OVERVIEW_POSITION.clone();
    }
    animation.current = {
      from: camera.position.clone(),
      to,
      fromTarget: controls.target.clone(),
      toTarget,
      t: 0,
    };
  }, [focusId, controls, camera]);

  useFrame((_, delta) => {
    const flight = animation.current;
    if (!flight || !controls) return;
    flight.t = Math.min(1, flight.t + delta / 0.7);
    const eased = flight.t < 0.5 ? 4 * flight.t ** 3 : 1 - (-2 * flight.t + 2) ** 3 / 2;
    camera.position.lerpVectors(flight.from, flight.to, eased);
    controls.target.lerpVectors(flight.fromTarget, flight.toTarget, eased);
    controls.update();
    if (flight.t >= 1) animation.current = null;
  });

  return null;
}

function LatticeBonds({ nodes, layer }: { nodes: SphereNode[]; layer: Layer }) {
  const geometry = useMemo(() => {
    const visible = nodes.filter((node) => layer === "all" || nodeLayer(node) === layer);
    const index = new Map<string, SphereNode>();
    visible.forEach((node) => index.set(node.grid.join(":"), node));

    const normal: number[] = [];
    const hot: number[] = [];
    visible.forEach((node) => {
      for (let axis = 0; axis < 3; axis += 1) {
        const next = [...node.grid];
        next[axis] += 1;
        const neighbour = index.get(next.join(":"));
        if (!neighbour) continue;
        const nodeStatus = nodeState(node);
        const neighbourStatus = nodeState(neighbour);
        const alerting = ["risk", "critical", "drying"].includes(nodeStatus)
          || ["risk", "critical", "drying"].includes(neighbourStatus);
        (alerting ? hot : normal).push(...node.position, ...neighbour.position);
      }
    });

    const build = (positions: number[]) => {
      const buffer = new THREE.BufferGeometry();
      buffer.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      return buffer;
    };

    return { normal: build(normal), hot: build(hot) };
  }, [nodes, layer]);

  return (
    <>
      <lineSegments geometry={geometry.normal}>
        <lineBasicMaterial color="#8d795c" transparent opacity={0.32} depthWrite={false} />
      </lineSegments>
      <lineSegments geometry={geometry.hot}>
        <lineBasicMaterial color="#ff7d34" transparent opacity={0.95} depthWrite={false} />
      </lineSegments>
    </>
  );
}

/**
 * A trellis drawn at every depth course plus a floor grid on the plan cells.
 * Alternate courses are offset by half a cell, so each course gets its own
 * frame instead of one rectangle shared by all three depths.
 */
function LayerTrellis({ nodes }: { nodes: SphereNode[] }) {
  const geometry = useMemo(() => {
    const courses = new Map<number, SphereNode[]>();
    for (const node of nodes) {
      const course = courses.get(node.position[1]);
      if (course) course.push(node);
      else courses.set(node.position[1], [node]);
    }
    const axes = (course: SphereNode[]) => ({
      xs: [...new Set(course.map((node) => node.position[0]))].sort((a, b) => a - b),
      zs: [...new Set(course.map((node) => node.position[2]))].sort((a, b) => a - b),
    });
    const frame = ({ xs, zs }: ReturnType<typeof axes>, y: number) => {
      const positions: number[] = [];
      if (!xs.length || !zs.length) return positions;
      for (const z of zs) positions.push(xs[0], y, z, xs[xs.length - 1], y, z);
      for (const x of xs) positions.push(x, y, zs[0], x, y, zs[zs.length - 1]);
      return positions;
    };
    const layers = [...courses.entries()].sort((a, b) => a[0] - b[0]);
    const positions = layers.flatMap(([y, course]) => frame(axes(course), y));
    // The floor grid marks the plan cells, so it follows the lowest course.
    const plan = layers.length ? axes(layers[0][1]) : { xs: [], zs: [] };
    positions.push(...frame(plan, 0.012));
    const buffer = new THREE.BufferGeometry();
    buffer.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    return buffer;
  }, [nodes]);

  return (
    <lineSegments geometry={geometry} raycast={() => {}}>
      <lineBasicMaterial color="#b09a76" transparent opacity={0.42} depthWrite={false} />
    </lineSegments>
  );
}

function HeapShell() {
  return (
    <group position={[0, 1.95, 0]}>
      <RoundedBox args={[5.6, 3.9, 5.2]} radius={0.22} smoothness={2} raycast={() => {}}>
        <meshStandardMaterial color="#c3a276" transparent opacity={0.1} roughness={1} depthWrite={false} />
        <Edges color="#9f8057" />
      </RoundedBox>
    </group>
  );
}

function YardTotem({ command }: { command: TotemCommand }) {
  const color =
    command.color === "GREEN" ? SOLID.green : command.color === "ORANGE" ? SOLID.orange : SOLID.red;
  const lamp = useRef<THREE.MeshStandardMaterial>(null);
  const glow = useRef<THREE.MeshBasicMaterial>(null);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (lamp.current) {
      lamp.current.emissiveIntensity = command.alertActive ? 1.7 + Math.sin(t * 5) * 1.2 : 1.2;
    }
    if (glow.current) {
      glow.current.opacity = command.alertActive ? 0.16 + (Math.sin(t * 5) + 1) * 0.13 : 0.1;
    }
  });

  return (
    <group position={[-3.5, 0, 3.1]}>
      <mesh position={[0, 0.2, 0]} castShadow>
        <boxGeometry args={[0.94, 0.4, 0.94]} />
        <meshStandardMaterial color="#17241d" roughness={0.65} />
      </mesh>
      <mesh position={[0, 1.15, 0]} castShadow>
        <boxGeometry args={[0.34, 1.5, 0.34]} />
        <meshStandardMaterial color="#1f4d3a" roughness={0.55} />
      </mesh>
      <mesh position={[0, 2.1, 0]} raycast={() => {}}>
        <sphereGeometry args={[0.24, 20, 20]} />
        <meshStandardMaterial ref={lamp} color={color} emissive={color} emissiveIntensity={1.4} roughness={0.2} />
      </mesh>
      <mesh position={[0, 2.1, 0]} raycast={() => {}}>
        <sphereGeometry args={[0.46, 18, 18]} />
        <meshBasicMaterial ref={glow} color={color} transparent opacity={0.14} depthWrite={false} />
      </mesh>
    </group>
  );
}

function FloorLabels({ zones }: { zones: Zone[] }) {
  return (
    <>
      {zones.map((zone) => (
        <Text
          key={zone.id}
          position={[zone.position[0], 0.025, zone.position[2]]}
          rotation={[-Math.PI / 2, 0, 0]}
          fontSize={0.3}
          color="#9a8464"
          anchorX="center"
          anchorY="middle"
        >
          {zone.id}
        </Text>
      ))}
      <Text
        position={[0, 0.025, -4.55]}
        rotation={[-Math.PI / 2, 0, 0]}
        fontSize={0.26}
        color="#8a7454"
        anchorX="center"
      >
        YARD 03 · 10 × 10 m
      </Text>
    </>
  );
}

export default function CrystalLattice({
  nodes,
  zones,
  totem,
  selected,
  onSelect,
  layer,
  pingedId,
  pingAt,
  resetView = 0,
  live = null,
  showPlan = true,
  bondMode = "assigned",
}: {
  nodes: SphereNode[];
  zones: Zone[];
  totem: TotemCommand;
  selected: string;
  onSelect: (id: string) => void;
  layer: Layer;
  pingedId: string | null;
  pingAt: number | null;
  resetView?: number;
  /** Live hub spheres, drawn instead of the plan lattice when present. */
  live?: LiveYard | null;
  showPlan?: boolean;
  /** `discovered` draws solved radio links; `assigned` draws plan adjacency. */
  bondMode?: "discovered" | "assigned";
}) {
  const placed = useMemo(() => brickCourses(nodes), [nodes]);
  const liveBonds = useMemo(() => {
    if (!live) return [];
    if (bondMode === "discovered" && live.nodes.some((node) => node.posSource === "mesh")) {
      return meshBonds(live.nodes);
    }
    return live.bonds;
  }, [live, bondMode]);
  const visible = layer === "all" ? placed : placed.filter((node) => nodeLayer(node) === layer);
  const focus = showPlan ? (visible.find((node) => node.id === selected) ?? null) : null;

  return (
    <Canvas
      shadows={{ type: THREE.PCFShadowMap }}
      dpr={[1, 1.65]}
      camera={{ position: [6.9, 5.1, 8.0], fov: 42, near: 0.1, far: 80 }}
      gl={{ antialias: true }}
    >
      <color attach="background" args={["#eee5d3"]} />
      <fog attach="fog" args={["#eee5d3", 15, 40]} />
      <ambientLight intensity={0.82} />
      <directionalLight
        position={[7, 10, 5]}
        intensity={1.85}
        castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-7}
        shadow-camera-right={7}
        shadow-camera-top={7}
        shadow-camera-bottom={-7}
      />
      <directionalLight position={[-6, 4, -5]} intensity={0.5} color="#f0c9a0" />

      <Suspense fallback={null}>
        <mesh rotation-x={-Math.PI / 2} position={[0, -0.02, 0]} receiveShadow>
          <planeGeometry args={[10, 10]} />
          <meshStandardMaterial color="#efe5d2" roughness={0.95} />
        </mesh>
        <gridHelper args={[9.4, 9, "#c9b694", "#ded0b8"]} position={[0, 0.005, 0]} />
        <FloorLabels zones={zones} />
        {showPlan ? (
          <>
            <LayerTrellis nodes={placed} />
            <HeapShell />
            <YardTotem command={totem} />
            <LatticeBonds nodes={placed} layer={layer} />
            {visible.map((node) => (
              <LatticeNode
                key={node.id}
                node={node}
                selected={node.id === selected}
                onPick={onSelect}
                pingAt={node.id === pingedId ? pingAt : null}
              />
            ))}
          </>
        ) : (
          <>
            {live && <LiveHub totem={live.totem} />}
            {live && <LiveWetPockets pockets={live.wetPockets ?? []} />}
            {live && <LiveBonds bonds={liveBonds} nodes={live.nodes} />}
            {live?.nodes.map((node) => (
              <LiveSphere
                key={node.nodeId}
                node={node}
                selected={node.nodeId === selected}
                onPick={onSelect}
              />
            ))}
          </>
        )}
        <ContactShadows
          position={[0, 0.01, 0]}
          opacity={0.2}
          scale={11}
          blur={2.4}
          far={6}
          resolution={512}
          frames={1}
        />
      </Suspense>

      <CameraRig focus={focus} resetView={resetView} />

      <OrbitControls
        makeDefault
        enablePan={false}
        enableDamping
        dampingFactor={0.08}
        minDistance={1.9}
        maxDistance={26}
        minPolarAngle={0.25}
        maxPolarAngle={Math.PI / 2.12}
      />
    </Canvas>
  );
}

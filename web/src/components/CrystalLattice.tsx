import {
  Component,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { Billboard, ContactShadows, Line, OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import type {
  LiveBond,
  LiveNode,
  LiveTotem,
  LiveYard,
  SphereNode,
  TotemCommand,
  WetPocket,
  Zone,
} from "../data";
import { meshBonds, nodeLayer, nodeState, nodeWord, type Layer } from "../lattice";

const SOLID = {
  green: "#5dbf8d",
  yellow: "#d9b85c",
  orange: "#e2a04f",
  red: "#e36a56",
  unknown: "#8c988f",
};

const STAGE = {
  background: "#071a14",
  fog: "#071a14",
  floor: "#0a2118",
  gridMajor: "#234433",
  gridMinor: "#142c21",
  shell: "#44331f",
  shellDark: "#332619",
  edge: "#c99862",
  cream: "#f4efe1",
  muted: "#9fb0a4",
  clay: "#d96a40",
  bond: "#355a47",
};

const CAMERA = {
  hero: { pos: new THREE.Vector3(7.0, 4.9, 7.8), target: new THREE.Vector3(0.02, 1.95, 0) },
  yard: { pos: new THREE.Vector3(7.7, 5.8, 9.0), target: new THREE.Vector3(0.05, 1.72, 0) },
  story: {
    surface: { pos: new THREE.Vector3(5.5, 6.5, 7.5), target: new THREE.Vector3(0, 3.0, 0) },
    mid: { pos: new THREE.Vector3(5.9, 4.3, 6.9), target: new THREE.Vector3(0, 1.85, 0) },
    bottom: { pos: new THREE.Vector3(5.5, 3.2, 6.7), target: new THREE.Vector3(0, 0.85, 0) },
  },
};

export type LatticeViewMode = "whole" | "exploded" | "cutaway";
export type SceneVariant = "yard" | "hero" | "story";

interface Props {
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
  viewMode?: LatticeViewMode;
  autoRotate?: boolean;
  pointerTilt?: boolean;
  storyLayer?: Exclude<Layer, "all"> | null;
  showMoistureLine?: boolean;
  showTotem?: boolean;
  showLabels?: boolean;
  sceneVariant?: SceneVariant;
  /** Receives the selected sphere position as a percentage of the canvas. */
  onFocusPoint?: (point: { x: number; y: number } | null) => void;
}

/**
 * Brick courses: alternating layers sit half a cell to the side, so no sphere
 * hides directly under the one above it. This changes only the drawing.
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

function courseLift(node: SphereNode, viewMode: LatticeViewMode): number {
  if (viewMode !== "exploded") return 0;
  if (node.layer === "SURFACE") return 1.25;
  if (node.layer === "MID") return 0.6;
  return 0;
}

/** A single filtered layer lifts clear of the husk so the cutaway never hides it. */
function layerLift(node: SphereNode, layer: Layer, viewMode: LatticeViewMode): number {
  const base = courseLift(node, viewMode);
  if (viewMode === "exploded" || layer === "all") return base;
  const own = nodeLayer(node);
  if (own !== layer) return base;
  if (own === "surface") return base + 0.8;
  if (own === "mid") return base + 0.42;
  return base + 0.24;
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
const claimedTaps = new WeakSet<Event>();

function LatticeNode({
  node,
  position,
  selected,
  dimmed,
  onPick,
  pingAt,
}: {
  node: SphereNode;
  position: [number, number, number];
  selected: boolean;
  dimmed: boolean;
  onPick: (id: string) => void;
  pingAt: number | null;
}) {
  const body = useRef<THREE.Group>(null);
  const hoverRing = useRef<THREE.MeshBasicMaterial>(null);
  const ripple = useRef<THREE.Mesh>(null);
  const press = useRef<{ x: number; y: number; at: number } | null>(null);
  const lift = useRef(0);
  const state = nodeState(node);
  const color = nodeColor(node);
  const critical = state === "critical";

  useFrame((_, delta) => {
    const targetLift = selected ? 0.52 : 0;
    lift.current += (targetLift - lift.current) * Math.min(1, delta * 7);
    if (body.current) {
      body.current.position.y = lift.current;
      const scale = selected ? 1.2 : dimmed ? 0.86 : 1;
      body.current.scale.setScalar(scale);
    }
    if (hoverRing.current) {
      const target = selected ? 0.85 : dimmed ? 0.12 : critical ? 0.5 : 0.28;
      hoverRing.current.opacity += (target - hoverRing.current.opacity) * Math.min(1, delta * 8);
    }
    if (ripple.current) {
      if (!pingAt) {
        ripple.current.visible = false;
      } else {
        const age = (Date.now() - pingAt) / 1000;
        const progress = Math.min(1, age / 1.6);
        ripple.current.visible = progress < 1;
        ripple.current.scale.setScalar(1 + progress * 2.8);
        (ripple.current.material as THREE.MeshBasicMaterial).opacity = 0.5 * (1 - progress);
      }
    }
  });

  return (
    <group position={position}>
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
          <sphereGeometry args={[0.34, 28, 28]} />
          <meshStandardMaterial
            color={color}
            emissive={color}
            emissiveIntensity={state === "unknown" || dimmed ? 0.02 : selected ? 0.34 : critical ? 0.32 : 0.1}
            roughness={state === "unknown" ? 0.92 : 0.56}
            metalness={0.03}
            transparent={dimmed}
            opacity={dimmed ? 0.24 : 1}
            depthWrite={!dimmed}
          />
        </mesh>
        <mesh rotation={[Math.PI / 2, 0, 0]} raycast={() => {}}>
          <torusGeometry args={[0.344, 0.011, 8, 40]} />
          <meshStandardMaterial
            color={STAGE.cream}
            transparent
            opacity={dimmed ? 0.06 : selected ? 0.55 : 0.2}
            roughness={0.6}
          />
        </mesh>
        {critical && !dimmed && (
          <mesh raycast={() => {}}>
            <sphereGeometry args={[0.58, 20, 20]} />
            <meshBasicMaterial color={SOLID.red} transparent opacity={0.14} depthWrite={false} />
          </mesh>
        )}
        {state === "unknown" && !dimmed && (
          <mesh rotation={[Math.PI / 2, 0, 0]} raycast={() => {}}>
            <torusGeometry args={[0.43, 0.012, 8, 36]} />
            <meshBasicMaterial color={SOLID.unknown} transparent opacity={0.45} depthWrite={false} />
          </mesh>
        )}
      </group>

      {selected && (
        <>
          <Billboard position={[0, 0.62, 0]}>
            <mesh raycast={() => {}}>
              <ringGeometry args={[0.5, 0.55, 56]} />
              <meshBasicMaterial color={STAGE.cream} transparent opacity={0.92} depthWrite={false} side={THREE.DoubleSide} />
            </mesh>
          </Billboard>
          <Line
            points={[
              [0, 0.56, 0],
              [0.5, 1.18, -0.4],
              [1.45, 1.18, -0.95],
            ]}
            color={STAGE.clay}
            lineWidth={1.2}
            transparent
            opacity={0.9}
            raycast={() => {}}
          />
        </>
      )}

      <mesh ref={ripple} raycast={() => {}} visible={false}>
        <sphereGeometry args={[0.44, 16, 16]} />
        <meshBasicMaterial color="#fff4d8" transparent opacity={0.45} depthWrite={false} />
      </mesh>

      <mesh rotation-x={-Math.PI / 2} position={[0, 0.03 - position[1], 0]} raycast={() => {}}>
        <ringGeometry args={[0.46, 0.55, 44]} />
        <meshBasicMaterial
          ref={hoverRing}
          color={dimmed ? SOLID.unknown : color}
          transparent
          opacity={0.28}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>

      {node.host && !dimmed && (
        <mesh rotation-x={-Math.PI / 2} position={[0, 0.04 - position[1], 0]} raycast={() => {}}>
          <ringGeometry args={[0.72, 0.79, 56]} />
          <meshBasicMaterial color={STAGE.cream} transparent opacity={0.45} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      )}

    </group>
  );
}

const LIVE_TONE = {
  ok: "#5b7a69",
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

function LiveSphere({
  node,
  selected,
  onPick,
}: {
  node: LiveNode;
  selected: boolean;
  onPick: (id: string) => void;
}) {
  const color = liveColor(node);
  const alerting = !node.stale && (node.latest.riskLevel === "RISK" || node.latest.riskLevel === "CRITICAL");
  const fixHalo =
    node.posSource === "mesh" && (node.fixConfidence ?? 0) < 0.4
      ? Math.max(0.18, node.fixErrorM ?? 0.6)
      : null;
  const staleRing = useMemo(
    () =>
      Array.from({ length: 33 }, (_, index) => {
        const angle = (index / 32) * Math.PI * 2;
        return new THREE.Vector3(Math.cos(angle) * 0.53, 0.03 - node.position[1], Math.sin(angle) * 0.53);
      }),
    [node.position],
  );

  return (
    <group position={node.position}>
      {fixHalo != null && (
        <mesh raycast={() => {}}>
          <sphereGeometry args={[fixHalo, 18, 18]} />
          <meshBasicMaterial color={SOLID.unknown} transparent opacity={0.14} depthWrite={false} />
        </mesh>
      )}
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
        <sphereGeometry args={[0.33, 26, 26]} />
        <meshStandardMaterial
          color={color}
          emissive={color}
          emissiveIntensity={alerting ? 0.34 : 0.08}
          roughness={node.stale ? 0.92 : 0.56}
          metalness={0.03}
        />
      </mesh>
      <mesh rotation={[Math.PI / 2, 0, 0]} raycast={() => {}}>
        <torusGeometry args={[0.334, 0.011, 8, 36]} />
        <meshStandardMaterial color={STAGE.cream} transparent opacity={selected ? 0.55 : 0.2} roughness={0.6} />
      </mesh>
      {selected && (
        <Billboard>
          <mesh raycast={() => {}}>
            <ringGeometry args={[0.48, 0.54, 48]} />
            <meshBasicMaterial color={STAGE.cream} transparent opacity={0.92} depthWrite={false} side={THREE.DoubleSide} />
          </mesh>
        </Billboard>
      )}
      <mesh rotation-x={-Math.PI / 2} raycast={() => {}}>
        <ringGeometry args={[0.44, 0.53, 40]} />
        <meshBasicMaterial color={color} transparent opacity={node.stale ? 0.26 : 0.44} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
      {node.stale && (
        <Line points={staleRing} color={SOLID.unknown} dashed dashSize={0.1} gapSize={0.09} lineWidth={1.3} transparent opacity={0.8} />
      )}
    </group>
  );
}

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
        <meshStandardMaterial color="#315342" roughness={0.55} />
      </mesh>
      <mesh position={[0, 1.48, 0]} raycast={() => {}}>
        <sphereGeometry args={[0.18, 18, 18]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={totem.alertActive ? 1.5 : 0.8} roughness={0.3} />
      </mesh>
      {totem.alertActive && (
        <mesh position={[0, 1.48, 0]} raycast={() => {}}>
          <sphereGeometry args={[0.34, 16, 16]} />
          <meshBasicMaterial color={color} transparent opacity={0.18} depthWrite={false} />
        </mesh>
      )}
    </group>
  );
}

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
            lineWidth={bond.tone === "ok" ? 1 : 1.7}
            transparent
            opacity={bond.tone === "ok" ? 0.48 : 0.85}
          />
        );
      })}
    </>
  );
}

function LiveWetPockets({ pockets }: { pockets: WetPocket[] }) {
  return (
    <>
      {pockets.map((pocket, index) => (
        <mesh key={`${pocket.x}:${pocket.z}:${index}`} position={[pocket.x, 0.2, pocket.z]} raycast={() => {}}>
          <boxGeometry args={[0.92, 0.3, 0.92]} />
          <meshBasicMaterial color={SOLID.red} transparent opacity={0.05 + pocket.wetness * 0.2} depthWrite={false} />
        </mesh>
      ))}
    </>
  );
}

interface OrbitHandle {
  target: THREE.Vector3;
  update: () => void;
}

function CameraDirector({
  cue,
  storyLayer,
  focusTarget,
  resetView,
  interrupt,
}: {
  cue: string;
  storyLayer: Exclude<Layer, "all"> | null;
  focusTarget: [number, number, number] | null;
  resetView: number;
  interrupt: number;
}) {
  const camera = useThree((state) => state.camera);
  const controls = useThree((state) => state.controls) as unknown as OrbitHandle | null;
  const focusRef = useRef(focusTarget);
  const storyRef = useRef(storyLayer);
  focusRef.current = focusTarget;
  storyRef.current = storyLayer;

  const animation = useRef<{
    from: THREE.Vector3;
    to: THREE.Vector3;
    fromTarget: THREE.Vector3;
    toTarget: THREE.Vector3;
    t: number;
    duration: number;
  } | null>(null);
  const lastReset = useRef(resetView);

  useEffect(() => {
    if (!controls) return;
    const target = focusRef.current;
    const layer = storyRef.current;
    let toPos: THREE.Vector3;
    let toTarget: THREE.Vector3;
    let duration = 0.9;

    if (target) {
      toTarget = new THREE.Vector3(...target);
      const direction = camera.position.clone().sub(toTarget);
      if (direction.lengthSq() < 0.01) direction.set(1, 0.8, 1);
      direction.y = Math.max(direction.y, 1.15);
      direction.normalize();
      toPos = toTarget.clone().addScaledVector(direction, 4.7);
      duration = 0.75;
    } else if (cue.startsWith("story")) {
      const preset = CAMERA.story[layer ?? "surface"];
      toPos = preset.pos.clone();
      toTarget = preset.target.clone();
    } else if (cue === "hero") {
      toPos = CAMERA.hero.pos.clone();
      toTarget = CAMERA.hero.target.clone();
    } else {
      toPos = CAMERA.yard.pos.clone();
      toTarget = CAMERA.yard.target.clone();
    }

    animation.current = {
      from: camera.position.clone(),
      to: toPos,
      fromTarget: controls.target.clone(),
      toTarget,
      t: 0,
      duration,
    };
    lastReset.current = resetView;
  }, [cue, resetView, controls, camera]);

  useEffect(() => {
    if (interrupt > 0) animation.current = null;
  }, [interrupt]);

  useFrame((_, delta) => {
    const flight = animation.current;
    if (!flight || !controls) return;
    flight.t = Math.min(1, flight.t + delta / flight.duration);
    const eased = 1 - (1 - flight.t) ** 5;
    camera.position.lerpVectors(flight.from, flight.to, eased);
    controls.target.lerpVectors(flight.fromTarget, flight.toTarget, eased);
    controls.update();
    if (flight.t >= 1) animation.current = null;
  });

  return null;
}

function TiltRig({ enabled, dragging, children }: { enabled: boolean; dragging: boolean; children: ReactNode }) {
  const group = useRef<THREE.Group>(null);
  useFrame(({ pointer }, delta) => {
    if (!group.current) return;
    const tx = enabled && !dragging ? pointer.x * 0.035 : 0;
    const ty = enabled && !dragging ? -pointer.y * 0.022 : 0;
    const k = Math.min(1, delta * 3);
    group.current.rotation.y += (tx - group.current.rotation.y) * k;
    group.current.rotation.x += (ty - group.current.rotation.x) * k;
  });
  return <group ref={group}>{children}</group>;
}

function FocusProjector({
  target,
  onPoint,
}: {
  target: [number, number, number] | null;
  onPoint?: (point: { x: number; y: number } | null) => void;
}) {
  const camera = useThree((state) => state.camera);
  const last = useRef("");
  const vector = useMemo(() => new THREE.Vector3(), []);

  useFrame(() => {
    if (!target || !onPoint) {
      if (last.current) {
        last.current = "";
        onPoint?.(null);
      }
      return;
    }
    vector.set(target[0], target[1], target[2]).project(camera);
    const x = (vector.x * 0.5 + 0.5) * 100;
    const y = (-vector.y * 0.5 + 0.5) * 100;
    const inside = vector.z < 1 && x > -5 && x < 105 && y > -5 && y < 105;
    const key = inside ? `${Math.round(x / 1.5)}:${Math.round(y / 1.5)}` : "out";
    if (key === last.current) return;
    last.current = key;
    onPoint?.(inside ? { x: Math.min(98, Math.max(2, x)), y: Math.min(96, Math.max(4, y)) } : null);
  });

  return null;
}

function seededRandom(seed: number) {
  let value = seed;
  return () => {
    value = (value * 16807) % 2147483647;
    return (value - 1) / 2147483646;
  };
}

const COPRA_COLORS = ["#6e4d2e", "#7f5a35", "#5b3f27", "#8b643a", "#4a3522", "#9a7145", "#c69762"];

interface Chunk {
  position: [number, number, number];
  scale: [number, number, number];
  rotation: [number, number, number];
  color: THREE.Color;
}

/** Open-front copra block with loose husk and copra pieces on its cut faces. */
function CopraBlock({ nodes }: { nodes: SphereNode[] }) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const chunks = useMemo<Chunk[]>(() => {
    const random = seededRandom(nodes.length ? 2703 : 27);
    const items: Chunk[] = [];
    const add = (
      count: number,
      pick: () => { position: [number, number, number]; scale?: [number, number, number] },
    ) => {
      for (let index = 0; index < count; index += 1) {
        const point = pick();
        const size = 0.42 + random() * 0.62;
        items.push({
          position: point.position,
          scale: point.scale ?? [size, 0.55 + random() * 0.55, 0.5 + random() * 0.6],
          rotation: [random() * Math.PI, random() * Math.PI, random() * Math.PI],
          color: new THREE.Color(COPRA_COLORS[Math.floor(random() * COPRA_COLORS.length)]),
        });
      }
    };

    add(44, () => ({
      position: [-2.35 + random() * 4.7, 0.35 + random() * 0.14, -2.22 + random() * 1.3],
    }));
    add(30, () => ({
      position: [-2.35 + random() * 4.7, 3.66 + random() * 0.1, -2.22 + random() * 1.1],
    }));
    add(34, () => ({
      position: [-2.32 + random() * 4.64, 0.32 + random() * 0.12, -2.18 + random() * 4.25],
      scale: [0.42 + random() * 0.52, 0.34 + random() * 0.3, 0.42 + random() * 0.55],
    }));
    add(30, () => ({
      position: [-2.58 + random() * 0.12, 0.5 + random() * 3.1, -2.15 + random() * 4.3],
    }));
    add(30, () => ({
      position: [2.46 + random() * 0.12, 0.5 + random() * 3.1, -2.15 + random() * 4.3],
    }));
    return items;
  }, [nodes.length]);

  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const dummy = new THREE.Object3D();
    chunks.forEach((chunk, index) => {
      dummy.position.set(...chunk.position);
      dummy.rotation.set(...chunk.rotation);
      dummy.scale.set(...chunk.scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(index, dummy.matrix);
      mesh.setColorAt(index, chunk.color);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [chunks]);

  return (
    <group>
      <mesh position={[0, 0.06, 0]} castShadow receiveShadow>
        <boxGeometry args={[5.6, 0.32, 5.0]} />
        <meshStandardMaterial color={STAGE.shellDark} roughness={1} metalness={0} />
      </mesh>
      <mesh position={[0, 1.95, -2.48]} castShadow receiveShadow>
        <boxGeometry args={[5.6, 3.9, 0.34]} />
        <meshStandardMaterial color={STAGE.shell} roughness={1} metalness={0} />
      </mesh>
      <mesh position={[-2.78, 1.95, 0]} castShadow receiveShadow>
        <boxGeometry args={[0.34, 3.9, 5.0]} />
        <meshStandardMaterial color={STAGE.shell} roughness={1} metalness={0} />
      </mesh>
      <mesh position={[2.78, 1.95, 0]} castShadow receiveShadow>
        <boxGeometry args={[0.34, 3.9, 5.0]} />
        <meshStandardMaterial color={STAGE.shell} roughness={1} metalness={0} />
      </mesh>
      <mesh position={[0, 3.9, -1.3]} castShadow receiveShadow>
        <boxGeometry args={[5.6, 0.3, 2.6]} />
        <meshStandardMaterial color={STAGE.shell} roughness={1} metalness={0} />
      </mesh>

      <instancedMesh ref={meshRef} args={[undefined, undefined, chunks.length]} castShadow receiveShadow>
        <dodecahedronGeometry args={[0.23, 0]} />
        <meshStandardMaterial color="#ffffff" roughness={0.98} metalness={0} />
      </instancedMesh>

      <Line
        points={[
          [-2.6, 0.23, 2.5],
          [2.6, 0.23, 2.5],
          [2.6, 3.76, 2.5],
          [2.6, 3.76, -0.02],
          [-2.6, 3.76, -0.02],
          [-2.6, 3.76, 2.5],
          [-2.6, 0.23, 2.5],
        ]}
        color={STAGE.edge}
        lineWidth={1}
        transparent
        opacity={0.42}
        raycast={() => {}}
      />
      <Line
        points={[
          [2.6, 3.76, -0.02],
          [2.6, 0.23, -0.02],
          [-2.6, 0.23, -0.02],
          [-2.6, 0.23, 2.5],
        ]}
        color={STAGE.edge}
        lineWidth={1}
        transparent
        opacity={0.22}
        raycast={() => {}}
      />
    </group>
  );
}

/** Thin clay moisture line: moves to the active layer and dips at a wet pocket. */
function MoistureLine3D({
  layer,
  wetness,
  wetX,
}: {
  layer: Exclude<Layer, "all"> | null;
  wetness: number;
  wetX: number;
}) {
  const SEGMENTS = 40;
  const line = useMemo(() => {
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array((SEGMENTS + 1) * 3);
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const material = new THREE.LineBasicMaterial({
      color: STAGE.clay,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    return new THREE.Line(geometry, material);
  }, []);
  const marker = useRef<THREE.Mesh>(null);
  const currentY = useRef(layer === "surface" ? 3.35 : layer === "mid" ? 2 : layer === "bottom" ? 0.7 : 2.55);

  useEffect(
    () => () => {
      line.geometry.dispose();
      (line.material as THREE.Material).dispose();
    },
    [line],
  );

  useFrame((_, delta) => {
    const targetY = layer === "surface" ? 3.48 : layer === "mid" ? 2.14 : layer === "bottom" ? 0.86 : 2.72;
    currentY.current += (targetY - currentY.current) * Math.min(1, delta * 3.2);
    const attribute = line.geometry.getAttribute("position") as THREE.BufferAttribute;
    const dip = wetness > 0 ? Math.min(0.55, 0.16 + wetness * 0.07) : 0;
    for (let index = 0; index <= SEGMENTS; index += 1) {
      const u = index / SEGMENTS;
      const x = -3.35 + u * 6.7;
      const pocket = Math.exp(-((x - wetX) ** 2) * 1.35);
      const wave = Math.sin(u * Math.PI * 3.2) * 0.027;
      const y = currentY.current + wave - dip * pocket;
      attribute.setXYZ(index, x, y, 2.62);
    }
    attribute.needsUpdate = true;
    if (marker.current) {
      const wave = Math.sin(Math.PI * 3.2) * 0.027;
      const pocket = Math.exp(-((3.35 - wetX) ** 2) * 1.35);
      marker.current.position.set(3.35, currentY.current + wave - dip * pocket, 2.62);
    }
  });

  return (
    <>
      <primitive object={line} />
      <mesh ref={marker} raycast={() => {}}>
        <sphereGeometry args={[0.055, 14, 14]} />
        <meshBasicMaterial color={STAGE.clay} transparent opacity={0.95} />
      </mesh>
    </>
  );
}

/** Clay frame around the active story layer. */
function LayerFrame({ layer }: { layer: Exclude<Layer, "all"> }) {
  const y = layer === "surface" ? 2.68 : layer === "mid" ? 1.38 : 0.08;
  return (
    <Line
      points={[
        [-2.45, y, 2.3],
        [2.45, y, 2.3],
        [2.45, y, -2.25],
        [-2.45, y, -2.25],
        [-2.45, y, 2.3],
      ]}
      color={STAGE.clay}
      lineWidth={1.3}
      transparent
      opacity={0.75}
      raycast={() => {}}
    />
  );
}

/** Data-driven wet front: a volume that grows where reported risk clusters. */
function WetFront({ nodes }: { nodes: SphereNode[] }) {
  const wet = useMemo(
    () => nodes.filter((node) => !node.raked && (node.riskLevel === "CRITICAL" || node.riskLevel === "RISK")),
    [nodes],
  );
  const group = useRef<THREE.Group>(null);
  const solid = useRef<THREE.MeshBasicMaterial>(null);
  const wire = useRef<THREE.MeshBasicMaterial>(null);
  const expand = useRef(0.65);
  const geometry = useMemo(() => {
    if (!wet.length) return null;
    const xs = wet.map((node) => node.position[0]);
    const ys = wet.map((node) => node.position[1]);
    const zs = wet.map((node) => node.position[2]);
    const center: [number, number, number] = [
      xs.reduce((a, b) => a + b, 0) / xs.length,
      ys.reduce((a, b) => a + b, 0) / ys.length,
      zs.reduce((a, b) => a + b, 0) / zs.length,
    ];
    const spread = (values: number[]) => Math.max(0.62, (Math.max(...values) - Math.min(...values)) / 2 + 0.72);
    return {
      center,
      scale: [spread(xs), Math.max(0.62, spread(ys) * 0.82), spread(zs)] as [number, number, number],
      critical: wet.some((node) => node.riskLevel === "CRITICAL"),
    };
  }, [wet]);

  useEffect(() => {
    expand.current = 0.65;
  }, [wet.length, geometry?.critical]);

  useFrame((_, delta) => {
    if (!group.current) return;
    expand.current += (1 - expand.current) * Math.min(1, delta * 2.4);
    group.current.scale.setScalar(expand.current);
    if (solid.current && geometry) solid.current.opacity = (geometry.critical ? 0.14 : 0.1) * expand.current;
    if (wire.current && geometry) wire.current.opacity = (geometry.critical ? 0.16 : 0.12) * expand.current;
  });

  if (!geometry) return null;
  const tone = geometry.critical ? SOLID.red : SOLID.orange;
  return (
    <group position={geometry.center}>
      <group ref={group}>
        <mesh scale={geometry.scale} raycast={() => {}}>
          <sphereGeometry args={[1, 28, 18]} />
          <meshBasicMaterial ref={solid} color={tone} transparent opacity={0.16} depthWrite={false} />
        </mesh>
        <mesh scale={[geometry.scale[0] * 1.04, geometry.scale[1] * 1.04, geometry.scale[2] * 1.04]} raycast={() => {}}>
          <sphereGeometry args={[1, 16, 10]} />
          <meshBasicMaterial ref={wire} color={tone} wireframe transparent opacity={0.22} depthWrite={false} />
        </mesh>
        {[-0.28, 0.28].map((offset) => (
          <mesh
            key={offset}
            rotation={[Math.PI / 2, 0, 0]}
            position={[0, offset * geometry.scale[1], 0]}
            scale={[geometry.scale[0] * 0.94, geometry.scale[2] * 0.94, 1]}
            raycast={() => {}}
          >
            <ringGeometry args={[0.92, 0.99, 48]} />
            <meshBasicMaterial color={tone} transparent opacity={0.34} depthWrite={false} side={THREE.DoubleSide} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

function YardTotem({ command }: { command: TotemCommand }) {
  const color = command.color === "GREEN" ? SOLID.green : command.color === "ORANGE" ? SOLID.orange : SOLID.red;
  return (
    <group position={[-3.95, 0, 2.7]}>
      <mesh position={[0, 0.2, 0]} castShadow>
        <boxGeometry args={[0.86, 0.38, 0.86]} />
        <meshStandardMaterial color="#17241d" roughness={0.72} />
      </mesh>
      <mesh position={[0, 1.12, 0]} castShadow>
        <boxGeometry args={[0.3, 1.48, 0.3]} />
        <meshStandardMaterial color="#315342" roughness={0.62} />
      </mesh>
      <mesh position={[0, 2.04, 0]} raycast={() => {}}>
        <sphereGeometry args={[0.23, 20, 20]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={command.alertActive ? 1.6 : 0.8} roughness={0.3} />
      </mesh>
      <mesh position={[0, 2.04, 0]} raycast={() => {}}>
        <sphereGeometry args={[0.45, 18, 18]} />
        <meshBasicMaterial color={color} transparent opacity={command.alertActive ? 0.2 : 0.08} depthWrite={false} />
      </mesh>
    </group>
  );
}

function LatticeBonds({ nodes, layer, viewMode }: { nodes: SphereNode[]; layer: Layer; viewMode: LatticeViewMode }) {
  const geometry = useMemo(() => {
    const visible = nodes.filter((node) => layer === "all" || nodeLayer(node) === layer);
    const index = new Map<string, SphereNode>();
    visible.forEach((node) => index.set(node.grid.join(":"), node));
    const normal: number[] = [];
    const hot: number[] = [];

    const point = (node: SphereNode): [number, number, number] => [
      node.position[0],
      node.position[1] + layerLift(node, layer, viewMode) + 0.12,
      node.position[2],
    ];

    visible.forEach((node) => {
      for (let axis = 0; axis < 3; axis += 1) {
        const next = [...node.grid];
        next[axis] += 1;
        const neighbour = index.get(next.join(":"));
        if (!neighbour) continue;
        const states = [nodeState(node), nodeState(neighbour)];
        const alerting = states.some((state) => state === "risk" || state === "critical" || state === "drying");
        (alerting ? hot : normal).push(...point(node), ...point(neighbour));
      }
    });

    const build = (positions: number[]) => {
      const buffer = new THREE.BufferGeometry();
      buffer.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      return buffer;
    };

    return { normal: build(normal), hot: build(hot) };
  }, [nodes, layer, viewMode]);

  useEffect(
    () => () => {
      geometry.normal.dispose();
      geometry.hot.dispose();
    },
    [geometry],
  );

  return (
    <>
      <lineSegments geometry={geometry.normal}>
        <lineBasicMaterial color={STAGE.bond} transparent opacity={0.5} depthWrite={false} />
      </lineSegments>
      <lineSegments geometry={geometry.hot}>
        <lineBasicMaterial color={SOLID.orange} transparent opacity={0.5} depthWrite={false} />
      </lineSegments>
    </>
  );
}

function SceneContents({
  nodes,
  totem,
  selected,
  onSelect,
  layer,
  pingedId,
  pingAt,
  live,
  showPlan,
  bondMode,
  viewMode,
  storyLayer,
  showMoistureLine,
  showTotem,
  autoRotate,
  pointerTilt,
  hovered,
  dragging,
  setDragging,
  setHasDragged,
  bumpInterrupt,
  resetView,
  interrupt,
  sceneVariant,
  onFocusPoint,
}: {
  nodes: SphereNode[];
  totem: TotemCommand;
  selected: string;
  onSelect: (id: string) => void;
  layer: Layer;
  pingedId: string | null;
  pingAt: number | null;
  live: LiveYard | null;
  showPlan: boolean;
  bondMode: "discovered" | "assigned";
  viewMode: LatticeViewMode;
  storyLayer: Exclude<Layer, "all"> | null;
  showMoistureLine: boolean;
  showTotem: boolean;
  autoRotate: boolean;
  pointerTilt: boolean;
  hovered: boolean;
  dragging: boolean;
  setDragging: (value: boolean) => void;
  setHasDragged: (value: boolean) => void;
  bumpInterrupt: () => void;
  resetView: number;
  interrupt: number;
  sceneVariant: SceneVariant;
  onFocusPoint?: (point: { x: number; y: number } | null) => void;
}) {
  const placed = useMemo(() => brickCourses(nodes), [nodes]);
  const visible = layer === "all" ? placed : placed.filter((node) => nodeLayer(node) === layer);
  const liveBonds = useMemo(() => {
    if (!live) return [];
    if (bondMode === "discovered" && live.nodes.some((node) => node.posSource === "mesh")) {
      return meshBonds(live.nodes);
    }
    return live.bonds;
  }, [live, bondMode]);

  const selectedNode = showPlan ? (placed.find((node) => node.id === selected) ?? null) : null;
  const selectedLive = !showPlan && live ? (live.nodes.find((node) => node.nodeId === selected) ?? null) : null;
  const focusTarget: [number, number, number] | null = selectedNode
    ? [
        selectedNode.position[0],
        selectedNode.position[1] + layerLift(selectedNode, layer, viewMode) + 0.46,
        selectedNode.position[2],
      ]
    : selectedLive
      ? [selectedLive.position[0], selectedLive.position[1] + 0.46, selectedLive.position[2]]
      : null;
  const focusPointTarget: [number, number, number] | null = selectedNode
    ? [selectedNode.position[0], selectedNode.position[1] + layerLift(selectedNode, layer, viewMode) + 0.18, selectedNode.position[2]]
    : selectedLive
      ? [selectedLive.position[0], selectedLive.position[1] + 0.2, selectedLive.position[2]]
      : null;

  const cue = focusTarget
    ? `focus:${selectedNode?.id ?? selectedLive?.nodeId}`
    : storyLayer
      ? `story:${storyLayer}`
      : sceneVariant === "hero"
        ? "hero"
        : "yard";

  const wet = placed.filter((node) => !node.raked && (node.riskLevel === "CRITICAL" || node.riskLevel === "RISK"));
  const wetXs = wet.map((node) => node.position[0]);
  const wetX = wetXs.length ? wetXs.reduce((a, b) => a + b, 0) / wetXs.length : 0;

  return (
    <>
      <color attach="background" args={[STAGE.background]} />
      <fog attach="fog" args={[STAGE.fog, 19, 48]} />
      <ambientLight intensity={0.62} color="#d5e2d7" />
      <directionalLight
        position={[7, 12, 8]}
        intensity={2.15}
        color="#ffe5c2"
        castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-7}
        shadow-camera-right={7}
        shadow-camera-top={7}
        shadow-camera-bottom={-7}
      />
      <directionalLight position={[-7, 4, -6]} intensity={0.7} color="#7fc8a2" />
      <directionalLight position={[0, 3, 9]} intensity={0.32} color="#efbd8e" />

      <Suspense fallback={null}>
        <mesh rotation-x={-Math.PI / 2} position={[0, -0.02, 0]} receiveShadow>
          <circleGeometry args={[12, 64]} />
          <meshStandardMaterial color={STAGE.floor} roughness={0.98} metalness={0.02} />
        </mesh>
        <gridHelper args={[16, 16, STAGE.gridMajor, STAGE.gridMinor]} position={[0, 0.004, 0]} />

        <TiltRig enabled={pointerTilt} dragging={dragging}>
          {showPlan ? (
            <>
              <CopraBlock nodes={placed} />
              {showTotem && <YardTotem command={totem} />}
              <LatticeBonds nodes={placed} layer={layer} viewMode={viewMode} />
              {storyLayer && <LayerFrame layer={storyLayer} />}
              <WetFront nodes={placed} />
              {visible.map((node) => {
                const lift = layerLift(node, layer, viewMode);
                const dimmed = Boolean(storyLayer) && nodeLayer(node) !== storyLayer;
                return (
                  <LatticeNode
                    key={node.id}
                    node={node}
                    position={[node.position[0], node.position[1] + lift, node.position[2]]}
                    selected={node.id === selected}
                    dimmed={dimmed}
                    onPick={onSelect}
                    pingAt={node.id === pingedId ? pingAt : null}
                  />
                );
              })}
            </>
          ) : (
            <>
              {live && (
                <>
                  <LiveHub totem={live.totem} />
                  <LiveWetPockets pockets={live.wetPockets ?? []} />
                  <LiveBonds bonds={liveBonds} nodes={live.nodes} />
                  {live.nodes.map((node) => (
                    <LiveSphere
                      key={node.nodeId}
                      node={node}
                      selected={node.nodeId === selected}
                      onPick={onSelect}
                    />
                  ))}
                </>
              )}
            </>
          )}
          {showMoistureLine && (
            <MoistureLine3D layer={storyLayer} wetness={wet.length} wetX={wetX} />
          )}
        </TiltRig>

        <ContactShadows position={[0, 0.012, 0]} opacity={0.36} scale={13} blur={2.6} far={7} resolution={512} frames={1} color="#020806" />
      </Suspense>

      <FocusProjector target={focusPointTarget} onPoint={onFocusPoint} />
      <CameraDirector
        cue={cue}
        storyLayer={storyLayer}
        focusTarget={focusTarget}
        resetView={resetView}
        interrupt={interrupt}
      />

      <OrbitControls
        makeDefault
        enablePan={false}
        enableDamping
        dampingFactor={0.08}
        autoRotate={autoRotate && !focusTarget && !hovered && !dragging}
        autoRotateSpeed={sceneVariant === "hero" ? 0.62 : 0.36}
        minDistance={1.9}
        maxDistance={26}
        minPolarAngle={0.26}
        maxPolarAngle={Math.PI / 2.1}
        onStart={() => {
          setDragging(true);
          setHasDragged(true);
          bumpInterrupt();
        }}
        onEnd={() => setDragging(false)}
      />
    </>
  );
}

class SceneErrorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

let cachedWebGL: boolean | null = null;
function webglAvailable(): boolean {
  if (cachedWebGL !== null) return cachedWebGL;
  try {
    const probe = document.createElement("canvas");
    cachedWebGL = Boolean(probe.getContext("webgl2") || probe.getContext("webgl"));
  } catch {
    cachedWebGL = false;
  }
  return cachedWebGL;
}

function LatticeFallback({ nodes, label }: { nodes: SphereNode[]; label?: string }) {
  const layers: Array<{ id: Exclude<Layer, "all">; title: string }> = [
    { id: "surface", title: "Surface" },
    { id: "mid", title: "Mid-core" },
    { id: "bottom", title: "Bottom" },
  ];
  return (
    <div className="lattice-fallback lattice-fallback-list" role="img" aria-label="Text plan of the heap">
      <strong>{label ?? "Text plan · 3D view unavailable"}</strong>
      {layers.map((item) => {
        const list = nodes.filter((node) => nodeLayer(node) === item.id);
        return (
          <div className="fallback-row" key={item.id}>
            <b>{item.title}</b>
            <div>
              {list.map((node) => (
                <span key={node.id} className={`fallback-node ${node.riskLevel.toLowerCase()}`}>
                  {node.id} · {nodeWord(node)}
                </span>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function CrystalLattice(props: Props) {
  const {
    nodes,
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
    viewMode = "whole",
    autoRotate = true,
    pointerTilt = false,
    storyLayer = null,
    showMoistureLine = false,
    showTotem = true,
    sceneVariant = "yard",
    onFocusPoint,
  } = props;

  const shellRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(true);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [hasDragged, setHasDragged] = useState(false);
  const [interrupt, setInterrupt] = useState(0);
  const [webgl] = useState(webglAvailable);

  useEffect(() => {
    const element = shellRef.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        setVisible(entries[0]?.isIntersecting ?? true);
      },
      { threshold: 0.01 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setHasDragged(false);
  }, [resetView]);

  const fallback = <LatticeFallback nodes={nodes} label="Text plan · 3D view unavailable" />;

  if (!webgl) {
    return <div className="lattice-host is-fallback">{fallback}</div>;
  }

  return (
    <div
      ref={shellRef}
      className="lattice-host"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => {
        setHovered(false);
        setDragging(false);
      }}
    >
      <SceneErrorBoundary fallback={<div className="lattice-host is-fallback">{fallback}</div>}>
        <Canvas
          frameloop={visible ? "always" : "never"}
          shadows={{ type: THREE.PCFShadowMap }}
          dpr={[1, 2]}
          camera={{ position: [8.2, 5.8, 9.2], fov: 40, near: 0.1, far: 90 }}
          gl={{ antialias: true, powerPreference: "high-performance" }}
        >
          <SceneContents
            nodes={nodes}
            totem={totem}
            selected={selected}
            onSelect={onSelect}
            layer={layer}
            pingedId={pingedId}
            pingAt={pingAt}
            live={live}
            showPlan={showPlan}
            bondMode={bondMode}
            viewMode={viewMode}
            storyLayer={storyLayer}
            showMoistureLine={showMoistureLine}
            showTotem={showTotem}
            autoRotate={autoRotate && !hasDragged}
            pointerTilt={pointerTilt}
            hovered={hovered}
            dragging={dragging}
            setDragging={setDragging}
            setHasDragged={setHasDragged}
            bumpInterrupt={() => setInterrupt((value) => value + 1)}
            resetView={resetView}
            interrupt={interrupt}
            sceneVariant={sceneVariant}
            onFocusPoint={onFocusPoint}
          />
        </Canvas>
      </SceneErrorBoundary>
    </div>
  );
}

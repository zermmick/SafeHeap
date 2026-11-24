import { Suspense, useMemo, useRef } from "react";
import { Canvas, useFrame, type ThreeEvent } from "@react-three/fiber";
import { ContactShadows, Edges, Html, OrbitControls, RoundedBox, Text } from "@react-three/drei";
import * as THREE from "three";
import type { SphereNode, TotemCommand, Zone } from "../data";

export type Layer = "all" | "surface" | "mid" | "bottom";
export type NodeState = "stable" | "risk" | "critical" | "drying";

const SOLID = {
  green: "#22C55E",
  yellow: "#EAB308",
  orange: "#F97316",
  red: "#EF4444",
};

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
  if (node.riskLevel === "NORMAL") return "stable";
  if (node.raked) return "drying";
  return node.riskLevel === "CRITICAL" ? "critical" : "risk";
}

export function nodeColor(node: SphereNode): string {
  const state = nodeState(node);
  if (state === "stable") return SOLID.green;
  if (state === "drying") return node.riskLevel === "CRITICAL" ? SOLID.red : SOLID.yellow;
  if (state === "critical") return SOLID.red;
  return SOLID.orange;
}

export function nodeWord(node: SphereNode): string {
  const state = nodeState(node);
  if (state === "stable") return "Stable";
  if (state === "drying") return "Raked · drying";
  if (state === "critical") return "Critical";
  return "Needs raking";
}

function LatticeNode({
  node,
  selected,
  onSelect,
  pingAt,
}: {
  node: SphereNode;
  selected: boolean;
  onSelect: (id: string) => void;
  pingAt: number | null;
}) {
  const body = useRef<THREE.Group>(null);
  const halo = useRef<THREE.MeshBasicMaterial>(null);
  const hoverRing = useRef<THREE.MeshBasicMaterial>(null);
  const ripple = useRef<THREE.Mesh>(null);
  const state = nodeState(node);
  const color = nodeColor(node);
  const alerting = state === "risk" || state === "critical";

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (body.current) {
      const pulse = alerting ? 1.15 + Math.sin(t * 4.2) * 0.15 : 1;
      body.current.scale.setScalar(pulse * (selected ? 1.14 : 1));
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

  const select = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    onSelect(node.id);
  };

  return (
    <group position={node.position}>
      <group ref={body}>
        <mesh
          onClick={select}
          onPointerOver={(event) => {
            event.stopPropagation();
            document.body.style.cursor = "pointer";
          }}
          onPointerOut={() => {
            document.body.style.cursor = "auto";
          }}
          castShadow
        >
          <sphereGeometry args={[0.36, 22, 22]} />
          <meshStandardMaterial
            color={color}
            emissive={color}
            emissiveIntensity={alerting ? 0.95 : selected ? 0.55 : 0.26}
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

      {(selected || alerting) && (
        <Html position={[0, 0.78, 0]} center distanceFactor={11} zIndexRange={[20, 0]} style={{ pointerEvents: "none" }}>
          <div className={`node-label ${state} ${selected ? "selected" : ""}`}>
            <b>{node.id}</b>
            <span>{nodeWord(node)}</span>
          </div>
        </Html>
      )}
    </group>
  );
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
        const alerting = nodeState(node) !== "stable" || nodeState(neighbour) !== "stable";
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

function HeapShell() {
  return (
    <group position={[0, 1.95, 0]}>
      <RoundedBox args={[6.9, 3.9, 5.9]} radius={0.22} smoothness={2} raycast={() => {}}>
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
    <group position={[3.6, 0, 3.45]}>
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
      <Html position={[0, 2.75, 0]} center distanceFactor={11} style={{ pointerEvents: "none" }}>
        <div className="node-label gateway">
          <b>Yard totem</b>
          <span>{command.color}{command.alertActive ? " · alert" : " · clear"}</span>
        </div>
      </Html>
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
}: {
  nodes: SphereNode[];
  zones: Zone[];
  totem: TotemCommand;
  selected: string;
  onSelect: (id: string) => void;
  layer: Layer;
  pingedId: string | null;
  pingAt: number | null;
}) {
  const visible = layer === "all" ? nodes : nodes.filter((node) => nodeLayer(node) === layer);

  return (
    <Canvas
      shadows={{ type: THREE.PCFShadowMap }}
      dpr={[1, 1.65]}
      camera={{ position: [9.6, 8.9, 11.2], fov: 40, near: 0.1, far: 80 }}
      gl={{ antialias: true }}
    >
      <color attach="background" args={["#eee5d3"]} />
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
        <HeapShell />
        <YardTotem command={totem} />
        <LatticeBonds nodes={nodes} layer={layer} />
        {visible.map((node) => (
          <LatticeNode
            key={node.id}
            node={node}
            selected={node.id === selected}
            onSelect={onSelect}
            pingAt={node.id === pingedId ? pingAt : null}
          />
        ))}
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

      <OrbitControls
        makeDefault
        target={[0, 1.9, 0]}
        enablePan={false}
        minDistance={7.5}
        maxDistance={24}
        minPolarAngle={0.25}
        maxPolarAngle={Math.PI / 2.12}
      />
    </Canvas>
  );
}

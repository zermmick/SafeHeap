import type { SphereNode } from "./data";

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

export function nodeWord(node: SphereNode): string {
  const state = nodeState(node);
  if (node.simulated) {
    if (state === "stable") return "Demo sample";
    if (state === "drying") return "Demo rake recorded";
    return state === "critical" ? "Demo critical" : "Demo watch";
  }
  if (state === "stable") return "Within prototype band";
  if (state === "unknown") return "Awaiting moisture";
  if (state === "drying") return "Raked · drying";
  if (state === "critical") return "Prototype critical line";
  return "Prototype watch line";
}

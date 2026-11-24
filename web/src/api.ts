import type {
  BatchMeta,
  CollectionSource,
  CollectionSummary,
  MeshGeometry,
  Mode,
  Point,
  SphereNode,
  TotemCommand,
  Zone,
} from "./data";

export const BATCH_ID = "POLLACHI-2026-11-B04";

export interface BatchResponse {
  batch: BatchMeta;
  zones: Zone[];
  nodes: SphereNode[];
  totem: TotemCommand;
  collection: CollectionSummary;
  mesh: MeshGeometry;
  curve: Point[];
  risk: number | null;
  mode: Mode;
}

export interface IngestResult {
  batchId: string;
  accepted: number;
  duplicates: number;
  schemaVersion: number;
}

export interface RakeResult {
  node: SphereNode;
  totem: TotemCommand;
}

export interface PingResult {
  ok: boolean;
  simulated: boolean;
  nodeId: string;
}

export interface CollectResult {
  node: SphereNode;
  collection: CollectionSummary;
  totem: TotemCommand;
}

export type DemoAction = "risk" | "critical" | "dry" | "auto" | "collect" | "reset-collection";

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? "").trim().replace(/\/+$/, "");

function apiUrl(path: string): string {
  return `${API_BASE_URL}${path}`;
}

async function parse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let message = `API returned ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep the status message
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

export async function fetchBatch(mode: Mode, signal?: AbortSignal): Promise<BatchResponse> {
  const query = new URLSearchParams({ mode });
  const response = await fetch(apiUrl(`/api/batches/${BATCH_ID}?${query}`), { signal });
  return parse<BatchResponse>(response);
}

export async function rakeNode(id: string, mode: Mode): Promise<RakeResult> {
  const response = await fetch(apiUrl(`/api/heap/nodes/${encodeURIComponent(id)}/rake?mode=${mode}`), {
    method: "POST",
  });
  return parse<RakeResult>(response);
}

export async function collectNode(
  id: string,
  mode: Mode,
  source: CollectionSource = "QR",
): Promise<CollectResult> {
  const response = await fetch(apiUrl(`/api/heap/nodes/${encodeURIComponent(id)}/collect?mode=${mode}`), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source }),
  });
  return parse<CollectResult>(response);
}

export async function pingNode(id: string): Promise<PingResult> {
  const response = await fetch(apiUrl(`/api/heap/nodes/${encodeURIComponent(id)}/ping`), { method: "POST" });
  return parse<PingResult>(response);
}

export async function runDemo(action: DemoAction, mode: Mode): Promise<{ autoRealert: boolean }> {
  const response = await fetch(apiUrl(`/api/heap/demo/${action}?mode=${mode}`), { method: "POST" });
  return parse<{ autoRealert: boolean }>(response);
}

export async function ingest(
  batchId: string,
  snapshots: Array<{ nodeId: string; seq: number }>,
): Promise<IngestResult> {
  const response = await fetch(apiUrl("/api/ingest"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ schemaVersion: 1, batchId, snapshots }),
  });
  return parse<IngestResult>(response);
}

export async function health(
  signal?: AbortSignal,
): Promise<{ status: string; service: string; version: string; storage: "mongodb" | "local-json" }> {
  const response = await fetch(apiUrl("/api/health"), { signal });
  return parse(response);
}

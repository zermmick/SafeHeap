#!/usr/bin/env python3
"""Forward a totem hub's USB serial JSON to SafeHeap, and commands back.

The hub firmware prints two kinds of JSON line:

* one telemetry frame per sphere (the flat shape in docs/hub-http-contract.md),
  posted to /api/heap/telemetry;
* one `neighbors` line per anchor-free radio round, batched and posted to
  /api/mesh-round. The bridge sends the dashboard's last fix as `previous`, so
  the solver only re-solves the spheres whose links moved, and a captured dry
  baseline as `baseline`, so residual loss becomes a wet-pocket map.

    python tools/hub-bridge.py --port COM5 --base-url http://127.0.0.1:8080

It polls /api/heap/state once a second and writes the dashboard totem colour
(G/Y/R) and any queued find-me ping (PING:SH-01) back to the hub.

Dry baseline, for the RF residual map:

    # once, with the heap dry: record this fix as the reference geometry
    python tools/hub-bridge.py --port COM5 --baseline dry.json --capture-baseline

    # afterwards every round reports wet pockets against that geometry
    python tools/hub-bridge.py --port COM5 --baseline dry.json

Only pyserial is required:  pip install pyserial
Set SAFEHEAP_TOKEN (or --token) when the API was started with an ingest token.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request

try:
    import serial  # type: ignore
except ImportError:  # pragma: no cover - the message is the point
    sys.exit("pyserial is missing: pip install pyserial")


TOTEM_TO_COMMAND = {"GREEN": "G", "ORANGE": "Y", "YELLOW": "Y", "RED": "R"}


def request_json(url: str, token: str | None, method: str = "GET", payload: dict | None = None):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=data, method=method)
    if payload is not None:
        request.add_header("content-type", "application/json")
    if token:
        request.add_header("x-safeheap-token", token)
    try:
        with urllib.request.urlopen(request, timeout=3) as response:
            body = response.read().decode("utf-8", "replace")
            return response.status, json.loads(body) if body else {}
    except urllib.error.HTTPError as error:
        body = error.read().decode("utf-8", "replace")
        return error.code, {"error": body}
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as error:
        return None, {"error": str(error)}


def open_serial(port: str, baud: int):
    while True:
        try:
            link = serial.Serial(port, baud, timeout=0.2)
            print(f"[OK] {port} open at {baud} baud")
            return link
        except serial.SerialException as error:
            print(f"[WAIT] {port}: {error}")
            time.sleep(2)


def mesh_positions(state: dict) -> dict[str, list[float]]:
    """The last anchor-free fix per sphere, from a /api/heap/state view."""
    positions = {}
    for node in state.get("nodes") or []:
        if not isinstance(node, dict) or node.get("posSource") != "mesh":
            continue
        position = node.get("position")
        node_id = node.get("nodeId")
        if node_id and isinstance(position, list) and len(position) == 3:
            positions[node_id] = [float(value) for value in position]
    return positions


def load_baseline(path: str | None) -> dict[str, list[float]]:
    if not path:
        return {}
    try:
        with open(path, "r", encoding="utf-8") as handle:
            raw = json.load(handle)
    except FileNotFoundError:
        return {}
    except (OSError, json.JSONDecodeError) as error:
        print(f"[WARN] baseline {path}: {error}; continuing without it")
        return {}
    positions: dict[str, list[float]] = {}
    for label, value in (raw.items() if isinstance(raw, dict) else []):
        if isinstance(value, list) and len(value) >= 3:
            positions[str(label)] = [float(value[0]), float(value[1]), float(value[2])]
        elif isinstance(value, dict) and "x" in value and "z" in value:
            positions[str(label)] = [float(value["x"]), 0.0, float(value["z"])]
    if positions:
        print(f"[OK] dry baseline {path}: {len(positions)} spheres")
    return positions


def save_baseline(path: str, positions: dict[str, list[float]]) -> bool:
    try:
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(positions, handle, indent=2, sort_keys=True)
            handle.write("\n")
        return True
    except OSError as error:
        print(f"[WARN] could not write baseline {path}: {error}")
        return False


def post_rounds(
    base: str,
    token: str | None,
    rounds: list[dict],
    previous: dict[str, list[float]],
    baseline: dict[str, list[float]],
):
    """One `/api/mesh-round` POST carrying every queued hub round."""
    payload: dict = {"rounds": rounds}
    for round_ in rounds:
        hub = round_.get("hub_id") or round_.get("hubId")
        if hub:
            payload["hubId"] = hub
        if isinstance(round_.get("round"), int):
            payload["round"] = round_["round"]
    if previous:
        payload["previous"] = previous
    if baseline:
        payload["baseline"] = baseline
    return request_json(f"{base}/api/mesh-round", token, "POST", payload)


def mesh_summary(solution: dict) -> str:
    nodes = solution.get("nodeCount", 0)
    error = solution.get("localizationErrorM")
    error_text = "no error yet" if error is None else f"+/-{float(error):.2f} m"
    notes = [f"{solution.get('rounds', 1)} rounds"]
    if solution.get("deltaSolve"):
        notes.append(f"delta, {len(solution.get('moved') or [])} moved")
    if solution.get("tomography"):
        notes.append(f"{len(solution.get('wetPockets') or [])} wet cells")
    return f"{nodes} spheres {error_text} | " + " | ".join(notes)


def main() -> None:
    parser = argparse.ArgumentParser(description="SafeHeap hub serial bridge")
    parser.add_argument("--port", required=True, help="COM5 on Windows, /dev/cu.usbserial-... on macOS")
    parser.add_argument("--baud", type=int, default=115200)
    parser.add_argument(
        "--base-url",
        default=os.environ.get("SAFEHEAP_BASE_URL", "http://127.0.0.1:8080"),
        help="API origin; use the deployed URL for a hosted demo",
    )
    parser.add_argument("--token", default=os.environ.get("SAFEHEAP_TOKEN", ""))
    parser.add_argument(
        "--mesh-batch",
        type=int,
        default=3,
        help="radio rounds per /api/mesh-round POST; 1 posts every round",
    )
    parser.add_argument(
        "--mesh-wait",
        type=float,
        default=5.0,
        help="seconds a partial mesh batch waits for more rounds",
    )
    parser.add_argument(
        "--baseline",
        default="",
        help="dry-round positions (label -> [x, y, z]) used for the wet-pocket map",
    )
    parser.add_argument(
        "--capture-baseline",
        action="store_true",
        help="write this run's first fix to --baseline, then use it as the dry reference",
    )
    parser.add_argument(
        "--once",
        action="store_true",
        help="forward available lines and poll state once, then exit (wiring check)",
    )
    args = parser.parse_args()
    if args.capture_baseline and not args.baseline:
        parser.error("--capture-baseline needs --baseline PATH")
    args.mesh_batch = max(1, args.mesh_batch)

    base = args.base_url.rstrip("/")
    token = args.token.strip() or None
    link = open_serial(args.port, args.baud)
    baseline = load_baseline(args.baseline)
    previous: dict[str, list[float]] = {}
    mesh_queue: list[dict] = []
    mesh_since = 0.0
    last_color = None
    last_ping_ms = None
    last_poll = 0.0
    forwarded = 0
    print(f"[OK] bridging {args.port} -> {base}")

    def flush_mesh() -> None:
        nonlocal mesh_queue, mesh_since, baseline
        if not mesh_queue:
            return
        batch = mesh_queue
        mesh_queue = []
        mesh_since = 0.0
        status, body = post_rounds(base, token, batch, previous, baseline)
        if status is None:
            print(f"[ERR] mesh round -> {body.get('error')}")
            return
        if status >= 400:
            print(f"[REJECT {status}] mesh round -> {body.get('error', body)}")
            return
        print(f"[FIX] {mesh_summary(body)}")
        if args.capture_baseline and not baseline:
            captured = {
                node["label"]: node["position"]
                for node in body.get("positions") or []
                if isinstance(node, dict) and "label" in node
            }
            if captured and save_baseline(args.baseline, captured):
                baseline = captured
                print(
                    f"[OK] dry baseline captured -> {args.baseline} "
                    f"({len(captured)} spheres); later rounds map wet pockets against it"
                )

    try:
        while True:
            line = link.readline().decode("utf-8", errors="ignore").strip()
            if line.startswith("{"):
                try:
                    payload = json.loads(line)
                except json.JSONDecodeError:
                    print(f"[SKIP] not JSON: {line[:80]}")
                    payload = None
                if payload is not None and "neighbors" in payload:
                    mesh_queue.append(payload)
                    mesh_since = mesh_since or time.time()
                    print(
                        f"[MESH] round {payload.get('round', '?')} queued "
                        f"({len(mesh_queue)}/{args.mesh_batch})"
                    )
                elif payload is not None:
                    status, body = request_json(
                        f"{base}/api/heap/telemetry", token, "POST", payload
                    )
                    forwarded += 1
                    node = payload.get("node_id") or payload.get("nodeId") or "?"
                    moisture = payload.get("moisture_wb", payload.get("moistureWb", "?"))
                    if status is None:
                        print(f"[ERR] {node} -> {body.get('error')}")
                    elif status >= 400:
                        print(f"[REJECT {status}] {node} -> {body.get('error', body)}")
                    else:
                        print(f"[TX] {node} MC={moisture}% -> {status}  ({forwarded} packets)")

            now = time.time()
            if mesh_queue and (
                len(mesh_queue) >= args.mesh_batch
                or now - mesh_since >= args.mesh_wait
            ):
                flush_mesh()

            if now - last_poll >= 1.0:
                last_poll = now
                status, state = request_json(f"{base}/api/heap/state", token)
                if status != 200:
                    if status is not None:
                        print(f"[ERR] state -> {status} {state.get('error', '')}")
                else:
                    # The dashboard's own fix is the best `previous` a round
                    # can get; no fix yet means the next solve is cold.
                    previous = mesh_positions(state)

                    color = (state.get("totem") or {}).get("color")
                    command = TOTEM_TO_COMMAND.get(color or "")
                    if command and color != last_color:
                        link.write((command + "\n").encode())
                        link.flush()
                        last_color = color
                        print(f"[RX] totem {color} -> hub '{command}'")

                    ping = state.get("pendingPing") or {}
                    requested = ping.get("requestedAtMs")
                    if ping.get("nodeId") and requested and requested != last_ping_ms:
                        link.write((f"PING:{ping['nodeId']}\n").encode())
                        link.flush()
                        last_ping_ms = requested
                        print(f"[RX] find-me -> hub 'PING:{ping['nodeId']}'")

            # `--once` drains the serial buffer and exits on the first read that
            # times out, so a wiring check forwards every queued line.
            if args.once and not line:
                flush_mesh()
                break
    except KeyboardInterrupt:
        print("\n[STOP] bridge closed")
    except serial.SerialException as error:
        print(f"[ERR] serial link lost: {error}. Restart the bridge.")
    finally:
        link.close()
        if mesh_queue:
            print(f"[WARN] {len(mesh_queue)} unsent mesh round(s)")


if __name__ == "__main__":
    main()

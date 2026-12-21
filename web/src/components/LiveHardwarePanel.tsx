import type { LiveNode, LiveYard, Mode, ReadingHistory, RiskLevel } from "../data";
import Sparkline from "./Sparkline";

interface Props {
  live: LiveYard | null;
  history: ReadingHistory | null;
  mode: Mode;
  onPing: (nodeId: string) => void;
  busy: boolean;
  onRecalibrate: () => void;
  recalBusy: boolean;
  recalNotice: string;
}

function ageLabel(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
}

function chipClass(node: LiveNode): string {
  if (node.stale) return "unknown";
  return riskClass(node.latest.riskLevel);
}

function riskClass(risk: RiskLevel): string {
  if (risk === "CRITICAL") return "critical";
  if (risk === "RISK") return "risk";
  if (risk === "NORMAL") return "stable";
  return "unknown";
}

function riskWord(node: LiveNode): string {
  if (node.stale) return "Stale packet";
  if (node.latest.riskLevel === "CRITICAL") return "Critical";
  if (node.latest.riskLevel === "RISK") return "Watch";
  if (node.latest.riskLevel === "NORMAL") return "Within band";
  return "No decision";
}

function reading(value: number | null, suffix: string, digits = 1): string {
  return value == null ? "—" : `${value.toFixed(digits)}${suffix}`;
}

export default function LiveHardwarePanel({
  live,
  history,
  mode,
  onPing,
  busy,
  onRecalibrate,
  recalBusy,
  recalNotice,
}: Props) {
  const nodes = live?.nodes ?? [];
  const stale = nodes.filter((node) => node.stale).length;
  const offline = nodes.length === 0 || stale === nodes.length;
  const lastSeen = live?.lastPacketMs == null ? "no packet yet" : ageLabel(live.serverNowMs - live.lastPacketMs);

  return (
    <section className="live-panel" aria-label="Live hub hardware">
      <div className="drawer-lead">
        <p>
          {nodes.length === 0
            ? "No packets yet."
            : `${nodes.length} sphere${nodes.length === 1 ? "" : "s"} · last packet ${lastSeen}${
                live?.localizationErrorM == null ? "" : ` · ±${live.localizationErrorM.toFixed(2)} m`
              }`}
        </p>
        <span className={offline || stale ? "state-word unknown" : "state-word green"}>
          <i aria-hidden="true" />
          {offline ? "Offline" : stale ? `${stale} stale` : "Streaming"}
        </span>
      </div>

      <div className="live-actions">
        <button
          className="btn btn-primary"
          onClick={onRecalibrate}
          disabled={recalBusy || offline}
          title={offline ? "Hub is offline; nothing to recalibrate" : "Send RECAL:ALL to the hub"}
        >
          {recalBusy ? "Sending…" : "Recalibrate all"}
        </button>
      </div>

      {recalNotice && (
        <p className="live-notice" role="status">
          {recalNotice}
        </p>
      )}

      {offline && (
        <div className="calm-empty">
          <span className="eyebrow">NO LIVE PACKETS</span>
          <h3>Hub offline</h3>
          <p>Commands stay disabled until a sphere reports.</p>
        </div>
      )}

      <div className="live-list">
        {nodes.map((node) => {
          const series = history?.series.find((item) => item.nodeId === node.nodeId) ?? null;
          return (
            <article key={node.nodeId} className={`live-node ${node.stale ? "stale" : riskClass(node.latest.riskLevel)}`}>
              <header>
                <strong>{node.nodeId}</strong>
                <span className={`node-state-chip ${chipClass(node)}`}>{riskWord(node)}</span>
              </header>
              <dl className="live-grid">
                <div><dt>Moisture</dt><dd>{reading(node.latest.moistureWetBasisPct, "% wb")}</dd></div>
                <div><dt>Temperature</dt><dd>{node.latest.temperatureC == null ? "—" : `${node.latest.temperatureC.toFixed(1)} °C`}</dd></div>
                <div><dt>Air RH</dt><dd>{reading(node.latest.humidityPct, "%")}</dd></div>
                <div><dt>From hub</dt><dd>{node.distanceM == null ? "No RSSI" : `${(node.distanceM * 100).toFixed(0)} cm`}</dd></div>
                <div><dt>Hub signal</dt><dd>{node.smoothedRssiDbm == null ? "—" : `${Math.round(node.smoothedRssiDbm)} dBm`}</dd></div>
                <div><dt>Contact pads</dt><dd>{node.latest.activePads} / 4</dd></div>
                <div><dt>Last packet</dt><dd>{ageLabel(node.ageMs)}</dd></div>
                <div><dt>Packets kept</dt><dd>{node.samples}</dd></div>
              </dl>
              <div className="live-spark">
                <span className="spark-label">History · {series?.points.length ?? 0} reports</span>
                <Sparkline points={series?.points ?? []} mode={mode} />
              </div>
              <div className="live-actions">
                <span className="fineprint">
                  {node.posSource === "mesh"
                    ? `Mesh fix · ±${(node.fixErrorM ?? 0).toFixed(2)} m · confidence ${Math.round((node.fixConfidence ?? 0) * 100)}%`
                    : node.latest.rssiDropDb == null
                      ? "No peer-link reading"
                      : `Peer drop ${node.latest.rssiDropDb.toFixed(1)} dB`}
                </span>
                <button className="btn btn-ghost" onClick={() => onPing(node.nodeId)} disabled={busy}>
                  {busy ? "Sending…" : "Find sphere"}
                </button>
              </div>
            </article>
          );
        })}
      </div>

      {live && live.bonds.length > 0 && (
        <div className="live-bonds">
          <h3>Radio bonds</h3>
          <div>
            {live.bonds.map((bond) => (
              <span key={`${bond.from}-${bond.to}`} className={`live-bond ${bond.tone}`}>
                {bond.from} ↔ {bond.to}: {bond.rssiDropDb == null ? "no peer reading" : `${bond.rssiDropDb.toFixed(1)} dB drop`}
              </span>
            ))}
          </div>
        </div>
      )}

      <p className="fineprint">
        Positions are estimates. Silent for {Math.round((live?.staleAfterMs ?? 10_000) / 1000)}s = stale.
      </p>
    </section>
  );
}

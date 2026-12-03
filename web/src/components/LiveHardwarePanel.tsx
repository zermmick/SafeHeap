import type { LiveNode, LiveYard, Mode, ReadingHistory, RiskLevel } from "../data";
import Sparkline from "./Sparkline";

interface Props {
  live: LiveYard | null;
  history: ReadingHistory | null;
  mode: Mode;
  onPing: (nodeId: string) => void;
  busy: boolean;
}

function ageLabel(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
}

/** The chip classes the plan lattice already uses for its states. */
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

/**
 * The live half of the yard: what the hub forwarded, the distance its radio
 * implies, and the one command the page can send back to the hardware.
 */
export default function LiveHardwarePanel({ live, history, mode, onPing, busy }: Props) {
  if (!live || live.nodes.length === 0) return null;
  const stale = live.nodes.filter((node) => node.stale).length;
  const lastSeen = live.lastPacketMs == null ? "no packet yet" : ageLabel(live.serverNowMs - live.lastPacketMs);

  return (
    <section className="panel live-panel" aria-label="Live hub hardware">
      <div className="panel-head compact">
        <div>
          <h2>Live hardware</h2>
          <p>
            {live.nodes.length} sphere{live.nodes.length === 1 ? "" : "s"} from the hub · last packet {lastSeen}
            {live.localizationErrorM == null
              ? ""
              : ` · mesh error ±${live.localizationErrorM.toFixed(2)} m`}
          </p>
        </div>
        <span className={stale ? "muted" : "online"}>
          <i className={`status-dot ${stale ? "WATCH" : "GREEN"}`} />
          {stale ? `${stale} stale` : "Streaming"}
        </span>
      </div>

      <div className="live-list">
        {live.nodes.map((node) => {
          const series = history?.series.find((item) => item.nodeId === node.nodeId) ?? null;
          return (
          <article key={node.nodeId} className={`live-node ${node.stale ? "stale" : riskClass(node.latest.riskLevel)}`}>
            <header>
              <strong>{node.nodeId}</strong>
              <span className={`node-state-chip ${chipClass(node)}`}>{riskWord(node)}</span>
            </header>
            <dl className="live-grid">
              <div>
                <dt>Moisture</dt>
                <dd>{reading(node.latest.moistureWetBasisPct, "% wb")}</dd>
              </div>
              <div>
                <dt>Temperature</dt>
                <dd>{node.latest.temperatureC == null ? "—" : `${node.latest.temperatureC.toFixed(1)} °C`}</dd>
              </div>
              <div>
                <dt>Air RH</dt>
                <dd>{reading(node.latest.humidityPct, "%")}</dd>
              </div>
              <div>
                <dt>From hub</dt>
                <dd>{node.distanceM == null ? "No RSSI" : `${(node.distanceM * 100).toFixed(0)} cm`}</dd>
              </div>
              <div>
                <dt>Hub signal</dt>
                <dd>{node.smoothedRssiDbm == null ? "—" : `${Math.round(node.smoothedRssiDbm)} dBm`}</dd>
              </div>
              <div>
                <dt>Contact pads</dt>
                <dd>{node.latest.activePads} / 4</dd>
              </div>
              <div>
                <dt>Last packet</dt>
                <dd>{ageLabel(node.ageMs)}</dd>
              </div>
              <div>
                <dt>Packets kept</dt>
                <dd>{node.samples}</dd>
              </div>
            </dl>
            <div className="live-spark">
              <span className="spark-label">
                Moisture history · {series?.points.length ?? 0}{" "}
                report{(series?.points.length ?? 0) === 1 ? "" : "s"}
              </span>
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
                Find sphere
              </button>
            </div>
          </article>
          );
        })}
      </div>

      {live.bonds.length > 0 && (
        <div className="live-bonds">
          {live.bonds.map((bond) => (
            <span key={`${bond.from}-${bond.to}`} className={`live-bond ${bond.tone}`}>
              {bond.from} ↔ {bond.to}:{" "}
              {bond.rssiDropDb == null ? "no peer reading" : `${bond.rssiDropDb.toFixed(1)} dB drop`}
            </span>
          ))}
        </div>
      )}

      <p className="fineprint">
        Mesh fixes are relative to the hub, not a survey; a low-confidence fix is a soft halo, not a crisp dot. A sphere silent for{" "}
        {Math.round(live.staleAfterMs / 1000)} s is drawn as a grey ring and stops driving the totem.
      </p>
    </section>
  );
}

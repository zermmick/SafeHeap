import { useEffect, useState } from "react";
import "../sample-ingest.css";
import {
  beginLogin,
  collectCustomerSphere,
  createCustomerBatch,
  deployCustomerSphere,
  fetchCurrentUser,
  fetchCustomerBatch,
  listCustomerBatches,
  listCustomerGateways,
  logoutCurrentUser,
  registerCustomerSphere,
  removeCustomerSphere,
  type AuthenticatedUser,
  type CreateCustomerBatchRequest,
  type CustomerBatchDetail,
  type CustomerCollectionSource,
  type CustomerGateway,
  type CustomerReading,
} from "../api";
import type { CustomerBatchRecord, Mode } from "../data";

function makeBatchId(): string {
  const bytes = new Uint8Array(4);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  return `HEAP-${Date.now().toString(36).toUpperCase()}-${suffix}`;
}

function timeLabel(ms: number | null): string {
  if (ms == null) return "—";
  return new Date(ms).toLocaleString();
}

function latestReadingLabel(reading: CustomerReading | undefined): string {
  if (!reading) return "—";
  const parts: string[] = [];
  if (reading.moistureWetBasisPct != null) {
    parts.push(`${reading.moistureWetBasisPct.toFixed(1)}% moisture`);
  }
  if (reading.temperatureC != null) parts.push(`${reading.temperatureC.toFixed(1)} °C`);
  if (reading.riskLevel) parts.push(reading.riskLevel);
  return parts.length > 0 ? parts.join(" · ") : "—";
}

export default function CustomerSetupPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [user, setUser] = useState<AuthenticatedUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [tenantId, setTenantId] = useState("");
  const [form, setForm] = useState({
    batchId: makeBatchId(),
    customer: "",
    heap: "",
    yard: "",
    cropMode: "copra" as Mode,
    weightKg: "",
    plannedSpheres: "",
  });
  const [hardwareId, setHardwareId] = useState("");
  const [label, setLabel] = useState("");
  const [source, setSource] = useState<CustomerCollectionSource>("MANUAL");
  const [batches, setBatches] = useState<CustomerBatchRecord[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<CustomerBatchDetail | null>(null);
  const [gateways, setGateways] = useState<CustomerGateway[]>([]);
  const [onlineWindowSeconds, setOnlineWindowSeconds] = useState(300);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const activeMemberships =
    user?.memberships.filter((membership) => membership.status === "active") ?? [];
  // Signing in is all the hardware workspace needs: when the account has no
  // admin-provisioned membership the API resolves the open workspace tenant.
  // The embedded Hardware tab needs no account: signed-out visitors work in the
  // API's open demo workspace. The separate setup page keeps requiring sign-in.
  const workspaceReady = embedded ? !authLoading : Boolean(user && tenantId);
  const canManage = !authLoading && workspaceReady;

  useEffect(() => {
    let active = true;
    fetchCurrentUser()
      .then((current) => {
        if (!active) return;
        setUser(current);
        const memberships = current?.memberships.filter((membership) => membership.status === "active") ?? [];
        if (memberships.length === 1) setTenantId(memberships[0].customerId);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Could not check sign-in status");
      })
      .finally(() => {
        if (active) setAuthLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    setBatches([]);
    setSelectedId("");
    setDetail(null);
    if (!workspaceReady) return;

    let active = true;
    listCustomerBatches(tenantId)
      .then((list) => {
        if (!active) return;
        setBatches(list.batches);
        setSelectedId((current) =>
          current && list.batches.some((batch) => batch.id === current)
            ? current
            : (list.batches[0]?.id ?? ""),
        );
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Could not load customer batches");
      });
    return () => {
      active = false;
    };
  }, [workspaceReady, tenantId]);

  useEffect(() => {
    setGateways([]);
    if (!workspaceReady) return;
    let active = true;
    listCustomerGateways(tenantId)
      .then((list) => {
        if (!active) return;
        setGateways(list.gateways);
        setOnlineWindowSeconds(list.onlineWindowSeconds);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Could not load customer hubs");
      });
    return () => {
      active = false;
    };
  }, [workspaceReady, tenantId]);

  function patchForm(patch: Partial<typeof form>) {
    setForm((current) => ({ ...current, ...patch }));
  }

  useEffect(() => {
    if (!workspaceReady || !selectedId) {
      setDetail(null);
      return;
    }
    let active = true;
    fetchCustomerBatch(selectedId, tenantId)
      .then((next) => {
        if (active) setDetail(next);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Could not load batch");
      });
    return () => {
      active = false;
    };
  }, [selectedId, workspaceReady, tenantId]);

  // Keep the sphere table live while the workspace is open: registered hardware
  // reports on its own schedule, so the counts and readings must move without a
  // manual refresh.
  useEffect(() => {
    if (!embedded || !workspaceReady || !selectedId) return;
    const timer = window.setInterval(() => {
      fetchCustomerBatch(selectedId, tenantId)
        .then((next) => setDetail(next))
        .catch(() => {
          // The next tick retries; manual refresh still reports the error.
        });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [embedded, selectedId, workspaceReady, tenantId]);

  async function refreshBatches() {
    if (!workspaceReady) return;
    const list = await listCustomerBatches(tenantId);
    setBatches(list.batches);
    setSelectedId((current) =>
      current && list.batches.some((batch) => batch.id === current)
        ? current
        : (list.batches[0]?.id ?? ""),
    );
  }

  async function handleRefresh() {
    if (!workspaceReady) return;
    setBusy(true);
    setError("");
    try {
      await refreshBatches();
      const hubs = await listCustomerGateways(tenantId);
      setGateways(hubs.gateways);
      setOnlineWindowSeconds(hubs.onlineWindowSeconds);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not list customer batches");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreate() {
    if (!workspaceReady) {
      setError("Choose a customer to register hardware");
      return;
    }
    const plannedText = form.plannedSpheres.trim();
    const plannedSpheres = Number(plannedText);
    const weight = form.weightKg.trim();
    if (!form.customer.trim() || !form.heap.trim() || !form.yard.trim()) {
      setError("Customer, heap and yard are required");
      return;
    }
    if (!plannedText) {
      setError("Enter the planned sphere count");
      return;
    }
    if (!Number.isInteger(plannedSpheres) || plannedSpheres < 1 || plannedSpheres > 500) {
      setError("Sphere count must be between 1 and 500");
      return;
    }
    if (weight && (!Number.isFinite(Number(weight)) || Number(weight) <= 0)) {
      setError("Weight must be positive when supplied");
      return;
    }

    setBusy(true);
    setError("");
    const body: CreateCustomerBatchRequest = {
      batchId: form.batchId,
      customer: form.customer,
      heap: form.heap,
      yard: form.yard,
      cropMode: form.cropMode,
      weightKg: weight ? Number(weight) : null,
      plannedSpheres,
    };
    try {
      const result = await createCustomerBatch(body, tenantId);
      setSelectedId(result.batch.id);
      setDetail(await fetchCustomerBatch(result.batch.id, tenantId));
      setBatches((current) => [result.batch, ...current]);
      setForm({
        batchId: makeBatchId(),
        customer: "",
        heap: "",
        yard: "",
        cropMode: form.cropMode,
        weightKg: "",
        plannedSpheres: "",
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create batch");
    } finally {
      setBusy(false);
    }
  }

  async function handleRegister() {
    // Signed-out visitors work in the API's open workspace, so an empty tenant
    // is not a reason to skip the request.
    if (!selectedId || !hardwareId.trim()) return;
    setBusy(true);
    setError("");
    try {
      const result = await registerCustomerSphere(
        selectedId,
        { hardwareId, label: label.trim() || null },
        tenantId,
      );
      setDetail((current) =>
        current
          ? {
              ...current,
              spheres: [...current.spheres, result.sphere],
              counts: result.counts,
            }
          : current,
      );
      setHardwareId("");
      setLabel("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not register sphere");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeploy(sphereHardwareId: string) {
    if (!workspaceReady || !selectedId) return;
    setBusy(true);
    setError("");
    try {
      const result = await deployCustomerSphere(selectedId, sphereHardwareId, tenantId);
      setDetail((current) =>
        current
          ? {
              ...current,
              spheres: current.spheres.map((sphere) =>
                sphere.id === result.sphere.id ? result.sphere : sphere,
              ),
              counts: result.counts,
            }
          : current,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record deployment");
    } finally {
      setBusy(false);
    }
  }

  async function handleRemove(sphereHardwareId: string) {
    if (!workspaceReady || !selectedId) return;
    const confirmed = globalThis.confirm?.(
      `Remove ${sphereHardwareId} from this batch? The registration cannot be restored.`,
    );
    if (!confirmed) return;
    setBusy(true);
    setError("");
    try {
      const result = await removeCustomerSphere(selectedId, sphereHardwareId, tenantId);
      setDetail((current) =>
        current
          ? {
              ...current,
              spheres: current.spheres.filter((sphere) => sphere.hardwareId !== sphereHardwareId),
              counts: result.counts,
            }
          : current,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the sphere");
    } finally {
      setBusy(false);
    }
  }

  async function handleCollect(sphereHardwareId: string) {
    if (!workspaceReady || !selectedId) return;
    setBusy(true);
    setError("");
    try {
      const result = await collectCustomerSphere(selectedId, sphereHardwareId, source, tenantId);
      setDetail((current) =>
        current
          ? {
              ...current,
              spheres: current.spheres.map((sphere) =>
                sphere.id === result.sphere.id ? result.sphere : sphere,
              ),
              counts: result.counts,
            }
          : current,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record recovery");
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    setBusy(true);
    setError("");
    try {
      await logoutCurrentUser();
      setUser(null);
      setTenantId("");
      setBatches([]);
      setSelectedId("");
      setDetail(null);
      setGateways([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign out");
    } finally {
      setBusy(false);
    }
  }

  const atPlannedCount = detail
    ? detail.counts.registered >= detail.batch.plannedSpheres
    : false;

  return (
    <main className={embedded ? "sample-page sample-embedded" : "sample-page"}>
      {embedded ? null : (
      <header className="sample-head">
        <div>
          <p className="eyebrow">SafeHeap · customer setup</p>
          <h1>Batch setup and sphere registration</h1>
          <p className="sample-lede">
            Create a heap batch with a customer-defined sphere count, then register each physical sphere by its
            stable hardware ID. Only registered hardware can upload telemetry, and accepted packets update Last
            report. Coordinates are intentionally absent. Recovery is a separate explicit event; a sphere that
            stops reporting is never treated as collected.
          </p>
        </div>
        <a className="btn btn-ghost" href="/">
          Back to demo dashboard
        </a>
      </header>
      )}

      {embedded ? (
        <header className="sample-head">
          <div>
            <p className="eyebrow">SafeHeap · hardware</p>
            <h1>Register hardware and watch it report</h1>
            <p className="sample-lede">
              Only registered hardware can upload telemetry. Every accepted packet updates the sphere&apos;s last
              report and latest reading, and this table refreshes on its own every few seconds.
            </p>
          </div>
        </header>
      ) : null}
      {embedded && error ? <p className="sample-error">{error}</p> : null}
      {embedded && !authLoading ? (
        <p className="sample-empty">
          {user
            ? "Signed in. These batches and spheres belong to the open demo workspace."
            : "Signed out · open demo workspace. Batches and spheres you add here are visible to everyone on this demo."}
        </p>
      ) : null}

      {embedded ? null : (
      <div className="sample-card" style={{ marginBottom: "var(--s6)" }}>
        <div className="sample-card-head">
          <div>
            <h2>Customer account</h2>
            <p>Sign in to access customer batches. The API checks your customer membership on every request.</p>
          </div>
          {user ? (
            <div className="sample-actions">
              <button className="btn btn-ghost" onClick={handleRefresh} disabled={busy || !canManage}>
                Refresh batches
              </button>
              <button className="btn btn-ghost" onClick={handleLogout} disabled={busy}>
                Sign out
              </button>
            </div>
          ) : null}
        </div>
        {authLoading ? <p className="sample-empty">Checking your sign-in status…</p> : null}
        {!authLoading && !user ? (
          <div className="sample-actions">
            <p className="sample-empty">Sign in with your SafeHeap account to continue.</p>
            <button className="btn btn-primary" onClick={() => beginLogin("/customer-setup.html")}>
              Sign in
            </button>
          </div>
        ) : null}
        {!authLoading && user && activeMemberships.length === 0 ? (
          <p className="sample-error">
            This account has no active customer access yet. Ask a SafeHeap administrator to provision a membership.
          </p>
        ) : null}
        {!authLoading && activeMemberships.length > 1 ? (
          <label className="sample-field">
            <span>Customer</span>
            <select value={tenantId} onChange={(event) => setTenantId(event.target.value)}>
              <option value="">Choose a customer</option>
              {activeMemberships.map((membership) => (
                <option key={membership.customerId} value={membership.customerId}>
                  {membership.customerId}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {!authLoading && activeMemberships.length === 1 ? (
          <p className="sample-empty">Customer access: {activeMemberships[0].customerId}</p>
        ) : null}
        {error ? <p className="sample-error">{error}</p> : null}
      </div>
      )}

      <div className="sample-grid">
        <section className="sample-card">
          <div className="sample-card-head">
            <div>
              <h2>New customer batch</h2>
              <p>Batch ID is generated in the browser; the server rejects duplicate IDs.</p>
            </div>
          </div>

          <label className="sample-field">
            <span>Batch ID</span>
            <input value={form.batchId} onChange={(event) => patchForm({ batchId: event.target.value })} />
          </label>
          <label className="sample-field">
            <span>Customer</span>
            <input value={form.customer} onChange={(event) => patchForm({ customer: event.target.value })} />
          </label>
          <label className="sample-field">
            <span>Heap name</span>
            <input value={form.heap} onChange={(event) => patchForm({ heap: event.target.value })} />
          </label>
          <label className="sample-field">
            <span>Yard</span>
            <input value={form.yard} onChange={(event) => patchForm({ yard: event.target.value })} />
          </label>
          <div className="sample-grid">
            <label className="sample-field">
              <span>Crop mode</span>
              <select
                value={form.cropMode}
                onChange={(event) => patchForm({ cropMode: event.target.value as Mode })}
              >
                <option value="copra">Copra</option>
                <option value="peat">Coco peat</option>
              </select>
            </label>
            <label className="sample-field">
              <span>Planned spheres</span>
              <input
                type="number"
                min={1}
                max={500}
                required
                value={form.plannedSpheres}
                onChange={(event) => patchForm({ plannedSpheres: event.target.value })}
              />
            </label>
          </div>
          <label className="sample-field">
            <span>Batch weight kg (optional)</span>
            <input
              type="number"
              min={1}
              value={form.weightKg}
              onChange={(event) => patchForm({ weightKg: event.target.value })}
            />
          </label>

          <div className="sample-actions">
            <button className="btn btn-primary" onClick={handleCreate} disabled={busy || !canManage}>
              Create batch
            </button>
          </div>
        </section>

        <section className="sample-card">
          <div className="sample-card-head">
            <div>
              <h2>Saved batches</h2>
              <p>{batches.length} batch{batches.length === 1 ? "" : "es"} in MongoDB.</p>
            </div>
          </div>

          {batches.length === 0 ? (
            <p className="sample-empty">No customer batches found.</p>
          ) : (
            <table className="sample-table">
              <thead>
                <tr><th>Heap</th><th>Batch ID</th><th>Planned</th></tr>
              </thead>
              <tbody>
                {batches.map((batch) => (
                  <tr key={batch.id}>
                    <td>
                      <button
                        className="btn btn-ghost"
                        onClick={() => setSelectedId(batch.id)}
                        disabled={batch.id === selectedId}
                      >
                        {batch.heap}
                      </button>
                    </td>
                    <td>{batch.id}</td>
                    <td>{batch.plannedSpheres}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {detail ? (
            <>
              <div className="sample-metrics">
                <div><span>Planned</span><b>{detail.counts.planned}</b></div>
                <div><span>Registered</span><b>{detail.counts.registered}</b></div>
                <div><span>Deployed</span><b>{detail.counts.deployed}</b></div>
                <div><span>Reporting</span><b>{detail.counts.reporting}</b></div>
                <div><span>Recovered</span><b>{detail.counts.collected}</b></div>
                <div><span>Still to recover</span><b>{detail.counts.stillToRecover}</b></div>
              </div>

              <h3 className="sample-subhead">Register a sphere</h3>
              <label className="sample-field">
                <span>Stable hardware ID</span>
                <input
                  value={hardwareId}
                  onChange={(event) => setHardwareId(event.target.value)}
                />
              </label>
              <label className="sample-field">
                <span>Label (optional)</span>
                <input value={label} onChange={(event) => setLabel(event.target.value)} />
              </label>
              <div className="sample-actions">
                <button
                  className="btn btn-primary"
                  onClick={handleRegister}
                  disabled={busy || !canManage || !hardwareId.trim() || atPlannedCount}
                >
                  {atPlannedCount ? "Sphere count reached" : "Register sphere"}
                </button>
              </div>

              <h3 className="sample-subhead">Registered spheres</h3>
              {detail.spheres.length === 0 ? (
                <p className="sample-empty">No spheres registered for this batch.</p>
              ) : (
                <table className="sample-table">
                  <thead>
                    <tr>
                      <th>Hardware ID</th>
                      <th>Deployment</th>
                      <th>Last report</th>
                      <th>Latest reading</th>
                      <th>Recovery</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {detail.spheres.map((sphere) => (
                      <tr key={sphere.id}>
                        <td>
                          <b>{sphere.hardwareId}</b>
                          {sphere.label ? <div className="sample-empty">{sphere.label}</div> : null}
                        </td>
                        <td>
                          {sphere.deployedAtMs == null ? "Not deployed" : timeLabel(sphere.deployedAtMs)}
                        </td>
                        <td>{timeLabel(sphere.lastReportingAtMs)}</td>
                        <td>
                          {latestReadingLabel(
                            detail.readings?.find(
                              (reading) => reading.nodeId === sphere.hardwareId,
                            ),
                          )}
                        </td>
                        <td>
                          {sphere.collectedAtMs == null
                            ? "Not recovered"
                            : `${sphere.collectionSource ?? "MANUAL"} · ${timeLabel(sphere.collectedAtMs)}`}
                        </td>
                        <td>
                          <div className="sample-actions">
                            <button
                              className="btn btn-ghost"
                              onClick={() => handleDeploy(sphere.hardwareId)}
                              disabled={
                                busy ||
                                !canManage ||
                                sphere.deployedAtMs != null ||
                                sphere.collectedAtMs != null
                              }
                            >
                              Record deployment
                            </button>
                            <button
                              className="btn btn-ghost"
                              onClick={() => handleCollect(sphere.hardwareId)}
                              disabled={busy || !canManage || sphere.collectedAtMs != null}
                            >
                              Record recovery
                            </button>
                            <button
                              className="btn btn-ghost"
                              onClick={() => handleRemove(sphere.hardwareId)}
                              disabled={busy || !canManage || sphere.lastReportingAtMs != null}
                              title={
                                sphere.lastReportingAtMs != null
                                  ? "A sphere that has reported readings keeps its record"
                                  : "Remove this registration"
                              }
                            >
                              Remove
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              <label className="sample-field">
                <span>Recovery source</span>
                <select
                  value={source}
                  onChange={(event) => setSource(event.target.value as CustomerCollectionSource)}
                >
                  <option value="MANUAL">Manual</option>
                  <option value="QR">QR</option>
                  <option value="NFC">NFC</option>
                  <option value="GATEWAY">Gateway</option>
                </select>
              </label>
            </>
          ) : (
            <p className="sample-empty">Select a batch to see its saved sphere records.</p>
          )}
        </section>
      </div>

      <section className="sample-card" style={{ marginTop: "var(--s6)" }}>
        <div className="sample-card-head">
          <div>
            <h2>Hubs</h2>
            <p>
              A hub credential is enrolled by a SafeHeap administrator and uploads under its own token. Online
              means the hub sent a heartbeat inside the API's {onlineWindowSeconds}-second window.
            </p>
          </div>
          {user ? (
            <button className="btn btn-ghost" onClick={handleRefresh} disabled={busy || !canManage}>
              Refresh hubs
            </button>
          ) : null}
        </div>
        {!user ? (
          <p className="sample-empty">Sign in to see the hubs enrolled for this customer.</p>
        ) : gateways.length === 0 ? (
          <p className="sample-empty">No hubs are enrolled for this customer yet.</p>
        ) : (
          <table className="sample-table">
            <thead>
              <tr>
                <th>Hub</th>
                <th>Status</th>
                <th>Last heartbeat</th>
                <th>Firmware</th>
                <th>Queued readings</th>
              </tr>
            </thead>
            <tbody>
              {gateways.map((gateway) => (
                <tr key={gateway.hubId}>
                  <td>
                    <b>{gateway.hubId}</b>
                  </td>
                  <td>
                    {gateway.online ? "Online" : "Offline"}
                    {gateway.status === "revoked" ? " \u00b7 revoked" : ""}
                  </td>
                  <td>{timeLabel(gateway.lastSeenAtMs)}</td>
                  <td>{gateway.firmwareVersion ?? "\u2014"}</td>
                  <td>{gateway.queueDepth ?? "\u2014"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <footer className="sample-card" style={{ marginTop: "var(--s6)" }}>
        <p className="sample-lede">
          No batch count, grid, or sphere identity comes from the demo model. Customer records are scoped by the
          authenticated account on the Rust API. Hardware uploads use a separate gateway credential.
        </p>
        <a className="btn btn-ghost" href="/sample-ingest.html">
          Open the separate ingest test
        </a>
      </footer>
    </main>
  );
}

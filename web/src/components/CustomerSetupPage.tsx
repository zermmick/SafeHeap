import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import "../sample-ingest.css";
import {
  collectCustomerSphere,
  createCustomerBatch,
  deployCustomerSphere,
  enrollCustomerGateway,
  fetchCurrentUser,
  fetchCustomerBatch,
  listCustomerBatches,
  listCustomerGateways,
  registerCustomerSphere,
  removeCustomerSphere,
  revokeCustomerGateway,
  type AuthenticatedUser,
  type CreateCustomerBatchRequest,
  type CustomerBatchDetail,
  type CustomerCollectionSource,
  type CustomerGateway,
  type CustomerReading,
} from "../api";
import type { CustomerBatchRecord, Mode, SphereNode, TotemCommand } from "../data";

const CrystalLattice = lazy(() => import("./CrystalLattice"));

function makeBatchId(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const hour = String(now.getHours()).padStart(2, "0");
  const minute = String(now.getMinutes()).padStart(2, "0");
  return `POLLACHI-${year}-${month}-B${day}${hour}${minute}`;
}

function tableTime(ms: number | null): string {
  if (ms == null) return "—";
  return new Date(ms).toLocaleString(undefined, {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function latestReadingLabel(reading: CustomerReading | undefined): string {
  if (!reading) return "—";
  const parts: string[] = [];
  if (reading.moistureWetBasisPct != null) parts.push(`${reading.moistureWetBasisPct.toFixed(1)}% moisture`);
  if (reading.temperatureC != null) parts.push(`${reading.temperatureC.toFixed(1)} °C`);
  if (reading.riskLevel) parts.push(reading.riskLevel);
  return parts.length > 0 ? parts.join(" · ") : "—";
}

/** 27 empty lattice positions. This is geometry only, never a reading. */
function makePreviewNodes(): SphereNode[] {
  const nodes: SphereNode[] = [];
  const layers: Array<{ layer: SphereNode["layer"]; y: number }> = [
    { layer: "SURFACE", y: 3.35 },
    { layer: "MID", y: 2 },
    { layer: "BOTTOM", y: 0.7 },
  ];
  layers.forEach((item, layerIndex) => {
    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 3; col += 1) {
        const zone = `${["A", "B", "C"][row]}${col + 1}`;
        nodes.push({
          id: `${zone}-${layerIndex + 1}`,
          zone,
          layer: item.layer,
          grid: [col, row, layerIndex],
          position: [-1.5 + col * 1.5, item.y, -1.5 + row * 1.5],
          offsetM: [0, 0, 0],
          distanceM: 0,
          host: false,
          moisture: null,
          temperature: null,
          telemetry: null,
          riskLevel: "UNKNOWN",
          riskSource: "unknown",
          deviceId: null,
          bootId: null,
          seq: null,
          capturedAtMs: null,
          receivedAtMs: null,
          timestampQuality: null,
          qualityFlags: [],
          calculationVersion: null,
          simulated: false,
          raked: false,
          rakedAtMs: null,
          moistureAtRake: null,
          detected: false,
          lastSeenMs: null,
          collected: false,
          collectedAtMs: null,
          collectionSource: null,
        });
      }
    }
  });
  return nodes;
}

const PREVIEW_NODES = makePreviewNodes();
const PREVIEW_TOTEM: TotemCommand = {
  color: "GREEN",
  alertActive: false,
  activeAlertNodes: [],
  realertSecs: 7200,
  autoRealert: false,
  serverNowMs: 0,
};

function AssembledHeap({ registered, planned }: { registered: number; planned: number }) {
  const nodes = useMemo(() => PREVIEW_NODES.slice(0, Math.min(registered, PREVIEW_NODES.length)), [registered]);
  return (
    <div className="hw-preview" aria-label="Heap assembly illustration">
      <div className="hw-preview-head">
        <span className="eyebrow">ASSEMBLY PREVIEW</span>
        <span>{registered} / {planned} registered</span>
      </div>
      <div className="hw-preview-canvas">
        <Suspense fallback={<div className="scene-fallback"><span>Loading assembly preview…</span></div>}>
          <CrystalLattice
            nodes={nodes}
            zones={[]}
            totem={PREVIEW_TOTEM}
            selected=""
            onSelect={() => undefined}
            layer="all"
            pingedId={null}
            pingAt={null}
            showLabels={false}
            showTotem={false}
            showMoistureLine
            pointerTilt
            sceneVariant="hero"
            viewMode="whole"
          />
        </Suspense>
        {nodes.length === 0 && <p className="hw-preview-empty">Register a sphere. It snaps into the lattice.</p>}
      </div>
      <p className="hw-preview-note">
        Illustration only · first {PREVIEW_NODES.length} positions. Grey means no reading yet. Not live data.
      </p>
    </div>
  );
}

const BUILDER_STEPS = [
  { id: 1, label: "Create batch", hint: "Name the heap" },
  { id: 2, label: "Register sphere", hint: "Add hardware" },
  { id: 3, label: "Receive packets", hint: "Watch it report" },
];

export default function CustomerSetupPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [user, setUser] = useState<AuthenticatedUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [tenantId, setTenantId] = useState("");
  const [step, setStep] = useState<1 | 2 | 3>(1);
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
  const [hubId, setHubId] = useState("");
  const [hubBusy, setHubBusy] = useState(false);
  const [issued, setIssued] = useState<{ hubId: string; credential: string } | null>(null);
  const [revokeTarget, setRevokeTarget] = useState("");
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [registerError, setRegisterError] = useState("");
  const [notice, setNotice] = useState("");
  const [lastRegistered, setLastRegistered] = useState<string | null>(null);

  const workspaceReady = embedded ? !authLoading : Boolean(user && tenantId);
  const canManage = !authLoading && workspaceReady;
  const maxStep = detail ? 3 : selectedId ? 2 : 1;

  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
  }, [step]);

  useEffect(() => {
    let active = true;
    fetchCurrentUser()
      .then((current) => {
        if (!active) return;
        setUser(current);
        const memberships = current?.memberships.filter((membership) => membership.status === "active") ?? [];
        if (memberships.length === 1) setTenantId(memberships[0].customerId);
      })
      .catch(() => {
        // The open demo workspace still works; the API reports write failures.
      })
      .finally(() => {
        if (active) setAuthLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (!workspaceReady) return;
    listCustomerBatches(tenantId)
      .then((list) => {
        if (!active) return;
        setBatches(list.batches);
        setSelectedId((current) =>
          current && list.batches.some((batch) => batch.id === current) ? current : (list.batches[0]?.id ?? ""),
        );
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Could not load batches");
      });
    listCustomerGateways(tenantId)
      .then((list) => {
        if (!active) return;
        setGateways(list.gateways);
        setOnlineWindowSeconds(list.onlineWindowSeconds);
      })
      .catch(() => {
        // The hub card keeps its last known state.
      });
    return () => {
      active = false;
    };
  }, [workspaceReady, tenantId]);

  useEffect(() => {
    if (!workspaceReady || !selectedId) {
      setDetail(null);
      return;
    }
    let active = true;
    setDetail(null);
    setLastRegistered(null);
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

  // Keep the sphere table and the hub card live while the builder is open.
  useEffect(() => {
    if (!embedded || !workspaceReady || !selectedId) return;
    const timer = window.setInterval(() => {
      fetchCustomerBatch(selectedId, tenantId)
        .then((next) => setDetail(next))
        .catch(() => {
          // The next tick retries.
        });
      listCustomerGateways(tenantId)
        .then((list) => {
          setGateways(list.gateways);
          setOnlineWindowSeconds(list.onlineWindowSeconds);
        })
        .catch(() => {
          // The next tick retries.
        });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [embedded, selectedId, workspaceReady, tenantId]);

  function patchForm(patch: Partial<typeof form>) {
    setForm((current) => ({ ...current, ...patch }));
    setFormErrors({});
    setNotice("");
  }

  function chooseBatch(id: string) {
    setSelectedId(id);
    setNotice("");
    setError("");
  }

  async function refreshAll() {
    if (!workspaceReady) return;
    setBusy(true);
    setError("");
    try {
      const list = await listCustomerBatches(tenantId);
      setBatches(list.batches);
      const keep = selectedId && list.batches.some((batch) => batch.id === selectedId) ? selectedId : (list.batches[0]?.id ?? "");
      setSelectedId(keep);
      if (keep) setDetail(await fetchCustomerBatch(keep, tenantId));
      const hubs = await listCustomerGateways(tenantId);
      setGateways(hubs.gateways);
      setOnlineWindowSeconds(hubs.onlineWindowSeconds);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh the workspace");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreate() {
    if (!workspaceReady) {
      setError("The workspace is still opening.");
      return;
    }
    const plannedText = form.plannedSpheres.trim();
    const plannedSpheres = Number(plannedText);
    const weight = form.weightKg.trim();
    const nextErrors: Record<string, string> = {};
    if (!form.customer.trim()) nextErrors.customer = "Enter the customer or mill name.";
    if (!form.heap.trim()) nextErrors.heap = "Give this heap a short name.";
    if (!form.yard.trim()) nextErrors.yard = "Enter the yard name.";
    if (!plannedText) nextErrors.plannedSpheres = "Enter the planned sphere count.";
    else if (!Number.isInteger(plannedSpheres) || plannedSpheres < 1 || plannedSpheres > 500) {
      nextErrors.plannedSpheres = "Use a whole number between 1 and 500.";
    }
    if (!form.batchId.trim()) nextErrors.batchId = "Enter a batch ID.";
    if (weight && (!Number.isFinite(Number(weight)) || Number(weight) <= 0)) {
      nextErrors.weightKg = "Weight must be a positive number when supplied.";
    }
    setFormErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      setNotice("");
      return;
    }

    setBusy(true);
    setError("");
    setNotice("");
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
      const next = await fetchCustomerBatch(result.batch.id, tenantId);
      setSelectedId(result.batch.id);
      setDetail(next);
      setBatches((current) => [result.batch, ...current]);
      setNotice(`Batch ${result.batch.id} created.`);
      setFormErrors({});
      setForm({
        batchId: makeBatchId(),
        customer: "",
        heap: "",
        yard: "",
        cropMode: form.cropMode,
        weightKg: "",
        plannedSpheres: "",
      });
      setLastRegistered(null);
      setStep(2);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create batch");
    } finally {
      setBusy(false);
    }
  }

  async function handleRegister() {
    if (!selectedId) {
      setRegisterError("Create or select a batch first.");
      return;
    }
    if (!hardwareId.trim()) {
      setRegisterError("Enter the stable hardware ID printed on the sphere.");
      return;
    }
    if (atPlannedCount) {
      setRegisterError("This batch already has all its planned spheres registered.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    setRegisterError("");
    try {
      const result = await registerCustomerSphere(
        selectedId,
        { hardwareId, label: label.trim() || null },
        tenantId,
      );
      setDetail((current) =>
        current
          ? { ...current, spheres: [...current.spheres, result.sphere], counts: result.counts }
          : current,
      );
      setNotice(`Sphere ${result.sphere.hardwareId} registered.`);
      setLastRegistered(result.sphere.hardwareId);
      setHardwareId("");
      setLabel("");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not register sphere";
      setRegisterError(message);
      setError(message);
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
              spheres: current.spheres.map((sphere) => (sphere.id === result.sphere.id ? result.sphere : sphere)),
              counts: result.counts,
            }
          : current,
      );
      setNotice(`Deployment logged for ${sphereHardwareId}.`);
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
              spheres: current.spheres.map((sphere) => (sphere.id === result.sphere.id ? result.sphere : sphere)),
              counts: result.counts,
            }
          : current,
      );
      setNotice(`Recovery logged for ${sphereHardwareId} · ${source.toLowerCase()}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record recovery");
    } finally {
      setBusy(false);
    }
  }

  async function handleEnrollHub() {
    const id = hubId.trim().toUpperCase();
    if (!id) {
      setError("Enter a hub ID first.");
      return;
    }
    setHubBusy(true);
    setError("");
    try {
      const result = await enrollCustomerGateway(id, tenantId);
      setIssued({ hubId: result.gateway.hubId, credential: result.credential });
      setHubId("");
      setCopied(false);
      const hubs = await listCustomerGateways(tenantId);
      setGateways(hubs.gateways);
      setOnlineWindowSeconds(hubs.onlineWindowSeconds);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the hub credential");
    } finally {
      setHubBusy(false);
    }
  }

  async function handleRevokeHub(id: string) {
    setRevokeBusy(true);
    setError("");
    try {
      await revokeCustomerGateway(id, tenantId);
      if (issued?.hubId === id) setIssued(null);
      setRevokeTarget("");
      const hubs = await listCustomerGateways(tenantId);
      setGateways(hubs.gateways);
      setOnlineWindowSeconds(hubs.onlineWindowSeconds);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revoke the hub token");
    } finally {
      setRevokeBusy(false);
    }
  }

  async function copyHubCredential() {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.credential);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy the token; select it and copy it by hand.");
    }
  }

  const atPlannedCount = detail ? detail.counts.registered >= detail.batch.plannedSpheres : false;
  const scope = authLoading
    ? "Checking session…"
    : user
      ? "Signed in · demo workspace"
      : "Open demo workspace";

  return (
    <div className="hw view">
      <header className="page-head hw-head">
        <div>
          <span className="eyebrow">02 / REGISTER HARDWARE</span>
          <h1>Build a <em>heap.</em></h1>
        </div>
        <div className="hw-head-actions">
          <span className="hw-scope"><i aria-hidden="true" />{scope}</span>
          <button className="btn btn-line" onClick={() => void refreshAll()} disabled={busy || !canManage}>
            Refresh
          </button>
        </div>
      </header>

      <ol className="hw-stepper" aria-label="Hardware builder steps">
        {BUILDER_STEPS.map((item) => {
          const unlocked = item.id <= maxStep;
          return (
            <li key={item.id}>
              <button
                type="button"
                className={`${step === item.id ? "is-active" : ""} ${item.id < step ? "is-done" : ""}`}
                onClick={() => unlocked && setStep(item.id as 1 | 2 | 3)}
                disabled={!unlocked}
                aria-current={step === item.id ? "step" : undefined}
              >
                <span className="hw-step-n">{item.id < step ? "✓" : `0${item.id}`}</span>
                <span className="hw-stepper-copy">
                  <b>{item.label}</b>
                  <small>{item.hint}</small>
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      {error ? <p className="hw-alert" role="alert">{error}</p> : null}
      {notice ? (
        <p className="hw-success" role="status">
          <i aria-hidden="true">✓</i>
          <span><b>Saved.</b> {notice}</span>
        </p>
      ) : null}

      {step === 1 && (
        <div className="hw-builder-grid">
          <section className="hw-panel hw-form-panel" aria-labelledby="hw-create-title">
            <div className="hw-panel-head">
              <span className="hw-step-n">01</span>
              <div>
                <span className="eyebrow">STEP ONE</span>
                <h2 id="hw-create-title">Create the batch</h2>
              </div>
            </div>
            <div className="hw-form-grid">
              <label className={`hw-field ${formErrors.customer ? "has-error" : ""}`}>
                <span>Customer or mill</span>
                <input
                  value={form.customer}
                  placeholder="e.g. Pollachi Copra Mill"
                  onChange={(event) => patchForm({ customer: event.target.value })}
                  aria-invalid={Boolean(formErrors.customer)}
                />
                {formErrors.customer && <small className="field-error" role="alert">{formErrors.customer}</small>}
              </label>
              <label className={`hw-field ${formErrors.heap ? "has-error" : ""}`}>
                <span>Heap name</span>
                <input
                  value={form.heap}
                  placeholder="e.g. North shed heap 04"
                  onChange={(event) => patchForm({ heap: event.target.value })}
                  aria-invalid={Boolean(formErrors.heap)}
                />
                {formErrors.heap && <small className="field-error" role="alert">{formErrors.heap}</small>}
              </label>
              <label className={`hw-field ${formErrors.yard ? "has-error" : ""}`}>
                <span>Yard</span>
                <input
                  value={form.yard}
                  placeholder="e.g. Pollachi · Yard 03"
                  onChange={(event) => patchForm({ yard: event.target.value })}
                  aria-invalid={Boolean(formErrors.yard)}
                />
                {formErrors.yard && <small className="field-error" role="alert">{formErrors.yard}</small>}
              </label>
              <label className={`hw-field ${formErrors.plannedSpheres ? "has-error" : ""}`}>
                <span>Planned spheres</span>
                <input
                  type="number"
                  min={1}
                  max={500}
                  placeholder="1–500"
                  value={form.plannedSpheres}
                  onChange={(event) => patchForm({ plannedSpheres: event.target.value })}
                  aria-invalid={Boolean(formErrors.plannedSpheres)}
                />
                {formErrors.plannedSpheres && <small className="field-error" role="alert">{formErrors.plannedSpheres}</small>}
              </label>
              <label className="hw-field">
                <span>Crop mode</span>
                <select value={form.cropMode} onChange={(event) => patchForm({ cropMode: event.target.value as Mode })}>
                  <option value="copra">Copra</option>
                  <option value="peat">Coco peat</option>
                </select>
              </label>
              <label className={`hw-field ${formErrors.weightKg ? "has-error" : ""}`}>
                <span>Weight kg <small>optional</small></span>
                <input
                  type="number"
                  min={1}
                  placeholder="e.g. 6000"
                  value={form.weightKg}
                  onChange={(event) => patchForm({ weightKg: event.target.value })}
                  aria-invalid={Boolean(formErrors.weightKg)}
                />
                {formErrors.weightKg && <small className="field-error" role="alert">{formErrors.weightKg}</small>}
              </label>
              <label className={`hw-field hw-field-wide ${formErrors.batchId ? "has-error" : ""}`}>
                <span>Batch ID</span>
                <input
                  value={form.batchId}
                  onChange={(event) => patchForm({ batchId: event.target.value })}
                  aria-invalid={Boolean(formErrors.batchId)}
                />
                {formErrors.batchId && <small className="field-error" role="alert">{formErrors.batchId}</small>}
              </label>
            </div>
            <div className="hw-form-actions">
              <button className="btn btn-solid" onClick={() => void handleCreate()} disabled={busy || !canManage}>
                {busy ? "Creating…" : "Create batch & continue →"}
              </button>
              <span className="hw-note">Batch IDs are unique. A new batch opens the sphere step.</span>
            </div>
          </section>

          <aside className="hw-panel hw-saved" aria-label="Saved batches">
            <div className="hw-panel-head">
              <div>
                <span className="eyebrow">OR PICK UP</span>
                <h2>Saved batches <small>{batches.length}</small></h2>
              </div>
            </div>
            {batches.length === 0 ? (
              <p className="hw-empty">No batches yet. Create the first one.</p>
            ) : (
              <ul className="hw-batch-list">
                {batches.map((batch) => (
                  <li key={batch.id}>
                    <button
                      type="button"
                      className={batch.id === selectedId ? "hw-batch active" : "hw-batch"}
                      onClick={() => chooseBatch(batch.id)}
                      aria-pressed={batch.id === selectedId}
                    >
                      <b>{batch.heap}</b>
                      <small>
                        <span>{batch.id}</span>
                        <span>{batch.plannedSpheres} planned</span>
                      </small>
                      <small>
                        <span>{batch.yard}</span>
                        <span>{batch.cropMode === "copra" ? "Copra" : "Coco peat"}</span>
                      </small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="hw-saved-foot">
              <button
                type="button"
                className="btn btn-line"
                disabled={!selectedId}
                onClick={() => setStep(2)}
              >
                Continue with selected batch →
              </button>
              <p className="hw-note">Existing batches keep their crop mode.</p>
            </div>
          </aside>
        </div>
      )}

      {step === 2 && (
        <section className="hw-panel hw-step-panel" aria-labelledby="hw-register-title">
          {detail ? (
            <>
              <div className="hw-batch-head">
                <div>
                  <span className="eyebrow">STEP TWO · {detail.batch.id}</span>
                  <h2 id="hw-register-title">{detail.batch.heap}</h2>
                  <p>{detail.batch.customer} · {detail.batch.yard} · {detail.batch.cropMode === "copra" ? "Copra" : "Coco peat"}</p>
                </div>
                <span className={`pill ${atPlannedCount ? "amber" : "green"}`}>
                  {detail.counts.registered} / {detail.counts.planned} registered
                </span>
              </div>

              <dl className="hw-counts">
                <div><dt>Planned</dt><dd>{detail.counts.planned}</dd></div>
                <div><dt>Registered</dt><dd>{detail.counts.registered}</dd></div>
                <div><dt>Deployed</dt><dd>{detail.counts.deployed}</dd></div>
                <div><dt>Reporting</dt><dd>{detail.counts.reporting}</dd></div>
                <div><dt>Recovered</dt><dd>{detail.counts.collected}</dd></div>
                <div><dt>Still out</dt><dd>{detail.counts.stillToRecover}</dd></div>
              </dl>

              <div className="hw-register-grid">
                <div className="hw-register-form">
                  <h3>Register a sphere</h3>
                  <p className="hw-note">Use the stable ID printed on the hardware. It cannot be reused inside this batch.</p>
                  <label className={`hw-field ${registerError ? "has-error" : ""}`}>
                    <span>Hardware ID</span>
                    <input
                      value={hardwareId}
                      placeholder="SH-01A4"
                      onChange={(event) => {
                        setHardwareId(event.target.value);
                        setRegisterError("");
                        setLastRegistered(null);
                      }}
                      aria-invalid={Boolean(registerError)}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    {registerError && <small className="field-error" role="alert">{registerError}</small>}
                  </label>
                  <label className="hw-field">
                    <span>Label <small>optional</small></span>
                    <input
                      value={label}
                      placeholder="e.g. South core top"
                      onChange={(event) => setLabel(event.target.value)}
                    />
                  </label>
                  <div className="hw-register-actions">
                    <button
                      className="btn btn-solid"
                      onClick={() => void handleRegister()}
                      disabled={busy || !canManage || atPlannedCount}
                    >
                      {atPlannedCount ? "Limit reached" : busy ? "Registering…" : "Register sphere"}
                    </button>
                    <span className="hw-note">{detail.counts.planned - detail.counts.registered} slot{detail.counts.planned - detail.counts.registered === 1 ? "" : "s"} open</span>
                  </div>

                  {lastRegistered && (
                    <div className="hw-register-success" role="status">
                      <i aria-hidden="true">✓</i>
                      <div>
                        <b>{lastRegistered} is in the heap.</b>
                        <span>It will appear in the table once packets arrive.</span>
                      </div>
                      <div className="hw-register-success-actions">
                        <button type="button" className="text-btn" onClick={() => setLastRegistered(null)}>Add another</button>
                        <button type="button" className="btn btn-solid" onClick={() => setStep(3)}>Receive packets →</button>
                      </div>
                    </div>
                  )}

                  {detail.spheres.length > 0 && (
                    <div className="hw-recent">
                      <span className="eyebrow">REGISTERED · {detail.spheres.length}</span>
                      <ul>
                        {detail.spheres.slice(0, 5).map((sphere) => (
                          <li key={sphere.id}>
                            <b>{sphere.hardwareId}</b>
                            <span>{sphere.label ?? "No label"}</span>
                          </li>
                        ))}
                      </ul>
                      {detail.spheres.length > 5 && <small>+ {detail.spheres.length - 5} more in the packet step.</small>}
                    </div>
                  )}
                </div>

                <AssembledHeap registered={detail.counts.registered} planned={detail.counts.planned} />
              </div>

              <div className="hw-step-foot">
                <button type="button" className="btn btn-line" onClick={() => setStep(1)}>← Back to batches</button>
                <button type="button" className="btn btn-line" onClick={() => setStep(3)} disabled={!detail.spheres.length}>Next: receive packets →</button>
              </div>
            </>
          ) : (
            <div className="hw-empty-state">
              <span className="eyebrow">STEP TWO</span>
              <h2>{selectedId ? "Opening the batch…" : "Pick a batch first."}</h2>
              <p>{selectedId ? "Loading its registered hardware." : "Create a batch or select a saved batch in step one."}</p>
              <button type="button" className="btn btn-line" onClick={() => setStep(1)}>← Back to batches</button>
            </div>
          )}
        </section>
      )}

      {step === 3 && (
        <section className="hw-step-panel" aria-labelledby="hw-packets-title">
          {detail ? (
            <>
              <div className="hw-panel">
                <div className="hw-batch-head">
                  <div>
                    <span className="eyebrow">STEP THREE · {detail.batch.id}</span>
                    <h2 id="hw-packets-title">Receive packets</h2>
                    <p>{detail.batch.heap} · {detail.batch.yard} · online means a heartbeat inside {onlineWindowSeconds}s.</p>
                  </div>
                  <div className="hw-subhead-actions">
                    <label className="hw-source">
                      Recovery source
                      <select value={source} onChange={(event) => setSource(event.target.value as CustomerCollectionSource)}>
                        <option value="MANUAL">Manual</option>
                        <option value="QR">QR</option>
                        <option value="NFC">NFC</option>
                        <option value="GATEWAY">Gateway</option>
                      </select>
                    </label>
                    <a className="btn btn-solid" href="#yard">Open live yard →</a>
                  </div>
                </div>

                <dl className="hw-counts">
                  <div><dt>Planned</dt><dd>{detail.counts.planned}</dd></div>
                  <div><dt>Registered</dt><dd>{detail.counts.registered}</dd></div>
                  <div><dt>Deployed</dt><dd>{detail.counts.deployed}</dd></div>
                  <div><dt>Reporting</dt><dd>{detail.counts.reporting}</dd></div>
                  <div><dt>Recovered</dt><dd>{detail.counts.collected}</dd></div>
                  <div><dt>Still out</dt><dd>{detail.counts.stillToRecover}</dd></div>
                </dl>

                {detail.spheres.length === 0 ? (
                  <div className="hw-empty-state compact">
                    <h3>No spheres registered.</h3>
                    <p>Register hardware in step two to watch it report here.</p>
                    <button type="button" className="btn btn-line" onClick={() => setStep(2)}>← Go to register sphere</button>
                  </div>
                ) : (
                  <div className="hw-table-wrap">
                    <table className="hw-table">
                      <thead>
                        <tr>
                          <th>Sphere</th>
                          <th>Deployed</th>
                          <th>Last report</th>
                          <th>Latest reading</th>
                          <th>Recovery</th>
                          <th aria-label="Actions" />
                        </tr>
                      </thead>
                      <tbody>
                        {detail.spheres.map((sphere) => (
                          <tr key={sphere.id}>
                            <td>
                              <b>{sphere.hardwareId}</b>
                              {sphere.label ? <small>{sphere.label}</small> : null}
                            </td>
                            <td>{sphere.deployedAtMs == null ? "Not deployed" : tableTime(sphere.deployedAtMs)}</td>
                            <td>{tableTime(sphere.lastReportingAtMs)}</td>
                            <td>{latestReadingLabel(detail.readings?.find((reading) => reading.nodeId === sphere.hardwareId))}</td>
                            <td>
                              {sphere.collectedAtMs == null
                                ? "Not recovered"
                                : `${sphere.collectionSource ?? "MANUAL"} · ${tableTime(sphere.collectedAtMs)}`}
                            </td>
                            <td>
                              <div className="hw-actions">
                                <button
                                  type="button"
                                  className="btn btn-line"
                                  onClick={() => void handleDeploy(sphere.hardwareId)}
                                  disabled={busy || !canManage || sphere.deployedAtMs != null || sphere.collectedAtMs != null}
                                >
                                  Deploy
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-line"
                                  onClick={() => void handleCollect(sphere.hardwareId)}
                                  disabled={busy || !canManage || sphere.collectedAtMs != null}
                                >
                                  Recover
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-line"
                                  onClick={() => void handleRemove(sphere.hardwareId)}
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
                  </div>
                )}
                <p className="hw-note">Deploy and recover are logs only. They do not command hardware.</p>
              </div>

              <div className="hw-panel hw-hubs" aria-label="Hub credential">
                <div className="hw-batch-head">
                  <div>
                    <span className="eyebrow">GATEWAY TOKEN</span>
                    <h2>Connect a hub</h2>
                    <p>A hub token is shown once. Revoking it stops uploads immediately.</p>
                  </div>
                  <span className="hw-count">{gateways.length} hub{gateways.length === 1 ? "" : "s"}</span>
                </div>

                <form
                  className="hub-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleEnrollHub();
                  }}
                >
                  <label htmlFor="hub-id">Hub ID</label>
                  <div className="scan-row">
                    <input
                      id="hub-id"
                      value={hubId}
                      onChange={(event) => setHubId(event.target.value)}
                      placeholder="FARM-A-HUB-01"
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button className="btn btn-solid" type="submit" disabled={hubBusy || !canManage}>
                      {hubBusy ? "Creating…" : "Create token"}
                    </button>
                  </div>
                </form>

                {issued && (
                  <div className="hub-credential" role="status">
                    <p><b>{issued.hubId}</b> · copy now. Shown once.</p>
                    <code>{issued.credential}</code>
                    <div className="hub-credential-actions">
                      <button type="button" className="btn btn-line" onClick={() => void copyHubCredential()}>
                        {copied ? "Copied" : "Copy token"}
                      </button>
                      <button type="button" className="btn btn-line" onClick={() => setIssued(null)}>Dismiss</button>
                    </div>
                  </div>
                )}

                {gateways.length === 0 ? (
                  <p className="hw-empty">No hubs yet.</p>
                ) : (
                  <div className="hw-table-wrap">
                    <table className="hw-table">
                      <thead>
                        <tr>
                          <th>Hub</th>
                          <th>Status</th>
                          <th>Heartbeat</th>
                          <th>Firmware</th>
                          <th>Queued</th>
                          <th>Token</th>
                        </tr>
                      </thead>
                      <tbody>
                        {gateways.map((gateway) => (
                          <tr key={gateway.hubId}>
                            <td><b>{gateway.hubId}</b></td>
                            <td>
                              <span className={`gateway-state ${gateway.online ? "online" : "offline"}`}>
                                <i aria-hidden="true" />{gateway.online ? "Online" : "Offline"}
                              </span>
                              {gateway.status === "revoked" ? " · revoked" : ""}
                            </td>
                            <td>{tableTime(gateway.lastSeenAtMs)}</td>
                            <td>{gateway.firmwareVersion ?? "—"}</td>
                            <td>{gateway.queueDepth ?? "—"}</td>
                            <td>
                              {gateway.status === "revoked" ? (
                                <span className="muted">Revoked</span>
                              ) : revokeTarget === gateway.hubId ? (
                                <div className="hub-revoke-actions">
                                  <button
                                    type="button"
                                    className="btn btn-line"
                                    onClick={() => void handleRevokeHub(gateway.hubId)}
                                    disabled={revokeBusy || !canManage}
                                  >
                                    {revokeBusy ? "Revoking…" : "Confirm"}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-line"
                                    onClick={() => setRevokeTarget("")}
                                    disabled={revokeBusy}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-line"
                                  onClick={() => setRevokeTarget(gateway.hubId)}
                                  disabled={!canManage}
                                >
                                  Revoke
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="hw-step-foot">
                <button type="button" className="btn btn-line" onClick={() => setStep(2)}>← Back to register sphere</button>
                <button type="button" className="btn btn-line" onClick={() => setStep(1)}>Start another batch</button>
              </div>
            </>
          ) : (
            <div className="hw-panel hw-empty-state">
              <span className="eyebrow">STEP THREE</span>
              <h2>Pick a batch first.</h2>
              <button type="button" className="btn btn-line" onClick={() => setStep(1)}>← Back to batches</button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

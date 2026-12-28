/* Goose dev mode (PuPu#522 S4) — renderer facade over window.gooseDevAPI.
 *
 * Main validates every OpenBox Host reply against the frozen S0 schemas and
 * answers with an envelope; this facade only unwraps it. A missing bridge, an
 * off switch or any refusal reads as a stable `code` the panel shows. */

const bridge = () => (typeof window !== "undefined" ? window.gooseDevAPI : undefined);

export class GooseDevError extends Error {
  constructor(code, message, runId) {
    super(message || code);
    this.code = code;
    // Set when Main owns a run whose start was not confirmed: read it by this ID.
    if (runId) this.runId = runId;
  }
}

const call = async (method, command) => {
  const api = bridge();
  if (!api || typeof api[method] !== "function") throw new GooseDevError("goose_dev_unavailable", "Goose dev mode is not available in this PuPu");
  const reply = command === undefined ? await api[method]() : await api[method](command);
  if (!reply || typeof reply !== "object" || typeof reply.ok !== "boolean") throw new GooseDevError("goose_dev_protocol_error", "Invalid Goose dev reply");
  if (!reply.ok) {
    throw new GooseDevError(String(reply.code || "goose_dev_failed"), String(reply.message || ""),
      typeof reply.run_id === "string" ? reply.run_id : undefined);
  }
  return reply.value;
};

/** True when this PuPu's preload exposes the Goose dev bridge at all. */
export const gooseDevAvailable = () => {
  const api = bridge();
  return Boolean(api && typeof api.status === "function");
};

/** {enabled:false} without throwing when the bridge or switch is off. */
export const gooseDevStatus = async () => {
  try {
    return await call("status");
  } catch (error) {
    return { enabled: false, reason: error.code || "goose_dev_unavailable" };
  }
};

export const gooseDevStartBuilderRun = (command) => call("startBuilderRun", command);
export const gooseDevPoll = (runId) => call("poll", { run_id: runId });
export const gooseDevRespond = (runId, interactionId, decision) =>
  call("respond", { run_id: runId, interaction_id: interactionId, decision });
export const gooseDevCancel = (runId) => call("cancel", { run_id: runId });

/* The Builder's tool library. While Goose dev mode is on, Main answers with
 * the runtime catalog plus OpenBox's dev toolkit (ID `openbox.dev` reserved
 * for it); while it is off (or this PuPu has no dev bridge), Main refuses and
 * the Builder reads the runtime catalog exactly as before, via `fallback`. */
export const builderToolLibrary = async (fallback) => {
  const api = bridge();
  if (!api || typeof api.builderToolkitCatalog !== "function") return fallback();
  const reply = await api.builderToolkitCatalog();
  if (reply && reply.ok === true) return reply.value;
  if (reply && reply.ok === false && reply.code === "goose_dev_disabled") return fallback();
  throw new GooseDevError(String((reply && reply.code) || "goose_dev_protocol_error"), String((reply && reply.message) || ""));
};

export const GOOSE_DEV_TERMINAL = Object.freeze(["completed", "failed", "cancelled", "refused", "outcome_unknown"]);

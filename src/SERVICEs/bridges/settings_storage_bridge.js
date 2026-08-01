// Renderer-side thin wrapper around window.settingsStorageAPI (the Phase 1A
// preload bridge for SQLite-backed app settings).
//
// Detection mirrors src/SERVICEs/chat_storage/chat_storage_backend.js: probe
// the window global at call time, never cache module-level state, so tests can
// install/remove mocks freely. All mode decisions (SQL vs localStorage) live
// in settings_repository.js — this file only answers "is the bridge here?"
// and forwards calls.
//
// Error-code transport contract (plan §11.1): main-process rejections carry
// their code as a stable "[<code>] " message prefix because Electron strips
// error.code across ipcMain.handle. parseSettingsStorageErrorCode() recovers
// it on this side.

const REQUIRED_METHODS = Object.freeze([
  "bootstrap",
  "migrateLegacy",
  "setNamespace",
  "deleteNamespace",
]);

// Phase 2 token_usage surface. Probed separately from REQUIRED_METHODS so a
// preload built before Phase 2 still yields a fully available Phase 1B bridge
// — only the token_usage store then falls back to localStorage.
const TOKEN_USAGE_METHODS = Object.freeze([
  "appendTokenUsage",
  "queryTokenUsage",
  "clearTokenUsage",
  "migrateLegacyTokenUsage",
]);

// Phase 2 toolkit preference surface (default_toolkits + toolkit_auto_approve
// ship in the same preload build, so one probe covers both stores). Probed
// separately from REQUIRED_METHODS for the same old-preload reason.
const TOOLKIT_PREFS_METHODS = Object.freeze([
  "readDefaultToolkits",
  "replaceDefaultToolkitsScope",
  "migrateLegacyDefaultToolkits",
  "readToolkitAutoApprove",
  "replaceToolkitAutoApprove",
  "migrateLegacyToolkitAutoApprove",
]);

// Phase 2 computer use preference surface (plan §3.4). Probed separately from
// REQUIRED_METHODS for the same old-preload reason: a pre-S3 preload keeps
// every other store fully available while the computer use stores fall back
// to localStorage (whose fail-closed reads hold).
const COMPUTER_USE_PREFS_METHODS = Object.freeze([
  "readComputerUsePreferences",
  "setComputerUsePreference",
  "clearComputerUsePreference",
  "migrateLegacyComputerUse",
]);

// Phase 3 custom MCP icon asset surface (plan §3.6). Probed separately from
// REQUIRED_METHODS for the same old-preload reason: a pre-Phase-3 preload keeps
// every other store fully available while the icon store falls back to
// localStorage (the exact legacy base64 behavior).
const MCP_ICON_METHODS = Object.freeze([
  "getMcpIconAsset",
  "setMcpIconAsset",
  "deleteMcpIconAsset",
  "listMcpIconOwners",
  "migrateMcpIconsLegacy",
]);

// Phase 4 (S7) provider secret migration trigger. Probed separately from
// REQUIRED_METHODS for the same old-preload reason: a pre-Phase-4 preload keeps
// every other store fully available while the provider secret migration simply
// never fires (the renderer stays on the legacy localStorage secret path).
const PROVIDER_CREDENTIALS_MIGRATION_METHODS = Object.freeze([
  "migrateProviderCredentials",
]);

// Steady-state provider credential mutation surface. Kept separate from the
// one-shot migration probe so mixed-version preload/main sessions safely stay
// on the legacy dual-keep path instead of assuming writes reached SQL.
const PROVIDER_CREDENTIALS_WRITE_METHODS = Object.freeze([
  "setProviderCredential",
  "deleteProviderCredential",
]);

// bootstrap storeMigrations key for the provider_credentials store. Must match
// the key the main process writes in getBootstrapSnapshot().storeMigrations
// (and the one provider_secret_migration.js sends against).
const PROVIDER_CREDENTIALS_STORE_MIGRATION_KEY = "providerCredentials";

// Phase 5 reset-settings + read-only db-stats surface (plan §6-Phase5). Probed
// separately from REQUIRED_METHODS for the same old-preload reason: a
// pre-Phase-5 preload keeps every other store fully available while the reset
// control falls back to the renderer's strip-clear path and the "SQLite
// Settings database" storage category renders as unavailable.
const RESET_AND_DB_STATS_METHODS = Object.freeze([
  "resetSettings",
  "getDbStats",
]);

// Renderer/main quit handshake. Optional for mixed-version sessions: an old
// preload simply leaves main's fail-closed coordinator to cancel the quit.
const QUIT_DRAIN_METHODS = Object.freeze([
  "onQuitDrainRequest",
  "onQuitDrainAbort",
  "sendQuitDrainResult",
]);

// Matches the FIRST "[<code>] " token ANYWHERE in the message — deliberately
// not anchored to the start: by the time an ipcRenderer.invoke rejection
// reaches the renderer, Electron has wrapped it as
//   "Error invoking remote method '<channel>': [<code>] <message>"
// so a ^-anchored pattern never matches in production. The capture charset is
// locked to the service code table's alphabet ([a-z0-9_]) so bracketed user
// content (spaces, uppercase, hyphens, …) cannot false-match, and the code
// always precedes any message content because the main process builds every
// error message as `[${code}] ${message}` (service.js errorWithCode).
const ERROR_CODE_TOKEN_PATTERN = /\[([a-z0-9_]+)\]\s/;

const resolveApi = () => {
  if (typeof window === "undefined") return null;
  const api = window.settingsStorageAPI;
  if (!api || typeof api !== "object") return null;
  for (const method of REQUIRED_METHODS) {
    if (typeof api[method] !== "function") return null;
  }
  return api;
};

const unavailableSnapshot = (reason) => ({
  available: false,
  degraded: true,
  reason,
});

const unavailableError = (operation) => {
  const error = new Error(
    `[settings_storage_unavailable] settings storage bridge is unavailable (${operation})`,
  );
  error.code = "settings_storage_unavailable";
  return error;
};

export const parseSettingsStorageErrorCode = (error) => {
  const message =
    error && typeof error.message === "string" ? error.message : "";
  const match = ERROR_CODE_TOKEN_PATTERN.exec(message);
  return match ? match[1] : null;
};

// ---- session-shared bootstrap snapshot ------------------------------------
// The Phase 2 structured stores (default_toolkits, toolkit_auto_approve,
// computer use, token_usage migration meta) each need the bootstrap snapshot
// during their lazy init. bootstrap() is a blocking sendSync, so the stores
// share ONE result per session instead of each paying a synchronous IPC
// round-trip on their hot-path first use. The cache deliberately lives here
// (settings_repository keeps its own snapshot and is not touched) and is
// forgotten by every store's test-reset helper.

let sessionBootstrapSnapshot;
const runtimeProviderCredentialPresenceOverrides = new Map();
let runtimeSecretStorageUnavailable = false;
// Session-level "the provider_credentials store migration finished" signal.
// The persisted authority is the bootstrap storeMigrations meta, but that
// snapshot is taken ONCE per session (before the boot migration runs), so a
// migration that completes THIS session would otherwise stay invisible until
// the next launch. N+1 legacy-secret removal cannot wait for a restart: it
// must know, in the same session, that SQL has taken over. This flag is the
// live-refresh half of that signal (the per-credential half is the presence
// override map above). It only ever moves false -> true, and it carries no
// value, ciphertext, or owner id.
let runtimeProviderCredentialsMigrationComplete = false;

export const getSessionBootstrapSnapshot = () => {
  if (sessionBootstrapSnapshot === undefined) {
    sessionBootstrapSnapshot = settingsStorageBridge.bootstrap();
  }
  return sessionBootstrapSnapshot;
};

/** Test-only: forget the session-cached bootstrap snapshot. */
export const resetSessionBootstrapSnapshotForTests = () => {
  sessionBootstrapSnapshot = undefined;
  runtimeProviderCredentialPresenceOverrides.clear();
  runtimeSecretStorageUnavailable = false;
  runtimeProviderCredentialsMigrationComplete = false;
};

/**
 * Per-store SQL migration meta from the shared snapshot. storeKey is one of
 * "tokenUsage" | "defaultToolkits" | "toolkitAutoApprove" | "computerUse".
 * Returns null when the snapshot is unavailable or predates storeMigrations
 * (older main process) — callers then fall back to marker-only behavior.
 * When a meta IS returned, its state is the authority over the renderer's
 * localStorage migration marker (a marker can outlive a reset settings.db).
 */
export const getSqlStoreMigrationMeta = (storeKey) => {
  const snapshot = getSessionBootstrapSnapshot();
  if (!snapshot || snapshot.available !== true) return null;
  const metas = snapshot.storeMigrations;
  if (!metas || typeof metas !== "object" || Array.isArray(metas)) return null;
  const meta = metas[storeKey];
  return meta &&
    typeof meta === "object" &&
    !Array.isArray(meta) &&
    typeof meta.state === "string"
    ? meta
    : null;
};

// ---- Phase 4 (S3): non-sensitive provider secret existence signals --------
// Both ride the SAME session bootstrap snapshot as the Phase 2 migration meta
// (one sendSync per session). They are the renderer's ONLY secret-adjacent
// bootstrap reads and they never carry a secret value or ciphertext — only the
// identity list and the safeStorage availability string (gate 7 red line #2).
//
// Reading from the session-cached snapshot (not a live re-bootstrap) gives the
// intended steady-state semantics from the descriptor contract §3.5: newly
// migrated credentials only become "configured" on the NEXT boot, so the
// descriptor-only injection path activates after a restart, never mid-session.

// The configured-credential identity list ("openai" | "anthropic" |
// "custom.<slug>"). Returns [] when the snapshot is unavailable or predates
// the field (older main process) — the renderer then relies purely on the
// legacy dual-keep signal, never wrongly treating a provider as unconfigured.
export const getBootstrapConfiguredCredentials = () => {
  const snapshot = getSessionBootstrapSnapshot();
  const configured = new Set();
  if (snapshot && snapshot.available === true) {
    const list = snapshot.configuredCredentials;
    if (Array.isArray(list)) {
      for (const id of list) {
        if (typeof id === "string" && id.length > 0) configured.add(id);
      }
    }
  }
  for (const [id, present] of runtimeProviderCredentialPresenceOverrides) {
    if (present) configured.add(id);
    else configured.delete(id);
  }
  return [...configured];
};

// Apply the result (or pending fail-closed state) of a steady-state credential
// mutation to this session's identity-only authority signal. No value is
// accepted or retained here — just an id and a boolean.
export const setRuntimeProviderCredentialPresence = (id, present) => {
  if (typeof id !== "string" || id.length === 0) return;
  runtimeProviderCredentialPresenceOverrides.set(id, present === true);
};

/**
 * True when the provider_credentials store migration is known COMPLETE for
 * this machine — i.e. SQL is the authority for every credential that was
 * present in legacy localStorage. Reads the persisted bootstrap meta first and
 * falls back to the session flag set by a migration that completed after the
 * snapshot was taken. Identity/state only; never a value.
 */
export const isProviderCredentialsMigrationComplete = () => {
  if (runtimeProviderCredentialsMigrationComplete) return true;
  const meta = getSqlStoreMigrationMeta(PROVIDER_CREDENTIALS_STORE_MIGRATION_KEY);
  return meta !== null && meta.state === "complete";
};

/**
 * Latch the session-level migration-complete signal. Called by the boot
 * migration trigger once main has confirmed the store is complete (or that
 * there was nothing to migrate). Non-sensitive: takes no argument at all.
 */
export const markProviderCredentialsMigrationComplete = () => {
  runtimeProviderCredentialsMigrationComplete = true;
};

// safeStorage availability from S1's gate-3 probe. Anything other than the
// exact "available" string (missing field, "unavailable", malformed) is read
// as unavailable — fail-closed, so a malformed snapshot can never authorize
// the descriptor-only injection path.
export const getBootstrapSecretStorageStatus = () => {
  if (runtimeSecretStorageUnavailable) return "unavailable";
  const snapshot = getSessionBootstrapSnapshot();
  if (!snapshot || snapshot.available !== true) return "unavailable";
  return snapshot.secretStorageStatus === "available"
    ? "available"
    : "unavailable";
};

// Non-sensitive live downgrade after main reports a real Keychain failure.
// This never accepts an owner id, value, ciphertext, or error message.
export const markSecretStorageUnavailableForSession = () => {
  runtimeSecretStorageUnavailable = true;
};

export const isSettingsStorageBridgeAvailable = () => resolveApi() !== null;

export const isTokenUsageBridgeAvailable = () => {
  const api = resolveApi();
  if (!api) return false;
  for (const method of TOKEN_USAGE_METHODS) {
    if (typeof api[method] !== "function") return false;
  }
  return true;
};

export const isToolkitPrefsBridgeAvailable = () => {
  const api = resolveApi();
  if (!api) return false;
  for (const method of TOOLKIT_PREFS_METHODS) {
    if (typeof api[method] !== "function") return false;
  }
  return true;
};

export const isComputerUsePrefsBridgeAvailable = () => {
  const api = resolveApi();
  if (!api) return false;
  for (const method of COMPUTER_USE_PREFS_METHODS) {
    if (typeof api[method] !== "function") return false;
  }
  return true;
};

export const isMcpIconBridgeAvailable = () => {
  const api = resolveApi();
  if (!api) return false;
  for (const method of MCP_ICON_METHODS) {
    if (typeof api[method] !== "function") return false;
  }
  return true;
};

export const isProviderCredentialsMigrationBridgeAvailable = () => {
  const api = resolveApi();
  if (!api) return false;
  for (const method of PROVIDER_CREDENTIALS_MIGRATION_METHODS) {
    if (typeof api[method] !== "function") return false;
  }
  return true;
};

export const isProviderCredentialsWriteBridgeAvailable = () => {
  const api = resolveApi();
  if (!api) return false;
  for (const method of PROVIDER_CREDENTIALS_WRITE_METHODS) {
    if (typeof api[method] !== "function") return false;
  }
  return true;
};

export const isResetAndDbStatsBridgeAvailable = () => {
  const api = resolveApi();
  if (!api) return false;
  for (const method of RESET_AND_DB_STATS_METHODS) {
    if (typeof api[method] !== "function") return false;
  }
  return true;
};

export const isSettingsQuitDrainBridgeAvailable = () => {
  const api = resolveApi();
  if (!api) return false;
  for (const method of QUIT_DRAIN_METHODS) {
    if (typeof api[method] !== "function") return false;
  }
  return true;
};

const invokeBridge = (operation, args) => {
  const api = resolveApi();
  if (!api) return Promise.reject(unavailableError(operation));
  try {
    return Promise.resolve(api[operation](...args));
  } catch (error) {
    return Promise.reject(error);
  }
};

const invokeOptionalBridge = (operation, args) => {
  const api = resolveApi();
  if (!api || typeof api[operation] !== "function") {
    return Promise.reject(unavailableError(operation));
  }
  try {
    return Promise.resolve(api[operation](...args));
  } catch (error) {
    return Promise.reject(error);
  }
};

export const settingsStorageBridge = {
  isAvailable: isSettingsStorageBridgeAvailable,

  // Synchronous bootstrap snapshot (sendSync under the hood). Never throws:
  // a missing bridge or a throwing preload both come back as an unavailable
  // snapshot so the repository can fall back to localStorage.
  bootstrap: () => {
    const api = resolveApi();
    if (!api) return unavailableSnapshot("bridge-missing");
    try {
      const snapshot = api.bootstrap();
      return snapshot == null
        ? unavailableSnapshot("bootstrap-empty")
        : snapshot;
    } catch (_error) {
      return unavailableSnapshot("bootstrap-failed");
    }
  },

  // Mutations are promises and intentionally do NOT swallow errors — the
  // repository needs real failures to roll back optimistic updates
  // (plan §7.1: persistence failures must never fake success).
  migrateLegacy: (payload) => invokeBridge("migrateLegacy", [payload]),
  setNamespace: (namespace, value, options) =>
    invokeBridge("setNamespace", [namespace, value, options]),
  deleteNamespace: (namespace) => invokeBridge("deleteNamespace", [namespace]),

  // Phase 2 token_usage structured store. Same no-swallowing rule; the
  // token_usage storage module decides what a failure means (fire-and-forget
  // append logs it, migration degrades the store for the session).
  isTokenUsageAvailable: isTokenUsageBridgeAvailable,
  appendTokenUsage: (record) =>
    invokeOptionalBridge("appendTokenUsage", [record]),
  queryTokenUsage: (query) =>
    invokeOptionalBridge("queryTokenUsage", [query]),
  clearTokenUsage: () => invokeOptionalBridge("clearTokenUsage", []),
  migrateLegacyTokenUsage: (payload) =>
    invokeOptionalBridge("migrateLegacyTokenUsage", [payload]),

  // Phase 2 toolkit preference stores (plan §3.3). Same no-swallowing rule;
  // the store modules decide what a failure means (writes log the code,
  // migrations degrade the store to localStorage for the session).
  isToolkitPrefsAvailable: isToolkitPrefsBridgeAvailable,
  readDefaultToolkits: () =>
    invokeOptionalBridge("readDefaultToolkits", []),
  replaceDefaultToolkitsScope: (scopeKey, toolkitIds) =>
    invokeOptionalBridge("replaceDefaultToolkitsScope", [
      scopeKey,
      toolkitIds,
    ]),
  migrateLegacyDefaultToolkits: (payload) =>
    invokeOptionalBridge("migrateLegacyDefaultToolkits", [payload]),
  readToolkitAutoApprove: () =>
    invokeOptionalBridge("readToolkitAutoApprove", []),
  replaceToolkitAutoApprove: (payload) =>
    invokeOptionalBridge("replaceToolkitAutoApprove", [payload]),
  migrateLegacyToolkitAutoApprove: (payload) =>
    invokeOptionalBridge("migrateLegacyToolkitAutoApprove", [payload]),

  // Phase 2 computer use preference store (plan §3.4). Same no-swallowing
  // rule; the store modules decide what a failure means (writes log the code,
  // a failed migration degrades to localStorage which stays fail-closed).
  isComputerUsePrefsAvailable: isComputerUsePrefsBridgeAvailable,
  readComputerUsePreferences: () =>
    invokeOptionalBridge("readComputerUsePreferences", []),
  setComputerUsePreference: (key, value) =>
    invokeOptionalBridge("setComputerUsePreference", [key, value]),
  clearComputerUsePreference: (key) =>
    invokeOptionalBridge("clearComputerUsePreference", [key]),
  migrateLegacyComputerUse: (payload) =>
    invokeOptionalBridge("migrateLegacyComputerUse", [payload]),

  // Phase 3 custom MCP icon asset store (plan §3.6). Same no-swallowing rule;
  // the icon store decides what a failure means (a failed hydrate/write logs
  // the code, a failed migration degrades the store to localStorage).
  isMcpIconAvailable: isMcpIconBridgeAvailable,
  getMcpIconAsset: (toolkitId) =>
    invokeOptionalBridge("getMcpIconAsset", [toolkitId]),
  setMcpIconAsset: (toolkitId, icon) =>
    invokeOptionalBridge("setMcpIconAsset", [toolkitId, icon]),
  deleteMcpIconAsset: (toolkitId) =>
    invokeOptionalBridge("deleteMcpIconAsset", [toolkitId]),
  listMcpIconOwners: () => invokeOptionalBridge("listMcpIconOwners", []),
  migrateMcpIconsLegacy: (payload) =>
    invokeOptionalBridge("migrateMcpIconsLegacy", [payload]),

  // Phase 4 (S7) provider secret migration trigger. Write-direction only: the
  // payload carries the renderer's legacy secrets for encryption; the resolved
  // value is a status object (never a secret). Same no-swallowing rule — the
  // migration module fires it and-forgets, logging the code on failure.
  isProviderCredentialsMigrationAvailable:
    isProviderCredentialsMigrationBridgeAvailable,
  migrateProviderCredentials: (payload) =>
    invokeOptionalBridge("migrateProviderCredentials", [payload]),
  isProviderCredentialsWriteAvailable:
    isProviderCredentialsWriteBridgeAvailable,
  setProviderCredential: (kind, ownerId, plaintext) =>
    invokeOptionalBridge("setProviderCredential", [kind, ownerId, plaintext]),
  deleteProviderCredential: (kind, ownerId) =>
    invokeOptionalBridge("deleteProviderCredential", [kind, ownerId]),

  // Phase 5 reset-settings + read-only db-stats (plan §6-Phase5). resetSettings
  // clears the non-sensitive settings/preference tables in one SQL transaction;
  // getDbStats returns settings.db metadata only. Same no-swallowing rule — the
  // repository orchestrates the reset and the metrics reader logs and hides the
  // "SQLite Settings database" category on failure.
  isResetAndDbStatsAvailable: isResetAndDbStatsBridgeAvailable,
  resetSettings: () => invokeOptionalBridge("resetSettings", []),
  getDbStats: () => invokeOptionalBridge("getDbStats", []),

  // Quit durability control plane. Payloads contain request identity/status
  // only; no settings value or provider credential can travel on these paths.
  isQuitDrainAvailable: isSettingsQuitDrainBridgeAvailable,
  onQuitDrainRequest: (listener) => {
    const api = resolveApi();
    if (!api || typeof api.onQuitDrainRequest !== "function") return () => {};
    return api.onQuitDrainRequest(listener);
  },
  onQuitDrainAbort: (listener) => {
    const api = resolveApi();
    if (!api || typeof api.onQuitDrainAbort !== "function") return () => {};
    return api.onQuitDrainAbort(listener);
  },
  sendQuitDrainResult: (result) => {
    const api = resolveApi();
    if (!api || typeof api.sendQuitDrainResult !== "function") return false;
    api.sendQuitDrainResult(result);
    return true;
  },
};

export default settingsStorageBridge;

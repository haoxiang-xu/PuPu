// Isolated read/write path for the three provider secret fields that lived in
// localStorage["settings"] from before Phase 4
// (settings-sqlite-migration-plan §3.7):
//
//   model_providers.openai_api_key
//   model_providers.anthropic_api_key
//   model_providers.custom_provider_secrets
//
// These fields NEVER enter the settings repository memory snapshot, SQL, or
// logs. This adapter is their only reader/writer: it operates directly on the
// localStorage["settings"] root and touches nothing but these three fields —
// every other root namespace and every other model_providers field is
// preserved as-is.
//
// Failure semantics mirror the legacy model_providers storage helper: a
// corrupt/unparseable root means reads return defaults and writes are refused
// (never clobber a corrupt blob), and localStorage write errors are reported
// via the boolean return value instead of throwing. Exception: legacy
// custom_provider_store rebuilt a corrupt root from {} and saved anyway —
// writeCustomProviderSecrets takes an opt-in { repairCorruptRoot: true } so
// that call site keeps its legacy repair-and-clobber semantics.
//
// N+1 RETIREMENT (plan §11E.5 / §11G "删 legacy localStorage")
// -----------------------------------------------------------
// Phase 4 kept these three fields as a dual-keep rollback mirror after the real
// credentials moved into the encrypted `provider_credentials` table. N+1
// retires that mirror per credential, gated by provider_secret_retirement.js:
//
//   * WRITE path — when a credential is retired, no new plaintext is written.
//     The write is reported as successful (the credential IS being persisted,
//     through the encrypted SQL channel) and any residue is stripped.
//   * SWEEP — clearRetiredLegacyProviderSecrets() deletes the plaintext of
//     every retired credential, and ONLY those. Non-retired credentials, every
//     other model_providers field and every other namespace are left byte-for-
//     byte alone.
//   * READ path is deliberately UNCHANGED: it is still the transition-window
//     and degraded-machine source (a machine whose safeStorage is unavailable
//     never retires anything, so legacy stays its live path).

import {
  customProviderSecretId,
  legacyProviderSecretFieldRetired,
  providerSecretIdForField,
  retiredCustomProviderSlugs,
} from "./provider_secret_retirement";

const SETTINGS_STORAGE_KEY = "settings";
const MODEL_PROVIDERS_NAMESPACE = "model_providers";

export const PROVIDER_SECRET_FIELDS = Object.freeze([
  "openai_api_key",
  "anthropic_api_key",
]);
export const CUSTOM_PROVIDER_SECRETS_FIELD = "custom_provider_secrets";
export const SENSITIVE_MODEL_PROVIDER_FIELDS = Object.freeze([
  ...PROVIDER_SECRET_FIELDS,
  CUSTOM_PROVIDER_SECRETS_FIELD,
]);

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const hasLocalStorage = () =>
  typeof window !== "undefined" && !!window.localStorage;

const assertProviderSecretField = (field) => {
  if (!PROVIDER_SECRET_FIELDS.includes(field)) {
    throw new Error(
      `settings_secret_adapter: unknown provider secret field "${field}"`,
    );
  }
};

// Returns { root, writable, repairable }. A missing/empty key yields a fresh
// writable root; raw-but-corrupt (or non-object) JSON yields a non-writable
// read-only default so writes never destroy data we could not parse.
// `repairable` is false only when localStorage itself is missing — a corrupt
// root CAN be rebuilt from {} by a caller that opts into repair.
const readRootForSecrets = () => {
  if (!hasLocalStorage()) return { root: {}, writable: false, repairable: false };
  let raw = null;
  try {
    raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
  } catch (_error) {
    return { root: {}, writable: false, repairable: true };
  }
  if (raw == null || raw === "") return { root: {}, writable: true, repairable: true };
  try {
    const parsed = JSON.parse(raw);
    if (isPlainObject(parsed)) return { root: parsed, writable: true, repairable: true };
    return { root: {}, writable: false, repairable: true };
  } catch (_error) {
    return { root: {}, writable: false, repairable: true };
  }
};

const persistRoot = (root) => {
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(root));
    return true;
  } catch (_error) {
    // Quota/serialization failure — report, never throw (legacy parity).
    return false;
  }
};

const writeSecretField = (field, value, options) => {
  const repairCorruptRoot = !!(options && options.repairCorruptRoot);
  const { root, writable, repairable } = readRootForSecrets();
  if (!writable && !(repairCorruptRoot && repairable)) return false;
  const providers = isPlainObject(root[MODEL_PROVIDERS_NAMESPACE])
    ? root[MODEL_PROVIDERS_NAMESPACE]
    : {};
  providers[field] = value;
  root[MODEL_PROVIDERS_NAMESPACE] = providers;
  return persistRoot(root);
};

// Delete secret fields that must not exist any more. Returns true when the
// fields are already absent (or the root is unreadable, in which case there is
// no reachable plaintext to strip) and true after a successful strip write;
// false only when a needed write failed. Deliberately NOT gated on
// `writable`-for-writes: an unparseable root exposes no secret to any reader,
// so refusing is the same outcome as succeeding and must not be reported as a
// failure to the credential write queue.
const stripSecretFields = (fields) => {
  const { root, writable } = readRootForSecrets();
  if (!writable) return true;
  const providers = root[MODEL_PROVIDERS_NAMESPACE];
  if (!isPlainObject(providers)) return true;
  let changed = false;
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(providers, field)) {
      delete providers[field];
      changed = true;
    }
  }
  if (!changed) return true;
  root[MODEL_PROVIDERS_NAMESPACE] = providers;
  return persistRoot(root);
};

export const readProviderSecret = (field) => {
  assertProviderSecretField(field);
  const { root } = readRootForSecrets();
  const providers = root[MODEL_PROVIDERS_NAMESPACE];
  const value = isPlainObject(providers) ? providers[field] : undefined;
  return typeof value === "string" ? value : "";
};

export const writeProviderSecret = (field, value) => {
  assertProviderSecretField(field);
  // N+1: SQL owns this credential — do not create a new plaintext mirror. Strip
  // any residue and report success; the encrypted SQL write is the real
  // persistence and the caller's queue judges durability on ITS ack.
  if (legacyProviderSecretFieldRetired(field)) {
    return stripSecretFields([field]);
  }
  // Legacy parity: writeModelProviders spread the caller's patch into
  // model_providers verbatim, so a non-string value was stored as-is and
  // stayed inert (every reader type-checks; readProviderSecret returns ""
  // for non-strings). Coercing via String() would instead turn junk
  // (123, {…}) into a live-looking API key string that getStoredProviderApiKey
  // would inject into a request — never coerce, store verbatim.
  return writeSecretField(field, value);
};

export const readCustomProviderSecrets = () => {
  const { root } = readRootForSecrets();
  const providers = root[MODEL_PROVIDERS_NAMESPACE];
  const value = isPlainObject(providers)
    ? providers[CUSTOM_PROVIDER_SECRETS_FIELD]
    : undefined;
  if (!isPlainObject(value)) return {};
  try {
    // Detached clone: callers must not be able to mutate stored data through
    // the returned reference.
    return JSON.parse(JSON.stringify(value));
  } catch (_error) {
    return {};
  }
};

// options.repairCorruptRoot — legacy custom_provider_store parity: its
// writers read the root through a catch-all that returned {} for a corrupt
// blob and then saved, clobbering the unparseable data but persisting the
// secret. Only custom_provider_store call sites opt in; the
// writeModelProviders passthrough keeps the default refuse-don't-clobber.
export const writeCustomProviderSecrets = (secrets, options) => {
  let normalized = {};
  if (isPlainObject(secrets)) {
    try {
      normalized = JSON.parse(JSON.stringify(secrets));
    } catch (_error) {
      return false;
    }
  }
  if (!isPlainObject(normalized)) normalized = {};
  // N+1: drop the slugs SQL already owns so this whole-map replace cannot
  // re-create their plaintext. Slugs that are NOT retired keep their legacy
  // copy verbatim.
  const retired = retiredCustomProviderSlugs(Object.keys(normalized));
  for (const slug of retired) {
    delete normalized[slug];
  }
  // Retirement emptied the map: remove the field outright instead of storing an
  // empty object. Only taken when retirement actually removed something, so a
  // caller genuinely clearing every custom secret keeps the legacy `{}` write.
  if (retired.size > 0 && Object.keys(normalized).length === 0) {
    return stripSecretFields([CUSTOM_PROVIDER_SECRETS_FIELD]);
  }
  return writeSecretField(CUSTOM_PROVIDER_SECRETS_FIELD, normalized, options);
};

/**
 * N+1 sweep: delete the legacy plaintext of every credential whose retirement
 * gate currently holds, and nothing else.
 *
 * Safe to call at any time and any number of times — it is a no-op unless a
 * retired credential still has a plaintext residue. Returns identity metadata
 * ONLY (`cleared` holds credential ids such as "openai" / "custom.acme", never
 * values), so the result is safe to log.
 *
 *   { ok: true,  changed: false, cleared: [] }              nothing to do
 *   { ok: true,  changed: true,  cleared: [ids] }           plaintext removed
 *   { ok: false, changed: false, cleared: [], reason }      refused / write failed
 *
 * Refusal reasons are fail-safe: `legacy-root-unreadable` means the root is
 * missing or unparseable (nothing readable to strip, nothing destroyed — the
 * "never clobber a corrupt root" rule holds), `legacy-write-failed` means the
 * localStorage write threw and the plaintext is still there, to be retried on
 * the next sweep.
 */
export const clearRetiredLegacyProviderSecrets = () => {
  const { root, writable } = readRootForSecrets();
  if (!writable) {
    return {
      ok: false,
      changed: false,
      cleared: [],
      reason: "legacy-root-unreadable",
    };
  }
  const providers = root[MODEL_PROVIDERS_NAMESPACE];
  if (!isPlainObject(providers)) {
    return { ok: true, changed: false, cleared: [] };
  }

  const cleared = [];

  for (const field of PROVIDER_SECRET_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(providers, field)) continue;
    if (!legacyProviderSecretFieldRetired(field)) continue;
    delete providers[field];
    cleared.push(providerSecretIdForField(field));
  }

  const stored = providers[CUSTOM_PROVIDER_SECRETS_FIELD];
  if (isPlainObject(stored)) {
    const retired = retiredCustomProviderSlugs(Object.keys(stored));
    for (const slug of retired) {
      delete stored[slug];
      cleared.push(customProviderSecretId(slug));
    }
    if (retired.size > 0 && Object.keys(stored).length === 0) {
      delete providers[CUSTOM_PROVIDER_SECRETS_FIELD];
    }
  }

  if (cleared.length === 0) {
    return { ok: true, changed: false, cleared: [] };
  }

  root[MODEL_PROVIDERS_NAMESPACE] = providers;
  if (!persistRoot(root)) {
    return {
      ok: false,
      changed: false,
      cleared: [],
      reason: "legacy-write-failed",
    };
  }
  return { ok: true, changed: true, cleared };
};

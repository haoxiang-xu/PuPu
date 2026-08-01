// N+1: legacy provider-secret RETIREMENT predicate.
//
// Phase 4 moved provider API keys into the encrypted `provider_credentials`
// table but deliberately kept the three legacy localStorage plaintext fields
// (model_providers.openai_api_key / anthropic_api_key /
// custom_provider_secrets) as a dual-keep rollback mirror. This module owns the
// single question N+1 asks about that mirror:
//
//   "Is SQL provably the authority for credential <id> on THIS machine right
//    now — so that the legacy plaintext copy may be deleted, and no NEW
//    plaintext copy needs to be written?"
//
// It answers with a boolean and nothing else. It never reads, returns, logs or
// hashes a secret value, and it imports only the settings storage bridge, so it
// can be consumed by settings_secret_adapter.js without an import cycle.
//
// FAIL-SAFE BY CONSTRUCTION — every clause must hold, and any missing signal
// reads as "not retired" (keep legacy). The four clauses, and what each one
// protects against:
//
//   1. isProviderCredentialsWriteBridgeAvailable()
//        A preload/main older than the steady-state credential write surface
//        cannot store a credential in SQL at all. Legacy is that session's only
//        writable home, so it must stay live.
//   2. getBootstrapSecretStorageStatus() === "available"
//        safeStorage must be genuinely usable (gate 3: Linux non-allowlisted
//        keyring, missing macOS Keychain, or the 24h retry backoff all report
//        "unavailable"). On those machines the legacy plaintext IS the working
//        path and must never be touched. This also honours the live
//        markSecretStorageUnavailableForSession() downgrade.
//   3. isProviderCredentialsMigrationComplete()
//        The store migration must have reached `complete` — either persisted in
//        the bootstrap meta or latched this session by the boot trigger. While
//        a migration is not_started / in_progress / refused, legacy may still
//        hold credentials main has never ingested.
//   4. getBootstrapConfiguredCredentials().includes(id)
//        The PER-CREDENTIAL proof: this exact identity has a ciphertext row in
//        SQL (bootstrap identity list, plus this session's runtime presence
//        overrides). A credential that is not provably in SQL is never
//        retired, even when the three global clauses hold.
//
// Clause 4 also makes the predicate strictly narrower than
// secretInjectionAuthoritative(id) (safeStorage available AND id configured):
// retirement implies the descriptor-injection path is active for that id, so we
// never delete a plaintext the send path would still have needed.

import {
  getBootstrapConfiguredCredentials,
  getBootstrapSecretStorageStatus,
  isProviderCredentialsMigrationComplete,
  isProviderCredentialsWriteBridgeAvailable,
} from "./bridges/settings_storage_bridge";

const CUSTOM_ID_PREFIX = "custom.";

// Legacy field name -> credential identity. custom_provider_secrets is a MAP of
// slugs, so it has no single identity and is resolved per slug instead.
// NULL-PROTOTYPE on purpose: a plain object literal would answer
// OFFICIAL_FIELD_IDS["__proto__"] with Object.prototype — a truthy value that
// would sail past an `id ? ... : ...` guard and hand a non-string "identity"
// to the gate. Same class of hazard the frozen contract already bans for
// namespaces (plan §11.1).
const OFFICIAL_FIELD_IDS = Object.freeze(
  Object.assign(Object.create(null), {
    openai_api_key: "openai",
    anthropic_api_key: "anthropic",
  }),
);

const officialFieldId = (field) =>
  typeof field === "string" && typeof OFFICIAL_FIELD_IDS[field] === "string"
    ? OFFICIAL_FIELD_IDS[field]
    : "";

// The three global clauses (1-3). Split out so a caller that already holds the
// configured-id set does not re-derive them per credential.
const secretStorageIsAuthoritative = () =>
  isProviderCredentialsWriteBridgeAvailable() &&
  getBootstrapSecretStorageStatus() === "available" &&
  isProviderCredentialsMigrationComplete();

/**
 * True when the legacy localStorage mirror for credential `id`
 * ("openai" | "anthropic" | "custom.<slug>") may be retired: deleted if present,
 * and not re-created by a subsequent write.
 */
export const legacyProviderSecretRetired = (id) => {
  if (typeof id !== "string" || id.length === 0) return false;
  if (!secretStorageIsAuthoritative()) return false;
  return getBootstrapConfiguredCredentials().includes(id);
};

/** Same question, addressed by legacy field name (official providers only). */
export const legacyProviderSecretFieldRetired = (field) => {
  const id = officialFieldId(field);
  return id ? legacyProviderSecretRetired(id) : false;
};

/** Credential identity for a legacy official-provider field name, or "". */
export const providerSecretIdForField = (field) => officialFieldId(field);

/** Credential identity for a custom provider slug. */
export const customProviderSecretId = (slug) =>
  typeof slug === "string" && slug.length > 0
    ? `${CUSTOM_ID_PREFIX}${slug}`
    : "";

/**
 * Bulk form for the custom_provider_secrets map: returns a Set of the slugs
 * whose credential is retired. Evaluates the three global clauses once and then
 * one membership test per slug. An empty Set means "retire nothing".
 */
export const retiredCustomProviderSlugs = (slugs) => {
  const retired = new Set();
  if (!Array.isArray(slugs) || slugs.length === 0) return retired;
  if (!secretStorageIsAuthoritative()) return retired;
  const configured = new Set(getBootstrapConfiguredCredentials());
  for (const slug of slugs) {
    if (typeof slug !== "string" || slug.length === 0) continue;
    if (configured.has(`${CUSTOM_ID_PREFIX}${slug}`)) retired.add(slug);
  }
  return retired;
};

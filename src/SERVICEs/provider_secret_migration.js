// Phase 4 (S7): the renderer-side trigger that ACTIVATES provider secret
// migration. S1-S6 built the encrypted provider_credentials table, the main
// migrateProviderCredentials method, the bootstrap existence signals and the
// descriptor-injection path — but nothing ever handed the legacy localStorage
// secrets to main, so provider_credentials stayed empty and Phase 4 never
// switched on. This module closes that gap.
//
// It fires ONCE per session, early in renderer boot. It is the only place in
// the renderer that reads a legacy secret VALUE for transport (through the
// settings_secret_adapter), packs it into the migration payload, and hands it
// to the main process to be encrypted. The value only ever travels forward
// into main across the single write-direction channel — it is never logged and
// never returned to any caller.
//
// SECURITY / CONTRACT NOTES
//   * inbound-only: the payload carries plaintext to main; the resolved status
//     object carries no secret back. No read-direction secret channel exists.
//   * N+1 retirement: dual-keep is over. After a credential is provably in SQL
//     this module runs the gated sweep that deletes its legacy plaintext. The
//     gate (provider_secret_retirement.js) refuses on every machine where
//     legacy is still the live path, so an unavailable-safeStorage machine and
//     an incomplete migration both keep their legacy copy untouched.
//   * fail-safe: every guard degrades to a silent no-op (browser/Jest, degraded
//     safeStorage, already-migrated, nothing to migrate). A failed migrate is
//     caught and logged by code only — it never throws into the boot path and
//     is simply retried on the next launch.
//   * N+1 LIVE REFRESH (replaces the former steady-state deferral): a
//     credential migrated THIS session is applied to the session's
//     configuredCredentials overlay as soon as main acknowledges it, and the
//     store-complete signal is latched the same way. Under dual-keep the
//     deferral was harmless (legacy kept injecting until the next boot); once
//     N+1 deletes the legacy copy it is not — a key would be configured
//     nowhere the renderer could see for the rest of the session. This is the
//     architect's hard prerequisite for deleting legacy (plan §11E.5).
//   * DELETION follows the refresh: once the identity list and the
//     store-complete signal are live, the retirement gate can hold in-session,
//     so the sweep is run right after. The sweep is itself fully gated and is
//     a no-op whenever SQL is not provably authoritative.

import {
  settingsStorageBridge,
  isProviderCredentialsMigrationBridgeAvailable,
  getBootstrapSecretStorageStatus,
  getSqlStoreMigrationMeta,
  markProviderCredentialsMigrationComplete,
  parseSettingsStorageErrorCode,
  resetSessionBootstrapSnapshotForTests,
  setRuntimeProviderCredentialPresence,
} from "./bridges/settings_storage_bridge";
import {
  clearRetiredLegacyProviderSecrets,
  readProviderSecret,
  readCustomProviderSecrets,
} from "./settings_secret_adapter";

// Must equal the main-side SUPPORTED_PROVIDER_CREDENTIALS_MIGRATION_VERSION.
// A version mismatch is rejected by main (unsupported_migration_version).
const PROVIDER_CREDENTIALS_MIGRATION_VERSION = 1;

// The bootstrap storeMigrations key for provider credentials — must match the
// key the main process writes in getBootstrapSnapshot().storeMigrations.
const PROVIDER_CREDENTIALS_STORE_KEY = "providerCredentials";

// Session guard: the trigger runs at most once per renderer session regardless
// of how many times it is called (e.g. React StrictMode double-invoke, or a
// second boot component). Persistence-level idempotency is main's job; this
// just avoids duplicate IPC within one session.
let triggeredThisSession = false;

const nonEmptyString = (value) =>
  typeof value === "string" && value.length > 0;

// Build the { openai?, anthropic?, custom? } credentials envelope from the
// legacy localStorage secrets. Only non-empty string values travel; an empty
// field is simply absent. Returns null when there is nothing to migrate.
const buildLegacyCredentials = () => {
  const credentials = {};

  const openai = readProviderSecret("openai_api_key");
  if (nonEmptyString(openai)) credentials.openai = openai;

  const anthropic = readProviderSecret("anthropic_api_key");
  if (nonEmptyString(anthropic)) credentials.anthropic = anthropic;

  const customSecrets = readCustomProviderSecrets();
  const custom = {};
  if (customSecrets && typeof customSecrets === "object") {
    for (const slug of Object.keys(customSecrets)) {
      // Never let "__proto__" near a plain-object key path (main skips it too).
      if (slug === "__proto__") continue;
      const value = customSecrets[slug];
      if (nonEmptyString(value)) custom[slug] = value;
    }
  }
  if (Object.keys(custom).length > 0) credentials.custom = custom;

  return Object.keys(credentials).length > 0 ? credentials : null;
};

// Run the gated N+1 sweep and log an identity-only diagnostic. Never throws:
// the sweep is best-effort and a refusal simply leaves legacy in place for the
// next attempt. Values never appear here — `cleared` holds credential ids.
const sweepRetiredLegacySecrets = () => {
  let result;
  try {
    result = clearRetiredLegacyProviderSecrets();
  } catch (_error) {
    return;
  }
  if (result && result.ok === false && result.reason) {
    console.warn(
      "[provider-secret-migration] legacy secret sweep refused:",
      result.reason,
    );
  }
};

// Apply a settled migrate result to this session's live signals. Identity and
// state only — the result object carries no secret by contract.
//
//   "complete"          every present legacy secret is now a verified SQL row.
//                       Mark each migrated identity present, and latch the
//                       store-complete signal when nothing was left behind.
//   "already-complete"  SQL was already authoritative for this identity set.
//   anything else       ("in-progress" / "refused-stale-digest" /
//                       "skipped-unavailable") leaves BOTH signals untouched,
//                       so the retirement gate stays shut and legacy survives.
const applyMigrationResult = (result) => {
  const status = result && typeof result === "object" ? result.status : null;
  if (status === "complete") {
    const migrated = Array.isArray(result.migrated) ? result.migrated : [];
    for (const id of migrated) {
      if (typeof id === "string" && id.length > 0) {
        setRuntimeProviderCredentialPresence(id, true);
      }
    }
    if (!(result.failedCount > 0)) {
      markProviderCredentialsMigrationComplete();
    }
    return;
  }
  if (status === "already-complete") {
    markProviderCredentialsMigrationComplete();
  }
};

/**
 * Migrate the renderer's legacy provider secrets into the encrypted SQL store
 * exactly once per session, if and only if it is both possible and needed, then
 * run the gated N+1 sweep that removes the legacy plaintext SQL has taken over.
 *
 * Returns a Promise that resolves when the migrate IPC settles (or immediately
 * for any no-op branch). Fire-and-forget by design: callers do not await it and
 * it never rejects — a failure is logged by code and retried next launch.
 */
export const maybeMigrateProviderSecrets = () => {
  if (triggeredThisSession) return Promise.resolve();
  triggeredThisSession = true;

  // (1) No bridge (browser dev / Jest / pre-Phase-4 preload) → no-op. The
  //     renderer stays on the legacy localStorage secret path, and the
  //     retirement gate refuses for the same reason, so nothing is deleted.
  if (!isProviderCredentialsMigrationBridgeAvailable()) {
    return Promise.resolve();
  }

  // (2) safeStorage not available (degraded / Linux fail-closed) → no-op. Main
  //     would refuse anyway (skipped-unavailable); do not even ship the secret.
  //     Legacy is this machine's live path and is never swept.
  if (getBootstrapSecretStorageStatus() !== "available") {
    return Promise.resolve();
  }

  // (3) Already migrated (SQL meta complete) → nothing to send. This is the
  //     across-boot idempotency guard AND the steady-state sweep entry point:
  //     a machine that migrated on an earlier launch arrives here every boot,
  //     which is exactly where its legacy residue gets removed.
  const meta = getSqlStoreMigrationMeta(PROVIDER_CREDENTIALS_STORE_KEY);
  if (meta !== null && meta.state === "complete") {
    markProviderCredentialsMigrationComplete();
    sweepRetiredLegacySecrets();
    return Promise.resolve();
  }

  // (4) Nothing to migrate (no legacy secret present) → no IPC needed. An empty
  //     legacy set is trivially migrated, so latch the store-complete signal:
  //     it lets a credential added LATER in this session (fresh install, first
  //     key) retire its transient legacy copy instead of waiting a restart.
  //     Guards (1) and (2) already proved the SQL path is usable.
  const credentials = buildLegacyCredentials();
  if (credentials === null) {
    markProviderCredentialsMigrationComplete();
    return Promise.resolve();
  }

  const payload = {
    migrationVersion: PROVIDER_CREDENTIALS_MIGRATION_VERSION,
    credentials,
  };

  // Fire-and-forget. The resolved status object holds identity + state only.
  // Its signals are applied live (N+1 prerequisite) and the sweep runs after.
  // A rejection is logged by CODE only — never the payload — and retried next
  // launch; no signal is latched, so nothing is deleted.
  return settingsStorageBridge
    .migrateProviderCredentials(payload)
    .then((result) => {
      applyMigrationResult(result);
      sweepRetiredLegacySecrets();
    })
    .catch((error) => {
      const code =
        parseSettingsStorageErrorCode(error) || "settings_storage_error";
      console.warn("[provider-secret-migration] migration failed:", code);
    });
};

/** Test-only: forget the session trigger guard (and the bootstrap snapshot). */
export const resetProviderSecretMigrationForTests = () => {
  triggeredThisSession = false;
  resetSessionBootstrapSnapshotForTests();
};

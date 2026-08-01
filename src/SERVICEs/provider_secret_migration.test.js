import {
  maybeMigrateProviderSecrets,
  resetProviderSecretMigrationForTests,
} from "./provider_secret_migration";
import {
  settingsStorageBridge,
  isProviderCredentialsMigrationBridgeAvailable,
  getBootstrapSecretStorageStatus,
  getSqlStoreMigrationMeta,
  markProviderCredentialsMigrationComplete,
  parseSettingsStorageErrorCode,
  setRuntimeProviderCredentialPresence,
} from "./bridges/settings_storage_bridge";
import {
  clearRetiredLegacyProviderSecrets,
  readProviderSecret,
  readCustomProviderSecrets,
} from "./settings_secret_adapter";

jest.mock("./bridges/settings_storage_bridge", () => ({
  settingsStorageBridge: { migrateProviderCredentials: jest.fn() },
  isProviderCredentialsMigrationBridgeAvailable: jest.fn(),
  getBootstrapSecretStorageStatus: jest.fn(),
  getSqlStoreMigrationMeta: jest.fn(),
  markProviderCredentialsMigrationComplete: jest.fn(),
  parseSettingsStorageErrorCode: jest.fn(),
  resetSessionBootstrapSnapshotForTests: jest.fn(),
  setRuntimeProviderCredentialPresence: jest.fn(),
}));

jest.mock("./settings_secret_adapter", () => ({
  clearRetiredLegacyProviderSecrets: jest.fn(),
  readProviderSecret: jest.fn(),
  readCustomProviderSecrets: jest.fn(),
}));

// CRA's jest preset runs with resetMocks:true, which clears every jest.fn
// implementation before each test. Re-install the "steady, everything-present"
// baseline in beforeEach; individual tests override a single lever.
beforeEach(() => {
  resetProviderSecretMigrationForTests();
  isProviderCredentialsMigrationBridgeAvailable.mockReturnValue(true);
  getBootstrapSecretStorageStatus.mockReturnValue("available");
  getSqlStoreMigrationMeta.mockReturnValue(null);
  readProviderSecret.mockReturnValue("");
  readCustomProviderSecrets.mockReturnValue({});
  parseSettingsStorageErrorCode.mockReturnValue(null);
  clearRetiredLegacyProviderSecrets.mockReturnValue({
    ok: true,
    changed: false,
    cleared: [],
  });
  settingsStorageBridge.migrateProviderCredentials.mockResolvedValue({
    status: "complete",
    migratedCount: 1,
    failedCount: 0,
    migrated: ["openai"],
    failed: [],
  });
});

const setLegacy = ({ openai, anthropic, custom } = {}) => {
  readProviderSecret.mockImplementation((field) => {
    if (field === "openai_api_key") return openai || "";
    if (field === "anthropic_api_key") return anthropic || "";
    return "";
  });
  readCustomProviderSecrets.mockReturnValue(custom || {});
};

describe("maybeMigrateProviderSecrets — no-op guards", () => {
  test("bridge unavailable (browser/Jest/pre-Phase-4 preload) → no migrate", async () => {
    isProviderCredentialsMigrationBridgeAvailable.mockReturnValue(false);
    setLegacy({ openai: "sk-SENTINEL" });
    await maybeMigrateProviderSecrets();
    expect(
      settingsStorageBridge.migrateProviderCredentials,
    ).not.toHaveBeenCalled();
  });

  test("safeStorage not available (degraded) → no migrate", async () => {
    getBootstrapSecretStorageStatus.mockReturnValue("unavailable");
    setLegacy({ openai: "sk-SENTINEL" });
    await maybeMigrateProviderSecrets();
    expect(
      settingsStorageBridge.migrateProviderCredentials,
    ).not.toHaveBeenCalled();
  });

  test("SQL migration meta already complete → no migrate (idempotent)", async () => {
    getSqlStoreMigrationMeta.mockReturnValue({
      state: "complete",
      version: 1,
      digest: "abc",
      migratedAt: 123,
    });
    setLegacy({ openai: "sk-SENTINEL" });
    await maybeMigrateProviderSecrets();
    expect(
      settingsStorageBridge.migrateProviderCredentials,
    ).not.toHaveBeenCalled();
    // the meta is read from the "providerCredentials" store key
    expect(getSqlStoreMigrationMeta).toHaveBeenCalledWith("providerCredentials");
  });

  test("no legacy secret present → no migrate", async () => {
    // all empty (baseline)
    await maybeMigrateProviderSecrets();
    expect(
      settingsStorageBridge.migrateProviderCredentials,
    ).not.toHaveBeenCalled();
  });

  test("meta present but not complete (in_progress) → still migrates", async () => {
    getSqlStoreMigrationMeta.mockReturnValue({
      state: "in_progress",
      version: null,
      digest: null,
      migratedAt: null,
    });
    setLegacy({ openai: "sk-SENTINEL" });
    await maybeMigrateProviderSecrets();
    expect(
      settingsStorageBridge.migrateProviderCredentials,
    ).toHaveBeenCalledTimes(1);
  });
});

describe("maybeMigrateProviderSecrets — migration payload", () => {
  test("ships openai + anthropic + custom in the frozen envelope shape", async () => {
    setLegacy({
      openai: "sk-SENTINEL-openai",
      anthropic: "sk-ant-SENTINEL",
      custom: { "slug-a": "SENTINEL-a", "slug-b": "SENTINEL-b" },
    });
    await maybeMigrateProviderSecrets();
    expect(
      settingsStorageBridge.migrateProviderCredentials,
    ).toHaveBeenCalledTimes(1);
    expect(
      settingsStorageBridge.migrateProviderCredentials,
    ).toHaveBeenCalledWith({
      migrationVersion: 1,
      credentials: {
        openai: "sk-SENTINEL-openai",
        anthropic: "sk-ant-SENTINEL",
        custom: { "slug-a": "SENTINEL-a", "slug-b": "SENTINEL-b" },
      },
    });
  });

  test("only-openai omits the absent anthropic and custom fields", async () => {
    setLegacy({ openai: "sk-SENTINEL-openai" });
    await maybeMigrateProviderSecrets();
    expect(
      settingsStorageBridge.migrateProviderCredentials,
    ).toHaveBeenCalledWith({
      migrationVersion: 1,
      credentials: { openai: "sk-SENTINEL-openai" },
    });
  });

  test("custom-only: empty-string values dropped, __proto__ skipped", async () => {
    setLegacy({
      custom: {
        keep: "SENTINEL-keep",
        blank: "",
        // eslint-disable-next-line no-proto
        __proto__: "SENTINEL-proto",
      },
    });
    await maybeMigrateProviderSecrets();
    expect(
      settingsStorageBridge.migrateProviderCredentials,
    ).toHaveBeenCalledTimes(1);
    const payload =
      settingsStorageBridge.migrateProviderCredentials.mock.calls[0][0];
    expect(payload.credentials.custom).toEqual({ keep: "SENTINEL-keep" });
    expect(payload.credentials.custom).not.toHaveProperty("blank");
    expect(
      Object.prototype.hasOwnProperty.call(payload.credentials.custom, "__proto__"),
    ).toBe(false);
  });

  test("custom present but all values empty → treated as nothing to migrate", async () => {
    setLegacy({ custom: { a: "", b: "" } });
    await maybeMigrateProviderSecrets();
    expect(
      settingsStorageBridge.migrateProviderCredentials,
    ).not.toHaveBeenCalled();
  });
});

describe("maybeMigrateProviderSecrets — session guard + failure handling", () => {
  test("fires at most once per session across repeated calls", async () => {
    setLegacy({ openai: "sk-SENTINEL" });
    await maybeMigrateProviderSecrets();
    await maybeMigrateProviderSecrets();
    await maybeMigrateProviderSecrets();
    expect(
      settingsStorageBridge.migrateProviderCredentials,
    ).toHaveBeenCalledTimes(1);
  });

  test("a rejected migrate is caught (never throws) and logged by code only", async () => {
    const error = Object.assign(
      new Error("[provider_missing_api_key] boom"),
      { code: "provider_missing_api_key" },
    );
    settingsStorageBridge.migrateProviderCredentials.mockRejectedValue(error);
    parseSettingsStorageErrorCode.mockReturnValue("provider_missing_api_key");
    setLegacy({ openai: "sk-SENTINEL-should-not-log" });

    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(maybeMigrateProviderSecrets()).resolves.toBeUndefined();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(warnSpy.mock.calls);
      expect(logged).toContain("provider_missing_api_key");
      // the secret VALUE must never reach the logs
      expect(logged).not.toContain("SENTINEL");
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("resolves undefined (no secret returned to the caller) on success", async () => {
    setLegacy({ openai: "sk-SENTINEL" });
    const result = await maybeMigrateProviderSecrets();
    expect(result).toBeUndefined();
  });
});

/* ── N+1: live configuredCredentials refresh + gated legacy sweep ───────── */

describe("live refresh of the session credential signals", () => {
  test("complete → each migrated identity becomes present in-session", async () => {
    setLegacy({ openai: "sk-a", anthropic: "sk-b" });
    settingsStorageBridge.migrateProviderCredentials.mockResolvedValue({
      status: "complete",
      migratedCount: 2,
      failedCount: 0,
      migrated: ["openai", "anthropic"],
      failed: [],
    });

    await maybeMigrateProviderSecrets();

    expect(setRuntimeProviderCredentialPresence).toHaveBeenCalledWith(
      "openai",
      true,
    );
    expect(setRuntimeProviderCredentialPresence).toHaveBeenCalledWith(
      "anthropic",
      true,
    );
    expect(markProviderCredentialsMigrationComplete).toHaveBeenCalled();
  });

  test("partial run: presence is refreshed for the verified rows but the store is NOT marked complete", async () => {
    setLegacy({ openai: "sk-a", anthropic: "sk-b" });
    settingsStorageBridge.migrateProviderCredentials.mockResolvedValue({
      status: "complete",
      migratedCount: 1,
      failedCount: 1,
      migrated: ["openai"],
      failed: ["anthropic"],
    });

    await maybeMigrateProviderSecrets();

    expect(setRuntimeProviderCredentialPresence).toHaveBeenCalledWith(
      "openai",
      true,
    );
    // Store-complete gates the sweep; a credential still on legacy must keep it.
    expect(markProviderCredentialsMigrationComplete).not.toHaveBeenCalled();
  });

  test("in-progress leaves BOTH signals untouched", async () => {
    setLegacy({ openai: "sk-a" });
    settingsStorageBridge.migrateProviderCredentials.mockResolvedValue({
      status: "in-progress",
      migratedCount: 0,
      failedCount: 1,
      migrated: [],
      failed: ["openai"],
    });

    await maybeMigrateProviderSecrets();

    expect(setRuntimeProviderCredentialPresence).not.toHaveBeenCalled();
    expect(markProviderCredentialsMigrationComplete).not.toHaveBeenCalled();
  });

  test("refused-stale-digest leaves BOTH signals untouched", async () => {
    setLegacy({ openai: "sk-a" });
    settingsStorageBridge.migrateProviderCredentials.mockResolvedValue({
      status: "refused-stale-digest",
      alreadyComplete: true,
      digestMatched: false,
    });

    await maybeMigrateProviderSecrets();

    expect(setRuntimeProviderCredentialPresence).not.toHaveBeenCalled();
    expect(markProviderCredentialsMigrationComplete).not.toHaveBeenCalled();
  });

  test("already-complete marks the store complete", async () => {
    setLegacy({ openai: "sk-a" });
    settingsStorageBridge.migrateProviderCredentials.mockResolvedValue({
      status: "already-complete",
      alreadyComplete: true,
      digestMatched: true,
    });

    await maybeMigrateProviderSecrets();

    expect(markProviderCredentialsMigrationComplete).toHaveBeenCalled();
  });

  test("a rejected migrate latches nothing and never sweeps", async () => {
    setLegacy({ openai: "sk-a" });
    settingsStorageBridge.migrateProviderCredentials.mockRejectedValue(
      new Error("[digest_mismatch] nope"),
    );

    await maybeMigrateProviderSecrets();

    expect(setRuntimeProviderCredentialPresence).not.toHaveBeenCalled();
    expect(markProviderCredentialsMigrationComplete).not.toHaveBeenCalled();
    expect(clearRetiredLegacyProviderSecrets).not.toHaveBeenCalled();
  });
});

describe("gated legacy sweep", () => {
  test("runs after a successful migration", async () => {
    setLegacy({ openai: "sk-a" });
    await maybeMigrateProviderSecrets();
    expect(clearRetiredLegacyProviderSecrets).toHaveBeenCalledTimes(1);
  });

  test("steady state (meta already complete) sweeps every boot", async () => {
    getSqlStoreMigrationMeta.mockReturnValue({
      state: "complete",
      version: 1,
      digest: "abc",
    });
    setLegacy({ openai: "sk-residue" });

    await maybeMigrateProviderSecrets();

    expect(
      settingsStorageBridge.migrateProviderCredentials,
    ).not.toHaveBeenCalled();
    expect(markProviderCredentialsMigrationComplete).toHaveBeenCalled();
    expect(clearRetiredLegacyProviderSecrets).toHaveBeenCalledTimes(1);
  });

  test("no bridge → never sweeps (legacy is that session's live path)", async () => {
    isProviderCredentialsMigrationBridgeAvailable.mockReturnValue(false);
    setLegacy({ openai: "sk-a" });
    await maybeMigrateProviderSecrets();
    expect(clearRetiredLegacyProviderSecrets).not.toHaveBeenCalled();
  });

  test("safeStorage unavailable → never sweeps", async () => {
    getBootstrapSecretStorageStatus.mockReturnValue("unavailable");
    setLegacy({ openai: "sk-a" });
    await maybeMigrateProviderSecrets();
    expect(clearRetiredLegacyProviderSecrets).not.toHaveBeenCalled();
    expect(markProviderCredentialsMigrationComplete).not.toHaveBeenCalled();
  });

  test("nothing to migrate marks the store complete so a first key can retire later", async () => {
    await maybeMigrateProviderSecrets();
    expect(
      settingsStorageBridge.migrateProviderCredentials,
    ).not.toHaveBeenCalled();
    expect(markProviderCredentialsMigrationComplete).toHaveBeenCalled();
  });

  test("a refused sweep is logged by reason only and never throws", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    clearRetiredLegacyProviderSecrets.mockReturnValue({
      ok: false,
      changed: false,
      cleared: [],
      reason: "legacy-root-unreadable",
    });
    setLegacy({ openai: "sk-a" });

    await expect(maybeMigrateProviderSecrets()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      "[provider-secret-migration] legacy secret sweep refused:",
      "legacy-root-unreadable",
    );
    warn.mockRestore();
  });

  test("a throwing sweep never breaks the boot path", async () => {
    clearRetiredLegacyProviderSecrets.mockImplementation(() => {
      throw new Error("boom");
    });
    setLegacy({ openai: "sk-a" });
    await expect(maybeMigrateProviderSecrets()).resolves.toBeUndefined();
  });
});

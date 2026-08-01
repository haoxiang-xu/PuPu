// N+1 behaviours of the steady-state credential write queue: the legacy mirror
// is retired per identity, so the queue must never treat "your legacy copy
// carries it" as an acceptable outcome for a retired credential, and it must
// sweep the transient plaintext a brand-new credential leaves behind.

import {
  persistOfficialProviderSecret,
  resetProviderCredentialPersistenceForTests,
} from "./provider_credential_persistence";
import {
  getBootstrapConfiguredCredentials,
  isProviderCredentialsWriteBridgeAvailable,
  markSecretStorageUnavailableForSession,
  parseSettingsStorageErrorCode,
  setRuntimeProviderCredentialPresence,
  settingsStorageBridge,
} from "./bridges/settings_storage_bridge";
import { clearRetiredLegacyProviderSecrets } from "./settings_secret_adapter";
import { legacyProviderSecretRetired } from "./provider_secret_retirement";

jest.mock("./bridges/settings_storage_bridge", () => ({
  getBootstrapConfiguredCredentials: jest.fn(),
  isProviderCredentialsWriteBridgeAvailable: jest.fn(),
  markSecretStorageUnavailableForSession: jest.fn(),
  parseSettingsStorageErrorCode: jest.fn(),
  setRuntimeProviderCredentialPresence: jest.fn(),
  settingsStorageBridge: {
    setProviderCredential: jest.fn(),
    deleteProviderCredential: jest.fn(),
  },
}));

jest.mock("./settings_secret_adapter", () => ({
  clearRetiredLegacyProviderSecrets: jest.fn(),
}));

jest.mock("./provider_secret_retirement", () => ({
  legacyProviderSecretRetired: jest.fn(() => false),
}));

beforeEach(() => {
  resetProviderCredentialPersistenceForTests();
  isProviderCredentialsWriteBridgeAvailable.mockReturnValue(true);
  getBootstrapConfiguredCredentials.mockReturnValue([]);
  parseSettingsStorageErrorCode.mockReturnValue(null);
  legacyProviderSecretRetired.mockReturnValue(false);
  clearRetiredLegacyProviderSecrets.mockReturnValue({
    ok: true,
    changed: false,
    cleared: [],
  });
  settingsStorageBridge.setProviderCredential.mockResolvedValue({
    ok: true,
    status: "stored",
  });
  settingsStorageBridge.deleteProviderCredential.mockResolvedValue({
    ok: true,
    deleted: true,
  });
});

describe("legacy mirror stays the caller's responsibility", () => {
  test("the lazy legacy writer is always invoked — the adapter decides whether it stores anything", async () => {
    legacyProviderSecretRetired.mockReturnValue(true);
    const legacyWrite = jest.fn(() => true);
    await persistOfficialProviderSecret("openai_api_key", "sk-x", legacyWrite);
    expect(legacyWrite).toHaveBeenCalledTimes(1);
  });

  test("a failed legacy write still aborts before any SQL mutation", async () => {
    const result = await persistOfficialProviderSecret(
      "openai_api_key",
      "sk-x",
      () => false,
    );
    expect(result).toMatchObject({
      ok: false,
      status: "unchanged",
      errorCode: "legacy_write_failed",
    });
    expect(settingsStorageBridge.setProviderCredential).not.toHaveBeenCalled();
  });
});

describe("durable SQL write sweeps the transient plaintext", () => {
  test("stored → sweep runs", async () => {
    const result = await persistOfficialProviderSecret(
      "openai_api_key",
      "sk-x",
      () => true,
    );
    expect(result).toMatchObject({ ok: true, status: "stored" });
    expect(setRuntimeProviderCredentialPresence).toHaveBeenLastCalledWith(
      "openai",
      true,
    );
    expect(clearRetiredLegacyProviderSecrets).toHaveBeenCalledTimes(1);
  });

  test("a throwing sweep never fails the write", async () => {
    clearRetiredLegacyProviderSecrets.mockImplementation(() => {
      throw new Error("boom");
    });
    const result = await persistOfficialProviderSecret(
      "openai_api_key",
      "sk-x",
      () => true,
    );
    expect(result).toMatchObject({ ok: true, status: "stored" });
  });

  test("delete does not sweep and leaves presence false", async () => {
    const result = await persistOfficialProviderSecret(
      "openai_api_key",
      "",
      () => true,
    );
    expect(result).toMatchObject({ ok: true, status: "deleted" });
    expect(setRuntimeProviderCredentialPresence).toHaveBeenLastCalledWith(
      "openai",
      false,
    );
    expect(clearRetiredLegacyProviderSecrets).not.toHaveBeenCalled();
  });
});

describe("legacy-only fallback is fail-closed for a retired credential", () => {
  test("retired + legacy-only → reported as a failure, session downgraded", async () => {
    legacyProviderSecretRetired.mockReturnValue(true);
    settingsStorageBridge.setProviderCredential.mockResolvedValue({
      ok: true,
      status: "legacy-only",
    });

    const result = await persistOfficialProviderSecret(
      "openai_api_key",
      "sk-x",
      () => true,
    );

    // Never a silent success: the credential reached neither SQL (main deleted
    // the row) nor legacy (the mirror is retired), so the UI must say "retry".
    expect(result).toMatchObject({
      ok: false,
      status: "not-synced",
      errorCode: "secret_storage_unavailable",
    });
    // The downgrade reopens the legacy path, so the user's retry stores for real.
    expect(markSecretStorageUnavailableForSession).toHaveBeenCalledTimes(1);
  });

  test("NOT retired + legacy-only → today's success is unchanged", async () => {
    settingsStorageBridge.setProviderCredential.mockResolvedValue({
      ok: true,
      status: "legacy-only",
    });

    const result = await persistOfficialProviderSecret(
      "openai_api_key",
      "sk-x",
      () => true,
    );

    expect(result).toMatchObject({
      ok: true,
      status: "legacy-only",
      reason: "secret-storage-unavailable",
    });
    expect(markSecretStorageUnavailableForSession).not.toHaveBeenCalled();
  });

  test("retired + write bridge gone mid-flight → failure, never a legacy-only success", async () => {
    legacyProviderSecretRetired.mockReturnValue(true);
    getBootstrapConfiguredCredentials.mockReturnValue(["openai"]);
    isProviderCredentialsWriteBridgeAvailable.mockReturnValue(false);

    const result = await persistOfficialProviderSecret(
      "openai_api_key",
      "sk-x",
      () => true,
    );

    expect(result).toMatchObject({
      ok: false,
      status: "not-synced",
      errorCode: "settings_storage_unavailable",
    });
  });
});

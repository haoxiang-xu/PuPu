import {
  customProviderSecretId,
  legacyProviderSecretFieldRetired,
  legacyProviderSecretRetired,
  providerSecretIdForField,
  retiredCustomProviderSlugs,
} from "./provider_secret_retirement";
import {
  getBootstrapConfiguredCredentials,
  getBootstrapSecretStorageStatus,
  isProviderCredentialsMigrationComplete,
  isProviderCredentialsWriteBridgeAvailable,
} from "./bridges/settings_storage_bridge";

jest.mock("./bridges/settings_storage_bridge", () => ({
  getBootstrapConfiguredCredentials: jest.fn(),
  getBootstrapSecretStorageStatus: jest.fn(),
  isProviderCredentialsMigrationComplete: jest.fn(),
  isProviderCredentialsWriteBridgeAvailable: jest.fn(),
}));

// The "SQL is fully authoritative" baseline; each test flips ONE lever so a
// failure names the exact clause that stopped holding.
beforeEach(() => {
  isProviderCredentialsWriteBridgeAvailable.mockReturnValue(true);
  getBootstrapSecretStorageStatus.mockReturnValue("available");
  isProviderCredentialsMigrationComplete.mockReturnValue(true);
  getBootstrapConfiguredCredentials.mockReturnValue([
    "openai",
    "anthropic",
    "custom.acme",
  ]);
});

describe("legacyProviderSecretRetired — the four gate clauses", () => {
  test("all four clauses hold → retired", () => {
    expect(legacyProviderSecretRetired("openai")).toBe(true);
    expect(legacyProviderSecretRetired("anthropic")).toBe(true);
    expect(legacyProviderSecretRetired("custom.acme")).toBe(true);
  });

  test("clause 1: no steady-state write bridge → never retired", () => {
    isProviderCredentialsWriteBridgeAvailable.mockReturnValue(false);
    expect(legacyProviderSecretRetired("openai")).toBe(false);
  });

  test("clause 2: safeStorage unavailable → never retired (degraded machine keeps legacy)", () => {
    getBootstrapSecretStorageStatus.mockReturnValue("unavailable");
    expect(legacyProviderSecretRetired("openai")).toBe(false);
  });

  test("clause 3: store migration not complete → never retired", () => {
    isProviderCredentialsMigrationComplete.mockReturnValue(false);
    expect(legacyProviderSecretRetired("openai")).toBe(false);
  });

  test("clause 4: credential not in the SQL identity list → that id is not retired", () => {
    getBootstrapConfiguredCredentials.mockReturnValue(["anthropic"]);
    expect(legacyProviderSecretRetired("openai")).toBe(false);
    expect(legacyProviderSecretRetired("anthropic")).toBe(true);
  });

  test("clause 4 is PER CREDENTIAL: one unmigrated id does not block the others", () => {
    getBootstrapConfiguredCredentials.mockReturnValue([
      "openai",
      "custom.acme",
    ]);
    expect(legacyProviderSecretRetired("openai")).toBe(true);
    expect(legacyProviderSecretRetired("custom.acme")).toBe(true);
    expect(legacyProviderSecretRetired("anthropic")).toBe(false);
  });

  test("malformed id is never retired", () => {
    expect(legacyProviderSecretRetired("")).toBe(false);
    expect(legacyProviderSecretRetired(null)).toBe(false);
    expect(legacyProviderSecretRetired(undefined)).toBe(false);
    expect(legacyProviderSecretRetired(123)).toBe(false);
  });

  test("an unknown id is not retired even under a fully authoritative gate", () => {
    expect(legacyProviderSecretRetired("gemini")).toBe(false);
  });
});

describe("legacyProviderSecretFieldRetired", () => {
  test("maps the two official legacy fields to their identities", () => {
    expect(legacyProviderSecretFieldRetired("openai_api_key")).toBe(true);
    expect(legacyProviderSecretFieldRetired("anthropic_api_key")).toBe(true);
  });

  test("custom_provider_secrets has no single identity → false", () => {
    expect(legacyProviderSecretFieldRetired("custom_provider_secrets")).toBe(
      false,
    );
  });

  test("unknown field → false", () => {
    expect(legacyProviderSecretFieldRetired("__proto__")).toBe(false);
    expect(legacyProviderSecretFieldRetired("nope")).toBe(false);
  });
});

describe("retiredCustomProviderSlugs", () => {
  test("returns only the slugs whose custom.<slug> is configured in SQL", () => {
    getBootstrapConfiguredCredentials.mockReturnValue([
      "custom.acme",
      "custom.beta",
    ]);
    const retired = retiredCustomProviderSlugs(["acme", "beta", "gamma"]);
    expect([...retired].sort()).toEqual(["acme", "beta"]);
  });

  test("a failing global clause retires nothing at all", () => {
    getBootstrapSecretStorageStatus.mockReturnValue("unavailable");
    expect(retiredCustomProviderSlugs(["acme"]).size).toBe(0);
  });

  test("empty / malformed input is safe", () => {
    expect(retiredCustomProviderSlugs([]).size).toBe(0);
    expect(retiredCustomProviderSlugs(null).size).toBe(0);
    expect(retiredCustomProviderSlugs(["", null, 7]).size).toBe(0);
  });

  test("does not touch the bridge when there is nothing to test", () => {
    retiredCustomProviderSlugs([]);
    expect(getBootstrapConfiguredCredentials).not.toHaveBeenCalled();
  });
});

describe("identity helpers", () => {
  test("providerSecretIdForField", () => {
    expect(providerSecretIdForField("openai_api_key")).toBe("openai");
    expect(providerSecretIdForField("anthropic_api_key")).toBe("anthropic");
    expect(providerSecretIdForField("custom_provider_secrets")).toBe("");
    expect(providerSecretIdForField("__proto__")).toBe("");
  });

  test("customProviderSecretId", () => {
    expect(customProviderSecretId("acme")).toBe("custom.acme");
    expect(customProviderSecretId("")).toBe("");
    expect(customProviderSecretId(null)).toBe("");
  });
});

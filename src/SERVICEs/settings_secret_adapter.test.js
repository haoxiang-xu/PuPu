import {
  PROVIDER_SECRET_FIELDS,
  CUSTOM_PROVIDER_SECRETS_FIELD,
  SENSITIVE_MODEL_PROVIDER_FIELDS,
  readProviderSecret,
  writeProviderSecret,
  readCustomProviderSecrets,
  writeCustomProviderSecrets,
} from "./settings_secret_adapter";

const SETTINGS_KEY = "settings";

const seedRoot = (root) => {
  window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(root));
};

const parseRoot = () =>
  JSON.parse(window.localStorage.getItem(SETTINGS_KEY) || "{}");

beforeEach(() => {
  window.localStorage.clear();
});

describe("field constants", () => {
  test("cover exactly the three Phase 4-deferred secret fields", () => {
    expect([...PROVIDER_SECRET_FIELDS]).toEqual([
      "openai_api_key",
      "anthropic_api_key",
    ]);
    expect(CUSTOM_PROVIDER_SECRETS_FIELD).toBe("custom_provider_secrets");
    expect([...SENSITIVE_MODEL_PROVIDER_FIELDS]).toEqual([
      "openai_api_key",
      "anthropic_api_key",
      "custom_provider_secrets",
    ]);
  });
});

describe("defaults", () => {
  test("empty storage reads as empty string / empty object", () => {
    expect(readProviderSecret("openai_api_key")).toBe("");
    expect(readProviderSecret("anthropic_api_key")).toBe("");
    expect(readCustomProviderSecrets()).toEqual({});
  });

  test("non-string stored secret normalizes to empty string", () => {
    seedRoot({ model_providers: { openai_api_key: 12345 } });
    expect(readProviderSecret("openai_api_key")).toBe("");
  });
});

describe("round trips", () => {
  test("provider api keys write and read back", () => {
    expect(writeProviderSecret("openai_api_key", "sk-openai")).toBe(true);
    expect(writeProviderSecret("anthropic_api_key", "sk-anthropic")).toBe(true);
    expect(readProviderSecret("openai_api_key")).toBe("sk-openai");
    expect(readProviderSecret("anthropic_api_key")).toBe("sk-anthropic");
  });

  test("custom provider secrets write and read back as a detached clone", () => {
    expect(
      writeCustomProviderSecrets({ "prov-1": { api_key: "sk-custom" } }),
    ).toBe(true);
    const first = readCustomProviderSecrets();
    expect(first).toEqual({ "prov-1": { api_key: "sk-custom" } });
    first["prov-1"].api_key = "mutated";
    expect(readCustomProviderSecrets()).toEqual({
      "prov-1": { api_key: "sk-custom" },
    });
  });

  test("non-string provider secret writes store the raw value verbatim (legacy parity, stays inert)", () => {
    // Legacy writeModelProviders spread the patch verbatim; readers
    // type-check non-strings away. String() coercion would turn junk into a
    // live-looking API key — verify it never happens.
    seedRoot({ model_providers: { openai_api_key: "sk-old" } });

    expect(writeProviderSecret("openai_api_key", null)).toBe(true);
    expect(parseRoot().model_providers.openai_api_key).toBeNull();
    expect(readProviderSecret("openai_api_key")).toBe("");

    expect(writeProviderSecret("openai_api_key", 12345)).toBe(true);
    expect(parseRoot().model_providers.openai_api_key).toBe(12345);
    expect(readProviderSecret("openai_api_key")).toBe(""); // inert, not "12345"

    expect(writeProviderSecret("openai_api_key", { nested: "junk" })).toBe(true);
    expect(parseRoot().model_providers.openai_api_key).toEqual({
      nested: "junk",
    });
    expect(readProviderSecret("openai_api_key")).toBe(""); // not "[object Object]"

    // undefined drops the field on serialization — same as the legacy spread
    expect(writeProviderSecret("openai_api_key", undefined)).toBe(true);
    expect(
      Object.prototype.hasOwnProperty.call(
        parseRoot().model_providers,
        "openai_api_key",
      ),
    ).toBe(false);
  });

  test("non-object custom secrets normalize to empty object", () => {
    seedRoot({ model_providers: { custom_provider_secrets: { a: 1 } } });
    expect(writeCustomProviderSecrets("nonsense")).toBe(true);
    expect(parseRoot().model_providers.custom_provider_secrets).toEqual({});
  });
});

describe("isolation — only the target field moves", () => {
  test("writing one secret preserves every other root and provider field", () => {
    seedRoot({
      appearance: { theme_mode: "dark_mode", locale: "en" },
      ui: { side_menu_open: true },
      unknown_future_namespace: { keep: ["me"] },
      model_providers: {
        openai_api_key: "sk-old-openai",
        custom_providers: [{ id: "prov-1", base_url: "http://x" }],
        custom_provider_secrets: { "prov-1": { api_key: "sk-c" } },
        some_future_field: 42,
      },
    });

    expect(writeProviderSecret("anthropic_api_key", "sk-new")).toBe(true);

    const root = parseRoot();
    expect(root.appearance).toEqual({ theme_mode: "dark_mode", locale: "en" });
    expect(root.ui).toEqual({ side_menu_open: true });
    expect(root.unknown_future_namespace).toEqual({ keep: ["me"] });
    expect(root.model_providers.openai_api_key).toBe("sk-old-openai");
    expect(root.model_providers.custom_providers).toEqual([
      { id: "prov-1", base_url: "http://x" },
    ]);
    expect(root.model_providers.custom_provider_secrets).toEqual({
      "prov-1": { api_key: "sk-c" },
    });
    expect(root.model_providers.some_future_field).toBe(42);
    expect(root.model_providers.anthropic_api_key).toBe("sk-new");
  });

  test("writing custom secrets preserves the api key fields", () => {
    seedRoot({
      model_providers: {
        openai_api_key: "sk-openai",
        anthropic_api_key: "sk-anthropic",
      },
    });
    expect(writeCustomProviderSecrets({ p: { api_key: "k" } })).toBe(true);
    const providers = parseRoot().model_providers;
    expect(providers.openai_api_key).toBe("sk-openai");
    expect(providers.anthropic_api_key).toBe("sk-anthropic");
    expect(providers.custom_provider_secrets).toEqual({ p: { api_key: "k" } });
  });
});

describe("corruption safety", () => {
  test("corrupt root JSON: reads return defaults, writes are refused", () => {
    window.localStorage.setItem(SETTINGS_KEY, "{not valid json");
    expect(readProviderSecret("openai_api_key")).toBe("");
    expect(readCustomProviderSecrets()).toEqual({});
    expect(writeProviderSecret("openai_api_key", "sk-x")).toBe(false);
    // the corrupt blob is left exactly as-is — never clobbered
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBe("{not valid json");
  });

  test("non-object root JSON: writes are refused, blob untouched", () => {
    window.localStorage.setItem(SETTINGS_KEY, "[1,2,3]");
    expect(writeProviderSecret("anthropic_api_key", "sk-x")).toBe(false);
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBe("[1,2,3]");
  });

  test("non-object model_providers is replaced only on write", () => {
    seedRoot({ model_providers: "corrupted" });
    expect(readProviderSecret("openai_api_key")).toBe("");
    expect(writeProviderSecret("openai_api_key", "sk-x")).toBe(true);
    expect(parseRoot().model_providers).toEqual({ openai_api_key: "sk-x" });
  });

  test("repairCorruptRoot opt-in: custom secrets write rebuilds a corrupt root (legacy custom-store parity)", () => {
    window.localStorage.setItem(SETTINGS_KEY, "{not valid json");
    // default stays refuse-don't-clobber
    expect(writeCustomProviderSecrets({ p: "k" })).toBe(false);
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBe("{not valid json");
    // opt-in repairs from {} and persists — the legacy clobber semantics of
    // custom_provider_store's writers
    expect(
      writeCustomProviderSecrets({ p: "k" }, { repairCorruptRoot: true }),
    ).toBe(true);
    expect(parseRoot()).toEqual({
      model_providers: { custom_provider_secrets: { p: "k" } },
    });
    expect(readCustomProviderSecrets()).toEqual({ p: "k" });
  });

  test("repairCorruptRoot also covers a non-object root", () => {
    window.localStorage.setItem(SETTINGS_KEY, "[1,2,3]");
    expect(
      writeCustomProviderSecrets({ p: "k" }, { repairCorruptRoot: true }),
    ).toBe(true);
    expect(parseRoot()).toEqual({
      model_providers: { custom_provider_secrets: { p: "k" } },
    });
  });
});

describe("field validation", () => {
  test("unknown provider secret fields throw on read and write", () => {
    expect(() => readProviderSecret("custom_provider_secrets")).toThrow(
      /unknown provider secret field/,
    );
    expect(() => writeProviderSecret("theme_mode", "x")).toThrow(
      /unknown provider secret field/,
    );
  });
});

/* ── N+1 retirement: no new plaintext, gated deletion ──────────────────── */

// The retirement gate is mocked here so this suite tests the ADAPTER's
// behaviour under each gate answer; the gate's own four-clause logic has its
// own suite (provider_secret_retirement.test.js).
jest.mock("./provider_secret_retirement", () => {
  const actual = jest.requireActual("./provider_secret_retirement");
  return {
    ...actual,
    legacyProviderSecretFieldRetired: jest.fn(() => false),
    retiredCustomProviderSlugs: jest.fn(() => new Set()),
  };
});

const retirement = require("./provider_secret_retirement");
const { clearRetiredLegacyProviderSecrets } = require("./settings_secret_adapter");

const retireFields = (...fields) => {
  retirement.legacyProviderSecretFieldRetired.mockImplementation((field) =>
    fields.includes(field),
  );
};
const retireSlugs = (...slugs) => {
  retirement.retiredCustomProviderSlugs.mockImplementation(
    (candidates) =>
      new Set((candidates || []).filter((slug) => slugs.includes(slug))),
  );
};

beforeEach(() => {
  // CRA's jest preset resets mock implementations before each test; restore the
  // "nothing is retired" default so the suites above stay legacy-exact.
  retirement.legacyProviderSecretFieldRetired.mockImplementation(() => false);
  retirement.retiredCustomProviderSlugs.mockImplementation(() => new Set());
});

describe("write path stops producing plaintext once retired", () => {
  test("retired official field: write stores NO value and reports success", () => {
    retireFields("openai_api_key");
    expect(writeProviderSecret("openai_api_key", "sk-NEVER-STORED")).toBe(true);
    expect(window.localStorage.getItem(SETTINGS_KEY) || "").not.toContain(
      "sk-NEVER-STORED",
    );
    expect(readProviderSecret("openai_api_key")).toBe("");
  });

  test("retired official field: an existing residue is stripped by the write", () => {
    seedRoot({
      appearance: { theme_mode: "dark_mode" },
      model_providers: {
        openai_api_key: "sk-RESIDUE",
        anthropic_api_key: "sk-ant-keep",
        custom_providers: [{ id: "acme" }],
      },
    });
    retireFields("openai_api_key");
    expect(writeProviderSecret("openai_api_key", "sk-NEW")).toBe(true);
    const root = parseRoot();
    expect(root.model_providers).not.toHaveProperty("openai_api_key");
    // Everything else is untouched — only the retired field is stripped.
    expect(root.model_providers.anthropic_api_key).toBe("sk-ant-keep");
    expect(root.model_providers.custom_providers).toEqual([{ id: "acme" }]);
    expect(root.appearance).toEqual({ theme_mode: "dark_mode" });
  });

  test("non-retired field keeps the exact legacy write behaviour", () => {
    expect(writeProviderSecret("anthropic_api_key", "sk-ant")).toBe(true);
    expect(readProviderSecret("anthropic_api_key")).toBe("sk-ant");
  });

  test("retired custom slug is filtered out of a whole-map write", () => {
    retireSlugs("acme");
    expect(
      writeCustomProviderSecrets({ acme: "sk-NEVER", beta: "sk-beta" }),
    ).toBe(true);
    expect(readCustomProviderSecrets()).toEqual({ beta: "sk-beta" });
    expect(window.localStorage.getItem(SETTINGS_KEY) || "").not.toContain(
      "sk-NEVER",
    );
  });

  test("all slugs retired → the field is removed rather than left as {}", () => {
    seedRoot({ model_providers: { custom_providers: [] } });
    retireSlugs("acme");
    expect(writeCustomProviderSecrets({ acme: "sk-NEVER" })).toBe(true);
    const root = parseRoot();
    expect(root.model_providers).not.toHaveProperty("custom_provider_secrets");
    expect(root.model_providers.custom_providers).toEqual([]);
  });

  test("a genuine clear-all with nothing retired still writes the legacy {}", () => {
    expect(writeCustomProviderSecrets({})).toBe(true);
    expect(parseRoot().model_providers.custom_provider_secrets).toEqual({});
  });
});

describe("clearRetiredLegacyProviderSecrets", () => {
  test("no-op when nothing is retired", () => {
    seedRoot({ model_providers: { openai_api_key: "sk-keep" } });
    expect(clearRetiredLegacyProviderSecrets()).toEqual({
      ok: true,
      changed: false,
      cleared: [],
    });
    expect(readProviderSecret("openai_api_key")).toBe("sk-keep");
  });

  test("deletes ONLY the retired credentials and reports identities", () => {
    seedRoot({
      app: { setup_completed: true },
      model_providers: {
        openai_api_key: "sk-openai",
        anthropic_api_key: "sk-anthropic",
        custom_provider_secrets: { acme: "sk-acme", beta: "sk-beta" },
        custom_providers: [{ id: "acme" }],
      },
    });
    retireFields("openai_api_key");
    retireSlugs("acme");

    const result = clearRetiredLegacyProviderSecrets();
    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.cleared.sort()).toEqual(["custom.acme", "openai"]);

    const root = parseRoot();
    expect(root.model_providers).not.toHaveProperty("openai_api_key");
    expect(root.model_providers.anthropic_api_key).toBe("sk-anthropic");
    expect(root.model_providers.custom_provider_secrets).toEqual({
      beta: "sk-beta",
    });
    expect(root.model_providers.custom_providers).toEqual([{ id: "acme" }]);
    expect(root.app).toEqual({ setup_completed: true });

    const raw = window.localStorage.getItem(SETTINGS_KEY) || "";
    expect(raw).not.toContain("sk-openai");
    expect(raw).not.toContain("sk-acme");
  });

  test("removes an emptied custom_provider_secrets field entirely", () => {
    seedRoot({
      model_providers: { custom_provider_secrets: { acme: "sk-acme" } },
    });
    retireSlugs("acme");
    expect(clearRetiredLegacyProviderSecrets().cleared).toEqual([
      "custom.acme",
    ]);
    expect(parseRoot().model_providers).not.toHaveProperty(
      "custom_provider_secrets",
    );
  });

  test("refuses on a corrupt root and never clobbers it", () => {
    window.localStorage.setItem(SETTINGS_KEY, "{not json");
    retireFields("openai_api_key", "anthropic_api_key");
    const result = clearRetiredLegacyProviderSecrets();
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("legacy-root-unreadable");
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBe("{not json");
  });

  test("reports a failed localStorage write and leaves the plaintext for a retry", () => {
    seedRoot({ model_providers: { openai_api_key: "sk-openai" } });
    retireFields("openai_api_key");
    const setItem = jest
      .spyOn(window.localStorage.__proto__, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
    try {
      const result = clearRetiredLegacyProviderSecrets();
      expect(result.ok).toBe(false);
      expect(result.reason).toBe("legacy-write-failed");
    } finally {
      setItem.mockRestore();
    }
    expect(readProviderSecret("openai_api_key")).toBe("sk-openai");
  });

  test("is idempotent — a second sweep changes nothing", () => {
    seedRoot({ model_providers: { openai_api_key: "sk-openai" } });
    retireFields("openai_api_key");
    expect(clearRetiredLegacyProviderSecrets().changed).toBe(true);
    expect(clearRetiredLegacyProviderSecrets()).toEqual({
      ok: true,
      changed: false,
      cleared: [],
    });
  });

  test("empty storage is a clean no-op", () => {
    retireFields("openai_api_key");
    expect(clearRetiredLegacyProviderSecrets()).toEqual({
      ok: true,
      changed: false,
      cleared: [],
    });
  });
});

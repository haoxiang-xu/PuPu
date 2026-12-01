import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import api from "../../../SERVICEs/api";
import { useChatInputModels } from "./use_chat_input_models";
import { writeFeatureFlags } from "../../../SERVICEs/feature_flags";

jest.mock("../../../SERVICEs/api", () => ({
  __esModule: true,
  default: {
    ollama: {
      listChatModels: jest.fn(),
      listModels: jest.fn(),
    },
  },
}));

jest.mock("../../../SERVICEs/provider_secret_status", () => ({
  providerSecretConfigured: jest.fn((id) =>
    ["openai", "anthropic"].includes(id),
  ),
}));

jest.mock("../../../SERVICEs/model_catalog_refresh", () => ({
  subscribeModelCatalogRefresh: jest.fn(() => () => {}),
  emitModelCatalogRefresh: jest.fn(),
}));

const HookHarness = ({ modelCatalog, selectedModelId = "" }) => {
  const { modelOptions } = useChatInputModels({
    model_catalog: modelCatalog,
    selected_model_id: selectedModelId,
  });

  return (
    <pre data-testid="options">{JSON.stringify(modelOptions, null, 2)}</pre>
  );
};

const readOptions = () =>
  JSON.parse(screen.getByTestId("options").textContent || "[]");

describe("useChatInputModels", () => {
  beforeEach(() => {
    api.ollama.listChatModels.mockReset();
    api.ollama.listModels.mockReset();
    const { providerSecretConfigured } = require("../../../SERVICEs/provider_secret_status");
    providerSecretConfigured.mockImplementation((id) =>
      ["openai", "anthropic"].includes(id),
    );
  });

  test("uses chat-only live Ollama models for selector options", async () => {
    api.ollama.listChatModels.mockResolvedValue([{ name: "llama3", size: 42 }]);
    api.ollama.listModels.mockResolvedValue([
      { name: "nomic-embed-text", size: 8 },
    ]);

    render(
      <HookHarness
        modelCatalog={{
          providers: {
            ollama: ["catalog-model"],
            openai: [],
            anthropic: [],
          },
        }}
      />,
    );

    await waitFor(() => expect(api.ollama.listChatModels).toHaveBeenCalledTimes(1));
    expect(api.ollama.listModels).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(readOptions()[0].options).toEqual([
        {
          value: "ollama:llama3",
          label: "llama3",
          trigger_label: "llama3",
        },
      ]),
    );
  });

  test("falls back to provider catalog when live chat model fetch fails", async () => {
    api.ollama.listChatModels.mockRejectedValue(new Error("offline"));

    render(
      <HookHarness
        modelCatalog={{
          providers: {
            ollama: ["llama3"],
            openai: ["gpt-4.1"],
            anthropic: [],
          },
        }}
      />,
    );

    await waitFor(() => expect(api.ollama.listChatModels).toHaveBeenCalledTimes(1));
    const options = readOptions();
    const ollamaGroup = options.find((group) => group.group === "Ollama");

    expect(ollamaGroup.options).toEqual([
      {
        value: "ollama:llama3",
        label: "llama3",
        trigger_label: "llama3",
      },
    ]);
    expect(
      ollamaGroup.options.find((option) => option.label === "nomic-embed-text"),
    ).toBeUndefined();
  });

  test("hides OpenAI and Anthropic groups when no API keys are configured", async () => {
    const { providerSecretConfigured } = require("../../../SERVICEs/provider_secret_status");
    providerSecretConfigured.mockReturnValue(false);
    api.ollama.listChatModels.mockResolvedValue([]);

    render(
      <HookHarness
        modelCatalog={{
          providers: {
            ollama: [],
            openai: ["gpt-4o"],
            anthropic: ["claude-3-7-sonnet-latest"],
          },
        }}
      />,
    );

    await waitFor(() => expect(api.ollama.listChatModels).toHaveBeenCalledTimes(1));
    const options = readOptions();
    expect(options.find((g) => g.group === "OpenAI")).toBeUndefined();
    expect(options.find((g) => g.group === "Anthropic")).toBeUndefined();
  });

  test("shows only OpenAI group when only OpenAI key is configured", async () => {
    const { providerSecretConfigured } = require("../../../SERVICEs/provider_secret_status");
    providerSecretConfigured.mockImplementation((id) => id === "openai");
    api.ollama.listChatModels.mockResolvedValue([]);

    render(
      <HookHarness
        modelCatalog={{
          providers: {
            ollama: [],
            openai: ["gpt-4o"],
            anthropic: ["claude-3-7-sonnet-latest"],
          },
        }}
      />,
    );

    await waitFor(() => expect(api.ollama.listChatModels).toHaveBeenCalledTimes(1));
    const options = readOptions();
    expect(options.find((g) => g.group === "OpenAI")).toBeDefined();
    expect(options.find((g) => g.group === "Anthropic")).toBeUndefined();
  });

  describe("custom provider gating (through the hook)", () => {
    const {
      addCustomProvider,
      normalizeCustomProvider,
      setCustomProviderEnabled,
      setCustomProviderSecret,
    } = require("../../../SERVICEs/custom_provider_store");

    const seed = ({ enabled = true, withSecret = true } = {}) => {
      const norm = normalizeCustomProvider({
        format: "pupu-model-provider",
        format_version: 1,
        provider: {
          config_version: 1,
          id: "sap-hyperspace",
          display_name: "SAP Hyperspace",
          protocol: "anthropic",
          base_url: "http://localhost:6655/anthropic",
          auth: { mode: "x-api-key" },
          default_model: "anthropic--claude-4.5-haiku",
          models: [{ id: "anthropic--claude-4.5-haiku", display_name: "Haiku" }],
        },
      });
      addCustomProvider(norm.provider);
      if (enabled) {
        setCustomProviderEnabled("sap-hyperspace", true);
      }
      if (withSecret) {
        setCustomProviderSecret("sap-hyperspace", "hs-key");
      }
    };

    beforeEach(() => {
      window.localStorage.clear();
      writeFeatureFlags({ enable_custom_model_providers: true });
      const { providerSecretConfigured } = require("../../../SERVICEs/provider_secret_status");
      const actualProviderStatus = jest.requireActual(
        "../../../SERVICEs/provider_secret_status",
      );
      providerSecretConfigured.mockImplementation(
        actualProviderStatus.providerSecretConfigured,
      );
    });

    afterEach(() => {
      window.localStorage.clear();
    });

    test("enabled + keyed custom provider surfaces as a group", async () => {
      seed();
      api.ollama.listChatModels.mockResolvedValue([]);

      render(<HookHarness modelCatalog={{ providers: {} }} />);

      await waitFor(() =>
        expect(api.ollama.listChatModels).toHaveBeenCalledTimes(1),
      );
      const custom = readOptions().find((g) => g.is_custom);
      expect(custom).toBeDefined();
      expect(custom.group_key).toBe("custom.sap-hyperspace");
      expect(custom.options[0].value).toBe(
        "custom.sap-hyperspace:anthropic--claude-4.5-haiku",
      );
    });

    test("enabled provider without a key is gated out", async () => {
      seed({ withSecret: false });
      api.ollama.listChatModels.mockResolvedValue([]);

      render(<HookHarness modelCatalog={{ providers: {} }} />);

      await waitFor(() =>
        expect(api.ollama.listChatModels).toHaveBeenCalledTimes(1),
      );
      expect(readOptions().find((g) => g.is_custom)).toBeUndefined();
    });

    test("disabled provider is gated out even with a key", async () => {
      seed({ enabled: false });
      api.ollama.listChatModels.mockResolvedValue([]);

      render(<HookHarness modelCatalog={{ providers: {} }} />);

      await waitFor(() =>
        expect(api.ollama.listChatModels).toHaveBeenCalledTimes(1),
      );
      expect(readOptions().find((g) => g.is_custom)).toBeUndefined();
    });

    test("feature flag gates out configured custom providers", async () => {
      seed();
      writeFeatureFlags({ enable_custom_model_providers: false });
      api.ollama.listChatModels.mockResolvedValue([]);

      render(<HookHarness modelCatalog={{ providers: {} }} />);

      await waitFor(() =>
        expect(api.ollama.listChatModels).toHaveBeenCalledTimes(1),
      );
      expect(readOptions().find((g) => g.is_custom)).toBeUndefined();
    });

    /* #202: the flag gates user-authored providers only. A shipped provider
       reaches the selector on its key alone, like any first-class provider. */
    test("a keyed shipped provider surfaces with the flag off", async () => {
      const {
        setCustomProviderSecret,
      } = require("../../../SERVICEs/custom_provider_store");
      setCustomProviderSecret("deepseek", "sk-deepseek-key");
      writeFeatureFlags({ enable_custom_model_providers: false });
      api.ollama.listChatModels.mockResolvedValue([]);

      render(<HookHarness modelCatalog={{ providers: {} }} />);

      await waitFor(() =>
        expect(api.ollama.listChatModels).toHaveBeenCalledTimes(1),
      );
      const group = readOptions().find((g) => g.group === "DeepSeek");
      expect(group).toBeDefined();
      expect(group.options.map((o) => o.value)).toContain(
        "custom.deepseek:deepseek-v4-flash",
      );
    });

    test("an unkeyed shipped provider stays out of the selector", async () => {
      writeFeatureFlags({ enable_custom_model_providers: false });
      api.ollama.listChatModels.mockResolvedValue([]);

      render(<HookHarness modelCatalog={{ providers: {} }} />);

      await waitFor(() =>
        expect(api.ollama.listChatModels).toHaveBeenCalledTimes(1),
      );
      expect(readOptions().find((g) => g.group === "DeepSeek")).toBeUndefined();
    });
  });
});

test("selecting a CLI engine opens its rail instead of the previous provider", async () => {
  api.ollama.listChatModels.mockResolvedValue([{ name: "local" }]);
  const catalog = { providers: {}, cliEngines: [{ id: "codex" }] };
  const { rerender } = render(<HookHarness modelCatalog={catalog} selectedModelId="ollama:local" />);
  await waitFor(() => expect(readOptions().some(group => group.group === "Ollama")).toBe(true));
  rerender(<HookHarness modelCatalog={catalog} selectedModelId="openbox:codex" />);
  await waitFor(() => {
    expect(readOptions().find(group => group.group === "Codex").collapsed).toBe(false);
    expect(readOptions().find(group => group.group === "Ollama").collapsed).toBe(true);
  });
});


test("CLI options expose only actual models of the selected engine without altering provider IDs", async () => {
  api.ollama.listChatModels.mockResolvedValue([]);
  render(<HookHarness modelCatalog={{ providers: { ollama: ["local"] }, cliEngines: [{ id: "codex" }, { id: "claude" }], cliModelsByEngine: { codex: [{ id: "model/a", name: "Model A" }], claude: [{ id: "model-b", name: "Model B" }] } }} selectedModelId="openbox-model:codex:model%2Fa" />);
  await waitFor(() => expect(readOptions().find(group => group.group === "Codex").collapsed).toBe(false));
  expect(readOptions().find(group => group.group === "Codex").options.map(option => option.value)).toEqual(["openbox-model:codex:model%2Fa"])
  expect(readOptions().find(group => group.group === "Claude Code CLI").options.map(option => option.value)).toEqual(["openbox-model:claude:model-b"]);
  expect(readOptions().find(group => group.group === "Ollama").options[0].value).toBe("ollama:local");
});

test("empty CLI catalogs keep engine groups without invented model rows", async () => {
  api.ollama.listChatModels.mockResolvedValue([]);
  render(<HookHarness modelCatalog={{ providers: {}, cliEngines: [{ id: "codex" }, { id: "claude" }], cliModelsByEngine: { codex: [], claude: [] } }} selectedModelId="openbox:codex" />);
  await waitFor(() => expect(readOptions().find(group => group.group === "Codex")).toBeDefined());
  expect(readOptions().find(group => group.group === "Codex").options).toEqual([]);
  expect(readOptions().find(group => group.group === "Claude Code CLI").options).toEqual([]);
});

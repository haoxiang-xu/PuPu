import { useCallback, useEffect, useMemo, useState } from "react";
import api from "../../../SERVICEs/api";
import { build_model_options } from "../utils/build_model_options";
import { MODEL_GROUPS, resolveModelGroupKey } from "../constants";
import {
  customProviderKey,
  readRuntimeProviderDefinitions,
} from "../../../SERVICEs/custom_provider_store";
import { providerSecretConfigured } from "../../../SERVICEs/provider_secret_status";
import { subscribeModelCatalogRefresh } from "../../../SERVICEs/model_catalog_refresh";
import { isFeatureFlagEnabled } from "../../../SERVICEs/feature_flags";
import { useCliProviders } from "../../../SERVICEs/cli_providers";

/**
 * Gated custom provider list for the selector: enabled AND
 * (auth.mode === "none" OR a stored secret exists) — design §6.3.
 * Returns a compact shape build_model_options understands.
 */
const read_custom_provider_groups = () => {
  let defs;
  try {
    // Shipped providers (DeepSeek / Kimi) are first class and never gated;
    // enable_custom_model_providers only admits user-authored ones (#202).
    defs = readRuntimeProviderDefinitions({
      includeUserAuthored: isFeatureFlagEnabled("enable_custom_model_providers"),
    });
  } catch (_error) {
    return [];
  }
  if (!Array.isArray(defs)) {
    return [];
  }
  return defs
    .filter((def) => {
      if (def.enabled !== true) {
        return false;
      }
      const authMode = def.auth?.mode || "none";
      if (authMode === "none") {
        return true;
      }
      return providerSecretConfigured(customProviderKey(def.id));
    })
    .map((def) => ({
      slug: def.id,
      display_name: def.display_name,
      default_model: def.default_model,
      models: def.models.map((m) => ({
        id: m.id,
        display_name: m.display_name,
      })),
    }));
};

const make_initial_collapsed = (selectedModelId, customGroups) => {
  const activeGroupKey = resolveModelGroupKey(selectedModelId);
  const collapsed = {};
  // Built-in groups collapse when they are not the active group.
  for (const groupName of Object.values(MODEL_GROUPS)) {
    collapsed[groupName] = groupName !== activeGroupKey;
  }
  // Custom groups keyed by full providerKey ("custom.<slug>").
  for (const provider of customGroups || []) {
    const providerKey = customProviderKey(provider.slug);
    if (providerKey) {
      collapsed[providerKey] = providerKey !== activeGroupKey;
    }
  }
  return collapsed;
};

const read_configured_providers = () => {
  return {
    hasOpenAI: providerSecretConfigured("openai"),
    hasAnthropic: providerSecretConfigured("anthropic"),
    hasGemini: providerSecretConfigured("gemini"),
    customGroups: read_custom_provider_groups(),
  };
};

export const useChatInputModels = ({ model_catalog, selected_model_id }) => {
  const cli = useCliProviders();
  const [liveOllamaModels, setLiveOllamaModels] = useState([]);
  const [configuredProviders, setConfiguredProviders] = useState(
    read_configured_providers,
  );
  const [collapsedGroups, setCollapsedGroups] = useState(() =>
    make_initial_collapsed(
      selected_model_id,
      read_custom_provider_groups(),
    ),
  );

  useEffect(() => {
    const match = /^openbox(?:-model)?:(codex|claude)(?::|$)/.exec(selected_model_id || "");
    if (!match) return;
    setCollapsedGroups(previous => {
      const next = Object.fromEntries(Object.keys(previous).map(key => [key, true]));
      next[`cli:${match[1]}`] = false;
      return next;
    });
  }, [selected_model_id]);

  const ollamaProviderModels = model_catalog?.providers?.ollama;
  const openaiProviderModels = model_catalog?.providers?.openai;
  const anthropicProviderModels = model_catalog?.providers?.anthropic;
  const geminiProviderModels = model_catalog?.providers?.gemini;

  useEffect(() => {
    let cancelled = false;
    /* A host without the Ollama bridge (a page that mounts this composer
       outside the chat) simply lists no local models. */
    Promise.resolve()
      .then(() => api.ollama.listChatModels())
      .then((models) => {
        if (!cancelled) {
          setLiveOllamaModels(models.map((m) => m.name));
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return subscribeModelCatalogRefresh(() => {
      setConfiguredProviders(read_configured_providers());
      api.ollama
        .listChatModels()
        .then((models) => {
          setLiveOllamaModels(models.map((m) => m.name));
        })
        .catch(() => {});
    });
  }, []);

  const handleGroupToggle = useCallback((groupName) => {
    setCollapsedGroups((previous) => ({
      ...previous,
      [groupName]: !(previous[groupName] ?? groupName.startsWith("cli:")),
    }));
  }, []);

  const modelOptions = useMemo(
    () =>
      build_model_options({
        live_ollama_models: liveOllamaModels,
        providers: {
          gemini: configuredProviders.hasGemini ? geminiProviderModels : [],
          ollama: ollamaProviderModels,
          openai: configuredProviders.hasOpenAI ? openaiProviderModels : [],
          anthropic: configuredProviders.hasAnthropic
            ? anthropicProviderModels
            : [],
        },
        custom_provider_groups: configuredProviders.customGroups,
        cli_engines: cli.available ? cli.engines.map(row => ({ ...row, id:row.engine,
          installed: !['missing','invalid'].includes(row.state) })) : model_catalog?.cliEngines,
        cli_models_by_engine: cli.available ? Object.fromEntries(cli.engines.map(row => [row.engine,
          row.state === 'ready' ? row.model_options || [] : []])) : model_catalog?.cliModelsByEngine,
        collapsed_groups: collapsedGroups,
      }),
    [
      liveOllamaModels,
      ollamaProviderModels,
      openaiProviderModels,
      anthropicProviderModels,
      geminiProviderModels,
      collapsedGroups,
      configuredProviders,
      model_catalog?.cliEngines,
      model_catalog?.cliModelsByEngine,
      cli,
    ],
  );

  return {
    modelOptions,
    handleGroupToggle,
  };
};

export default useChatInputModels;

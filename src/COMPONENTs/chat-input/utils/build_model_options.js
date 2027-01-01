import {
  CUSTOM_MODEL_GROUP_ICON,
  CUSTOM_MODEL_PREFIX,
  MODEL_GROUPS,
} from "../constants";
import { findShippedProviderBySlug } from "../../../SERVICEs/shipped_provider_registry";

/**
 * Builds grouped model options for the chat model selector.
 *
 * @param {object} params
 * @param {Array<string>} params.live_ollama_models
 * @param {object} params.providers
 * @param {object} params.collapsed_groups
 * @param {Array<object>} [params.custom_provider_groups] — already gated
 *        (enabled + usable) custom providers. Each: {slug, display_name,
 *        models: [{id, display_name}], default_model}.
 * @returns {Array<object>}
 */
export const build_model_options = ({
  live_ollama_models,
  providers,
  collapsed_groups,
  custom_provider_groups,
  cli_engines,
  cli_models_by_engine,
}) => {
  const groups = [];

  if (Array.isArray(cli_engines)) {
    const labels = { codex: "Codex", claude: "Claude Code CLI" };
    for (const engine of cli_engines) {
      if (!labels[engine.id]) continue;
      const label = labels[engine.id];
      const models = Array.isArray(cli_models_by_engine?.[engine.id]) ? cli_models_by_engine[engine.id] : [];
      const options = [...(engine.fixture === true && engine.installed === true
        ? [{ value: `openbox:${engine.id}`, label: "Offline fixture", trigger_label: `${label} · Offline fixture` }] : []),
        ...models.filter(model => typeof model?.id === "string" && model.id && typeof model.name === "string")
          .map(model => ({ value: `openbox-model:${engine.id}:${encodeURIComponent(model.id)}`,
            label: model.name, trigger_label: `${label} · ${model.name}` }))];
      if (!options.length) options.push({ value: `cli-setup:${engine.id}`, label,
        trigger_label: label });
      groups.push({
        group: label,
        group_key: `cli:${engine.id}`,
        icon: engine.id === "codex" ? "open_ai" : "Anthropic",
        collapsed: collapsed_groups?.[`cli:${engine.id}`] ?? true,
        options,
      });
    }
  }

  const ollamaProviderModels = Array.isArray(providers?.ollama)
    ? providers.ollama
    : [];
  const openaiProviderModels = Array.isArray(providers?.openai)
    ? providers.openai
    : [];
  const anthropicProviderModels = Array.isArray(providers?.anthropic)
    ? providers.anthropic
    : [];

  const ollamaModels =
    Array.isArray(live_ollama_models) && live_ollama_models.length > 0
      ? live_ollama_models
      : ollamaProviderModels;

  if (ollamaModels.length > 0) {
    groups.push({
      group: MODEL_GROUPS.OLLAMA,
      icon: "ollama",
      collapsed: Boolean(collapsed_groups?.[MODEL_GROUPS.OLLAMA]),
      options: ollamaModels.map((name) => ({
        value: `ollama:${name}`,
        label: name,
        trigger_label: name,
      })),
    });
  }

  if (openaiProviderModels.length > 0) {
    groups.push({
      group: MODEL_GROUPS.OPENAI,
      icon: "open_ai",
      collapsed: Boolean(collapsed_groups?.[MODEL_GROUPS.OPENAI]),
      options: openaiProviderModels.map((name) => ({
        value: `openai:${name}`,
        label: name,
        trigger_label: name,
      })),
    });
  }

  if (anthropicProviderModels.length > 0) {
    groups.push({
      group: MODEL_GROUPS.ANTHROPIC,
      icon: "Anthropic",
      collapsed: Boolean(collapsed_groups?.[MODEL_GROUPS.ANTHROPIC]),
      options: anthropicProviderModels.map((name) => ({
        value: `anthropic:${name}`,
        label: name,
        trigger_label: name,
      })),
    });
  }

  if (Array.isArray(providers?.gemini) && providers.gemini.length > 0) {
    groups.push({
      group: MODEL_GROUPS.GEMINI, icon: "gemini",
      collapsed: Boolean(collapsed_groups?.[MODEL_GROUPS.GEMINI]),
      options: providers.gemini.map((name) => ({ value: `gemini:${name}`, label: name, trigger_label: name })),
    });
  }

  // ── Custom-transport provider groups ──
  // One group per gated user provider or shipped provider. default_model is
  // ordered first. Both use the "custom.<slug>:" group value prefix, while
  // only user-defined providers carry the generic icon and "Custom" badge.
  const customGroups = Array.isArray(custom_provider_groups)
    ? custom_provider_groups
    : [];
  for (const provider of customGroups) {
    if (!provider || typeof provider.slug !== "string" || !provider.slug) {
      continue;
    }
    const models = Array.isArray(provider.models) ? provider.models : [];
    if (models.length === 0) {
      continue;
    }
    const providerKey = `${CUSTOM_MODEL_PREFIX}${provider.slug}`;
    const defaultModelId =
      typeof provider.default_model === "string" ? provider.default_model : "";

    // Order: default_model first, then the rest in declared order (de-duped).
    const orderedModels = [];
    const seen = new Set();
    if (defaultModelId) {
      const found = models.find((m) => m && m.id === defaultModelId);
      if (found) {
        orderedModels.push(found);
        seen.add(defaultModelId);
      }
    }
    for (const model of models) {
      if (!model || typeof model.id !== "string" || !model.id) {
        continue;
      }
      if (seen.has(model.id)) {
        continue;
      }
      seen.add(model.id);
      orderedModels.push(model);
    }
    if (orderedModels.length === 0) {
      continue;
    }

    const groupName =
      typeof provider.display_name === "string" && provider.display_name
        ? provider.display_name
        : provider.slug;
    const shippedProvider = findShippedProviderBySlug(provider.slug);

    groups.push({
      group: groupName,
      group_key: providerKey,
      icon: shippedProvider?.icon || CUSTOM_MODEL_GROUP_ICON,
      ...(!shippedProvider && { is_custom: true, badge: "Custom" }),
      collapsed: Boolean(
        collapsed_groups?.[providerKey] ?? collapsed_groups?.[groupName],
      ),
      options: orderedModels.map((model) => {
        const label =
          typeof model.display_name === "string" && model.display_name
            ? model.display_name
            : model.id;
        return {
          value: `${providerKey}:${model.id}`,
          label,
          trigger_label: label,
        };
      }),
    });
  }

  return groups;
};

export default build_model_options;

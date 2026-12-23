import { read_legacy_chat_catalog } from './legacy_chat_options';
import { createSkeletonRunObservationApi } from './skeleton_run_observation_api';
import {
  EMPTY_MODEL_CATALOG,
  FrontendApiError,
  assertBridgeMethod,
  hasBridgeMethod,
  isObject,
  normalizeUnchainStatus,
  normalizeModelCatalog,
  toFrontendApiError,
  withTimeout,
} from "./api.shared";
import { readWorkspaces } from "../COMPONENTs/settings/runtime";
import { invokeSkeletonBridge } from "./skeleton_resource_errors";
import { createManagedCodeApi } from "./managed_code_api";
import { createManagedTransferApi } from "./managed_transfer_api";
import { createSkeletonHookApi } from "./skeleton_hook_capabilities";
import { createSkeletonHookToolSetApi } from "./skeleton_hook_tool_set_capabilities";
import { createSkeletonHookWorkflowApi } from "./skeleton_hook_workflow_capabilities";
import { createSkeletonWorkflowToolApi } from "./skeleton_workflow_tool_capabilities";
import { readMemorySettings } from "../COMPONENTs/settings/memory/storage";
import { sanitizeSystemPromptSections } from "./system_prompt_sections";
import { DEFAULT_SYSTEM_PROMPT_V2_SECTIONS } from "./prompts/defaults";
import {
  CUSTOM_PROVIDER_PREFIX,
  buildProviderInjectionPayload,
  resolveProviderDefinition,
  readRuntimeProviderDefinitions,
  customProviderKey,
  getCustomProviderSecret,
  mapCustomModelCapabilities,
  parseCustomProviderKey,
} from "./custom_provider_store";
import { isFeatureFlagEnabled } from "./feature_flags";
import { skeleton_selection_resource_id } from "./skeleton_chat_selection";
import { isShippedSlug } from "./shipped_provider_registry";
import { readNamespace } from "./settings_repository";
import { validateDurablePresentationMetadata } from "./durable_interaction_presentation";
import { getLastSkillInventoryRevision } from "./skill_inventory_store";
import { injectReplyPacingIntoPayload } from "./reply_pacing";
import { readProviderSecret } from "./settings_secret_adapter";
import {
  providerSecretConfigured,
  secretInjectionAuthoritative,
} from "./provider_secret_status";
import {
  markSecretStorageUnavailableForSession,
} from "./bridges/settings_storage_bridge";

const SUPPORTED_REMOTE_PROVIDERS = new Set(["openai", "anthropic", "gemini"]);
const MEMORY_EMBEDDING_PROVIDERS = new Set(["auto", "openai", "ollama"]);
const DEFAULT_LONG_TERM_MEMORY_NAMESPACE = "pupu:default";

const withSecretStorageFailureLatch = (handlers = {}) => {
  const currentHandlers = isObject(handlers) ? handlers : {};
  const originalOnError = currentHandlers.onError;
  return {
    ...currentHandlers,
    onError: (error) => {
      if (error?.code === "secret_storage_unavailable") {
        markSecretStorageUnavailableForSession();
      }
      if (typeof originalOnError === "function") {
        originalOnError(error);
      }
    },
  };
};

const isLocalSecretStorageFailure = (value) =>
  value?.code === "secret_storage_unavailable" &&
  Number(value?.status) === 0;

const sanitizeSystemPromptV2Sections = (
  rawSections,
  { allowNull = false, keepEmptyStrings = false } = {},
) =>
  sanitizeSystemPromptSections(rawSections, {
    allowNull,
    keepEmptyStrings,
  });

// Runtime settings come from the settings repository (synchronous snapshot
// getter — the request-assembly path must stay synchronous, plan §2.2/§6-1B).
const readRuntimeSettings = () => {
  const runtime = readNamespace("runtime", {});
  return isObject(runtime) ? runtime : {};
};

const parseProviderFromModelValue = (modelValue) => {
  if (
    typeof modelValue !== "string" ||
    !modelValue.trim() ||
    !modelValue.includes(":")
  ) {
    return "";
  }

  // JS split(":", 1) truncates: for "custom.<slug>:model:with:colons" this
  // still yields the full "custom.<slug>" providerKey (design §4.2).
  const providerCandidate = modelValue.split(":", 1)[0].trim();

  // Custom provider addressing: only return the prefix when a matching
  // definition actually exists locally, else "" (design §6.2). We do NOT
  // lowercase here — slugs are already lowercase and the "custom." prefix
  // is literal; keeping case-exact avoids a spurious match on odd input.
  if (providerCandidate.startsWith(CUSTOM_PROVIDER_PREFIX)) {
    const parsed = parseCustomProviderKey(providerCandidate);
    if (parsed && parsed.slug && resolveProviderDefinition(parsed.slug)) {
      return providerCandidate;
    }
    return "";
  }

  const lowered = providerCandidate.toLowerCase();
  return SUPPORTED_REMOTE_PROVIDERS.has(lowered) ? lowered : "";
};

const detectProviderFromStreamPayload = (payload) => {
  if (!isObject(payload)) {
    return "";
  }

  const options = isObject(payload.options) ? payload.options : {};

  const providerFromModelId =
    parseProviderFromModelValue(options.modelId) ||
    parseProviderFromModelValue(options.model_id) ||
    parseProviderFromModelValue(options.model) ||
    parseProviderFromModelValue(payload.modelId) ||
    parseProviderFromModelValue(payload.model_id) ||
    parseProviderFromModelValue(payload.model);
  if (providerFromModelId) {
    return providerFromModelId;
  }

  const providerCandidates = [
    options.provider,
    options.providerName,
    payload.provider,
    payload.providerName,
  ];
  for (const candidate of providerCandidates) {
    if (typeof candidate !== "string") {
      continue;
    }
    const trimmed = candidate.trim();
    if (trimmed.startsWith(CUSTOM_PROVIDER_PREFIX)) {
      const parsed = parseCustomProviderKey(trimmed);
      if (parsed && parsed.slug && resolveProviderDefinition(parsed.slug)) {
        return trimmed;
      }
      continue;
    }
    const normalized = trimmed.toLowerCase();
    if (SUPPORTED_REMOTE_PROVIDERS.has(normalized)) {
      return normalized;
    }
  }

  return "";
};

// Official provider API keys are secrets: they stay in localStorage behind
// settings_secret_adapter until Phase 4 (plan §3.7) and never transit the
// settings repository. readProviderSecret always returns a string.
const getStoredProviderApiKey = (provider) => {
  if (provider === "openai") {
    return readProviderSecret("openai_api_key").trim();
  }

  if (provider === "gemini") {
    return readProviderSecret("gemini_api_key").trim();
  }
  if (provider === "anthropic") {
    return readProviderSecret("anthropic_api_key").trim();
  }

  return "";
};

// Phase 4 (S5): non-sensitive provider-secret injection descriptor.
//
// The renderer no longer writes secret VALUES into the request payload in
// steady state. Instead it appends a descriptor list under this options key —
// each entry is { kind, id, channel } with NO value and NO ciphertext — and
// the main process decrypts + injects the real field set just before POST,
// then strips the whole descriptor so Flask never sees it (descriptor contract
// §1-§4, CTO ADR §3). The list is append-only: model + embedding secret paths
// can both contribute (the only same-id double-channel case is openai).
const SECRET_INJECTION_OPTION_KEY = "__pupu_secret_injection";

// Reads the current descriptor list off an options object. Always returns an
// array and never mutates; a malformed / missing value reads as empty.
const readSecretInjectionList = (options) => {
  const list = isObject(options) ? options[SECRET_INJECTION_OPTION_KEY] : null;
  return Array.isArray(list) ? list : [];
};

// True when the descriptor list already carries an entry for `id`, IGNORING
// channel. This is the descriptor-mode re-expression of today's hasAnyApiKey
// short-circuit (first-writer-wins across the embedding + model paths): once a
// provider id is in the list, a later injection point for the same id skips
// entirely rather than merging a field set (descriptor contract §3). The only
// same-id pair is (openai, embedding) then (openai, model) collapsing to one
// 2-field write — byte-equivalent to today's short-circuit.
const secretInjectionListHasId = (options, id) =>
  readSecretInjectionList(options).some(
    (entry) => isObject(entry) && entry.id === id,
  );

// Returns a NEW options object with one descriptor appended to the injection
// list (immutable, mirroring the surrounding spread style). Carries only
// { kind, id, channel } — never a secret value.
const appendSecretInjectionDescriptor = (options, descriptor) => {
  const currentOptions = isObject(options) ? options : {};
  return {
    ...currentOptions,
    [SECRET_INJECTION_OPTION_KEY]: [
      ...readSecretInjectionList(currentOptions),
      descriptor,
    ],
  };
};

const injectProviderApiKeyIntoPayload = (payload) => {
  if (!isObject(payload)) {
    return payload;
  }

  const provider = detectProviderFromStreamPayload(payload);
  if (!provider || !SUPPORTED_REMOTE_PROVIDERS.has(provider)) {
    return payload;
  }

  const currentOptions = isObject(payload.options) ? payload.options : {};
  const providerSpecificCamelKey =
    provider === "gemini" ? "geminiApiKey" : provider === "openai" ? "openaiApiKey" : "anthropicApiKey";
  const providerSpecificSnakeKey = `${provider}_api_key`;

  // Today's value-based short-circuit, preserved verbatim: an explicit key
  // already sitting in options (caller-supplied, or written by an earlier
  // LEGACY injection) wins and nothing further happens. In descriptor mode no
  // values land, so this only ever fires for caller-explicit keys or the
  // transition/degraded legacy path.
  const hasAnyApiKey = [
    currentOptions[providerSpecificCamelKey],
    currentOptions[providerSpecificSnakeKey],
    ...(provider === "openai"
      ? [currentOptions.apiKey, currentOptions.api_key]
      : []),
  ].some((value) => typeof value === "string" && value.trim().length > 0);
  if (hasAnyApiKey) {
    return payload;
  }

  // Steady state (safeStorage available + credential migrated to SQL): emit a
  // descriptor, never read the secret value. The short-circuit is re-expressed
  // as a descriptor-list membership check so the embedding-then-model collapse
  // stays byte-equivalent to today (descriptor contract §3).
  if (secretInjectionAuthoritative(provider)) {
    if (secretInjectionListHasId(currentOptions, provider)) {
      return payload;
    }
    return {
      ...payload,
      options: appendSecretInjectionDescriptor(currentOptions, {
        kind: "provider",
        id: provider,
        channel: "model",
      }),
    };
  }

  // Legacy fallback (first-boot transition / degraded): read the localStorage
  // secret and write the byte-identical field set today writes.
  const apiKey = getStoredProviderApiKey(provider);
  if (!apiKey) {
    return payload;
  }

  const nextOptions = {
    ...currentOptions,
    [providerSpecificCamelKey]: apiKey,
    [providerSpecificSnakeKey]: apiKey,
  };
  if (provider === "openai") {
    nextOptions.apiKey = apiKey;
    nextOptions.api_key = apiKey;
  }

  return {
    ...payload,
    options: nextOptions,
  };
};

const getStoredWorkspaceRoot = () => {
  const runtimeSettings = readRuntimeSettings();
  const workspaceRoot = runtimeSettings?.workspace_root;
  return typeof workspaceRoot === "string" ? workspaceRoot.trim() : "";
};

const clampIntegerOption = (
  value,
  fallback,
  { min = 0, max = Number.MAX_SAFE_INTEGER } = {},
) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.floor(numeric)));
};
const clampThresholdOption = (value, fallback = 0) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  const clamped = Math.min(1, Math.max(0, numeric));
  return Number(clamped.toFixed(2));
};
const toRuntimeThresholdOption = (value, fallback = 0) => {
  const normalized = clampThresholdOption(value, fallback);
  return normalized > 0 ? normalized : null;
};
const resolveMemoryEmbeddingProvider = (value, fallback) => {
  const normalized =
    typeof value === "string" ? value.trim().toLowerCase() : "";
  if (MEMORY_EMBEDDING_PROVIDERS.has(normalized)) {
    return normalized;
  }
  return MEMORY_EMBEDDING_PROVIDERS.has(fallback) ? fallback : "auto";
};
const resolveMemoryEmbeddingModel = (provider, explicitValue, memory) => {
  if (typeof explicitValue === "string" && explicitValue.trim()) {
    return explicitValue.trim();
  }
  return provider === "ollama"
    ? memory.ollama_embedding_model || "nomic-embed-text"
    : memory.openai_embedding_model || "text-embedding-3-small";
};
const resolveLongTermTopK = (currentOptions, memory) => {
  const fallback = memory.long_term_top_k ?? 4;
  const legacyOverride =
    currentOptions.memory_long_term_vector_top_k ??
    currentOptions.memory_long_term_episode_top_k ??
    currentOptions.memory_long_term_playbook_top_k;
  return clampIntegerOption(
    currentOptions.memory_long_term_top_k,
    clampIntegerOption(legacyOverride, fallback, {
      min: 0,
      max: 10,
    }),
    { min: 0, max: 10 },
  );
};
const resolveLongTermMinScore = (currentOptions, memory) => {
  const fallback = memory.long_term_min_score ?? 0;
  const legacyOverride =
    currentOptions.memory_long_term_vector_min_score ??
    currentOptions.memory_long_term_episode_min_score ??
    currentOptions.memory_long_term_playbook_min_score;
  return toRuntimeThresholdOption(
    currentOptions.memory_long_term_min_score,
    clampThresholdOption(legacyOverride, fallback),
  );
};

const injectOpenAIEmbeddingKeyIfNeeded = (options) => {
  const currentOptions = isObject(options) ? options : {};
  if (currentOptions.memory_enabled !== true) {
    return currentOptions;
  }

  const embeddingProvider =
    typeof currentOptions.memory_embedding_provider === "string"
      ? currentOptions.memory_embedding_provider.trim().toLowerCase()
      : "auto";
  if (embeddingProvider !== "auto" && embeddingProvider !== "openai") {
    return currentOptions;
  }

  // Today's value-based short-circuit, preserved verbatim: an explicit openai
  // key already in options (caller-supplied or legacy-injected) wins.
  const hasOpenAIEmbeddingKey = [
    currentOptions.openaiApiKey,
    currentOptions.openai_api_key,
  ].some((value) => typeof value === "string" && value.trim().length > 0);
  if (hasOpenAIEmbeddingKey) {
    return currentOptions;
  }

  // Steady state: emit the embedding descriptor (main injects the 2-field
  // openai set), never read the value. This path sits EARLY in the assembly
  // chain (inside injectMemoryIntoPayload), so an openai chat model reached
  // later short-circuits on this list entry -> a single 2-field collapse that
  // is byte-equivalent to today's shared-key behavior (descriptor contract §3).
  if (secretInjectionAuthoritative("openai")) {
    if (secretInjectionListHasId(currentOptions, "openai")) {
      return currentOptions;
    }
    return appendSecretInjectionDescriptor(currentOptions, {
      kind: "provider",
      id: "openai",
      channel: "embedding",
    });
  }

  // Legacy fallback: read the localStorage openai key, write the 2-field set.
  const openaiApiKey = getStoredProviderApiKey("openai");
  if (!openaiApiKey) {
    return currentOptions;
  }

  return {
    ...currentOptions,
    openaiApiKey,
    openai_api_key: openaiApiKey,
  };
};

const injectMemoryIntoPayload = (payload) => {
  if (!isObject(payload)) {
    return payload;
  }
  const currentOptions = isObject(payload.options) ? payload.options : {};
  const memory = readMemorySettings();
  const memoryRequested =
    currentOptions.memory_enabled === true ||
    (typeof currentOptions.memory_enabled !== "boolean" && memory.enabled);

  if (!memoryRequested) {
    return payload;
  }

  const embeddingProvider = resolveMemoryEmbeddingProvider(
    currentOptions.memory_embedding_provider,
    memory.embedding_provider || "auto",
  );
  const longTermTopK = resolveLongTermTopK(currentOptions, memory);
  const longTermMinScore = resolveLongTermMinScore(currentOptions, memory);
  const optionsWithMemory = {
    ...currentOptions,
    memory_enabled: true,
    memory_namespace:
      typeof currentOptions.memory_namespace === "string" &&
      currentOptions.memory_namespace.trim()
        ? currentOptions.memory_namespace.trim()
        : DEFAULT_LONG_TERM_MEMORY_NAMESPACE,
    memory_long_term_enabled: memory.long_term_enabled !== false,
    ...(typeof currentOptions.memory_long_term_enabled === "boolean" && {
      memory_long_term_enabled: currentOptions.memory_long_term_enabled,
    }),
    memory_long_term_extract_every_n_turns: clampIntegerOption(
      currentOptions.memory_long_term_extract_every_n_turns,
      memory.long_term_extract_every_n_turns ?? 6,
      { min: 1, max: 20 },
    ),
    memory_embedding_provider: embeddingProvider,
    memory_embedding_model: resolveMemoryEmbeddingModel(
      embeddingProvider,
      currentOptions.memory_embedding_model,
      memory,
    ),
    memory_last_n_turns: clampIntegerOption(
      currentOptions.memory_last_n_turns,
      memory.last_n_turns ?? 8,
      { min: 1, max: 20 },
    ),
    memory_vector_top_k: clampIntegerOption(
      currentOptions.memory_vector_top_k,
      memory.vector_top_k ?? 4,
      { min: 0, max: 10 },
    ),
    memory_vector_min_score: toRuntimeThresholdOption(
      currentOptions.memory_vector_min_score,
      memory.vector_min_score ?? 0,
    ),
    memory_long_term_vector_top_k: longTermTopK,
    memory_long_term_vector_min_score: longTermMinScore,
    memory_long_term_episode_top_k: longTermTopK,
    memory_long_term_episode_min_score: longTermMinScore,
    memory_long_term_playbook_top_k: longTermTopK,
    memory_long_term_playbook_min_score: longTermMinScore,
  };

  return {
    ...payload,
    options: injectOpenAIEmbeddingKeyIfNeeded(optionsWithMemory),
  };
};

const parseMcpErrorCode = (error) => {
  const explicitCode =
    typeof error?.code === "string" ? error.code.trim() : "";
  if (explicitCode.startsWith("mcp_")) {
    return explicitCode;
  }

  const message =
    typeof error?.message === "string" ? error.message.trim() : "";
  const match = message.match(/\b(mcp_[a-z0-9_]+)\b/i);
  return match ? match[1] : "";
};

const toMcpFrontendApiError = (error, fallbackCode, fallbackMessage) => {
  if (error instanceof FrontendApiError) {
    return error;
  }

  return toFrontendApiError(
    error,
    parseMcpErrorCode(error) || fallbackCode,
    fallbackMessage,
  );
};

const getStoredSystemPromptV2Config = () => {
  const runtimeSettings = readRuntimeSettings();
  const runtimePromptConfig = isObject(runtimeSettings?.system_prompt_v2)
    ? runtimeSettings.system_prompt_v2
    : {};
  const sections = sanitizeSystemPromptV2Sections(runtimePromptConfig.sections);
  return {
    enabled:
      typeof runtimePromptConfig.enabled === "boolean"
        ? runtimePromptConfig.enabled
        : true,
    sections:
      Object.keys(sections).length > 0
        ? sections
        : { ...DEFAULT_SYSTEM_PROMPT_V2_SECTIONS },
  };
};

const injectWorkspaceRootIntoPayload = (payload) => {
  if (!isObject(payload)) {
    return payload;
  }

  const currentOptions = isObject(payload.options) ? payload.options : {};
  const disableWorkspaceRoot =
    currentOptions.disable_workspace_root === true ||
    currentOptions.disableWorkspaceRoot === true;
  const explicitWorkspaceRoot =
    typeof currentOptions.workspaceRoot === "string" &&
    currentOptions.workspaceRoot.trim()
      ? currentOptions.workspaceRoot.trim()
      : typeof currentOptions.workspace_root === "string" &&
          currentOptions.workspace_root.trim()
        ? currentOptions.workspace_root.trim()
        : "";

  // Resolve additional workspace paths from per-chat selected IDs
  const selectedIds = Array.isArray(currentOptions.selectedWorkspaceIds)
    ? currentOptions.selectedWorkspaceIds
    : [];
  const allWorkspaces = readWorkspaces();
  const selectedPaths = selectedIds
    .map((id) => {
      const ws = allWorkspaces.find((w) => w.id === id);
      return typeof ws?.path === "string" ? ws.path.trim() : "";
    })
    .filter(Boolean);

  // Default workspace root
  const defaultRoot = getStoredWorkspaceRoot();

  // Build the full list: selected workspaces first, then append the global
  // default root as a fallback if it is distinct.
  const allRoots = [
    ...selectedPaths,
    ...(defaultRoot && !selectedPaths.includes(defaultRoot) ? [defaultRoot] : []),
  ];

  // Strip internal field from options
  const { selectedWorkspaceIds: _omit, ...restOptions } = currentOptions;

  if (disableWorkspaceRoot) {
    return {
      ...payload,
      options: restOptions,
    };
  }

  if (explicitWorkspaceRoot) {
    return {
      ...payload,
      options: restOptions,
    };
  }

  if (allRoots.length === 0) {
    return { ...payload, options: restOptions };
  }

  return {
    ...payload,
    options: {
      ...restOptions,
      // Backward-compat single root
      workspaceRoot: allRoots[0],
      workspace_root: allRoots[0],
      // New multi-root
      workspace_roots: allRoots,
    },
  };
};

// P-D7 (ticket #291): `skills.include_user_dirs` in the runtime settings
// namespace, default true — forwarded as `options.skills.include_user_dirs`
// on every composer send so `build_skills_config` can honor it.
const readSkillsSettings = () => {
  const runtimeSettings = readRuntimeSettings();
  return isObject(runtimeSettings?.skills) ? runtimeSettings.skills : {};
};

// Ticket #291 P5: the cached revision must look like a real backend digest
// before it is ever attached to an outgoing payload — a malformed/partial
// cache entry must never ride along as if it were an authoritative
// selection fingerprint. skill_inventory_store.applySkillInventory already
// enforces this shape before caching, but this is the wire boundary, so it
// is re-checked here too (defense in depth, not a "trust the cache" shortcut).
const SKILL_INVENTORY_REVISION_PATTERN = /^sha256:[0-9a-f]{64}$/;

/**
 * Attach `options.skills = { include_user_dirs }` (P-D7) and, when the
 * renderer has a cached skill inventory revision and the caller did not
 * already set one explicitly, `options.skill_inventory_revision` (P-D4) —
 * the per-send staleness check `route_chat` compares against a fresh
 * `resolve_skill_inventory(...)` before opening a V4 stream. A cached
 * revision that does not match the sha256 digest shape is never attached.
 */
const injectSkillsOptionsIntoPayload = (payload) => {
  if (!isObject(payload)) {
    return payload;
  }

  const currentOptions = isObject(payload.options) ? payload.options : {};
  const includeUserDirs = readSkillsSettings().include_user_dirs === false ? false : true;

  const nextOptions = {
    ...currentOptions,
    skills: { include_user_dirs: includeUserDirs },
  };

  const hasExplicitRevision =
    typeof currentOptions.skill_inventory_revision === "string" &&
    currentOptions.skill_inventory_revision.trim().length > 0;
  if (!hasExplicitRevision) {
    delete nextOptions.skill_inventory_revision;
    const workspaceRoots = Array.isArray(currentOptions.workspace_roots)
      ? currentOptions.workspace_roots
      : [];
    const firstWorkspaceRoot = workspaceRoots.find(
      (root) => typeof root === "string" && root.trim(),
    );
    const workspaceRoot = [
      firstWorkspaceRoot,
      currentOptions.workspaceRoot,
      currentOptions.workspace_root,
    ].find((root) => typeof root === "string" && root.trim()) || "";
    const revision = getLastSkillInventoryRevision({
      workspaceRoot,
      includeUserDirs,
      toolkits: currentOptions.toolkits,
    });
    if (typeof revision === "string" && SKILL_INVENTORY_REVISION_PATTERN.test(revision)) {
      nextOptions.skill_inventory_revision = revision;
    }
  }

  return {
    ...payload,
    options: nextOptions,
  };
};

const injectSystemPromptV2IntoPayload = (payload) => {
  if (!isObject(payload)) {
    return payload;
  }

  const storedConfig = getStoredSystemPromptV2Config();
  if (!storedConfig) {
    return payload;
  }

  const currentOptions = isObject(payload.options) ? payload.options : {};
  const rawExistingPromptConfig = isObject(currentOptions.system_prompt_v2)
    ? currentOptions.system_prompt_v2
    : isObject(currentOptions.systemPromptV2)
      ? currentOptions.systemPromptV2
      : {};

  const explicitEnabled =
    typeof rawExistingPromptConfig.enabled === "boolean"
      ? rawExistingPromptConfig.enabled
      : storedConfig.enabled;
  const overrides = sanitizeSystemPromptV2Sections(
    rawExistingPromptConfig.overrides,
    {
      allowNull: true,
      keepEmptyStrings: true,
    },
  );

  const nextPromptConfig = {
    enabled: explicitEnabled,
    defaults: storedConfig.sections,
  };
  if (Object.keys(overrides).length > 0) {
    nextPromptConfig.overrides = overrides;
  }

  const restOptions = {
    ...currentOptions,
  };
  delete restOptions.system_prompt_v2;
  delete restOptions.systemPromptV2;

  return {
    ...payload,
    options: {
      ...restOptions,
      system_prompt_v2: nextPromptConfig,
    },
  };
};

/**
 * Read the custom provider modelId (custom.<slug>:<model...>) from a payload's
 * options, checking the same field aliases as detectProviderFromStreamPayload.
 * Returns "" when no custom.* modelId is present.
 */
const readCustomModelValue = (payload) => {
  const options = isObject(payload?.options) ? payload.options : {};
  const candidates = [
    options.modelId,
    options.model_id,
    options.model,
    payload?.modelId,
    payload?.model_id,
    payload?.model,
  ];
  for (const candidate of candidates) {
    if (
      typeof candidate === "string" &&
      candidate.startsWith(CUSTOM_PROVIDER_PREFIX)
    ) {
      return candidate;
    }
  }
  return "";
};

/**
 * Inject a custom provider's sanitized definition + secret into the payload
 * options when the selected model is a custom.* model (design §6.2).
 *
 * Throws a structured error (send-time block) when:
 *   - definition missing -> {code:"custom_provider_not_found"}
 *   - definition disabled -> {code:"custom_provider_disabled"}
 *   - auth required but no key -> {code:"custom_provider_missing_api_key"}
 *
 * On success, sets:
 *   - options.custom_provider = whitelist-sanitized definition (no enabled /
 *     timestamps / source / secret)
 *   - options.custom_provider_api_key / customProviderApiKey = the secret value
 *     via a DEDICATED field, NOT the generic api_key/apiKey channel (A8/§9.1).
 */
const injectCustomProviderIntoPayload = (payload) => {
  if (!isObject(payload)) {
    return payload;
  }

  const modelValue = readCustomModelValue(payload);
  if (!modelValue) {
    return payload;
  }

  const parsed = parseCustomProviderKey(modelValue);
  const slug = parsed?.slug || "";

  // The flag is a per-slug decision, not a gate on the transport (#202). A
  // shipped provider (DeepSeek / Kimi) rides the same custom-provider wire but
  // is a first-class product feature, so enable_custom_model_providers only
  // ever gates a user-authored provider.
  if (!isShippedSlug(slug) && !isFeatureFlagEnabled("enable_custom_model_providers")) {
    throw new FrontendApiError(
      "custom_provider_disabled",
      "Custom model providers are disabled",
    );
  }

  const definition = slug ? resolveProviderDefinition(slug) : null;

  if (!definition) {
    throw new FrontendApiError(
      "custom_provider_not_found",
      `Custom provider not found: ${slug || modelValue}`,
    );
  }
  if (definition.enabled === false) {
    throw new FrontendApiError(
      "custom_provider_disabled",
      `Custom provider is disabled: ${slug}`,
    );
  }

  const authMode = definition.auth?.mode || "none";
  const requiresKey = authMode !== "none";
  const credentialId = customProviderKey(slug);

  // requiresKey is now decided by a boolean EXISTENCE signal (SQL identity list
  // OR legacy localStorage), never by reading the secret value itself. Missing
  // key remains a send-time block with the same structured error (UX unchanged).
  if (requiresKey && !providerSecretConfigured(credentialId)) {
    throw new FrontendApiError(
      "custom_provider_missing_api_key",
      `Custom provider requires an API key: ${slug}`,
    );
  }

  const sanitizedDefinition = buildProviderInjectionPayload(definition);
  const currentOptions = isObject(payload.options) ? payload.options : {};
  let nextOptions = {
    ...currentOptions,
    custom_provider: sanitizedDefinition,
  };

  if (requiresKey) {
    if (secretInjectionAuthoritative(credentialId)) {
      // Steady state: emit a descriptor; main decrypts into the DEDICATED named
      // channel. Never read the secret value here.
      nextOptions = appendSecretInjectionDescriptor(nextOptions, {
        kind: "custom_provider",
        id: credentialId,
        channel: "model",
      });
    } else {
      // Legacy fallback: read the localStorage secret and write it through the
      // dedicated named channel ONLY — never the generic api_key/apiKey path.
      const secret = getCustomProviderSecret(slug);
      if (secret) {
        nextOptions.custom_provider_api_key = secret;
        nextOptions.customProviderApiKey = secret;
      }
    }
  }

  return {
    ...payload,
    options: nextOptions,
  };
};

/**
 * Append enabled custom providers to a normalized model catalog (design §6.4).
 *
 * Adds catalog.providers["custom.<slug>"] = [model ids] and
 * catalog.modelCapabilities["custom.<slug>:<id>"] mapped to the same shape as
 * defaultModelInputCapabilities() via normalizeModelInputCapabilities().
 *
 * Only enabled providers with (auth.mode === "none" || a stored secret) are
 * merged so the selector never lists an unusable model.
 */
const mergeCustomProvidersIntoCatalog = (catalog) => {
  if (!isObject(catalog)) {
    return catalog;
  }
  let customDefs;
  try {
    // Shipped definitions always; user-authored only behind the flag (#202).
    customDefs = readRuntimeProviderDefinitions({
      includeUserAuthored: isFeatureFlagEnabled("enable_custom_model_providers"),
    });
  } catch (_error) {
    return catalog;
  }
  if (!Array.isArray(customDefs) || customDefs.length === 0) {
    return catalog;
  }

  const providers = isObject(catalog.providers) ? { ...catalog.providers } : {};
  const modelCapabilities = isObject(catalog.modelCapabilities)
    ? { ...catalog.modelCapabilities }
    : {};

  for (const def of customDefs) {
    if (def.enabled !== true) {
      continue;
    }
    const authMode = def.auth?.mode || "none";
    // Gate on the boolean existence signal (SQL identity list OR legacy), never
    // on the secret value — the catalog only needs "is a key configured?".
    if (
      authMode !== "none" &&
      !providerSecretConfigured(customProviderKey(def.id))
    ) {
      continue;
    }
    const providerKey = customProviderKey(def.id);
    if (!providerKey) {
      continue;
    }
    const modelIds = def.models.map((m) => m.id);
    providers[providerKey] = modelIds;

    for (const model of def.models) {
      const capabilityKey = `${providerKey}:${model.id}`;
      // Single source of truth for the capability mapping (design §6.4).
      modelCapabilities[capabilityKey] = mapCustomModelCapabilities(
        model.capabilities,
      );
    }
  }

  return {
    ...catalog,
    providers,
    modelCapabilities,
  };
};

/* The three send-time blocks `injectCustomProviderIntoPayload` raises. All
   three are statements about the model the COMPOSER would run: its provider
   definition is gone, switched off, or has no key. */
const CUSTOM_PROVIDER_SEND_BLOCKS = new Set([
  "custom_provider_not_found",
  "custom_provider_disabled",
  "custom_provider_missing_api_key",
]);

/* Custom-provider completion, for a request that may not be running that
   model at all.
 *
 * A chat that carries a stored Skeleton Agent runs the resource's saved Kernel
 * profile — the server reads provider, model and context window out of the
 * saved document — while `options.modelId` still carries whatever the composer
 * holds. A model choice outlives its provider (a custom provider the user
 * deleted, say), and that is an ordinary persisted state, so it must not stop
 * an Agent that was never going to use it.
 *
 * The enrichment is still attempted: when the pill's provider does resolve,
 * what it adds to the payload is unchanged, and an Agent whose Kernel names
 * that same provider keeps whatever it supplies. Only the three send-time
 * blocks are dropped, and only for a selection the server itself would accept
 * (`skeleton_selection_resource_id` recognizes nothing else). An ordinary chat
 * and a Legacy Recipe are untouched — they DO run that model — and any other
 * error still travels. Nothing here substitutes a provider, a model or a
 * different resource: a Skeleton run whose own credential is missing is
 * refused by the host, which is the side that knows its Kernel. */
const injectCustomProviderForRun = (payload) => {
  const options = isObject(payload) && isObject(payload.options) ? payload.options : null;
  if (!skeleton_selection_resource_id(options)) {
    return injectCustomProviderIntoPayload(payload);
  }
  try {
    return injectCustomProviderIntoPayload(payload);
  } catch (error) {
    if (
      error instanceof FrontendApiError &&
      CUSTOM_PROVIDER_SEND_BLOCKS.has(error.code)
    ) {
      return payload;
    }
    throw error;
  }
};

const normalizeUnchainV2Payload = (payload) => {
  const payloadWithWorkspaceRoot = injectWorkspaceRootIntoPayload(payload);
  const payloadWithSkillsOptions = injectSkillsOptionsIntoPayload(
    payloadWithWorkspaceRoot,
  );
  const payloadWithSystemPromptV2 = injectSystemPromptV2IntoPayload(
    payloadWithSkillsOptions,
  );
  const payloadWithMemory = injectMemoryIntoPayload(payloadWithSystemPromptV2);
  const payloadWithReplyPacing = injectReplyPacingIntoPayload(payloadWithMemory);
  const payloadWithProviderKey =
    injectProviderApiKeyIntoPayload(payloadWithReplyPacing);
  return injectCustomProviderForRun(payloadWithProviderKey);
};

const DURABLE_INTERACTION_STATUSES = new Set([
  "none",
  "awaiting_response",
  "receipt_recorded",
]);
const DURABLE_INTERACTION_KINDS = new Set([
  "human_input",
  "max_budget",
  "tool_approval",
]);
const TOOL_CONFIRMATION_DISPOSITIONS = new Set([
  "live_continues",
  "receipt_recorded",
  "live_only",
]);
const PENDING_INTERACTION_BASE_KEYS = [
  "status",
  "session_id",
  "interaction_id",
  "source_run_id",
  "active_attempt_id",
  "kind",
  "provider",
  "model",
  "presentation",
  "resume_available",
  "resume_options",
];

const boundaryString = (value) =>
  typeof value === "string" ? value.trim() : "";

const hasExactKeys = (value, expectedKeys) => {
  const keys = Object.keys(value);
  return (
    keys.length === expectedKeys.length &&
    expectedKeys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
};

const DURABLE_PRESENTATION_KEYS = ["trace_frame", "tool_call"];
const DURABLE_TRACE_FRAME_KEYS = [
  "seq",
  "ts",
  "type",
  "run_id",
  "stage",
  "payload",
];
const DURABLE_TOOL_CALL_KEYS = [
  "tool_name",
  "tool_display_name",
  "toolkit_id",
  "toolkit_name",
  "call_id",
  "arguments",
  "description",
  "confirmation_id",
  "requires_confirmation",
  "interact_type",
  "interact_config",
];
const DURABLE_MAX_BUDGET_TOOL_CALL_KEYS = DURABLE_TOOL_CALL_KEYS.filter(
  (key) => key !== "toolkit_id" && key !== "toolkit_name",
);
const HUMAN_INPUT_ARGUMENT_KEYS = [
  "request_id",
  "kind",
  "title",
  "question",
  "selection_mode",
  "options",
  "allow_other",
  "other_label",
  "other_placeholder",
  "min_selected",
  "max_selected",
];
const HUMAN_INPUT_OPTION_KEYS = ["label", "value", "description"];
const MAX_BUDGET_CONFIG_KEYS = [
  "effective_max",
  "suggested_extra_iterations",
];

const jsonValuesEqual = (left, right) => {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => jsonValuesEqual(value, right[index]))
    );
  }
  if (!isObject(left) || !isObject(right)) return false;
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) =>
        key === rightKeys[index] && jsonValuesEqual(left[key], right[key]),
    )
  );
};

const isCanonicalHumanInputPayload = (toolCall) => {
  const payload = toolCall.arguments;
  return Boolean(
    isObject(payload) &&
      hasExactKeys(payload, HUMAN_INPUT_ARGUMENT_KEYS) &&
      jsonValuesEqual(payload, toolCall.interact_config) &&
      boundaryString(payload.request_id) === boundaryString(toolCall.call_id) &&
      payload.kind === "selector" &&
      boundaryString(payload.title) &&
      boundaryString(payload.question) &&
      ["single", "multiple"].includes(payload.selection_mode) &&
      Array.isArray(payload.options) &&
      (payload.options.length > 0 ||
        (payload.allow_other === true &&
          [0, 1].includes(payload.min_selected) &&
          payload.max_selected === 1)) &&
      payload.options.every(
        (option) =>
          isObject(option) &&
          hasExactKeys(option, HUMAN_INPUT_OPTION_KEYS) &&
          boundaryString(option.label) &&
          boundaryString(option.value) &&
          typeof option.description === "string",
      ) &&
      typeof payload.allow_other === "boolean" &&
      typeof payload.other_label === "string" &&
      typeof payload.other_placeholder === "string" &&
      Number.isInteger(payload.min_selected) &&
      Number.isInteger(payload.max_selected) &&
      toolCall.description === payload.question &&
      toolCall.interact_type ===
        (payload.selection_mode === "single" ? "single" : "multi"),
  );
};

const isCanonicalDurablePresentation = (
  presentation,
  { kind, interactionId, sourceRunId, sessionId },
) => {
  if (!isObject(presentation) || !hasExactKeys(presentation, DURABLE_PRESENTATION_KEYS)) {
    return false;
  }
  const traceFrame = presentation.trace_frame;
  const toolCall = presentation.tool_call;
  const extensions = validateDurablePresentationMetadata(presentation, {
    kind, sessionId, sourceRunId, equalJson: jsonValuesEqual,
  });
  if (!extensions) return false;
  const expectedToolKeys =
    kind === "max_budget"
      ? DURABLE_MAX_BUDGET_TOOL_CALL_KEYS
      : DURABLE_TOOL_CALL_KEYS;
  if (
    !isObject(traceFrame) ||
    !hasExactKeys(traceFrame, [...DURABLE_TRACE_FRAME_KEYS, ...extensions.traceKeys]) ||
    traceFrame.seq !== 0 ||
    !Number.isSafeInteger(traceFrame.ts) ||
    traceFrame.ts < 0 ||
    traceFrame.type !== "tool_call" ||
    boundaryString(traceFrame.run_id) !== sourceRunId ||
    traceFrame.stage !== "durable_recovery" ||
    !isObject(toolCall) ||
    !isObject(traceFrame.payload) ||
    !hasExactKeys(toolCall, [...expectedToolKeys, ...extensions.toolKeys]) ||
    !hasExactKeys(traceFrame.payload, [...expectedToolKeys, ...extensions.toolKeys]) ||
    !jsonValuesEqual(toolCall, traceFrame.payload) ||
    boundaryString(toolCall.confirmation_id) !== interactionId ||
    toolCall.requires_confirmation !== true ||
    !boundaryString(toolCall.call_id) ||
    !boundaryString(toolCall.tool_name) ||
    typeof toolCall.tool_display_name !== "string" ||
    typeof toolCall.description !== "string" ||
    !boundaryString(toolCall.interact_type) ||
    (!isObject(toolCall.interact_config) &&
      !Array.isArray(toolCall.interact_config))
  ) {
    return false;
  }
  if (
    kind === "human_input" &&
    (toolCall.tool_name !== "ask_user_question" ||
      toolCall.tool_display_name !== "Ask User" ||
      toolCall.toolkit_id !== "core" ||
      toolCall.toolkit_name !== "Core" ||
      !isCanonicalHumanInputPayload(toolCall))
  ) {
    return false;
  }
  if (
    kind === "max_budget" &&
    (toolCall.tool_name !== "__continuation__" ||
      toolCall.tool_display_name !== "Continue?" ||
      toolCall.call_id !== `continuation-${interactionId}` ||
      !hasExactKeys(toolCall.arguments, []) ||
      toolCall.description !==
        "Agent reached its iteration limit without a final response." ||
      toolCall.interact_type !== "confirmation" ||
      !isObject(toolCall.interact_config) ||
      !hasExactKeys(toolCall.interact_config, MAX_BUDGET_CONFIG_KEYS) ||
      !Number.isInteger(toolCall.interact_config.effective_max) ||
      !Number.isInteger(
        toolCall.interact_config.suggested_extra_iterations,
      ))
  ) {
    return false;
  }
  return true;
};

const normalizePendingInteractionResponse = (response, expectedSessionId) => {
  if (!isObject(response)) {
    throw new FrontendApiError(
      "invalid_pending_interaction_response",
      "Unchain returned an invalid pending interaction response",
    );
  }
  const status = boundaryString(response.status);
  const sessionId = boundaryString(response.session_id);
  const invalidIdentity =
    !DURABLE_INTERACTION_STATUSES.has(status) ||
    !sessionId ||
    sessionId !== expectedSessionId;
  if (status === "none") {
    if (
      invalidIdentity ||
      !hasExactKeys(response, ["status", "session_id"])
    ) {
      throw new FrontendApiError(
        "invalid_pending_interaction_response",
        "Unchain returned a pending interaction for an invalid status or identity",
      );
    }
    return { status: "none", session_id: sessionId };
  }

  const interactionId = boundaryString(response.interaction_id);
  const kind = boundaryString(response.kind);
  const sourceRunId = boundaryString(response.source_run_id);
  const activeAttemptId = boundaryString(response.active_attempt_id);
  const isSkeletonResume = response.resume_kind === "skeleton";
  const interactionSourceRunId = boundaryString(response.interaction_source_run_id);
  const interactionSessionId = boundaryString(response.interaction_session_id);
  const hasGraphResumeKeys = !isSkeletonResume && [
    "resume_kind",
    "graph_step_attempt_id",
    "graph_coordinator_attempt_id",
  ].some((key) => Object.prototype.hasOwnProperty.call(response, key));
  const hasUnavailableReason = Object.prototype.hasOwnProperty.call(
    response,
    "resume_unavailable_reason",
  );
  const resumeKeys = isSkeletonResume
    ? ["resume_kind", "interaction_source_run_id", "interaction_session_id"]
    : hasGraphResumeKeys
    ? [
        "resume_kind",
        "graph_step_attempt_id",
        "graph_coordinator_attempt_id",
      ]
    : hasUnavailableReason
      ? ["resume_unavailable_reason"]
      : [];
  const statusKeys =
    status === "receipt_recorded" ? ["receipt_id", "resolution"] : [];
  if (
    invalidIdentity ||
    !interactionId ||
    !DURABLE_INTERACTION_KINDS.has(kind) ||
    !sourceRunId ||
    !activeAttemptId ||
    activeAttemptId !== sourceRunId ||
    typeof response.provider !== "string" ||
    typeof response.model !== "string" ||
    !isCanonicalDurablePresentation(response.presentation, {
      kind,
      interactionId,
      sourceRunId: isSkeletonResume ? interactionSourceRunId : sourceRunId,
      sessionId,
    }) ||
    typeof response.resume_available !== "boolean" ||
    !isObject(response.resume_options) ||
    (isSkeletonResume &&
      (!interactionSourceRunId || !interactionSessionId ||
        response.resume_available !== true || hasUnavailableReason)) ||
    (hasGraphResumeKeys &&
      (response.resume_kind !== "graph_step" || hasUnavailableReason)) ||
    (!isSkeletonResume && !hasGraphResumeKeys && response.resume_kind !== undefined) ||
    (response.resume_available === false && !hasUnavailableReason) ||
    (response.resume_available === true && hasUnavailableReason) ||
    !hasExactKeys(response, [
      ...PENDING_INTERACTION_BASE_KEYS,
      ...resumeKeys,
      ...statusKeys,
    ])
  ) {
    throw new FrontendApiError(
      "invalid_pending_interaction_response",
      "Unchain returned a pending interaction for an invalid status or identity",
    );
  }
  return response;
};

const normalizeToolConfirmationResponse = (
  response,
  { confirmationId, sessionId },
) => {
  const invalidResponse = () =>
    new FrontendApiError(
      "invalid_confirmation_response",
      "Unchain returned an invalid tool confirmation response",
    );
  if (!isObject(response)) {
    throw invalidResponse();
  }

  const disposition = boundaryString(response.disposition);
  const interactionId = boundaryString(response.interaction_id);
  if (
    response.status !== "ok" ||
    !TOOL_CONFIRMATION_DISPOSITIONS.has(disposition) ||
    !interactionId ||
    interactionId !== confirmationId
  ) {
    throw invalidResponse();
  }

  if (disposition === "live_only") {
    if (
      response.durable !== false ||
      !hasExactKeys(response, [
        "status",
        "disposition",
        "durable",
        "interaction_id",
      ])
    ) {
      throw invalidResponse();
    }
    return {
      status: "ok",
      disposition,
      durable: false,
      interaction_id: interactionId,
    };
  }

  const responseSessionId = boundaryString(response.session_id);
  const receiptId = boundaryString(response.receipt_id);
  if (
    response.durable !== true ||
    !sessionId ||
    responseSessionId !== sessionId ||
    !receiptId ||
    !hasExactKeys(response, [
      "status",
      "disposition",
      "durable",
      "session_id",
      "interaction_id",
      "receipt_id",
    ])
  ) {
    throw invalidResponse();
  }
  return {
    status: "ok",
    disposition,
    durable: true,
    session_id: responseSessionId,
    interaction_id: interactionId,
    receipt_id: receiptId,
  };
};

export const createUnchainApi = () => {
  const unchainApi = {
    ...createSkeletonRunObservationApi(assertBridgeMethod, withTimeout),
    ...createManagedCodeApi(assertBridgeMethod, withTimeout),
    ...createManagedTransferApi(assertBridgeMethod, withTimeout),
    getLegacyChatCatalog: () => read_legacy_chat_catalog(assertBridgeMethod, withTimeout),
    ...createSkeletonHookApi(assertBridgeMethod, withTimeout),
    ...createSkeletonHookToolSetApi(assertBridgeMethod, withTimeout),
    ...createSkeletonHookWorkflowApi(assertBridgeMethod, withTimeout),
    ...createSkeletonWorkflowToolApi(assertBridgeMethod, withTimeout),
    isBridgeAvailable: () =>
      hasBridgeMethod("unchainAPI", "getStatus") &&
      hasBridgeMethod("unchainAPI", "startStream") &&
      hasBridgeMethod("unchainAPI", "startStreamV2"),

    isRuntimeEventStreamV4Available: () =>
      hasBridgeMethod("unchainAPI", "startStreamV4"),

    isRuntimeEventStreamV4AttachAvailable: () =>
      hasBridgeMethod("unchainAPI", "attachStreamV4"),

    isExecutionCancellationBridgeAvailable: () =>
      hasBridgeMethod("unchainAPI", "cancelExecution"),

    isDurableInteractionBridgeAvailable: () =>
      hasBridgeMethod("unchainAPI", "getPendingInteraction") &&
      hasBridgeMethod("unchainAPI", "respondToolConfirmation") &&
      hasBridgeMethod("unchainAPI", "startStreamV4"),

    getStatus: async () => {
      try {
        const method = assertBridgeMethod("unchainAPI", "getStatus");
        const status = await withTimeout(
          () => method(),
          4000,
          "unchain_status_timeout",
          "Unchain status request timed out",
        );
        return normalizeUnchainStatus(status);
      } catch (error) {
        throw toFrontendApiError(
          error,
          "unchain_status_failed",
          "Failed to query Unchain status",
        );
      }
    },

    getModelCatalog: async () => {
      if (!hasBridgeMethod("unchainAPI", "getModelCatalog")) {
        // Custom providers are a pure front-end local merge (design §A7), so
        // surface them even when the backend catalog bridge is unavailable.
        return mergeCustomProvidersIntoCatalog(
          normalizeModelCatalog(EMPTY_MODEL_CATALOG),
        );
      }

      try {
        const method = assertBridgeMethod("unchainAPI", "getModelCatalog");
        const payload = await withTimeout(
          () => method(),
          6000,
          "unchain_model_catalog_timeout",
          "Unchain model catalog request timed out",
        );
        return mergeCustomProvidersIntoCatalog(normalizeModelCatalog(payload));
      } catch (error) {
        throw toFrontendApiError(
          error,
          "unchain_model_catalog_failed",
          "Failed to query Unchain model catalog",
        );
      }
    },

    getToolkitCatalog: async () => {
      if (!hasBridgeMethod("unchainAPI", "getToolkitCatalog")) {
        return { toolkits: [], artifactKinds: [], count: 0, source: "" };
      }

      try {
        const method = assertBridgeMethod("unchainAPI", "getToolkitCatalog");
        const payload = await withTimeout(
          () => method(),
          6000,
          "unchain_toolkit_catalog_timeout",
          "Unchain toolkit catalog request timed out",
        );
        return payload || { toolkits: [], artifactKinds: [], count: 0, source: "" };
      } catch (error) {
        throw toFrontendApiError(
          error,
          "unchain_toolkit_catalog_failed",
          "Failed to query Unchain toolkit catalog",
        );
      }
    },

    listToolModalCatalog: async (options = {}) => {
      // Renderer-only read policy. Never forwarded to the existing bridge.
      const strict = options?.strict === true;
      if (!hasBridgeMethod("unchainAPI", "listToolModalCatalog")) {
        if (strict) throw new FrontendApiError("unchain_tool_modal_catalog_unavailable", "The tool library is unavailable in this build.");
        return { toolkits: [], artifactKinds: [], count: 0, source: "" };
      }

      try {
        const method = assertBridgeMethod("unchainAPI", "listToolModalCatalog");
        const payload = await withTimeout(
          () => method(),
          8000,
          "unchain_tool_modal_catalog_timeout",
          "Unchain tool modal catalog request timed out",
        );
        if (strict && !payload) throw new FrontendApiError("unchain_tool_modal_catalog_invalid", "The tool library returned an unreadable reply.");
        return payload || { toolkits: [], artifactKinds: [], count: 0, source: "" };
      } catch (error) {
        throw toFrontendApiError(
          error,
          "unchain_tool_modal_catalog_failed",
          "Failed to query Unchain tool modal catalog",
        );
      }
    },

    // Ticket #291 P4 (BC-005/BC-007): backend-authoritative skill inventory
    // (packs + workspace/user skill directories) behind the same command
    // menu the toolkit catalog feeds — see plugin_skill_sync.syncSkillInventory.
    // P1: also forwards the active chat's selected EXECUTABLE toolkit ids so
    // the backend can include their embedded [[skills]] in the response.
    getSkillInventory: async ({
      workspaceRoot = "",
      includeUserDirs = true,
      toolkits = [],
    } = {}) => {
      const fallback = {
        schema: "pupu.skill_inventory.v1",
        revision: "",
        skills: [],
        diagnostics: [],
      };
      if (!hasBridgeMethod("unchainAPI", "getSkillInventory")) {
        return fallback;
      }

      const safeToolkits = Array.isArray(toolkits)
        ? toolkits.filter((id) => typeof id === "string" && id.length > 0)
        : [];

      try {
        const method = assertBridgeMethod("unchainAPI", "getSkillInventory");
        const payload = await withTimeout(
          () =>
            method({
              workspaceRoot: typeof workspaceRoot === "string" ? workspaceRoot : "",
              includeUserDirs: includeUserDirs !== false,
              toolkits: safeToolkits,
            }),
          8000,
          "unchain_skill_inventory_timeout",
          "Unchain skill inventory request timed out",
        );
        return payload || fallback;
      } catch (error) {
        throw toFrontendApiError(
          error,
          "unchain_skill_inventory_failed",
          "Failed to query Unchain skill inventory",
        );
      }
    },

    getToolkitDetail: async (toolkitId, toolName) => {
      if (!hasBridgeMethod("unchainAPI", "getToolkitDetail")) {
        return {
          toolkitId: toolkitId || "",
          toolkitName: "",
          toolkitDescription: "",
          toolkitIcon: {},
          readmeMarkdown: "",
          selectedToolName: toolName || null,
        };
      }

      try {
        const method = assertBridgeMethod("unchainAPI", "getToolkitDetail");
        const payload = await withTimeout(
          () => method(toolkitId, toolName),
          6000,
          "unchain_toolkit_detail_timeout",
          "Unchain toolkit detail request timed out",
        );
        return (
          payload || {
            toolkitId: toolkitId || "",
            toolkitName: "",
            toolkitDescription: "",
            toolkitIcon: {},
            readmeMarkdown: "",
            selectedToolName: toolName || null,
          }
        );
      } catch (error) {
        throw toFrontendApiError(
          error,
          "unchain_toolkit_detail_failed",
          "Failed to query Unchain toolkit detail",
        );
      }
    },

    listMcpToolkits: async () => {
      if (!hasBridgeMethod("unchainAPI", "listMcpToolkits")) {
        return { toolkits: [], count: 0 };
      }

      try {
        const method = assertBridgeMethod("unchainAPI", "listMcpToolkits");
        const payload = await withTimeout(
          () => method(),
          8000,
          "mcp_toolkit_list_timeout",
          "MCP toolkit list request timed out",
        );
        return payload || { toolkits: [], count: 0 };
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_toolkit_list_failed",
          "Failed to query MCP toolkits",
        );
      }
    },

    installMcpToolkit: async (payload = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "installMcpToolkit");
        const response = await withTimeout(
          () => method(isObject(payload) ? payload : {}),
          60000,
          "mcp_toolkit_install_timeout",
          "MCP toolkit install request timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_toolkit_install_failed",
          "Failed to install MCP toolkit",
        );
      }
    },

    deleteMcpToolkit: async (toolkitId) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "deleteMcpToolkit");
        const response = await withTimeout(
          () => method(toolkitId),
          12000,
          "mcp_toolkit_delete_timeout",
          "MCP toolkit delete request timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_toolkit_delete_failed",
          "Failed to delete MCP toolkit",
        );
      }
    },

    /* Skill-pack import (S3 open-skill-ecosystem importer). scanSkillDir reads
       a user-picked local directory in the main process; installSkillPack /
       deleteSkillPack relay a PURE-SKILL pack to the backend skill_packs store
       (which never opens an MCP connection). */
    scanSkillDir: async (directory) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "scanSkillDir");
        const response = await withTimeout(
          () => method(typeof directory === "string" ? directory : ""),
          30000,
          "skill_dir_scan_timeout",
          "Skill directory scan timed out",
        );
        return isObject(response) ? response : { ok: false, files: [] };
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "skill_dir_scan_failed",
          "Failed to scan skill directory",
        );
      }
    },

    /* S6a: download + parse-only extract of a pinned store skill-pack repo.
       Main enforces its own 180s total budget; the facade watchdog sits just
       above it (190s) as a safety net. Returns the structured
       { ok, error, [path] } shape from main so the renderer can i18n the code
       enum (invalid_payload|network|timeout|not_found|too_large|malformed|
       integrity|fs). */
    downloadSkillRepo: async (params = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "downloadSkillRepo");
        const response = await withTimeout(
          () => method(isObject(params) ? params : {}),
          190000,
          "skill_repo_download_timeout",
          "Skill pack download timed out",
        );
        return isObject(response) ? response : { ok: false, error: "network" };
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "skill_repo_download_failed",
          "Failed to download skill pack",
        );
      }
    },

    installSkillPack: async (pack = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "installSkillPack");
        const response = await withTimeout(
          () => method(isObject(pack) ? pack : {}),
          30000,
          "skill_pack_install_timeout",
          "Skill pack install timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "skill_pack_install_failed",
          "Failed to install skill pack",
        );
      }
    },

    deleteSkillPack: async (toolkitId) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "deleteSkillPack");
        const response = await withTimeout(
          () => method(toolkitId),
          12000,
          "skill_pack_delete_timeout",
          "Skill pack delete timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "skill_pack_delete_failed",
          "Failed to delete skill pack",
        );
      }
    },

    reloadMcpToolkits: async (payload = {}) => {
      if (!hasBridgeMethod("unchainAPI", "reloadMcpToolkits")) {
        return { toolkits: [], count: 0 };
      }

      try {
        const method = assertBridgeMethod("unchainAPI", "reloadMcpToolkits");
        const response = await withTimeout(
          () => method(isObject(payload) ? payload : {}),
          60000,
          "mcp_toolkit_reload_timeout",
          "MCP toolkit reload request timed out",
        );
        return response || { toolkits: [], count: 0 };
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_toolkit_reload_failed",
          "Failed to reload MCP toolkits",
        );
      }
    },

    checkMcpToolkitHealth: async (toolkitId, payload = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "checkMcpToolkitHealth");
        const response = await withTimeout(
          () => method(toolkitId, isObject(payload) ? payload : {}),
          60000,
          "mcp_toolkit_health_timeout",
          "MCP toolkit health request timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_toolkit_health_failed",
          "Failed to check MCP toolkit health",
        );
      }
    },

    configureMcpToolkit: async (toolkitId, payload = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "configureMcpToolkit");
        const response = await withTimeout(
          () => method(toolkitId, isObject(payload) ? payload : {}),
          60000,
          "mcp_toolkit_configure_timeout",
          "MCP toolkit configure request timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_toolkit_configure_failed",
          "Failed to configure MCP toolkit",
        );
      }
    },

    startMcpOAuth: async (entryId) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "startMcpOAuth");
        const response = await withTimeout(
          () => method(entryId),
          90000,
          "mcp_oauth_start_timeout",
          "MCP OAuth start request timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_oauth_start_failed",
          "Failed to start MCP OAuth",
        );
      }
    },

    cancelMcpOAuth: async (state) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "cancelMcpOAuth");
        const response = await withTimeout(
          () => method(state),
          12000,
          "mcp_oauth_cancel_timeout",
          "MCP OAuth cancel request timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_oauth_cancel_failed",
          "Failed to cancel MCP OAuth",
        );
      }
    },

    getMcpOAuthStatus: async (state) => {
      if (!hasBridgeMethod("unchainAPI", "getMcpOAuthStatus")) {
        return {
          entryId: "",
          toolkitId: "",
          authStatus: "unknown",
        };
      }

      try {
        const method = assertBridgeMethod("unchainAPI", "getMcpOAuthStatus");
        const response = await withTimeout(
          () => method(state),
          12000,
          "mcp_oauth_status_timeout",
          "MCP OAuth status request timed out",
        );
        return isObject(response)
          ? response
          : {
              entryId: "",
              toolkitId: "",
              authStatus: "unknown",
            };
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_oauth_status_failed",
          "Failed to query MCP OAuth status",
        );
      }
    },

    disconnectMcpOAuth: async (toolkitId) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "disconnectMcpOAuth");
        const response = await withTimeout(
          () => method(toolkitId),
          12000,
          "mcp_oauth_disconnect_timeout",
          "MCP OAuth disconnect request timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_oauth_disconnect_failed",
          "Failed to disconnect MCP OAuth",
        );
      }
    },

    listMcpOAuthApps: async () => {
      if (!hasBridgeMethod("unchainAPI", "listMcpOAuthApps")) {
        return { apps: [], count: 0 };
      }

      try {
        const method = assertBridgeMethod("unchainAPI", "listMcpOAuthApps");
        const response = await withTimeout(
          () => method(),
          12000,
          "mcp_oauth_apps_list_timeout",
          "MCP OAuth apps list request timed out",
        );
        return isObject(response) ? response : { apps: [], count: 0 };
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_oauth_apps_list_failed",
          "Failed to query MCP OAuth apps",
        );
      }
    },

    configureMcpOAuthApp: async (payload = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "configureMcpOAuthApp");
        const response = await withTimeout(
          () => method(isObject(payload) ? payload : {}),
          12000,
          "mcp_oauth_app_configure_timeout",
          "MCP OAuth app configure request timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_oauth_app_configure_failed",
          "Failed to configure MCP OAuth app",
        );
      }
    },

    deleteMcpOAuthApp: async (toolkitId) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "deleteMcpOAuthApp");
        const response = await withTimeout(
          () => method(toolkitId),
          12000,
          "mcp_oauth_app_delete_timeout",
          "MCP OAuth app delete request timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_oauth_app_delete_failed",
          "Failed to delete MCP OAuth app",
        );
      }
    },

    listMcpStoreMetadata: async () => {
      if (!hasBridgeMethod("unchainAPI", "listMcpStoreMetadata")) {
        return { entries: [], byEntryId: {}, status: "unavailable" };
      }

      try {
        const method = assertBridgeMethod("unchainAPI", "listMcpStoreMetadata");
        const response = await withTimeout(
          () => method(),
          12000,
          "mcp_store_metadata_list_timeout",
          "MCP store metadata list request timed out",
        );
        return isObject(response)
          ? response
          : { entries: [], byEntryId: {}, status: "unavailable" };
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_store_metadata_list_failed",
          "Failed to query MCP store metadata",
        );
      }
    },

    reloadMcpStoreMetadata: async (payload = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "reloadMcpStoreMetadata");
        const response = await withTimeout(
          () => method(isObject(payload) ? payload : {}),
          60000,
          "mcp_store_metadata_reload_timeout",
          "MCP store metadata reload request timed out",
        );
        return isObject(response)
          ? response
          : { entries: [], byEntryId: {}, status: "unavailable" };
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_store_metadata_reload_failed",
          "Failed to reload MCP store metadata",
        );
      }
    },

    listMcpStoreEntries: async () => {
      if (!hasBridgeMethod("unchainAPI", "listMcpStoreEntries")) {
        return { entries: [], count: 0, status: "unavailable" };
      }

      try {
        const method = assertBridgeMethod("unchainAPI", "listMcpStoreEntries");
        const response = await withTimeout(
          () => method(),
          12000,
          "mcp_store_entries_list_timeout",
          "MCP store entries request timed out",
        );
        return isObject(response)
          ? response
          : { entries: [], count: 0, status: "unavailable" };
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_store_entries_list_failed",
          "Failed to query MCP store entries",
        );
      }
    },

    listMcpStoreRegistries: async () => {
      if (!hasBridgeMethod("unchainAPI", "listMcpStoreRegistries")) {
        return { registries: [], count: 0, status: "unavailable" };
      }

      try {
        const method = assertBridgeMethod("unchainAPI", "listMcpStoreRegistries");
        const response = await withTimeout(
          () => method(),
          12000,
          "mcp_store_registries_list_timeout",
          "MCP store registries request timed out",
        );
        return isObject(response)
          ? response
          : { registries: [], count: 0, status: "unavailable" };
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_store_registries_list_failed",
          "Failed to query MCP store registries",
        );
      }
    },

    importMcpStoreRegistry: async (payload = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "importMcpStoreRegistry");
        const response = await withTimeout(
          () => method(isObject(payload) ? payload : {}),
          60000,
          "mcp_store_registry_import_timeout",
          "MCP store registry import timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_registry_import_failed",
          "Failed to import MCP store registry",
        );
      }
    },

    validateMcpStoreRegistry: async (payload = {}) => {
      if (!hasBridgeMethod("unchainAPI", "validateMcpStoreRegistry")) {
        return {
          valid: false,
          status: "unavailable",
          diagnostics: [],
          entries: [],
          count: 0,
        };
      }

      try {
        const method = assertBridgeMethod("unchainAPI", "validateMcpStoreRegistry");
        const response = await withTimeout(
          () => method(isObject(payload) ? payload : {}),
          60000,
          "mcp_store_registry_validate_timeout",
          "MCP store registry validation timed out",
        );
        return isObject(response)
          ? response
          : {
              valid: false,
              status: "unavailable",
              diagnostics: [],
              entries: [],
              count: 0,
            };
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_registry_invalid",
          "Failed to validate MCP store registry",
        );
      }
    },

    refreshMcpStoreRegistry: async (registryId) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "refreshMcpStoreRegistry");
        const response = await withTimeout(
          () => method(registryId),
          60000,
          "mcp_store_registry_refresh_timeout",
          "MCP store registry refresh timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_registry_refresh_failed",
          "Failed to refresh MCP store registry",
        );
      }
    },

    deleteMcpStoreRegistry: async (registryId) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "deleteMcpStoreRegistry");
        const response = await withTimeout(
          () => method(registryId),
          12000,
          "mcp_store_registry_delete_timeout",
          "MCP store registry delete timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_registry_delete_failed",
          "Failed to delete MCP store registry",
        );
      }
    },

    approveMcpStoreEntry: async (entryId, payload = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "approveMcpStoreEntry");
        const response = await withTimeout(
          () => method(entryId, isObject(payload) ? payload : {}),
          12000,
          "mcp_store_entry_approve_timeout",
          "MCP store entry approval timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_registry_entry_not_approved",
          "Failed to approve MCP store entry",
        );
      }
    },

    revokeMcpStoreEntryApproval: async (entryId, payload = {}) => {
      try {
        const method = assertBridgeMethod(
          "unchainAPI",
          "revokeMcpStoreEntryApproval",
        );
        const response = await withTimeout(
          () => method(entryId, isObject(payload) ? payload : {}),
          12000,
          "mcp_store_entry_approval_revoke_timeout",
          "MCP store entry approval revoke timed out",
        );
        return isObject(response) ? response : {};
      } catch (error) {
        throw toMcpFrontendApiError(
          error,
          "mcp_registry_approval_not_found",
          "Failed to revoke MCP store entry approval",
        );
      }
    },

    getPendingInteraction: async (payload = {}) => {
      try {
        const method = assertBridgeMethod(
          "unchainAPI",
          "getPendingInteraction",
        );
        const sessionIdRaw = payload?.session_id || payload?.sessionId;
        const sessionId =
          typeof sessionIdRaw === "string" ? sessionIdRaw.trim() : "";
        if (!sessionId) {
          throw new FrontendApiError(
            "invalid_pending_interaction_request",
            "session_id is required",
          );
        }
        const response = await withTimeout(
          () => method({ session_id: sessionId }),
          8000,
          "unchain_pending_interaction_timeout",
          "Pending interaction request timed out",
        );
        return normalizePendingInteractionResponse(response, sessionId);
      } catch (error) {
        throw toFrontendApiError(
          error,
          "unchain_pending_interaction_failed",
          "Failed to query pending interaction",
        );
      }
    },

    cancelExecution: async (payload = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "cancelExecution");
        const sessionIdRaw = payload?.session_id || payload?.sessionId;
        const attemptIdRaw = payload?.attempt_id || payload?.attemptId;
        const sessionId =
          typeof sessionIdRaw === "string" ? sessionIdRaw.trim() : "";
        const attemptId =
          typeof attemptIdRaw === "string" ? attemptIdRaw.trim() : "";
        const ownerChatIdRaw =
          payload?.owner_chat_id || payload?.ownerChatId;
        const ownerChatId =
          typeof ownerChatIdRaw === "string" ? ownerChatIdRaw.trim() : "";
        if (!ownerChatId || !sessionId || !attemptId) {
          throw new FrontendApiError(
            "invalid_execution_cancel_request",
            "owner_chat_id, session_id, and attempt_id are required",
          );
        }
        const reasonRaw = payload?.reason;
        const reason =
          typeof reasonRaw === "string" && reasonRaw.trim()
            ? reasonRaw.trim()
            : "user_stop";
        const idempotencyKeyRaw =
          payload?.idempotency_key || payload?.idempotencyKey;
        const idempotencyKey =
          typeof idempotencyKeyRaw === "string"
            ? idempotencyKeyRaw.trim()
            : "";
        const sourceAttemptIdRaw =
          payload?.source_attempt_id || payload?.sourceAttemptId;
        const sourceAttemptId =
          typeof sourceAttemptIdRaw === "string"
            ? sourceAttemptIdRaw.trim()
            : "";
        const interactionIdRaw =
          payload?.interaction_id || payload?.interactionId;
        const interactionId =
          typeof interactionIdRaw === "string"
            ? interactionIdRaw.trim()
            : "";
        const requestIdRaw = payload?.request_id || payload?.requestId;
        const requestId =
          typeof requestIdRaw === "string" ? requestIdRaw.trim() : "";
        const response = await withTimeout(
          () =>
            method({
              owner_chat_id: ownerChatId,
              session_id: sessionId,
              attempt_id: attemptId,
              reason,
              ...(sourceAttemptId
                ? { source_attempt_id: sourceAttemptId }
                : {}),
              ...(interactionId ? { interaction_id: interactionId } : {}),
              ...(requestId ? { request_id: requestId } : {}),
              ...(idempotencyKey
                ? { idempotency_key: idempotencyKey }
                : {}),
            }),
          4000,
          "unchain_execution_cancel_timeout",
          "Execution cancellation request timed out",
        );
        return isObject(response)
          ? response
          : {
              status: "cancel_requested",
              session_id: sessionId,
              attempt_id: attemptId,
            };
      } catch (error) {
        throw toFrontendApiError(
          error,
          "unchain_execution_cancel_failed",
          "Failed to cancel execution",
        );
      }
    },

    respondToolConfirmation: async (payload = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "respondToolConfirmation");
        const confirmationIdRaw = payload?.confirmation_id;
        const confirmationId =
          typeof confirmationIdRaw === "string" ? confirmationIdRaw.trim() : "";
        if (!confirmationId) {
          throw new FrontendApiError(
            "invalid_confirmation_request",
            "confirmation_id is required",
          );
        }
        if (typeof payload?.approved !== "boolean") {
          throw new FrontendApiError(
            "invalid_confirmation_request",
            "approved must be a boolean",
          );
        }

        const reasonRaw = payload?.reason;
        const requestPayload = {
          confirmation_id: confirmationId,
          approved: payload.approved,
          reason:
            typeof reasonRaw === "string" ? reasonRaw : String(reasonRaw || ""),
        };

        const sessionIdRaw = payload?.session_id || payload?.sessionId;
        const sessionId =
          typeof sessionIdRaw === "string" ? sessionIdRaw.trim() : "";
        if (sessionId) {
          requestPayload.session_id = sessionId;
        }

        const modifiedArguments = payload?.modified_arguments;
        if (modifiedArguments != null) {
          if (!isObject(modifiedArguments)) {
            throw new FrontendApiError(
              "invalid_confirmation_request",
              "modified_arguments must be an object when provided",
            );
          }
          requestPayload.modified_arguments = modifiedArguments;
        }

        const response = await method(requestPayload);
        return normalizeToolConfirmationResponse(response, {
          confirmationId,
          sessionId,
        });
      } catch (error) {
        throw toFrontendApiError(
          error,
          "unchain_tool_confirmation_failed",
          "Failed to submit tool confirmation",
        );
      }
    },

    interject: async (payload = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "interject");
        const threadId = typeof payload.threadId === "string" ? payload.threadId.trim() : "";
        const text = typeof payload.text === "string" ? payload.text.trim() : "";
        if (!threadId || !text) {
          throw new FrontendApiError("invalid_interject_payload", "threadId and text are required");
        }
        const messageId =
          typeof payload.messageId === "string" ? payload.messageId.trim() : "";
        if (payload.messageId != null && !messageId) {
          throw new FrontendApiError(
            "invalid_interject_payload",
            "messageId must be a non-empty string when provided",
          );
        }
        const requestPayload = {
          thread_id: threadId,
          text,
          channel: typeof payload.channel === "string" && payload.channel ? payload.channel : "auto",
          ...(messageId ? { message_id: messageId } : {}),
          ...(isObject(payload.options) ? { options: payload.options } : {}),
        };
        const response = await method(requestPayload);
        return isObject(response) ? response : { resolved_channel: "new_run" };
      } catch (error) {
        throw toFrontendApiError(error, "unchain_interject_failed", "Failed to send interject message");
      }
    },

    startStream: (payload, handlers = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "startStream");
        const payloadWithWorkspaceRoot =
          injectWorkspaceRootIntoPayload(payload);
        const normalizedPayload = injectProviderApiKeyIntoPayload(
          payloadWithWorkspaceRoot,
        );
        const streamHandle = method(
          normalizedPayload,
          withSecretStorageFailureLatch(handlers),
        );
        if (
          !isObject(streamHandle) ||
          typeof streamHandle.cancel !== "function"
        ) {
          throw new FrontendApiError(
            "invalid_stream_handle",
            "Unchain bridge returned an invalid stream handle",
          );
        }
        return streamHandle;
      } catch (error) {
        throw toFrontendApiError(
          error,
          "unchain_stream_start_failed",
          "Failed to start Unchain stream",
        );
      }
    },

    getMemoryProjection: async (sessionId) => {
      const method = assertBridgeMethod("unchainAPI", "getMemoryProjection");
      return withTimeout(
        () => method(sessionId),
        10000,
        "memory_projection_timeout",
        "Memory projection request timed out",
      );
    },

    getSessionMemoryExport: async (sessionId) => {
      const method = assertBridgeMethod("unchainAPI", "getSessionMemoryExport");
      return withTimeout(
        () => method(sessionId),
        10000,
        "session_memory_export_timeout",
        "Session memory export request timed out",
      );
    },

    listSeedCharacters: async () => {
      const method = assertBridgeMethod("unchainAPI", "listSeedCharacters");
      const response = await withTimeout(
        () => method(),
        15000,
        "seed_character_list_timeout",
        "Seed character list request timed out",
      );
      return {
        characters: Array.isArray(response?.characters) ? response.characters : [],
        count: Number.isFinite(Number(response?.count))
          ? Number(response.count)
          : 0,
      };
    },

    listCharacters: async () => {
      const method = assertBridgeMethod("unchainAPI", "listCharacters");
      const response = await withTimeout(
        () => method(),
        15000,
        "character_list_timeout",
        "Character list request timed out",
      );
      return {
        characters: Array.isArray(response?.characters) ? response.characters : [],
        count: Number.isFinite(Number(response?.count))
          ? Number(response.count)
          : 0,
      };
    },

    getCharacter: async (characterId) => {
      const method = assertBridgeMethod("unchainAPI", "getCharacter");
      return withTimeout(
        () => method(characterId),
        15000,
        "character_get_timeout",
        "Character get request timed out",
      );
    },

    saveCharacter: async (payload = {}) => {
      const method = assertBridgeMethod("unchainAPI", "saveCharacter");
      return withTimeout(
        () => method(isObject(payload) ? payload : {}),
        20000,
        "character_save_timeout",
        "Character save request timed out",
      );
    },

    deleteCharacter: async (characterId) => {
      const method = assertBridgeMethod("unchainAPI", "deleteCharacter");
      return withTimeout(
        () => method(characterId),
        30000,
        "character_delete_timeout",
        "Character delete request timed out",
      );
    },

    listRecipes: async () => {
      const method = assertBridgeMethod("unchainAPI", "listRecipes");
      const response = await withTimeout(
        () => method(),
        15000,
        "recipe_list_timeout",
        "Recipe list request timed out",
      );
      return {
        recipes: Array.isArray(response?.recipes) ? response.recipes : [],
        count: Number.isFinite(Number(response?.count))
          ? Number(response.count)
          : 0,
      };
    },

    getRecipe: async (recipeName) => {
      const method = assertBridgeMethod("unchainAPI", "getRecipe");
      return withTimeout(
        () => method(recipeName),
        15000,
        "recipe_get_timeout",
        "Recipe get request timed out",
      );
    },

    saveRecipe: async (payload = {}) => {
      const method = assertBridgeMethod("unchainAPI", "saveRecipe");
      return withTimeout(
        () => method(isObject(payload) ? payload : {}),
        20000,
        "recipe_save_timeout",
        "Recipe save request timed out",
      );
    },

    deleteRecipe: async (recipeName) => {
      const method = assertBridgeMethod("unchainAPI", "deleteRecipe");
      return withTimeout(
        () => method(recipeName),
        30000,
        "recipe_delete_timeout",
        "Recipe delete request timed out",
      );
    },

    renameRecipe: async (oldName, newName) => {
      const getMethod = assertBridgeMethod("unchainAPI", "getRecipe");
      const saveMethod = assertBridgeMethod("unchainAPI", "saveRecipe");
      const deleteMethod = assertBridgeMethod("unchainAPI", "deleteRecipe");
      const recipe = await withTimeout(
        () => getMethod(oldName),
        15000,
        "recipe_get_timeout",
        "Recipe get request timed out",
      );
      if (!recipe) throw new Error(`recipe_not_found:${oldName}`);
      await withTimeout(
        () => saveMethod({ ...recipe, name: newName }),
        20000,
        "recipe_save_timeout",
        "Recipe save request timed out",
      );
      await withTimeout(
        () => deleteMethod(oldName),
        30000,
        "recipe_delete_timeout",
        "Recipe delete request timed out",
      );
      return { old_name: oldName, new_name: newName };
    },

    duplicateRecipe: async (srcName, nextName) => {
      const getMethod = assertBridgeMethod("unchainAPI", "getRecipe");
      const saveMethod = assertBridgeMethod("unchainAPI", "saveRecipe");
      const recipe = await withTimeout(
        () => getMethod(srcName),
        15000,
        "recipe_get_timeout",
        "Recipe get request timed out",
      );
      if (!recipe) throw new Error(`recipe_not_found:${srcName}`);
      await withTimeout(
        () => saveMethod({ ...recipe, name: nextName }),
        20000,
        "recipe_save_timeout",
        "Recipe save request timed out",
      );
      return nextName;
    },

    listSubagentRefs: async () => {
      const method = assertBridgeMethod("unchainAPI", "listSubagentRefs");
      const response = await withTimeout(
        () => method(),
        15000,
        "subagent_refs_timeout",
        "Subagent refs request timed out",
      );
      return {
        refs: Array.isArray(response?.refs) ? response.refs : [],
        count: Number.isFinite(Number(response?.count))
          ? Number(response.count)
          : 0,
      };
    },

    listSkeletonResources: async (includeArchived = true) => {
      const method = assertBridgeMethod("unchainAPI", "listSkeletonResources");
      const response = await withTimeout(() => invokeSkeletonBridge(() => method(includeArchived)), 15000,
        "skeleton_resource_list_timeout", "Skeleton resource list request timed out");
      return { resources: Array.isArray(response?.resources) ? response.resources : [] };
    },

    getSkeletonResource: async (resourceId) => {
      const method = assertBridgeMethod("unchainAPI", "getSkeletonResource");
      return withTimeout(() => invokeSkeletonBridge(() => method(resourceId)), 15000,
        "skeleton_resource_get_timeout", "Skeleton resource get request timed out");
    },

    saveSkeletonResource: async (payload = {}) => {
      const method = assertBridgeMethod("unchainAPI", "saveSkeletonResource");
      return withTimeout(() => invokeSkeletonBridge(() => method(isObject(payload) ? payload : {})), 20000,
        "skeleton_resource_save_timeout", "Skeleton resource save request timed out");
    },

    diagnoseSkeletonResource: async (document) => {
      const method = assertBridgeMethod("unchainAPI", "diagnoseSkeletonResource");
      return withTimeout(() => invokeSkeletonBridge(() => method(document)), 15000,
        "skeleton_resource_diagnose_timeout", "Skeleton resource diagnosis timed out");
    },

    importSkeletonResource: async (document) => {
      const method = assertBridgeMethod("unchainAPI", "importSkeletonResource");
      return withTimeout(() => invokeSkeletonBridge(() => method(document)), 20000,
        "skeleton_resource_import_timeout", "Skeleton resource import timed out");
    },

    convertSkeletonLegacyPools: async (resourceId, expectedEditToken, legacyKernel = null) => {
      const method = assertBridgeMethod("unchainAPI", "convertSkeletonLegacyPools");
      const fixedKernel = legacyKernel && typeof legacyKernel === "object" && !Array.isArray(legacyKernel)
        ? legacyKernel
        : null;
      return withTimeout(
        () => invokeSkeletonBridge(() => method(resourceId, expectedEditToken, fixedKernel)),
        15000,
        "skeleton_legacy_pool_conversion_timeout",
        "Skeleton legacy pool conversion timed out",
      );
    },

    preflightSkeletonResource: async (resourceId, legacyKernel = null) => {
      const method = assertBridgeMethod("unchainAPI", "preflightSkeletonResource");
      const fixedKernel = legacyKernel && typeof legacyKernel === "object" && !Array.isArray(legacyKernel)
        ? legacyKernel
        : null;
      return withTimeout(() => invokeSkeletonBridge(() => method(resourceId, fixedKernel)), 20000,
        "skeleton_resource_preflight_timeout", "Skeleton resource preflight timed out");
    },

    publishSkeletonWorkflow: async (resourceId, expectedEditToken) => {
      const method = assertBridgeMethod("unchainAPI", "publishSkeletonWorkflow");
      return withTimeout(() => invokeSkeletonBridge(() => method(resourceId, expectedEditToken)), 20000,
        "skeleton_workflow_publish_timeout", "Workflow publish request timed out");
    },

    getSkeletonWorkflowVersion: async (workflowId, revisionId) => {
      const method = assertBridgeMethod("unchainAPI", "getSkeletonWorkflowVersion");
      return withTimeout(() => invokeSkeletonBridge(() => method(workflowId, revisionId)), 15000,
        "skeleton_workflow_version_timeout", "Workflow version request timed out");
    },

    renameSkeletonResource: async (resourceId, name, expectedEditToken) => {
      const method = assertBridgeMethod("unchainAPI", "renameSkeletonResource");
      return withTimeout(() => invokeSkeletonBridge(() => method(resourceId, name, expectedEditToken)), 20000,
        "skeleton_resource_rename_timeout", "Skeleton resource rename timed out");
    },

    duplicateSkeletonResource: async (resourceId, newId, name) => {
      const method = assertBridgeMethod("unchainAPI", "duplicateSkeletonResource");
      return withTimeout(() => invokeSkeletonBridge(() => method(resourceId, newId, name)), 20000,
        "skeleton_resource_duplicate_timeout", "Skeleton resource duplicate timed out");
    },

    archiveSkeletonResource: async (resourceId, expectedEditToken) => {
      const method = assertBridgeMethod("unchainAPI", "archiveSkeletonResource");
      return withTimeout(() => invokeSkeletonBridge(() => method(resourceId, expectedEditToken)), 20000,
        "skeleton_resource_archive_timeout", "Skeleton resource archive timed out");
    },

    restoreSkeletonResource: async (resourceId, expectedEditToken) => {
      const method = assertBridgeMethod("unchainAPI", "restoreSkeletonResource");
      return withTimeout(() => invokeSkeletonBridge(() => method(resourceId, expectedEditToken)), 20000,
        "skeleton_resource_restore_timeout", "Skeleton resource restore timed out");
    },

    deleteSkeletonResource: async (resourceId, expectedEditToken) => {
      const method = assertBridgeMethod("unchainAPI", "deleteSkeletonResource");
      return withTimeout(() => invokeSkeletonBridge(() => method(resourceId, expectedEditToken)), 30000,
        "skeleton_resource_delete_timeout", "Skeleton resource delete timed out");
    },

    migrateSkeletonResource: async (payload = {}) => {
      const method = assertBridgeMethod("unchainAPI", "migrateSkeletonResource");
      return withTimeout(() => invokeSkeletonBridge(() => method(isObject(payload) ? payload : {})), 30000,
        "skeleton_resource_migrate_timeout", "Skeleton resource migration timed out");
    },

    resolveSkeletonResource: async (payload = {}) => {
      const method = assertBridgeMethod("unchainAPI", "resolveSkeletonResource");
      return withTimeout(() => invokeSkeletonBridge(() => method(isObject(payload) ? payload : {})), 15000,
        "skeleton_resource_resolve_timeout", "Skeleton resource resolve timed out");
    },

    /* Candidate Kernel Loop profiles. Both halves are carried through: the
       second one is why a model the author expects to see is not offered, and
       dropping it would leave the panel unable to say anything. */
    listSkeletonKernelProfiles: async () => {
      const method = assertBridgeMethod("unchainAPI", "listSkeletonKernelProfiles");
      const response = await withTimeout(() => invokeSkeletonBridge(() => method()), 15000,
        "skeleton_kernel_profile_list_timeout", "Kernel profile list timed out");
      // Both halves, or neither. Coercing a malformed answer to empty lists
      // made "this build offers no model" and "that was not a catalog" the
      // same value, and the panel then stated the first about the second. An
      // answer that is not the agreed shape is a protocol error here, the way
      // a refusal that is not the agreed record is in invokeSkeletonBridge.
      const shaped = isObject(response) &&
        Array.isArray(response.profiles) && Array.isArray(response.unavailable) &&
        [...response.profiles, ...response.unavailable].every(
          (entry) => isObject(entry) && !Array.isArray(entry));
      if (!shaped) {
        throw new FrontendApiError(
          "skeleton_kernel_profile_list_malformed",
          "Kernel profile list was not a catalog",
        );
      }
      return { profiles: response.profiles, unavailable: response.unavailable };
    },

    /* #352: one builtin toolkit's own tool schemas, for the Tool Call panel.
       CLOSED at every level, the way the kernel profile list is: a partial or
       renamed answer would become argument rows that are not the tool's, so it
       is a protocol error here rather than a shorter list. */
    listSkeletonToolSchemas: async (toolkitId) => {
      const method = assertBridgeMethod("unchainAPI", "listSkeletonToolSchemas");
      const response = await withTimeout(() => invokeSkeletonBridge(() => method(toolkitId)), 15000,
        "skeleton_tool_schemas_timeout", "Tool schema read timed out");
      const exact = (value, keys) => isObject(value) && !Array.isArray(value) &&
        Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
      const names = new Set();
      const shaped = exact(response, ["schema", "toolkit_id", "tools"]) &&
        response.schema === "pupu.skeleton_tool_schemas.v1" &&
        response.toolkit_id === toolkitId &&
        Array.isArray(response.tools) &&
        response.tools.every((entry) => {
          const ok = exact(entry, ["name", "description", "parameters"]) &&
            typeof entry.name === "string" && entry.name !== "" && !names.has(entry.name) &&
            typeof entry.description === "string" &&
            isObject(entry.parameters) && !Array.isArray(entry.parameters);
          if (ok) names.add(entry.name);
          return ok;
        });
      if (!shaped) {
        throw new FrontendApiError(
          "skeleton_tool_schemas_malformed",
          "Tool schema read was not the agreed shape",
        );
      }
      return { toolkit_id: response.toolkit_id, tools: response.tools };
    },

    /* #352 (BC-352-2): the body a Skill Read node naming this exact identity
       would read — the runtime's own read, so the panel can show it as such.
       CLOSED; an identity that is not three non-empty texts is not sent. */
    previewSkeletonSkill: async (identity, includeUserDirs) => {
      const keys = ["source", "source_id", "name"];
      const skill = isObject(identity) && !Array.isArray(identity) &&
        keys.every((key) => typeof identity[key] === "string" && identity[key] !== "")
        ? Object.fromEntries(keys.map((key) => [key, identity[key]]))
        : null;
      if (!skill || typeof includeUserDirs !== "boolean") {
        throw new FrontendApiError("skeleton_skill_preview_invalid", "A skill preview needs an exact skill identity");
      }
      const method = assertBridgeMethod("unchainAPI", "previewSkeletonSkill");
      const response = await withTimeout(() => invokeSkeletonBridge(() => method(skill, includeUserDirs)), 15000,
        "skeleton_skill_preview_timeout", "Skill preview timed out");
      const utf8Length = (text) => {
        let total = 0;
        for (const char of text) {
          const point = char.codePointAt(0);
          total += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
        }
        return total;
      };
      const exact = (value, names) => isObject(value) && !Array.isArray(value) &&
        Object.keys(value).length === names.length && names.every((key) => Object.prototype.hasOwnProperty.call(value, key));
      const shaped = exact(response, ["schema", "identity", "body", "revision", "bytes"]) &&
        response.schema === "pupu.skeleton_skill_preview.v1" &&
        exact(response.identity, keys) && keys.every((key) => response.identity[key] === skill[key]) &&
        typeof response.body === "string" &&
        typeof response.revision === "string" && response.revision !== "" &&
        Number.isSafeInteger(response.bytes) && response.bytes === utf8Length(response.body);
      if (!shaped) {
        throw new FrontendApiError("skeleton_skill_preview_malformed", "Skill preview was not the agreed shape");
      }
      return { identity: skill, body: response.body, revision: response.revision, bytes: response.bytes };
    },

    listSkeletonPythonProfiles: async () => {
      const method = assertBridgeMethod("unchainAPI", "listSkeletonPythonProfiles");
      const response = await withTimeout(() => invokeSkeletonBridge(() => method()), 15000,
        "skeleton_python_profile_list_timeout", "Python profile list timed out");
      return { profiles: Array.isArray(response?.profiles) ? response.profiles : [] };
    },

    saveSkeletonPythonProfile: async (payload = {}) => {
      const method = assertBridgeMethod("unchainAPI", "saveSkeletonPythonProfile");
      return withTimeout(() => invokeSkeletonBridge(() => method(isObject(payload) ? payload : {})), 20000,
        "skeleton_python_profile_save_timeout", "Python profile save timed out");
    },

    probeSkeletonPythonProfile: async (profileId) => {
      const method = assertBridgeMethod("unchainAPI", "probeSkeletonPythonProfile");
      return withTimeout(() => invokeSkeletonBridge(() => method(profileId)), 10000,
        "skeleton_python_profile_probe_timeout", "Python profile probe timed out");
    },

    deleteSkeletonPythonProfile: async (profileId, expectedEditToken) => {
      const method = assertBridgeMethod("unchainAPI", "deleteSkeletonPythonProfile");
      return withTimeout(() => invokeSkeletonBridge(() => method(profileId, expectedEditToken)), 20000,
        "skeleton_python_profile_delete_timeout", "Python profile delete timed out");
    },

    previewCharacterDecision: async (payload = {}) => {
      const method = assertBridgeMethod("unchainAPI", "previewCharacterDecision");
      return withTimeout(
        () => method(isObject(payload) ? payload : {}),
        20000,
        "character_preview_timeout",
        "Character preview request timed out",
      );
    },

    buildCharacterAgentConfig: async (payload = {}) => {
      const method = assertBridgeMethod("unchainAPI", "buildCharacterAgentConfig");
      return withTimeout(
        () => method(isObject(payload) ? payload : {}),
        20000,
        "character_build_timeout",
        "Character build request timed out",
      );
    },

    exportCharacter: async (characterId, filePath) => {
      const method = assertBridgeMethod("unchainAPI", "exportCharacter");
      return withTimeout(
        () => method(characterId, filePath),
        30000,
        "character_export_timeout",
        "Character export request timed out",
      );
    },

    importCharacter: async (filePath) => {
      const method = assertBridgeMethod("unchainAPI", "importCharacter");
      return withTimeout(
        () => method(filePath),
        30000,
        "character_import_timeout",
        "Character import request timed out",
      );
    },

    getLongTermMemoryProjection: async () => {
      const method = assertBridgeMethod(
        "unchainAPI",
        "getLongTermMemoryProjection",
      );
      return withTimeout(
        () => method(),
        15000,
        "long_term_memory_projection_timeout",
        "Long-term memory projection request timed out",
      );
    },

    cancelStream: (requestId) => {
      if (typeof requestId !== "string" || !requestId.trim()) {
        return;
      }

      if (!hasBridgeMethod("unchainAPI", "cancelStream")) {
        return;
      }

      try {
        const method = assertBridgeMethod("unchainAPI", "cancelStream");
        method(requestId);
      } catch (_error) {
        // cancellation is best-effort
      }
    },

    replaceSessionMemory: async (payload = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "replaceSessionMemory");
        const normalizedPayload = normalizeUnchainV2Payload(payload);
        const sessionIdRaw =
          normalizedPayload?.sessionId ?? normalizedPayload?.session_id;
        const sessionId =
          typeof sessionIdRaw === "string" ? sessionIdRaw.trim() : "";
        if (!sessionId) {
          throw new FrontendApiError(
            "invalid_session_memory_replace",
            "session_id is required",
          );
        }

        const operationIdRaw =
          normalizedPayload?.operationId ?? normalizedPayload?.operation_id;
        const operationId =
          typeof operationIdRaw === "string" ? operationIdRaw.trim() : "";
        const expectedSessionRevisionRaw =
          normalizedPayload?.expectedSessionRevision ??
          normalizedPayload?.expected_session_revision;
        const expectedSessionRevision = Number(expectedSessionRevisionRaw);
        const expectedCancelAttemptIdRaw =
          normalizedPayload?.expectedCancelAttemptId ??
          normalizedPayload?.expected_cancel_attempt_id;
        const expectedCancelAttemptId =
          typeof expectedCancelAttemptIdRaw === "string"
            ? expectedCancelAttemptIdRaw.trim()
            : "";

        const response = await withTimeout(
          () =>
            method({
              sessionId,
              session_id: sessionId,
              messages: Array.isArray(normalizedPayload?.messages)
                ? normalizedPayload.messages
                : [],
              ...(operationId
                ? { operationId, operation_id: operationId }
                : {}),
              ...(Number.isInteger(expectedSessionRevision) &&
              expectedSessionRevision >= 0
                ? {
                    expectedSessionRevision,
                    expected_session_revision: expectedSessionRevision,
                  }
                : {}),
              ...(expectedCancelAttemptId
                ? {
                    expectedCancelAttemptId,
                    expected_cancel_attempt_id: expectedCancelAttemptId,
                  }
                : {}),
              options: isObject(normalizedPayload?.options)
                ? normalizedPayload.options
                : {},
            }),
          15000,
          "unchain_session_memory_replace_timeout",
          "Unchain session memory replace request timed out",
        );

        if (
          response?.applied === false &&
          isLocalSecretStorageFailure(response?.error)
        ) {
          markSecretStorageUnavailableForSession();
        }
        return isObject(response) ? response : { applied: false };
      } catch (error) {
        if (
          isLocalSecretStorageFailure(error) ||
          isLocalSecretStorageFailure(error?.details)
        ) {
          markSecretStorageUnavailableForSession();
        }
        throw toFrontendApiError(
          error,
          "unchain_session_memory_replace_failed",
          "Failed to replace Unchain session memory",
        );
      }
    },

    startStreamV2: (payload, handlers = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "startStreamV2");
        const normalizedPayload = normalizeUnchainV2Payload(payload);
        const streamHandle = method(
          normalizedPayload,
          withSecretStorageFailureLatch(handlers),
        );
        if (
          !isObject(streamHandle) ||
          typeof streamHandle.cancel !== "function"
        ) {
          throw new FrontendApiError(
            "invalid_stream_handle",
            "Unchain bridge returned an invalid stream handle",
          );
        }
        return streamHandle;
      } catch (error) {
        throw toFrontendApiError(
          error,
          "unchain_stream_v2_start_failed",
          "Failed to start Unchain v2 stream",
        );
      }
    },

    startStreamV4: (payload, handlers = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "startStreamV4");
        const normalizedPayload = normalizeUnchainV2Payload(payload);
        const streamHandle = method(
          normalizedPayload,
          withSecretStorageFailureLatch(handlers),
        );
        if (
          !isObject(streamHandle) ||
          (typeof streamHandle.disconnect !== "function" &&
            typeof streamHandle.cancel !== "function")
        ) {
          throw new FrontendApiError(
            "invalid_stream_handle",
            "Unchain bridge returned an invalid stream handle",
          );
        }
        return streamHandle;
      } catch (error) {
        throw toFrontendApiError(
          error,
          "unchain_stream_v4_start_failed",
          "Failed to start Unchain v4 stream",
        );
      }
    },

    attachStreamV4: async (payload, handlers = {}) => {
      try {
        const method = assertBridgeMethod("unchainAPI", "attachStreamV4");
        const streamHandle = await method(
          payload,
          withSecretStorageFailureLatch(handlers),
        );
        if (
          !isObject(streamHandle) ||
          typeof streamHandle.detach !== "function" ||
          (typeof streamHandle.disconnect !== "function" &&
            typeof streamHandle.cancel !== "function")
        ) {
          throw new FrontendApiError(
            "invalid_stream_handle",
            "Unchain bridge returned an invalid attached stream handle",
          );
        }
        return streamHandle;
      } catch (error) {
        if (
          typeof error?.code === "string" &&
          error.code.trim() &&
          error.code !== "api_error"
        ) {
          throw new FrontendApiError(
            error.code.trim(),
            error.message || "Failed to attach to the existing Unchain v4 stream",
            error,
            error.details ?? null,
          );
        }
        throw toFrontendApiError(
          error,
          "unchain_stream_v4_attach_failed",
          "Failed to attach to the existing Unchain v4 stream",
        );
      }
    },
  };

  const retrieveUnchainModelList = async (provider = null) => {
    const catalog = await unchainApi.getModelCatalog();
    if (typeof provider !== "string" || !provider.trim()) {
      return catalog.providers;
    }
    const providerKey = provider.trim().toLowerCase();
    return Array.isArray(catalog.providers?.[providerKey])
      ? catalog.providers[providerKey]
      : [];
  };

  unchainApi.retrieveModelList = retrieveUnchainModelList;
  unchainApi.listModels = retrieveUnchainModelList;

  // Custom Model Provider — test-connection facade (design §6.5).
  //
  // Sanitizes the raw stored definition through buildProviderInjectionPayload
  // (strips secrets / enabled / timestamps — the same whitelist the chat
  // injection path uses) and forwards { sanitizedDefinition, apiKey } to the
  // preload bridge, which assembles the { custom_provider, api_key } wire body.
  // The Electron main service answers with a structured
  // { ok, ... } | { ok:false, error:{ code, message } } result (never throws for
  // provider-side failures), so the caller can render the outcome inline.
  // Timeout is 20s to sit just past the backend's 15s hard probe timeout.
  const testCustomProvider = async (definition, apiKey = "") => {
    // Same per-slug rule as the injection path (#202): a shipped provider is
    // testable regardless of the flag, a user-authored one is not.
    const testedSlug =
      isObject(definition) && typeof definition.id === "string"
        ? definition.id
        : "";
    if (
      !isShippedSlug(testedSlug) &&
      !isFeatureFlagEnabled("enable_custom_model_providers")
    ) {
      throw new FrontendApiError(
        "custom_provider_disabled",
        "Custom model providers are disabled",
      );
    }

    if (!hasBridgeMethod("unchainAPI", "testCustomProvider")) {
      throw new FrontendApiError(
        "bridge_unavailable",
        "unchainAPI.testCustomProvider is unavailable",
      );
    }

    const sanitized = buildProviderInjectionPayload(definition);
    if (!sanitized) {
      throw new FrontendApiError(
        "custom_provider_invalid",
        "A valid custom provider definition is required",
      );
    }

    try {
      const method = assertBridgeMethod("unchainAPI", "testCustomProvider");
      const response = await withTimeout(
        () => method(sanitized, typeof apiKey === "string" ? apiKey : ""),
        20000,
        "custom_provider_test_timeout",
        "Custom provider test request timed out",
      );
      return isObject(response) ? response : {};
    } catch (error) {
      throw toFrontendApiError(
        error,
        "custom_provider_test_failed",
        "Failed to test custom provider connection",
      );
    }
  };

  unchainApi.testCustomProvider = testCustomProvider;

  return unchainApi;
};

export default createUnchainApi;

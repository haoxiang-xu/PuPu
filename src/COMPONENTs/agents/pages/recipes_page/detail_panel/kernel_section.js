import { useTranslation } from "../../../../../BUILTIN_COMPONENTs/mini_react/use_translation";
import PanelHelp from "./panel_help";
import { fieldFill, hairline as hairlineOf, textFieldFill, CONTROL_HEIGHT, REGION_RADIUS } from "./panel_style";
import React, { useContext, useEffect, useState } from "react";
import Input from "../../../../../BUILTIN_COMPONENTs/input/input";
import Select from "./panel_select";
import ModelPicker from "../../../../../BUILTIN_COMPONENTs/select/model_picker";
import { kernel_model_options } from "./kernel_model_options";
import TextField from "../../../../../BUILTIN_COMPONENTs/input/textfield";
import Icon from "../../../../../BUILTIN_COMPONENTs/icon/icon";
import usePendingText from "./pending_text";
import { customProviderKey, readRuntimeProviderDefinitions } from "../../../../../SERVICEs/custom_provider_store";
import { isFeatureFlagEnabled, subscribeFeatureFlags } from "../../../../../SERVICEs/feature_flags";
import { subscribeModelCatalogRefresh } from "../../../../../SERVICEs/model_catalog_refresh";
import { providerSecretConfigured } from "../../../../../SERVICEs/provider_secret_status";
import { isShippedSlug } from "../../../../../SERVICEs/shipped_provider_registry";
import { node_bindings, node_kernel, with_node_kernel, with_node_kernel_draft } from "../skeleton_document";
import { bound_from_text } from "../output_schema_fields";
import {
  HISTORY_SCOPES,
  OVERFLOW_POLICIES,
  kernel_problems,
  new_kernel_config,
  reservation_ceiling,
  with_kernel_profile,
} from "../kernel_config";
import { is_unavailable, kernel_profiles } from "../skeleton_resources";
import { identity_of, own, safe_text } from "../document_values";
import { CliNodeSelectionContext, cliModelGroups, useCliProviders } from "../../../../../SERVICEs/cli_providers";
import { dispatchOpenModelProviders } from "../../../../../SERVICEs/open_model_providers";

/* The Kernel Loop: which model this Agent thinks with, and how.
 *
 * The node the UI calls "Agent" is a Kernel Loop, and its `config.kernel` is
 * the whole of that decision — the model's profile, the prompt, how many turns
 * it may take, how much of the window is kept for the reply, whether it sees
 * the session, and what happens when the window overflows.
 *
 * Nothing before Run says a word about it. Measured on the pinned pair
 * (`kernel_config_capture.js`): an Agent node with NO kernel saves happily,
 * draws no draft diagnostic and passes the structural execution gate — only
 * `prepare_agent_graph` refuses it, which is Run. So the author would compose
 * a whole Agent, be told the draft is fine, and find out at the first run.
 * This section is the only thing that can tell them, which is why it says the
 * refusal in those words rather than merely disabling something.
 *
 * The profile is NOT assembled here. Its endpoint, credential reference,
 * window, output cap and capabilities are facts about this deployment that no
 * renderer can see, and the runtime says whose they are — "Model/provider
 * resolution stays host-owned". They come from the sidecar catalog and
 * Main's trusted provider registry. The sidecar derives them from the installed
 * wheel's own catalog and validates each one with the runtime's validator
 * before offering it. This panel picks one and carries it unchanged. */

const SECTION_LABEL = {
  fontSize: 11,
  fontWeight: 600,
  color: "#86868b",
  textTransform: "uppercase",
  letterSpacing: 0.4,
};

const CAPTION = { fontSize: 11.5, color: "#86868b", lineHeight: 1.45 };
const MONO = { fontFamily: "ui-monospace, Menlo, monospace" };
const PROBLEM = { fontSize: 11.5, lineHeight: 1.45 };

/* The same pair the pool section uses: the light-mode red is unreadable on a
   dark panel. */
const refused_style = (isDark) => ({
  ...PROBLEM,
  color: isDark ? "rgba(255,140,140,0.95)" : "rgba(176,32,32,0.95)",
});
const ROW = { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" };
/* The panel's own layout: what it is on the left, its value on the right. */
const LINE = { display: "flex", alignItems: "center", gap: 8, minHeight: 30, minWidth: 0 };
const lineLabel = (isDark) => ({ flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: "18px",
  color: isDark ? "#c9c9cf" : "#3a3a40", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" });





/* Not the same thing as an empty catalog, and it took a negative test to show
   that this panel was saying the one about the other: a malformed answer was
   coerced to two empty lists, which reads as "this build offers no model" —
   a statement about the build, made about an answer nobody could read. Both
   the facade and the consumer now refuse that answer instead of emptying it,
   and this is what the refusal looks like. */








const UNAVAILABLE_REASON = {
  output_limit_unknown:
    "this build declares no output limit for it, and a reply reservation has to be bounded by one",
  context_window_unknown: "this build declares no context window for it",
  profile_refused: "the profile this build derived for it was refused",
};

const is_object = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/* `{{#input.<name>#}}`, and only that. `_render_prompt`
   (`kernel_runtime.py:34-41`) substitutes that one pattern, so a reference
   written any other way is left in the prompt verbatim — and a reference to a
   name this node does not bind is replaced with NOTHING, silently. That is
   the one thing acceptance 4 forbids a missing value from doing, so it is
   said here rather than discovered in an answer. */
const PROMPT_REFERENCE = /\{\{#input\.([^#}]+)#\}\}/g;

export function prompt_references(prompt) {
  if (typeof prompt !== "string") return [];
  const names = [];
  let match = PROMPT_REFERENCE.exec(prompt);
  while (match !== null) {
    if (!names.includes(match[1])) names.push(match[1]);
    match = PROMPT_REFERENCE.exec(prompt);
  }
  PROMPT_REFERENCE.lastIndex = 0;
  return names;
}

export function unbound_references(prompt, bindings) {
  const bound = (Array.isArray(bindings) ? bindings : [])
    .map((binding) => (is_object(binding) ? own(binding, "name") : undefined))
    .filter((name) => typeof name === "string");
  return prompt_references(prompt).filter((name) => !bound.includes(name));
}

/* A number box that does not rewrite what is being typed.
 *
 * The lesson from the schema editor's bounds, which cost a round: a box that
 * re-renders the canonical form of what it parsed turns `0.` into `0` and
 * deletes the point under the cursor. The same mechanism is reused rather
 * than rediscovered — the text is held against the value it is about to be
 * given, and the document is written only when the text is a whole number
 * inside this model's ceiling.
 *
 * Both of these keys are required and must be one or more, so an empty box is
 * not a stored state. It is a box on its way to another number, and what the
 * document still holds is said out loud so the author is not guessing which
 * of their keystrokes landed. */
function CountRow({ label, stored, ceiling, caption, onStore, about, isDark, testId, line }) {
  const { t } = useTranslation();
  /* The ceiling is part of what the text was typed against, not just part of
     the verdict on it. Measured: 20000 refused against a 4096 limit, then a
     model allowing 32000 picked — the number became storable, so the refusal
     beside it disappeared, and the box went on showing 20000 while the
     document still held 4096. Nothing had written it; nothing was going to.
     So a new ceiling voids the text, and the box shows what is stored. */
  const pending = usePendingText(stored, identity_of([about, ceiling]));
  const shown =
    pending.text !== null
      ? pending.text
      : typeof stored === "number"
        ? String(stored)
        : "";

  function storable(value) {
    return (
      value !== undefined &&
      value >= 1 &&
      (ceiling === undefined || value <= ceiling)
    );
  }

  const read = bound_from_text(shown, true);
  const refused = pending.text !== null && !storable(read.ok ? read.value : undefined);

  function type(next) {
    const parsed = bound_from_text(next, true);
    const value = parsed.ok ? parsed.value : undefined;
    pending.hold(next, storable(value) ? value : stored);
    if (storable(value)) onStore(value);
  }

  if (line) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
        <div style={LINE}>
          <span style={lineLabel(isDark)}>{line.label}</span>
          {line.hint && <span style={{ ...CAPTION, ...MONO, fontSize: 11, flexShrink: 0 }}>{line.hint}</span>}
          <Input value={shown} set_value={type} placeholder="—" aria_label={line.label}
            style={{ width: 84, fontSize: 12, ...MONO, paddingVertical: 5, paddingHorizontal: 8, outline: "none", ...fieldFill(isDark) }} />
        </div>
        {refused && (
          <span data-testid={`${testId}-refused`} style={refused_style(isDark)}>
            {ceiling === undefined ? t("agents.execution.kernel.pending_count", { stored: safe_text(stored) }) : t("agents.execution.kernel.pending_bounded_count", { ceiling, stored: safe_text(stored) })}
          </span>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <div style={ROW}>
        <span style={{ ...CAPTION, flexShrink: 0 }}>{label}</span>
        <Input
          value={shown}
          set_value={type}
          placeholder="—"
          style={{
            width: 88,
            fontSize: 11.5,
            ...MONO,
            paddingVertical: 4,
            paddingHorizontal: 6,
            ...fieldFill(isDark),
            height: CONTROL_HEIGHT,
            boxSizing: "border-box",
          }}
        />
        <span style={{ ...CAPTION, flexShrink: 0 }}>{caption}</span>
      </div>
      {refused && (
        <span data-testid={`${testId}-refused`} style={refused_style(isDark)}>
          {ceiling === undefined ? t("agents.execution.kernel.pending_count", { stored: safe_text(stored) }) : t("agents.execution.kernel.pending_bounded_count", { ceiling, stored: safe_text(stored) })}
        </span>
      )}
    </div>
  );
}

export default function KernelSection({
  document,
  node,
  /* Which handed-over document this is — see `DetailPanel`. The two count
     boxes below hold text this document does not. */
  revision,
  isDark,
  onChange,
  // The Process inspector places these views on one Timeline. They still
  // share this component's catalog, pending draft and write callbacks.
  renderSections,
}) {
  const { t } = useTranslation();
  const cliContext = useContext(CliNodeSelectionContext);
  const cli = useCliProviders();
  const cliChoice = cliContext?.requirement;
  const cliActive = Boolean(cliChoice);
  const kernel = node_kernel(node);
  const pendingKernel = !kernel && is_object(node?.config?.kernel_draft)
    ? node.config.kernel_draft
    : null;
  const stored_profile = kernel ? own(kernel, "profile") : undefined;
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [collapsedProviders, setCollapsedProviders] = useState({});

  const [customProvidersEnabled, setCustomProvidersEnabled] = useState(
    () => isFeatureFlagEnabled("enable_custom_model_providers"),
  );
  const [catalog, setCatalog] = useState({
    reading: true,
    failure: null,
    profiles: [],
    unavailable_models: [],
  });
  useEffect(() => {
    let generation = 0;
    async function refresh() {
      const request = ++generation;
      setCatalog((previous) => ({ ...previous, reading: true }));
      try {
        const result = await kernel_profiles();
        if (request !== generation) return;
        if (!result.ok) {
          setCatalog({
            reading: false,
            failure: is_unavailable(result) ? "unreachable" : "unreadable",
            profiles: [],
            unavailable_models: [],
            error: result.error || null,
          });
          return;
        }
        /* The consumer has already refused anything that is not two arrays of
           objects, so these are read rather than coerced. */
        setCatalog({
          reading: false,
          failure: null,
          profiles: result.data.profiles,
          unavailable_models: result.data.unavailable,
        });
      } catch {
        if (request !== generation) return;
        setCatalog({
          reading: false,
          failure: "unreadable",
          profiles: [],
          unavailable_models: [],
        });
      }
    }
    refresh();
    const unsubscribeCatalog = subscribeModelCatalogRefresh(({ reason }) => {
      if (reason !== "model_selector_opened") refresh();
    });
    const unsubscribeFlags = subscribeFeatureFlags((flags) =>
      setCustomProvidersEnabled(flags.enable_custom_model_providers === true));
    return () => {
      generation += 1;
      unsubscribeCatalog();
      unsubscribeFlags();
    };
  }, []);

  const problems = kernel ? kernel_problems(kernel, ["config", "kernel"], t) : [];
  const bindings = node_bindings(node);
  const unbound = kernel ? unbound_references(own(kernel, "prompt"), bindings) : [];

  function store(next_kernel, kernelChoice = false) {
    const next = with_node_kernel(document, node.id, next_kernel);
    if (cliActive && kernelChoice) cliContext.chooseKernel(next);
    else onChange(next);
  }

  const visibleProvider = ({ provider }) => customProvidersEnabled || typeof provider !== "string" ||
    !provider.startsWith("custom.") || isShippedSlug(provider.slice(7));
  const definitions = readRuntimeProviderDefinitions({ includeUserAuthored: customProvidersEnabled });
  // Like Attach Panel, check the exact provider identity, including each
  // shipped site's own key. The host catalog describes model capabilities.
  const configuredProviders = new Set(["ollama", ...["openai", "anthropic", "gemini"].filter(providerSecretConfigured)]);
  for (const definition of definitions) {
    const provider = customProviderKey(definition.id);
    if (provider && definition.enabled === true &&
        ((definition.auth?.mode || "none") === "none" || providerSecretConfigured(provider))) {
      configuredProviders.add(provider);
    }
  }
  const offered = catalog.profiles.filter(({ provider }) => configuredProviders.has(provider));
  const unavailable = catalog.unavailable_models.filter(visibleProvider);
  // Keep an unavailable saved choice visible outside the list if its
  // provider is no longer configured.
  const storedUnavailable = is_object(stored_profile) && !configuredProviders.has(own(stored_profile, "provider"));
  const stored_id = is_object(stored_profile) ? own(stored_profile, "id") : undefined;
  const cliGroups = cliContext ? cliModelGroups(cli, collapsedProviders) : [];
  const cliModelId = cliChoice?.model_id || cli.engines.find(row => row.engine === cliChoice?.engine)?.current_model;
  const selectedCliValue = cliActive && cliModelId
    ? `openbox-model:${cliChoice.engine}:${encodeURIComponent(cliModelId)}` : null;
  if (selectedCliValue && !cliGroups.some(group => group.options.some(option => option.value === selectedCliValue))) {
    let group = cliGroups.find(item => item.group_key === "cli:" + cliChoice.engine);
    if (!group) {
      group = { group: cliChoice.engine === "codex" ? "Codex" : "Claude Code CLI",
        group_key: "cli:" + cliChoice.engine, icon: cliChoice.engine === "codex" ? "open_ai" : "Anthropic", options: [] };
      cliGroups.push(group);
    }
    group.options.unshift({value:selectedCliValue,label:cliModelId,trigger_label:cliModelId,disabled:true});
  }
  const options = [...cliGroups,
    ...kernel_model_options(offered, storedUnavailable ? null : stored_profile, collapsedProviders, t, definitions)];
  const selectedModel = cliActive ? selectedCliValue : typeof stored_id === "string" ? stored_id : null;

  function pick(next_id) {
    if (cliContext && /^cli-setup:(codex|claude)$/.test(next_id)) {
      dispatchOpenModelProviders("builder-cli:" + next_id.split(":")[1]);
      return;
    }
    const match = /^openbox-model:(codex|claude):(.+)$/.exec(next_id);
    if (cliContext && match) {
      const modelId = decodeURIComponent(match[2]);
      const engine = cli.engines.find(row => row.engine === match[1] && row.state === "ready");
      if (!engine?.model_options.some(model => model.id === modelId)) return;
      cliContext.choose({ schema: "pupu.builder-cli-harness.v2", engine: match[1],
        platform: "darwin-arm64", host_contract: "openbox.offline.capabilities.v1", model_id: modelId });
      return;
    }
    const profile = offered.find((item) => own(item, "id") === next_id);
    if (!profile) return;
    const next = kernel ? with_kernel_profile(kernel, profile) : new_kernel_config(profile, {
      prompt: typeof pendingKernel?.prompt === "string" ? pendingKernel.prompt : "",
    });
    if (!kernel && Number.isInteger(pendingKernel?.max_iterations) && pendingKernel.max_iterations > 0) {
      next.max_iterations = pendingKernel.max_iterations;
    }
    store(next, true);
  }

  /* The prompt is the author's text whether or not a model has been chosen:
     before a model exists it lives in the migrated draft, and the picker
     carries it into the Kernel. So the box is the same box in both states. */
  const prompt_text = kernel
    ? (typeof own(kernel, "prompt") === "string" ? kernel.prompt : "")
    : (typeof pendingKernel?.prompt === "string" ? pendingKernel.prompt : "");
  function store_prompt(next) {
    if (kernel) onChange(with_node_kernel(document, node.id, { ...kernel, prompt: next }));
    else onChange(with_node_kernel_draft(document, node.id, { ...(pendingKernel || {}), prompt: next }));
  }
  const draft_iterations = Number.isInteger(pendingKernel?.max_iterations) && pendingKernel.max_iterations > 0
    ? pendingKernel.max_iterations
    : undefined;
  const pending_model = storedUnavailable
    ? `${safe_text(own(stored_profile, "provider"))} · ${safe_text(own(stored_profile, "model"))}`
    : typeof pendingKernel?.model === "string" ? pendingKernel.model : null;

  const hairline = { height: 1, background: hairlineOf(isDark), margin: "2px 0" };
  const select_style = {
    width: "100%",
    fontSize: 11.5,
    paddingVertical: 4,
    paddingHorizontal: 6,
    gap: 4,
  };
  const modelReasons = unavailable.slice(0, 6).map((entry) => {
    const reason = own(entry, "reason");
    return t("agents.execution.kernel.model_reason", {
      model: safe_text(own(entry, "id")),
      reason: own(UNAVAILABLE_REASON, reason) ? t(`agents.execution.kernel.reason_${reason}`) : safe_text(reason),
    });
  }).join(t("agents.execution.kernel.list_separator"));
  const reasons = unavailable.length === 0 ? null : unavailable.length > 6
    ? t("agents.execution.kernel.not_offered_more", { models: modelReasons, count: unavailable.length - 6 })
    : t("agents.execution.kernel.not_offered", { models: modelReasons });
  /* When nothing can be picked, the reasons are the answer to "why", so they
     stay beside the picker; otherwise they are detail and wait in Advanced. */
  const reasons_up_front = reasons !== null && options.length === 0;

  const profile_facts = !cliActive && is_object(stored_profile) ? (
    <span data-testid="kernel-profile-facts" style={renderSections ? MONO : { ...CAPTION, ...MONO }}>
      {t("agents.execution.kernel.profile_facts", { protocol: safe_text(own(stored_profile, "protocol")), endpoint: safe_text(own(stored_profile, "endpoint")), window: safe_text(own(stored_profile, "context_window")) })}
    </span>
  ) : null;
  const model_help = cliActive ? null : !kernel ? (
    <span data-testid="kernel-absent"><span data-testid="kernel-model-help">{t("agents.execution.kernel.no_model")}</span></span>
  ) : renderSections ? profile_facts : null;
  const prompt_help = kernel ? (
    <span data-testid="kernel-prompt-references" style={renderSections ? undefined : CAPTION}>
      {bindings.length === 0 ? t("agents.execution.kernel.no_inputs", { token: "{{#input.name#}}" }) : t("agents.execution.kernel.input_references", { tokens: bindings.map((binding) => `{{#input.${safe_text(own(binding, "name"))}#}}`).slice(0, 4).join(" "), more: bindings.length > 4 ? " …" : "" })}
    </span>
  ) : null;

  const model_section = (
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {!renderSections && <span style={SECTION_LABEL}>{t("agents.inspector.model")}</span>}

        {options.length > 0 && (
          <div data-testid="kernel-model" style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
            <ModelPicker
              options={options}
              value={selectedModel}
              set_value={pick}
              on_group_toggle={(key) => setCollapsedProviders((old) => ({ ...old, [key]: !own(old, key) }))}
              /* In the panel: a fixed 200px field, left-aligned, with the
                 info icon right after it; it still shrinks in a narrow panel. */
              trigger_wrapper_style={renderSections
                ? { display: "inline-flex", width: 200, minWidth: 0, maxWidth: "100%" }
                : { display: "inline-flex", width: 220, minWidth: 0, maxWidth: "100%" }}
              style={{ width: "100%", maxWidth: "100%", boxSizing: "border-box",
                ...(renderSections ? { height: 34, fontSize: 12.5, padding: "0 12px", justifyContent: "space-between", textAlign: "left", ...fieldFill(isDark) } : null) }}
            />
            {model_help && <PanelHelp label={t("agents.inspector.model")}>{model_help}</PanelHelp>}
          </div>
        )}
        {options.length === 0 && !kernel && <span style={CAPTION}>{model_help}</span>}

        {!cliActive && pending_model !== null && (
          <span data-testid="kernel-pending-model" style={CAPTION}>
            {t("agents.execution.kernel.previous_model", { model: pending_model })}
          </span>
        )}

        {catalog.failure === "unreachable" && (
          <span data-testid="kernel-catalog-unavailable" style={CAPTION}>
            {t("agents.execution.kernel.catalog_unreachable")}
          </span>
        )}

        {catalog.failure === "unreadable" && (
          <span data-testid="kernel-catalog-unreadable" style={CAPTION}>
            {t("agents.execution.kernel.catalog_unreadable")}
          </span>
        )}

        {!catalog.reading && catalog.failure === null && options.length === 0 && (
          <span data-testid="kernel-catalog-empty" style={CAPTION}>
            {t(catalog.profiles.length > 0 ? "model_providers.no_models_found" : "agents.execution.kernel.catalog_empty")}
          </span>
        )}

        {reasons_up_front && (
          <span data-testid="kernel-catalog-reasons" style={CAPTION}>{reasons}</span>
        )}
      </div>
  );

  const prompt_section = (
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {!renderSections && <span style={SECTION_LABEL}>{t("agents.execution.agent.prompt")}</span>}
        <TextField
          aria_label={t("agents.execution.agent.prompt")}
          value={prompt_text}
          set_value={store_prompt}
          placeholder={t("agents.execution.kernel.prompt_placeholder")}
          min_rows={3}
          max_display_rows={12}
          style={{ fontSize: 12.5, lineHeight: 1.55, ...(renderSections ? textFieldFill(isDark) : { borderRadius: REGION_RADIUS }) }}
        />
        {kernel && unbound.length > 0 && (
          <span data-testid="kernel-prompt-unbound" style={refused_style(isDark)}>
            {t("agents.execution.kernel.unbound_prompt", { tokens: unbound.map((name) => `{{#input.${name}#}}`).join(t("agents.schema.fields.list_separator")) })}
          </span>
        )}
      </div>
  );

  const advanced_section = <>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <button
          type="button"
          data-testid="kernel-advanced-toggle"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((open) => !open)}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: renderSections ? 6 : 4,
            alignSelf: "flex-start",
            padding: 0,
            border: "none",
            background: "none",
            cursor: "pointer",
            ...SECTION_LABEL,
            /* Laid out by the panel, it reads as one of the panel's captions. */
            ...(renderSections ? { fontWeight: 400, letterSpacing: "1.5px", lineHeight: "18px",
              color: isDark ? "rgba(255,255,255,0.9)" : "rgba(0,0,0,0.9)", opacity: 0.4 } : null),
          }}
        >
          {!renderSections && <Icon
            src="arrow_down"
            color="#86868b"
            style={{
              width: 10,
              height: 10,
              transform: advancedOpen ? "none" : "rotate(-90deg)",
              transition: "transform 0.15s ease",
            }}
          />}
          {t("agents.execution.kernel.advanced")}
          {renderSections && <Icon src="arrow_down" color="#86868b" style={{ width: 11, height: 11, marginLeft: 2,
            transform: advancedOpen ? "rotate(180deg)" : "none", transition: "transform 0.2s cubic-bezier(0.32,0.72,0,1)" }} />}
        </button>

        {/* Collapsed is hidden, not unmounted: the counts hold text the
            document does not, and closing the fold must not throw it away. */}
        <div
          data-testid="kernel-advanced"
          style={{ display: advancedOpen ? "flex" : "none", flexDirection: "column", gap: renderSections ? 4 : 8 }}
        >
          {!renderSections && profile_facts}

          {reasons !== null && !reasons_up_front && (
            <span data-testid="kernel-catalog-reasons" style={CAPTION}>{reasons}</span>
          )}

          {!renderSections && prompt_help}

          {!kernel && pendingKernel && (
            <CountRow
              label={t("agents.execution.kernel.at_most")}
              stored={draft_iterations}
              caption={t("agents.execution.kernel.turns_before_pupu_stops_it")}
              onStore={(value) => onChange(with_node_kernel_draft(document, node.id, { ...pendingKernel, max_iterations: value }))}
              about={identity_of([revision, node.id, "draft_max_iterations"])}
              isDark={isDark}
              testId="kernel-draft-iterations"
              line={renderSections ? { label: t("agents.execution.kernel.label_turns") } : undefined}
            />
          )}

          {kernel && (
            <>
              <CountRow
                label={t("agents.execution.kernel.at_most")}
                stored={own(kernel, "max_iterations")}
                caption={t("agents.execution.kernel.turns_before_pupu_stops_it")}
                onStore={(value) => store({ ...kernel, max_iterations: value })}
                about={identity_of([revision, node.id, "max_iterations"])}
                isDark={isDark}
                testId="kernel-iterations"
                line={renderSections ? { label: t("agents.execution.kernel.label_turns") } : undefined}
              />

              <CountRow
                label={t("agents.execution.kernel.keep")}
                stored={own(kernel, "output_tokens")}
                ceiling={reservation_ceiling(stored_profile)}
                caption={t("agents.execution.kernel.reply_tokens_caption", { stored_profile: reservation_ceiling(
                  stored_profile,
                ) })}
                onStore={(value) => store({ ...kernel, output_tokens: value })}
                about={identity_of([revision, node.id, "output_tokens"])}
                isDark={isDark}
                testId="kernel-reservation"
                line={renderSections ? { label: t("agents.execution.kernel.label_reply_tokens"), hint: reservation_ceiling(stored_profile) === undefined ? null : `≤ ${reservation_ceiling(stored_profile)}` } : undefined}
              />

              {renderSections ? <>
                <div style={LINE}>
                  <span style={lineLabel(isDark)}>{t("agents.execution.kernel.label_history")}</span>
                  <span data-testid="kernel-history" style={{ display: "contents" }}>
                <Select
                  options={HISTORY_SCOPES.map((value) => ({
                    value,
                    label: t(`agents.execution.kernel.history_${value}`),
                  }))}
                  value={own(kernel, "history")}
                  set_value={(next) => store({ ...kernel, history: next })}
                  filterable={false}
                  style={{ ...select_style, fontSize: 12, paddingVertical: 5, paddingHorizontal: 8, width: 172, flexShrink: 0, ...fieldFill(isDark) }}
                />
                </span>
                </div>
                <div style={LINE}>
                  <span style={lineLabel(isDark)}>{t("agents.execution.kernel.label_overflow")}</span>
                  <span data-testid="kernel-overflow" style={{ display: "contents" }}>
                <Select
                  options={OVERFLOW_POLICIES.map((value) => ({
                    value,
                    label: t(`agents.execution.kernel.overflow_${value}`),
                  }))}
                  value={own(kernel, "overflow")}
                  set_value={(next) => store({ ...kernel, overflow: next })}
                  filterable={false}
                  style={{ ...select_style, fontSize: 12, paddingVertical: 5, paddingHorizontal: 8, width: 172, flexShrink: 0, ...fieldFill(isDark) }}
                />
                </span>
                </div>
              </> : <div style={ROW}>
                <span style={{ ...CAPTION, flexShrink: 0 }}>{t("agents.execution.kernel.it_sees")}</span>
                <span data-testid="kernel-history" style={{ display: "contents" }}>
                <Select
                  options={HISTORY_SCOPES.map((value) => ({
                    value,
                    label: t(`agents.execution.kernel.history_${value}`),
                  }))}
                  value={own(kernel, "history")}
                  set_value={(next) => store({ ...kernel, history: next })}
                  filterable={false}
                  style={{ ...select_style, width: 168, flexShrink: 0 }}
                />
                </span>
                <span style={{ ...CAPTION, flexShrink: 0 }}>{t("agents.execution.kernel.and_when_the_window_fills")}</span>
                <span data-testid="kernel-overflow" style={{ display: "contents" }}>
                <Select
                  options={OVERFLOW_POLICIES.map((value) => ({
                    value,
                    label: t(`agents.execution.kernel.overflow_${value}`),
                  }))}
                  value={own(kernel, "overflow")}
                  set_value={(next) => store({ ...kernel, overflow: next })}
                  filterable={false}
                  style={{ ...select_style, width: 168, flexShrink: 0 }}
                />
                </span>
              </div>}
            </>
          )}
        </div>
      </div>

      {problems.length > 0 && (
        <div
          data-testid="kernel-problems"
          style={{ display: "flex", flexDirection: "column", gap: 3 }}
        >
          {problems.map((item, index) => (
            <span key={`${item.code}:${item.where}:${index}`} style={refused_style(isDark)}>
              {`${item.where} — ${item.message}`}
            </span>
          ))}
        </div>
      )}
  </>;

  if (renderSections) {
    return renderSections({
      model: <div data-testid="skeleton-kernel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>{model_section}{advanced_section}</div>,
      /* The same two halves apart, for a layout that keeps the model on top
         and the rarely touched limits at the bottom. */
      modelPicker: model_section,
      advanced: advanced_section,
      prompt: prompt_section,
      promptHelp: prompt_help,
      modelSummary: cliActive ? (cliModelId || (cliChoice.engine === "codex" ? "Codex" : "Claude Code CLI")) : is_object(stored_profile) && typeof stored_profile.model === "string" ? stored_profile.model : "",
      promptSummary: prompt_text,
      modelProblems: problems,
      promptProblems: unbound.length > 0 ? [{ message: t("agents.execution.kernel.unbound_prompt", {
        tokens: unbound.map((name) => `{{#input.${name}#}}`).join(t("agents.schema.fields.list_separator")),
      }) }] : [],
    });
  }

  return (
    <div data-testid="skeleton-kernel" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={hairline} />
      {model_section}
      {prompt_section}
      {advanced_section}
      <div style={hairline} />
    </div>
  );
}

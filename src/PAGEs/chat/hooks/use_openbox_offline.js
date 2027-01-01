import { restoreVaultProjection } from "../../../SERVICEs/openbox_vault_projection";
import { isPupuCoreToolkit, isPupuCliToolkit } from "../../../COMPONENTs/chat-input/components/pupu_tool_capabilities";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readReasoningEffortPref, writeReasoningEffortPref } from "../../../SERVICEs/reasoning_effort_prefs";
import { secureRandomId } from "../../../SERVICEs/secure_random_id";
import { subscribeModelCatalogRefresh } from "../../../SERVICEs/model_catalog_refresh";

const validQuestion = q => q && typeof q === "object" && !Array.isArray(q)
  && Object.keys(q).sort().join(",") === "fields,id,message,revision,schema,session_id,tool_call_id"
  && q.schema === "openbox.question.v1" && [q.id,q.revision,q.session_id,q.message].every(x => typeof x === "string" && x.length <= 4096)
  && (q.tool_call_id === null || (typeof q.tool_call_id === "string" && new Blob([q.tool_call_id]).size <= 4096))
  && q.id && q.revision && Array.isArray(q.fields) && q.fields.length <= 32
  && new Blob([JSON.stringify(q)]).size <= 65536
  && new Set(q.fields.map(f => f?.key)).size === q.fields.length
  && q.fields.every(f => f && typeof f === "object" && !Array.isArray(f)
    && Object.keys(f).sort().join(",") === "custom_for,description,key,kind,options,required,title"
    && [f.key,f.title,f.description].every(x => typeof x === "string" && x.length <= 4096)
    && f.key.length > 0 && new Blob([f.key]).size <= 128 && ["single","multi","text"].includes(f.kind)
    && typeof f.required === "boolean" && (f.custom_for === null || typeof f.custom_for === "string")
    && Array.isArray(f.options) && f.options.length <= 30 && (f.kind !== "text" || f.options.length === 0) && f.options.every(o => o && typeof o === "object" && !Array.isArray(o)
      && Object.keys(o).sort().join(",") === "description,label,value" && [o.value,o.label,o.description].every(x => typeof x === "string" && x.length <= 4096)));
const validQuestionResponse = (q, response) => {
  if (!validQuestion(q) || !response || typeof response !== "object" || Array.isArray(response)
    || Object.keys(response).sort().join(",") !== "action,answers" || !["accept", "decline", "cancel"].includes(response.action)
    || !response.answers || typeof response.answers !== "object" || Array.isArray(response.answers)
    || new Blob([JSON.stringify(response.answers)]).size > 65536) return false;
  const entries = Object.entries(response.answers);
  if (response.action !== "accept") return entries.length === 0;
  if (entries.some(([key]) => !q.fields.some(field => field.key === key))) return false;
  return q.fields.every(field => {
    const value = response.answers[field.key];
    if (value === undefined) return !field.required;
    const bounded = item => typeof item === "string" && new Blob([item]).size <= 4096;
    const option = item => field.options.some(entry => entry.value === item);
    if (field.kind === "text") return bounded(value);
    if (field.kind === "single") return bounded(value) && option(value);
    return Array.isArray(value) && value.length <= 30 && new Set(value).size === value.length && value.every(item => bounded(item) && option(item));
  });
};
const validSkillBundle = value => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join(",") === "artifact_ref,body_sha256,bundle_digest,identity,inventory_revision,resources,scripts,skill_revision"
  && value.identity && typeof value.identity === "object" && !Array.isArray(value.identity)
  && Object.keys(value.identity).sort().join(",") === "name,source,source_id"
  && [value.identity.name,value.identity.source,value.identity.source_id].every(x => typeof x === "string" && x.length > 0)
  && /^sha256:[0-9a-f]{64}$/.test(value.inventory_revision) && /^sha256:[0-9a-f]{64}$/.test(value.skill_revision)
  && /^sha256:[0-9a-f]{64}$/.test(value.bundle_digest) && /^[0-9a-f]{64}$/.test(value.body_sha256)
  && Array.isArray(value.resources) && Array.isArray(value.scripts) && value.artifact_ref && typeof value.artifact_ref === "object";
const displayTool = (name, capabilities) => { const item = capabilities?.presentation?.find(entry => entry.name === name); return item ? `${item.server_name} · ${item.tool_name}` : ["mcp.openbox_offline.sha256_bytes", "openbox_offline: sha256_bytes"].includes(name) ? "SHA-256" : name; };
const validToolChoice = (choice) => choice && typeof choice === "object" && !Array.isArray(choice)
  && Object.keys(choice).sort().join(",") === "toolkit_ids,workspace_ids"
  && [choice.toolkit_ids, choice.workspace_ids].every(items => Array.isArray(items)
    && items.every(item => typeof item === "string" && item.length > 0)
    && new Set(items).size === items.length);
const validToolCapabilities = value => value && typeof value === "object" && !Array.isArray(value)
  && ["descriptor_digest,unsupported", "descriptor_digest,presentation,unsupported"].includes(Object.keys(value).sort().join(","))
  && /^[0-9a-f]{64}$/.test(value.descriptor_digest)
  && Array.isArray(value.unsupported) && value.unsupported.every(item => item && typeof item === "object" && !Array.isArray(item)
    && Object.keys(item).sort().join(",") === "reason,tool_name,toolkit_id"
    && [item.reason, item.tool_name, item.toolkit_id].every(field => typeof field === "string"))
  && (value.presentation === undefined || (Array.isArray(value.presentation) && value.presentation.length <= 128 && value.presentation.every(item => item && typeof item === 'object' && !Array.isArray(item) && Object.keys(item).sort().join(',') === 'name,server_name,tool_name,toolkit_id' && Object.values(item).every(field => typeof field === 'string' && field.length > 0 && field.length <= 512 && !Array.from(field).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127))) && new Set(value.presentation.map(item => item.name)).size === value.presentation.length));
const validReasoningOption = value => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join(",") === "current_value,id,options"
  && typeof value.id === "string" && value.id.length > 0 && typeof value.current_value === "string"
  && Array.isArray(value.options) && value.options.length > 0
  && value.options.every(item => item && typeof item === "object" && !Array.isArray(item)
    && Object.keys(item).sort().join(",") === "name,value" && typeof item.value === "string" && item.value.length > 0 && typeof item.name === "string")
  && new Set(value.options.map(item => item.value)).size === value.options.length
  && value.options.some(item => item.value === value.current_value);
const effortPrefKey = (engine, model) => `openbox-model:${engine}:${encodeURIComponent(model)}`;
const engineName = (engine) => engine === "claude" ? "Claude Code CLI" : "Codex";
const boundedRequest = (request) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("Offline request timed out")), 15000);
  Promise.resolve(request).then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
});

const toMessage = (event, role, text) => ({ id: event.event_id, role, content: text, createdAt: 0,
  ...(Array.isArray(event.payload?.attachments) ? { attachments: event.payload.attachments.map(item => ({ id:item.id, name:item.name, mimeType:item.mime_type, size:item.size, kind:"file", source:"local", sha256:item.sha256, artifactRef:item.artifact_ref, operationId:event.attempt?.attempt_id })) } : {}),
});

// The journal is authoritative; local chat storage only makes the chat discoverable.
export function useOpenboxOffline({ chatId, input, setInput, setMessages, setChatMessages, markChatStarted, ready, selectedModelId, selectedToolkits = [], selectedWorkspaceIds = [], draftAttachments = [], setDraftAttachments, attachmentApi, gateOutgoingText }) {
  const [available, setAvailable] = useState(false);
  const [managed, setManaged] = useState(false);
  const [official, setOfficial] = useState(false);
  const [engines, setEngines] = useState([]);
  const engineStatusRef = useRef(null);
  engineStatusRef.current = { managed, official, engines };
  const [toolOptions, setToolOptions] = useState([]);
  const [pupuTools, setPupuTools] = useState(false);
  const [pupuToolsMultiturn, setPupuToolsMultiturn] = useState(false);
  const [pupuToolEffects, setPupuToolEffects] = useState(false);
  const [pupuToolsCancel, setPupuToolsCancel] = useState(false);
  const pupuToolsCancelRef = useRef(false);
  pupuToolsCancelRef.current = pupuToolsCancel;
  const [skillEnabled, setSkillEnabled] = useState(false);
  const [skills, setSkills] = useState([]);
  const [skillSelection, setSkillSelection] = useState(null);
  const [boundSkill, setBoundSkill] = useState(null);
  const [skillBusy, setSkillBusy] = useState(false);
  const [skillError, setSkillError] = useState("");
  const skillGeneration = useRef(0);
  const [toolBinding, setToolBinding] = useState(null);
  const [toolCapabilities, setToolCapabilities] = useState(null);
  const selectedEngine = selectedModelId === "openbox:codex" ? "codex" : selectedModelId === "openbox:claude" ? "claude" : null;
  const enabled = Boolean(selectedEngine) || (!managed && available);
  const [inspection, setInspection] = useState(null);
  const [modelsByEngine, setModelsByEngine] = useState({});
  const [inspecting, setInspecting] = useState(false);
  const [nativeModel, setNativeModelState] = useState("");
  const [reasoningOption, setReasoningOption] = useState(null);
  const [reasoningEffort, setReasoningEffort] = useState(null);
  const [effortLoading, setEffortLoading] = useState(false);
  const [effortModel, setEffortModel] = useState(null);
  const effortGeneration = useRef(0);
  const restoredEffort = useRef(null);
  const explicitModelSelection = useRef(false);
  const setNativeModel = useCallback(model => {
    effortGeneration.current += 1;
    restoredEffort.current = null;
    explicitModelSelection.current = Boolean(model);
    setReasoningOption(null); setReasoningEffort(null); setEffortModel(null); setEffortLoading(Boolean(model));
    setNativeModelState(model);
  }, []);
  const [checking, setChecking] = useState(true);
  const [engine, setEngine] = useState(null);
  const [historyReady, setHistoryReady] = useState(false);
  const [runningByChat, setRunningByChat] = useState({});
  const running = runningByChat[chatId] === true;
  const setRunning = useCallback(value => setRunningByChat(previous => ({ ...previous, [chatId]: value })), [chatId]);
  const [installing, setInstalling] = useState(false);
  const [pending, setPending] = useState({});
  const [uncertainByChat, setUncertainByChat] = useState({});
  const uncertain = uncertainByChat[chatId] === true;
  const setUncertain = useCallback(value => setUncertainByChat(previous => ({ ...previous, [chatId]: value })), [chatId]);
  const [errorByChat, setErrorByChat] = useState({});
  const error = errorByChat[chatId] || "";
  const setError = useCallback(value => setErrorByChat(previous => ({ ...previous, [chatId]: typeof value === "function" ? value(previous[chatId] || "") : value })), [chatId]);
  const activeRef = useRef(chatId);
  const inputRef = useRef(input);
  inputRef.current = input;
  const projectionScopes = useRef(new Map());
  const route = enabled ? selectedEngine || "legacy-cli" : null;
  if (projectionScopes.current.get(chatId)?.route !== route) {
    projectionScopes.current.set(chatId, { route });
  }
  const selectedEngineRef = useRef(selectedEngine);
  selectedEngineRef.current = selectedEngine;
  const runRef = useRef(null);
  const attemptRef = useRef(null);
  const attemptsRef = useRef(new Map());
  const monitoringRef = useRef(new Set());
  const submittedRef = useRef(new Set());
  const gatePendingRef = useRef(false);
  const fenceRef = useRef(0);
  const inspectGeneration = useRef(0);
  const statusGeneration = useRef(0);
  const catalogGenerations = useRef({});
  const inspectionRequests = useRef(new Map());
  const pendingNativeSelection = useRef(null);
  if (activeRef.current !== chatId) fenceRef.current += 1;
  activeRef.current = chatId;
  const bridge = window.openboxOfflineAPI;
  const readInspection = useCallback((id, model) => {
    const key = JSON.stringify([id, model || null]);
    if (inspectionRequests.current.has(key)) return inspectionRequests.current.get(key);
    const request = Promise.resolve().then(() => model ? bridge.inspect(id, model) : bridge.inspect(id));
    inspectionRequests.current.set(key, request);
    const clear = () => { if (inspectionRequests.current.get(key) === request) inspectionRequests.current.delete(key); };
    request.then(clear, clear);
    return request;
  }, [bridge]);

  const adoptStatus = useCallback(value => {
    if (!value || typeof value.enabled !== "boolean") throw new Error("Offline status unavailable");
    const isManaged = Array.isArray(value.engines);
    if (value.enabled && !isManaged && !["codex", "claude"].includes(value.engine)) throw new Error("Invalid offline engine");
    setOfficial(value.service === "official");
    setPupuTools(value.pupu_tools === true);
    setPupuToolsMultiturn(value.pupu_tools === true && value.pupu_tools_multiturn === true);
    setPupuToolEffects(value.pupu_tools === true && value.pupu_tool_execution === 2);
    setPupuToolsCancel(value.pupu_tools === true && value.pupu_tools_cancel === 1);
    setSkillEnabled(value.skill_enabled === true);
    setToolOptions(Array.isArray(value.tool_options) && value.tool_options.some(item => item?.id === "sha256_bytes" && item?.name === "SHA-256") ? [{ value: "sha256_bytes", label: "SHA-256" }] : []);
    setAvailable(value.enabled);
    setManaged(isManaged);
    const fixture = value.fixture_engines;
    const fixtureValid = value.enabled === true && value.service === undefined && value.pupu_tools === true && fixture &&
      typeof fixture === "object" && !Array.isArray(fixture) &&
      Object.keys(fixture).sort().join(",") === "ids,schema" && fixture.schema === "openbox.fixture-engines.v1" &&
      Array.isArray(fixture.ids) && fixture.ids.every(id => ["codex", "claude"].includes(id)) &&
      new Set(fixture.ids).size === fixture.ids.length;
    setEngines(isManaged ? value.engines.filter(item => ["claude", "codex"].includes(item.id)).map(item => ({
      ...item, fixture: Boolean(fixtureValid && item.installed === true && fixture.ids.includes(item.id)),
    })) : []);
    setEngine(value.engine || null);
    setChecking(false);
  }, []);
  useEffect(() => {
    let live = true;
    const target = activeRef.current;
    const generation = ++statusGeneration.current;
    if (!bridge) { setChecking(false); return () => { live = false; }; }
    const delays = [250, 500, 1000, 2000, 4000];
    let timer;
    const read = async (attempt = 0) => {
      try {
        const value = await bridge.status();
        if (!live || generation !== statusGeneration.current) return;
        adoptStatus(value);
        const incomplete = !value.enabled || (Array.isArray(value.engines) && !value.engines.some(item => item?.installed === true))
          || (value.pupu_tools === true && value.pupu_tool_execution !== 2);
        if (ready && incomplete && attempt < delays.length) timer = setTimeout(() => read(attempt + 1), delays[attempt]);
      } catch (_) {
        if (!live || generation !== statusGeneration.current) return;
        if (ready && attempt < delays.length) timer = setTimeout(() => read(attempt + 1), delays[attempt]);
        else { setErrorByChat(previous => ({ ...previous, [target]: "Engine status unavailable" })); setChecking(false); }
      }
    };
    void read();
    return () => { live = false; clearTimeout(timer); };
  }, [bridge, adoptStatus, ready]);
  const refreshInspection = useCallback(async () => {
    if (!official || !selectedEngine || !bridge?.inspect) return;
    const generation = ++inspectGeneration.current;
    const catalogGeneration = catalogGenerations.current[selectedEngine] = (catalogGenerations.current[selectedEngine] || 0) + 1;
    setInspecting(true);
    try {
      const value = await readInspection(selectedEngine);
      if (catalogGenerations.current[selectedEngine] === catalogGeneration) {
        setModelsByEngine(previous => ({ ...previous, [selectedEngine]: value.auth === "authenticated" && value.metadata_status === "available" && Array.isArray(value.model_options) ? value.model_options : [] }));
      }
      if (generation === inspectGeneration.current) {
        setInspection({ ...value, engine: selectedEngine });
      }
    } catch (_error) {
      if (generation === inspectGeneration.current) setInspection({ engine: selectedEngine, auth: "unknown", metadata_status: "unavailable" });
    } finally { if (generation === inspectGeneration.current) setInspecting(false); }
  }, [bridge, official, selectedEngine, readInspection]);
  const installedEngineIds = engines.filter(item => item.installed === true).map(item => item.id).sort().join(",");
  useEffect(() => {
    if (!official || !bridge?.inspect) return undefined;
    const catalog = catalogGenerations.current;
    const installed = installedEngineIds ? installedEngineIds.split(",") : [];
    setModelsByEngine(previous => Object.fromEntries(installed.map(id => [id, previous[id] || []])));
    const generations = {};
    for (const id of installed) {
      if (id === selectedEngineRef.current) continue;
      const generation = catalog[id] = (catalog[id] || 0) + 1;
      generations[id] = generation;
      readInspection(id).then(value => {
        if (catalog[id] === generation) setModelsByEngine(previous => ({ ...previous, [id]: value.auth === "authenticated" && value.metadata_status === "available" && Array.isArray(value.model_options) ? value.model_options : [] }));
      }).catch(() => {
        if (catalog[id] === generation) setModelsByEngine(previous => ({ ...previous, [id]: [] }));
      });
    }
    return () => { for (const [id, generation] of Object.entries(generations)) if (catalog[id] === generation) catalog[id] += 1; };
  }, [official, bridge, installedEngineIds, readInspection]);
  useEffect(() => {
    setInspection(null);
    const pending = pendingNativeSelection.current;
    setNativeModel(pending?.engine === selectedEngine ? pending.model : "");
    pendingNativeSelection.current = null;
    if (official && selectedEngine) refreshInspection();
    return () => { inspectGeneration.current += 1; };
  }, [official, selectedEngine, chatId, refreshInspection, setNativeModel]);
  useEffect(() => subscribeModelCatalogRefresh(payload => {
    if (payload?.source !== "cli" || !["codex", "claude"].includes(payload.engine) || !bridge) return;
    const generation = ++statusGeneration.current;
    Promise.resolve(bridge.status()).then(value => {
      if (generation === statusGeneration.current) adoptStatus(value);
    }).catch(() => { if (generation === statusGeneration.current) { setError("Engine status unavailable"); setChecking(false); } });
    if (payload.metadata) {
      catalogGenerations.current[payload.engine] = (catalogGenerations.current[payload.engine] || 0) + 1;
      const value = payload.metadata;
      setModelsByEngine(previous => ({ ...previous, [payload.engine]: value.auth === "authenticated" && value.metadata_status === "available" && Array.isArray(value.model_options) ? value.model_options : [] }));
    }
    if (payload.engine !== selectedEngine) return;
    if (payload.metadata) {
      inspectGeneration.current += 1;
      setInspecting(false);
      setInspection({ ...payload.metadata, engine: selectedEngine });
    } else {
      refreshInspection();
    }
  }), [bridge, selectedEngine, refreshInspection, adoptStatus, setError]);
  const selectNativeModel = useCallback((id, model) => {
    if (!["codex", "claude"].includes(id) || typeof model !== "string") return;
    if (selectedEngineRef.current === id) setNativeModel(model);
    else pendingNativeSelection.current = { engine: id, model };
  }, [setNativeModel]);
  useEffect(() => {
    if (!official || !selectedEngine || inspection?.engine !== selectedEngine || inspection.auth !== "authenticated") return undefined;
    const generation = ++effortGeneration.current;
    const requested = nativeModel || undefined;
    setReasoningOption(null); setReasoningEffort(null); setEffortModel(null); setEffortLoading(true);
    readInspection(selectedEngine, requested).then(value => {
      if (generation !== effortGeneration.current) return;
      const model = value?.inspected_model;
      if (typeof model !== "string" || !model || (requested && model !== requested)) return;
      setEffortModel(model);
      const option = value.reasoning_option;
      if (!validReasoningOption(option)) return;
      setReasoningOption(option);
      const restored = restoredEffort.current;
      const pref = readReasoningEffortPref(effortPrefKey(selectedEngine, model));
      const selected = restored?.chatId === chatId && restored.model === model ? restored.value
        : explicitModelSelection.current && option.options.some(item => item.value === pref) ? pref : null;
      setReasoningEffort(selected);
    }).catch(() => {}).finally(() => { if (generation === effortGeneration.current) setEffortLoading(false); });
    return () => { effortGeneration.current += 1; };
  }, [official, selectedEngine, nativeModel, inspection, chatId, readInspection]);
  const selectReasoningEffort = useCallback(value => {
    if (!nativeModel || !reasoningOption?.options.some(item => item.value === value)) return;
    restoredEffort.current = { chatId, model: effortModel, value };
    setError("");
    setReasoningEffort(value);
    // The shared preference service lowercases values. Store only if lossless.
    if (effortModel && value === value.trim().toLowerCase()) writeReasoningEffortPref(effortPrefKey(selectedEngine, effortModel), value);
  }, [nativeModel, reasoningOption, effortModel, selectedEngine, chatId, setError]);
  const engineInstalled = engines.some(item => item.id === selectedEngine && item.installed === true);
  const requiresNewChat = toolBinding?.chatId === chatId && Boolean((official && toolBinding.toolId) || ((official || pupuTools) && !pupuToolsMultiturn && toolBinding.toolkitIds?.length));
  const nativeModelValid = !nativeModel || (inspection?.metadata_status === "available" && Array.isArray(inspection.model_options) && inspection.model_options.some(item => item.id === nativeModel));
  const restoredForModel = restoredEffort.current?.chatId === chatId && (!nativeModel || restoredEffort.current.model === nativeModel);
  const reasoningValid = !restoredForModel || (effortModel === restoredEffort.current.model && reasoningOption && reasoningOption.options.some(item => item.value === restoredEffort.current.value));
  useEffect(() => {
    const message = "The saved reasoning effort is unavailable for this model. Select an available effort before sending.";
    if (official && restoredForModel && !effortLoading && !reasoningValid) setError(message);
    else if (reasoningValid) setError(previous => previous === message ? "" : previous);
  }, [official, restoredForModel, effortLoading, reasoningValid, setError]);
  const officialReady = !official || (!effortLoading && reasoningValid && engineInstalled && inspection?.engine === selectedEngine && inspection.auth === "authenticated" && !inspecting && nativeModelValid);
  const install = useCallback(async () => {
    if (!selectedEngine || !bridge?.install) return;
    setInstalling(true);
    try {
      await bridge.install(selectedEngine);
      setEngines(previous => previous.map(item => item.id === selectedEngine ? { ...item, installed: true } : item));
      if (selectedEngineRef.current === selectedEngine) await refreshInspection();
    } catch (_error) { if (selectedEngineRef.current === selectedEngine) setError("Engine installation failed. Please try again."); }
    finally { setInstalling(false); }
  }, [bridge, selectedEngine, refreshInspection, setError]);
  const connect = useCallback(async () => {
    if (!selectedEngine || !bridge?.connect) return;
    try { await bridge.connect(selectedEngine); }
    catch (_error) { setError("Sign-in could not be started. Please try again."); }
  }, [bridge, selectedEngine, setError]);
  const skillWorkspaceIdsKey = JSON.stringify(toolBinding?.chatId === chatId && toolBinding.workspaceIds ? toolBinding.workspaceIds : selectedWorkspaceIds);
  const skillToolkitIdsKey = JSON.stringify(toolBinding?.chatId === chatId && toolBinding.toolkitIds ? toolBinding.toolkitIds : selectedToolkits.filter(isPupuCoreToolkit));
  const refreshSkills = useCallback(async () => {
    if (!skillEnabled || !enabled || !chatId || !ready) return;
    const generation = ++skillGeneration.current;
    setSkills([]); setSkillSelection(null); setSkillBusy(true); setSkillError("");
    try {
      if (!bridge?.skillInventory) throw new Error("Skill inventory unavailable");
      const inventory = await bridge.skillInventory({ workspace_ids:JSON.parse(skillWorkspaceIdsKey), toolkit_ids:JSON.parse(skillToolkitIdsKey) });
      const keys = value => value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value).sort().join(",") : "";
      if (keys(inventory) !== "diagnostics,revision,schema,skills" || inventory.schema !== "pupu.skill_inventory.v1" || !/^sha256:[0-9a-f]{64}$/.test(inventory.revision) || !Array.isArray(inventory.skills) || !Array.isArray(inventory.diagnostics)) throw new Error("Invalid skill inventory");
      const validEntry = item => keys(item) === "aliases,description,id,model_invocable,name,reserved,source,source_id,user_invocable" && [item.id, item.name, item.description, item.source, item.source_id].every(value => typeof value === "string") && item.name.length > 0 && Array.isArray(item.aliases) && item.aliases.every(alias => typeof alias === "string") && [item.model_invocable, item.user_invocable, item.reserved].every(value => typeof value === "boolean");
      const validDiagnostic = item => keys(item) === "kind,message,name,source,source_id" && Object.values(item).every(value => typeof value === "string");
      if (!inventory.skills.every(validEntry) || !inventory.diagnostics.every(validDiagnostic)) throw new Error("Invalid skill inventory");
      const eligible = inventory.skills.filter(item => ["skillpack", "project-agents", "project-unchain"].includes(item.source) && item.user_invocable && !item.reserved)
        .map(item => ({ key: JSON.stringify([item.source, item.source_id, item.name]), identity: { source: item.source, source_id: item.source_id, name: item.name }, inventory_revision: inventory.revision }));
      if (new Set(eligible.map(item => item.key)).size !== eligible.length) throw new Error("Duplicate skill identity");
      if (generation === skillGeneration.current) setSkills(eligible);
    } catch (_error) { if (generation === skillGeneration.current) setSkillError("Could not load read-only skills. Refresh and try again."); }
    finally { if (generation === skillGeneration.current) setSkillBusy(false); }
  }, [skillEnabled, enabled, chatId, ready, bridge, skillWorkspaceIdsKey, skillToolkitIdsKey]);
  useEffect(() => {
    setSkills([]); setSkillSelection(null); setSkillError(""); setSkillBusy(false);
    if (skillEnabled && enabled && chatId) refreshSkills();
    return () => { skillGeneration.current += 1; };
  }, [skillEnabled, enabled, chatId, selectedEngine, refreshSkills]);
  const chooseSkill = useCallback(async (key) => {
    const generation = ++skillGeneration.current;
    setSkillSelection(null); setSkillError("");
    if (!key) { setSkillBusy(false); return; }
    const selected = skills.find(item => item.key === key);
    if (!selected || !bridge?.skillPreview) { setSkillBusy(false); setSkillError("Skill is unavailable. Refresh and try again."); return; }
    setSkillBusy(true);
    try {
      const value = await bridge.skillPreview({ identity: selected.identity, inventory_revision: selected.inventory_revision,
        workspace_ids:JSON.parse(skillWorkspaceIdsKey), toolkit_ids:JSON.parse(skillToolkitIdsKey) });
      const exactKeys = value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join(",") === "bundle_digest,identity,inventory_revision,skill_revision";
      const identity = value?.identity;
      if (!exactKeys || !identity || Object.keys(identity).sort().join(",") !== "name,source,source_id" || identity.source !== selected.identity.source || identity.source_id !== selected.identity.source_id || identity.name !== selected.identity.name || value.inventory_revision !== selected.inventory_revision || !/^sha256:[0-9a-f]{64}$/.test(value.skill_revision) || !/^sha256:[0-9a-f]{64}$/.test(value.bundle_digest)) throw new Error("Invalid skill preview");
      if (generation === skillGeneration.current) setSkillSelection({ key, chatId, choice: { identity: selected.identity, inventory_revision: value.inventory_revision, skill_revision: value.skill_revision, bundle_digest:value.bundle_digest } });
    } catch (_error) { if (generation === skillGeneration.current) setSkillError("Skill changed or is unavailable. Refresh and try again."); }
    finally { if (generation === skillGeneration.current) setSkillBusy(false); }
  }, [skills, bridge, chatId, skillWorkspaceIdsKey, skillToolkitIdsKey]);
  const load = useCallback(async (target, unknownRun = null) => {
    const scope = projectionScopes.current.get(target);
    const page = await bridge.history({ chatId: target });
    if (page?.schema !== "openbox.history.page.v1" || page.chat_id !== target || !Array.isArray(page.events)) throw new Error("Invalid offline history");
    if (!scope || scope.route !== route || projectionScopes.current.get(target) !== scope) return page.events;
    const verifiedResources = new Map();
    await Promise.all(page.events.map(async event => {
      const receipt = event.event_type === "openbox.tool.result" && event.payload?.receipt;
      const value = receipt?.result;
      if (receipt?.schema !== "openbox.tool.receipt.v1" || receipt.tool_name !== "skill_resource_read" || receipt.status !== "completed"
        || !value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join(",") !== "content_base64,path,sha256,size"
        || typeof value.path !== "string" || typeof value.content_base64 !== "string" || !Number.isSafeInteger(value.size) || value.size < 0
        || typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256) || !window.crypto?.subtle) return;
      try {
        const raw = atob(value.content_base64);
        if (btoa(raw) !== value.content_base64 || raw.length !== value.size) return;
        const bytes = Uint8Array.from(raw, char => char.charCodeAt(0));
        const hash = Array.from(new Uint8Array(await window.crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
        if (hash !== value.sha256) return;
        const content = new TextDecoder("utf-8", { fatal:true }).decode(bytes);
        if (!content.includes("\0")) verifiedResources.set(receipt, { path:value.path, content });
      } catch (_) { /* Keep the original receipt projection when verification is unavailable. */ }
    }));
    const verifiedVaultArguments = new WeakMap();
    await Promise.all(page.events.filter(event => event.event_type === "openbox.tool.call" && event.payload?.vault_arguments).map(async event => {
      try {
        const value = restoreVaultProjection(event.payload.vault_arguments);
        const receipt = page.events.find(row => row.attempt?.attempt_id === event.attempt?.attempt_id && row.event_type === "openbox.tool.result" && row.payload?.call_id === event.payload.call_id)?.payload?.receipt;
        if (!receipt || !window.crypto?.subtle) return;
        const bytes = new TextEncoder().encode(JSON.stringify(value));
        const hash = Array.from(new Uint8Array(await window.crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
        if (hash === receipt.arguments_sha256) verifiedVaultArguments.set(event.payload, value);
      } catch (_) { /* Invalid or unverifiable projections remain unavailable. */ }
    }));
    if (projectionScopes.current.get(target) !== scope) return page.events;
    const framesFor = (run) => {
      const events = page.events.filter(event => event.attempt?.attempt_id === run);
      const capabilities = events.find(event => event.event_type === 'host.started')?.payload?.tool_capabilities;
      const frames = [];
      const calls = events.filter(event => event.event_type === "openbox.tool.call");
      const emittedCalls = new Set();
      const emittedQuestions = new Set();
      let approvalIndex = 0;
      const receiptPayload = (callId, receipt) => {
        if (receipt?.schema !== "openbox.tool.receipt.v1") return { call_id:callId, result:receipt };
        let result = verifiedResources.get(receipt) || receipt.result;
        if (["failed", "unknown"].includes(receipt.status)) {
          result = result && typeof result === "object" && !Array.isArray(result)
            ? { ...result, status:receipt.status } : { content:result, status:receipt.status };
        }
        return { call_id:callId, result, openbox_receipt:receipt };
      };
      const visibleArguments = item => {
        if (!item.vault_arguments) return item.arguments;
        return verifiedVaultArguments.get(item) || { status: "Vault arguments unavailable" };
      };
      const emitCall = call => {
        if (!call?.call_id || emittedCalls.has(call.call_id)) return;
        emittedCalls.add(call.call_id);
        frames.push({ seq:frames.length + 1, type:"tool_call", payload:{ call_id:call.call_id, tool_name:displayTool(call.tool,capabilities), arguments:visibleArguments(call) } });
        const result = events.find(item => item.event_type === "openbox.tool.result" && item.payload?.call_id === call.call_id);
        if (result) frames.push({ seq:frames.length + 1, type:"tool_result", payload:receiptPayload(call.call_id, result.payload.receipt) });
      };
      // Journal order is the authority for the first observed interaction.
      // An approval can precede the corresponding final tool-call receipt.
      for (const event of events) {
        if (event.event_type === "openbox.tool.call") { emitCall(event.payload); continue; }
        if (event.event_type === "tool.approval") {
          const index = approvalIndex++, approval = event.payload;
          const linked = calls.find(item => item.payload?.approval_id === approval.id || (approval.call_id && item.payload?.call_id === approval.call_id));
          if (linked) { emitCall(linked.payload); continue; }
          const callId = approval.call_id || approval.id;
          if (!callId || emittedCalls.has(callId)) continue;
          emittedCalls.add(callId);
          frames.push({ seq:frames.length + 1, type:"tool_call", payload:{ call_id:callId, tool_name:displayTool(approval.tool,capabilities), arguments:visibleArguments(approval) } });
          const receipt = events.find(item => item.event_id === `ob-${run}.receipt${index}`);
          const decision = events.find(item => item.event_type === "tool.decision" && item.payload?.approval_id === approval.id);
          if (receipt) frames.push({ seq:frames.length + 1, type:"tool_result", payload:receiptPayload(callId, receipt.payload.receipt) });
          else if (decision?.payload?.decision === "deny") frames.push({ seq:frames.length + 1, type:"tool_result", payload:{ call_id:callId, result:{ content:"Denied by user" } } });
          continue;
        }
        if (event.event_type === "openbox.question") {
          const q = event.payload?.question;
          if (!validQuestion(q) || emittedQuestions.has(q.id)) continue;
          const response = events.find(item => item.event_type === "openbox.question.response" && item.payload?.question_id === q.id && item.payload?.revision === q.revision);
          if (!response) continue;
          emittedQuestions.add(q.id);
          const callId = q.tool_call_id || q.id;
          frames.push({ seq:frames.length + 1, type:"tool_call", payload:{ call_id:callId, tool_name:"Ask user", arguments:{ message:q.message, fields:q.fields } } });
          frames.push({ seq:frames.length + 1, type:"tool_result", payload:{ call_id:callId, result:response.payload.response } });
        }
      }
      return frames;
    };
    const messages = page.events.flatMap(event => {
      if (event.event_type === "user.message") {
        const user = toMessage(event, "user", event.payload.text);
        if (Array.isArray(user.attachments)) user.attachments = user.attachments.map(item => ({...item,chatId:target}));
        if (unknownRun && event.attempt?.attempt_id === unknownRun) return [user, { id: `ob-${unknownRun}.unknown`, role: "assistant", content: "The run outcome is unknown.", status: "done", createdAt: 0, traceFrames: framesFor(unknownRun) }];
        return [user];
      }
      if (event.event_type === "assistant.message" || event.event_type === "openbox.run.failed") {
        const text = event.event_type === "assistant.message" ? event.payload.text : `Run failed: ${event.payload.error}`;
        return [{ ...toMessage(event, "assistant", text), status: "done", traceFrames: framesFor(event.attempt?.attempt_id) }];
      }
      return [];
    });
    setChatMessages(target, messages, { source: "chat-page" });
    if (activeRef.current === target) setMessages(messages);
    return page.events;
  }, [bridge, route, setMessages, setChatMessages]);
  const append = useCallback((target, run, type, payload, suffix) => bridge.history({
    chatId: target,
    event: { schema: "openbox.history.append.v1", event_id: `ob-${run}.${suffix}`, operation_id: run,
      event_type: type, attempt_id: run, payload },
  }), [bridge]);
  const recordNotDispatched = useCallback(async (target, run) => {
    const attempt = attemptsRef.current.get(run);
    if (attempt?.notDispatchedPromise) return attempt.notDispatchedPromise;
    const work = (async () => {
      const failure = "The model request was not sent.";
      await append(target, run, "openbox.run.failed", { error: failure }, "failed");
      await load(target);
      if (attempt) { attempt.notDispatched = true; attempt.postStopPoll = false; attempt.reconcilePending = false; }
      setUncertain(false);
      if (activeRef.current === target) setError(failure);
    })();
    if (attempt) attempt.notDispatchedPromise = work;
    try { return await work; }
    finally { if (attempt) attempt.notDispatchedPromise = null; }
  }, [append, load, setUncertain, setError]);
  const monitor = useCallback(async (target, run, attemptEngine, recordedDecisions = [], attemptTool = undefined, attemptChoice = undefined, attemptCapabilities = undefined, attemptModel = undefined, attemptEffort = undefined, attemptEffective = undefined, attemptSkill = undefined, attemptSkillBundle = undefined) => {
    if (monitoringRef.current.has(run)) { if (activeRef.current === target) runRef.current = { target, run, engine: attemptEngine }; return; }
    monitoringRef.current.add(run);
    if (activeRef.current === target) runRef.current = { target, run, engine: attemptEngine };
    const attempt = attemptsRef.current.get(run);
    if (attempt) attempt.monitorArgs = [target, run, attemptEngine, recordedDecisions, attemptTool, attemptChoice, attemptCapabilities, attemptModel, attemptEffort, attemptEffective, attemptSkill, attemptSkillBundle];
    setRunning(true);
    let pollDisconnected = false;
    try {
      for (;;) {
        let result;
        try { result = await boundedRequest(bridge.request("poll", { chat_id: target, run_id: run }, ...(attemptEngine ? [attemptEngine] : []))); }
        catch (error) {
          if (error?.code === "OPENBOX_RUN_NOT_DISPATCHED" || /(?:^|[\s:])OPENBOX_RUN_NOT_DISPATCHED(?:$|[\s])/.test(String(error?.message || ""))) {
            await recordNotDispatched(target, run);
            break;
          }
          pollDisconnected = true; throw error;
        }
        if (!result || !["running", "approval", "question", "completed", "failed", "unknown"].includes(result.state) || !Array.isArray(result.approval_history)) throw new Error("Invalid offline run snapshot");
        if (attempt?.cancelled && !["completed", "failed", "unknown"].includes(result.state)) { setUncertain(true); break; }
        if (!attempt?.cancelled) setUncertain(false);
        if (result.state === "unknown" && activeRef.current === target) {
          fenceRef.current += 1;
          if (runRef.current?.run === run) runRef.current = null;
          setPending({});
        }
        if (attemptEffort && result.effective_reasoning_effort != null && result.effective_reasoning_effort !== attemptEffort) throw new Error("Reasoning effort outcome is unknown");
        if (attemptEffort && attemptEffective !== attemptEffort) {
          if (result.effective_reasoning_effort !== attemptEffort) throw new Error("Reasoning effort outcome is unknown");
          attemptEffective = result.effective_reasoning_effort;
        }
        if (!attemptEffort && result.effective_reasoning_effort != null && !(attempt?.allowImplicitDefault && result.effective_reasoning_effort === "default")) throw new Error("Unexpected reasoning effort outcome");
        if (typeof result.thread_id === "string" && result.thread_id) {
          await append(target, run, "host.started", { run_id: run, thread_id: result.thread_id, ...(attemptEngine ? { engine: attemptEngine } : {}), ...(attemptTool !== undefined ? { tool_id: attemptTool } : {}), ...(attemptChoice ? { tool_choice: attemptChoice } : {}), ...(attemptSkill ? { skill_choice:attemptSkill } : {}), ...(attemptSkillBundle ? { skill_bundle:attemptSkillBundle } : {}), ...(attemptCapabilities ? { tool_capabilities: attemptCapabilities } : {}), ...(attemptModel ? { model_id: attemptModel } : {}), ...(attemptEffort ? { reasoning_effort: attemptEffort, effective_reasoning_effort: attemptEffective } : {}) }, "started");
          if (attemptChoice && activeRef.current === target) setToolBinding({ chatId: target, toolkitIds: attemptChoice.toolkit_ids, workspaceIds: attemptChoice.workspace_ids });
          if (attemptTool !== undefined && activeRef.current === target) setToolBinding({ chatId: target, toolId: attemptTool });
        }
        if (result.tool_history !== undefined && !Array.isArray(result.tool_history)) throw new Error("Invalid tool history");
        for (const [index, item] of (result.tool_history || []).entries()) {
          if (!item || typeof item.call_id !== "string" || typeof item.tool !== "string" || (!(item.arguments && typeof item.arguments === "object") && !(item.vault_arguments && typeof item.vault_arguments === "object")) || !item.receipt || typeof item.receipt !== "object") throw new Error("Invalid tool history item");
          const approval = result.approval_history.find(entry => entry.call_id === item.call_id);
          await append(target, run, "openbox.tool.call", { call_id: item.call_id, tool: item.tool, ...(item.vault_arguments ? { vault_arguments:item.vault_arguments } : { arguments:item.arguments }), ...(approval ? { approval_id: approval.id } : {}) }, `toolcall${index}`);
          await append(target, run, "openbox.tool.result", { call_id: item.call_id, receipt: item.receipt }, `toolresult${index}`);
        }
        for (const [index, item] of result.approval_history.entries()) {
          const suffix = `approval${index}`;
          await append(target, run, "tool.approval", { id: item.id, tool: item.tool, ...(item.vault_arguments ? { call_id:item.call_id, vault_arguments:item.vault_arguments } : { arguments:item.arguments }) }, suffix);
          if (item.decision) await append(target, run, "tool.decision", { approval_id: item.id, decision: item.decision }, `decision${index}`);
          if (item.receipt && !item.call_id) await append(target, run, "openbox.tool.result", { receipt: item.receipt }, `receipt${index}`);
        }
        if (result.question_history !== undefined && !Array.isArray(result.question_history)) throw new Error("Invalid question history");
        for (const [index, item] of (result.question_history || []).entries()) {
          if (!item || typeof item !== "object" || Object.keys(item).sort().join(",") !== "question,response" || !validQuestionResponse(item.question, item.response)) throw new Error("Invalid question response");
          await append(target, run, "openbox.question", { question: item.question }, `question${index}`);
          await append(target, run, "openbox.question.response", { question_id: item.question.id, revision: item.question.revision, response: item.response }, `questionresponse${index}`);
        }
        if (result.question && activeRef.current === target && !attempt?.cancelled && !submittedRef.current.has(`${run}:question:${result.question.id}`)) {
          const q = result.question;
          if (result.question_supported !== true || !validQuestion(q)) throw new Error("Invalid question");
          const index = (result.question_history || []).length;
          const fence = fenceRef.current;
          await append(target, run, "openbox.question", { question: q }, `question${index}`);
          if (fence !== fenceRef.current || activeRef.current !== target || runRef.current?.run !== run || attemptsRef.current.get(run)?.cancelled) {
            if (attempt?.cancelled) { setUncertain(true); break; }
            continue;
          }
          const placeholder = { id: `ob-${run}.pending`, role: "assistant", content: "Please answer the question.", status: "streaming", createdAt: Date.now() };
          setMessages(previous => previous.some(m => m.id === placeholder.id) ? previous : [...previous, placeholder]);
          setPending({ [q.id]: { confirmationId: q.id, callId: q.tool_call_id || q.id, toolName: "Ask user", toolkitId: "openbox.question", arguments: {}, interactType: "openbox_question", interactConfig: q, ownerMessageId: placeholder.id, question: q, index } });
        }
        if (result.state === "unknown") {
          await load(target, run);
          throw new Error(typeof result.error === "string" && result.error ? result.error : "Host cannot determine the run outcome");
        }
        if (result.approval && recordedDecisions.includes(result.approval.id)) {
          throw new Error("A recorded approval decision has no Host acknowledgement");
        }
        if (result.approval && !submittedRef.current.has(`${run}:${result.approval.id}`) && activeRef.current === target && !attempt?.cancelled) {
          const a = result.approval;
          const index = result.approval_history.length;
          const fence = fenceRef.current;
          await append(target, run, "tool.approval", { id: a.id, tool: a.tool, ...(a.vault_arguments ? { call_id:a.call_id, vault_arguments:a.vault_arguments } : { arguments:a.arguments }) }, `approval${index}`);
          if (fence !== fenceRef.current || activeRef.current !== target || runRef.current?.run !== run || attemptsRef.current.get(run)?.cancelled) {
            if (attempt?.cancelled) { setUncertain(true); break; }
            continue;
          }
          const placeholder = { id: `ob-${run}.pending`, role: "assistant", content: "Approve this tool request?", status: "streaming", createdAt: Date.now() };
          setMessages(previous => previous.some(m => m.id === placeholder.id) ? previous : [...previous, placeholder]);
          setPending({ [a.id]: { confirmationId: a.id, callId: a.id, toolName: displayTool(a.tool,attemptCapabilities), toolkitId: "openbox.offline", arguments: a.vault_arguments ? (a.vault_preview || { status:"Vault arguments unavailable" }) : a.arguments, interactType: a.interact_type || "confirmation", interactConfig: a.interact_config || {}, ownerMessageId: placeholder.id, requestedAt: Date.now(), index } });
        }
        if (result.state === "completed") {
          await append(target, run, "assistant.message", { text: result.text || "", run_id: run }, "assistant");
          await load(target);
          if (!attempt?.cancelled || attempt.cancelConfirmed) setUncertain(false);
          break;
        }
        if (result.state === "failed") {
          const failure = result.error === "OPENBOX_IMAGE_UNSUPPORTED" && result.no_request_sent === true
            ? "The selected model cannot accept images. No request was sent; remove the image or choose a supported model."
            : typeof result.error === "string" && result.error ? result.error : "Offline run failed";
          await append(target, run, "openbox.run.failed", { error: failure }, "failed");
          await load(target);
          if (activeRef.current === target) setError(failure);
          if (!attempt?.cancelled || attempt.cancelConfirmed) setUncertain(false);
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    } catch (e) {
      if (attempt?.notDispatchedPromise) { try { await attempt.notDispatchedPromise; } catch (_) { /* retain Unknown */ } }
      if (!attempt?.notDispatched) { setUncertain(true); if (activeRef.current === target) setError("The run outcome is unknown. Check its status before sending again."); }
    }
    finally {
      monitoringRef.current.delete(run);
      const followup = Boolean(attempt?.postStopPoll && !attempt.notDispatched);
      if (attempt) {
        attempt.postStopPoll = false;
        attempt.reconcilePending = !attempt.notDispatched && (followup || pollDisconnected || (attempt.cancelled && !attempt.cancelConfirmed));
        if (!attempt.reconcilePending) {
          attemptsRef.current.delete(run);
          if (attemptRef.current === attempt) attemptRef.current = null;
        }
      }
      if (runRef.current?.run === run) runRef.current = null;
      if (activeRef.current === target) setPending({});
      setRunning(false);
      if (followup && attempt?.monitorArgs) void monitor(...attempt.monitorArgs);
    }
  }, [append, bridge, load, recordNotDispatched, setMessages, setRunning, setUncertain, setError]);
  useEffect(() => {
    if (!enabled || !available || !ready || !chatId) return undefined;
    let live = true;
    setHistoryReady(false);
    setToolBinding(null);
    setToolCapabilities(null);
    setBoundSkill(null);
    setError("");
    setPending({});
    load(chatId).then(events => {
      if (!live) return;
      const terminal = new Set(events.filter(event => ["assistant.message", "openbox.run.failed"].includes(event.event_type)).map(event => event.attempt?.attempt_id));
      const unfinished = events.filter(event => event.event_type === "user.message" && !terminal.has(event.attempt?.attempt_id));
      if (unfinished.length > 1) throw new Error("Multiple unfinished offline runs require reconciliation");
      const bindings = events.filter(event => ["user.message", "host.started"].includes(event.event_type));
      const recordedEngines = new Set(bindings.map(event => event.payload?.engine).filter(Boolean));
      if ([...recordedEngines].some(value => !["codex", "claude"].includes(value)) || recordedEngines.size > 1) throw new Error("Conflicting engine identities in chat history");
      if (managed && bindings.some(event => !event.payload?.engine)) throw new Error("This chat has no recoverable engine binding; its history remains available");
      if (managed && recordedEngines.size && !recordedEngines.has(selectedEngine)) throw new Error("This chat is bound to a different engine; start a new chat");
      const recentModelEvent = events.filter(event => event.event_type === "user.message" && typeof event.payload?.model_id === "string" && event.payload.model_id).at(-1);
      if (recentModelEvent) {
        const restoredModel = recentModelEvent.payload.model_id;
        const restoredValue = recentModelEvent.payload.reasoning_effort;
        if (restoredValue !== undefined && (typeof restoredValue !== "string" || !restoredValue)) throw new Error("Invalid saved reasoning effort");
        explicitModelSelection.current = false;
        setNativeModelState(restoredModel);
        restoredEffort.current = restoredValue ? { chatId, model: restoredModel, value: restoredValue } : null;
      }
      const choices = events.filter(event => event.event_type === "host.started" && Object.prototype.hasOwnProperty.call(event.payload || {}, "tool_choice")).map(event => event.payload.tool_choice);
      if (choices.some(choice => !validToolChoice(choice)) || new Set(choices.map(choice => JSON.stringify(choice))).size > 1) throw new Error("Conflicting tool selections in chat history");
      if (choices.length) setToolBinding({ chatId, toolkitIds: choices[0].toolkit_ids, workspaceIds: choices[0].workspace_ids });
      const savedSkillEvents = events.filter(event => event.event_type === "host.started" && event.payload?.skill_choice);
      if (savedSkillEvents.some(event => !validSkillBundle(event.payload.skill_bundle))) throw new Error("Invalid saved skill bundle");
      const savedSkills = savedSkillEvents.map(event => event.payload.skill_choice);
      if (new Set(savedSkills.map(item => JSON.stringify(item))).size > 1) throw new Error("Conflicting skill selections in chat history");
      if (savedSkills.length) setBoundSkill({ chatId, choice:savedSkills[0], key:JSON.stringify([savedSkills[0].identity.source,savedSkills[0].identity.source_id,savedSkills[0].identity.name]) });
      const capabilityEvents = events.filter(event => event.event_type === "host.started" && event.payload?.tool_capabilities !== undefined);
      if (capabilityEvents.some(event => !validToolCapabilities(event.payload.tool_capabilities))) throw new Error("Invalid tool capabilities in chat history");
      if (capabilityEvents.length) setToolCapabilities(capabilityEvents.at(-1).payload.tool_capabilities);
      const toolBindings = events.filter(event => event.event_type === "host.started" && Object.prototype.hasOwnProperty.call(event.payload || {}, "tool_id"));
      const values = new Set(toolBindings.map(event => event.payload.tool_id));
      if ([...values].some(value => value !== null && value !== "sha256_bytes") || values.size > 1) throw new Error("Conflicting tool identities in chat history");
      if (values.size) setToolBinding({ chatId, toolId: [...values][0] });
      else if (!choices.length && events.some(event => ["host.started", "assistant.message"].includes(event.event_type))) setToolBinding({ chatId, toolId: null });
      setHistoryReady(true);
      if (unfinished.length) {
        const run = unfinished[0].attempt?.attempt_id;
        if (typeof run !== "string" || !/^[a-f0-9]{32}$/.test(run)) throw new Error("Invalid unfinished run identity");
        const recorded = events.filter(event => event.event_type === "tool.decision" && event.attempt?.attempt_id === run)
          .map(event => event.payload?.approval_id);
        const attemptEngine = managed ? unfinished[0].payload.engine : null;
        const attemptTool = Object.prototype.hasOwnProperty.call(unfinished[0].payload, "tool_id") ? unfinished[0].payload.tool_id : undefined;
        const attemptChoice = unfinished[0].payload.tool_choice;
        if (attemptChoice !== undefined && !validToolChoice(attemptChoice)) throw new Error("Invalid tool selection in chat history");
        const startedEvent = events.find(event => event.event_type === "host.started" && event.attempt?.attempt_id === run);
        const preparedEvent = events.find(event => event.event_type === "openbox.skill.prepared" && event.attempt?.attempt_id === run);
        const restoredBundle = startedEvent?.payload.skill_bundle || preparedEvent?.payload.skill_bundle;
        const restoredChoice = startedEvent?.payload.skill_choice || unfinished[0].payload.skill_choice;
        if (restoredChoice && !validSkillBundle(restoredBundle)) throw new Error("Invalid prepared skill bundle");
        const prior = attemptsRef.current.get(run);
        const status = engineStatusRef.current;
        const allowImplicitDefault = status.managed && !status.official && attemptEngine === "claude" && status.engines.some(item => item.id === "claude" && item.fixture === true);
        attemptRef.current = prior || { target: chatId, run, engine: attemptEngine, cancelled: false, mainStarted: true, allowImplicitDefault,
          stoppable: Boolean(pupuToolsCancelRef.current && (attemptChoice?.toolkit_ids.length || restoredChoice)) };
        attemptsRef.current.set(run, attemptRef.current);
        monitor(chatId, run, attemptEngine, recorded, attemptTool, attemptChoice, startedEvent?.payload.tool_capabilities, unfinished[0].payload.model_id, unfinished[0].payload.reasoning_effort, startedEvent?.payload.effective_reasoning_effort, restoredChoice, restoredBundle);
      }
    }).catch(e => { if (live) { setUncertain(true); setError(e.message); } });
    return () => { live = false; };
  }, [enabled, available, ready, chatId, load, monitor, managed, selectedEngine, setError, setUncertain]);
  const send = useCallback(async () => {
    let text = input.trim() ? input : draftAttachments.length && attachmentApi?.createAttachmentPrompt ? attachmentApi.createAttachmentPrompt(draftAttachments) : "";
    if (!enabled || !ready || running || !historyReady || uncertain || !officialReady || requiresNewChat || (skillEnabled && skillBusy) || !text.trim()) return;
    if (typeof gateOutgoingText !== "function") { setError("Secret protection is unavailable. No request was sent."); return; }
    if (gatePendingRef.current) return;
    gatePendingRef.current = true;
    let gated;
    try { gated = await gateOutgoingText({ chatId, text }); }
    catch (_) { setError("Secret protection is unavailable. No request was sent."); return; }
    finally { gatePendingRef.current = false; }
    if (typeof gated !== "string" || activeRef.current !== chatId || inputRef.current !== input) return;
    text = gated;
    if (official && new Blob([text]).size > 4096) {
      setError("This CLI preview accepts up to 4 KB per message.");
      return;
    }
    const target = chatId;
    const run = secureRandomId();
    setError(""); setRunning(true);
    const attemptEngine = managed ? selectedEngine : null;
    const attemptModel = official ? (nativeModel || undefined) : undefined;
    const attemptEffort = official && reasoningOption && reasoningEffort ? reasoningEffort : undefined;
    const skillChoice = skillEnabled && boundSkill?.chatId === target ? boundSkill.choice : skillEnabled && skillSelection?.chatId === target ? skillSelection.choice : null;
    const attemptChoice = (pupuTools || skillChoice) ? (toolBinding?.chatId === target && toolBinding.toolkitIds
      ? { toolkit_ids: toolBinding.toolkitIds, workspace_ids: toolBinding.workspaceIds }
      : { toolkit_ids: selectedToolkits.filter(id => isPupuCliToolkit(id, pupuToolEffects)), workspace_ids: [...selectedWorkspaceIds] }) : undefined;
    const allowImplicitDefault = managed && !official && attemptEngine === "claude" && engines.some(item => item.id === "claude" && item.fixture === true);
    const attempt = {target,run,engine:attemptEngine,cancelled:false,mainStarted:false,allowImplicitDefault,stoppable:Boolean(pupuToolsCancel && (attemptChoice?.toolkit_ids.length || skillChoice))};
    attemptRef.current = attempt;
    attemptsRef.current.set(run, attempt);
    const toolEnabled = !pupuTools && toolOptions.length > 0;
    const attemptTool = toolEnabled ? (toolBinding?.chatId === target ? toolBinding.toolId : selectedToolkits.includes("sha256_bytes") ? "sha256_bytes" : null) : undefined;
    if (managed && !engines.some(item => item.id === attemptEngine && item.installed === true)) {
      setInstalling(true);
      try {
        await bridge.install(attemptEngine);
        setEngines(previous => previous.map(item => item.id === attemptEngine ? { ...item, installed: true } : item));
      }
      catch (e) { setError(`${engineName(attemptEngine)} installation failed. No message was sent; you can retry.`); setRunning(false); return; }
      finally { setInstalling(false); }
    }
    if (attempt.cancelled) { setRunning(false); attemptRef.current=null; return; }
    let preparedMedia = null;
    if (draftAttachments.length) {
      try {
        if (!bridge.prepareMedia || !attachmentApi) throw new Error("OPENBOX_MEDIA_UNAVAILABLE");
        await attachmentApi.hydrateAttachmentPayloads(target, draftAttachments);
        if (attempt.cancelled) { setRunning(false); attemptRef.current=null; return; }
        const resolved = attachmentApi.resolveAttachmentPayloads(target, draftAttachments);
        if (resolved.missingAttachmentNames.length || resolved.payloads.length !== draftAttachments.length) throw new Error("OPENBOX_MEDIA_UNAVAILABLE");
        const inputs = draftAttachments.map((item, index) => ({ id:item.id, name:item.name, mime_type:item.mimeType, data_base64:resolved.payloads[index]?.source?.data }));
        preparedMedia = await bridge.prepareMedia({ chat_id:target, run_id:run, engine:attemptEngine, attachments:inputs });
        if (attempt.cancelled) { setRunning(false); attemptRef.current=null; return; }
        if (!preparedMedia || preparedMedia.schema !== "openbox.media.prepare.v1" || typeof preparedMedia.token !== "string" || !Array.isArray(preparedMedia.attachments) || preparedMedia.attachments.length !== inputs.length) throw new Error("OPENBOX_MEDIA_UNAVAILABLE");
      } catch (_) { setError("The selected attachment is unavailable or unsupported. No request was sent."); setRunning(false); return; }
    }
    let startDisconnected = false;
    try {
      await append(target, run, "user.message", { text, run_id: run, ...(preparedMedia ? { attachments: preparedMedia.attachments, ...(preparedMedia.media_parts ? { media_parts:preparedMedia.media_parts } : {}) } : {}), ...(attemptEngine ? { engine: attemptEngine } : {}), ...(attemptTool !== undefined ? { tool_id: attemptTool } : {}), ...(skillChoice ? { skill_choice: skillChoice } : {}), ...(attemptChoice ? { tool_choice: attemptChoice } : {}), ...(attemptModel ? { model_id: attemptModel } : {}), ...(attemptEffort ? { reasoning_effort: attemptEffort } : {}) }, "user");
      if (attempt.cancelled) throw new Error('OPENBOX_STOPPED_BEFORE_DISPATCH');
      markChatStarted(target, { source: "chat-page" });
      if (activeRef.current === target && selectedEngineRef.current === attemptEngine && inputRef.current === input) setInput("");
      await load(target);
      if (attempt.cancelled) throw new Error('OPENBOX_STOPPED_BEFORE_DISPATCH');
      attempt.mainStarted = true;
      if (!skillChoice) attempt.monitorArgs = [target, run, attemptEngine, [], attemptTool, attemptChoice, undefined, attemptModel, attemptEffort];
      let started;
      try { started = await boundedRequest(bridge.request("start", { chat_id: target, text, run_id: run, ...(preparedMedia ? { media_token: preparedMedia.token } : {}), ...(attemptModel ? { model_id: attemptModel } : {}), ...(attemptEffort ? { reasoning_effort: attemptEffort } : {}), ...(attemptTool ? { tool_id: attemptTool } : {}), ...(skillChoice ? { skill_choice: skillChoice } : {}), ...((attemptChoice?.toolkit_ids.length || skillChoice) ? { tool_choice: attemptChoice } : {}) }, ...(attemptEngine ? [attemptEngine] : []))); }
      catch (error) { startDisconnected = true; throw error; }
      if (attempt.cancelled) return;
      if (started?.run_id !== run || typeof started?.thread_id !== "string" || !started.thread_id) throw new Error("Invalid offline start response");
      if (skillChoice && (!validSkillBundle(started.skill_bundle) || started.skill_bundle.bundle_digest !== skillChoice.bundle_digest
        || started.skill_bundle.inventory_revision !== skillChoice.inventory_revision || started.skill_bundle.skill_revision !== skillChoice.skill_revision
        || !["name", "source", "source_id"].every(key => started.skill_bundle.identity[key] === skillChoice.identity?.[key]))) throw new Error("Invalid skill bundle acknowledgement");
      if (started.tool_capabilities !== undefined && !validToolCapabilities(started.tool_capabilities)) throw new Error("Invalid tool capabilities");
      if (attemptEffort && started.effective_reasoning_effort !== attemptEffort) throw new Error("Reasoning effort outcome is unknown");
      if (!attemptEffort && started.effective_reasoning_effort != null && !(allowImplicitDefault && started.effective_reasoning_effort === "default")) throw new Error("Unexpected reasoning effort outcome");
      const capabilities = started.tool_capabilities;
      attempt.monitorArgs = [target, run, attemptEngine, [], attemptTool, attemptChoice, capabilities, attemptModel, attemptEffort, started.effective_reasoning_effort, skillChoice, started.skill_bundle];
      await append(target, run, "host.started", { run_id: run, thread_id: started.thread_id, ...(attemptEngine ? { engine: attemptEngine } : {}), ...(attemptTool !== undefined ? { tool_id: attemptTool } : {}), ...(attemptChoice ? { tool_choice: attemptChoice } : {}), ...(skillChoice ? { skill_choice:skillChoice, skill_bundle:started.skill_bundle } : {}), ...(capabilities ? { tool_capabilities: capabilities } : {}), ...(attemptModel ? { model_id: attemptModel } : {}), ...(attemptEffort ? { reasoning_effort: attemptEffort, effective_reasoning_effort: started.effective_reasoning_effort } : {}) }, "started");
      if (skillChoice && activeRef.current === target) setBoundSkill({chatId:target,choice:skillChoice,key:JSON.stringify([skillChoice.identity.source,skillChoice.identity.source_id,skillChoice.identity.name])});
      if (capabilities) setToolCapabilities(capabilities);
      // The Main-only handshake runs before the first tool start. Refresh its
      // locked capability so an older Host retains the one-turn restriction.
      if (preparedMedia && activeRef.current === target && typeof setDraftAttachments === "function") {
        const sentIds = new Set(preparedMedia.attachments.map(item => item.id));
        setDraftAttachments(current => current.filter(item => !sentIds.has(item.id)));
      }
      if (attemptChoice?.toolkit_ids.length && bridge.status) {
        const generation = ++statusGeneration.current;
        try { const status = await bridge.status(); if (generation === statusGeneration.current) adoptStatus(status); } catch (_) { /* keep the previous conservative status */ }
      }
      if (attemptChoice) setToolBinding({ chatId: target, toolkitIds: attemptChoice.toolkit_ids, workspaceIds: attemptChoice.workspace_ids });
      if (attemptTool !== undefined) setToolBinding({ chatId: target, toolId: attemptTool });
      await monitor(target, run, attemptEngine, [], attemptTool, attemptChoice, capabilities, attemptModel, attemptEffort, started.effective_reasoning_effort, skillChoice, started.skill_bundle);
    } catch (e) {
      if (attempt.notDispatchedPromise) { try { await attempt.notDispatchedPromise; } catch (_) { /* retain Unknown */ } }
      if (attempt.notDispatched) return;
      const preDispatchFailures = {
        OPENBOX_STOPPED_BEFORE_DISPATCH: "Stopped before the model request was sent.",
        OPENBOX_CANCELLED_BEFORE_DISPATCH: "Stopped before the model request was sent.",
        OPENBOX_QUESTION_UNAVAILABLE: "Question handling is unavailable. No request was sent.",
        OPENBOX_MEDIA_UNAVAILABLE: "The selected attachment is unavailable or unsupported. No request was sent.",
        OPENBOX_AUTH_REQUIRED: "Sign-in required. No request was sent.",
        OPENBOX_AUTH_STATUS_UNAVAILABLE: "Could not check the CLI account. Refresh and try again. No request was sent.",
        OPENBOX_TOOL_SESSION_RESTART_REQUIRED: "This tool session cannot be restored safely. Start a new chat. No request was sent.",
        OPENBOX_EFFORT_UNAVAILABLE: "The selected reasoning effort is unavailable. Refresh and try again. No request was sent.",
        OPENBOX_MODEL_UNAVAILABLE: "The selected model is unavailable. Refresh and try again. No request was sent.",
        OPENBOX_MODE_UNAVAILABLE: "The selected engine configuration is unavailable. No request was sent.",
        OPENBOX_TOOL_SELECTION_UNAVAILABLE: "The selected tool is unavailable. Start a new chat to change the tool. No request was sent.",
        OPENBOX_TOOLS_UNAVAILABLE: "The selected tools are unavailable. No request was sent.",
        OPENBOX_WORKSPACE_UNAVAILABLE: "The selected workspace is unavailable. No request was sent.",
        OPENBOX_SKILL_STALE: "The selected Skill changed. Refresh and select it again. No request was sent.",
        OPENBOX_SKILL_UNAVAILABLE: "The selected Skill is unavailable. Refresh and select it again. No request was sent.",
      };
      const code = Object.keys(preDispatchFailures).find(value => e?.code === value || String(e?.message || "").includes(value));
      if (code && (official || ["OPENBOX_STOPPED_BEFORE_DISPATCH", "OPENBOX_CANCELLED_BEFORE_DISPATCH", "OPENBOX_QUESTION_UNAVAILABLE", "OPENBOX_MEDIA_UNAVAILABLE", "OPENBOX_SKILL_STALE", "OPENBOX_SKILL_UNAVAILABLE", "OPENBOX_TOOLS_UNAVAILABLE", "OPENBOX_WORKSPACE_UNAVAILABLE", "OPENBOX_EFFORT_UNAVAILABLE", "OPENBOX_TOOL_SESSION_RESTART_REQUIRED"].includes(code))) {
        if (["OPENBOX_STOPPED_BEFORE_DISPATCH", "OPENBOX_CANCELLED_BEFORE_DISPATCH"].includes(code)) {
          try { await recordNotDispatched(target, run); }
          catch (_) { setUncertain(true); setError("No request was sent. PuPu could not record the failed attempt."); }
          return;
        }
        const failure = code.startsWith("OPENBOX_SKILL_") && boundSkill?.chatId === target
          ? "The bound Skill changed or is unavailable. Start a new chat to select it again. No request was sent."
          : preDispatchFailures[code];
        try {
          await append(target, run, "openbox.run.failed", { error: failure }, "failed");
          await load(target);
          if (official && !code.startsWith("OPENBOX_SKILL_") && !["OPENBOX_STOPPED_BEFORE_DISPATCH", "OPENBOX_TOOL_SELECTION_UNAVAILABLE", "OPENBOX_TOOLS_UNAVAILABLE", "OPENBOX_WORKSPACE_UNAVAILABLE", "OPENBOX_EFFORT_UNAVAILABLE", "OPENBOX_TOOL_SESSION_RESTART_REQUIRED"].includes(code)) { setInspection(null); setNativeModel(""); }
          if (code.startsWith("OPENBOX_SKILL_")) { setSkillSelection(null); setSkillError(failure); }
          setError(failure);
        } catch (_historyError) {
          setUncertain(true);
          setError("No request was sent. PuPu could not record the failed attempt.");
        }
      } else if (!code && startDisconnected && !skillChoice && !attempt.cancelled) {
        await monitor(target, run, attemptEngine, [], attemptTool, attemptChoice, undefined, attemptModel, attemptEffort);
      } else {
        if (attempt.mainStarted) attempt.reconcilePending = true;
        setUncertain(true); setError("The run outcome is unknown. Check its status before sending again.");
      }
    } finally {
      if (attemptRef.current === attempt && !attempt.reconcilePending && (attempt.notDispatched || !(attempt.cancelled && !attempt.cancelConfirmed))) { attemptsRef.current.delete(run); attemptRef.current = null; }
      setRunning(false);
    }
  }, [append, bridge, chatId, enabled, historyReady, input, load, markChatStarted, monitor, recordNotDispatched, ready, running, setInput, uncertain, managed, selectedEngine, engines, official, officialReady, requiresNewChat, nativeModel, reasoningOption, reasoningEffort, selectedToolkits, selectedWorkspaceIds, pupuTools, pupuToolsCancel, pupuToolEffects, toolOptions, toolBinding, skillEnabled, skillBusy, skillSelection, boundSkill, adoptStatus, draftAttachments, setDraftAttachments, attachmentApi, gateOutgoingText, setError, setNativeModel, setRunning, setUncertain]);
  const stop = useCallback(async () => {
    const attempt = attemptRef.current;
    if (!attempt || !attempt.stoppable || attempt.target !== activeRef.current || attempt.cancelInFlight || attempt.cancelConfirmed) return;
    attempt.cancelled = true;
    attempt.cancelInFlight = true;
    fenceRef.current += 1;
    setPending({});
    if (!attempt.mainStarted) { attempt.cancelInFlight = false; attempt.cancelConfirmed = true; return; }
    setUncertain(true);
    try {
      const result = await boundedRequest(bridge.request('cancel',{chat_id:attempt.target,run_id:attempt.run},attempt.engine));
      if (attempt.notDispatchedPromise) { try { await attempt.notDispatchedPromise; } catch (_) { /* retain Unknown */ } }
      if (attempt.notDispatched) return;
      if (!result || Object.keys(result).sort().join(',') !== 'cleanup,effects,schema,status' || result.schema !== 'openbox.offline.cancel.v1'
        || !['cancelled','already_terminal','unavailable','unknown'].includes(result.status) || !['confirmed','unconfirmed','not_applicable'].includes(result.cleanup)
        || !['unknown','unchanged'].includes(result.effects)) throw new Error('Invalid cancellation');
      if (result.status === 'unavailable') { setUncertain(true); setError('Stop is unavailable for this run; it may still be running.'); }
      else if (result.effects === 'unknown' || result.status === 'unknown' || result.cleanup === 'unconfirmed') { setUncertain(true); setError('The stop outcome, effects, or cleanup could not be confirmed.'); }
      else { attempt.cancelConfirmed = true; }
    } catch (_) {
      if (attempt.notDispatchedPromise) { try { await attempt.notDispatchedPromise; } catch (_historyError) { /* retain Unknown */ } }
      if (!attempt.notDispatched) { setUncertain(true); setError('The stop outcome is unknown.'); }
    }
    finally {
      attempt.cancelInFlight = false; setRunning(false);
      if (attempt.monitorArgs && !attempt.notDispatched) {
        if (monitoringRef.current.has(attempt.run)) attempt.postStopPoll = true;
        else void monitor(...attempt.monitorArgs);
      }
    }
  }, [bridge, monitor, setError, setUncertain, setRunning]);
  const decide = useCallback(async ({ confirmationId, approved, questionResponse }) => {
    const run = runRef.current;
    const item = pending[confirmationId];
    const fence = fenceRef.current;
    if (!run || run.target !== activeRef.current || !item || (attemptRef.current?.run === run.run && attemptRef.current.cancelled) || submittedRef.current.has(`${run?.run}:${confirmationId}`)) return;
    if (item.question) {
      if (!validQuestionResponse(item.question, questionResponse)) return;
      const submissionKey = `${run.run}:question:${confirmationId}`;
      if (submittedRef.current.has(submissionKey)) return;
      submittedRef.current.add(submissionKey);
      setPending({});
      try {
        if (fenceRef.current !== fence || runRef.current !== run) throw new Error("Question expired");
        const receipt = await bridge.request("question_respond", { chat_id: run.target, run_id: run.run, question_id: confirmationId, revision: item.question.revision, action: questionResponse.action, answers: questionResponse.answers }, ...(run.engine ? [run.engine] : []));
        if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) || Object.keys(receipt).sort().join(",") !== "ok,replayed" || receipt.ok !== true || typeof receipt.replayed !== "boolean") throw new Error("Question acknowledgement is unknown");
      } catch (_) { setUncertain(true); if (activeRef.current === run.target) setError("The question response outcome is unknown. Check its status before responding again."); }
      return;
    }
    submittedRef.current.add(`${run.run}:${confirmationId}`);
    setPending({});
    try {
      const decision = approved ? "allow" : "deny";
      if (fenceRef.current !== fence || runRef.current !== run) throw new Error("Approval expired while the run was being reconciled");
      const ack = await bridge.request("respond", { chat_id: run.target, run_id: run.run, approval_id: confirmationId, decision }, ...(run.engine ? [run.engine] : []));
      if (!ack || ack.ok !== true || !["ok", "effective_decision,ok"].includes(Object.keys(ack).sort().join(","))) throw new Error('Invalid approval acknowledgement');
      const effective = ack?.effective_decision === undefined ? decision : ack.effective_decision;
      if (!['allow','deny'].includes(effective)) throw new Error('Invalid approval acknowledgement');
      await append(run.target, run.run, "tool.decision", { approval_id: confirmationId, decision:effective }, `decision${item.index}`);
    } catch (e) { setUncertain(true); if (activeRef.current === run.target) setError("The approval outcome is unknown. Check its status before responding again."); }
  }, [append, bridge, pending, setError, setUncertain]);
  const activeViewRun = attemptRef.current?.target === chatId ? attemptRef.current
    : runRef.current?.target === chatId ? runRef.current : null;
  const activityRunId = activeViewRun?.run;
  const activityEngine = activeViewRun?.engine;
  const activityWaiting = Object.keys(pending).length > 0;
  const activity = useMemo(() => {
    if (!running || !activityRunId || (managed && activityEngine !== selectedEngine)) return null;
    return { chatId, runId:activityRunId, waiting:activityWaiting, uncertain };
  }, [running, activityRunId, activityEngine, managed, selectedEngine, chatId, activityWaiting, uncertain]);
  return { enabled, available, engine: managed ? selectedEngine : engine, managed, engines, checking, historyReady, uncertain, running, activity, installing, pending, error, send, stop, canStop: (running || uncertain) && attemptRef.current?.target === chatId && attemptRef.current?.stoppable === true && !attemptRef.current?.cancelInFlight && !attemptRef.current?.cancelConfirmed, decide, official, officialReady, nativeModelValid, requiresNewChat, engineInstalled, inspection, inspecting, modelsByEngine, nativeModel, setNativeModel, selectNativeModel, reasoningOption, reasoningEffort, selectReasoningEffort, reasoningValid, effortLoading, refreshInspection, connect, install, pupuTools, pupuToolsMultiturn, pupuToolEffects, toolOptions, toolCapabilities, toolBinding: toolBinding?.chatId === chatId ? toolBinding : null, skillEnabled, skills, skillSelection: boundSkill?.chatId === chatId ? boundSkill : skillSelection?.chatId === chatId ? skillSelection : null, skillBound: boundSkill?.chatId === chatId, skillBusy, skillError, chooseSkill, refreshSkills };
}

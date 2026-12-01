import { isPupuCoreToolkit } from "../../../COMPONENTs/chat-input/components/pupu_tool_capabilities";
import { useCallback, useEffect, useRef, useState } from "react";
import { readReasoningEffortPref, writeReasoningEffortPref } from "../../../SERVICEs/reasoning_effort_prefs";
import { secureRandomId } from "../../../SERVICEs/secure_random_id";
import api from "../../../SERVICEs/api";
import { subscribeModelCatalogRefresh } from "../../../SERVICEs/model_catalog_refresh";

const displayTool = (name) => ["mcp.openbox_offline.sha256_bytes", "openbox_offline: sha256_bytes"].includes(name) ? "SHA-256" : name;
const validToolChoice = (choice) => choice && typeof choice === "object" && !Array.isArray(choice)
  && Object.keys(choice).sort().join(",") === "toolkit_ids,workspace_ids"
  && [choice.toolkit_ids, choice.workspace_ids].every(items => Array.isArray(items)
    && items.every(item => typeof item === "string" && item.length > 0)
    && new Set(items).size === items.length);
const validToolCapabilities = value => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join(",") === "descriptor_digest,unsupported"
  && /^[0-9a-f]{64}$/.test(value.descriptor_digest)
  && Array.isArray(value.unsupported) && value.unsupported.every(item => item && typeof item === "object" && !Array.isArray(item)
    && Object.keys(item).sort().join(",") === "reason,tool_name,toolkit_id"
    && [item.reason, item.tool_name, item.toolkit_id].every(field => typeof field === "string"));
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

const toMessage = (event, role, text) => ({ id: event.event_id, role, content: text, createdAt: 0 });

// The journal is authoritative; local chat storage only makes the chat discoverable.
export function useOpenboxOffline({ chatId, input, setInput, setMessages, setChatMessages, markChatStarted, ready, selectedModelId, selectedToolkits = [], selectedWorkspaceIds = [] }) {
  const [available, setAvailable] = useState(false);
  const [managed, setManaged] = useState(false);
  const [official, setOfficial] = useState(false);
  const [engines, setEngines] = useState([]);
  const [toolOptions, setToolOptions] = useState([]);
  const [pupuTools, setPupuTools] = useState(false);
  const [skillEnabled, setSkillEnabled] = useState(false);
  const [skills, setSkills] = useState([]);
  const [skillSelection, setSkillSelection] = useState(null);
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
  const [running, setRunning] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [pending, setPending] = useState({});
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState("");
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
  const monitoringRef = useRef(new Set());
  const submittedRef = useRef(new Set());
  const fenceRef = useRef(0);
  const inspectGeneration = useRef(0);
  const statusGeneration = useRef(0);
  const catalogGenerations = useRef({});
  const inspectionRequests = useRef(new Map());
  const pendingNativeSelection = useRef(null);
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
    setSkillEnabled(value.skill_enabled === true);
    setToolOptions(Array.isArray(value.tool_options) && value.tool_options.some(item => item?.id === "sha256_bytes" && item?.name === "SHA-256") ? [{ value: "sha256_bytes", label: "SHA-256" }] : []);
    setAvailable(value.enabled);
    setManaged(isManaged);
    setEngines(isManaged ? value.engines.filter(item => ["claude", "codex"].includes(item.id)) : []);
    setEngine(value.engine || null);
    setChecking(false);
  }, []);
  useEffect(() => {
    let live = true;
    const generation = ++statusGeneration.current;
    if (!bridge) { setChecking(false); return () => { live = false; }; }
    Promise.resolve(bridge.status()).then(value => {
      if (live && generation === statusGeneration.current) adoptStatus(value);
    }).catch(() => { if (live && generation === statusGeneration.current) { setError("Engine status unavailable"); setChecking(false); } });
    return () => { live = false; };
  }, [bridge, adoptStatus]);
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
    const installed = installedEngineIds ? installedEngineIds.split(",") : [];
    setModelsByEngine(previous => Object.fromEntries(installed.map(id => [id, previous[id] || []])));
    const generations = {};
    for (const id of installed) {
      if (id === selectedEngineRef.current) continue;
      const generation = catalogGenerations.current[id] = (catalogGenerations.current[id] || 0) + 1;
      generations[id] = generation;
      readInspection(id).then(value => {
        if (catalogGenerations.current[id] === generation) setModelsByEngine(previous => ({ ...previous, [id]: value.auth === "authenticated" && value.metadata_status === "available" && Array.isArray(value.model_options) ? value.model_options : [] }));
      }).catch(() => {
        if (catalogGenerations.current[id] === generation) setModelsByEngine(previous => ({ ...previous, [id]: [] }));
      });
    }
    return () => { for (const [id, generation] of Object.entries(generations)) if (catalogGenerations.current[id] === generation) catalogGenerations.current[id] += 1; };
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
  }), [bridge, selectedEngine, refreshInspection, adoptStatus]);
  const selectNativeModel = useCallback((id, model) => {
    if (!["codex", "claude"].includes(id) || typeof model !== "string") return;
    if (selectedEngineRef.current === id) setNativeModel(model);
    else pendingNativeSelection.current = { engine: id, model };
  }, []);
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
  }, [nativeModel, reasoningOption, effortModel, selectedEngine, chatId]);
  const engineInstalled = engines.some(item => item.id === selectedEngine && item.installed === true);
  const requiresNewChat = official && toolBinding?.chatId === chatId && Boolean(toolBinding.toolId || toolBinding.toolkitIds?.length);
  const nativeModelValid = !nativeModel || (inspection?.metadata_status === "available" && Array.isArray(inspection.model_options) && inspection.model_options.some(item => item.id === nativeModel));
  const restoredForModel = restoredEffort.current?.chatId === chatId && (!nativeModel || restoredEffort.current.model === nativeModel);
  const reasoningValid = !restoredForModel || (effortModel === restoredEffort.current.model && reasoningOption && reasoningOption.options.some(item => item.value === restoredEffort.current.value));
  useEffect(() => {
    const message = "The saved reasoning effort is unavailable for this model. Select an available effort before sending.";
    if (official && restoredForModel && !effortLoading && !reasoningValid) setError(message);
    else if (reasoningValid) setError(previous => previous === message ? "" : previous);
  }, [official, restoredForModel, effortLoading, reasoningValid]);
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
  }, [bridge, selectedEngine, refreshInspection]);
  const connect = useCallback(async () => {
    if (!selectedEngine || !bridge?.connect) return;
    try { await bridge.connect(selectedEngine); }
    catch (_error) { setError("Sign-in could not be started. Please try again."); }
  }, [bridge, selectedEngine]);
  const refreshSkills = useCallback(async () => {
    if (!skillEnabled || !enabled || !chatId || !ready) return;
    const generation = ++skillGeneration.current;
    setSkills([]); setSkillSelection(null); setSkillBusy(true); setSkillError("");
    try {
      const inventory = await api.unchain.getSkillInventory({ workspaceRoot: "", includeUserDirs: false, toolkits: [] });
      const keys = value => value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value).sort().join(",") : "";
      if (keys(inventory) !== "diagnostics,revision,schema,skills" || inventory.schema !== "pupu.skill_inventory.v1" || !/^sha256:[0-9a-f]{64}$/.test(inventory.revision) || !Array.isArray(inventory.skills) || !Array.isArray(inventory.diagnostics)) throw new Error("Invalid skill inventory");
      const validEntry = item => keys(item) === "aliases,description,id,model_invocable,name,reserved,source,source_id,user_invocable" && [item.id, item.name, item.description, item.source, item.source_id].every(value => typeof value === "string") && item.name.length > 0 && Array.isArray(item.aliases) && item.aliases.every(alias => typeof alias === "string") && [item.model_invocable, item.user_invocable, item.reserved].every(value => typeof value === "boolean");
      const validDiagnostic = item => keys(item) === "kind,message,name,source,source_id" && Object.values(item).every(value => typeof value === "string");
      if (!inventory.skills.every(validEntry) || !inventory.diagnostics.every(validDiagnostic)) throw new Error("Invalid skill inventory");
      const eligible = inventory.skills.filter(item => item.source === "skillpack" && item.source_id.startsWith("skillpack.") && item.user_invocable && !item.reserved)
        .map(item => ({ key: JSON.stringify([item.source, item.source_id, item.name]), identity: { source: item.source, source_id: item.source_id, name: item.name }, inventory_revision: inventory.revision }));
      if (new Set(eligible.map(item => item.key)).size !== eligible.length) throw new Error("Duplicate skill identity");
      if (generation === skillGeneration.current) setSkills(eligible);
    } catch (_error) { if (generation === skillGeneration.current) setSkillError("Could not load read-only skills. Refresh and try again."); }
    finally { if (generation === skillGeneration.current) setSkillBusy(false); }
  }, [skillEnabled, enabled, chatId, ready]);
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
      const value = await bridge.skillPreview({ identity: selected.identity, inventory_revision: selected.inventory_revision });
      const exactKeys = value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join(",") === "identity,inventory_revision,skill_revision";
      const identity = value?.identity;
      if (!exactKeys || !identity || Object.keys(identity).sort().join(",") !== "name,source,source_id" || identity.source !== selected.identity.source || identity.source_id !== selected.identity.source_id || identity.name !== selected.identity.name || value.inventory_revision !== selected.inventory_revision || !/^sha256:[0-9a-f]{64}$/.test(value.skill_revision)) throw new Error("Invalid skill preview");
      if (generation === skillGeneration.current) setSkillSelection({ key, chatId, choice: { identity: selected.identity, inventory_revision: value.inventory_revision, skill_revision: value.skill_revision } });
    } catch (_error) { if (generation === skillGeneration.current) setSkillError("Skill changed or is unavailable. Refresh and try again."); }
    finally { if (generation === skillGeneration.current) setSkillBusy(false); }
  }, [skills, bridge, chatId]);
  const load = useCallback(async (target, unknownRun = null) => {
    const scope = projectionScopes.current.get(target);
    const page = await bridge.history({ chatId: target });
    if (page?.schema !== "openbox.history.page.v1" || page.chat_id !== target || !Array.isArray(page.events)) throw new Error("Invalid offline history");
    if (!scope || scope.route !== route || projectionScopes.current.get(target) !== scope) return page.events;
    const framesFor = (run) => {
      const events = page.events.filter(event => event.attempt?.attempt_id === run);
      const frames = [];
      const calls = events.filter(event => event.event_type === "openbox.tool.call");
      const callIds = new Set();
      const linkedApprovals = new Set(calls.map(event => event.payload?.approval_id).filter(Boolean));
      calls.forEach(event => {
        const call = event.payload;
        if (callIds.has(call.call_id)) return;
        callIds.add(call.call_id);
        frames.push({ seq: frames.length + 1, type: "tool_call", payload: { call_id: call.call_id, tool_name: displayTool(call.tool), arguments: call.arguments } });
        const result = events.find(item => item.event_type === "openbox.tool.result" && item.payload?.call_id === call.call_id);
        if (result) frames.push({ seq: frames.length + 1, type: "tool_result", payload: { call_id: call.call_id, result: result.payload.receipt } });
      });
      events.filter(event => event.event_type === "tool.approval").forEach((event, index) => {
        const approval = event.payload;
        if (linkedApprovals.has(approval.id) || (approval.call_id && callIds.has(approval.call_id))) return;
        const callId = approval.call_id || approval.id;
        frames.push({ seq: frames.length + 1, type: "tool_call", payload: { call_id: callId, tool_name: displayTool(approval.tool), arguments: approval.arguments } });
        const receipt = events.find(item => item.event_id === `ob-${run}.receipt${index}`);
        const decision = events.find(item => item.event_type === "tool.decision" && item.payload?.approval_id === approval.id);
        if (receipt) frames.push({ seq: frames.length + 1, type: "tool_result", payload: { call_id: callId, result: receipt.payload.receipt } });
        else if (decision?.payload?.decision === "deny") frames.push({ seq: frames.length + 1, type: "tool_result", payload: { call_id: callId, result: { content: "Denied by user" } } });
      });
      return frames;
    };
    const messages = page.events.flatMap(event => {
      if (event.event_type === "user.message") {
        const user = toMessage(event, "user", event.payload.text);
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
  const monitor = useCallback(async (target, run, attemptEngine, recordedDecisions = [], attemptTool = undefined, attemptChoice = undefined, attemptCapabilities = undefined, attemptModel = undefined, attemptEffort = undefined, attemptEffective = undefined) => {
    if (monitoringRef.current.has(run)) return;
    monitoringRef.current.add(run);
    runRef.current = { target, run, engine: attemptEngine };
    setRunning(true);
    try {
      for (;;) {
        const result = await bridge.request("poll", { chat_id: target, run_id: run }, ...(attemptEngine ? [attemptEngine] : []));
        if (!result || !["running", "approval", "completed", "failed", "unknown"].includes(result.state) || !Array.isArray(result.approval_history)) throw new Error("Invalid offline run snapshot");
        if (result.state === "unknown") {
          fenceRef.current += 1;
          runRef.current = null;
          setPending({});
        }
        if (attemptEffort && attemptEffective !== attemptEffort) {
          if (result.effective_reasoning_effort !== attemptEffort) throw new Error("Reasoning effort outcome is unknown");
          attemptEffective = result.effective_reasoning_effort;
        }
        if (typeof result.thread_id === "string" && result.thread_id) {
          await append(target, run, "host.started", { run_id: run, thread_id: result.thread_id, ...(attemptEngine ? { engine: attemptEngine } : {}), ...(attemptTool !== undefined ? { tool_id: attemptTool } : {}), ...(attemptChoice ? { tool_choice: attemptChoice } : {}), ...(attemptCapabilities ? { tool_capabilities: attemptCapabilities } : {}), ...(attemptModel ? { model_id: attemptModel } : {}), ...(attemptEffort ? { reasoning_effort: attemptEffort, effective_reasoning_effort: attemptEffective } : {}) }, "started");
          if (attemptChoice && activeRef.current === target) setToolBinding({ chatId: target, toolkitIds: attemptChoice.toolkit_ids, workspaceIds: attemptChoice.workspace_ids });
          if (attemptTool !== undefined && activeRef.current === target) setToolBinding({ chatId: target, toolId: attemptTool });
        }
        if (result.tool_history !== undefined && !Array.isArray(result.tool_history)) throw new Error("Invalid tool history");
        for (const [index, item] of (result.tool_history || []).entries()) {
          if (!item || typeof item.call_id !== "string" || typeof item.tool !== "string" || !item.arguments || typeof item.arguments !== "object" || !item.receipt || typeof item.receipt !== "object") throw new Error("Invalid tool history item");
          const approval = result.approval_history.find(entry => entry.call_id === item.call_id);
          await append(target, run, "openbox.tool.call", { call_id: item.call_id, tool: item.tool, arguments: item.arguments, ...(approval ? { approval_id: approval.id } : {}) }, `toolcall${index}`);
          await append(target, run, "openbox.tool.result", { call_id: item.call_id, receipt: item.receipt }, `toolresult${index}`);
        }
        for (const [index, item] of result.approval_history.entries()) {
          const suffix = `approval${index}`;
          await append(target, run, "tool.approval", { id: item.id, tool: item.tool, arguments: item.arguments }, suffix);
          if (item.decision) await append(target, run, "tool.decision", { approval_id: item.id, decision: item.decision }, `decision${index}`);
          if (item.receipt && !item.call_id) await append(target, run, "openbox.tool.result", { receipt: item.receipt }, `receipt${index}`);
        }
        if (result.state === "unknown") {
          await load(target, run);
          throw new Error(typeof result.error === "string" && result.error ? result.error : "Host cannot determine the run outcome");
        }
        if (result.approval && recordedDecisions.includes(result.approval.id)) {
          throw new Error("A recorded approval decision has no Host acknowledgement");
        }
        if (result.approval && !submittedRef.current.has(`${run}:${result.approval.id}`) && activeRef.current === target) {
          const a = result.approval;
          const index = result.approval_history.length;
          await append(target, run, "tool.approval", { id: a.id, tool: a.tool, arguments: a.arguments }, `approval${index}`);
          const placeholder = { id: `ob-${run}.pending`, role: "assistant", content: "Approve this tool request?", status: "streaming", createdAt: Date.now() };
          setMessages(previous => previous.some(m => m.id === placeholder.id) ? previous : [...previous, placeholder]);
          setPending({ [a.id]: { confirmationId: a.id, callId: a.id, toolName: displayTool(a.tool), toolkitId: "openbox.offline", arguments: a.arguments, interactType: a.interact_type || "confirmation", interactConfig: a.interact_config || {}, ownerMessageId: placeholder.id, requestedAt: Date.now(), index } });
        }
        if (result.state === "completed") {
          await append(target, run, "assistant.message", { text: result.text || "", run_id: run }, "assistant");
          await load(target); break;
        }
        if (result.state === "failed") {
          const failure = typeof result.error === "string" && result.error ? result.error : "Offline run failed";
          await append(target, run, "openbox.run.failed", { error: failure }, "failed");
          await load(target);
          setError(failure);
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    } catch (e) { setUncertain(true); setError("The run outcome is unknown. Check its status before sending again."); }
    finally { monitoringRef.current.delete(run); runRef.current = null; setPending({}); setRunning(false); }
  }, [append, bridge, load, setMessages]);
  useEffect(() => {
    if (!enabled || !available || !ready || !chatId) return undefined;
    let live = true;
    setHistoryReady(false);
    setToolBinding(null);
    setToolCapabilities(null);
    setUncertain(false);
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
        monitor(chatId, run, attemptEngine, recorded, attemptTool, attemptChoice, startedEvent?.payload.tool_capabilities, unfinished[0].payload.model_id, unfinished[0].payload.reasoning_effort, startedEvent?.payload.effective_reasoning_effort);
      }
    }).catch(e => { if (live) { setUncertain(true); setError(e.message); } });
    return () => { live = false; };
  }, [enabled, available, ready, chatId, load, monitor, managed, selectedEngine]);
  const send = useCallback(async () => {
    const text = input;
    if (!enabled || !ready || running || !historyReady || uncertain || !officialReady || requiresNewChat || (skillEnabled && skillBusy) || !text.trim()) return;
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
    const skillChoice = skillEnabled && skillSelection?.chatId === target ? skillSelection.choice : null;
    const attemptChoice = pupuTools ? (toolBinding?.chatId === target && toolBinding.toolkitIds
      ? { toolkit_ids: toolBinding.toolkitIds, workspace_ids: toolBinding.workspaceIds }
      : { toolkit_ids: selectedToolkits.filter(isPupuCoreToolkit), workspace_ids: [...selectedWorkspaceIds] }) : undefined;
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
    try {
      await append(target, run, "user.message", { text, run_id: run, ...(attemptEngine ? { engine: attemptEngine } : {}), ...(attemptTool !== undefined ? { tool_id: attemptTool } : {}), ...(skillChoice ? { skill_choice: skillChoice } : {}), ...(attemptChoice ? { tool_choice: attemptChoice } : {}), ...(attemptModel ? { model_id: attemptModel } : {}), ...(attemptEffort ? { reasoning_effort: attemptEffort } : {}) }, "user");
      markChatStarted(target, { source: "chat-page" });
      if (activeRef.current === target && selectedEngineRef.current === attemptEngine && inputRef.current === text) setInput("");
      await load(target);
      const started = await bridge.request("start", { chat_id: target, text, run_id: run, ...(attemptModel ? { model_id: attemptModel } : {}), ...(attemptEffort ? { reasoning_effort: attemptEffort } : {}), ...(attemptTool ? { tool_id: attemptTool } : {}), ...(skillChoice ? { skill_choice: skillChoice } : {}), ...(attemptChoice?.toolkit_ids.length ? { tool_choice: attemptChoice } : {}) }, ...(attemptEngine ? [attemptEngine] : []));
      if (started?.run_id !== run || typeof started?.thread_id !== "string" || !started.thread_id) throw new Error("Invalid offline start response");
      if (started.tool_capabilities !== undefined && !validToolCapabilities(started.tool_capabilities)) throw new Error("Invalid tool capabilities");
      if (attemptEffort && started.effective_reasoning_effort !== attemptEffort) throw new Error("Reasoning effort outcome is unknown");
      if (!attemptEffort && started.effective_reasoning_effort != null) throw new Error("Unexpected reasoning effort outcome");
      const capabilities = started.tool_capabilities;
      await append(target, run, "host.started", { run_id: run, thread_id: started.thread_id, ...(attemptEngine ? { engine: attemptEngine } : {}), ...(attemptTool !== undefined ? { tool_id: attemptTool } : {}), ...(attemptChoice ? { tool_choice: attemptChoice } : {}), ...(capabilities ? { tool_capabilities: capabilities } : {}), ...(attemptModel ? { model_id: attemptModel } : {}), ...(attemptEffort ? { reasoning_effort: attemptEffort, effective_reasoning_effort: started.effective_reasoning_effort } : {}) }, "started");
      if (capabilities) setToolCapabilities(capabilities);
      if (attemptChoice) setToolBinding({ chatId: target, toolkitIds: attemptChoice.toolkit_ids, workspaceIds: attemptChoice.workspace_ids });
      if (attemptTool !== undefined) setToolBinding({ chatId: target, toolId: attemptTool });
      await monitor(target, run, attemptEngine, [], attemptTool, attemptChoice, capabilities, attemptModel, attemptEffort, started.effective_reasoning_effort);
    } catch (e) {
      const preDispatchFailures = {
        OPENBOX_AUTH_REQUIRED: "Sign-in required. No request was sent.",
        OPENBOX_AUTH_STATUS_UNAVAILABLE: "Could not check the CLI account. Refresh and try again. No request was sent.",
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
      if (code && (official || (!official && ["OPENBOX_SKILL_STALE", "OPENBOX_SKILL_UNAVAILABLE", "OPENBOX_TOOLS_UNAVAILABLE", "OPENBOX_WORKSPACE_UNAVAILABLE", "OPENBOX_EFFORT_UNAVAILABLE"].includes(code)))) {
        const failure = preDispatchFailures[code];
        try {
          await append(target, run, "openbox.run.failed", { error: failure }, "failed");
          await load(target);
          if (official && !code.startsWith("OPENBOX_SKILL_") && !["OPENBOX_TOOL_SELECTION_UNAVAILABLE", "OPENBOX_TOOLS_UNAVAILABLE", "OPENBOX_WORKSPACE_UNAVAILABLE", "OPENBOX_EFFORT_UNAVAILABLE"].includes(code)) { setInspection(null); setNativeModel(""); }
          if (code.startsWith("OPENBOX_SKILL_")) { setSkillSelection(null); setSkillError(failure); }
          setError(failure);
        } catch (_historyError) {
          setUncertain(true);
          setError("No request was sent. PuPu could not record the failed attempt.");
        }
      } else { setUncertain(true); setError("The run outcome is unknown. Check its status before sending again."); }
    } finally {
      setRunning(false);
    }
  }, [append, bridge, chatId, enabled, historyReady, input, load, markChatStarted, monitor, ready, running, setInput, uncertain, managed, selectedEngine, engines, official, officialReady, requiresNewChat, nativeModel, effortModel, reasoningOption, reasoningEffort, selectedToolkits, selectedWorkspaceIds, pupuTools, toolOptions, toolBinding, skillEnabled, skillBusy, skillSelection]);
  const decide = useCallback(async ({ confirmationId, approved }) => {
    const run = runRef.current;
    const item = pending[confirmationId];
    const fence = fenceRef.current;
    if (!run || run.target !== activeRef.current || !item || submittedRef.current.has(`${run?.run}:${confirmationId}`)) return;
    submittedRef.current.add(`${run.run}:${confirmationId}`);
    setPending({});
    try {
      const decision = approved ? "allow" : "deny";
      await append(run.target, run.run, "tool.decision", { approval_id: confirmationId, decision }, `decision${item.index}`);
      if (fenceRef.current !== fence || runRef.current !== run) throw new Error("Approval expired while the run was being reconciled");
      await bridge.request("respond", { chat_id: run.target, run_id: run.run, approval_id: confirmationId, decision }, ...(run.engine ? [run.engine] : []));
    } catch (e) { setUncertain(true); setError("The approval outcome is unknown. Check its status before responding again."); }
  }, [append, bridge, pending]);
  return { enabled, available, engine: managed ? selectedEngine : engine, managed, engines, checking, historyReady, uncertain, running, installing, pending, error, send, decide, official, officialReady, nativeModelValid, requiresNewChat, engineInstalled, inspection, inspecting, modelsByEngine, nativeModel, setNativeModel, selectNativeModel, reasoningOption, reasoningEffort, selectReasoningEffort, reasoningValid, effortLoading, refreshInspection, connect, install, pupuTools, toolOptions, toolCapabilities, toolBinding: toolBinding?.chatId === chatId ? toolBinding : null, skillEnabled, skills, skillSelection: skillSelection?.chatId === chatId ? skillSelection : null, skillBusy, skillError, chooseSkill, refreshSkills };
}

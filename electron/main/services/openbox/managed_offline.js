// Explicitly opted-in, packaged developer acceptance only. Never accepts a path
// or endpoint from the renderer; model fixture ports are local launch settings.
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { promisify } = require('util');
const runCapabilities = promisify(execFile);
const { createOfflineHost, verifyBundle } = require('./offline');
const { ensureManagedBundle, verifyManagedBundle, uninstallManagedBundle } = require('./managed_bundle');

const { createOfficialTerminal } = require('./official_terminal');

const ENGINES = { codex: '2.12.1', claude: '0.113.0' };
function createManagedOfflineHost({ app, env = process.env, resourcesPath = process.resourcesPath, spawnProcess, openPath, backendFeatures, executeCapabilities = runCapabilities, production = null }) {
  const profileDir = app.getPath('userData');
  const official = Boolean(production) || env.PUPU_OPENBOX_OFFICIAL_QA === '1';
  const chatTool = !production && env.PUPU_OPENBOX_CHAT_TOOL_QA === '1';
  const officialCapabilities = Boolean(production) || env.PUPU_OPENBOX_OFFICIAL_CHAT_CAPABILITIES_QA === '1';
  const ports = {};
  let enabled = Boolean(app.isPackaged && env.PUPU_OPENBOX_OFFLINE === '1' && env.PUPU_OPENBOX_MANAGED_OFFLINE === '1' && resourcesPath);
  if (officialCapabilities && !official) enabled = false;
  if (chatTool) {
    enabled = enabled && !official && path.isAbsolute(profileDir)
      && env.PUPU_OPENBOX_CHAT_TOOL_PROFILE === profileDir && path.basename(profileDir) === 'tools-profile';
  }
  if (official && !production) {
    enabled = enabled && path.isAbsolute(profileDir) && env.PUPU_OPENBOX_OFFICIAL_PROFILE === profileDir
      && path.basename(profileDir) === 'official-profile'
      && !env.PUPU_OPENBOX_CODEX_MODEL_PORT && !env.PUPU_OPENBOX_CLAUDE_MODEL_PORT
      && !env.PUPU_OPENBOX_OFFLINE_MODEL_PORT
      && typeof openPath === 'function';
  } else if (!production) {
    for (const id of Object.keys(ENGINES)) {
      const value = env[`PUPU_OPENBOX_${id.toUpperCase()}_MODEL_PORT`];
      if (!/^[1-9][0-9]{0,4}$/.test(value || '') || Number(value) > 65535) enabled = false;
      ports[id] = value;
    }
    if (ports.codex === ports.claude) enabled = false;
  }
  if (production) enabled = Boolean(app.isPackaged && production.enabled);
  if (enabled && !production) {
    try { verifyBundle(path.join(resourcesPath, 'openbox-acp'), true); } catch (_) { enabled = false; }
  }
  // Do not allow the sidecar's offline routes to activate after failed admission.
  if (!enabled && app.isPackaged) delete env.PUPU_OPENBOX_OFFLINE;
  const toolEnabled = enabled && (chatTool || officialCapabilities);
  const skillEnabled = enabled && !production && (officialCapabilities || (chatTool && env.PUPU_OPENBOX_CHAT_SKILL_QA === '1'));
  const pupuTools = enabled && (Boolean(production) || ((officialCapabilities || chatTool) && env.PUPU_OPENBOX_PUPU_TOOLS_QA === '1'));
  // Only the isolated offline fixture lane can opt in; ordinary and official
  // instances remain warm even when the binary supports cold recovery.
  const coldRequested = Boolean(pupuTools && chatTool && !official && env.PUPU_OPENBOX_TOOLS_COLD_RESUME_QA === '1');
  if (app.isPackaged && !production) {
    if (skillEnabled) env.PUPU_OPENBOX_SKILL_PREPARE_QA = '1';
    else delete env.PUPU_OPENBOX_SKILL_PREPARE_QA;
    if (pupuTools) env.PUPU_OPENBOX_TOOLS_BRIDGE_QA = '1';
    else delete env.PUPU_OPENBOX_TOOLS_BRIDGE_QA;
  }
  const terminal = official && enabled
    ? createOfficialTerminal({ profileDir, resources: path.join(resourcesPath, 'openbox-acp'), openPath }) : null;
  const hosts = new Map();
  const activeAssets = new Map();
  const activationQueues = new Map();
  const capabilitiesByEngine = new Map();
  const questionCapabilitiesByEngine = new Map();
  let lockedMultiturn = null;
  let lockedCancel = false;
  let lockedColdResume = false;
  let capabilityPromise = null;
  let closed = false;
  const check = id => {
    if (!enabled || closed) throw new Error('Offline OpenBox is disabled');
    if (!Object.hasOwn(ENGINES, id)) throw new Error('Invalid offline OpenBox engine');
  };
  // Probe the already verified Host binary only; this does not launch an ACP
  // session or touch native account state. Lock the result for this process.
  const ensurePupuToolsCapabilities = async id => {
    if (!pupuTools || closed) throw new Error('OPENBOX_TOOLS_UNAVAILABLE');
    if (lockedMultiturn === null && !capabilityPromise) capabilityPromise = (async () => {
      const resources = production ? (await production.root()).root : path.join(resourcesPath, 'openbox-acp');
      if (!production) verifyBundle(resources, true);
      let stdout;
      try {
        ({ stdout } = await executeCapabilities(path.join(resources, 'openbox-host'), ['--offline-capabilities'], {
          timeout: 5000, maxBuffer: 4096, cwd: resources, env: { PATH: '/usr/bin:/bin' },
        }));
      } catch (_) { lockedMultiturn = false; return false; }
      let value;
      try { value = JSON.parse(stdout); } catch (_) { lockedMultiturn = false; return false; }
      lockedMultiturn = Boolean(value && typeof value === 'object' && !Array.isArray(value)
        && ['pupu_tools_multiturn,schema','pupu_tools_cancel,pupu_tools_multiturn,schema','pupu_tools_cancel,pupu_tools_cold_resume,pupu_tools_multiturn,schema'].includes(Object.keys(value).sort().join(','))
        && value.schema === 'openbox.offline.capabilities.v1' && value.pupu_tools_multiturn === true);
      lockedCancel = Boolean(lockedMultiturn && value.pupu_tools_cancel === 1);
      lockedColdResume = Boolean(lockedMultiturn && value.pupu_tools_cold_resume === 1);
      if (Object.hasOwn(value || {}, 'pupu_tools_cold_resume') && ![0, 1].includes(value.pupu_tools_cold_resume)) { lockedMultiturn = false; lockedCancel = false; lockedColdResume = false; }
      if (Object.hasOwn(value || {}, 'pupu_tools_cancel') && value.pupu_tools_cancel !== 1) { lockedMultiturn = false; lockedCancel = false; }
      return lockedMultiturn;
    })();
    if (capabilityPromise) { try { await capabilityPromise; } finally { capabilityPromise = null; } }
    if (coldRequested && id !== undefined) {
      if (!lockedMultiturn || !lockedCancel || !lockedColdResume) throw new Error('OPENBOX_TOOLS_UNAVAILABLE');
      await dispatchRequest('__tool_capabilities', {}, id, true);
    }
    return lockedMultiturn;
  };
  const status = async () => {
    if (!enabled || closed) return { enabled: false, engines: [] };
    if (production) {
      try { await production.root(); }
      catch (_) { return { enabled:false, engines:[] }; }
    }
    if (pupuTools) { try { await ensurePupuToolsCapabilities(); } catch (_) { /* keep the old one-turn gate */ } }
    let toolExecution = false;
    if (pupuTools && typeof backendFeatures === 'function') {
      try { toolExecution = (await backendFeatures())?.tool_execution === 2; } catch (_) { /* unavailable until the sidecar is ready */ }
    }
    const engines = await Promise.all(Object.entries(ENGINES).map(async ([id, version]) => {
      let installed = false;
      try { await verifyManagedBundle({ profileDir, engine: id }); installed = true; } catch (_) {}
      return { id, installed, version };
    }));
    return {
      enabled: true, engines,
      ...(terminal ? { service: 'official' } : {}),
      ...(toolEnabled && !pupuTools ? { tool_options: [{ id: 'sha256_bytes', name: 'SHA-256' }] } : {}),
      ...(pupuTools ? { pupu_tools: true } : {}),
      ...(toolExecution ? { pupu_tool_execution: 2 } : {}),
      ...(chatTool && pupuTools ? { fixture_engines: { schema: 'openbox.fixture-engines.v1', ids: engines.filter(item => item.installed).map(item => item.id) } } : {}),
      ...(pupuTools && lockedMultiturn === true ? { pupu_tools_multiturn: true } : {}),
      ...(pupuTools && lockedCancel ? { pupu_tools_cancel: 1 } : {}),
      ...(skillEnabled ? { skill_enabled: true } : {}),
    };
  };
  // Serialize installation and launch admission for the same engine only. The
  // request promise itself runs outside this queue so polls and responses remain
  // independent once the owned Host has been activated.
  const activate = (id, work) => {
    const previous = activationQueues.get(id) || Promise.resolve();
    const next = previous.catch(() => {}).then(() => { check(id); return work(); });
    activationQueues.set(id, next);
    next.then(() => { if (activationQueues.get(id) === next) activationQueues.delete(id); },
      () => { if (activationQueues.get(id) === next) activationQueues.delete(id); });
    return next;
  };
  const install = async id => {
    check(id);
    await activate(id, async () => {
      if (hosts.has(id)) {
        const assets = await verifyManagedBundle({ profileDir, engine: id });
        check(id);
        if (assets !== activeAssets.get(id)) throw new Error('Running offline Host bundle changed');
        return;
      }
      await ensureManagedBundle({ profileDir, engine: id });
      check(id);
    });
    return status();
  };
  const uninstall = async id => {
    check(id);
    await activate(id, async () => {
      if (hosts.has(id)) throw new Error('OPENBOX_ENGINE_BUSY: Restart PuPu before uninstalling this engine');
      const remove = () => uninstallManagedBundle({ profileDir, engine: id });
      if (terminal) await terminal.withLease(id, remove);
      else await remove();
    });
    return status();
  };
  const dispatchRequest = async (action, payload, id, internal) => {
    check(id);
    if (payload && Object.hasOwn(payload, 'tool_id')
      && (!toolEnabled || action !== 'start' || payload.tool_id !== 'sha256_bytes')) {
      throw new Error(terminal ? 'OPENBOX_TOOL_SELECTION_UNAVAILABLE' : 'Invalid CLI tool selection');
    }
    const started = await activate(id, async () => {
      const assets = await verifyManagedBundle({ profileDir, engine: id });
      check(id);
      const dispatch = async () => {
        let host = hosts.get(id);
        const firstRequest = !host;
        if (firstRequest) {
          const hostEnv = { PUPU_OPENBOX_OFFLINE: '1', PUPU_OPENBOX_OFFLINE_ENGINE: id };
          const officialState = terminal ? await terminal.chatState(id) : undefined;
          check(id);
          if (!terminal) hostEnv.PUPU_OPENBOX_OFFLINE_MODEL_PORT = ports[id];
          host = production ? await production.createHost(id, officialState, assets)
            : createOfflineHost({ app, env: hostEnv, resourcesPath, spawnProcess, managedAssets: assets, officialState, chatTool, officialCapabilities, coldResume: coldRequested });
          if (!host.enabled) throw new Error('Offline Host startup failed');
          hosts.set(id, host);
          activeAssets.set(id, assets);
        }
        try {
          if (internal && action === '__media_capabilities') return await host.mediaCapabilities();
          if (pupuTools && ((action === 'start' && payload?.tool_binding) || (internal && action === '__tool_capabilities')) && !capabilitiesByEngine.has(id)) {
            let actual;
            try { actual = await host.capabilities(); } catch (_) { throw new Error('OPENBOX_TOOLS_UNAVAILABLE'); }
            if (actual !== lockedMultiturn) throw new Error('OPENBOX_TOOLS_UNAVAILABLE');
            // The binary describes potential support; the launched instance is
            // deliberately default-off. An unsolicited enabled instance is unsafe.
            if (Boolean(host.pupuToolsCancel) !== lockedCancel || Boolean(host.pupuToolsColdResume) !== coldRequested) throw new Error('OPENBOX_TOOLS_UNAVAILABLE');
            capabilitiesByEngine.set(id, actual);
          }
          if (internal && action === '__tool_capabilities') return true;
          if (!internal && action === 'start' && !questionCapabilitiesByEngine.has(id)) {
            let supported = false;
            try { supported = typeof host.questionCapabilities === 'function' && await host.questionCapabilities() === true; }
            catch (_) { throw new Error('OPENBOX_QUESTION_UNAVAILABLE'); }
            if (supported) {
              let features; try { features = await backendFeatures(); } catch (_) { throw new Error('OPENBOX_QUESTION_UNAVAILABLE'); }
              if (features?.question_history !== 1) throw new Error('OPENBOX_QUESTION_UNAVAILABLE');
            }
            questionCapabilitiesByEngine.set(id, supported);
          }
          if (action === 'question_respond' && questionCapabilitiesByEngine.get(id) !== true) throw new Error('OPENBOX_QUESTION_UNAVAILABLE');
          const response = await (internal ? host.executorRequest(action, payload) : host.request(action, payload));
          if (!internal && ['start', 'poll'].includes(action) && questionCapabilitiesByEngine.get(id) === true) return { ...response, question_supported: true };
          return response;
        } catch (error) {
          if (terminal && firstRequest && ['OPENBOX_AUTH_REQUIRED', 'OPENBOX_TOOLS_UNAVAILABLE', 'OPENBOX_QUESTION_UNAVAILABLE'].includes(error.message)) {
            // This Host had no earlier turns and rejected the input before dispatch.
            host.close();
            hosts.delete(id);
            activeAssets.delete(id);
            capabilitiesByEngine.delete(id);
            questionCapabilitiesByEngine.delete(id);
          }
          throw error;
        }
      };
      if (terminal && action === 'start') {
        // Host activation and initial dispatch may not race a native login.
        return { result: await terminal.withLease(id, dispatch) };
      }
      // Keep ordinary polling and the fixture route outside the admission queue.
      return { result: dispatch() };
    });
    return started.result;
  };
  const request = (action, payload, id) => {
    if (typeof action !== 'string' || action.startsWith('__')) throw new Error('Invalid offline action');
    return dispatchRequest(action, payload, id, false);
  };
  const getMediaCapabilities = id => dispatchRequest('__media_capabilities', {}, id, true);
  const getColdAuthority = id => {
    check(id);
    if (!coldRequested || !capabilitiesByEngine.has(id) || typeof process.getuid !== 'function') throw new Error('OPENBOX_TOOLS_UNAVAILABLE');
    return { principal: { kind: 'local-os-profile', uid: process.getuid(), profile: fs.realpathSync(profileDir) },
      provider: { kind: 'offline-loopback-fixture', engine: id, port: Number(ports[id]) } };
  };
  const executorRequest = (action, payload, id) => {
    if (!pupuTools || !['claim', 'update', 'decision'].includes(action)) throw new Error('PuPu tools are disabled');
    check(id);
    const host = hosts.get(id);
    if (!host) throw new Error('PuPu tool Host is unavailable');
    return host.executorRequest(action, payload);
  };
  const officialAction = (id, action, modelId) => {
    check(id);
    if (!terminal) throw new Error('Official CLI preview is disabled');
    return activate(id, async () => {
      if (production) await production.engine(id);
      const assets = await verifyManagedBundle({ profileDir, engine: id });
      check(id);
      if (action === 'inspect') return terminal.inspect(id, assets, modelId);
      if (hosts.has(id)) throw new Error('OPENBOX_ENGINE_BUSY: Restart PuPu before changing the CLI sign-in');
      return terminal.login(id, assets);
    });
  };
  const close = () => { closed = true; for (const host of hosts.values()) host.close(); };
  return {
    enabled, skillEnabled, pupuTools, get pupuToolsMultiturn() { return pupuTools && lockedMultiturn === true; }, get pupuToolsCancel() { return pupuTools && lockedCancel; }, get pupuToolsColdRequested() { return coldRequested; }, get pupuToolsColdResume() { return coldRequested && capabilitiesByEngine.size > 0; },
    ensurePupuToolsCapabilities, status, install, uninstall, request, getMediaCapabilities, getColdAuthority, executorRequest, close,
    connect: (id) => officialAction(id, 'login'),
    inspect: (id, modelId) => officialAction(id, 'inspect', modelId),
  };
}
module.exports = { createManagedOfflineHost };

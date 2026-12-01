// Explicitly opted-in, packaged developer acceptance only. Never accepts a path
// or endpoint from the renderer; model fixture ports are local launch settings.
const path = require('path');
const { createOfflineHost, verifyBundle } = require('./offline');
const { ensureManagedBundle, verifyManagedBundle, uninstallManagedBundle } = require('./managed_bundle');

const { createOfficialTerminal } = require('./official_terminal');

const ENGINES = { codex: '2.12.1', claude: '0.113.0' };
function createManagedOfflineHost({ app, env = process.env, resourcesPath = process.resourcesPath, spawnProcess, openPath }) {
  const profileDir = app.getPath('userData');
  const official = env.PUPU_OPENBOX_OFFICIAL_QA === '1';
  const chatTool = env.PUPU_OPENBOX_CHAT_TOOL_QA === '1';
  const officialCapabilities = env.PUPU_OPENBOX_OFFICIAL_CHAT_CAPABILITIES_QA === '1';
  const ports = {};
  let enabled = Boolean(app.isPackaged && env.PUPU_OPENBOX_OFFLINE === '1' && env.PUPU_OPENBOX_MANAGED_OFFLINE === '1' && resourcesPath);
  if (officialCapabilities && !official) enabled = false;
  if (chatTool) {
    enabled = enabled && !official && path.isAbsolute(profileDir)
      && env.PUPU_OPENBOX_CHAT_TOOL_PROFILE === profileDir && path.basename(profileDir) === 'tools-profile';
  }
  if (official) {
    enabled = enabled && path.isAbsolute(profileDir) && env.PUPU_OPENBOX_OFFICIAL_PROFILE === profileDir
      && path.basename(profileDir) === 'official-profile'
      && !env.PUPU_OPENBOX_CODEX_MODEL_PORT && !env.PUPU_OPENBOX_CLAUDE_MODEL_PORT
      && !env.PUPU_OPENBOX_OFFLINE_MODEL_PORT
      && typeof openPath === 'function';
  } else {
    for (const id of Object.keys(ENGINES)) {
      const value = env[`PUPU_OPENBOX_${id.toUpperCase()}_MODEL_PORT`];
      if (!/^[1-9][0-9]{0,4}$/.test(value || '') || Number(value) > 65535) enabled = false;
      ports[id] = value;
    }
    if (ports.codex === ports.claude) enabled = false;
  }
  if (enabled) {
    try { verifyBundle(path.join(resourcesPath, 'openbox-acp'), true); } catch (_) { enabled = false; }
  }
  // Do not allow the sidecar's offline routes to activate after failed admission.
  if (!enabled && app.isPackaged) delete env.PUPU_OPENBOX_OFFLINE;
  const toolEnabled = enabled && (chatTool || officialCapabilities);
  const skillEnabled = enabled && (officialCapabilities || (chatTool && env.PUPU_OPENBOX_CHAT_SKILL_QA === '1'));
  const pupuTools = enabled && officialCapabilities && env.PUPU_OPENBOX_PUPU_TOOLS_QA === '1';
  if (app.isPackaged) {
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
  let closed = false;
  const check = id => {
    if (!enabled || closed) throw new Error('Offline OpenBox is disabled');
    if (!Object.hasOwn(ENGINES, id)) throw new Error('Invalid offline OpenBox engine');
  };
  const status = async () => {
    if (!enabled || closed) return { enabled: false, engines: [] };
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
          host = createOfflineHost({ app, env: hostEnv, resourcesPath, spawnProcess, managedAssets: assets, officialState, chatTool, officialCapabilities });
          if (!host.enabled) throw new Error('Offline Host startup failed');
          hosts.set(id, host);
          activeAssets.set(id, assets);
        }
        try {
          return await (internal ? host.executorRequest(action, payload) : host.request(action, payload));
        } catch (error) {
          if (terminal && firstRequest && error.message === 'OPENBOX_AUTH_REQUIRED') {
            // This Host had no earlier turns and rejected the input before dispatch.
            host.close();
            hosts.delete(id);
            activeAssets.delete(id);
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
  const request = (action, payload, id) => dispatchRequest(action, payload, id, false);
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
      const assets = await verifyManagedBundle({ profileDir, engine: id });
      check(id);
      if (action === 'inspect') return terminal.inspect(id, assets, modelId);
      if (hosts.has(id)) throw new Error('OPENBOX_ENGINE_BUSY: Restart PuPu before changing the CLI sign-in');
      return terminal.login(id, assets);
    });
  };
  const close = () => { closed = true; for (const host of hosts.values()) host.close(); };
  return {
    enabled, skillEnabled, pupuTools, status, install, uninstall, request, executorRequest, close,
    connect: (id) => officialAction(id, 'login'),
    inspect: (id, modelId) => officialAction(id, 'inspect', modelId),
  };
}
module.exports = { createManagedOfflineHost };

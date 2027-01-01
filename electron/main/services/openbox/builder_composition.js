// Production composition for explicit Agent Builder sessions. All selectors
// below are Main-owned. The preload accepts only the closed commands.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { checkBuilderTestCommand } = require('../unchain/builder_tests');
const { validateCliAuthoringReply } = require('../unchain/cli_authoring_transport');
const { createBuilderTestRuntime } = require('./cli_builder_core');
const { createCliBuilderRunLedger } = require('./cli_builder_run_ledger');
const { readBuilderRelease, launchBuilderHost } = require('./builder_release');
const { createOfficialTerminal } = require('./official_terminal');
const { ensureManagedBundle, uninstallManagedBundle } = require('./managed_bundle');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const supported = ['claude', 'codex'];
const fail = (reason = 'harness_unavailable') => Object.assign(new Error('Check this CLI in Models.'), {
  code: 'builder_cli_' + reason, status: 409,
});
const check = flag => { if (!flag) throw fail(); };
const closed = (input, shape) => input && Object.getPrototypeOf(input) === Object.prototype
  && Object.keys(input).sort().join(',') === shape;

// This is intentionally not the QA bridge. Every request is addressed to
// the existing sidecar generation using its private auth header.
function builderToolClient({ baseUrl, authToken, toolAuthority, pid, protocol, fetchImpl = globalThis.fetch }) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(baseUrl) || !authToken
    || !/^[a-f0-9]{64}$/.test(toolAuthority) || !Number.isSafeInteger(pid) || pid < 1 || !/^sha256:[a-f0-9]{64}$/.test(protocol)) throw fail();
  return async (action, body) => {
    check(['prepare','call','respond','poll','close'].includes(action));
    const response = await fetchImpl(baseUrl + '/api/builder/cli-tools/v1/' + action, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { 'x-unchain-auth': authToken, 'x-pupu-cli-tools-auth': toolAuthority, 'content-type': 'application/json', 'x-pupu-runtime': protocol },
      body: JSON.stringify(body),
    });
    if (!response.ok || response.headers.get('x-pupu-cli-tools-auth-version') !== '1' || response.headers.get('x-pupu-runtime') !== protocol
      || response.headers.get('x-pupu-pid') !== String(pid)) {
      await response.body?.cancel();
      throw fail();
    }
    return require('./bounded_json').boundedJson(response, 8 * 1024 * 1024);
  };
}

// PyInstaller's one-file launcher owns the child handle, but its worker owns
// HTTP. Pin the actual worker to this launch before any effectful tool calls.
function createPackagedBuilderTools({ resourcesPath = process.resourcesPath,
  fetchImpl = globalThis.fetch, execute = require('node:util').promisify(require('node:child_process').execFile) } = {}) {
  const launches = new WeakMap();
  const alive = child => child && Number.isSafeInteger(child.pid) && child.pid > 1
    && child.exitCode === null && child.signalCode === null && !child.killed;
  async function resolveWorker({ child, baseUrl, authToken, toolAuthority, protocol }) {
    const binary = path.join(resourcesPath, 'unchain_runtime', 'dist', 'macos', 'unchain-server');
    check(child.spawnfile === binary && /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(baseUrl)
      && authToken && /^sha256:[a-f0-9]{64}$/.test(protocol));
    const response = await fetchImpl(baseUrl + '/api/openbox/features/provenance/v1', {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(8000), headers: { 'x-unchain-auth': authToken },
    });
    const info = await require('./bounded_json').boundedJson(response, 64 * 1024);
    check(info?.schema === 'openbox.features.provenance.v1' && info.runtime_manifest_digest === protocol
      && Number.isSafeInteger(info.pid) && info.pid > 1 && typeof info.tools_file === 'string');
    const root = path.dirname(info.tools_file);
    check(path.isAbsolute(root) && /^_MEI[a-zA-Z0-9_]+$/.test(path.basename(root))
      && info.tools_file === path.join(root, 'route_openbox_tools.py')
      && info.unchain_file === path.join(root, 'unchain/__init__.py')
      && info.runtime_protocol_file === path.join(root, 'unchain/runtime/runtime_protocol.py'));
    const { stdout } = await execute('/bin/ps', ['-ww', '-p', String(info.pid), '-o', 'ppid=,comm='],
      { timeout: 3000, maxBuffer: 16384 });
    const row = stdout.trim().match(/^(\d+)\s+(.+)$/);
    check(alive(child) && row && row[2] === binary && (info.pid === child.pid || Number(row[1]) === child.pid));
    return builderToolClient({ baseUrl, authToken, toolAuthority, pid: info.pid, protocol, fetchImpl });
  }
  return async (context, action, body) => {
    const { child, baseUrl, authToken, toolAuthority, protocol } = context;
    check(alive(child) && /^[a-f0-9]{64}$/.test(toolAuthority));
    let held = launches.get(child);
    if (!held) {
      check(action === 'prepare');
      held = { baseUrl, authToken, toolAuthority, protocol, client: resolveWorker(context) };
      launches.set(child, held);
      held.client.catch(() => launches.delete(child));
    }
    check(held.baseUrl === baseUrl && held.authToken === authToken && held.toolAuthority === toolAuthority && held.protocol === protocol);
    const client = await held.client;
    check(alive(child));
    const result = await client(action, body);
    check(alive(child));
    return result;
  };
}

function createBuilderComposition({ app, openPath, settings, runtime, loadAuthoring, tools,
  resourcesPath = process.resourcesPath, readRelease = readBuilderRelease, launch = launchBuilderHost,
  terminalFactory = createOfficialTerminal, install = ensureManagedBundle, uninstall = uninstallManagedBundle, isEngineBusy = () => false }) {
  const profileDir = app.getPath('userData');
  const shutdown = new AbortController();
  const lanes = new Map();
  const sessions = new Map();
  const working = new Set();
  const catalog = new Map();
  const loginAttempts = new Map();
  const generation = randomUUID();
  let selection;
  let ledger;
  let terminal;
  function admitted() {
    if (shutdown.signal.aborted || !app.isPackaged
      || !resourcesPath || !fs.existsSync(path.join(resourcesPath, 'openbox-acp', 'builder-admission.json'))) {
      return Promise.resolve(null);
    }
    if (!selection) selection = readRelease({ packaged: true, profileDir, resourcesPath,
      appVersion: app.getVersion(), platform: process.platform, arch: process.arch }).then(release => {
      terminal = terminalFactory({ profileDir, resources: release.root, openPath });
      return release;
    }).catch(() => null);
    return selection;
  }
  const live = () => check(!shutdown.signal.aborted);
  const actor = engine => hash(['local', process.getuid?.(), fs.realpathSync(profileDir), engine, generation]);
  const resolveWorkspace = async id => {
    const snapshot = settings.getBootstrapSnapshot();
    const workspaces = snapshot?.available === true && snapshot.namespaces?.runtime?.workspaces;
    const matches = Array.isArray(workspaces) ? workspaces.filter(row => row?.id === id && typeof row.path === 'string') : [];
    if (matches.length !== 1) throw fail('workspace');
    const value = await runtime.validateWorkspaceRootPath(matches[0].path);
    if (!value?.valid || !value.resolvedPath || value.resolvedPath === '/' ||
      fs.realpathSync(value.resolvedPath) !== value.resolvedPath) throw fail('workspace');
    return value;
  };
  async function exclusive(engine, op) {
    if (working.has(engine)) throw fail('busy');
    working.add(engine);
    try { return await op(); } finally { working.delete(engine); }
  }
  const verify = async (release, engine) => {
    try { return await release.launch(engine); }
    catch (error) { throw fail(error.code === 'OPENBOX_RELEASE_CACHE_MISSING' ? 'not_installed' : 'invalid_package'); }
  };
  async function inspectEngine(release, engine, modelId) {
    const verified = await verify(release, engine);
    const inspected = await terminal.inspect(engine, verified.managedAssets, modelId);
    const result = { ...inspected, state: inspected.auth === 'authenticated'
      ? (inspected.metadata_status === 'available' && inspected.model_options?.length ? 'ready' : 'models_unavailable')
      : inspected.auth === 'unauthenticated' ? 'sign_in' : 'unconfirmed' };
    catalog.set(engine, result);
    return result;
  }
  async function manage(input) {
    if (closed(input, 'op') && ['status', 'catalog'].includes(input.op)) {
      const release = await admitted();
      if (!release) return { available: false, engines: [] };
      const engines = await Promise.all(supported.map(async engine => {
        try {
          await verify(release, engine);
          if (input.op === 'catalog' && !catalog.has(engine) && !working.has(engine)) {
            await exclusive(engine, () => inspectEngine(release, engine));
          }
          return { engine, state: 'installed', ...catalog.get(engine) };
        }
        catch (error) { return { engine, state: error.code === 'builder_cli_not_installed' ? 'missing' : 'invalid' }; }
      }));
      return { available: true, engines };
    }
    const loginStatus = closed(input, 'attempt_id,engine,op') && input.op === 'login_status';
    const modelInspection = closed(input, 'engine,model_id,op') && input.op === 'inspect'
      && typeof input.model_id === 'string' && input.model_id.length > 0 && input.model_id.length <= 256;
    check(loginStatus || modelInspection || closed(input, 'engine,op'));
    const { engine, op } = input;
    check(supported.includes(engine) && ['install','uninstall','login','inspect','login_status'].includes(op));
    const release = await admitted();
    check(release);
    return exclusive(engine, async () => {
      live();
      if (op === 'login_status') {
        const held = loginAttempts.get(engine);
        check(held && held.id === input.attempt_id);
        if (held.result) return held.result;
        const reply = await terminal.loginStatus(engine, held.id);
        if (reply.state === 'connecting') return reply;
        held.result = reply.state === 'checking' ? await inspectEngine(release, engine) : reply;
        return held.result;
      }
      if (op !== 'inspect' && (lanes.get(engine)?.started || isEngineBusy(engine))) throw fail('busy');
      const options = { profileDir, engine };
      if (op === 'uninstall') {
        await terminal.withLease(engine, () => uninstall(options));
        catalog.delete(engine);
        loginAttempts.delete(engine);
        return { state: 'missing' };
      }
      if (op === 'install') await install(options);
      const verified = await verify(release, engine);
      live();
      if (op === 'login') {
        const login = await terminal.login(engine, verified.managedAssets);
        check(typeof login.attempt_id === 'string' && /^[a-f0-9-]{36}$/.test(login.attempt_id));
        loginAttempts.set(engine, { id: login.attempt_id });
        return { state: 'connecting', attempt_id: login.attempt_id };
      }
      if (op === 'install') return inspectEngine(release, engine);
      return inspectEngine(release, engine, input.model_id);
    });
  }
  function laneFor(engine, release) {
    if (lanes.has(engine)) return lanes.get(engine);
    const actorDigest = actor(engine);
    const policyDigest = hash(['builder-core-v1', engine, engine === 'codex' ? 'read-only' : 'default', release.protocol]);
    const bundleDigest = release.digest;
    const lane = { started: false, lease: null };
    if (!ledger) ledger = createCliBuilderRunLedger(profileDir);
    // The runtime can open a saved definition without starting the Host.
    // A dead or replaced Host never acquires a new lease through a read.
    const withHost = method => (...args) => {
      live();
      check(lane.lease && actor(engine) === actorDigest);
      return lane.lease[method](...args);
    };
    const lease = { engine };
    for (const method of ['request','executorRequest','readQuestionCapabilities','readRuntime','matchesRuntime','allowsBuilderStart']) {
      lease[method] = withHost(method);
    }
    lane.runtime = createBuilderTestRuntime({ ledger, lease, loadAuthoring, resolveWorkspace, actorDigest, policyDigest,
      bundleDigest, unchain: { openboxTools: (action, body) => tools(release.protocol, action, body) } });
    lane.start = async request => exclusive(engine, async () => {
      // Reject legacy options and oversize v1 inputs before even inspecting an account.
      if (!closed(request.inputs, 'message') || typeof request.inputs.message !== 'string'
        || !request.inputs.message.trim() || Buffer.byteLength(request.inputs.message) > 4096
        || ['fallback_model','memory_agent_config','use_default_workspace'].some(key => Object.hasOwn(request, key))) {
        throw Object.assign(fail(), { code: 'builder_test_command_refused' });
      }
      const saved = validateCliAuthoringReply({ id: request.resource_id }, await loadAuthoring(request.resource_id));
      check(saved.cli_harness?.engine === engine && !saved.cli_harness.credential_ref
        && !saved.cli_harness.workspace_ref && actor(engine) === actorDigest);
      if (saved.resource.edit_token !== request.expected_edit_token) throw Object.assign(fail(), { code: 'test_save_required' });
      if (request.toolkits.length !== 1 || !['CoreToolkit','core'].includes(request.toolkits[0])
        || !request.workspace_id) throw fail('workspace');
      await resolveWorkspace(request.workspace_id);
      const verified = await verify(release, engine);
      live();
      const inspected = await terminal.inspect(engine, verified.managedAssets, saved.cli_harness.model_id);
      if (inspected.auth !== 'authenticated') throw fail(inspected.auth === 'unauthenticated' ? 'sign_in' : 'unconfirmed');
      if (saved.cli_harness.model_id && (inspected.inspected_model !== saved.cli_harness.model_id
        || !inspected.model_options.some(item => item.id === saved.cli_harness.model_id))) throw fail('model_unavailable');
      if (saved.cli_harness.reasoning_effort && !inspected.reasoning_option?.options
        .some(item => item.value === saved.cli_harness.reasoning_effort)) throw fail('effort_unavailable');
      live();
      return terminal.withLease(engine, async () => {
        const current = await verify(release, engine);
        live();
        check(current.managedAssets === verified.managedAssets && current.engine === engine);
        if (!lane.started) {
          const state = await terminal.chatState(engine);
          live();
          lane.lease = await launch({ release: current, state, policyDigest, bundleDigest, signal: shutdown.signal,
            authorize: run => !shutdown.signal.aborted && run.engine === engine && actor(engine) === actorDigest });
          lane.started = true;
        }
        live();
        return lane.runtime.command(request);
      });
    });
    lanes.set(engine, lane);
    return lane;
  }
  async function command(payload) {
    const request = checkBuilderTestCommand(payload);
    live();
    if (request.op === 'open') {
      const release = await admitted();
      check(release && request.kind === 'agent');
      const saved = validateCliAuthoringReply({ id: request.resource_id }, await loadAuthoring(request.resource_id));
      const choice = saved.cli_harness;
      check(supported.includes(choice?.engine) && !choice.credential_ref && !choice.workspace_ref);
      await verify(release, choice.engine);
      live();
      const lane = laneFor(choice.engine, release);
      const result = await lane.runtime.command(request);
      sessions.set(result.session.id, { lane, id: request.resource_id });
      return result;
    }
    const held = sessions.get(request.session_id);
    check(held && held.id === request.resource_id);
    if (request.op === 'start') return held.lane.start(request);
    return held.lane.runtime.command(request);
  }
  const protect = fn => async input => {
    try { return await fn(input); }
    catch (error) {
      if (/^(builder_cli_[a-z_]+|test_save_required|builder_test_command_refused)$/.test(error?.code)) throw error;
      throw fail();
    }
  };
  return {
    manage: protect(manage), command: protect(command), protocol: async () => (await admitted())?.protocol,
    async close() {
      shutdown.abort();
      sessions.clear();
      await Promise.allSettled([...lanes.values()].map(lane => lane.runtime.close()));
      lanes.clear();
    },
  };
}
module.exports = { createBuilderComposition, builderToolClient, createPackagedBuilderTools };

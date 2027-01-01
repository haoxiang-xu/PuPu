jest.mock('../../main/services/openbox/offline', () => ({ verifyBundle: jest.fn(), createOfflineHost: jest.fn() }));
jest.mock('../../main/services/openbox/managed_bundle', () => ({ ensureManagedBundle: jest.fn(), verifyManagedBundle: jest.fn(), uninstallManagedBundle: jest.fn() }));
const { createOfflineHost, verifyBundle } = require('../../main/services/openbox/offline');
const { ensureManagedBundle, verifyManagedBundle, uninstallManagedBundle } = require('../../main/services/openbox/managed_bundle');
const { createManagedOfflineHost } = require('../../main/services/openbox/managed_offline');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

describe('managed offline bridge', () => {
  let env, children;
  beforeEach(() => {
    jest.clearAllMocks();
    env = { PUPU_OPENBOX_OFFLINE: '1', PUPU_OPENBOX_MANAGED_OFFLINE: '1', PUPU_OPENBOX_CODEX_MODEL_PORT: '1234', PUPU_OPENBOX_CLAUDE_MODEL_PORT: '5678' };
    children = [];
    createOfflineHost.mockImplementation(() => { const child = { enabled: true, request: jest.fn(async () => ({ ok: true })), close: jest.fn() }; children.push(child); return child; });
    verifyManagedBundle.mockImplementation(async ({ engine }) => `/profile/openbox-managed/${engine}/assets`);
    ensureManagedBundle.mockResolvedValue('/assets');
  });
  const make = () => createManagedOfflineHost({ app: { isPackaged: true, getPath: () => '/profile' }, env, resourcesPath: '/resources' });
  test('isolates both engines and closes both owned children', async () => {
    const host = make();
    expect(await host.status()).toEqual({ enabled: true, engines: [{ id: 'codex', installed: true, version: '2.12.1' }, { id: 'claude', installed: true, version: '0.113.0' }] });
    await host.install('codex');
    expect(ensureManagedBundle).toHaveBeenCalledWith({ profileDir: '/profile', engine: 'codex' });
    await host.request('poll', { run_id: 'a' }, 'codex');
    await host.request('poll', { run_id: 'b' }, 'claude');
    await host.request('poll', { run_id: 'c' }, 'codex');
    expect(createOfflineHost).toHaveBeenCalledTimes(2);
    expect(createOfflineHost.mock.calls[0][0].managedAssets).toBe('/profile/openbox-managed/codex/assets');
    expect(createOfflineHost.mock.calls[1][0].env.PUPU_OPENBOX_OFFLINE_MODEL_PORT).toBe('5678');
    expect(children[0].request).toHaveBeenCalledTimes(2);
    host.close();
    expect(children.every(child => child.close.mock.calls.length === 1)).toBe(true);
    await expect(host.request('poll', {}, 'codex')).rejects.toThrow('disabled');
  });
  test('rejects invalid identity and unverified bundles', async () => {
    const host = make();
    await expect(host.request('poll', {}, '../codex')).rejects.toThrow('engine');
    verifyManagedBundle.mockRejectedValue(new Error('corrupt'));
    await expect(host.request('poll', {}, 'codex')).rejects.toThrow('corrupt');
    expect(createOfflineHost).not.toHaveBeenCalled();
  });
  test('serializes install against same-engine activation without blocking the other engine', async () => {
    let finishInstall;
    const installing = new Promise(resolve => { finishInstall = resolve; });
    ensureManagedBundle.mockReturnValue(installing);
    const host = make();
    const install = host.install('codex');
    const codex = host.request('poll', {}, 'codex');
    await host.request('poll', {}, 'claude');
    expect(createOfflineHost).toHaveBeenCalledTimes(1);
    expect(createOfflineHost.mock.calls[0][0].env.PUPU_OPENBOX_OFFLINE_ENGINE).toBe('claude');
    finishInstall('/assets');
    await install;
    await codex;
    expect(createOfflineHost).toHaveBeenCalledTimes(2);
    await expect(host.install('codex')).resolves.toMatchObject({ enabled: true });
    expect(ensureManagedBundle).toHaveBeenCalledTimes(1);
  });
  test('reinstall of running engine verifies the same assets and fails closed on change', async () => {
    const host = make();
    await host.request('poll', {}, 'codex');
    await expect(host.install('codex')).resolves.toEqual({ enabled: true, engines: [
      { id: 'codex', installed: true, version: '2.12.1' },
      { id: 'claude', installed: true, version: '0.113.0' },
    ] });
    expect(ensureManagedBundle).not.toHaveBeenCalled();
    verifyManagedBundle.mockResolvedValueOnce('/different/assets');
    await expect(host.install('codex')).rejects.toThrow('bundle changed');
    verifyManagedBundle.mockRejectedValueOnce(new Error('corrupt'));
    await expect(host.install('codex')).rejects.toThrow('corrupt');
    expect(ensureManagedBundle).not.toHaveBeenCalled();
  });
  test('closing during install or verification prevents a later Host launch', async () => {
    let finishInstall;
    ensureManagedBundle.mockReturnValue(new Promise(resolve => { finishInstall = resolve; }));
    const host = make();
    const install = host.install('codex');
    const queued = host.request('poll', {}, 'codex');
    await Promise.resolve();
    await Promise.resolve();
    host.close();
    finishInstall('/assets');
    await expect(install).rejects.toThrow('disabled');
    await expect(queued).rejects.toThrow('disabled');
    expect(createOfflineHost).not.toHaveBeenCalled();

    let finishVerify;
    verifyManagedBundle.mockReturnValue(new Promise(resolve => { finishVerify = resolve; }));
    const another = make();
    const pending = another.request('poll', {}, 'claude');
    await Promise.resolve();
    await Promise.resolve();
    another.close();
    finishVerify('/assets');
    await expect(pending).rejects.toThrow('disabled');
    expect(createOfflineHost).not.toHaveBeenCalled();
  });
  test('an in-flight request does not block other requests after activation', async () => {
    let finishRequest;
    createOfflineHost.mockImplementation(() => ({ enabled: true, close: jest.fn(), request: jest.fn()
      .mockReturnValueOnce(new Promise(resolve => { finishRequest = resolve; }))
      .mockResolvedValueOnce({ ok: 'second' }) }));
    const host = make();
    const first = host.request('poll', {}, 'codex');
    await expect(host.request('respond', {}, 'codex')).resolves.toEqual({ ok: 'second' });
    finishRequest({ ok: 'first' });
    await expect(first).resolves.toEqual({ ok: 'first' });
  });
  test('serializes uninstall with activation and refuses an activated Host', async () => {
    let finish;
    uninstallManagedBundle.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const host = make();
    const removal = host.uninstall('codex');
    const request = host.request('poll', {}, 'codex');
    await Promise.resolve(); await Promise.resolve();
    expect(createOfflineHost).not.toHaveBeenCalled();
    finish();
    await removal;
    await request;
    await expect(host.uninstall('codex')).rejects.toThrow('OPENBOX_ENGINE_BUSY');
    expect(uninstallManagedBundle).toHaveBeenCalledTimes(1);
    await expect(host.uninstall('../codex')).rejects.toThrow('engine');
  });
  test('fails closed for shared ports or changed infrastructure', () => {
    env.PUPU_OPENBOX_CLAUDE_MODEL_PORT = '1234';
    expect(make().enabled).toBe(false);
    expect(env.PUPU_OPENBOX_OFFLINE).toBeUndefined();
    env.PUPU_OPENBOX_OFFLINE = '1'; env.PUPU_OPENBOX_CLAUDE_MODEL_PORT = '5678';
    verifyBundle.mockImplementationOnce(() => { throw new Error('changed'); });
    expect(make().enabled).toBe(false);
  });

  test('only the dedicated offline tools profile can select a fixed capability', async () => {
    await expect(make().request('start', { tool_id: 'sha256_bytes' }, 'codex')).rejects.toThrow('Invalid CLI tool selection');
    env.PUPU_OPENBOX_CHAT_TOOL_QA = '1';
    env.PUPU_OPENBOX_CHAT_TOOL_PROFILE = '/isolated/tools-profile';
    const app = { isPackaged: true, getPath: () => '/isolated/tools-profile' };
    const host = createManagedOfflineHost({ app, env, resourcesPath: '/resources' });
    await expect(host.status()).resolves.toMatchObject({ enabled: true, tool_options: [{ id: 'sha256_bytes', name: 'SHA-256' }] });
    await expect(host.request('start', { tool_id: 'arbitrary' }, 'codex')).rejects.toThrow('Invalid CLI tool selection');
    await expect(host.request('respond', { tool_id: 'sha256_bytes' }, 'codex')).rejects.toThrow('Invalid CLI tool selection');
    await expect(host.request('start', { tool_id: 'sha256_bytes' }, 'codex')).resolves.toEqual({ ok: true });
    expect(createOfflineHost).toHaveBeenCalledWith(expect.objectContaining({ chatTool: true, officialState: undefined }));
    expect(children[0].request).toHaveBeenCalledWith('start', { tool_id: 'sha256_bytes' });
    expect(make().enabled).toBe(false);
  });

  test('tool opt-in cannot activate the official lane', () => {
    env.PUPU_OPENBOX_CHAT_TOOL_QA = '1';
    env.PUPU_OPENBOX_OFFICIAL_QA = '1';
    env.PUPU_OPENBOX_OFFICIAL_PROFILE = '/qa/official-profile';
    delete env.PUPU_OPENBOX_CODEX_MODEL_PORT;
    delete env.PUPU_OPENBOX_CLAUDE_MODEL_PORT;
    const app = { isPackaged: true, getPath: () => '/qa/official-profile' };
    expect(createManagedOfflineHost({ app, env, resourcesPath: '/resources', openPath: jest.fn() }).enabled).toBe(false);
  });

  test('official capabilities require a verified official profile with no fixture override', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pupu-cli-capabilities-'));
    try {
      const profile = path.join(root, 'official-profile');
      await fs.mkdir(profile, { mode: 0o700 });
      const app = { isPackaged: true, getPath: () => profile };
      const makeOfficial = (extra = {}) => {
        const officialEnv = {
          PUPU_OPENBOX_OFFLINE: '1', PUPU_OPENBOX_MANAGED_OFFLINE: '1', PUPU_OPENBOX_OFFICIAL_QA: '1',
          PUPU_OPENBOX_OFFICIAL_PROFILE: profile, ...extra,
        };
        return { officialEnv, host: createManagedOfflineHost({ app, env: officialEnv, resourcesPath: '/resources', openPath: jest.fn() }) };
      };
      const textOnly = makeOfficial().host;
      expect(await textOnly.status()).not.toHaveProperty('tool_options');
      expect(textOnly.skillEnabled).toBe(false);
      await expect(textOnly.request('start', { tool_id: 'sha256_bytes' }, 'codex')).rejects.toThrow('OPENBOX_TOOL_SELECTION_UNAVAILABLE');
      const flag = { PUPU_OPENBOX_OFFICIAL_CHAT_CAPABILITIES_QA: '1' };
      for (const extra of [
        { PUPU_OPENBOX_OFFICIAL_QA: '0' }, { PUPU_OPENBOX_OFFICIAL_PROFILE: root },
        { PUPU_OPENBOX_CODEX_MODEL_PORT: '1234' }, { PUPU_OPENBOX_OFFLINE_MODEL_PORT: '1234' },
      ]) {
        const { host, officialEnv } = makeOfficial({ ...flag, ...extra });
        expect(await host.status()).toEqual({ enabled: false, engines: [] });
        expect(officialEnv.PUPU_OPENBOX_SKILL_PREPARE_QA).toBeUndefined();
      }
      const { host, officialEnv } = makeOfficial(flag);
      expect(await host.status()).toEqual({ enabled: true, service: 'official', engines: [
        { id: 'codex', installed: true, version: '2.12.1' }, { id: 'claude', installed: true, version: '0.113.0' },
      ], tool_options: [{ id: 'sha256_bytes', name: 'SHA-256' }], skill_enabled: true });
      expect(officialEnv.PUPU_OPENBOX_SKILL_PREPARE_QA).toBe('1');
      await expect(host.request('start', { tool_id: null }, 'codex')).rejects.toThrow('OPENBOX_TOOL_SELECTION_UNAVAILABLE');
      await expect(host.request('respond', { tool_id: 'sha256_bytes' }, 'codex')).rejects.toThrow('OPENBOX_TOOL_SELECTION_UNAVAILABLE');
      expect(createOfflineHost).not.toHaveBeenCalled();
      const start = { chat_id: 'chat', run_id: 'run', text: 'hello', model_id: 'selected', tool_id: 'sha256_bytes' };
      await expect(host.request('start', start, 'codex')).resolves.toEqual({ ok: true });
      expect(createOfflineHost).toHaveBeenCalledWith(expect.objectContaining({ officialCapabilities: true,
        officialState: path.join(profile, 'openbox-official/codex'), chatTool: false,
        env: { PUPU_OPENBOX_OFFLINE: '1', PUPU_OPENBOX_OFFLINE_ENGINE: 'codex' } }));
      expect(children[0].request).toHaveBeenCalledWith('start', start);
      host.close();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

test('one-shot capability status does not start a Host or prevent native connect', async () => {
  jest.clearAllMocks();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pupu-cli-handshake-'));
  try {
    const profile = path.join(root, 'official-profile'); await fs.mkdir(profile, { mode: 0o700 });
    const openPath = jest.fn(async () => '');
    const executeCapabilities = jest.fn(async () => ({ stdout: JSON.stringify({ schema: 'openbox.offline.capabilities.v1', pupu_tools_multiturn: true }) }));
    const env = { PUPU_OPENBOX_OFFLINE: '1', PUPU_OPENBOX_MANAGED_OFFLINE: '1', PUPU_OPENBOX_OFFICIAL_QA: '1', PUPU_OPENBOX_OFFICIAL_PROFILE: profile, PUPU_OPENBOX_OFFICIAL_CHAT_CAPABILITIES_QA: '1', PUPU_OPENBOX_PUPU_TOOLS_QA: '1', PUPU_OPENBOX_TOOLS_COLD_RESUME_QA: '1' };
    const host = createManagedOfflineHost({ app: { isPackaged: true, getPath: () => profile }, env, resourcesPath: '/resources', openPath, executeCapabilities });
    expect(await host.status()).toMatchObject({ enabled: true, pupu_tools: true, pupu_tools_multiturn: true });
    expect(executeCapabilities).toHaveBeenCalledWith('/resources/openbox-acp/openbox-host', ['--offline-capabilities'], expect.objectContaining({ timeout: 5000, maxBuffer: 4096 }));
    expect(createOfflineHost).not.toHaveBeenCalled();
    await expect(host.connect('codex')).resolves.toEqual({ ok:true, attempt_id:expect.stringMatching(/^[a-f0-9-]{36}$/) });
    expect(openPath).toHaveBeenCalledTimes(1);
    expect(createOfflineHost).not.toHaveBeenCalled();
    host.close();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test.each([
  ['unsupported', () => Promise.reject(new Error('unknown argument'))],
  ['malformed', () => Promise.resolve({ stdout: '{"schema":"openbox.offline.capabilities.v1","pupu_tools_multiturn":true,"extra":1}' })],
])('old or invalid one-shot capability remains one-turn: %s', async (_label, executeCapabilities) => {
  jest.clearAllMocks();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pupu-cli-handshake-'));
  try {
    const profile = path.join(root, 'official-profile'); await fs.mkdir(profile, { mode: 0o700 });
    const env = { PUPU_OPENBOX_OFFLINE: '1', PUPU_OPENBOX_MANAGED_OFFLINE: '1', PUPU_OPENBOX_OFFICIAL_QA: '1', PUPU_OPENBOX_OFFICIAL_PROFILE: profile, PUPU_OPENBOX_OFFICIAL_CHAT_CAPABILITIES_QA: '1', PUPU_OPENBOX_PUPU_TOOLS_QA: '1' };
    const host = createManagedOfflineHost({ app: { isPackaged: true, getPath: () => profile }, env, resourcesPath: '/resources', openPath: jest.fn(), executeCapabilities });
    expect(await host.status()).not.toHaveProperty('pupu_tools_multiturn');
    expect(host.pupuToolsMultiturn).toBe(false);
    host.close();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('actual Host capability must match one-shot before tool start', async () => {
  jest.clearAllMocks();
  verifyManagedBundle.mockImplementation(async ({ engine }) => `/profile/openbox-managed/${engine}/assets`);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pupu-cli-handshake-'));
  try {
    const profile = path.join(root, 'official-profile'); await fs.mkdir(profile, { mode: 0o700 });
    const nativeHost = { enabled: true, capabilities: jest.fn(async () => false), request: jest.fn(), close: jest.fn() };
    createOfflineHost.mockReturnValue(nativeHost);
    const env = { PUPU_OPENBOX_OFFLINE: '1', PUPU_OPENBOX_MANAGED_OFFLINE: '1', PUPU_OPENBOX_OFFICIAL_QA: '1', PUPU_OPENBOX_OFFICIAL_PROFILE: profile, PUPU_OPENBOX_OFFICIAL_CHAT_CAPABILITIES_QA: '1', PUPU_OPENBOX_PUPU_TOOLS_QA: '1' };
    const executeCapabilities = jest.fn(async () => ({ stdout: JSON.stringify({ schema: 'openbox.offline.capabilities.v1', pupu_tools_multiturn: true }) }));
    const host = createManagedOfflineHost({ app: { isPackaged: true, getPath: () => profile }, env, resourcesPath: '/resources', openPath: jest.fn(), executeCapabilities });
    expect((await host.status()).pupu_tools_multiturn).toBe(true);
    await expect(host.request('start', { chat_id: 'chat', run_id: 'run', text: 'hello', tool_binding: {} }, 'codex')).rejects.toThrow('OPENBOX_TOOLS_UNAVAILABLE');
    expect(nativeHost.capabilities).toHaveBeenCalledTimes(1);
    expect(nativeHost.request).not.toHaveBeenCalled();
    expect(nativeHost.close).toHaveBeenCalled();
    host.close();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('binary cold support does not enable default-off official instance', async () => {
  jest.clearAllMocks();
  verifyManagedBundle.mockImplementation(async ({ engine }) => `/profile/openbox-managed/${engine}/assets`);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pupu-cli-handshake-'));
  try {
    const profile = path.join(root, 'official-profile'); await fs.mkdir(profile, { mode: 0o700 });
    const child = { enabled: true, pupuToolsCancel: true, pupuToolsColdResume: false, capabilities: jest.fn(async () => true), questionCapabilities: jest.fn(async () => false), request: jest.fn(async () => ({ ok: true })), close: jest.fn() };
    createOfflineHost.mockReturnValue(child);
    const env = { PUPU_OPENBOX_OFFLINE: '1', PUPU_OPENBOX_MANAGED_OFFLINE: '1', PUPU_OPENBOX_OFFICIAL_QA: '1', PUPU_OPENBOX_OFFICIAL_PROFILE: profile, PUPU_OPENBOX_OFFICIAL_CHAT_CAPABILITIES_QA: '1', PUPU_OPENBOX_PUPU_TOOLS_QA: '1' };
    const executeCapabilities = jest.fn(async () => ({ stdout: JSON.stringify({ schema: 'openbox.offline.capabilities.v1', pupu_tools_multiturn: true, pupu_tools_cancel: 1, pupu_tools_cold_resume: 1 }) }));
    const host = createManagedOfflineHost({ app: { isPackaged: true, getPath: () => profile }, env, resourcesPath: '/resources', openPath: jest.fn(), executeCapabilities });
    await host.status();
    expect(host.pupuToolsColdResume).toBe(false);
    await expect(host.request('start', { chat_id: 'chat', run_id: 'run', tool_binding: {} }, 'codex')).resolves.toEqual({ ok: true });
    host.close();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test.each([true,false])('fixture cold opt-in checks actual instance capability %s', async actual => {
  jest.clearAllMocks();
  verifyManagedBundle.mockImplementation(async ({engine})=>`/isolated/${engine}/assets`);
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'pupu-cold-cap-'));
  try {
    const profile=path.join(root,'tools-profile');await fs.mkdir(profile,{mode:0o700});
    const child={enabled:true,pupuToolsCancel:true,pupuToolsColdResume:actual,capabilities:jest.fn(async()=>true),close:jest.fn()};
    createOfflineHost.mockReturnValue(child);
    const env={PUPU_OPENBOX_OFFLINE:'1',PUPU_OPENBOX_MANAGED_OFFLINE:'1',PUPU_OPENBOX_CODEX_MODEL_PORT:'1234',PUPU_OPENBOX_CLAUDE_MODEL_PORT:'5678',PUPU_OPENBOX_CHAT_TOOL_QA:'1',PUPU_OPENBOX_CHAT_TOOL_PROFILE:profile,PUPU_OPENBOX_PUPU_TOOLS_QA:'1',PUPU_OPENBOX_TOOLS_COLD_RESUME_QA:'1'};
    const executeCapabilities=jest.fn(async()=>({stdout:JSON.stringify({schema:'openbox.offline.capabilities.v1',pupu_tools_multiturn:true,pupu_tools_cancel:1,pupu_tools_cold_resume:1})}));
    const host=createManagedOfflineHost({app:{isPackaged:true,getPath:()=>profile},env,resourcesPath:'/resources',executeCapabilities});
    if (actual) {
      await expect(host.ensurePupuToolsCapabilities('codex')).resolves.toBe(true);
      expect(host.pupuToolsColdResume).toBe(true);
      expect(host.getColdAuthority('codex').provider).toEqual({kind:'offline-loopback-fixture',engine:'codex',port:1234});
    } else await expect(host.ensurePupuToolsCapabilities('codex')).rejects.toThrow('OPENBOX_TOOLS_UNAVAILABLE');
    expect(createOfflineHost).toHaveBeenCalledWith(expect.objectContaining({coldResume:true}));
    host.close();
  } finally {await fs.rm(root,{recursive:true,force:true});}
});

test('isolated loopback tools-profile admits generic bridge only with explicit flag', async () => {
  jest.clearAllMocks();
  verifyManagedBundle.mockImplementation(async ({ engine }) => `/isolated/${engine}/assets`);
  const child = { enabled: true, capabilities: jest.fn(async () => true), request: jest.fn(async () => ({ ok: true })), executorRequest: jest.fn(async () => ({ claim: null })), close: jest.fn() };
  createOfflineHost.mockReturnValue(child);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pupu-loopback-tools-'));
  try {
    const profile = path.join(root, 'tools-profile'); await fs.mkdir(profile, { mode: 0o700 });
    const env = { PUPU_OPENBOX_OFFLINE: '1', PUPU_OPENBOX_MANAGED_OFFLINE: '1', PUPU_OPENBOX_CODEX_MODEL_PORT: '1234', PUPU_OPENBOX_CLAUDE_MODEL_PORT: '5678', PUPU_OPENBOX_CHAT_TOOL_QA: '1', PUPU_OPENBOX_CHAT_TOOL_PROFILE: profile, PUPU_OPENBOX_PUPU_TOOLS_QA: '1' };
    const executeCapabilities = jest.fn(async () => ({ stdout: JSON.stringify({ schema: 'openbox.offline.capabilities.v1', pupu_tools_multiturn: true }) }));
    const host = createManagedOfflineHost({ app: { isPackaged: true, getPath: () => profile }, env, resourcesPath: '/resources', executeCapabilities });
    expect(await host.status()).toMatchObject({ enabled: true, pupu_tools: true, pupu_tools_multiturn: true });
    expect(await host.status()).toHaveProperty('fixture_engines', { schema: 'openbox.fixture-engines.v1', ids: ['codex', 'claude'] });
    expect(env.PUPU_OPENBOX_TOOLS_BRIDGE_QA).toBe('1');
    expect(createOfflineHost).not.toHaveBeenCalled();
    const start = { chat_id: 'chat', run_id: 'run', text: 'hello', tool_binding: {} };
    await expect(host.request('start', start, 'codex')).resolves.toEqual({ ok: true });
    expect(child.capabilities).toHaveBeenCalledTimes(1);
    expect(child.request).toHaveBeenCalledWith('start', start);
    await expect(host.executorRequest('claim', { chat_id: 'chat', run_id: 'run' }, 'codex')).resolves.toEqual({ claim: null });
    expect(createOfflineHost).toHaveBeenCalledWith(expect.objectContaining({ chatTool: true, officialState: undefined }));
    host.close();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test.each(['wrong_profile', 'shared_ports', 'official_mixed', 'flag_missing'])('loopback tools admission rejects invalid lane: %s', async variant => {
  jest.clearAllMocks();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pupu-loopback-tools-'));
  try {
    const profile = path.join(root, 'tools-profile'); await fs.mkdir(profile, { mode: 0o700 });
    const env = { PUPU_OPENBOX_OFFLINE: '1', PUPU_OPENBOX_MANAGED_OFFLINE: '1', PUPU_OPENBOX_CODEX_MODEL_PORT: '1234', PUPU_OPENBOX_CLAUDE_MODEL_PORT: '5678', PUPU_OPENBOX_CHAT_TOOL_QA: '1', PUPU_OPENBOX_CHAT_TOOL_PROFILE: profile, PUPU_OPENBOX_PUPU_TOOLS_QA: '1' };
    if (variant === 'wrong_profile') env.PUPU_OPENBOX_CHAT_TOOL_PROFILE = root;
    if (variant === 'shared_ports') env.PUPU_OPENBOX_CLAUDE_MODEL_PORT = '1234';
    if (variant === 'official_mixed') { env.PUPU_OPENBOX_OFFICIAL_QA = '1'; env.PUPU_OPENBOX_OFFICIAL_PROFILE = profile; }
    if (variant === 'flag_missing') delete env.PUPU_OPENBOX_PUPU_TOOLS_QA;
    const host = createManagedOfflineHost({ app: { isPackaged: true, getPath: () => profile }, env, resourcesPath: '/resources', executeCapabilities: jest.fn(async () => ({ stdout: '{"schema":"openbox.offline.capabilities.v1","pupu_tools_multiturn":true}' })) });
    const status = await host.status();
    expect(status.pupu_tools).toBeUndefined();
    expect(status.fixture_engines).toBeUndefined();
    expect(env.PUPU_OPENBOX_TOOLS_BRIDGE_QA).toBeUndefined();
    if (variant !== 'flag_missing') expect(status.enabled).toBe(false);
    expect(createOfflineHost).not.toHaveBeenCalled();
    host.close();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


test('question capability comes only from initialized Host and gates typed responses', async () => {
  jest.clearAllMocks();
  verifyManagedBundle.mockImplementation(async ({engine}) => `/isolated/${engine}/assets`);
  const child = { enabled:true, questionCapabilities:jest.fn(async () => true), request:jest.fn(async () => ({ok:true})), close:jest.fn() };
  createOfflineHost.mockReturnValue(child);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pupu-question-'));
  try {
    const profile=path.join(root,'tools-profile'); await fs.mkdir(profile,{mode:0o700});
    const env={PUPU_OPENBOX_OFFLINE:'1',PUPU_OPENBOX_MANAGED_OFFLINE:'1',PUPU_OPENBOX_CODEX_MODEL_PORT:'1234',PUPU_OPENBOX_CLAUDE_MODEL_PORT:'5678',PUPU_OPENBOX_CHAT_TOOL_QA:'1',PUPU_OPENBOX_CHAT_TOOL_PROFILE:profile,PUPU_OPENBOX_PUPU_TOOLS_QA:'1'};
    const host=createManagedOfflineHost({app:{isPackaged:true,getPath:()=>profile},env,resourcesPath:'/resources',backendFeatures:jest.fn(async()=>({question_history:1})),executeCapabilities:jest.fn(async()=>({stdout:'{"schema":"openbox.offline.capabilities.v1","pupu_tools_multiturn":true}'}))});
    await host.status(); expect(createOfflineHost).not.toHaveBeenCalled();
    await expect(host.request('start',{chat_id:'chat',run_id:'run',text:'hello'},'codex')).resolves.toEqual({ok:true,question_supported:true});
    expect(child.questionCapabilities).toHaveBeenCalledTimes(1);
    await expect(host.request('question_respond',{chat_id:'chat',run_id:'run',question_id:'q',revision:'r',action:'cancel',answers:{}},'codex')).resolves.toEqual({ok:true});
    await host.request('poll',{chat_id:'chat',run_id:'run'},'codex');
    expect(child.questionCapabilities).toHaveBeenCalledTimes(1); host.close();
  } finally { await fs.rm(root,{recursive:true,force:true}); }
});


test('new question Host refuses dispatch when backend question history is unavailable', async () => {
 jest.clearAllMocks(); verifyManagedBundle.mockImplementation(async ({engine}) => `/isolated/${engine}/assets`);
 const child={enabled:true,questionCapabilities:jest.fn(async()=>true),request:jest.fn(),close:jest.fn()}; createOfflineHost.mockReturnValue(child);
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'pupu-question-gate-'));
 try { const profile=path.join(root,'tools-profile'); await fs.mkdir(profile,{mode:0o700});
 const env={PUPU_OPENBOX_OFFLINE:'1',PUPU_OPENBOX_MANAGED_OFFLINE:'1',PUPU_OPENBOX_CODEX_MODEL_PORT:'1234',PUPU_OPENBOX_CLAUDE_MODEL_PORT:'5678',PUPU_OPENBOX_CHAT_TOOL_QA:'1',PUPU_OPENBOX_CHAT_TOOL_PROFILE:profile,PUPU_OPENBOX_PUPU_TOOLS_QA:'1'};
 const host=createManagedOfflineHost({app:{isPackaged:true,getPath:()=>profile},env,resourcesPath:'/resources',backendFeatures:jest.fn(async()=>({question_history:null}))});
 await expect(host.request('start',{chat_id:'chat',run_id:'run',text:'hello'},'codex')).rejects.toThrow('OPENBOX_QUESTION_UNAVAILABLE');
 expect(child.request).not.toHaveBeenCalled(); host.close();
 } finally {await fs.rm(root,{recursive:true,force:true});}
});

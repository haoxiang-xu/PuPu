jest.mock('../../main/services/openbox/offline', () => ({ verifyBundle: jest.fn(), createOfflineHost: jest.fn() }));
jest.mock('../../main/services/openbox/managed_bundle', () => ({ ensureManagedBundle: jest.fn(), verifyManagedBundle: jest.fn(), uninstallManagedBundle: jest.fn() }));
const { createOfflineHost, verifyBundle } = require('../../main/services/openbox/offline');
const { ensureManagedBundle, verifyManagedBundle, uninstallManagedBundle } = require('../../main/services/openbox/managed_bundle');
const { createManagedOfflineHost } = require('../../main/services/openbox/managed_offline');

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
});

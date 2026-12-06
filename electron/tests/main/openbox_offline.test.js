const fs = require('fs');
const os = require('os');
const path = require('path');
const { createOfflineHost } = require('../../main/services/openbox/offline');

describe('offline Host bootstrap', () => {
  let directory;
  let configPath;
  let originalFetch;
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pupu-offline-test-'));
    configPath = path.join(directory, 'bootstrap.json');
    originalFetch = global.fetch;
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ state: 'running' }) }));
  });
  afterEach(() => {
    global.fetch = originalFetch;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const host = () => createOfflineHost({ app: { isPackaged: false }, env: {
    PUPU_OPENBOX_OFFLINE: '1', PUPU_OPENBOX_HOST_CONFIG: configPath,
  } });
  const write = value => fs.writeFileSync(configPath, JSON.stringify(value));

  test.each([
    [{ endpoint: 'http://127.0.0.1:43210', token: 'private-token' }, 43210],
    [{ port: 12345, token: 'private-token' }, 12345],
  ])('accepts the supported bootstrap shape %#', async (bootstrap, port) => {
    write(bootstrap);
    await expect(host().request('poll', { run_id: 'run' })).resolves.toEqual({ state: 'running' });
    expect(global.fetch).toHaveBeenCalledWith(`http://127.0.0.1:${port}/v1/offline/poll`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer private-token' },
      redirect: 'error', body: JSON.stringify({ run_id: 'run' }),
    });
  });

  test.each([
    { endpoint: 'http://user@127.0.0.1:80', token: 'x' },
    { endpoint: 'http://127.0.0.1:80/path', token: 'x' },
    { endpoint: 'http://127.0.0.1:80?x=1', token: 'x' },
    { endpoint: 'http://127.0.0.1:80#fragment', token: 'x' },
    { endpoint: 'http://127.0.0.2:80', token: 'x' },
    { endpoint: 'http://localhost:80', token: 'x' },
    { endpoint: 'https://127.0.0.1:80', token: 'x' },
    { endpoint: 'http://127.0.0.1:0', token: 'x' },
    { endpoint: 'http://127.0.0.1:65536', token: 'x' },
    { endpoint: 'http://127.0.0.1:080', token: 'x' },
    { endpoint: 'http://127.0.0.1:80', token: 'x', extra: true },
    { port: 80, token: 'x', endpoint: 'http://127.0.0.1:80' },
    { port: 80, token: '' },
    { port: 0, token: 'x' },
    { port: 65536, token: 'x' },
    { port: 1.5, token: 'x' },
    { port: '80', token: 'x' },
    null,
  ])('rejects invalid bootstrap %# before network access', async bootstrap => {
    write(bootstrap);
    await expect(host().request('poll', {})).rejects.toThrow('Invalid offline Host config');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('rejects unlisted actions before accessing the network', async () => {
    write({port:80, token:'x'});
    for (const action of ['../poll', 'capabilities', 'http://example.invalid/', 'cancel']) {
      await expect(host().request(action, {})).rejects.toThrow('Invalid offline action');
    }
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('does not follow a redirected Host response', async () => {
    write({port:80, token:'x'});
    global.fetch.mockRejectedValueOnce(new TypeError('redirect blocked'));
    await expect(host().request('poll', {})).rejects.toThrow();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][1].redirect).toBe('error');
  });

  test('packaged applications cannot use the offline Host', async () => {
    write({ endpoint: 'http://127.0.0.1:80', token: 'x' });
    const packaged = createOfflineHost({ app: { isPackaged: true }, env: { PUPU_OPENBOX_OFFLINE: '1', PUPU_OPENBOX_HOST_CONFIG: configPath } });
    await expect(packaged.request('poll', {})).rejects.toThrow('disabled');
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('packaged offline QA launcher', () => {
  const crypto = require('crypto');
  const { PassThrough } = require('stream');
  const { EventEmitter } = require('events');
  const files = ['openbox-host', 'openbox-pdf-pages', 'node', 'assets/codex-acp-v2.12.1/dist/index.js',
    'assets/codex-v0.172.0/codex-aarch64-apple-darwin', 'assets/codex-v0.172.0/codex-code-mode-host', 'assets/claude-v0.113.0/claude',
    'assets/claude-v0.113.0/claude-agent-acp', 'fixtures/mcp', 'fixtures/vfkit', 'fixtures/alpine.iso',
  'fixtures/sha256_callable.py', 'fixtures/readonly_block.py',
  'fixtures/callable_contract.py', 'fixtures/lab.py'];
  let directory, root, env, originalFetch;
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pupu-packaged-'));
    root = path.join(directory, 'openbox-acp');
    const sha256 = {};
    for (const file of files) {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file);
      sha256[file] = crypto.createHash('sha256').update(file).digest('hex');
    }
    fs.writeFileSync(path.join(root, 'qa-offline.json'), JSON.stringify({ schema: 1, purpose: 'local-offline-acceptance', sha256 }));
    env = { PUPU_OPENBOX_OFFLINE: '1', PUPU_OPENBOX_OFFLINE_ENGINE: 'codex', PUPU_OPENBOX_OFFLINE_MODEL_PORT: '12345' };
    originalFetch = global.fetch;
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ ok: true }) }));
  });
  afterEach(() => { global.fetch = originalFetch; fs.rmSync(directory, { recursive: true, force: true }); });
  const make = spawnProcess => createOfflineHost({ app: { isPackaged: true, getPath: () => path.join(directory, 'profile') }, env, resourcesPath: directory, spawnProcess });
  test('spawns pinned host with private pipe and stops it on close', async () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = jest.fn();
    const spawnProcess = jest.fn(() => child);
    const host = make(spawnProcess);
    expect(host.enabled).toBe(true);
    const result = host.request('poll', {});
    child.stdout.write('{"endpoint":"http://127.0.0.1:2222","token":"secret"}\n');
    await expect(result).resolves.toEqual({ ok: true });
    expect(spawnProcess.mock.calls[0][0]).toBe(path.join(root, 'openbox-host'));
    expect(spawnProcess.mock.calls[0][1]).toEqual(['--offline-acp', 'codex', path.join(directory, 'profile/openbox-offline/codex'), path.join(root, 'assets'), path.join(root, 'node'), path.join(root, 'fixtures/mcp'), path.join(root, 'fixtures/vfkit'), path.join(root, 'fixtures/alpine.iso'), '12345']);
    expect(spawnProcess.mock.calls[0][2].env).toEqual({ PATH: '/usr/bin:/bin', HOME: path.join(directory, 'profile/openbox-offline/codex'), TMPDIR: path.join(directory, 'profile/openbox-offline/codex'), LANG: 'C' });
    expect(global.fetch.mock.calls[0][1].headers.authorization).toBe('Bearer secret');
    host.close(); expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });
  test.each([
    [{ ok: true, status: 200, json: async () => ({ schema: 'openbox.offline.capabilities.v1', pupu_tools_multiturn: true }) }, true],
    [{ ok: true, status: 200, json: async () => ({ schema: 'openbox.offline.capabilities.v1', pupu_tools_multiturn: true, pupu_tools_cancel: 1, pupu_tools_cold_resume: 0 }) }, true],
    [{ ok: false, status: 404 }, false],
  ])('private capability handshake uses the bearer and keeps the public action list closed %#', async (response, expected) => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = jest.fn();
    const officialState = path.join(directory, 'profile/openbox-official/codex');
    delete env.PUPU_OPENBOX_OFFLINE_MODEL_PORT;
    const host = createOfflineHost({ app: { isPackaged: true }, env, resourcesPath: directory, spawnProcess: jest.fn(() => child), managedAssets: path.join(directory, 'assets'), officialState, officialCapabilities: true });
    global.fetch.mockResolvedValueOnce(response);
    const pending = host.capabilities();
    child.stdout.write('{"endpoint":"http://127.0.0.1:2222","token":"secret"}\n');
    await expect(pending).resolves.toBe(expected);
    expect(global.fetch).toHaveBeenCalledWith('http://127.0.0.1:2222/v1/offline/capabilities', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer secret' }, redirect: 'error', body: '{}' });
    await expect(host.request('capabilities', {})).rejects.toThrow('Invalid offline action');
    host.close();
  });
  test.each([
    [{ok:true,status:200,json:async()=>({schema:'openbox.offline.question-capabilities.v1',supported:true})},true],
    [{ok:false,status:404},false],
  ])('question capability is authenticated, closed and old-Host safe %#', async (response, expected) => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = jest.fn();
    delete env.PUPU_OPENBOX_OFFLINE_MODEL_PORT;
    const host = createOfflineHost({ app:{isPackaged:true}, env, resourcesPath:directory, spawnProcess:jest.fn(()=>child), managedAssets:path.join(directory,'assets'), officialState:path.join(directory,'profile/state'), officialCapabilities:true });
    global.fetch.mockResolvedValueOnce(response);
    const pending=host.questionCapabilities(); child.stdout.write('{"port":2222,"token":"secret"}\n');
    await expect(pending).resolves.toBe(expected);
    expect(global.fetch).toHaveBeenCalledWith('http://127.0.0.1:2222/v1/offline/question_capabilities',expect.objectContaining({method:'POST',body:'{}',headers:expect.objectContaining({authorization:'Bearer secret'})}));
    host.close();
  });
  test('media capability is an authenticated private closed handshake', async () => {
    const child=new EventEmitter();child.stdout=new PassThrough();child.kill=jest.fn(); delete env.PUPU_OPENBOX_OFFLINE_MODEL_PORT;
    const host=createOfflineHost({app:{isPackaged:true},env,resourcesPath:directory,spawnProcess:jest.fn(()=>child),managedAssets:path.join(directory,'assets'),officialState:path.join(directory,'state'),officialCapabilities:true});
    const caps={schema:'openbox.offline.media-capabilities.v1',image:true,native_pdf:false,model_image_guard:'adapter',max_part_bytes:4194304,max_total_bytes:8388608,max_parts:16};
    global.fetch.mockResolvedValueOnce({ok:true,json:async()=>caps}); const pending=host.mediaCapabilities();child.stdout.write('{"port":2222,"token":"secret"}\n');
    await expect(pending).resolves.toEqual(caps);expect(global.fetch).toHaveBeenCalledWith('http://127.0.0.1:2222/v1/offline/media_capabilities',expect.objectContaining({method:'POST',body:'{}'}));
    await expect(host.request('media_capabilities',{})).rejects.toThrow('Invalid offline action');host.close();
  });
  test('private capability handshake rejects an open or malformed shape', async () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = jest.fn();
    delete env.PUPU_OPENBOX_OFFLINE_MODEL_PORT;
    const host = createOfflineHost({ app: { isPackaged: true }, env, resourcesPath: directory, spawnProcess: jest.fn(() => child), managedAssets: path.join(directory, 'assets'), officialState: path.join(directory, 'profile/state'), officialCapabilities: true });
    global.fetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ schema: 'openbox.offline.capabilities.v1', pupu_tools_multiturn: true, extra: 1 }) });
    const pending = host.capabilities(); child.stdout.write('{"port":2222,"token":"secret"}\n');
    await expect(pending).rejects.toThrow('Invalid tool capabilities');
    host.close();
  });
  test('isolated chatTool lane exposes only the private capability and executor methods', async () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = jest.fn();
    const host = createOfflineHost({ app: { isPackaged: true, getPath: () => path.join(directory, 'profile') }, env, resourcesPath: directory, spawnProcess: jest.fn(() => child), managedAssets: path.join(directory, 'assets'), chatTool: true });
    global.fetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ schema: 'openbox.offline.capabilities.v1', pupu_tools_multiturn: true }) });
    const handshake = host.capabilities(); child.stdout.write('{"port":2222,"token":"secret"}\n');
    await expect(handshake).resolves.toBe(true);
    await expect(host.executorRequest('claim', { run_id: 'run' })).resolves.toEqual({ ok: true });
    expect(global.fetch.mock.calls[1][0]).toBe('http://127.0.0.1:2222/v1/offline/tools/claim');
    await expect(host.executorRequest('arbitrary', {})).rejects.toThrow('disabled');
    await expect(host.request('claim', {})).rejects.toThrow('Invalid offline action');
    host.close();
  });
  test('cold fixture mode explicitly opts into Host startup', async () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = jest.fn();
    const spawnProcess = jest.fn(() => child);
    const host = createOfflineHost({ app: { isPackaged: true, getPath: () => path.join(directory, 'profile') }, env, resourcesPath: directory, spawnProcess, managedAssets: path.join(directory, 'assets'), chatTool: true, coldResume: true });
    global.fetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ schema: 'openbox.offline.capabilities.v1', pupu_tools_multiturn: true, pupu_tools_cancel: 1, pupu_tools_cold_resume: 1 }) });
    const handshake = host.capabilities(); child.stdout.write('{"port":2222,"token":"secret"}\n');
    await expect(handshake).resolves.toBe(true);
    expect(host.pupuToolsColdResume).toBe(true);
    expect(spawnProcess.mock.calls[0][1].at(-1)).toBe('--pupu-tools-cold-resume');
    host.close();
  });
  test('official start routes the selected model and preserves only pre-dispatch error codes', async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.kill = jest.fn();
    const spawnProcess = jest.fn(() => child);
    const officialState = path.join(directory, 'profile/openbox-official/codex');
    const managedAssets = path.join(directory, 'profile/openbox-managed/codex');
    delete env.PUPU_OPENBOX_OFFLINE_MODEL_PORT;
    const host = createOfflineHost({ app: { isPackaged: true }, env, resourcesPath: directory, spawnProcess, managedAssets, officialState });
    const body = { chat_id: 'chat', run_id: 'run', text: 'hello', model_id: 'actual-model' };
    global.fetch.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: 'OPENBOX_AUTH_STATUS_UNAVAILABLE' }) });
    const result = host.request('start', body);
    child.stdout.write('{"endpoint":"http://127.0.0.1:2222","token":"secret"}\n');
    await expect(result).rejects.toThrow('OPENBOX_AUTH_STATUS_UNAVAILABLE');
    expect(spawnProcess.mock.calls[0][1]).toEqual(['--official-chat-acp', 'codex', officialState, managedAssets, path.join(root, 'node')]);
    expect(global.fetch.mock.calls[0][1].body).toBe(JSON.stringify(body));
    global.fetch.mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({ error: 'private provider detail' }) });
    await expect(host.request('start', body)).rejects.toThrow('CLI Host start failed (502)');
    host.close();
  });
  test('passes the explicit capability flag only to a managed official Host', async () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = jest.fn();
    const spawnProcess = jest.fn(() => child);
    const app = { isPackaged: true };
    const officialState = path.join(directory, 'official-profile/openbox-official/codex');
    const managedAssets = path.join(directory, 'assets');
    const options = { app, resourcesPath: directory, spawnProcess, managedAssets, officialCapabilities: true };
    expect(createOfflineHost({ ...options, env: { ...env } }).enabled).toBe(false);
    expect(spawnProcess).not.toHaveBeenCalled();
    delete env.PUPU_OPENBOX_OFFLINE_MODEL_PORT;
    const host = createOfflineHost({ ...options, env, officialState });
    const body = { chat_id: 'chat', run_id: 'run', text: 'hello', tool_id: 'sha256_bytes' };
    global.fetch.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: 'OPENBOX_TOOL_SELECTION_UNAVAILABLE' }) });
    const result = host.request('start', body);
    child.stdout.write('{"port":2222,"token":"secret"}\n');
    await expect(result).rejects.toThrow('OPENBOX_TOOL_SELECTION_UNAVAILABLE');
    expect(spawnProcess.mock.calls[0][1]).toEqual(['--official-chat-acp', 'codex', officialState, managedAssets, path.join(root, 'node'), '--chat-capabilities']);
    expect(global.fetch.mock.calls[0][1].body).toBe(JSON.stringify(body));
    host.close();
  });
  test.each(['0', '65536', '0123', 'http://127.0.0.1:123', ''])('rejects malformed model port %s', port => {
    env.PUPU_OPENBOX_OFFLINE_MODEL_PORT = port;
    expect(make(jest.fn()).enabled).toBe(false);
    expect(env.PUPU_OPENBOX_OFFLINE).toBeUndefined();
  });
  test('rejects unexpected top-level manifest fields before starting a process', () => {
    const manifestPath = path.join(root, 'qa-offline.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.extra = true;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const spawnProcess = jest.fn();
    expect(make(spawnProcess).enabled).toBe(false);
    expect(env.PUPU_OPENBOX_OFFLINE).toBeUndefined();
    expect(spawnProcess).not.toHaveBeenCalled();
  });
  test('rejects missing top-level manifest fields before starting a process', () => {
    const manifestPath = path.join(root, 'qa-offline.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    delete manifest.purpose;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    expect(make(jest.fn()).enabled).toBe(false);
    expect(env.PUPU_OPENBOX_OFFLINE).toBeUndefined();
  });
  test('rejects changed bundle before starting a process', () => {
    fs.writeFileSync(path.join(root, 'openbox-host'), 'tampered');
    const spawnProcess = jest.fn();
    expect(make(spawnProcess).enabled).toBe(false);
    expect(spawnProcess).not.toHaveBeenCalled();
  });
});

// The packaged path is exclusively for the explicitly marked offline QA bundle.
// Its bootstrap token stays in the main process and never crosses IPC.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const FILES = ['openbox-host', 'openbox-pdf-pages', 'node', 'assets/codex-acp-v2.12.1/dist/index.js',
  'assets/codex-v0.172.0/codex-aarch64-apple-darwin', 'assets/codex-v0.172.0/codex-code-mode-host',
  'assets/claude-v0.113.0/claude', 'assets/claude-v0.113.0/claude-agent-acp',
  'fixtures/mcp', 'fixtures/vfkit', 'fixtures/alpine.iso',
  'fixtures/sha256_callable.py', 'fixtures/readonly_block.py',
  'fixtures/callable_contract.py', 'fixtures/lab.py'];

function bootstrap(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      typeof config.token !== 'string' || !config.token) throw new Error('Invalid offline Host config');
  const keys = Object.keys(config).sort().join(',');
  let port;
  if (keys === 'endpoint,token' && typeof config.endpoint === 'string') {
    const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(config.endpoint);
    if (match) port = Number(match[1]);
  } else if (keys === 'port,token' && Number.isInteger(config.port)) port = config.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid offline Host config');
  return { port, token: config.token };
}

function verifyBundle(root, infrastructureOnly = false) {
  // Check every component, including intermediate directories, without following links.
  const checkedFile = (relative) => {
    let current = root;
    for (const part of relative.split('/')) {
      current = path.join(current, part);
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Invalid offline QA bundle');
    }
    if (!fs.statSync(current).isFile()) throw new Error('Invalid offline QA bundle');
    return current;
  };
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error('Invalid offline QA bundle');
  const manifest = JSON.parse(fs.readFileSync(checkedFile('qa-offline.json'), 'utf8'));
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) ||
      Object.keys(manifest).sort().join(',') !== 'purpose,schema,sha256' ||
      manifest.schema !== 1 || manifest.purpose !== 'local-offline-acceptance' ||
      !manifest.sha256 || Object.keys(manifest.sha256).sort().join(',') !== FILES.slice().sort().join(',')) {
    throw new Error('Invalid offline QA bundle');
  }
  for (const file of (infrastructureOnly ? FILES.filter(file => !file.startsWith('assets/')) : FILES)) {
    const expected = manifest.sha256[file];
    if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected) ||
        crypto.createHash('sha256').update(fs.readFileSync(checkedFile(file))).digest('hex') !== expected) {
      throw new Error('Invalid offline QA bundle');
    }
  }
  return manifest.sha256;
}

function createOfflineHost({ app, env = process.env, resourcesPath = process.resourcesPath, spawnProcess = spawn, managedAssets, officialState, chatTool = false, officialCapabilities = false, coldResume = false }) {
  const engine = env.PUPU_OPENBOX_OFFLINE_ENGINE || 'codex';
  const validEngine = ['codex', 'claude'].includes(engine);
  let enabled = app.isPackaged === false && env.PUPU_OPENBOX_OFFLINE === '1';
  let root;
  let modelPort;
  if (app.isPackaged && env.PUPU_OPENBOX_OFFLINE === '1') {
    try {
      if (!env.PUPU_OPENBOX_OFFLINE_ENGINE || !validEngine || !resourcesPath) throw new Error();
      if (chatTool && (officialState || !managedAssets)) throw new Error();
      if (coldResume && (!chatTool || officialState)) throw new Error();
      if (officialCapabilities && !officialState) throw new Error();
      if (officialState) {
        if (!managedAssets || !path.isAbsolute(officialState) || env.PUPU_OPENBOX_OFFLINE_MODEL_PORT) throw new Error();
      } else {
        if (!/^[1-9][0-9]{0,4}$/.test(env.PUPU_OPENBOX_OFFLINE_MODEL_PORT || '')) throw new Error();
        modelPort = Number(env.PUPU_OPENBOX_OFFLINE_MODEL_PORT);
        if (modelPort > 65535) throw new Error();
      }
      root = path.join(resourcesPath, 'openbox-acp');
      verifyBundle(root, Boolean(managedAssets));
      enabled = true;
    } catch (_) { enabled = false; }
  }
  // A malformed or absent packaged opt-in must never activate sidecar routes.
  if (app.isPackaged && !enabled) delete env.PUPU_OPENBOX_OFFLINE;
  let child;
  let pending;
  let closed = false;
  const launch = () => {
    if (pending) return pending;
    pending = new Promise((resolve, reject) => {
      try {
        const state = officialState || path.join(app.getPath('userData'), chatTool ? 'openbox-chat-tools' : 'openbox-offline', engine);
        if (!officialState) {
          fs.mkdirSync(state, { recursive: true, mode: 0o700 });
          fs.chmodSync(state, 0o700);
        }
        const node = engine === 'codex' ? path.join(root, 'node') : '-';
        const args = officialState
          ? ['--official-chat-acp', engine, state, managedAssets, node, ...(officialCapabilities ? ['--chat-capabilities'] : [])]
          : chatTool ? ['--offline-pupu-chat-acp', engine, state, managedAssets, node, String(modelPort), ...(coldResume ? ['--pupu-tools-cold-resume'] : [])]
          : ['--offline-acp', engine, state, managedAssets || path.join(root, 'assets'), node,
            path.join(root, 'fixtures/mcp'), path.join(root, 'fixtures/vfkit'), path.join(root, 'fixtures/alpine.iso'), String(modelPort)];
        child = spawnProcess(path.join(root, 'openbox-host'), args, {
          cwd: state, detached: true, stdio: ['ignore', 'pipe', 'ignore'],
          env: { PATH: '/usr/bin:/bin', HOME: state, TMPDIR: state, LANG: 'C' },
        });
        let data = '';
        let settled = false;
        const fail = () => { if (!settled) { settled = true; reject(new Error('Offline Host startup failed')); } };
        const timer = setTimeout(() => { fail(); if (child) child.kill('SIGTERM'); }, 30000);
        child.once('error', fail);
        child.once('exit', () => { clearTimeout(timer); fail(); });
        child.stdout.on('data', chunk => {
          if (settled) return;
          data += chunk.toString('utf8');
          if (data.length > 4096) { clearTimeout(timer); fail(); child.kill('SIGTERM'); return; }
          const newline = data.indexOf('\n');
          if (newline < 0) return;
          try {
            const config = bootstrap(JSON.parse(data.slice(0, newline)));
            settled = true; clearTimeout(timer); child.stdout.removeAllListeners('data'); resolve(config);
          } catch (_) { clearTimeout(timer); fail(); child.kill('SIGTERM'); }
        });
      } catch (_) { reject(new Error('Offline Host startup failed')); }
    });
    return pending;
  };
  let cancelCapability = false;
  let coldResumeCapability = false;
  const request = async (action, body) => {
    if (!enabled || closed) throw new Error('Offline OpenBox is disabled');
    if (!validEngine) throw new Error('Invalid offline OpenBox engine');
    if (!['start', 'poll', 'respond', 'question_respond', 'cancel'].includes(action) || (action === 'cancel' && !cancelCapability)) throw new Error('Invalid offline action');
    let config;
    if (app.isPackaged) config = await launch();
    else {
      const configPath = env.PUPU_OPENBOX_HOST_CONFIG;
      if (!configPath || !path.isAbsolute(configPath)) throw new Error('Offline Host config is required');
      config = bootstrap(JSON.parse(fs.readFileSync(configPath, 'utf8')));
    }
    const controller = coldResume && ['poll', 'cancel'].includes(action) ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
    try {
      // Main-only bearer to a validated integer port on fixed IPv4 loopback; actions are allowlisted and redirects rejected. Re-review on transport changes.
      // codeql[js/file-access-to-http]
      const response = await fetch(`http://127.0.0.1:${config.port}/v1/offline/${action}`, {
        // Same validated loopback request; the bootstrap bearer remains in Main and redirects are disabled.
        // codeql[js/file-access-to-http]
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${config.token}` },
        redirect: 'error', body: JSON.stringify(body), ...(controller ? { signal:controller.signal } : {}),
      });
      if (!response.ok) {
      if ((officialState || chatTool) && action === 'start' && response.status === 400) {
        const value = await response.json().catch(() => null);
        if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).join(',') === 'error'
          && ['OPENBOX_AUTH_REQUIRED', 'OPENBOX_AUTH_STATUS_UNAVAILABLE', 'OPENBOX_MODEL_UNAVAILABLE', 'OPENBOX_EFFORT_UNAVAILABLE', 'OPENBOX_MODE_UNAVAILABLE', 'OPENBOX_TOOL_SELECTION_UNAVAILABLE', 'OPENBOX_TOOL_SESSION_RESTART_REQUIRED', 'OPENBOX_CANCELLED_BEFORE_DISPATCH'].includes(value.error)) {
          throw new Error(value.error);
        }
      }
        throw new Error(`${officialState ? 'CLI' : 'Offline'} Host ${action} failed (${response.status})`);
      }
      return await response.json();
    } finally { if (timer) clearTimeout(timer); }
  };
  // Main-only handshake: the bootstrap bearer never leaves this process.
  const capabilities = async () => {
    if (!enabled || closed || !(chatTool || (officialCapabilities && officialState))) throw new Error('Tool capabilities unavailable');
    const config = await launch();
    const response = await fetch(`http://127.0.0.1:${config.port}/v1/offline/capabilities`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${config.token}` },
      redirect: 'error', body: '{}',
    });
    if (response.status === 404) return false;
    if (!response.ok) throw new Error('Tool capabilities unavailable');
    const value = await response.json();
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || !['pupu_tools_multiturn,schema','pupu_tools_cancel,pupu_tools_multiturn,schema','pupu_tools_cancel,pupu_tools_cold_resume,pupu_tools_multiturn,schema'].includes(Object.keys(value).sort().join(','))
      || value.schema !== 'openbox.offline.capabilities.v1' || value.pupu_tools_multiturn !== true) {
      throw new Error('Invalid tool capabilities');
    }
    if (Object.hasOwn(value, 'pupu_tools_cancel') && value.pupu_tools_cancel !== 1) throw new Error('Invalid tool capabilities');
    if (Object.hasOwn(value, 'pupu_tools_cold_resume') && ![0, 1].includes(value.pupu_tools_cold_resume)) throw new Error('Invalid tool capabilities');
    cancelCapability = value.pupu_tools_cancel === 1;
    coldResumeCapability = value.pupu_tools_cold_resume === 1;
    return true;
  };
  // Query only on start admission; status never launches a Host.
  const questionCapabilities = async () => {
    if (!enabled || closed || !(officialCapabilities || chatTool)) return false;
    const config = await launch();
    const response = await fetch(`http://127.0.0.1:${config.port}/v1/offline/question_capabilities`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${config.token}` },
      redirect: 'error', body: '{}',
    });
    if (response.status === 404) return false;
    if (!response.ok) throw new Error('Question capabilities unavailable');
    const value = await response.json();
    if (!(value && typeof value === 'object' && !Array.isArray(value)
      && Object.keys(value).sort().join(',') === 'schema,supported'
      && value.schema === 'openbox.offline.question-capabilities.v1' && value.supported === true)) throw new Error('Invalid question capabilities');
    return true;
  };
  const mediaCapabilities = async () => {
    if (!enabled || closed || !(chatTool || (officialCapabilities && officialState))) throw new Error('OPENBOX_MEDIA_UNAVAILABLE');
    const config = await launch();
    const response = await fetch(`http://127.0.0.1:${config.port}/v1/offline/media_capabilities`, {
      method:'POST', headers:{'content-type':'application/json',authorization:`Bearer ${config.token}`}, redirect:'error', body:'{}',
    });
    if (!response.ok) throw new Error('OPENBOX_MEDIA_UNAVAILABLE');
    const value = await response.json();
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).sort().join(',') !== 'image,max_part_bytes,max_parts,max_total_bytes,model_image_guard,native_pdf,schema'
      || value.schema !== 'openbox.offline.media-capabilities.v1' || typeof value.image !== 'boolean' || typeof value.native_pdf !== 'boolean'
      || !['adapter','unknown'].includes(value.model_image_guard) || value.max_part_bytes !== 4194304 || value.max_total_bytes !== 8388608 || value.max_parts !== 16) throw new Error('OPENBOX_MEDIA_UNAVAILABLE');
    return value;
  };
  const executorRequest = async (action, body) => {
    if (!enabled || closed || !(officialCapabilities || chatTool) || !["claim", "update", "decision"].includes(action)) throw new Error("Tool executor is disabled");
    const config = await launch();
    const response = await fetch(`http://127.0.0.1:${config.port}/v1/offline/tools/${action}`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${config.token}` },
      redirect: "error", body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Tool executor ${action} failed (${response.status})`);
    return response.json();
  };
  const close = () => {
    closed = true;
    if (child) {
      // Only signal the task-owned detached process group, never an unrelated process.
      try { if (child.pid) process.kill(-child.pid, 'SIGTERM'); else child.kill('SIGTERM'); }
      catch (_) { child.kill('SIGTERM'); }
    }
  };
  return { enabled, engine: validEngine ? engine : null, request, capabilities, get pupuToolsCancel() { return cancelCapability; }, get pupuToolsColdResume() { return coldResumeCapability; }, questionCapabilities, mediaCapabilities, executorRequest, close };
}
module.exports = { createOfflineHost, verifyBundle };

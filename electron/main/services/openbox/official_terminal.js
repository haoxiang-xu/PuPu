const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const manifest = require('./managed_bundle_manifest.json');
const { prepareClaudeKeychain } = require('./claude_keychain');

const run = promisify(execFile);
const leaseQueues = new Map();
const FILES = {
  codex: 'codex-v0.172.0/codex-aarch64-apple-darwin',
  claude: 'claude-v0.113.0/claude',
};
const quote = (value) => "'" + String(value).replace(/'/g, "'\"'\"'") + "'";
const busyError = () => new Error('OPENBOX_ENGINE_BUSY: Close the CLI terminal before continuing');

async function privateDirectory(directory) {
  try { await fs.mkdir(directory, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw new Error('Expected a private CLI directory');
  }
}

function createOfficialTerminal({ profileDir, resources, openPath, execute = run,
  prepareKeychain = prepareClaudeKeychain }) {
  const stateRoot = path.join(profileDir, 'openbox-official');
  const attempts = new Map();
  async function environment(engine) {
    await privateDirectory(stateRoot);
    const state = path.join(stateRoot, engine);
    await privateDirectory(state);
    const home = path.join(state, engine === 'codex' ? 'home' : 'claude-home');
    const work = path.join(state, 'work');
    await privateDirectory(home);
    await privateDirectory(work);
    if (engine === 'claude') await prepareKeychain(home);
    // The native account and configuration are scoped to the profile, including
    // the credential store selected by the Codex app-server.
    if (engine === 'codex') {
      const config = path.join(home, 'config.toml');
      try {
        await fs.writeFile(config, 'model_provider = "openai"\ncli_auth_credentials_store = "file"\n', { flag: 'wx', mode: 0o600 });
      } catch (error) { if (error.code !== 'EEXIST') throw error; }
      if (!(await fs.lstat(config)).isFile()) throw new Error('Invalid Codex configuration file');
    }
    const env = {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      HOME: home,
      CFFIXED_USER_HOME: home,
      TMPDIR: state,
      LC_CTYPE: 'UTF-8',
      TERM: 'xterm-256color',
      ...(engine === 'codex'
        ? { CODEX_HOME: home }
        : { CLAUDE_CONFIG_DIR: path.join(home, '.claude'), DISABLE_UPDATES: '1' }),
    };
    return { state, work, env };
  }

  async function removeStaleLock(lock) {
    let data;
    try { data = await fs.readFile(lock, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    if (!/^[1-9]\d*\n$/.test(data)) throw busyError();
    try { process.kill(Number(data), 0); throw busyError(); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
    try { await fs.unlink(lock); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }

  async function withLease(engine, operation) {
    const key = JSON.stringify([profileDir, engine]);
    const previous = leaseQueues.get(key) || Promise.resolve();
    let release;
    const waiting = new Promise(resolve => { release = resolve; });
    leaseQueues.set(key, waiting);
    await previous;
    try {
      const { state } = await environment(engine);
      const lock = path.join(state, 'terminal.lock');
      await removeStaleLock(lock);
      const token = path.join(state, crypto.randomUUID());
      await fs.writeFile(token, `${process.pid}\n`, { mode: 0o600, flag: 'wx' });
      try { await fs.link(token, lock); }
      catch (error) {
        if (error.code === 'EEXIST') throw busyError();
        throw error;
      } finally { await fs.unlink(token); }
      try { return await operation(); }
      finally { await fs.unlink(lock); }
    } finally {
      release();
      if (leaseQueues.get(key) === waiting) leaseQueues.delete(key);
    }
  }

  async function inspect(engine, assets, modelId) {
    if (modelId !== undefined && (typeof modelId !== 'string' || !modelId || modelId.length > 256)) throw new Error('Invalid CLI model');
    return withLease(engine, async () => {
      const { state } = await environment(engine);
      const { stdout } = await execute(path.join(resources, 'openbox-host'),
        ['--official-acp', engine, state, assets, engine === 'codex' ? path.join(resources, 'node') : '-', ...(modelId === undefined ? [] : [modelId])],
        { timeout: 100000, maxBuffer: 128 * 1024, env: { PATH: '/usr/bin:/bin' }, cwd: state });
      const value = JSON.parse(stdout);
      if (!['authenticated', 'unauthenticated', 'unknown', 'not_required'].includes(value?.auth) ||
          !['available', 'unavailable'].includes(value.metadata_status) ||
          !Array.isArray(value.model_options) || value.model_options.length > 200 ||
          value.model_options.some((item) => !item || typeof item.id !== 'string' ||
            item.id.length === 0 || item.id.length > 128 || typeof item.name !== 'string' ||
            item.name.length === 0 || item.name.length > 160)) throw new Error('Invalid CLI model discovery');
      const model_options = value.auth === 'authenticated' && value.metadata_status === 'available'
        ? value.model_options.map(({ id, name }) => ({ id, name })) : [];
      const current_model = model_options.some(({ id }) => id === value.current_model) ? value.current_model : null;
      const inspected_model = current_model && value.inspected_model === current_model && (modelId === undefined || modelId === current_model) ? current_model : null;
      const option = value.reasoning_option;
      if (option !== null && (!option || Object.keys(option).sort().join(',') !== 'current_value,id,options' || typeof option.id !== 'string' || !option.id || option.id.length > 256 || typeof option.current_value !== 'string' || !Array.isArray(option.options) || !option.options.length || option.options.length > 100 || option.options.some(item => !item || Object.keys(item).sort().join(',') !== 'name,value' || typeof item.value !== 'string' || !item.value || item.value.length > 256 || typeof item.name !== 'string' || !item.name || item.name.length > 256) || new Set(option.options.map(item => item.value)).size !== option.options.length || !option.options.some(item => item.value === option.current_value))) throw new Error('Invalid CLI reasoning discovery');
      const reasoning_option = inspected_model && value.auth === 'authenticated' && value.metadata_status === 'available' ? option : null;
      return { auth: value.auth, metadata_status: value.metadata_status, model_options, current_model, inspected_model, reasoning_option };
    });
  }

  async function login(engine, assets) {
    const { state, work, env } = await environment(engine);
    const executable = path.join(assets, FILES[engine]);
    const lock = path.join(state, 'terminal.lock');
    await removeStaleLock(lock);
    const args = engine === 'codex' ? ['login'] : ['auth', 'login'];
    const pinned = manifest[engine].archives.flatMap(({ files }) => files).find(({ path: file }) => file === FILES[engine]);
    const attemptId = crypto.randomUUID();
    const script = path.join(state, `Launch ${engine} ${attemptId}.command`);
    const receipt = path.join(state, `login-${attemptId}.json`);
    await fs.writeFile(script, [
      '#!/bin/bash',
      'set -euo pipefail',
      'umask 077',
      `lock=${quote(lock)}`,
      `token=$(/usr/bin/mktemp ${quote(path.join(state, 'lease.XXXXXXXX'))})`,
      'printf "%s\\n" "$$" > "$token"',
      'if ! /bin/ln "$token" "$lock"; then /bin/rm -f "$token"; echo "Close the other CLI window and try again."; exit 1; fi',
      '/bin/rm -f "$token"',
      `receipt=${quote(receipt)}`,
      'finish() {',
      '  result=$?',
      '  trap - EXIT INT TERM',
      '  temporary=$(/usr/bin/mktemp "${receipt}.XXXXXXXX")',
      `  /usr/bin/printf '%s%s%s\\n' '${JSON.stringify({ schema: 'pupu.cli-login-result.v1', attempt_id: attemptId }).slice(0, -1)},"exit_code":' "$result" '}' > "$temporary"`,
      '  /bin/chmod 600 "$temporary"',
      '  /bin/mv -f "$temporary" "$receipt"',
      '  /bin/rm -f "$lock" "$0"',
      '}',
      'trap finish EXIT',
      'trap \'exit 130\' INT',
      'trap \'exit 143\' TERM',
      `test "$(/usr/bin/shasum -a 256 < ${quote(executable)})" = ${quote(pinned.sha256 + '  -')} || { echo "CLI integrity check failed."; exit 1; }`,
      `cd ${quote(work)}`,
      ['/usr/bin/env', '-i', ...Object.entries(env).map(([key, value]) => quote(`${key}=${value}`)),
        quote(executable), ...args.map(quote)].join(' '),
      '',
    ].join('\n'), { mode: 0o700, flag: 'wx' });
    const error = await openPath(script);
    if (error) { await fs.unlink(script); throw new Error('Could not open the native CLI terminal'); }
    attempts.set(attemptId, { engine, receipt, started: Date.now() });
    return { ok: true, attempt_id: attemptId };
  }
  async function loginStatus(engine, attemptId) {
    const attempt = attempts.get(attemptId);
    if (!attempt || attempt.engine !== engine) throw new Error('Unknown CLI login attempt');
    if (Date.now() - attempt.started > 10 * 60 * 1000) return { state: 'timed_out' };
    let handle;
    const flags = require('node:fs').constants;
    try { handle = await fs.open(attempt.receipt, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK); }
    catch (error) { if (error.code === 'ENOENT') return { state: 'connecting' }; throw error; }
    let value;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw new Error('Invalid CLI login receipt');
      const data = Buffer.alloc(1025); let offset = 0;
      while (offset < data.length) {
        const {bytesRead} = await handle.read(data, offset, data.length - offset, null);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      const after = await handle.stat();
      if (offset !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs || after.nlink !== 1) throw new Error('Invalid CLI login receipt');
      value = JSON.parse(data.subarray(0, offset).toString('utf8'));
    } finally { await handle.close(); }
    if (Object.keys(value).sort().join(',') !== 'attempt_id,exit_code,schema'
      || value.schema !== 'pupu.cli-login-result.v1' || value.attempt_id !== attemptId
      || !Number.isInteger(value.exit_code) || value.exit_code < 0 || value.exit_code > 255) throw new Error('Invalid CLI login receipt');
    return { state: value.exit_code === 0 ? 'checking' : [130, 143].includes(value.exit_code) ? 'cancelled' : 'login_failed' };
  }
  return { inspect, login, loginStatus, withLease, chatState: async (engine) => (await environment(engine)).state };
}

module.exports = { createOfficialTerminal };

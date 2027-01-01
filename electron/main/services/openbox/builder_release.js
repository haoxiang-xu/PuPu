// Release-only trust boundary. No process.env override, development binary,
// PATH lookup, user-supplied URL, model fixture or fallback to an API key.
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { execFile, spawn } = require('node:child_process');
const { verifyReleaseResources, verifyReleaseLaunch } = require('./release_manifest');
const { createBuilderHostLease } = require('./cli_builder_host_lease');
const pins = require('./managed_bundle_manifest.json');
const exec = promisify(execFile);
const unavailable = () => new Error('Builder CLI release unavailable');

async function readAdmission(file) {
  const flags = require('node:fs').constants;
  const handle = await fs.open(file, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || ![0, process.getuid()].includes(stat.uid)
      || (stat.mode & 0o022) || stat.size > 1024) throw unavailable();
    const data = Buffer.alloc(1025); let offset = 0;
    while (offset < data.length) {
      const {bytesRead} = await handle.read(data, offset, data.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (offset !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs
      || after.ctimeMs !== stat.ctimeMs || after.nlink !== 1) throw unavailable();
    return { data: data.subarray(0, offset), dev: stat.dev, ino: stat.ino, mtimeMs:stat.mtimeMs, ctimeMs:stat.ctimeMs };
  } finally { await handle.close(); }
}

async function readAdmissionRoot(root) {
  const flags = require('node:fs').constants;
  const handle = await fs.open(root, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isDirectory() || ![0, process.getuid()].includes(stat.uid) || (stat.mode & 0o022)) throw unavailable();
    return { dev:stat.dev, ino:stat.ino, mtimeMs:stat.mtimeMs, ctimeMs:stat.ctimeMs };
  } finally { await handle.close(); }
}

async function checkSignature(file, team, application = false, execute = exec) {
  if (!/^[A-Z0-9]{10}$/.test(team)) throw unavailable();
  const requirement = 'anchor apple generic and certificate leaf[subject.OU] = "' + team
    + '" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
    + (application ? ' and identifier "com.red.pupu"' : '');
  await execute('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', '-R=' + requirement, file],
    { timeout: 30000, env: { PATH: '/usr/bin:/bin' } });
}

// H1 checks the exact upstream runtime bytes before spawning Codex. A valid
// local re-signature still breaks that pin. Verify both the vendor and the pin.
async function checkPinnedNode(file) {
  const digest = require('node:crypto').createHash('sha256');
  for await (const data of require('node:fs').createReadStream(file)) digest.update(data);
  if (digest.digest('hex') !== 'ee6fb0e015284d83a91e8ec5213f43a157f8a392b58555301682892ba928c04a') throw unavailable();
  await checkSignature(file, 'HX7739G8FX');
}

async function readBuilderRelease(options, verify = checkSignature, verifyNode = checkPinnedNode) {
  const { resourcesPath, packaged, platform, arch } = options;
  if (!packaged || platform !== 'darwin' || arch !== 'arm64' || !path.isAbsolute(resourcesPath)
    || path.basename(resourcesPath) !== 'Resources' || path.basename(path.dirname(resourcesPath)) !== 'Contents') throw unavailable();
  const root = path.join(resourcesPath, 'openbox-acp');
  const file = path.join(root, 'builder-admission.json');
  if (await fs.realpath(root) !== root) throw unavailable();
  const openedRoot = await readAdmissionRoot(root);
  const opened = await readAdmission(file);
  const record = JSON.parse(opened.data.toString('utf8'));
  if (Object.keys(record).sort().join(',') !== 'protocol,schema,signed,source,team'
    || record.schema !== 'pupu.builder-admission.v1' || !/^[A-Z0-9]{10}$/.test(record.team)
    || !/^sha256:[a-f0-9]{64}$/.test(record.protocol)
    || ![record.signed, record.source].every(v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v))) throw unavailable();
  await verify(path.dirname(path.dirname(resourcesPath)), record.team, true);
  const verifiedRoot = await readAdmissionRoot(root);
  const verified = await readAdmission(file);
  if (JSON.stringify(openedRoot) !== JSON.stringify(verifiedRoot)
    || opened.dev !== verified.dev || opened.ino !== verified.ino || opened.mtimeMs !== verified.mtimeMs
    || opened.ctimeMs !== verified.ctimeMs || !opened.data.equals(verified.data)) throw unavailable();
  if ((await fs.readdir(root)).sort().join(',') !== 'builder-admission.json,node,openbox-host,openbox-pdf-pages,openbox-release.json') throw unavailable();
  const release = await verifyReleaseResources(options, record.signed);
  for (const [role, file] of Object.entries(release.executablePaths)) {
    if (role === 'node') await verifyNode(file);
    else await verify(file, record.team);
  }
  return Object.freeze({
    protocol: record.protocol, root, digest: record.signed,
    launch: engine => verifyReleaseLaunch(options, { manifestSha256: record.signed, engine, profileDir: options.profileDir }),
  });
}

function componentPins(release) {
  const roles = release.engine === 'codex'
    ? { 'index.js': 'adapter', 'codex-aarch64-apple-darwin': 'cli', 'codex-code-mode-host': 'helper' }
    : { 'claude-agent-acp': 'adapter', claude: 'cli' };
  const components = {};
  for (const file of pins[release.engine].archives.flatMap(archive => archive.files)) {
    const role = roles[path.basename(file.path)];
    if (!role || components[role]) throw unavailable();
    components[role] = file.sha256;
  }
  if (release.engine === 'codex') components.runtime = release.executableIdentities.node.sha256;
  return components;
}

function bootstrap(child) {
  return new Promise((resolve, reject) => {
    let bytes = '';
    const fail = () => finish(null);
    const timer = setTimeout(fail, 20000);
    function finish(value) {
      clearTimeout(timer);
      child.off('exit', fail);
      child.off('error', fail);
      child.stdout.off('data', read);
      child.stdout.resume();
      if (value) resolve(value);
      else reject(unavailable());
    }
    function read(chunk) {
      bytes += chunk.toString('utf8');
      if (bytes.length > 4096) return fail();
      if (!bytes.includes('\n')) return;
      try { finish(JSON.parse(bytes.split('\n', 1)[0])); } catch (_) { fail(); }
    }
    child.once('exit', fail);
    child.once('error', fail);
    child.stdout.on('data', read);
  });
}

async function launchBuilderHost({ release, state, policyDigest, bundleDigest, authorize, signal },
  { spawnProcess = spawn, execute = exec } = {}) {
  const { engine, executablePaths, executableIdentities, managedAssets } = release;
  if (signal.aborted || !['codex','claude'].includes(engine)
    || ![state, managedAssets, executablePaths.host, executablePaths.node].every(path.isAbsolute)) throw unavailable();
  const child = spawnProcess(executablePaths.host, ['--official-chat-acp', engine, state, managedAssets,
    engine === 'codex' ? executablePaths.node : '-', '--chat-capabilities'], {
    cwd: state, detached: true, stdio: ['ignore','pipe','ignore'],
    env: { PATH: '/usr/bin:/bin', HOME: state, TMPDIR: state, LANG: 'C' },
  });
  let revoked = false;
  let lease;
  const close = () => {
    if (revoked) return;
    revoked = true;
    signal.removeEventListener('abort', close);
    lease?.revoke();
    if (child.exitCode !== null || child.signalCode !== null || !(child.pid > 1)) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 3000);
    timer.unref();
    child.once('exit', () => clearTimeout(timer));
  };
  signal.addEventListener('abort', close, { once: true });
  child.on('error', close);
  child.on('exit', close);
  try {
    const config = await bootstrap(child);
    const { stdout } = await execute('/usr/sbin/lsof', ['-nP', '-a', '-p', String(child.pid), '-d', 'txt', '-Fn'],
      { timeout: 5000, maxBuffer: 1024 * 1024, env: { PATH: '/usr/bin:/bin' } });
    if (revoked || signal.aborted || !stdout.split('\n').includes('n' + executablePaths.host)) throw unavailable();
    lease = createBuilderHostLease({ engine, child, bootstrap: config, hostSha256: executableIdentities.host.sha256,
      components: componentPins(release), policyDigest, bundleDigest, authorize });
    return lease;
  } catch (_) { close(); throw unavailable(); }
}
module.exports = { readBuilderRelease, launchBuilderHost, checkSignature, checkPinnedNode };

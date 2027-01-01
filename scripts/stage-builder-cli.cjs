// Optional macOS arm64 afterPack step. The outer application signature covers
// the admission record AND the post-sign manifest. Never re-sign these three
// files during the outer signing pass, which would invalidate their digests.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const { verifyReleaseResources } = require('../electron/main/services/openbox/release_manifest');
const { checkSignature, checkPinnedNode } = require('../electron/main/services/openbox/builder_release');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const requireValue = (condition, reason) => {
  if (!condition) throw new Error('Builder CLI staging refused: ' + reason);
};

async function sign(file, identity, team) {
  await exec('/usr/bin/codesign', ['--force', '--timestamp', '--options', 'runtime', '--sign', identity, file]);
  await checkSignature(file, team);
}

async function verifyRuntime(file) {
  // Preserve the signed Node.js Foundation runtime and its V8 entitlements.
  await checkPinnedNode(file);
  const { stdout } = await exec(file, ['-p', '6 * 7'], {
    cwd: path.dirname(file), env: { PATH: '/usr/bin:/bin' }, timeout: 15000, maxBuffer: 16384,
  });
  requireValue(stdout.trim() === '42', 'signed Node startup');
}

async function stageBuilderCli({ target, resourcesDir, env = process.env, signFile = sign, verifyNode = verifyRuntime }) {
  const stage = env.PUPU_BUILDER_CLI_STAGE;
  if (target !== 'darwin-arm64') return;
  const dest = path.join(resourcesDir, 'openbox-acp');
  const existing = await fs.lstat(dest).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (!stage) {
    requireValue(!existing || !(await fs.readdir(dest)).some(f => ['builder-admission.json','openbox-release.json'].includes(f)),
      'unexpected release payload');
    return;
  }
  const ci = env.PUPU_BUILDER_CLI_CI;
  const pin = env.PUPU_BUILDER_CLI_SHA256;
  const team = env.PUPU_BUILDER_CLI_TEAM;
  const identity = env.PUPU_BUILDER_CLI_IDENTITY;
  const protocol = env.PUPU_BUILDER_CLI_PROTOCOL;
  requireValue(!existing && path.isAbsolute(stage) && ci && path.isAbsolute(ci)
    && /^[a-f0-9]{64}$/.test(pin) && /^[A-Z0-9]{10}$/.test(team)
    && /^[a-fA-F0-9]{40}$/.test(identity) && /^sha256:[a-f0-9]{64}$/.test(protocol), 'incomplete inputs');
  requireValue((await fs.lstat(stage)).isDirectory() && (await fs.lstat(ci)).isDirectory(), 'invalid path');
  const payload = ['node','openbox-host','openbox-pdf-pages','openbox-release.json'];
  requireValue((await fs.readdir(stage)).sort().join(',') === payload.join(','), 'unexpected files');
  const original = await fs.readFile(path.join(stage, 'openbox-release.json'));
  requireValue(hash(original) === pin, 'stage digest');
  const manifest = JSON.parse(original);
  const source = manifest.host_source;
  const raw = await fs.readFile(path.join(ci, 'MANIFEST.json'));
  const evidence = JSON.parse(raw);
  requireValue(hash(raw) === source?.ci_manifest_sha256 && evidence.schema === 'openbox.host-evidence.v1'
    && evidence.status === 'passed' && evidence.source?.tree_clean === true
    && evidence.source.commit === source.commit && evidence.source.repository === source.repository
    && evidence.platform?.arch === 'arm64' && evidence.binary?.path === 'openbox-host'
    && evidence.binary.sha256 === source.ci_binary_sha256
    && evidence.ci?.run_url === 'https://github.com/haoxiang-xu/OpenBox/actions/runs/' + source.ci_run_id
    && Array.isArray(evidence.not_run_inside_tests) && !evidence.not_run_inside_tests.length
    && Array.isArray(evidence.results) && evidence.results.length > 0
    && evidence.results.every(x => x.status === 'PASS' && x.exit === 0), 'CI evidence');
  requireValue(hash(await fs.readFile(path.join(ci, 'openbox-host'))) === source.ci_binary_sha256, 'CI Host');
  // Work in a disposable sibling. Only these fixed filenames may cross into Resources.
  const temp = await fs.mkdtemp(path.join(resourcesDir, '.cli-'));
  const root = path.join(temp, 'openbox-acp');
  const options = { packaged: true, resourcesPath: temp, platform: 'darwin', arch: 'arm64' };
  try {
    await fs.mkdir(root);
    for (const file of payload) {
      const src = path.join(stage, file);
      requireValue((await fs.lstat(src)).isFile(), 'expected regular files');
      await fs.copyFile(src, path.join(root, file), fs.constants.COPYFILE_EXCL);
    }
    const verified = await verifyReleaseResources(options, pin);
    requireValue(verified.executableIdentities.host.sha256 === source.ci_binary_sha256, 'source Host');
    for (const item of manifest.files) {
      const filename = path.join(root, item.path);
      await fs.chmod(filename, 0o755);
      if (item.path === 'node') await verifyNode(filename);
      else await signFile(filename, identity, team);
      const bytes = await fs.readFile(filename);
      if (item.path === 'node') requireValue(hash(bytes) === item.sha256, 'Node identity changed');
      item.sha256 = hash(bytes);
      item.size = bytes.length;
    }
    const sealed = Buffer.from(JSON.stringify(manifest) + '\n');
    await fs.writeFile(path.join(root, 'openbox-release.json'), sealed);
    await verifyReleaseResources(options, hash(sealed));
    await fs.writeFile(path.join(root, 'builder-admission.json'), JSON.stringify({
      schema: 'pupu.builder-admission.v1', team, protocol, source: pin, signed: hash(sealed),
    }) + '\n', { flag: 'wx' });
    await fs.rename(root, dest);
  } finally { await fs.rm(temp, { recursive: true, force: true }); }
}
module.exports = { stageBuilderCli };

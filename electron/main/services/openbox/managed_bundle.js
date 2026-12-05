const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { spawn } = require('child_process');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const manifest = require('./managed_bundle_manifest.json');

const MAX_ARCHIVE = 350 * 1024 * 1024;
const MAX_FILE = 500 * 1024 * 1024;

function digestFile(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const input = fs.createReadStream(file);
    input.on('error', reject);
    input.on('data', (chunk) => hash.update(chunk));
    input.on('end', () => resolve(hash.digest('hex')));
  });
}

function safePath(root, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || relative.split('/').some((part) => !part || part === '.' || part === '..')) throw new Error('Invalid bundle path');
  return path.join(root, relative);
}

async function checkFiles(root, definition) {
  for (const archive of definition.archives) for (const file of archive.files) {
    const target = safePath(root, file.path);
    let current = root;
    for (const part of file.path.split('/')) {
      current = path.join(current, part);
      const stat = await fsp.lstat(current);
      if (stat.isSymbolicLink()) throw new Error('Bundle contains a symlink');
    }
    const stat = await fsp.stat(target);
    if (!stat.isFile() || (file.executable && !(stat.mode & 0o111)) || await digestFile(target) !== file.sha256) throw new Error(`Invalid managed bundle file: ${file.path}`);
  }
}

function request(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 8 || new URL(url).protocol !== 'https:') return reject(new Error('Invalid download redirect'));
    const req = https.get(url, { headers: { 'User-Agent': 'PuPu-OpenBox' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        request(new URL(res.headers.location, url).href, redirects + 1).then(resolve, reject);
      } else if (res.statusCode !== 200) {
        res.resume(); reject(new Error(`Bundle download failed: HTTP ${res.statusCode}`));
      } else resolve(res);
    });
    req.setTimeout(60000, () => req.destroy(new Error('Bundle download timed out')));
    req.on('error', reject);
  });
}

function bounded(limit, onBytes) {
  let count = 0;
  return new Transform({ transform(chunk, encoding, callback) {
    count += chunk.length;
    if (count > limit) return callback(new Error('Bundle size limit exceeded'));
    if (onBytes) onBytes(count);
    callback(null, chunk);
  } });
}

async function extract(archivePath, archive, file, target) {
  await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const args = archive.format === 'zip' ? ['-p', archivePath, file.entry] : ['-xOzf', archivePath, file.entry];
  const child = spawn(archive.format === 'zip' ? '/usr/bin/unzip' : '/usr/bin/tar', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-2048); });
  const exit = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(`Bundle extraction failed: ${stderr}`)));
  });
  try {
    await Promise.all([pipeline(child.stdout, bounded(MAX_FILE), fs.createWriteStream(target, { flags: 'wx', mode: file.executable ? 0o700 : 0o600 })), exit]);
  } catch (error) { child.kill(); throw error; }
}

function createManagedBundleInstaller({ definitions = manifest, download = request, platform = process.platform, arch = process.arch } = {}) {
  function locations(profileDir, engine) {
    if (!path.isAbsolute(profileDir) || !Object.prototype.hasOwnProperty.call(definitions, engine)) throw new Error('Invalid managed bundle request');
    if (platform !== 'darwin' || arch !== 'arm64') throw new Error('Managed bundles currently support macOS arm64 only');
    const root = path.join(profileDir, 'openbox-managed');
    const parent = path.join(root, engine);
    const id = crypto.createHash('sha256').update(JSON.stringify(definitions[engine])).digest('hex');
    const final = path.join(parent, id);
    return { root, parent, final, assets: path.join(final, 'assets') };
  }
  async function directoryWithoutSymlink(directory, create) {
    if (create) {
      try { await fsp.mkdir(directory, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    const stat = await fsp.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid managed bundle directory');
  }
  async function checkAncestors(loc, create) {
    await directoryWithoutSymlink(loc.root, create);
    await directoryWithoutSymlink(loc.parent, create);
  }
  async function verifyManagedBundle({ profileDir, engine }) {
    const loc = locations(profileDir, engine);
    await checkAncestors(loc, false);
    await directoryWithoutSymlink(loc.final, false);
    await directoryWithoutSymlink(loc.assets, false);
    await checkFiles(loc.assets, definitions[engine]);
    return loc.assets;
  }
  async function ensureManagedBundle({ profileDir, engine, onProgress = () => {} }) {
    const loc = locations(profileDir, engine);
    await fsp.mkdir(profileDir, { recursive: true, mode: 0o700 });
    await checkAncestors(loc, true);
    try { return await verifyManagedBundle({ profileDir, engine }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    let stage = await fsp.mkdtemp(path.join(loc.parent, '.stage-'));
    try {
      const assets = path.join(stage, 'assets');
      await fsp.mkdir(assets, { mode: 0o700 });
      for (const [index, archive] of definitions[engine].archives.entries()) {
        const archivePath = path.join(stage, `download-${index}`);
        const response = await download(archive.url);
        const totalBytes = Number(response.headers && response.headers['content-length']) || null;
        if (totalBytes > MAX_ARCHIVE) { response.destroy(); throw new Error('Bundle size limit exceeded'); }
        await pipeline(response, bounded(MAX_ARCHIVE, (downloadedBytes) => onProgress({ engine, phase: 'download', downloadedBytes, totalBytes })), fs.createWriteStream(archivePath, { flags: 'wx', mode: 0o600 }));
        if (await digestFile(archivePath) !== archive.sha256) throw new Error('Bundle archive checksum mismatch');
        onProgress({ engine, phase: 'extract', downloadedBytes: 0, totalBytes: null });
        for (const file of archive.files) await extract(archivePath, archive, file, safePath(assets, file.path));
        await fsp.unlink(archivePath);
      }
      await checkFiles(assets, definitions[engine]);
      // A concurrent process may have published the same identity first. Neither
      // process removes or replaces an existing immutable version.
      await checkAncestors(loc, false);
      try { await fsp.rename(stage, loc.final); stage = null; }
      catch (error) { if (error.code !== 'EEXIST' && error.code !== 'ENOTEMPTY') throw error; }
      return await verifyManagedBundle({ profileDir, engine });
    } finally {
      if (stage) await fsp.rm(stage, { recursive: true, force: true });
    }
  }
  async function uninstallManagedBundle({ profileDir, engine }) {
    const loc = locations(profileDir, engine);
    try { await checkAncestors(loc, false); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    // rm unlinks a symlink at the final component rather than following it.
    // Do not remove the engine directory: other bundle revisions may live there.
    await fsp.rm(loc.final, { recursive: true, force: true });
  }
  return { ensureManagedBundle, verifyManagedBundle, uninstallManagedBundle };
}

module.exports = { ...createManagedBundleInstaller(), createManagedBundleInstaller };

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { verifyManagedBundle } = require('./managed_bundle');

// BC-611 consumes the fixed OpenBox staging envelope. The packaged caller
// still needs to establish the signature and actual launched process identity.
const SCHEMA = 'openbox.release_bundle.v1';
const PURPOSE = 'pupu-release';
const HOST_CAPABILITIES = 'openbox.offline.capabilities.v1';
const HOST_QUESTION_CAPABILITIES = 'openbox.offline.question-capabilities.v1';
const MANIFEST = 'openbox-release.json';
const ENGINE_MANIFEST = 'managed_bundle_manifest.json';
const MANIFEST_LIMIT = 64 * 1024;
const FILES = Object.freeze({
  'openbox-host': { key: 'host', role: 'host' },
  node: { key: 'node', role: 'runtime' },
  'openbox-pdf-pages': { key: 'pdf_helper', role: 'media_helper' },
});
const NODE_ORIGIN = Object.freeze({
  archive: 'node-v24.18.0-darwin-arm64.tar.xz',
  archive_sha256: '4477b9f78efb77744cf5eb57a0e9594dba66466b38b4e93fa9f35cb907a095a6',
  member: 'node-v24.18.0-darwin-arm64/bin/node',
});
const SHA256 = /^[0-9a-f]{64}$/;
const CPU_ARM64 = 0x0100000c;

function unavailable(reason, details) {
  const code = `OPENBOX_RELEASE_${reason}`;
  return Object.assign(new Error(details ? `${code}: ${details}` : code), { code });
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function isSha256(value) {
  return typeof value === 'string' && value.length === 64 && SHA256.test(value);
}

function exactKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const expected = keys.split(',');
  return Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
}

async function readAt(file, length, position = 0) {
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const result = await file.read(bytes, offset, length - offset, position + offset);
    if (!result.bytesRead) return null;
    offset += result.bytesRead;
  }
  return bytes;
}

function isArm64Executable(header) {
  return header && header.readUInt32LE(0) === 0xfeedfacf &&
    header.readUInt32LE(4) === CPU_ARM64 && header.readUInt32LE(12) === 2;
}

async function supportsArm64(file, size) {
  if (size < 32) return false;
  const header = await readAt(file, 32);
  if (!header) return false;
  if (isArm64Executable(header)) return true;
  const magic = header.readUInt32BE(0);
  if (magic !== 0xcafebabe && magic !== 0xcafebabf) return false;
  const fat64 = magic === 0xcafebabf;
  const count = header.readUInt32BE(4);
  const entrySize = fat64 ? 32 : 20;
  const tableEnd = 8 + count * entrySize;
  if (count < 1 || count > 32 || tableEnd > size) return false;
  const entries = await readAt(file, tableEnd - 8, 8);
  if (!entries) return false;
  for (let i = 0; i < entries.length; i += entrySize) {
    if (entries.readUInt32BE(i) !== CPU_ARM64) continue;
    const offset = fat64 ? entries.readBigUInt64BE(i + 8) : BigInt(entries.readUInt32BE(i + 8));
    const length = fat64 ? entries.readBigUInt64BE(i + 16) : BigInt(entries.readUInt32BE(i + 12));
    if (offset < BigInt(tableEnd) || length < 32n || offset + length > BigInt(size)) return false;
    return isArm64Executable(await readAt(file, 32, Number(offset)));
  }
  return false;
}

// The signed resource root and flat filenames are determined by Main. The
// release manifest cannot redirect reads to a different role, path or link.
async function checkedFile(root, filename, kind, inspect) {
  const filePath = path.join(root, filename);
  let handle;
  try {
    handle = await fs.promises.open(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const before = await handle.stat();
    if (!before.isFile()) throw unavailable(`${kind}_INVALID`, filename);
    const result = await inspect(handle, before);
    const after = await fs.promises.lstat(filePath);
    if (!after.isFile() || before.dev !== after.dev || before.ino !== after.ino ||
        before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw unavailable(`${kind}_INVALID`, filename);
    }
    return result;
  } catch (error) {
    if (error.code?.startsWith('OPENBOX_RELEASE_')) throw error;
    throw unavailable(`${kind}_${error.code === 'ENOENT' ? 'MISSING' : 'INVALID'}`, filename);
  } finally {
    if (handle) await handle.close();
  }
}

function checkManifest(manifest) {
  if (!exactKeys(manifest, 'schema,purpose,platform,host_contract,host_source,files,engine_manifest') ||
      typeof manifest.purpose !== 'string' || !exactKeys(manifest.platform, 'os,arch') ||
      !Array.isArray(manifest.files) || manifest.files.length !== Object.keys(FILES).length) {
    throw unavailable('MANIFEST_INVALID');
  }
  if (manifest.schema !== SCHEMA) throw unavailable('SCHEMA_UNSUPPORTED');
  if (manifest.purpose !== PURPOSE) throw unavailable('PURPOSE_UNSUPPORTED');
  if (manifest.platform.os !== 'darwin' || manifest.platform.arch !== 'arm64') throw unavailable('PLATFORM_UNSUPPORTED');
  const contract = manifest.host_contract;
  if (!exactKeys(contract, 'capabilities,requires,question_capabilities') ||
      contract.capabilities !== HOST_CAPABILITIES || contract.question_capabilities !== HOST_QUESTION_CAPABILITIES ||
      !exactKeys(contract.requires, 'pupu_tools_multiturn,pupu_tools_cancel') ||
      contract.requires.pupu_tools_multiturn !== true || contract.requires.pupu_tools_cancel !== 1) {
    throw unavailable('CONTRACT_UNSUPPORTED');
  }
  // CI provenance identifies the original build. It never provides the
  // expected bytes for the signed executable checked against its file entry.
  const provenance = manifest.host_source;
  if (!exactKeys(provenance, 'repository,commit,ci_workflow,ci_run_id,ci_manifest_sha256,ci_binary_sha256') ||
      provenance.repository !== 'haoxiang-xu/OpenBox' || provenance.ci_workflow !== '.github/workflows/ci.yml' ||
      typeof provenance.commit !== 'string' || provenance.commit.length !== 40 || !/^[0-9a-f]{40}$/.test(provenance.commit) ||
      typeof provenance.ci_run_id !== 'string' || !/^[1-9]/.test(provenance.ci_run_id) || /[^0-9]/.test(provenance.ci_run_id) ||
      !isSha256(provenance.ci_manifest_sha256) || !isSha256(provenance.ci_binary_sha256)) {
    throw unavailable('PROVENANCE_INVALID');
  }
  const pins = manifest.engine_manifest;
  if (!exactKeys(pins, 'path,sha256') || pins.path !== ENGINE_MANIFEST || !isSha256(pins.sha256)) {
    throw unavailable('MANIFEST_INVALID');
  }
  const seen = new Set();
  for (const item of manifest.files) {
    const needsOrigin = item?.path === 'node';
    const fields = needsOrigin ? 'path,size,sha256,executable,role,origin' : 'path,size,sha256,executable,role';
    if (!exactKeys(item, fields) || typeof item.path !== 'string' || !Object.hasOwn(FILES, item.path) ||
        seen.has(item.path) || item.role !== FILES[item.path].role || item.executable !== true ||
        !Number.isSafeInteger(item.size) || item.size < 32 || !isSha256(item.sha256) ||
        (needsOrigin && (!exactKeys(item.origin, 'archive,archive_sha256,member') ||
          Object.entries(NODE_ORIGIN).some(([key, value]) => item.origin[key] !== value)))) {
      throw unavailable('MANIFEST_INVALID');
    }
    seen.add(item.path);
  }
}

async function checkExecutable(root, item) {
  return checkedFile(root, item.path, 'ASSET', async (handle, stat) => {
    if (stat.size !== item.size || !(stat.mode & 0o111)) throw unavailable('ASSET_INVALID', item.path);
    const hash = crypto.createHash('sha256');
    for await (const chunk of handle.createReadStream({ start: 0, end: item.size - 1, autoClose: false })) {
      hash.update(chunk);
    }
    if (hash.digest('hex') !== item.sha256) throw unavailable('ASSET_INVALID', item.path);
    if (!await supportsArm64(handle, item.size)) throw unavailable('ASSET_ARCH_MISMATCH', item.path);
    return path.join(root, item.path);
  });
}

async function verifyReleaseResources({
  packaged, resourcesPath, appVersion, platform = process.platform, arch = process.arch,
} = {}, expectedManifestSha256) {
  if (packaged !== true || typeof resourcesPath !== 'string' || !path.isAbsolute(resourcesPath)) {
    throw unavailable('REQUIRE_PACKAGED_APP');
  }
  if (platform !== 'darwin' || arch !== 'arm64') throw unavailable('PLATFORM_UNSUPPORTED');
  if (appVersion !== undefined && (typeof appVersion !== 'string' || !appVersion)) {
    throw unavailable('VERSION_MISMATCH');
  }
  const root = path.join(resourcesPath, 'openbox-acp');
  const stat = await fs.promises.lstat(root).catch(error => {
    throw unavailable(error.code === 'ENOENT' ? 'MANIFEST_MISSING' : 'MANIFEST_INVALID');
  });
  if (!stat.isDirectory()) throw unavailable('MANIFEST_INVALID');
  const bytes = await checkedFile(root, MANIFEST, 'MANIFEST', async (handle, info) => {
    if (info.size > MANIFEST_LIMIT) throw unavailable('MANIFEST_INVALID');
    const data = await readAt(handle, info.size);
    if (!data) throw unavailable('MANIFEST_INVALID');
    return data;
  });
  const manifestSha256 = sha256(bytes);
  if (expectedManifestSha256 !== undefined && manifestSha256 !== expectedManifestSha256) {
    throw unavailable('MANIFEST_CHANGED');
  }
  let manifest;
  try { manifest = JSON.parse(bytes.toString('utf8')); } catch (_) { throw unavailable('MANIFEST_INVALID'); }
  checkManifest(manifest);
  // Compare the raw bytes of the same fixed application asset read by the
  // managed installer, including when the application is in an ASAR.
  const pinBytes = await fs.promises.readFile(path.join(__dirname, ENGINE_MANIFEST)).catch(() => {
    throw unavailable('PINS_MISMATCH');
  });
  const engineManifestSha256 = sha256(pinBytes);
  if (manifest.engine_manifest.sha256 !== engineManifestSha256) throw unavailable('PINS_MISMATCH');
  const executablePaths = {};
  const executableIdentities = {};
  for (const item of manifest.files) {
    const role = FILES[item.path].key;
    const filename = await checkExecutable(root, item);
    executablePaths[role] = filename;
    executableIdentities[role] = { path: filename, size: item.size, sha256: item.sha256 };
  }
  const verifiedRoot = await fs.promises.lstat(root).catch(() => null);
  if (!verifiedRoot?.isDirectory() || stat.dev !== verifiedRoot.dev || stat.ino !== verifiedRoot.ino) {
    throw unavailable('MANIFEST_INVALID');
  }
  return {
    manifestSha256, engineManifestSha256,
    ...(appVersion === undefined ? {} : { appVersion }),
    hostContract: manifest.host_contract,
    hostSource: manifest.host_source,
    executablePaths,
    executableIdentities,
  };
}

// Call again for each launch. No installation, PATH lookup, or process start
// occurs here. The eventual caller still has to verify the spawned identity.
async function verifyReleaseLaunch(options, { manifestSha256, engine, profileDir } = {}) {
  if (!isSha256(manifestSha256)) throw unavailable('MANIFEST_CHANGED');
  if (engine !== 'codex' && engine !== 'claude') throw unavailable('ENGINE_UNSUPPORTED');
  const release = await verifyReleaseResources(options, manifestSha256);
  let managedAssets;
  try {
    managedAssets = await verifyManagedBundle({ profileDir, engine });
  } catch (error) {
    throw unavailable(error.code === 'ENOENT' ? 'CACHE_MISSING' : 'CACHE_INVALID');
  }
  return { ...release, engine, managedAssets };
}

module.exports = { verifyReleaseResources, verifyReleaseLaunch };

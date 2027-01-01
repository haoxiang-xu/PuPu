const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

jest.mock('../../main/services/openbox/managed_bundle', () => {
  const actual = jest.requireActual('../../main/services/openbox/managed_bundle');
  return { ...actual, verifyManagedBundle: jest.fn(actual.verifyManagedBundle) };
});

const managed = require('../../main/services/openbox/managed_bundle');
const managedPins = require('../../main/services/openbox/managed_bundle_manifest.json');
const rawManagedPins = fs.readFileSync(require.resolve('../../main/services/openbox/managed_bundle_manifest.json'));
const { verifyReleaseResources, verifyReleaseLaunch } = require('../../main/services/openbox/release_manifest');
const actualManagedVerify = managed.createManagedBundleInstaller({
  platform: 'darwin',
  arch: 'arm64',
}).verifyManagedBundle;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function thinExecutable(cpu = 0x0100000c, type = 2) {
  const header = Buffer.alloc(48);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeUInt32LE(cpu, 4);
  header.writeUInt32LE(type, 12);
  return header;
}

function universalExecutable(slice = thinExecutable()) {
  const fat = Buffer.alloc(72 + slice.length);
  fat.writeUInt32BE(0xcafebabe, 0);
  fat.writeUInt32BE(1, 4);
  fat.writeUInt32BE(0x0100000c, 8);
  fat.writeUInt32BE(72, 16);
  fat.writeUInt32BE(slice.length, 20);
  slice.copy(fat, 72);
  return fat;
}

describe('BC-611 release OpenBox resources', () => {
  let dir, root, manifest, options, profileDir;
  const manifestBytes = () => JSON.stringify(manifest, null, 2) + '\n';
  const writeManifest = () => fs.writeFileSync(path.join(root, 'openbox-release.json'), manifestBytes());
  const entry = role => manifest.files.find(item => item.role === role);
  const writeAsset = (role, bytes) => {
    const item = entry(role);
    fs.writeFileSync(path.join(root, item.path), bytes, { mode: 0o700 });
    item.size = bytes.length;
    item.sha256 = hash(bytes);
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pupu-release-manifest-test-'));
    root = path.join(dir, 'openbox-acp');
    profileDir = path.join(dir, 'private-profile');
    fs.mkdirSync(root);
    options = { packaged: true, resourcesPath: dir, appVersion: '0.2.1', platform: 'darwin', arch: 'arm64' };
    // Shape and literals from OpenBox 713ae55 stage_release.py; the binary
    // bytes and evidence hashes are synthetic.
    manifest = {
      schema: 'openbox.release_bundle.v1',
      purpose: 'pupu-release',
      platform: { os: 'darwin', arch: 'arm64' },
      host_contract: {
        capabilities: 'openbox.offline.capabilities.v1',
        requires: { pupu_tools_multiturn: true, pupu_tools_cancel: 1 },
        question_capabilities: 'openbox.offline.question-capabilities.v1',
      },
      host_source: {
        repository: 'haoxiang-xu/OpenBox',
        commit: 'a'.repeat(40),
        ci_workflow: '.github/workflows/ci.yml',
        ci_run_id: '123456789',
        ci_manifest_sha256: hash('original CI manifest'),
        ci_binary_sha256: hash(thinExecutable()),
      },
      engine_manifest: { path: 'managed_bundle_manifest.json', sha256: hash(rawManagedPins) },
      files: [
        { path: 'openbox-host', role: 'host', executable: true },
        { path: 'openbox-pdf-pages', role: 'media_helper', executable: true },
        { path: 'node', role: 'runtime', executable: true, origin: {
          archive: 'node-v24.18.0-darwin-arm64.tar.xz',
          archive_sha256: '4477b9f78efb77744cf5eb57a0e9594dba66466b38b4e93fa9f35cb907a095a6',
          member: 'node-v24.18.0-darwin-arm64/bin/node',
        } },
      ],
    };
    for (const { role } of manifest.files) writeAsset(role, thinExecutable());
    writeManifest();
    managed.verifyManagedBundle.mockReset().mockImplementation(actualManagedVerify);
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('verifies exact packaged identity without reading or installing managed assets', async () => {
    const observed = await verifyReleaseResources(options);
    expect(observed).toEqual({
      manifestSha256: hash(manifestBytes()),
      appVersion: '0.2.1',
      engineManifestSha256: hash(rawManagedPins),
      hostContract: manifest.host_contract,
      hostSource: manifest.host_source,
      executablePaths: {
        host: path.join(root, 'openbox-host'),
        node: path.join(root, 'node'),
        pdf_helper: path.join(root, 'openbox-pdf-pages'),
      },
      executableIdentities: {
        host: { path: path.join(root, 'openbox-host'), size: 48, sha256: hash(thinExecutable()) },
        node: { path: path.join(root, 'node'), size: 48, sha256: hash(thinExecutable()) },
        pdf_helper: { path: path.join(root, 'openbox-pdf-pages'), size: 48, sha256: hash(thinExecutable()) },
      },
    });
    expect(managed.verifyManagedBundle).not.toHaveBeenCalled();
    expect(fs.existsSync(profileDir)).toBe(false);
  });

  test('records original Host CI hashes separately from the signed asset digest', async () => {
    const ciBytes = thinExecutable();
    ciBytes[ciBytes.length - 1] = 1;
    manifest.host_source.ci_binary_sha256 = hash(ciBytes);
    expect(manifest.host_source.ci_binary_sha256).not.toBe(entry('host').sha256);
    writeManifest();
    const observed = await verifyReleaseResources(options);
    expect(observed.hostSource).toEqual(manifest.host_source);
    expect(observed.executableIdentities.host.sha256).toBe(hash(thinExecutable()));
    expect(observed.executableIdentities.host.sha256).not.toBe(observed.hostSource.ci_binary_sha256);

    // Original CI bytes cannot stand in for the signed installed Host.
    fs.writeFileSync(path.join(root, entry('host').path), ciBytes);
    await expect(verifyReleaseResources(options)).rejects.toHaveProperty('code', 'OPENBOX_RELEASE_ASSET_INVALID');
  });

  test('requires the engine manifest digest over its original packaged bytes', async () => {
    const serializedSha = hash(JSON.stringify(managedPins));
    expect(serializedSha).not.toBe(hash(rawManagedPins));
    manifest.engine_manifest.sha256 = serializedSha;
    writeManifest();
    await expect(verifyReleaseResources(options)).rejects.toHaveProperty('code', 'OPENBOX_RELEASE_PINS_MISMATCH');
  });

  test('recognizes an arm64 executable slice in a universal helper', async () => {
    writeAsset('media_helper', universalExecutable());
    writeManifest();
    const observed = await verifyReleaseResources(options);
    expect(observed.executableIdentities.pdf_helper).toEqual({
      path: path.join(root, 'openbox-pdf-pages'),
      size: universalExecutable().length,
      sha256: hash(universalExecutable()),
    });
  });

  test('uses roles and paths independently of staging inventory order', async () => {
    manifest.files.reverse();
    writeManifest();
    const observed = await verifyReleaseResources(options);
    expect(observed.executablePaths).toEqual({
      host: path.join(root, 'openbox-host'), node: path.join(root, 'node'), pdf_helper: path.join(root, 'openbox-pdf-pages'),
    });
  });

  test('a QA fixture is neither an eligible manifest nor a fallback', async () => {
    const qa = JSON.stringify({ schema: 1, purpose: 'local-offline-acceptance', sha256: {} });
    fs.unlinkSync(path.join(root, 'openbox-release.json'));
    fs.writeFileSync(path.join(root, 'qa-offline.json'), qa);
    await expect(verifyReleaseResources(options)).rejects.toHaveProperty('code', 'OPENBOX_RELEASE_MANIFEST_MISSING');
    fs.writeFileSync(path.join(root, 'openbox-release.json'), qa);
    await expect(verifyReleaseResources(options)).rejects.toHaveProperty('code', 'OPENBOX_RELEASE_MANIFEST_INVALID');
  });

  test('rejects the previous draft schema with its original closed fields', async () => {
    const draft = {
      schema: 'openbox.release.v1', platform: 'darwin', arch: 'arm64', app_version: options.appVersion,
      host_version: 'fixture-host-1', host_contract: manifest.host_contract,
      host_source: {
        ci_manifest_sha256: manifest.host_source.ci_manifest_sha256,
        ci_binary_sha256: manifest.host_source.ci_binary_sha256,
      },
      managed_pins_sha256: hash(JSON.stringify(managedPins)),
      files: {
        host: { path: 'openbox-host', size: 48, sha256: hash(thinExecutable()) },
        node: { path: 'node', size: 48, sha256: hash(thinExecutable()) },
        pdf_helper: { path: 'openbox-pdf-pages', size: 48, sha256: hash(thinExecutable()) },
      },
    };
    fs.writeFileSync(path.join(root, 'openbox-release.json'), JSON.stringify(draft));
    await expect(verifyReleaseResources({ ...options, hostVersion: 'fixture-host-1' }))
      .rejects.toHaveProperty('code', 'OPENBOX_RELEASE_MANIFEST_INVALID');
  });

  test.each([
    ['packaged', false, 'REQUIRE_PACKAGED_APP'],
    ['resourcesPath', 'relative-path', 'REQUIRE_PACKAGED_APP'],
    ['arch', 'x64', 'PLATFORM_UNSUPPORTED'],
    ['platform', 'linux', 'PLATFORM_UNSUPPORTED'],
  ])('refuses incompatible Main input %s', async (key, value, reason) => {
    await expect(verifyReleaseResources({ ...options, [key]: value }))
      .rejects.toHaveProperty('code', `OPENBOX_RELEASE_${reason}`);
  });

  test.each([
    ['extra key', value => { value.extra = 'ignored?'; }, 'MANIFEST_INVALID'],
    ['missing engine manifest', value => { delete value.engine_manifest; }, 'MANIFEST_INVALID'],
    ['wrong schema', value => { value.schema = 'openbox.release_bundle.v2'; }, 'SCHEMA_UNSUPPORTED'],
    ['wrong purpose', value => { value.purpose = 'local-offline-acceptance'; }, 'PURPOSE_UNSUPPORTED'],
    ['wrong architecture', value => { value.platform.arch = 'x64'; }, 'PLATFORM_UNSUPPORTED'],
    ['wrong platform', value => { value.platform.os = 'linux'; }, 'PLATFORM_UNSUPPORTED'],
    ['extra platform key', value => { value.platform.version = '26'; }, 'MANIFEST_INVALID'],
    ['scalar contract', value => { value.host_contract = 'openbox.offline.capabilities.v1'; }, 'CONTRACT_UNSUPPORTED'],
    ['wrong capabilities version', value => { value.host_contract.capabilities = 'openbox.offline.capabilities.v2'; }, 'CONTRACT_UNSUPPORTED'],
    ['wrong question version', value => { value.host_contract.question_capabilities = 'openbox.offline.question-capabilities.v2'; }, 'CONTRACT_UNSUPPORTED'],
    ['extra contract key', value => { value.host_contract.extra = 1; }, 'CONTRACT_UNSUPPORTED'],
    ['missing contract key', value => { delete value.host_contract.question_capabilities; }, 'CONTRACT_UNSUPPORTED'],
    ['missing requirements', value => { value.host_contract.requires = null; }, 'CONTRACT_UNSUPPORTED'],
    ['no multiturn requirement', value => { value.host_contract.requires.pupu_tools_multiturn = false; }, 'CONTRACT_UNSUPPORTED'],
    ['non-numeric cancellation requirement', value => { value.host_contract.requires.pupu_tools_cancel = true; }, 'CONTRACT_UNSUPPORTED'],
    ['extra cold resume assertion', value => { value.host_contract.requires.pupu_tools_cold_resume = 1; }, 'CONTRACT_UNSUPPORTED'],
    ['malformed provenance object', value => { value.host_source = [value.host_source]; }, 'PROVENANCE_INVALID'],
    ['extra provenance key', value => { value.host_source.binary_url = 'fixture'; }, 'PROVENANCE_INVALID'],
    ['missing CI manifest digest', value => { delete value.host_source.ci_manifest_sha256; }, 'PROVENANCE_INVALID'],
    ['newline in original CI digest', value => { value.host_source.ci_manifest_sha256 += '\n'; }, 'PROVENANCE_INVALID'],
    ['non-SHA256 original CI binary', value => { value.host_source.ci_binary_sha256 = 'not-a-digest'; }, 'PROVENANCE_INVALID'],
    ['foreign repository', value => { value.host_source.repository = 'other/OpenBox'; }, 'PROVENANCE_INVALID'],
    ['foreign workflow', value => { value.host_source.ci_workflow = '.github/workflows/other.yml'; }, 'PROVENANCE_INVALID'],
    ['branch as CI commit', value => { value.host_source.commit = 'main'; }, 'PROVENANCE_INVALID'],
    ['nonstring CI run ID', value => { value.host_source.ci_run_id = 123; }, 'PROVENANCE_INVALID'],
    ['CI run ID with initial zero', value => { value.host_source.ci_run_id = '0123'; }, 'PROVENANCE_INVALID'],
    ['CI run ID with trailing newline', value => { value.host_source.ci_run_id = '123\n'; }, 'PROVENANCE_INVALID'],
    ['wrong download pins', value => { value.engine_manifest.sha256 = '0'.repeat(64); }, 'PINS_MISMATCH'],
    ['wrong engine filename', value => { value.engine_manifest.path = '../managed_bundle_manifest.json'; }, 'MANIFEST_INVALID'],
    ['extra engine key', value => { value.engine_manifest.extra = true; }, 'MANIFEST_INVALID'],
    ['role map instead of array', value => { value.files = Object.fromEntries(value.files.map(item => [item.role, item])); }, 'MANIFEST_INVALID'],
    ['missing role', value => { value.files.pop(); }, 'MANIFEST_INVALID'],
    ['duplicate role and path', value => { value.files[1] = { ...value.files[0] }; }, 'MANIFEST_INVALID'],
    ['duplicate role with different path', value => { value.files[1].role = value.files[0].role; }, 'MANIFEST_INVALID'],
    ['role substitution', value => { value.files[0].path = 'node'; }, 'MANIFEST_INVALID'],
    ['path escape', value => { value.files[2].path = '../node'; }, 'MANIFEST_INVALID'],
    ['external path', value => { value.files[2].path = '/usr/bin/node'; }, 'MANIFEST_INVALID'],
    ['non-executable manifest entry', value => { value.files[0].executable = false; }, 'MANIFEST_INVALID'],
    ['extra entry field', value => { value.files[0].architecture = 'arm64'; }, 'MANIFEST_INVALID'],
    ['Node origin on Host', value => { value.files[0].origin = value.files[2].origin; }, 'MANIFEST_INVALID'],
    ['missing Node origin', value => { delete value.files[2].origin; }, 'MANIFEST_INVALID'],
    ['extra Node origin field', value => { value.files[2].origin.url = 'unexpected'; }, 'MANIFEST_INVALID'],
    ['case change in Node archive', value => { value.files[2].origin.archive = value.files[2].origin.archive.toUpperCase(); }, 'MANIFEST_INVALID'],
    ['wrong Node archive digest', value => { value.files[2].origin.archive_sha256 = '0'.repeat(64); }, 'MANIFEST_INVALID'],
    ['Node archive member path escape', value => { value.files[2].origin.member = '../node'; }, 'MANIFEST_INVALID'],
    ['invalid size', value => { value.files[0].size = 40.5; }, 'MANIFEST_INVALID'],
    ['wrong size', value => { value.files[0].size += 1; }, 'ASSET_INVALID'],
    ['wrong hash', value => { value.files[1].sha256 = '0'.repeat(64); }, 'ASSET_INVALID'],
  ])('rejects %s in release metadata', async (label, mutate, reason) => {
    mutate(manifest);
    writeManifest();
    await expect(verifyReleaseResources(options)).rejects.toHaveProperty('code', `OPENBOX_RELEASE_${reason}`);
  });

  test('rejects bounded input before JSON parsing and a malformed manifest within the bound', async () => {
    const target = path.join(root, 'openbox-release.json');
    fs.writeFileSync(target, Buffer.alloc(64 * 1024 + 1));
    await expect(verifyReleaseResources(options)).rejects.toHaveProperty('code', 'OPENBOX_RELEASE_MANIFEST_INVALID');
    fs.writeFileSync(target, '{"schema":');
    await expect(verifyReleaseResources(options)).rejects.toHaveProperty('code', 'OPENBOX_RELEASE_MANIFEST_INVALID');
  });

  test.each(['manifest', 'asset', 'root'])('rejects a symlinked %s with otherwise valid bytes', async (which) => {
    const original = which === 'root' ? root : path.join(root, which === 'manifest' ? 'openbox-release.json' : 'openbox-host');
    const other = path.join(dir, 'actual');
    fs.renameSync(original, other);
    fs.symlinkSync(other, original);
    const reason = which === 'asset' ? 'ASSET_INVALID' : 'MANIFEST_INVALID';
    await expect(verifyReleaseResources(options)).rejects.toHaveProperty('code', `OPENBOX_RELEASE_${reason}`);
  });

  test('rejects missing and nonexecutable package assets', async () => {
    const target = path.join(root, 'node');
    fs.chmodSync(target, 0o600);
    await expect(verifyReleaseResources(options)).rejects.toHaveProperty('code', 'OPENBOX_RELEASE_ASSET_INVALID');
    fs.unlinkSync(target);
    await expect(verifyReleaseResources(options)).rejects.toHaveProperty('code', 'OPENBOX_RELEASE_ASSET_MISSING');
  });

  test.each([
    thinExecutable(0x01000007),
    thinExecutable(0x0100000c, 6),
    universalExecutable(thinExecutable(0x01000007)),
  ])('rejects a pinned but incompatible executable header %#', async bytes => {
    writeAsset('runtime', bytes);
    writeManifest();
    await expect(verifyReleaseResources(options)).rejects.toHaveProperty('code', 'OPENBOX_RELEASE_ASSET_ARCH_MISMATCH');
  });

  test('revalidates packaged bytes for each launch even after startup passes', async () => {
    const { manifestSha256 } = await verifyReleaseResources(options);
    const target = path.join(root, 'openbox-host');
    const bytes = fs.readFileSync(target);
    bytes[bytes.length - 1] ^= 1;
    fs.writeFileSync(target, bytes);
    await expect(verifyReleaseLaunch(options, { manifestSha256, engine: 'codex', profileDir }))
      .rejects.toHaveProperty('code', 'OPENBOX_RELEASE_ASSET_INVALID');
    expect(managed.verifyManagedBundle).not.toHaveBeenCalled();
  });

  test('rejects an installed Host pathname replaced during verification even with identical bytes', async () => {
    const host = path.join(root, 'openbox-host');
    const previous = path.join(dir, 'previous-host-file');
    const lstat = fs.promises.lstat;
    const inspected = jest.spyOn(fs.promises, 'lstat').mockImplementation(async (pathname, ...args) => {
      if (pathname === host) {
        fs.renameSync(host, previous);
        fs.copyFileSync(previous, host);
      }
      return lstat(pathname, ...args);
    });
    try {
      await expect(verifyReleaseResources(options)).rejects.toHaveProperty('code', 'OPENBOX_RELEASE_ASSET_INVALID');
      expect(fs.existsSync(previous)).toBe(true);
    } finally {
      inspected.mockRestore();
    }
  });

  test('rejects a changed manifest at the same path even if parsed claims are unchanged', async () => {
    const { manifestSha256 } = await verifyReleaseResources(options);
    fs.appendFileSync(path.join(root, 'openbox-release.json'), '\n');
    await expect(verifyReleaseLaunch(options, { manifestSha256, engine: 'codex', profileDir }))
      .rejects.toHaveProperty('code', 'OPENBOX_RELEASE_MANIFEST_CHANGED');
    expect(managed.verifyManagedBundle).not.toHaveBeenCalled();
  });

  test('a clean managed cache is reported missing without creating or downloading assets', async () => {
    const { manifestSha256 } = await verifyReleaseResources(options);
    await expect(verifyReleaseLaunch(options, { manifestSha256, engine: 'claude', profileDir }))
      .rejects.toHaveProperty('code', 'OPENBOX_RELEASE_CACHE_MISSING');
    expect(managed.verifyManagedBundle).toHaveBeenCalledWith({ engine: 'claude', profileDir });
    expect(fs.existsSync(profileDir)).toBe(false);
  });

  test('rejects real cache file substitution with the signed download pins', async () => {
    const { manifestSha256 } = await verifyReleaseResources(options);
    const engine = 'claude';
    const definition = managedPins[engine];
    const cacheRoot = path.join(profileDir, 'openbox-managed', engine, hash(JSON.stringify(definition)), 'assets');
    for (const archive of definition.archives) {
      for (const expected of archive.files) {
        const file = path.join(cacheRoot, expected.path);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, thinExecutable(), { mode: 0o700 });
      }
    }
    await expect(verifyReleaseLaunch(options, { manifestSha256, engine, profileDir }))
      .rejects.toHaveProperty('code', 'OPENBOX_RELEASE_CACHE_INVALID');
  });

  test('uses the same pinned verifier for each per-use cache identity check and refuses its mismatch', async () => {
    const { manifestSha256 } = await verifyReleaseResources(options);
    const managedAssets = path.join(profileDir, 'openbox-managed', 'claude', 'test-assets');
    managed.verifyManagedBundle.mockResolvedValueOnce(managedAssets)
      .mockRejectedValueOnce(new Error('digest mismatch in selected managed closure'));
    const request = { manifestSha256, engine: 'claude', profileDir };
    await expect(verifyReleaseLaunch(options, request)).resolves.toHaveProperty('managedAssets', managedAssets);
    await expect(verifyReleaseLaunch(options, request)).rejects.toHaveProperty('code', 'OPENBOX_RELEASE_CACHE_INVALID');
    expect(managed.verifyManagedBundle.mock.calls).toEqual([
      [{ engine: 'claude', profileDir }],
      [{ engine: 'claude', profileDir }],
    ]);
  });
});

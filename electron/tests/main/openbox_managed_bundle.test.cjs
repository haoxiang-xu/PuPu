const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { Readable } = require('stream');
const { createManagedBundleInstaller } = require('../../main/services/openbox/managed_bundle');

const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
describe('managed OpenBox bundle', () => {
  let dir, archive, definition, installer, downloads;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pupu-managed-test-'));
    fs.writeFileSync(path.join(dir, 'fixture'), 'frozen executable');
    execFileSync('/usr/bin/tar', ['-czf', path.join(dir, 'fixture.tar.gz'), '-C', dir, 'fixture']);
    archive = fs.readFileSync(path.join(dir, 'fixture.tar.gz'));
    definition = { codex: { archives: [{ url: 'fixture', format: 'tar', sha256: hash(archive), files: [{ entry: 'fixture', path: 'codex/bin', sha256: hash('frozen executable'), executable: true }] }] } };
    downloads = jest.fn(async () => Readable.from([archive]));
    installer = createManagedBundleInstaller({ definitions: definition, download: downloads, platform: 'darwin', arch: 'arm64' });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  test('concurrent requests publish one verified version', async () => {
    const input = { profileDir: path.join(dir, 'profile'), engine: 'codex' };
    const [a, b] = await Promise.all([installer.ensureManagedBundle(input), installer.ensureManagedBundle(input)]);
    expect(a).toBe(b);
    expect(downloads.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(fs.readFileSync(path.join(a, 'codex/bin'), 'utf8')).toBe('frozen executable');
    fs.writeFileSync(path.join(a, 'codex/bin'), 'tampered');
    await expect(installer.verifyManagedBundle(input)).rejects.toThrow('Invalid managed bundle file');
    await expect(installer.ensureManagedBundle(input)).rejects.toThrow('Invalid managed bundle file');
  });
  test('managed Codex closure pins and removes the companion helper', async () => {
    const pinned = require('../../main/services/openbox/managed_bundle_manifest.json').codex.archives;
    const helperArchive = pinned.find(item => item.url.endsWith('/codex-code-mode-host-aarch64-apple-darwin.tar.gz'));
    expect(helperArchive).toEqual({
      url: 'https://github.com/openai/codex/releases/download/rust-v0.172.0/codex-code-mode-host-aarch64-apple-darwin.tar.gz',
      sha256: 'eab24f88e6e20c881d8c11b7f70ee220fd19a94c586ec6bcead12a20e02cb6e4',
      format: 'tar',
      files: [{ entry: 'codex-code-mode-host-aarch64-apple-darwin', path: 'codex-v0.172.0/codex-code-mode-host', sha256: '0694f0e5c606a0015786cb94fb527b9526b4d892574cf5ba0e6bc7618cbc0d9d', executable: true }],
    });
    fs.writeFileSync(path.join(dir, 'helper'), 'frozen helper');
    execFileSync('/usr/bin/tar', ['-czf', path.join(dir, 'helper.tar.gz'), '-C', dir, 'helper']);
    const helper = fs.readFileSync(path.join(dir, 'helper.tar.gz'));
    definition.codex.archives.push({ url: 'helper', format: 'tar', sha256: hash(helper), files: [{ entry: 'helper', path: 'codex/helper', sha256: hash('frozen helper'), executable: true }] });
    const fetch = jest.fn(async url => Readable.from([url === 'helper' ? helper : archive]));
    const withHelper = createManagedBundleInstaller({ definitions: definition, download: fetch, platform: 'darwin', arch: 'arm64' });
    const input = { profileDir: path.join(dir, 'profile'), engine: 'codex' };
    const assets = await withHelper.ensureManagedBundle(input);
    const helperPath = path.join(assets, 'codex/helper');
    expect(fs.readFileSync(helperPath, 'utf8')).toBe('frozen helper');
    expect(fs.statSync(helperPath).mode & 0o111).not.toBe(0);
    fs.writeFileSync(helperPath, 'tampered');
    await expect(withHelper.verifyManagedBundle(input)).rejects.toThrow('Invalid managed bundle file');
    await withHelper.uninstallManagedBundle(input);
    expect(fs.existsSync(helperPath)).toBe(false);
  });
  test('rejects a bad archive and cleans staged state', async () => {
    definition.codex.archives[0].sha256 = '0'.repeat(64);
    const profileDir = path.join(dir, 'profile');
    await expect(installer.ensureManagedBundle({ profileDir, engine: 'codex' })).rejects.toThrow('checksum');
    expect(fs.readdirSync(path.join(profileDir, 'openbox-managed', 'codex'))).toEqual([]);
  });
  test('preserves version directories and ignores abandoned staging', async () => {
    const profileDir = path.join(dir, 'profile');
    const input = { profileDir, engine: 'codex' };
    const first = await installer.ensureManagedBundle(input);
    const engineDir = path.join(profileDir, 'openbox-managed', 'codex');
    fs.mkdirSync(path.join(engineDir, '.stage-crashed'));
    const changed = JSON.parse(JSON.stringify(definition));
    changed.codex.archives[0].url = 'fixture-new-version';
    const next = createManagedBundleInstaller({ definitions: changed, download: downloads, platform: 'darwin', arch: 'arm64' });
    const second = await next.ensureManagedBundle(input);
    expect(second).not.toBe(first);
    expect(await installer.verifyManagedBundle(input)).toBe(first);
    expect(await next.verifyManagedBundle(input)).toBe(second);
  });
  test.each(['root', 'engine'])('rejects symlinked %s ancestor', async (which) => {
    const profileDir = path.join(dir, 'profile');
    const outside = path.join(dir, 'outside');
    fs.mkdirSync(profileDir); fs.mkdirSync(outside);
    const root = path.join(profileDir, 'openbox-managed');
    if (which === 'root') fs.symlinkSync(outside, root);
    else { fs.mkdirSync(root); fs.symlinkSync(outside, path.join(root, 'codex')); }
    await expect(installer.ensureManagedBundle({ profileDir, engine: 'codex' })).rejects.toThrow('Invalid managed bundle directory');
    expect(fs.readdirSync(outside)).toEqual([]);
  });
  test('removes only the selected manifest bundle even when corrupt', async () => {
    const profileDir = path.join(dir, 'profile');
    const input = { profileDir, engine: 'codex' };
    const assets = await installer.ensureManagedBundle(input);
    const state = path.join(profileDir, 'openbox-offline', 'codex');
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, 'history'), 'private');
    fs.writeFileSync(path.join(assets, 'codex/bin'), 'corrupt');
    const other = path.join(profileDir, 'openbox-managed', 'codex', 'other-revision');
    fs.mkdirSync(other);
    await installer.uninstallManagedBundle(input);
    await installer.uninstallManagedBundle(input);
    expect(fs.existsSync(assets)).toBe(false);
    expect(fs.existsSync(other)).toBe(true);
    expect(fs.readFileSync(path.join(state, 'history'), 'utf8')).toBe('private');
  });
  test.each(['root', 'engine'])('uninstall rejects symlinked %s ancestor', async which => {
    const profileDir = path.join(dir, 'profile');
    const outside = path.join(dir, 'outside');
    fs.mkdirSync(profileDir); fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'keep'), 'safe');
    const root = path.join(profileDir, 'openbox-managed');
    if (which === 'root') fs.symlinkSync(outside, root);
    else { fs.mkdirSync(root); fs.symlinkSync(outside, path.join(root, 'codex')); }
    await expect(installer.uninstallManagedBundle({ profileDir, engine: 'codex' })).rejects.toThrow('Invalid managed bundle directory');
    expect(fs.readFileSync(path.join(outside, 'keep'), 'utf8')).toBe('safe');
  });
  test('rejects unsupported platforms and unknown engines', async () => {
    await expect(installer.ensureManagedBundle({ profileDir: dir, engine: '../codex' })).rejects.toThrow('Invalid');
    const unsupported = createManagedBundleInstaller({ platform: 'linux', arch: 'arm64' });
    await expect(unsupported.ensureManagedBundle({ profileDir: dir, engine: 'codex' })).rejects.toThrow('macOS arm64');
  });
});

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { prepareClaudeKeychain } = require('../../main/services/openbox/claude_keychain');
const { createOfficialTerminal } = require('../../main/services/openbox/official_terminal');
let root, home, keychain, execute, stored;
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pupu-keychain-')));
  home = path.join(root, 'private-home'); await fs.mkdir(home, { mode: 0o700 });
  keychain = path.join(root, 'login keychain-db'); await fs.writeFile(keychain, 'not a credential', { mode: 0o600 });
  stored = {};
  execute = jest.fn(async (program, args, options) => {
    expect(program).toBe('/usr/bin/security');
    if (options.env.HOME === root) {
      expect(args).toEqual(['default-keychain', '-d', 'user']);
      return { stdout: `  "${keychain}"\n` };
    }
    expect(options.env).toEqual({ PATH: '/usr/bin:/bin', HOME: home, CFFIXED_USER_HOME: home });
    const name = args[0];
    if (args.length === 5) { expect(args).toEqual([name, '-d', 'user', '-s', keychain]); stored[name] = `"${keychain}"`; return { stdout: '' }; }
    if (!stored[name]) throw Error('A default keychain could not be found');
    return { stdout: stored[name] };
  });
});
afterEach(async () => fs.rm(root, { recursive: true, force: true }));
const prepare = () => prepareClaudeKeychain(home, { execute, hostHome: root, platform: 'darwin' });

test('binds only private HOME discovery and never changes keychain items, host preferences or ACLs', async () => {
  await prepare();
  expect(stored).toEqual({ 'default-keychain': `"${keychain}"`, 'list-keychains': `"${keychain}"` });
  const writes = execute.mock.calls.filter(([, args]) => args.includes('-s'));
  expect(writes).toHaveLength(2);
  expect(writes.every(([, , options]) => options.env.HOME === home)).toBe(true);
  execute.mockClear(); await prepare();
  expect(execute.mock.calls.every(([, args]) => !args.includes('-s'))).toBe(true);
});
test.each(['missing', 'relative', 'multiline', 'foreign-file', 'writable-file'])('rejects %s host keychain evidence before provisioning', async kind => {
  if (kind === 'missing') execute.mockRejectedValue(Error('no default'));
  if (kind === 'relative') execute.mockResolvedValue({ stdout: '"relative"' });
  if (kind === 'multiline') execute.mockResolvedValue({ stdout: `"${keychain}"\n"extra"` });
  if (kind === 'foreign-file') await fs.unlink(keychain);
  if (kind === 'writable-file') await fs.chmod(keychain, 0o666);
  await expect(prepare()).rejects.toMatchObject({ code: 'OPENBOX_CLAUDE_KEYCHAIN_UNAVAILABLE' });
  expect(execute.mock.calls.every(([, args]) => !args.includes('-s'))).toBe(true);
});
test('refuses linked private preference directories and an unconfirmed write', async () => {
  await fs.symlink(root, path.join(home, 'Library'));
  await expect(prepare()).rejects.toThrow('OPENBOX_CLAUDE_KEYCHAIN_UNAVAILABLE');
  expect(execute).not.toHaveBeenCalled();
  await fs.unlink(path.join(home, 'Library'));
  execute.mockImplementation(async () => ({ stdout: `"${keychain}"` }));
  await prepare();
  execute.mockImplementation(async (_, args, options) => options.env.HOME === root
    ? { stdout: `"${keychain}"` } : { stdout: '' });
  await expect(prepare()).rejects.toThrow('OPENBOX_CLAUDE_KEYCHAIN_UNAVAILABLE');
});
test('no-ops on other platforms without reading any account data', async () => {
  await prepareClaudeKeychain(home, { execute, hostHome: root, platform: 'linux' });
  expect(execute).not.toHaveBeenCalled();
});
test('accepts the macOS encrypted database mode and refuses linked preference files', async () => {
  await fs.chmod(keychain, 0o644);
  await prepare();
  const file = path.join(home, 'Library', 'Preferences', 'com.apple.security.plist');
  await fs.symlink(keychain, file);
  execute.mockClear();
  await expect(prepare()).rejects.toThrow('OPENBOX_CLAUDE_KEYCHAIN_UNAVAILABLE');
  expect(execute).not.toHaveBeenCalled();
});
test('Claude login, inspect and chat state prepare the identical private HOME before native launch', async () => {
  const prepareKeychain = jest.fn(async () => {}), openPath = jest.fn(async () => '');
  const probe = jest.fn(async () => ({ stdout: JSON.stringify({ auth: 'unauthenticated',
    metadata_status: 'unavailable', model_options: [], current_model: null, inspected_model: null, reasoning_option: null }) }));
  const terminal = createOfficialTerminal({ profileDir: root, resources: root, openPath,
    execute: probe, prepareKeychain });
  const state = await terminal.chatState('claude');
  await terminal.inspect('claude', root);
  await terminal.login('claude', root);
  expect(prepareKeychain.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(prepareKeychain.mock.calls.every(([arg]) => arg === path.join(state, 'claude-home'))).toBe(true);
  expect(openPath).toHaveBeenCalledTimes(1);
});
test('failed keychain preparation blocks opening the login browser; Codex stays independent', async () => {
  const prepareKeychain = jest.fn(async () => { throw Error('OPENBOX_CLAUDE_KEYCHAIN_UNAVAILABLE'); });
  const openPath = jest.fn();
  const terminal = createOfficialTerminal({ profileDir: root, resources: root, openPath, prepareKeychain });
  await expect(terminal.login('claude', root)).rejects.toThrow('OPENBOX_CLAUDE_KEYCHAIN_UNAVAILABLE');
  expect(openPath).not.toHaveBeenCalled();
  await terminal.chatState('codex');
  expect(prepareKeychain).toHaveBeenCalledTimes(1);
});

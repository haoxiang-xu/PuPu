const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const run = promisify(execFile);
const unavailable = () => Object.assign(new Error('OPENBOX_CLAUDE_KEYCHAIN_UNAVAILABLE'), {
  code: 'OPENBOX_CLAUDE_KEYCHAIN_UNAVAILABLE',
});

// HOME remains private. Only its macOS keychain preference points to the user's
// existing default keychain; native CLAUDE_CONFIG_DIR still namespaces the item.
async function prepareClaudeKeychain(home, { execute = run, platform = process.platform,
  hostHome = os.userInfo().homedir } = {}) {
  if (platform !== 'darwin') return;
  try {
    if (!path.isAbsolute(home) || !path.isAbsolute(hostHome) || home === hostHome) throw unavailable();
    const root = await fs.lstat(home);
    if (!root.isDirectory() || root.uid !== process.getuid() || (root.mode & 0o077)) throw unavailable();
    for (const directory of [path.join(home, 'Library'), path.join(home, 'Library', 'Preferences')]) {
      try { await fs.mkdir(directory, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      const stat = await fs.lstat(directory);
      if (!stat.isDirectory() || stat.uid !== process.getuid()) throw unavailable();
    }
    for (const name of ['com.apple.security.plist', 'com.apple.security.plist.lockfile']) {
      try {
        const stat = await fs.lstat(path.join(home, 'Library', 'Preferences', name));
        if (!stat.isFile() || stat.uid !== process.getuid()) throw unavailable();
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const hostEnv = { PATH: '/usr/bin:/bin', HOME: hostHome, CFFIXED_USER_HOME: hostHome };
    const privateEnv = { ...hostEnv, HOME: home, CFFIXED_USER_HOME: home };
    const command = (args, env) => execute('/usr/bin/security', args,
      { env, timeout: 8000, maxBuffer: 8192 });
    const read = async (name, env) => {
      try { return (await command([name, '-d', 'user'], env)).stdout.trim(); }
      catch (_) { return null; }
    };
    const raw = await read('default-keychain', hostEnv);
    const match = typeof raw === 'string' && /^"([^"\r\n\x00]+)"$/.exec(raw);
    if (!match || !path.isAbsolute(match[1])) throw unavailable();
    const keychain = await fs.realpath(match[1]);
    const stat = await fs.lstat(keychain);
    // macOS can create an encrypted keychain database with mode 0644. It must
    // remain owned by this user and must not be writable by another principal.
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o022)) throw unavailable();
    const expected = `"${keychain}"`;
    for (const name of ['default-keychain', 'list-keychains']) {
      if (await read(name, privateEnv) !== expected) {
        await command([name, '-d', 'user', '-s', keychain], privateEnv);
      }
      if (await read(name, privateEnv) !== expected) throw unavailable();
    }
  } catch (_) { throw unavailable(); }
}

module.exports = { prepareClaudeKeychain };

#!/usr/bin/env node
// Local acceptance only. Inputs must already be staged and independently verified.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const work = path.join(root, '.local', 'openbox-qa');
const resources = path.join(work, 'resources');
const mode = process.argv.slice(2).join(' ');
const managedStage = mode === '--managed-stage' || mode === '--managed-dmg';
if (mode && !managedStage) throw new Error('Usage: build-openbox-offline-qa.cjs [--managed-stage|--managed-dmg]');
const expected = {
  "openbox-host": "53f9cfcf877620480c1cc34a721e18940b101fcded5bb12f8a6024ea25e3637b",
  "node": "ee6fb0e015284d83a91e8ec5213f43a157f8a392b58555301682892ba928c04a",
  "assets/codex-acp-v2.12.1/dist/index.js": "df41d2b8fc9d1247c035adcaf73d639c610b579ed84dbe5e6e98f51cc2940827",
  "assets/codex-v0.172.0/codex-aarch64-apple-darwin": "f30a99714dc984876864239ef60563949b1e21421a7c9180422f51fd39186bc6",
  "assets/codex-v0.172.0/codex-code-mode-host": "0694f0e5c606a0015786cb94fb527b9526b4d892574cf5ba0e6bc7618cbc0d9d",
  "assets/claude-v0.113.0/claude": "4874591dc39bff1188921b82cbeb8a44e3a33b0f92c888b3d43639b9344101f7",
  "assets/claude-v0.113.0/claude-agent-acp": "bf613014aa60443a256a2d8168544c02694f1015e09bbbd9c928955b331f63d9",
  // CP2.5b only: explicitly compiled in-memory host callable; not vfkit isolation.
  "fixtures/mcp": "2e794f50a5e7fcdb68adabde8f0a335158565e39bab025bc2ae07d92865165dc",
  "fixtures/vfkit": "0ed83fc8ca7aa708598835480dba1362406aa7cd1dab3b27464eb76327d9652d",
  "fixtures/alpine.iso": "a7a629b626a7bb9e72590b5ff37261aea99cf3fa5ddd395ca4681f15465a6f94",
  "fixtures/sha256_callable.py": "a76f8bb1784d4de2ccf70a19d98789797f96f6e151e63c0d781d19f39b779422",
  "fixtures/readonly_block.py": "bc214c2946260b0ee802e528a6565557da1009da6e3f9abfd1a9202d1fe5ecf7",
  "fixtures/callable_contract.py": "80c32cb662dbe0b66fc15e1ed94a6d625c0096c245fc6c1f78cfe5d157b36363",
  "fixtures/lab.py": "c8e83c860bbba50cc2116369d37f852c1f50116251763cf663decb0f798932a3"
};
const files = Object.keys(expected);
const packagedFiles = managedStage ? files.filter(file => !file.startsWith('assets/')) : files;
// Managed admission requires the same full manifest key set, but verifies only
// infrastructure here; separately installed engine assets have their own pins.
const sha256 = { ...expected };
for (const file of packagedFiles) {
  const input = path.join(resources, file);
  if (!fs.lstatSync(input).isFile() || fs.lstatSync(input).isSymbolicLink()) throw new Error(`Invalid QA input: ${file}`);
  sha256[file] = crypto.createHash('sha256').update(fs.readFileSync(input)).digest('hex');
  if (sha256[file] !== expected[file]) throw new Error(`QA input digest mismatch: ${file}`);
}
fs.writeFileSync(path.join(resources, 'qa-offline.json'), JSON.stringify({ schema: 1, purpose: 'local-offline-acceptance', sha256 }, null, 2) + '\n');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
const cfg = pkg.build;
cfg.appId = 'com.red.pupu.openbox.offline.qa';
cfg.productName = 'PuPu OpenBox Offline QA';
const output = path.join(work, managedStage ? 'managed-stage' : 'output');
cfg.directories.output = output;
cfg.publish = null;
cfg.extraResources.push({ from: resources, to: 'openbox-acp', filter: managedStage ? [...packagedFiles, 'qa-offline.json'] : ['**/*'] });
cfg.mac.target = ['dmg'];
cfg.mac.identity = null;
cfg.mac.artifactName = 'PuPu-OpenBox-Offline-QA-${version}-${arch}.${ext}';
const config = path.join(work, 'builder.json');
fs.writeFileSync(config, JSON.stringify(cfg, null, 2) + '\n');
const result = spawnSync(path.join(root, 'node_modules/.bin/electron-builder'), ['--config', config, '--mac', '--arm64', ...(managedStage ? ['--dir'] : []), '--publish', 'never'], { cwd: root, stdio: 'inherit', env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
const app = path.join(output, 'mac-arm64/PuPu OpenBox Offline QA.app');
const run = (cmd, args) => {
  const child = spawnSync(cmd, args, { cwd: root, stdio: 'inherit' });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`${cmd} failed: ${child.status}`);
};
// Electron's prebuilt frameworks may have signatures with missing resource
// seals. Re-sign them before the enclosing app, then verify every nested item.
const frameworks = path.join(app, 'Contents/Frameworks');
for (const entry of fs.readdirSync(frameworks).filter(name => name.endsWith('.framework') || name.endsWith('.app'))) {
  run('codesign', ['--force', '--deep', '--sign', '-', path.join(frameworks, entry)]);
}
run('codesign', ['--force', '--sign', '-', app]);
run('codesign', ['--verify', '--deep', '--strict', app]);
for (const file of packagedFiles) {
  const target = path.join(app, 'Contents/Resources/openbox-acp', file);
  if (crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex') !== expected[file]) throw new Error(`Packaged digest mismatch: ${file}`);
}
if (managedStage) {
  if (fs.existsSync(path.join(app, 'Contents/Resources/openbox-acp/assets'))) throw new Error('Managed stage unexpectedly contains engine assets');
  console.log(`Local managed QA app: ${app}`);
  if (mode === '--managed-stage') process.exit(0);
}
const dmg = path.join(output, `PuPu-OpenBox-Offline-QA-${pkg.version}-arm64-${managedStage ? 'managed-host-callable-' : ''}signed.dmg`);
fs.rmSync(dmg, { force: true });
run('hdiutil', ['create', '-quiet', '-volname', 'PuPu OpenBox Offline QA', '-srcfolder', path.dirname(app), '-format', 'UDZO', dmg]);
console.log(`Local QA image: ${dmg}`);

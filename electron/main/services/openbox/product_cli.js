const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { readBuilderRelease, launchBuilderHost } = require('./builder_release');
const refuse = () => new Error('CLI installation could not be verified');

// Main constructs this source. No renderer or environment selects its files.
function createProductCliSource({ app, resourcesPath = process.resourcesPath,
  readRelease = readBuilderRelease, launch = launchBuilderHost }) {
  const enabled = Boolean(app.isPackaged && resourcesPath
    && fs.existsSync(path.join(resourcesPath, 'openbox-acp/builder-admission.json')));
  let selected;
  const active = new Map();
  const root = async () => {
    if (!enabled) throw refuse();
    if (!selected) selected = readRelease({ packaged:true, resourcesPath, platform:process.platform,
      arch:process.arch, profileDir:app.getPath('userData'), appVersion:app.getVersion() });
    return selected;
  };
  async function createHost(engine, state, assets) {
    const release = await root();
    const verified = await release.launch(engine);
    if (verified.managedAssets !== assets || verified.engine !== engine) throw refuse();
    const controller = new AbortController();
    const identity = {};
    if (!active.has(engine)) active.set(engine, new Set());
    active.get(engine).add(identity);
    const policyDigest = createHash('sha256').update(JSON.stringify(['cli-chat-v1', engine,
      process.getuid(), fs.realpathSync(app.getPath('userData')), release.protocol])).digest('hex');
    let pending;
    let cancel = false;
    const lease = () => pending || (pending = launch({ release:verified, state,
      policyDigest, bundleDigest:release.digest, signal:controller.signal, authorize:() => true }));
    return {
      enabled:true, engine,
      get pupuToolsCancel() { return cancel; },
      get pupuToolsColdResume() { return false; },
      async capabilities() {
        const value = await (await lease()).readCapabilities();
        if (value?.schema !== 'openbox.offline.capabilities.v1'
          || Object.keys(value).sort().join(',') !== 'pupu_tools_cancel,pupu_tools_cold_resume,pupu_tools_multiturn,schema'
          || value.pupu_tools_multiturn !== true || value.pupu_tools_cancel !== 1 || value.pupu_tools_cold_resume !== 0) throw refuse();
        cancel = true;
        return true;
      },
      async questionCapabilities() {
        const value = await (await lease()).readQuestionCapabilities();
        if (Object.keys(value || {}).sort().join(',') !== 'schema,supported'
          || value.schema !== 'openbox.offline.question-capabilities.v1' || value.supported !== true) throw refuse();
        return true;
      },
      request:async (action, body) => (await lease()).request(action, body),
      executorRequest:async (action, body) => (await lease()).executorRequest(action, body),
      mediaCapabilities:async () => (await lease()).readMediaCapabilities(),
      close() { controller.abort(); active.get(engine)?.delete(identity); },
    };
  }
  return { enabled, root, createHost, inUse:engine => Boolean(active.get(engine)?.size), engine:async id => (await root()).launch(id) };
}
module.exports = { createProductCliSource };

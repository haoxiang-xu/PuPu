const { registerIpcHandlers } = require('../../main/ipc/register_handlers');
const { CHANNELS } = require('../../shared/channels');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

test.each(['builder_cli_test','builder_cli_manage'])('%s refuses a foreign window and a child frame', async action => {
  const sender = { mainFrame: {} };
  const run = jest.fn(async () => ({}));
  let handler;
  registerIpcHandlers({
    ipcMain: { on() {}, handle(name, fn) { if (name === CHANNELS.UNCHAIN.SKELETON_RESOURCE_COMMAND) handler = fn; } },
    app: {}, services: { windowService: { getMainWindow: () => ({ webContents: sender }) },
      unchainService: { runMisoSkeletonResourceCommand: run },
      chatStorageService: {}, settingsStorageService: {}, memoryVaultService: {} },
  });
  for (const event of [{ sender, senderFrame: {} }, { sender: {}, senderFrame: sender.mainFrame }, {}]) {
    expect((await handler(event, { action, payload: {} })).ok).toBe(false);
  }
  expect(run).not.toHaveBeenCalled();
  expect((await handler({ sender, senderFrame: sender.mainFrame }, { action, payload: {} })).ok).toBe(true);
  expect(run).toHaveBeenCalledTimes(1);
});

const { PassThrough } = require('node:stream');
const { readBuilderRelease, launchBuilderHost } = require('../../main/services/openbox/builder_release');
const { createBuilderComposition, builderToolClient } = require('../../main/services/openbox/builder_composition');
const { stageBuilderCli } = require('../../../scripts/stage-builder-cli.cjs');
const capture = require('../fixtures/managed_code_producer.json').resource;
const protocol = 'sha256:' + '3'.repeat(64);
const rawManagedPins = fs.readFileSync(require.resolve('../../main/services/openbox/managed_bundle_manifest.json'));
let profile, resourcesPath;
beforeEach(() => {
  profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-package-')));
  resourcesPath = path.join(profile, 'PuPu.app', 'Contents', 'Resources');
  fs.mkdirSync(resourcesPath, { recursive:true });
});
afterEach(() => fs.rmSync(profile, { recursive:true, force:true }));

function packageFixture(mutate = () => {}) {
  const stage = path.join(profile,'input');
  const ci = path.join(profile,'ci');
  fs.mkdirSync(stage);
  fs.mkdirSync(ci);
  const bytes = Buffer.alloc(48);
  bytes.writeUInt32LE(0xfeedfacf);
  bytes.writeUInt32LE(0x0100000c, 4);
  bytes.writeUInt32LE(2, 12);
  const evidence = { schema: 'openbox.host-evidence.v1', status:'passed',
    source:{ repository:'haoxiang-xu/OpenBox', commit:'a'.repeat(40), tree_clean:true },
    ci:{ run_url:'https://github.com/haoxiang-xu/OpenBox/actions/runs/123456789' },
    binary:{ path:'openbox-host', sha256:hash(bytes) }, platform:{ arch:'arm64' },
    results:[{name:'capability',status:'PASS',exit:0}], not_run_inside_tests:[] };
  mutate(evidence);
  const raw = JSON.stringify(evidence);
  fs.writeFileSync(path.join(ci,'MANIFEST.json'),raw);
  fs.writeFileSync(path.join(ci,'openbox-host'),bytes);
  const manifest = {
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
        ci_manifest_sha256: hash(raw),
        ci_binary_sha256: hash(bytes),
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
  for (const row of manifest.files) {
    Object.assign(row, { size: bytes.length, sha256: hash(bytes) });
    fs.writeFileSync(path.join(stage,row.path),bytes,{mode:0o755});
  }
  const original = JSON.stringify(manifest);
  fs.writeFileSync(path.join(stage,'openbox-release.json'),original);
  const env = { PUPU_BUILDER_CLI_STAGE: stage, PUPU_BUILDER_CLI_CI: ci, PUPU_BUILDER_CLI_SHA256: hash(original),
    PUPU_BUILDER_CLI_PROTOCOL: protocol, PUPU_BUILDER_CLI_IDENTITY: 'a'.repeat(40), PUPU_BUILDER_CLI_TEAM: 'TEST000001' };
  const signFile = jest.fn(async file => fs.appendFileSync(file,'signed'));
  const verifyNode = jest.fn();
  return { env, stage, signFile, verifyNode, pack: () => stageBuilderCli({target:'darwin-arm64',resourcesDir:resourcesPath,env,signFile,verifyNode}) };
}

const opts = () => ({ packaged:true, resourcesPath, platform:'darwin', arch:'arm64' });
test('staging verifies original bytes, signs only private copies, and rechecks post-sign digests', async () => {
  const { pack, signFile, stage, env, verifyNode } = packageFixture();
  await pack();
  expect(signFile).toHaveBeenCalledTimes(2);
  expect(verifyNode).toHaveBeenCalledTimes(1);
  expect(signFile.mock.calls.some(([file]) => path.basename(file) === 'node')).toBe(false);
  const verifier = jest.fn();
  const release = await readBuilderRelease(opts(),verifier,verifyNode);
  expect(verifier).toHaveBeenCalledTimes(3);
  expect(verifyNode).toHaveBeenCalledTimes(2);
  expect(fs.readFileSync(path.join(release.root,'node'))).toEqual(fs.readFileSync(path.join(stage,'node')));
  await expect(readBuilderRelease(opts(),verifier)).rejects.toThrow(/release unavailable/);
  expect(release.digest).not.toBe(env.PUPU_BUILDER_CLI_SHA256);
  expect(fs.statSync(path.join(stage,'openbox-host')).size).toBe(48);
  await expect(readBuilderRelease(opts(),async () => { throw Error('bad signature'); })).rejects.toThrow();
  fs.appendFileSync(path.join(release.root,'node'),'x');
  await expect(readBuilderRelease(opts(),verifier)).rejects.toThrow(/ASSET_INVALID/);
});

test.each([
  ['nested NOT_RUN', x => x.not_run_inside_tests.push({name:'official_chat'})],
  ['dirty', x => { x.source.tree_clean = false; }],
  ['failure', x => { x.results[0].exit = 1; }],
  ['missing checks', x => { x.results = []; }],
  ['foreign run', x => { x.ci.run_url = 'https://example.invalid/actions/runs/123456789'; }],
])('rejects %s before signing', async (_, mutate) => {
  const {pack,signFile} = packageFixture(mutate);
  await expect(pack()).rejects.toThrow(/CI evidence/);
  expect(signFile).not.toHaveBeenCalled();
  expect(fs.existsSync(path.join(resourcesPath,'openbox-acp'))).toBe(false);
});

test('no build opt-in is inert and an extra QA inventory is rejected', async () => {
  await stageBuilderCli({target:'darwin-arm64',resourcesDir:resourcesPath,env:{}});
  expect(fs.readdirSync(resourcesPath)).toEqual([]);
  const {pack,stage} = packageFixture();
  fs.writeFileSync(path.join(stage,'qa-offline.json'),'{}');
  await expect(pack()).rejects.toThrow(/unexpected files/);
});

test.each(['codex','claude'])('official %s command is fixed and bound to actual process', async engine => {
  const child = Object.assign(new EventEmitter(), { pid:9123, stdout:new PassThrough(), exitCode:null, signalCode:null,
    kill:jest.fn(() => { child.signalCode = 'SIGTERM'; child.emit('exit'); }) });
  const spawnProcess = jest.fn(() => {
    setImmediate(() => child.stdout.write(JSON.stringify({ endpoint:'http://127.0.0.1:5555',token:'a'.repeat(64) })+'\n'));
    return child;
  });
  const release = { engine, managedAssets:'/private/assets', executablePaths:{host:'/app/openbox-host',node:'/app/node'},
    executableIdentities:{host:{sha256:hash('host')},node:{sha256:hash('node')}} };
  const controller = new AbortController();
  const args = { release, state:'/private/state', policyDigest:hash('policy'), bundleDigest:hash('bundle'),
    authorize:()=>true, signal:controller.signal };
  const lease = await launchBuilderHost(args,{spawnProcess,execute:async()=>({stdout:'p9123\nn/app/openbox-host\n'})});
  const [exe, argv, options] = spawnProcess.mock.calls[0];
  expect(exe).toBe('/app/openbox-host');
  expect(argv).toEqual(['--official-chat-acp',engine,args.state,release.managedAssets,engine==='codex'?'/app/node':'-','--chat-capabilities']);
  expect(options.env).toEqual({ PATH:'/usr/bin:/bin', HOME:args.state, TMPDIR:args.state, LANG:'C' });
  controller.abort();
  expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  await expect(lease.request('poll',{})).rejects.toThrow();
  child.exitCode = child.signalCode = null;
  await expect(launchBuilderHost({...args,signal:new AbortController().signal},{
    spawnProcess,execute:async()=>({stdout:'p9123\nn/wrong/openbox-host\n'})})).rejects.toThrow();
  expect(child.kill).toHaveBeenCalledTimes(2);
});

test('a substituted sidecar cannot satisfy a Builder operation',async()=>{
  for (const header of ['x-pupu-pid','x-pupu-runtime','x-pupu-cli-tools-auth-version']) {
    const client=builderToolClient({ baseUrl:'http://127.0.0.1:9876',authToken:'a',toolAuthority:'c'.repeat(64),pid:4321,protocol,
      fetchImpl: async()=>({ok:true,headers:{get:key=>key===header?'wrong':key==='x-pupu-pid'?'4321':key==='x-pupu-cli-tools-auth-version'?'1':protocol}}) });
    await expect(client('poll',{})).rejects.toThrow();
  }
});

function authored(engine) {
  const requirement = { engine, host_contract:'openbox.offline.capabilities.v1',
    platform:'darwin-arm64', schema:'pupu.builder-cli-harness.v1' };
  const authoring_digest = hash(JSON.stringify({ cli_harness:requirement,
    content_digest:capture.content_digest, schema:'pupu.skeleton-authoring.v1' }));
  return { ...capture, schema:'pupu.skeleton-resource.v3', cli_harness:requirement,
    resource:{ ...capture.resource, edit_token:'edit-3-' + authoring_digest.slice(0,24) }, authoring_digest };
}

function rig(engine, platformReady = true, isEngineBusy = () => false) {
  const dir = path.join(resourcesPath,'openbox-acp');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'builder-admission.json'),'test marker');
  const inspected = {auth:'unauthenticated'};
  const terminal = { login:jest.fn(async () => ({ok:true,attempt_id:'12345678-1234-4234-8234-123456789abc'})),
    loginStatus:jest.fn(async () => ({state:'checking'})), inspect:jest.fn(async () => inspected),
    withLease:async (_,run)=>run(), chatState:async()=>profile };
  const install = jest.fn();
  const uninstall = jest.fn();
  const launch = jest.fn(async () => { throw Error('/private/secret'); });
  const saved = authored(engine);
  const runtime = { validateWorkspaceRootPath: jest.fn(p=>({valid:true,resolvedPath:p})) };
  const loadAuthoring = jest.fn(async()=>saved);
  const tools = jest.fn();
  const verify = jest.fn(async id=>({engine:id, managedAssets:'/managed/'+id}));
  const readRelease = jest.fn(async()=>({root:dir,protocol,digest:hash('bundle'),launch:verify}));
  const service = createBuilderComposition({ app:{isPackaged:platformReady,getPath:()=>profile,getVersion:()=>'0.2.1'},
    resourcesPath, readRelease, terminalFactory:()=>terminal, launch, tools, install, uninstall, runtime, isEngineBusy,
    settings:{getBootstrapSnapshot:()=>({available:true,namespaces:{runtime:{workspaces:[{id:'w',path:profile}]}}})}, loadAuthoring });
  const open={op:'open',resource_id:saved.resource.id,kind:'agent'};
  const start=session_id=>({op:'start',resource_id:open.resource_id,session_id,expected_edit_token:saved.resource.edit_token,
    request_id:'request-1',inputs:{message:'test'},toolkits:['core'],workspace_id:'w'});
  return {service,launch,open,start,saved,verify,runtime,loadAuthoring,tools,terminal,install,uninstall,inspected,readRelease};
}

test('development builds cannot select a release even with a marker',async()=>{
  const {service,readRelease,open}=rig('claude',false);
  expect(await service.manage({op:'status'})).toEqual({available:false,engines:[]});
  await expect(service.command(open)).rejects.toMatchObject({code:'builder_cli_harness_unavailable'});
  expect(readRelease).not.toHaveBeenCalled();
});

describe.each(['claude','codex'])('Main Builder composition %s', engine => {
  test('only explicit management operations use the same pinned installation',async()=>{
    const {service,terminal,install,uninstall,launch}=rig(engine);
    expect((await service.manage({op:'status'})).available).toBe(true);
    expect(terminal.inspect).not.toHaveBeenCalled();
    expect(terminal.login).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    for (const input of [{op:'login',engine,path:'/tmp/bin'}, {op:'install',engine:'foreign'}, {op:'connect',engine}]) {
      await expect(service.manage(input)).rejects.toThrow();
    }
    expect(terminal.login).not.toHaveBeenCalled();
    expect(await service.manage({op:'install',engine})).toEqual({state:'sign_in',auth:'unauthenticated'});
    expect(install).toHaveBeenCalledWith({profileDir:profile,engine});
    expect(await service.manage({op:'login',engine})).toEqual({state:'connecting',attempt_id:'12345678-1234-4234-8234-123456789abc'});
    expect(await service.manage({op:'login_status',engine,attempt_id:'12345678-1234-4234-8234-123456789abc'})).toEqual({state:'sign_in',auth:'unauthenticated'});
    await expect(service.manage({op:'login_status',engine,attempt_id:'foreign'})).rejects.toThrow();
    expect(await service.manage({op:'inspect',engine})).toEqual({state:'sign_in',auth:'unauthenticated'});
    expect(terminal.login).toHaveBeenCalledWith(engine,'/managed/'+engine);
    expect(terminal.inspect).toHaveBeenCalledWith(engine,'/managed/'+engine,undefined);
    expect(await service.manage({op:'uninstall',engine})).toEqual({state:'missing'});
    expect(uninstall).toHaveBeenCalledWith({profileDir:profile,engine});
    expect(launch).not.toHaveBeenCalled();
    await service.close();
  });
  test('foreign session, missing account, expired edit and changed workspace start no Host',async()=>{
    const {service,open,start,saved,loadAuthoring,tools,terminal,launch,inspected}=rig(engine);
    const {session}=await service.command(open);
    const req=start(session.id);
    await service.command({op:'read',resource_id:req.resource_id,session_id:req.session_id});
    expect(terminal.inspect).not.toHaveBeenCalled();
    for (const patch of [{session_id:'other'}, {resource_id:'other'}, {workspace_id:'other'},
      {toolkits:['core','shell']}, {expected_edit_token:'old'}, {fallback_model:'example:test'},
      {use_default_workspace:false}, {inputs:{message:'a',other:'bad'}}, {inputs:{message:' '}},
      {inputs:{message:'😀'.repeat(1025)}}]) {
      await expect(service.command({...req,...patch})).rejects.toThrow();
    }
    expect(terminal.inspect).not.toHaveBeenCalled();
    await expect(service.command(req)).rejects.toMatchObject({code:'builder_cli_sign_in'});
    inspected.auth='unknown';
    await expect(service.command(req)).rejects.toMatchObject({code:'builder_cli_unconfirmed'});
    inspected.auth='authenticated';
    loadAuthoring.mockResolvedValueOnce(authored(engine==='codex'?'claude':'codex'));
    await expect(service.command(req)).rejects.toThrow();
    expect(launch).not.toHaveBeenCalled();
    expect(tools).not.toHaveBeenCalled();
    expect(terminal.login).not.toHaveBeenCalled();
    await expect(service.command(req)).rejects.toThrow('Check this CLI in Models.');
    expect(launch).toHaveBeenCalledTimes(1);
    expect(launch.mock.calls[0][0].release.engine).toBe(saved.cli_harness.engine);
    await service.close();
    expect(launch.mock.calls[0][0].signal.aborted).toBe(true);
    await expect(service.command(open)).rejects.toThrow();
  });
});

describe('packaged Builder sidecar process binding', () => {
  const { createPackagedBuilderTools } = require('../../main/services/openbox/builder_composition');
  const resourcesPath = '/Applications/PuPu CLI.app/Contents/Resources';
  const binary = resourcesPath + '/unchain_runtime/dist/macos/unchain-server';
  const root = '/private/tmp/_MEI8Kd9';
  function fixture() {
    const child = { spawnfile:binary, pid:400, killed:false, exitCode:null, signalCode:null };
    const options = { child, baseUrl:'http://127.0.0.1:8765', authToken:'test-private', toolAuthority:'c'.repeat(64), protocol };
    const info = { schema:'openbox.features.provenance.v1', pid:401, runtime_manifest_digest:protocol,
      tools_file:root + '/route_openbox_tools.py', unchain_file:root + '/unchain/__init__.py',
      runtime_protocol_file:root + '/unchain/runtime/runtime_protocol.py' };
    const execute = jest.fn(async () => ({ stdout:'  400 ' + binary + '\n' }));
    const response = (data, headers = {}) => ({
      ok:true, headers:{ get:name => headers[name] },
      body:require('node:stream').Readable.toWeb(require('node:stream').Readable.from([Buffer.from(JSON.stringify(data))])),
    });
    const fetchImpl = jest.fn(async (url, init) => {
      expect(init.redirect).toBe('error');
      expect(init.headers['x-unchain-auth']).toBe('test-private');
      if (init.method === 'GET') {
        expect(init.headers['x-pupu-cli-tools-auth']).toBeUndefined();
        expect(url).toBe(options.baseUrl + '/api/openbox/features/provenance/v1');
        return response(info);
      }
      expect(init.headers['x-pupu-cli-tools-auth']).toBe('c'.repeat(64));
      return response({}, { 'x-pupu-pid':String(info.pid), 'x-pupu-runtime':protocol, 'x-pupu-cli-tools-auth-version':'1' });
    });
    const invoke = createPackagedBuilderTools({ resourcesPath, execute, fetchImpl });
    return { child, options, info, execute, fetchImpl, invoke };
  }
  test('one verified worker per launcher, no rebind on a reply or a restart', async () => {
    const { child, options, info, execute, fetchImpl, invoke } = fixture();
    await expect(invoke(options,'poll',{})).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
    await invoke(options,'prepare',{});
    await invoke(options,'call',{});
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][1]).toContain('401');
    info.pid = child.pid;
    await expect(invoke(options,'poll',{})).rejects.toThrow();
    const calls = fetchImpl.mock.calls.length;
    await expect(invoke({ ...options, child:{ ...child } },'respond',{})).rejects.toThrow();
    await expect(invoke({ ...options, authToken:'new' },'call',{})).rejects.toThrow();
    await expect(invoke({ ...options, toolAuthority:'d'.repeat(64) },'call',{})).rejects.toThrow();
    child.killed = true;
    await expect(invoke(options,'close',{})).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(calls);
  });
  test.each(['manifest','origin','pid','parent','binary','launcher','exited'])('rejects %s mismatch before prepare', async key => {
    const { child, options, info, execute, fetchImpl, invoke } = fixture();
    if (key === 'manifest') info.runtime_manifest_digest = 'sha256:' + 'a'.repeat(64);
    if (key === 'origin') info.unchain_file = '/tmp/_MEI0/unchain/__init__.py';
    if (key === 'pid') info.pid = '401';
    if (key === 'parent') execute.mockResolvedValue({ stdout:'333 ' + binary });
    if (key === 'binary') execute.mockResolvedValue({ stdout:'400 /tmp/unchain-server' });
    if (key === 'launcher') child.spawnfile = '/tmp/unchain-server';
    if (key === 'exited') execute.mockImplementation(async () => {
      child.exitCode = 0;
      return { stdout:'400 ' + binary };
    });
    await expect(invoke(options,'prepare',{})).rejects.toThrow();
    expect(fetchImpl.mock.calls.some(([,init]) => init.method === 'POST')).toBe(false);
    if (key === 'launcher') expect(fetchImpl).not.toHaveBeenCalled();
  });
});

test('the upstream Node bytes cannot change during staging', async () => {
  const { pack, verifyNode } = packageFixture();
  verifyNode.mockImplementation(file => fs.appendFileSync(file, 're-signed'));
  await expect(pack()).rejects.toThrow(/Node identity changed/);
  expect(fs.existsSync(path.join(resourcesPath, 'openbox-acp'))).toBe(false);
});

 test('Models cannot replace an installation held by ordinary chat',async()=>{
   const r=rig('codex',true,()=>true);
   for(const op of ['login','install','uninstall']) await expect(r.service.manage({op,engine:'codex'})).rejects.toMatchObject({code:'builder_cli_busy'});
   expect(r.terminal.login).not.toHaveBeenCalled();expect(r.install).not.toHaveBeenCalled();expect(r.uninstall).not.toHaveBeenCalled();await r.service.close();
 });

test('admission replacement during signature verification is rejected', async () => {
  const {pack,verifyNode}=packageFixture(); await pack();
  const file=path.join(resourcesPath,'openbox-acp','builder-admission.json');
  const verifier=jest.fn(async (_file,_team,application)=>{
    if(application) { const bytes=fs.readFileSync(file); fs.renameSync(file,file+'.old'); fs.writeFileSync(file,bytes,{mode:0o600}); fs.unlinkSync(file+'.old'); }
  });
  await expect(readBuilderRelease(opts(),verifier,verifyNode)).rejects.toThrow();
});

test.each(['symlink','hardlink','fifo'])('admission rejects %s before reading', async kind => {
  const {pack,verifyNode}=packageFixture(); await pack();
  const file=path.join(resourcesPath,'openbox-acp','builder-admission.json');
  const source=path.join(profile,'source.json'); fs.copyFileSync(file,source); fs.unlinkSync(file);
  if(kind==='symlink') fs.symlinkSync(source,file);
  if(kind==='hardlink') fs.linkSync(source,file);
  if(kind==='fifo') require('node:child_process').execFileSync('/usr/bin/mkfifo',[file]);
  await expect(readBuilderRelease(opts(),jest.fn(),verifyNode)).rejects.toThrow();
});

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProductCliSource } = require('../../main/services/openbox/product_cli');
let root;
beforeEach(()=>{ root=fs.mkdtempSync(path.join(os.tmpdir(),'pupu-product-cli-')); fs.mkdirSync(path.join(root,'openbox-acp')); });
afterEach(()=>fs.rmSync(root,{recursive:true,force:true}));
function rig(packaged=true, marker=true) {
  if(marker) fs.writeFileSync(path.join(root,'openbox-acp/builder-admission.json'),'fixture-only');
  const launch = jest.fn(async()=>lease);
  const selected = {engine:'codex',managedAssets:'/verified/private/codex'};
  const release = {root:path.join(root,'openbox-acp'),protocol:'sha256:'+ 'a'.repeat(64),digest:'b'.repeat(64),launch:jest.fn(async()=>selected)};
  const readRelease = jest.fn(async()=>release);
  const caps={schema:'openbox.offline.capabilities.v1',pupu_tools_multiturn:true,pupu_tools_cancel:1,pupu_tools_cold_resume:0};
  const questions={schema:'openbox.offline.question-capabilities.v1',supported:true};
  const lease={readCapabilities:jest.fn(async()=>caps),readQuestionCapabilities:jest.fn(async()=>questions),
    request:jest.fn(async()=>({run_id:'original'})),executorRequest:jest.fn(),readMediaCapabilities:jest.fn()};
  const source=createProductCliSource({app:{isPackaged:packaged,getPath:()=>root,getVersion:()=>'0.2.1'},resourcesPath:root,readRelease,launch});
  return {source,readRelease,release,selected,launch,lease,caps,questions};
}
test.each([[false,true],[true,false]])('requires an actual packaged admission before native launch %s/%s',async(packaged,marker)=>{
  const r=rig(packaged,marker);expect(r.source.enabled).toBe(false);
  await expect(r.source.root()).rejects.toThrow();expect(r.launch).not.toHaveBeenCalled();expect(r.readRelease).not.toHaveBeenCalled();
});
test('uses the verified closure and defers native startup until a capability or run request',async()=>{
  const r=rig();await r.source.engine('codex');expect(r.launch).not.toHaveBeenCalled();
  const host=await r.source.createHost('codex','/private/state',r.selected.managedAssets);
  expect(r.source.inUse('codex')).toBe(true);
  expect(r.launch).not.toHaveBeenCalled();expect(await host.capabilities()).toBe(true);
  expect(await host.questionCapabilities()).toBe(true);expect(host.pupuToolsCancel).toBe(true);expect(host.pupuToolsColdResume).toBe(false);
  expect(await host.request('poll',{run_id:'original'})).toEqual({run_id:'original'});
  expect(r.lease.request).toHaveBeenCalledWith('poll',{run_id:'original'});
  expect(r.launch).toHaveBeenCalledTimes(1);expect(r.launch.mock.calls[0][0].release).toBe(r.selected);
  host.close();expect(r.launch.mock.calls[0][0].signal.aborted).toBe(true);expect(r.source.inUse('codex')).toBe(false);
});
test.each(['schema','pupu_tools_multiturn','pupu_tools_cancel','pupu_tools_cold_resume','unknown'])('refuses invalid actual %s capability before a prompt',async key=>{
  const r=rig();r.caps[key]=key==='pupu_tools_cold_resume'?1:undefined;
  const host=await r.source.createHost('codex','/state',r.selected.managedAssets);
  await expect(host.capabilities()).rejects.toThrow();expect(r.lease.request).not.toHaveBeenCalled();host.close();
});
test('refuses a different CLI closure and unsigned source',async()=>{
 const r=rig();await expect(r.source.createHost('codex','/state','/other')).rejects.toThrow();
 expect(r.launch).not.toHaveBeenCalled();r.release.launch.mockRejectedValue(Error('invalid signature'));
 await expect(r.source.createHost('codex','/state',r.selected.managedAssets)).rejects.toThrow();expect(r.launch).not.toHaveBeenCalled();
});
test.each([false,undefined])('requires supported questions on the actual host %s',async supported=>{
 const r=rig();r.questions.supported=supported;const host=await r.source.createHost('codex','/state',r.selected.managedAssets);
 await expect(host.questionCapabilities()).rejects.toThrow();expect(r.lease.request).not.toHaveBeenCalled();host.close();
});

test.each([
  [400, 'start', {error:'OPENBOX_AUTH_REQUIRED'}, 'OPENBOX_AUTH_REQUIRED'],
  [400, 'start', {error:'OPENBOX_MODE_UNAVAILABLE'}, 'OPENBOX_MODE_UNAVAILABLE'],
  [400, 'start', {error:'OPENBOX_AUTH_REQUIRED', extra:true}, 'CLI process unavailable'],
  [400, 'start', {error:'OTHER'}, 'CLI process unavailable'],
  [500, 'start', {error:'OPENBOX_AUTH_REQUIRED'}, 'CLI process unavailable'],
  [400, 'poll', {error:'OPENBOX_AUTH_REQUIRED'}, 'CLI process unavailable'],
])('only exact pre-dispatch start refusals propagate (%s %s %#)', async (status,action,body,expected) => {
  const { createBuilderHostLease } = require('../../main/services/openbox/cli_builder_host_lease');
  const { EventEmitter } = require('node:events');
  const child=Object.assign(new EventEmitter(),{pid:42,exitCode:null,signalCode:null,killed:false});
  const sha='a'.repeat(64);
  const bytes=Buffer.from(JSON.stringify(body)); let read=false;
  const response={ok:false,status,headers:{get:()=>null},body:{cancel:async()=>{},getReader:()=>({read:async()=>read?{done:true}:(read=true,{done:false,value:bytes}),cancel:async()=>{}})}};
  const lease=createBuilderHostLease({engine:'claude',child,bootstrap:{endpoint:'http://127.0.0.1:1234',token:sha},hostSha256:sha,components:{adapter:sha,cli:sha},bundleDigest:sha,policyDigest:sha,authorize:async()=>true,fetchImpl:async()=>response});
  await expect(lease.request(action,{})).rejects.toThrow(expected);
});

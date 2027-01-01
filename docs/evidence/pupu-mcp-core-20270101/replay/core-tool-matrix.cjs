const assert = require('node:assert/strict');
const path = require('node:path'), fs=require('node:fs'), crypto=require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout:sleep } = require('node:timers/promises');
const { createInterface }=require('node:readline');
const root=process.cwd(), stage=__dirname;
const from = p => require(path.join(root,'electron',p));
const ob = p => from('main/services/openbox/'+p);
const {createBuilderHostLease}=ob('cli_builder_host_lease');
const {createCliBuilderRunLedger}=ob('cli_builder_run_ledger');
const {createCliBuilderRunService}=ob('cli_builder_run_service');
const {createCliBuilderTestEntry}=ob('cli_builder_test_entry');
const {createUnchainService}=from('main/services/unchain/service');
const {registerIpcHandlers}=from('main/ipc/register_handlers');
const {createMisoBridge}=from('preload/bridges/unchain_bridge');
const {runCliAuthoringCommand}=from('main/services/unchain/cli_authoring_transport');
const {readSkeletonResourceResponse}=from('main/services/unchain/skeleton_resource_response');
const pins=require(stage+'/input-selection.json'),components=require(stage+'/component-pins.json');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const hash=x=>sha(JSON.stringify(x));
const assets=pins.assets;
const node=pins.node;
const host=pins.host_path;
const profile=fs.mkdtempSync('/private/tmp/pupu-builder-native-');
const procs=new Set();
const protocol='sha256:3276475f4858206ab532af8ab72a4f77a7b638159ef83af83dec059d60ffe0cd';
const results=[];
const env={PATH:'/usr/bin:/bin',LANG:'C',HOME:profile,TMPDIR:profile};
async function start(file,args,cwd,extra={}){
 const child=spawn(file,args,{env:{...env,...extra},cwd,stdio:['ignore','pipe','pipe'],detached:true});
 procs.add(child);child.once('exit',()=>procs.delete(child));
 const reader=createInterface({input:child.stdout});
 const [line]=await Promise.race([once(reader,'line'),once(child,'exit').then(([code])=>{throw Error('early exit '+code+' '+path.basename(file))}),sleep(15000,null,{ref:false}).then(()=>{throw Error('boot timeout')})]);
 reader.close();return {child,line};
}
async function close(){
 for(const p of [...procs]){
  const done=once(p,'exit');p.kill('SIGTERM');
  await Promise.race([done,sleep(5000,null,{ref:false})]);if(procs.has(p)){p.kill('SIGKILL');await done}
 }
}
function verify(){
 assert.equal(sha(fs.readFileSync(host)),pins.host_sha256);
 assert.equal(sha(fs.readFileSync(pins.host_manifest)),pins.manifest_sha256);
 for(const [file,digest] of Object.entries(pins.files))assert.equal(sha(fs.readFileSync(file)),digest);
}

async function sidecar(state) {
 const dir=stage+'/bc610-route-live';
 const {child,line}=await start(process.env.PUPU_CORE_RUNTIME_INPUTS+'/build-venv/bin/python',['-IB',stage+'/sidecar.py','serve',dir],state,{PUPU_CLI_CHAT_RUNTIME_PROTOCOL:protocol,PUPU_BUILDER_RUNTIME_PROTOCOL:protocol,...require(root+'/docs/contracts/memory-v2/release-profile.all.v4.json').sidecar_environment});
 const {port,token}=JSON.parse(line);assert(Number.isInteger(port));
 const baseUrl='http://127.0.0.1:'+port;
 const headers={'x-unchain-auth':token,'content-type':'application/json'};
 const proof=await (await fetch(baseUrl+'/api/openbox/tools/runtime-provenance/v1',{headers,redirect:'error'})).json();
 const local=JSON.parse(fs.readFileSync(dir+'/serve-provenance.json'));
 for(const k of Object.keys(local))if(k!=='wheel')assert.equal(proof[k],local[k]);
 assert.equal(proof.pid,child.pid);assert.equal(proof.manifest_digest,'sha256:3276475f4858206ab532af8ab72a4f77a7b638159ef83af83dec059d60ffe0cd');
 assert.equal(local.wheel,'535530b4d749d3b100c40315cc3cebacdbe2d2446c20fa5fa351b00d92d67b98');
 fs.writeFileSync(stage+'/sidecar-proof-'+path.basename(state)+'.json',JSON.stringify({...proof,wheel:local.wheel},null,2));
 console.log(JSON.stringify({sidecar:child.pid,wheel:local.wheel,manifest:proof.manifest_digest}));
 const author=resource_id=>runCliAuthoringCommand('author_get',{resource_id},{baseUrl,authToken:token,fetchImpl:async (url,o)=>fetch(url,{...o,redirect:'error'}),readResponse:readSkeletonResourceResponse});
 const openboxTools=async(action,body)=>{
   const resp=await fetch(baseUrl+'/api/openbox/tools/v1/'+action,{method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(8000)});
   if(!resp.ok)console.log('tool error',action,resp.status);
   assert(resp.ok);const result=await resp.json();
   if(action==='prepare')console.log('prepared',result.tools.map(t=>t.name).join(','),Object.keys(result.tools.find(t=>t.name==='write').inputSchema.properties).join(','),JSON.stringify(result).length);
   else if(action!=='poll'||result.state!=='running')console.log('tool',action,result.state,Object.keys(result.result||{}).join(','),result.result?.denied, Object.keys(result.interaction?.arguments||{}).join(','));
   return result;
 };
 return {author,openboxTools,builderTools:ob('builder_composition').builderToolClient({baseUrl,authToken:token,pid:child.pid,protocol})};
}

(async()=>{try{
 const state=profile+'/core';fs.mkdirSync(state,{mode:0o700});const workspace=profile+'/workspace';fs.mkdirSync(workspace,{mode:0o700});
 const server=await sidecar(state);const record=[];
 for(const lane of ['ordinary','builder']){
   const req=lane==='builder'?server.builderTools:server.openboxTools;
   const operation_id=crypto.randomBytes(16).toString('hex');
   const prepared=await req('prepare',{chat_id:'matrix-'+lane,operation_id,toolkit_ids:[lane==='builder'?'CoreToolkit':'core'],workspace_roots:[workspace]});
   assert.deepEqual(prepared.tools.map(t=>t.name),['read','write','edit','glob','grep']);
   assert(!prepared.tools.some(t=>['shell','web_fetch','skill_script_run'].includes(t.name)));
   fs.writeFileSync(stage+'/core-'+lane+'-catalog.json',JSON.stringify(prepared,null,2));
   const binding={binding_id:prepared.binding_id,operation_id};
   async function invoke(name,args,approved=true){
    const call_id=crypto.randomBytes(16).toString('hex');let snap=await req('call',{...binding,call_id,name,arguments:args}),pending=0;
    const end=Date.now()+10000;
    while(Date.now()<end && ['running','waiting'].includes(snap.state)){
     if(snap.state==='waiting'){pending++;await req('respond',{...binding,call_id,interaction_id:snap.interaction.id,approved})}
     await sleep(30);snap=await req('poll',{...binding,call_id});
    }
    assert.equal(snap.state,'completed');record.push({lane,name,approved,pending,state:snap.state,result:snap.result});return snap.result;
   }
   const target=workspace+'/'+lane+'.txt';
   await invoke('write',{path:target,content:'alpha beta'});assert.equal(fs.readFileSync(target,'utf8'),'alpha beta');
   const read=await invoke('read',{path:target});assert(JSON.stringify(read).includes('alpha beta'));
   await invoke('edit',{path:target,old_string:'beta',new_string:'gamma'});assert.equal(fs.readFileSync(target,'utf8'),'alpha gamma');
   const glob=await invoke('glob',{path:workspace,pattern:'*.txt'});assert(JSON.stringify(glob).includes(lane+'.txt'));
   const grep=await invoke('grep',{path:workspace,pattern:'gamma'});assert(JSON.stringify(grep).includes(lane+'.txt'));
   const denied=workspace+'/denied-'+lane+'.txt';const denial=await invoke('write',{path:denied,content:'no'},false);assert.equal(denial.denied,true);assert(!fs.existsSync(denied));
   await assert.rejects(req('call',{...binding,call_id:crypto.randomBytes(16).toString('hex'),name:'shell',arguments:{command:'never'}}));
   await assert.rejects(req('poll',{...binding,operation_id:'f'.repeat(32),call_id:'a'.repeat(32)}));
   assert.deepEqual(await req('close',binding),{state:'closed'});
 }
 fs.writeFileSync(stage+'/core-tool-results.json',JSON.stringify({scope:'Actual retained-wheel Core executor via production ordinary and Builder sidecar routes; no native model transport in this supplemental tool matrix',record},null,2));
 console.log(JSON.stringify({tools:5,lanes:2,actualCalls:record.length,deniedNonEffects:2,shellAndForeignRefused:true}));
}finally{await close();fs.rmSync(profile,{recursive:true,force:true})}})().catch(e=>{console.error(e.stack||e);process.exitCode=1});

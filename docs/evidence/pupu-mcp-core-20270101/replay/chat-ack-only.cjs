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
 return {author,openboxTools};
}

async function runChat(engine){
 const state=profile+'/'+engine;fs.mkdirSync(state,{mode:0o700});
 const workspace=profile+'/workspace-'+engine;fs.mkdirSync(workspace,{mode:0o700});
 fs.writeFileSync(workspace+'/seed.txt','preexisting fixture');const server=await sidecar(state);
 const model=await start('/usr/bin/python3',['-IB',stage+'/core-model.py',stage+'/question_tool_acp_offline.py',engine,workspace],state);
 const {child,line}=await start(host,['--offline-pupu-chat-acp',engine,state,assets,engine==='codex'?node:'-',model.line],state);
 assert(execFileSync('/usr/sbin/lsof',['-nP','-a','-p',String(child.pid),'-d','txt','-Fn'],{encoding:'utf8'}).split('\n').includes('n'+host));
 const calls=[],bindings=[];let loseAck=false,loseClose=false;const acceptedStarts=new Map();
 const lease=createBuilderHostLease({engine,child,bootstrap:JSON.parse(line),hostSha256:pins.host_sha256,components:components[engine],bundleDigest:hash(pins),policyDigest:hash(engine),authorize:()=>false,
 fetchImpl:async(url,options)=>{const body=JSON.parse(options.body);calls.push({op:url.split('/').at(-1),rid:body.run_id});if(url.endsWith('/start'))bindings.push(body.tool_binding);const response=await fetch(url,options);if(url.endsWith('/start')&&response.ok){acceptedStarts.set(body.run_id,await response.clone().json());if(loseAck){loseAck=false;await response.body.cancel();throw Error('lost start ACK')}}return response}});
 const offlineHost={enabled:true,pupuTools:true,pupuToolsMultiturn:true,pupuToolsCancel:true,pupuToolsColdRequested:false,skillEnabled:false,executorRequest:(a,b)=>lease.executorRequest(a,b),request:(a,b)=>lease.request(a,b)};
 const unchainService={openboxTools:async(a,b)=>{const result=await server.openboxTools(a,b);if(a==='close'&&loseClose){loseClose=false;throw Error('lost close ACK')}return result},openboxFeatures:async()=>({tool_execution:1})};
 const cancelCoordinator=ob('cancel_coordinator').createCancelCoordinator();
 const guarded=(next,final=false)=>(action,payload,e)=>action==='start'&&payload?.chat_id&&payload?.run_id?(final?cancelCoordinator.dispatch(payload,e,()=>next(action,payload,e)):cancelCoordinator.guard(payload,e,()=>next(action,payload,e))):next(action,payload,e);
 const offlineTools=ob('tools').createPupuTools({host:offlineHost,unchain:unchainService,delegate:guarded(offlineHost.request,true),settings:{getBootstrapSnapshot:()=>({namespaces:{runtime:{workspaces:[{id:'probe',path:workspace}]}}})},runtime:{validateWorkspaceRootPath:p=>({valid:p===workspace,resolvedPath:p})},isCancelled:cancelCoordinator.isCancelled});
 const offlineSkills=ob('skills').createOfflineSkills({host:offlineHost,unchain:unchainService,delegate:guarded(offlineTools.request),resolveRoots:offlineTools.resolveRoots});
 const offlineMedia=ob('media').createOfflineMedia({delegate:guarded(offlineSkills.request),unchain:unchainService});
 const webContents={mainFrame:{}};const handlers=new Map();
 const mainSource=fs.readFileSync(root+'/electron/main/index.js','utf8');
 const mainSlice=mainSource.slice(mainSource.indexOf('  const assertOfflineSender ='),mainSource.indexOf('  ipcMain.handle("openbox-offline:media-read"'));
 assert(mainSlice.includes('cancelCoordinator.start'));
 const vm=require('node:vm');
 vm.runInNewContext(mainSlice,{ipcMain:{handle:(n,h)=>handlers.set(n,h)},windowService:{getMainWindow:()=>({webContents})},managedOffline:false,offlineHost,offlineTools,offlineMedia,cancelCoordinator});
 const apis={};const preloadPath=root+'/electron/preload/index.js',localRequire=require('node:module').createRequire(preloadPath);
 const event={sender:webContents,senderFrame:webContents.mainFrame};
 const ipcRenderer={on:()=>{},send:()=>{},removeListener:()=>{},invoke:async(name,...args)=>handlers.get(name)(event,...args)};
 vm.runInNewContext(fs.readFileSync(preloadPath,'utf8'),{require:n=>n==='./test_bridge_preload'?{install:()=>{}}:n==='electron'?{contextBridge:{exposeInMainWorld:(n,v)=>apis[n]=v},ipcRenderer}:localRequire(n),process:{platform:process.platform},console,setTimeout,clearTimeout,Buffer});
 const cmd=(a,b)=>apis.openboxOfflineAPI.request(a,b,engine);
 let sid;const chat_id='ordinary-'+engine;
 for(const n of [5]){
  const run_id=crypto.randomBytes(16).toString('hex'),id={chat_id:n>=3?'stop-'+engine+'-'+n:chat_id,run_id},before=calls.length;
  const input={...id,text:'Ask the fixture questions turn '+(n>=3?1:n),tool_choice:{toolkit_ids:['core'],workspace_ids:['probe']}};
  loseAck=n===5;let first;if(n===5){await assert.rejects(cmd('start',input));first=acceptedStarts.get(run_id);assert(first?.thread_id);const queryBefore=calls.length;const unknown=await cmd('poll',id);assert.deepEqual(calls.slice(queryBefore),[{op:'poll',rid:run_id}]);assert.equal(unknown.state,'unknown');assert.equal(unknown.approval,null);assert.equal(unknown.question,undefined);await assert.rejects(cmd('question_respond',{...id,question_id:'a'.repeat(32),revision:'b'.repeat(32),action:'cancel',answers:{}}));const stopped=await cmd('cancel',id);assert.equal(stopped.status,'unknown');assert.equal(stopped.cleanup,'unconfirmed');await assert.rejects(cmd('start',{...input,run_id:crypto.randomBytes(16).toString('hex')}));assert.equal(calls.slice(before).filter(x=>x.op==='start').length,1);assert.equal(fs.readdirSync(workspace).length,1);results.push({engine,entry:'ordinary-chat',n,rid:run_id,state:unknown.state,starts:1,dropAck:true,cardsHidden:true,preexistingFiles:1,effectsAdded:0,hostCalls:calls.slice(before)});console.log(JSON.stringify(results.at(-1)));continue}first=await cmd('start',input);assert(first.thread_id);if(n<3){if(!sid)sid=first.thread_id;assert.equal(first.thread_id,sid)}
  await assert.rejects(cmd('start',{...input,text:'conflicting input'}));
  let questions=0,decisions=0,result,done=false,answered=[];
  const deadline=Date.now()+45000;
  while(Date.now()<deadline){
   result=await cmd('poll',id);
   if(result.state==='completed'){assert.equal(questions,2);assert.equal(decisions,1);done=true;break}
   assert(!['unknown','failed'].includes(result.state),'unexpected '+result.state);
   if(result.question||result.approval){
    if(n>=3 && (n!==3 || result.approval)){loseClose=n===4;const stopped=await cmd('cancel',id);assert.equal(stopped.cleanup,n===6?'confirmed':'unconfirmed');assert.equal(stopped.status,n===6?'cancelled':'unknown');result=await cmd('poll',id);assert.equal(result.state,'unknown');if(n===4)await assert.rejects(cmd('start',{...input,run_id:crypto.randomBytes(16).toString('hex')}));done=true;break}
    if(result.question){
      const q=result.question,answers={};questions++;
      for(const f of q.fields){if(f.kind==='single')answers[f.key]=f.options[0].value;else if(f.kind==='multi')answers[f.key]=f.options.map(x=>x.value);else if(f.required||f.custom_for)answers[f.key]='custom text'}
      const b={...id,question_id:q.id,revision:q.revision,action:'accept',answers};
      await assert.rejects(cmd('question_respond',{...b,chat_id:'foreign-chat'}));
      const accepted=await cmd('question_respond',b);assert.equal(accepted.ok,true);assert.deepEqual(await cmd('question_respond',b),{ok:true,replayed:true});await assert.rejects(cmd('question_respond',{...b,action:'decline',answers:{}}));answered.push(q.id);
    }else{
      const a=result.approval;assert.equal(questions,2);assert.equal(a.tool,'write');assert.equal(path.dirname(a.arguments.path),workspace);assert(!fs.existsSync(a.arguments.path));
      decisions++;const b={...id,approval_id:a.id,decision:n===1?'allow':'deny'};
      await assert.rejects(cmd('respond',{...b,chat_id:'foreign-chat'}));
      await cmd('respond',b);
    }
   }
   await sleep(100);
  }
  assert(done,'timeout');assert.equal(fs.readdirSync(workspace).length,1);
  assert.equal(calls.slice(before).filter(x=>x.op==='start').length,1);
  const h4=ob('cli_builder_runtime_observation');const identity=h4.parseRuntimeObservation(await lease.readRuntime(h4.createRuntimeObservationRequest(id)),{...id,engine});assert.equal(identity.identity.host.sha256,pins.host_sha256);
  if(n<3){assert.equal(result.tool_history.length,1);const receipt=result.tool_history[0].receipt;assert.equal(receipt.tool_name,'write');assert.equal(receipt.result?.denied===true,n===2);assert.equal(receipt.arguments_sha256,hash(result.tool_history[0].arguments));}
  results.push({engine,entry:'ordinary-chat',n,rid:run_id,sid:first.thread_id,state:result.state,questions,decisions,effects:1,starts:1,binding:bindings.at(-1).schema,cleanupUnknown:n===3||n===4});
  console.log(JSON.stringify(results.at(-1)));
 }
 offlineTools.close();
}
(async()=>{try{verify();for(const e of ['claude','codex'])try{await runChat(e)}finally{await close()}
fs.writeFileSync(stage+'/chat-ack-results.json',JSON.stringify({scope:'Real Main IPC handler and preload with a controlled sender, actual Core sidecar/Host/CLI; no Electron GUI, service bootstrap or official account qualification',results},null,2));}finally{fs.rmSync(profile,{recursive:true,force:true})}})().catch(e=>{console.error(e.stack||e);process.exitCode=1});

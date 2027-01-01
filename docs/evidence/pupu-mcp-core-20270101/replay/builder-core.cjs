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
async function runBuilderProbe(engine,cases){
 const state=profile+'/'+engine+'-'+cases.join('-');fs.mkdirSync(state,{mode:0o700});
 const workspace=profile+'/workspace-'+engine+'-'+cases.join('-');fs.mkdirSync(workspace,{mode:0o700});
 const server=await sidecar(state);
 const model=await start('/usr/bin/python3',['-IB',stage+'/core-model.py',stage+'/question_tool_acp_offline.py',engine,workspace],state);
 const {child,line}=await start(host,['--offline-pupu-chat-acp',engine,state,assets,engine==='codex'?node:'-',model.line],state);
 const observed=execFileSync('/usr/sbin/lsof',['-nP','-a','-p',String(child.pid),'-d','txt','-Fn'],{encoding:'utf8'});
 assert(observed.split('\n').includes('n'+host));
 const bootstrap=JSON.parse(line);
 console.log(JSON.stringify({engine,pid:child.pid,host:pins.host_sha256,model:'loopback-only',bootKeys:Object.keys(bootstrap)}));
 const saved=await server.author('bc610-'+engine);
 const session={session_id:'probe-'+engine,resource_id:saved.resource.id,engine:saved.cli_harness.engine,actor_digest:hash(profile)};
 const turn={revision_digest:saved.authoring_digest,policy_digest:hash(['builder-core-v1',engine,engine==='codex'?'read-only':'default',protocol]),bundle_digest:hash(pins),scope_digest:hash(session)};
 const unused={name:'read_fixture',description:'local test',inputSchema:{type:'object'},toolkit_id:'fixture'};
 const ledger=createCliBuilderRunLedger(profile);const calls=[],identities=new Map(), selected=new Map(),reviews=new Map();
 let lose=false,phase='';let effects=0;
 const lease=createBuilderHostLease({engine,child,bootstrap,hostSha256:pins.host_sha256,
  components:components[engine],
  bundleDigest:turn.bundle_digest,policyDigest:turn.policy_digest,authorize:(run,body)=>run.revision_digest===turn.revision_digest&&body.tool_binding.tools.every(t=>['read','write','edit','glob','grep'].includes(t.name)),
  fetchImpl:async (url,options)=>{
    const op=url.split('/').at(-1);const body=JSON.parse(options.body);
    calls.push({op,rid:body.run_id});
    if(op==='start')selected.set(body.run_id,body.tool_binding);
    const response=await fetch(url,options);
    if(!response.ok)console.log('HTTP',op,response.status);
    if(op==='start'&&lose){lose=false;await response.body.cancel();throw Error('lost ACK')}
    if(['poll','runtime','start'].includes(op)&&response.ok){
      const result=await response.clone().json();
      if(op==='runtime'&&result.identity?.status==='verified')identities.set(body.run_id,result.identity);
      if(op==='poll'&&phase!==result.state){phase=result.state;console.log('poll',phase,Object.keys(result).sort().join(','));}
    }
    return response;
  }});
 let loseClose=false;
 const actualTools=server.builderTools;
 server.builderTools=async(action,body)=>{
  const result=await actualTools(action,body);
  if(action==='prepare')fs.writeFileSync(stage+'/builder-'+engine+'-catalog.json',JSON.stringify(result,null,2));
  if(action==='close' && loseClose){loseClose=false;throw Error('close acknowledgement lost')}
  return result;
 };
 const resourcesPath=state+'/Resources';fs.mkdirSync(resourcesPath+'/openbox-acp',{recursive:true});fs.writeFileSync(resourcesPath+'/openbox-acp/builder-admission.json','fixture-only');
 const {createBuilderComposition,builderToolClient}=ob('builder_composition');
 const runtime=createBuilderComposition({app:{isPackaged:true,getPath:()=>state,getVersion:()=>'offline-fixture'},resourcesPath,openPath:()=>assert.fail('No login'),
 settings:{getBootstrapSnapshot:()=>({available:true,namespaces:{runtime:{workspaces:[{id:'probe',path:workspace}]}}})},runtime:{validateWorkspaceRootPath:p=>({valid:p===workspace,resolvedPath:p})},
 loadAuthoring:server.author,tools:async(p,action,body)=>{assert.equal(p,protocol);return server.builderTools(action,body)},
 readRelease:async()=>({root:resourcesPath,protocol,digest:turn.bundle_digest,launch:async id=>{assert.equal(id,engine);return{engine,managedAssets:assets}}}),
 launch:async options=>{assert.equal(options.policyDigest,turn.policy_digest);assert.equal(options.bundleDigest,turn.bundle_digest);return lease},
 terminalFactory:()=>({inspect:async()=>({auth:'authenticated'}),chatState:async()=>state,withLease:async(_,work)=>work()})});
 const entry=req=>runtime.command(req);
 const unchainService=createUnchainService({app:{isPackaged:false,getAppPath:()=>profile,getPath:()=>profile,getVersion:()=>'0.2.1'},fs,path,crypto,net:{},
 spawn:()=>assert.fail(),spawnSync:()=>assert.fail(),getAppIsQuitting:()=>false,cliBuilderTestEntry:entry});
 const webContents={mainFrame:{}};const handlers=new Map();registerIpcHandlers({ipcMain:{handle:(name,handler)=>handlers.set(name,handler),on:()=>{}},app:{},services:{windowService:{getMainWindow:()=>({webContents})},unchainService,chatStorageService:{},settingsStorageService:{},memoryVaultService:{}}});
 const bridge=createMisoBridge({invoke:async (name,cmd)=>handlers.get(name)({sender:webContents,senderFrame:webContents.mainFrame},cmd)},{});
 const cmd=(op,args={})=>bridge.builderCliTestCommand({op,resource_id:session.resource_id,...(op==='open'?{kind:'agent'}:{session_id:session.session_id}),...args});
 const opened=await cmd('open');assert.equal(opened.runs.length,0);session.session_id=opened.session.id;
 let sid;
 for(const n of cases){
   if(n>=3){session.session_id=(await cmd('open')).session.id;sid=null}
   const before=calls.length;lose=n===2;
   let view=await cmd('start',{expected_edit_token:saved.resource.edit_token,request_id:'probe-'+engine+'-'+n,inputs:{message:'Ask the fixture questions turn '+(n>=3?1:n)},toolkits:['CoreToolkit'],workspace_id:'probe'});
   await assert.rejects(cmd('start',{expected_edit_token:saved.resource.edit_token,request_id:'probe-'+engine+'-'+n,inputs:{message:'repeat'},toolkits:['core'],workspace_id:'probe'}));
   const rid=view.runs.at(-1).id;
   let questions=0,decisions=0,claim=null,done=false;
   const end=Date.now()+45000;
   while(Date.now()<end){
     const row=view.runs.at(-1);
     if(row.status==='completed'){assert.equal(questions,2);assert.equal(decisions,1);assert.match(row.output.message,/Question answered/);assert.equal(row.events.filter(x=>x.type==='step.completed').length,1);done=true;break}
     if(['failed','outcome_unknown'].includes(row.status))throw Error('unexpected '+row.status+' '+row.error?.code);
     if(row.pending){
       const p=row.pending;
       if(n>=3 && (n===4 || p.kind==='tool_approval')){
         const again=await cmd('open');assert.equal(again.session.id,session.session_id);
         assert.equal(again.runs.at(-1).id,rid);
         loseClose=n===4;
         view=await cmd('cancel',{run_id:rid});
         assert.equal(view.runs.at(-1).status,'outcome_unknown');
         if(n===4){
          const later=await cmd('read');assert.equal(later.runs.at(-1).id,rid);assert.equal(later.runs.at(-1).status,'outcome_unknown');
          assert.equal(later.runs.at(-1).pending,null);
          await assert.rejects(cmd('start',{expected_edit_token:saved.resource.edit_token,request_id:'blocked-'+engine,inputs:{message:'never dispatched'},toolkits:['core'],workspace_id:'probe'}));
         }
         done=true;break;
       }
       const q=p.kind==='human_input';
       const answers={};
       if(q){
         questions++;
         for(const field of p.presentation.tool_call.interact_config.fields){
           if(field.kind==='single')answers[field.key]=field.options[0].value;
           else if(field.kind==='multi')answers[field.key]=field.options.map(o=>o.value);
           else if(field.required||field.custom_for)answers[field.key]='custom text';
         }
       }else{
         assert.equal(questions,2);assert.equal(p.kind,'tool_approval');assert.equal(p.presentation.tool_call.tool_name,'write');const target=p.presentation.tool_call.arguments.path;assert.equal(path.dirname(target),workspace);assert(!fs.existsSync(target));decisions++;
       }
       const answer={run_id:rid,interaction_id:p.interaction_id,approved:q||n===1,answer:q?{action:'accept',answers}:null};
       view=await cmd('respond',answer);
       await assert.rejects(cmd('respond',answer));
     }
     await sleep(100);view=await cmd('read');
   }
   assert(done,'timed out');
   const files=fs.readdirSync(workspace);effects=files.length;
   if(n<3){
    const evt=view.runs.at(-1).events.find(e=>e.type==='step.completed');
    console.log('receipt',evt.payload.status,evt.payload.tool_name,evt.payload.result.result_sha256);
    assert.equal(evt.payload.status,n===1?'completed':'denied');assert.equal(evt.payload.tool_name,'write');
   }
   assert.equal(files.length,cases.includes(1)?1:0);if(files.length)assert.match(fs.readFileSync(workspace+'/'+files[0],'utf8'),/^approved-\d+/);
   const turnCalls=calls.slice(before);assert.equal(turnCalls.filter(row=>row.op==='start').length,1);assert(turnCalls.every(row=>!row.rid||row.rid===rid));
   const records=fs.readdirSync(state+'/openbox-cli-builder/sessions').map(file=>JSON.parse(fs.readFileSync(state+'/openbox-cli-builder/sessions/'+file)));const record=records.find(row=>row.session_id===session.session_id).turns.at(-1);
   assert(record.sid);if(!sid)sid=record.sid;assert.equal(record.sid,sid);assert.equal(effects,cases.includes(1)?1:0);
   assert.equal(identities.get(rid)?.host.sha256,pins.host_sha256);
   results.push({engine,entry:'builder',n,rid,sid,status:view.runs.at(-1).status,questions,decisions,effects,starts:turnCalls.filter(x=>x.op==='start').length,dropAck:n===2,cleanupUnknown:n===4});
   console.log(JSON.stringify({engine,n,rid,sid,ui:view.runs.at(-1).status,lostClose:n===4,state:record.state,questions,decisions,effects,dropAck:n===2,starts:1,h4:turnCalls.filter(row=>row.op==='runtime').length,mode:identities.get(rid).effective.mode}));
 }
 await runtime.close();
}
(async()=>{try{verify();for(const e of ['claude','codex'])for(const cases of [[1,2,3],[4]])try{await runBuilderProbe(e,cases)}finally{await close()}
fs.writeFileSync(stage+'/builder-results.json',JSON.stringify({scope:'Real fixed Host/CLIs and production Builder cli-tools v1 sidecar route/Core effects, runtime/PID header verified by actual builderToolClient; controlled Main release/account inputs, IPC sender fixture and externally bootstrapped wheel sidecar; not packaged worker attestation, full service readiness, Electron GUI or vendor/auth qualification',inputs:pins,results},null,2));}finally{fs.rmSync(profile,{recursive:true,force:true})}})().catch(error=>{console.error(error.stack||error.code);process.exitCode=1});

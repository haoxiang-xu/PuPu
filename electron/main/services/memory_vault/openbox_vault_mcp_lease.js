// Main-only, one-use preflight and secret delivery to the same owned process.
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { containsAnySecret } = require('./secret_variants');
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join(',') === keys.slice().sort().join(',');
const failure = code => Object.assign(new Error(`[${code}] Vault MCP unavailable`), {code});
const origin = value => {
  if (typeof value !== 'string' || !path.isAbsolute(value)) return null;
  const match = /^(.*\/_MEI[^/]+)\/(.+)$/.exec(value);
  try {
    if (match) {
      const root=fs.realpathSync(match[1]), suffix=match[2];
      if (suffix.split('/').some(part => !part || part === '.' || part === '..')) return null;
      return {kind:'frozen',root,suffix};
    }
    return {kind:'source',path:fs.realpathSync(value)};
  } catch (_) { return null; }
};
const frame = value => { const body=Buffer.from(JSON.stringify(value)); if (!body.length || body.length > 1048576) throw failure('vault_worker_protocol_error'); const out=Buffer.alloc(body.length+4); out.writeUInt32BE(body.length); body.copy(out,4); body.fill(0); return out; };
async function prepareOpenboxMcpLease({entrypoint,target,expected,spawn,timeoutMs,processKill,platform,env,tracker,onProvenance,signal}) {
  if (!exact(target,['toolkit_id','tool_name','schema_fingerprint','config_fingerprint']) || !/^mcp\.[A-Za-z0-9._:-]{1,250}$/.test(target.toolkit_id) || !/^[A-Za-z0-9._:-]{1,128}$/.test(target.tool_name) || ![target.schema_fingerprint,target.config_fingerprint].every(x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x)) || !expected || expected.schema !== 'openbox.tools.runtime-provenance.v3' || !Number.isSafeInteger(expected.pid) || expected.pid < 1 || !/^sha256:[a-f0-9]{64}$/.test(expected.manifest_digest || '') || typeof spawn !== 'function' || platform === 'win32') throw failure('vault_worker_unavailable');
  let child;
  try { child=spawn(entrypoint.command,entrypoint.args,{cwd:entrypoint.cwd||undefined,env:env||{PATH:'/usr/bin:/bin',UNCHAIN_DATA_DIR:entrypoint.dataDir},stdio:['pipe','pipe','ignore'],shell:false,detached:true}); }
  catch (_) { throw failure('vault_worker_spawn_failed'); }
  let closed=false, aborted=false, executed=false, buffer=Buffer.alloc(0), waiter=null, pendingError=null;
  let resolveDrain; const drained=new Promise(resolve=>{resolveDrain=resolve;});
  let resolveTracked; const tracked=new Promise(resolve=>{resolveTracked=resolve;});
  const abort=()=>{ if(aborted)return false; aborted=true; try{if(child.pid)processKill(-child.pid,'SIGKILL');}catch(_){} try{child.kill('SIGKILL');}catch(_){} return true; };
  if (tracker && !tracker.add(child,tracked)) {abort();throw failure('vault_worker_unavailable');}
  if (signal?.aborted) {abort();}
  else signal?.addEventListener('abort',abort,{once:true});
  child.once('close',(code)=>{closed=true;resolveDrain(code);if(waiter){const w=waiter;waiter=null;clearTimeout(w.timer);w.reject(failure('vault_worker_protocol_error'));}});
  child.on('error',()=>{pendingError=failure('vault_worker_spawn_failed');if(waiter){const w=waiter;waiter=null;clearTimeout(w.timer);w.reject(pendingError);}});
  child.stdin.on('error',()=>{pendingError=failure('vault_worker_protocol_error');abort();if(waiter){const w=waiter;waiter=null;clearTimeout(w.timer);w.reject(pendingError);}});
  child.stdout.on('data',chunk=>{
    if (!waiter) { pendingError=failure('vault_worker_protocol_error'); abort(); return; }
    const bytes=Buffer.from(chunk); buffer=Buffer.concat([buffer,bytes]); bytes.fill(0);
    if(buffer.length>32772){pendingError=failure('vault_worker_protocol_error');abort();}
    if(!waiter || buffer.length<4)return;
    const len=buffer.readUInt32BE(0); if(len<1 || len>32768 || buffer.length>len+4){pendingError=failure('vault_worker_protocol_error');abort();}
    if(pendingError){const w=waiter;waiter=null;clearTimeout(w.timer);w.reject(pendingError);return;}
    if(buffer.length===len+4){let obj;try{obj=JSON.parse(buffer.subarray(4).toString('utf8'));}catch(_){pendingError=failure('vault_worker_protocol_error');} buffer.fill(0);buffer=Buffer.alloc(0);const w=waiter;waiter=null;clearTimeout(w.timer);pendingError?w.reject(pendingError):w.resolve(obj);}
  });
  let drainPromise;
  const awaitDrained = () => {
    if (drainPromise) return drainPromise;
    drainPromise=(async()=>{
      let timer, code, timedOut=false, gone=false;
      try {
        try { code=await Promise.race([drained,new Promise((_,reject)=>{timer=setTimeout(()=>reject(failure('vault_worker_timeout')),5000);})]); }
        catch (_) { timedOut=true; abort(); let retryTimer; try { code=await Promise.race([drained,new Promise(resolve=>{retryTimer=setTimeout(()=>resolve(null),1000);})]); } finally {clearTimeout(retryTimer);} }
        finally {clearTimeout(timer);}
        try { if(child.pid) processKill(-child.pid,'SIGKILL'); } catch(error) { if(error?.code !== 'ESRCH') throw failure('vault_worker_unavailable'); }
        for(let i=0;i<40;i+=1){try{processKill(-child.pid,0);}catch(error){if(error?.code==='ESRCH'){gone=true;break;}throw failure('vault_worker_unavailable');} await new Promise(resolve=>setTimeout(resolve,25));}
        if(!gone || timedOut || code!==0 || pendingError) throw pendingError||failure(timedOut?'vault_worker_timeout':'vault_worker_unavailable');
      } finally { signal?.removeEventListener('abort',abort); if(gone) tracker?.remove(child); resolveTracked(); }
    })();
    return drainPromise;
  };
  const receive=(limit)=>new Promise((resolve,reject)=>{if(waiter||closed||pendingError||buffer.length){reject(pendingError||failure('vault_worker_protocol_error'));return;}const timer=setTimeout(()=>{waiter=null;abort();reject(failure('vault_worker_timeout'));},limit);waiter={resolve,reject,timer};});
  try {
    const nonce=crypto.randomBytes(32).toString('hex'); const waiting=receive(Math.min(timeoutMs||15000,15000)); const initial=frame({version:1,...target,nonce}); child.stdin.write(initial,()=>initial.fill(0));
    const ready=await waiting;
    if (exact(ready,['version','ready','error']) && ready.version===1 && ready.ready===false) throw failure(ready.error==='unversioned_literal_auth'?'vault_mcp_unversioned_literal_auth':'vault_mcp_target_unavailable');
    const p=ready?.provenance;
    const u=origin(p?.unchain_file), rt=origin(p?.runtime_protocol_file), sdk=origin(p?.mcp_sdk_file), eu=origin(expected.unchain_file), ert=origin(expected.runtime_protocol_file), esdk=origin(expected.mcp_sdk_file);
    const matches=(a,b)=>a && b && a.kind===b.kind && (a.kind==='source' ? a.path===b.path : a.suffix===b.suffix);
    let ancestry=[];
    try { ancestry=execFileSync('/bin/ps',['-o','ppid=,pgid=','-p',String(p?.pid)],{encoding:'utf8',timeout:2000}).trim().split(/\s+/).map(Number); } catch (_) {}
    if(!exact(ready,['version','ready','nonce','provenance'])||ready.version!==1||ready.ready!==true||ready.nonce!==nonce || !exact(p,['pid','parent_pid','frozen','unchain_file','runtime_protocol_file','manifest_digest','mcp_sdk_file']) || !Number.isSafeInteger(p.pid) || !Number.isSafeInteger(p.parent_pid) || typeof p.frozen !== 'boolean' || p.frozen !== (u?.kind==='frozen')
      || ancestry.length!==2 || ancestry[0]!==p.parent_pid || ancestry[1]!==child.pid || ![child.pid,process.pid].includes(p.parent_pid) || !(p.pid===child.pid || p.parent_pid===child.pid)
      || !matches(u,eu) || !matches(rt,ert) || !matches(sdk,esdk) || p.manifest_digest!==expected.manifest_digest
      || (u.kind==='frozen' && (u.root!==rt.root || u.root!==sdk.root || eu.root!==ert.root || eu.root!==esdk.root || u.suffix!=='unchain/__init__.py' || rt.suffix!=='unchain/runtime/runtime_protocol.py' || !/^mcp\//.test(sdk.suffix)))) throw failure('vault_worker_provenance_mismatch');
    if(typeof onProvenance==='function') onProvenance({kind:'vault_mcp',worker:p,consumer:expected,executable:entrypoint.command,spawn_pid:child.pid,process_group:child.pid});
  } catch(error) {abort();await awaitDrained().catch(()=>{});throw error;}
  return Object.freeze({
    execute: async payload=>{
      if(executed||aborted||closed||!payload||!Array.isArray(payload.secrets))throw failure('vault_worker_unavailable');executed=true;
      const args={...payload.auditArguments}; for(const key of ['toolkit_id','tool_name','secret_fields','openbox_config_fingerprint'])delete args[key];
      const bindings=payload.secrets.map(x=>({field:x.field,plaintext:x.plaintext}));
      if (containsAnySecret(JSON.stringify(args),bindings.map(x=>x.plaintext))) {abort();throw failure('vault_audit_contains_plaintext');}
      const waiting=receive(timeoutMs||610000); const body=frame({version:1,arguments:args,bindings}); child.stdin.end(body,()=>body.fill(0));
      const result=await waiting; await awaitDrained();
      if(pendingError || !exact(result,['version','ok','sink_kind','result']) || result.version!==1 || result.ok!==true || result.sink_kind!=='mcp_schema_secret' || !exact(result.result,['isError']) || typeof result.result.isError!=='boolean')throw failure('vault_mcp_target_unavailable');
      return result;
    },
    abort,
    awaitDrained,
  });
}
module.exports={prepareOpenboxMcpLease};

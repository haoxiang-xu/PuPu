// Private, opt-in evidence only. No renderer or Host API exposes these records.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const pick=(obj,keys)=>Object.fromEntries(keys.filter(k=>obj && Object.hasOwn(obj,k)).map(k=>[k,obj[k]]));
const workerKeys=['pid','parent_pid','frozen','unchain_file','runtime_protocol_file','manifest_digest','mcp_sdk_file','shell_file'];
const consumerKeys=['pid','unchain_file','runtime_protocol_file','manifest_digest','mcp_sdk_file'];
function createRuntimeEvidence({profileDir,env=process.env}={}) {
 const enabled=env.PUPU_OPENBOX_EFFECTS_QA==='1';
 const record=value=>{
  if(!enabled || (value?.kind==='vault_mcp' && env.PUPU_OPENBOX_VAULT_QA!=='1'))return;
  if(!path.isAbsolute(profileDir)||!['vault_mcp','effect'].includes(value?.kind))throw new Error('OPENBOX_EVIDENCE_UNAVAILABLE');
  const safe={schema:'openbox.runtime-evidence.v1',kind:value.kind,at:new Date().toISOString(),...pick(value,['executable','spawn_pid','process_group','sidecar_pid'])};
  if(value.kind==='vault_mcp'){safe.worker=pick(value.worker,workerKeys);safe.consumer=pick(value.consumer,consumerKeys);}
  else safe.workers=(value.workers||[]).map(worker=>pick(worker,[...workerKeys,'process_group','executable']));
  const bytes=Buffer.from(JSON.stringify(safe)+'\n');if(bytes.length>32768)throw new Error('OPENBOX_EVIDENCE_UNAVAILABLE');
  const dest=path.join(profileDir,'openbox-runtime-evidence.jsonl');
  const fd=fs.openSync(dest,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_APPEND|(fs.constants.O_NOFOLLOW||0),0o600);
  try{const st=fs.fstatSync(fd);if(!st.isFile() || (typeof process.getuid==='function' && st.uid!==process.getuid()) || (st.mode&0o077)!==0 || st.size+bytes.length>2*1024*1024)throw new Error('OPENBOX_EVIDENCE_UNAVAILABLE');fs.writeSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 };
 const recordEffects=report=>{
  if(!enabled)return;
  if(!report || report.schema!=='openbox.tools.runtime-provenance.v2' || !Number.isSafeInteger(report.pid) || !Array.isArray(report.workers) || report.workers.length>64)throw new Error('OPENBOX_EVIDENCE_UNAVAILABLE');
  const workers=report.workers.map(w=>{
   if(!w || !Number.isSafeInteger(w.pid) || !Number.isSafeInteger(w.parent_pid) || typeof w.frozen!=='boolean')throw new Error('OPENBOX_EVIDENCE_UNAVAILABLE');
   const out=execFileSync('/bin/ps',['-o','ppid=,pgid=,comm=','-p',String(w.pid)],{encoding:'utf8',timeout:2000}).trim();
   const match=/^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(out);if(!match || Number(match[1])!==w.parent_pid)throw new Error('OPENBOX_EVIDENCE_UNAVAILABLE');
   return {...pick(w,workerKeys),process_group:Number(match[2]),executable:match[3]};
  });
  record({kind:'effect',sidecar_pid:report.pid,workers});
 };
 return {record,recordEffects};
}
module.exports={createRuntimeEvidence};

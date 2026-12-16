const fs=require('fs'),os=require('os'),path=require('path');
const {createRuntimeEvidence}=require('../../main/services/openbox/runtime_evidence');
test('only explicit QA flags record bounded private evidence without arbitrary fields',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ob-evidence-'));
 try {
  const off=createRuntimeEvidence({profileDir:dir,env:{}});off.record({kind:'vault_mcp',extra:'secret'});expect(fs.readdirSync(dir)).toHaveLength(0);
  const on=createRuntimeEvidence({profileDir:dir,env:{PUPU_OPENBOX_EFFECTS_QA:'1',PUPU_OPENBOX_VAULT_QA:'1'}});
  on.record({kind:'vault_mcp',executable:'/tmp/sidecar',spawn_pid:10,process_group:10,worker:{pid:11,parent_pid:10,frozen:true,unchain_file:'/tmp/u',runtime_protocol_file:'/tmp/r',manifest_digest:'sha256:'+'a'.repeat(64),mcp_sdk_file:'/tmp/m'},consumer:{pid:12,unchain_file:'/tmp/u',runtime_protocol_file:'/tmp/r',manifest_digest:'sha256:'+'a'.repeat(64),mcp_sdk_file:'/tmp/m'},extra:'secret'});
  const data=fs.readFileSync(path.join(dir,'openbox-runtime-evidence.jsonl'),'utf8');expect(data).not.toContain('secret');expect(JSON.parse(data).worker.pid).toBe(11);expect(fs.statSync(path.join(dir,'openbox-runtime-evidence.jsonl')).mode&0o777).toBe(0o600);
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

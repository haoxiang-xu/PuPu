const {spawn}=require('child_process');
const {prepareOpenboxMcpLease}=require('../../main/services/memory_vault/openbox_vault_mcp_lease');
const fixture=`let b=Buffer.alloc(0),phase=0;process.stdin.on('data',c=>{b=Buffer.concat([b,c]);while(b.length>=4&&b.length>=4+b.readUInt32BE(0)){let n=b.readUInt32BE(0),v=JSON.parse(b.subarray(4,4+n));b=b.subarray(4+n);let o=phase++?{version:1,ok:true,sink_kind:'mcp_schema_secret',result:{isError:false}}:{version:1,ready:true,nonce:v.nonce,provenance:{pid:process.pid,parent_pid:process.ppid,frozen:false,unchain_file:${JSON.stringify(__filename)},runtime_protocol_file:${JSON.stringify(__filename)},manifest_digest:'sha256:'+ 'a'.repeat(64),mcp_sdk_file:${JSON.stringify(__filename)}}};let x=Buffer.from(JSON.stringify(o)),h=Buffer.alloc(4);h.writeUInt32BE(x.length);process.stdout.write(Buffer.concat([h,x]));if(phase===2)process.exit(0);}});`;
const target={toolkit_id:'mcp.test',tool_name:'send',schema_fingerprint:'a'.repeat(64),config_fingerprint:'b'.repeat(64)};
const expected={schema:'openbox.tools.runtime-provenance.v3',pid:process.pid,unchain_file:__filename,runtime_protocol_file:__filename,mcp_sdk_file:__filename,manifest_digest:'sha256:'+'a'.repeat(64)};
test('preflight READY precedes secret frame on the same worker',async()=>{
 const lease=await prepareOpenboxMcpLease({entrypoint:{command:process.execPath,args:['-e',fixture],cwd:'/tmp',dataDir:'/tmp'},target,expected,spawn,timeoutMs:3000,processKill:process.kill.bind(process),platform:process.platform});
 const result=await lease.execute({auditArguments:{toolkit_id:'mcp.test',tool_name:'send',secret_fields:['TOKEN'],openbox_config_fingerprint:target.config_fingerprint,value:'safe'},secrets:[{field:'TOKEN',plaintext:'synthetic'}]});
 expect(result.result).toEqual({isError:false}); await lease.awaitDrained();
});

test('wrong preflight nonce refuses before returning an executable lease',async()=>{
 const hostile=fixture.replace('nonce:v.nonce','nonce:"0".repeat(64)');
 await expect(prepareOpenboxMcpLease({entrypoint:{command:process.execPath,args:['-e',hostile],cwd:'/tmp',dataDir:'/tmp'},target,expected,spawn,timeoutMs:3000,processKill:process.kill.bind(process),platform:process.platform})).rejects.toMatchObject({code:'vault_worker_provenance_mismatch'});
});
test('literal unversioned auth is a typed pre-secret refusal',async()=>{
 const literal=`process.stdin.once('data',()=>{let x=Buffer.from(JSON.stringify({version:1,ready:false,error:'unversioned_literal_auth'})),h=Buffer.alloc(4);h.writeUInt32BE(x.length);process.stdout.write(Buffer.concat([h,x]));});`;
 await expect(prepareOpenboxMcpLease({entrypoint:{command:process.execPath,args:['-e',literal],cwd:'/tmp',dataDir:'/tmp'},target,expected,spawn,timeoutMs:3000,processKill:process.kill.bind(process),platform:process.platform})).rejects.toMatchObject({code:'vault_mcp_unversioned_literal_auth'});
});

test('cancellation during READY kills the owned worker before secret delivery',async()=>{
 const ctl=new AbortController(); let pid;
 const trackedSpawn=(...args)=>{const child=spawn(...args);pid=child.pid;return child;};
 const waiting=prepareOpenboxMcpLease({entrypoint:{command:process.execPath,args:['-e',"process.stdin.on('data',()=>{});setInterval(()=>{},1000)"],cwd:'/tmp',dataDir:'/tmp'},target,expected,spawn:trackedSpawn,timeoutMs:3000,processKill:process.kill.bind(process),platform:process.platform,signal:ctl.signal});
 ctl.abort();
 await expect(waiting).rejects.toMatchObject({code:expect.stringMatching(/^vault_worker_/)});
 expect(()=>process.kill(pid,0)).toThrow();
});

const {restoreVaultProjection}=require('../../main/services/openbox/vault_projection');
const marker='<secret-handle label="Fixture" handle="pvh1_'+ 'a'.repeat(64)+'"/>';
const source={command:'echo safe',metadata:{z:1,a:{y:2,x:3}},secret_env:{FIRST:marker,SECOND:marker}};
const projection={schema:'openbox.vault-call.v1',proof_id:'pvp1_'+ 'b'.repeat(48),public_arguments:{command:'echo safe',metadata:{a:{x:3,y:2},z:1}},object_orders:[{path:[],keys:['command','metadata','secret_env']},{path:['metadata'],keys:['z','a']},{path:['metadata','a'],keys:['y','x']},{path:['secret_env'],keys:['FIRST','SECOND']}],references:[{path:['secret_env','FIRST'],marker},{path:['secret_env','SECOND'],marker}]};
test('restores original nested order exactly using only classified handle paths',()=>{expect(JSON.stringify(restoreVaultProjection(projection,{kind:'shell',secret_fields:['FIRST','SECOND']}))).toBe(JSON.stringify(source));});
test('rejects overwritten public fields and non-opaque references',()=>{
 expect(()=>restoreVaultProjection({...projection,references:[{path:['command'],marker}]},{kind:'shell',secret_fields:['FIRST']})).toThrow();
 expect(()=>restoreVaultProjection({...projection,references:[{path:['secret_env','FIRST'],marker:'plaintext'}]},{kind:'shell',secret_fields:['FIRST']})).toThrow();
});

test('shell env field named stdin is not confused with the stdin sink',()=>{
 const original={command:'echo safe',secret_env:{stdin:marker}};
 const p={schema:'openbox.vault-call.v1',proof_id:'pvp1_'+ 'b'.repeat(48),public_arguments:{command:'echo safe'},object_orders:[{path:[],keys:['command','secret_env']},{path:['secret_env'],keys:['stdin']}],references:[{path:['secret_env','stdin'],marker}]};
 expect(JSON.stringify(restoreVaultProjection(p,{kind:'shell',secret_fields:['stdin']},original))).toBe(JSON.stringify(original));
});

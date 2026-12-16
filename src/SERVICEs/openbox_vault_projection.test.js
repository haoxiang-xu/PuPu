import { restoreVaultProjection } from './openbox_vault_projection';
import { TextEncoder } from 'util';
global.TextEncoder = TextEncoder;
const marker = 'pvh1_' + 'a'.repeat(64);
const projection = {schema:'openbox.vault-call.v1',proof_id:'pvp1_'+'b'.repeat(48),public_arguments:{command:'echo safe',nested:{a:2,z:1}},object_orders:[{path:[],keys:['command','nested','secret_env']},{path:['nested'],keys:['z','a']},{path:['secret_env'],keys:['stdin']}],references:[{path:['secret_env','stdin'],marker}]};
test('restores order and opaque references from an authenticated stored projection',()=>{
 const expected={command:'echo safe',nested:{z:1,a:2},secret_env:{stdin:marker}};
 expect(JSON.stringify(restoreVaultProjection(projection))).toBe(JSON.stringify(expected));
});
test('rejects plaintext, duplicate references, and dangerous paths',()=>{
 expect(()=>restoreVaultProjection({...projection,references:[{path:['secret_env','stdin'],marker:'plaintext'}]})).toThrow();
 expect(()=>restoreVaultProjection({...projection,references:[...projection.references,...projection.references]})).toThrow();
 expect(()=>restoreVaultProjection({...projection,references:[{path:['__proto__','stdin'],marker}]})).toThrow();
});

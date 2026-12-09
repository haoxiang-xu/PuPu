const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join(',') === keys.slice().sort().join(',');
const bad = key => ['__proto__', 'prototype', 'constructor'].includes(key);
const marker = value => typeof value === 'string' && (/^pvh1_[a-f0-9]{64}$/.test(value.trim()) || /^<secret-handle\s+label="[^"\r\n]{1,512}"\s+handle="pvh1_[a-f0-9]{64}"\s*\/>$/.test(value.trim()));
function restoreVaultProjection(p, preview, original) {
  const fail = () => { throw new Error('Invalid Vault argument projection'); };
  if (!exact(p, ['schema', 'public_arguments', 'object_orders', 'references', 'proof_id']) || !/^pvp1_[a-f0-9]{48}$/.test(p.proof_id) || p.schema !== 'openbox.vault-call.v1'
    || !p.public_arguments || typeof p.public_arguments !== 'object' || Array.isArray(p.public_arguments)
    || !Array.isArray(p.object_orders) || !Array.isArray(p.references) || !p.references.length
    || new TextEncoder().encode(JSON.stringify(p)).length > 120000) fail();
  const orders = new Map(), refs = new Map();
  const validPath = path => Array.isArray(path) && path.length <= 12 && path.every(s => (typeof s === 'string' && s.length > 0 && s.length <= 512 && !bad(s)) || (Number.isSafeInteger(s) && s >= 0));
  for (const row of p.object_orders) {
    if (!exact(row, ['path', 'keys']) || !validPath(row.path) || !Array.isArray(row.keys) || row.keys.length > 2048 || row.keys.some(k => typeof k !== 'string' || !k || bad(k)) || new Set(row.keys).size !== row.keys.length) fail();
    const key = JSON.stringify(row.path); if (orders.has(key)) fail(); orders.set(key, row.keys);
  }
  for (const row of p.references) {
    if (!exact(row, ['path', 'marker']) || !validPath(row.path) || !row.path.length || row.path.some(s => typeof s !== 'string') || !marker(row.marker)) fail();
    const key = JSON.stringify(row.path); if (refs.has(key)) fail(); refs.set(key, row.marker);
  }
  if (preview) {
    if (!['shell','mcp'].includes(preview.kind) || !Array.isArray(preview.secret_fields)) fail();
    const expected = preview.secret_fields.map(field => JSON.stringify(preview.kind === 'shell' ? Object.hasOwn(original || {}, 'secret_stdin') ? ['secret_stdin'] : ['secret_env',field] : [field]));
    if (new Set(expected).size !== expected.length || expected.length !== refs.size || expected.some(key => !refs.has(key))) fail();
  }
  let count = 0;
  const walk = (value, path, exists) => {
    if (++count > 2048 || path.length > 12) fail();
    const key = JSON.stringify(path);
    if (refs.has(key)) { if (exists) fail(); const result = refs.get(key); refs.delete(key); return result; }
    if (Array.isArray(value)) { if (orders.has(key)) fail(); return value.map((v, i) => walk(v, [...path,i], true)); }
    if (exists && (value === null || typeof value !== 'object')) { if (orders.has(key)) fail(); return value; }
    if (!orders.has(key)) fail();
    const keys = orders.get(key); orders.delete(key);
    const source = exists ? value : {};
    if (!source || typeof source !== 'object' || Array.isArray(source) || Object.keys(source).some(k => bad(k) || !keys.includes(k))) fail();
    const result = Object.create(null);
    for (const k of keys) {
      const present = Object.hasOwn(source,k), child = [...path,k], childKey = JSON.stringify(child);
      if (!present && !refs.has(childKey) && !orders.has(childKey)) fail();
      result[k] = walk(source[k], child, present);
    }
    return result;
  };
  const restored = walk(p.public_arguments, [], true);
  if (orders.size || refs.size) fail();
  return restored;
}
export { restoreVaultProjection };

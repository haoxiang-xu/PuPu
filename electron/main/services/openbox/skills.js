const { createHash } = require('node:crypto');
const revision = /^sha256:[0-9a-f]{64}$/;
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === keys.slice().sort().join(',');
const unavailable = () => new Error('OPENBOX_SKILL_UNAVAILABLE');
const stale = () => new Error('OPENBOX_SKILL_STALE');
const validRevision = value => typeof value === 'string' && revision.test(value);
const validIdentity = value => exact(value, ['name','source','source_id'])
  && ['skillpack','project-agents','project-unchain'].includes(value.source)
  && [value.source_id,value.name].every(x => typeof x === 'string' && x.length > 0 && Buffer.byteLength(x) <= 4096 && !/[\x00-\x1f\x7f]/.test(x))
  && (value.source !== 'skillpack' || /^skillpack\.[A-Za-z0-9_.-]{1,190}$/.test(value.source_id));
const sameIdentity = (a,b) => a?.source === b.source && a.source_id === b.source_id && a.name === b.name;
const ids = xs => Array.isArray(xs) && xs.length <= 64 && new Set(xs).size === xs.length && xs.every(x => typeof x === 'string' && x.length > 0 && x.length <= 160 && !/[\x00-\x1f\x7f]/.test(x));
const canonical = value => JSON.stringify(value, function(_key, item) {
  return item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)) : item;
});
const hash = value => createHash('sha256').update(value).digest('hex');
function validBundle(value, choice, run) {
  if (!exact(value, ['schema','identity','inventory_revision','skill_revision','body','body_sha256','resources','scripts','bundle_digest','lease_id','artifact_ref'])
    || value.schema !== 'openbox.skill.bundle.v2' || !validIdentity(value.identity) || !sameIdentity(value.identity,choice.identity)
    || value.inventory_revision !== choice.inventory_revision || value.skill_revision !== choice.skill_revision || value.bundle_digest !== choice.bundle_digest
    || typeof value.body !== 'string' || !value.body.trim() || Buffer.byteLength(value.body) > 65536 || value.body_sha256 !== hash(value.body)
    || !/^[a-f0-9]{48}$/.test(value.lease_id) || !validRevision(value.bundle_digest)
    || !Array.isArray(value.resources) || value.resources.length > 256 || !Array.isArray(value.scripts) || value.scripts.length > 16) return false;
  if (!value.resources.every(r => exact(r,['path','size','sha256']) && typeof r.path === 'string' && r.path.length > 0 && Buffer.byteLength(r.path) <= 1024
    && !r.path.startsWith('/') && !r.path.split('/').some(x => !x || x === '.' || x === '..') && !/[\x00-\x1f\x7f]/.test(r.path)
    && Number.isSafeInteger(r.size) && r.size >= 0 && r.size <= 65536 && /^[a-f0-9]{64}$/.test(r.sha256))) return false;
  if (new Set(value.resources.map(x => x.path)).size !== value.resources.length || value.resources.reduce((sum,x)=>sum+x.size,0) > 2 * 1024 * 1024) return false;
  if (!value.scripts.every(s => exact(s,['id','sha256','interpreter','max_arguments','max_argument_bytes','timeout_seconds'])
    && s.interpreter === 'packaged-python-stdlib-subset' && s.max_arguments === 32 && s.max_argument_bytes === 4096 && s.timeout_seconds === 30
    && value.resources.some(r => r.path === s.id && r.sha256 === s.sha256))) return false;
  const ref = value.artifact_ref;
  let preview; try { preview = JSON.parse(ref?.preview); } catch (_) { return false; }
  if (!exact(ref,['schema','ref','media_type','byte_length','sha256','preview']) || ref.schema !== 'unchain.artifact_ref.v1'
    || !exact(ref.ref,['schema','kind','id','revision','fragment']) || ref.ref.schema !== 'unchain.resource_ref.v1'
    || ref.ref.kind !== 'artifact' || !/^artifact-[0-9a-f]{64}$/.test(ref.ref.id) || ref.ref.revision !== 1 || ref.ref.fragment !== ''
    || ref.media_type !== 'application/vnd.openbox.skill-bundle+json' || !Number.isSafeInteger(ref.byte_length) || ref.byte_length < 1
    || ref.byte_length > 4 * 1024 * 1024 || !/^[0-9a-f]{64}$/.test(ref.sha256)
    || !exact(preview,['bundle_digest','operation_id']) || preview.bundle_digest !== value.bundle_digest || preview.operation_id !== run) return false;
  const core = { identity:value.identity, inventory_revision:value.inventory_revision, skill_revision:value.skill_revision,
    body_sha256:value.body_sha256, resources:value.resources, scripts:value.scripts };
  return value.bundle_digest === 'sha256:' + hash(canonical(core));
}
function createOfflineSkills({ host, unchain, delegate = host.request, resolveRoots = () => [] }) {
  const enabled = () => host.enabled && host.skillEnabled;
  const replay = new Map();
  const scope = value => {
    if (!value || !ids(value.workspace_ids) || !ids(value.toolkit_ids)) throw unavailable();
    const roots = resolveRoots(value.workspace_ids);
    if (!Array.isArray(roots) || roots.length > 1) throw unavailable();
    return { workspace_roots:roots, skill_workspace_root:roots[0] || null, include_user_dirs:false, toolkit_ids:value.toolkit_ids };
  };
  const features = async () => { let f; try { f = await unchain.openboxFeatures(); } catch (_) { throw unavailable(); } if (f?.skill_bundle !== 2) throw unavailable(); return f; };
  const inventory = async value => {
    if (!enabled() || !exact(value,['workspace_ids','toolkit_ids'])) throw unavailable();
    const context = scope(value); await features();
    return unchain.getMisoSkillInventoryPayload({ workspaceRoot:context.skill_workspace_root || '', includeUserDirs:false, toolkits:context.toolkit_ids });
  };
  const preview = async value => {
    if (!enabled() || !exact(value,['identity','inventory_revision','workspace_ids','toolkit_ids']) || !validIdentity(value.identity) || !validRevision(value.inventory_revision)) throw unavailable();
    const context = scope(value); await features();
    const result = await unchain.openboxSkillV2('preview', { schema:'openbox.skill.preview.v2', identity:value.identity, inventory_revision:value.inventory_revision, ...context });
    if (!exact(result,['schema','identity','inventory_revision','skill_revision','bundle_digest']) || result.schema !== 'openbox.skill.preview-result.v2'
      || !sameIdentity(result.identity,value.identity) || result.inventory_revision !== value.inventory_revision || !validRevision(result.skill_revision) || !validRevision(result.bundle_digest)) throw unavailable();
    return { identity:value.identity, inventory_revision:value.inventory_revision, skill_revision:result.skill_revision, bundle_digest:result.bundle_digest };
  };
  const request = async (action, payload, engine) => {
    if (payload && (Object.hasOwn(payload,'skill_snapshot') || Object.hasOwn(payload,'skill_lease_id'))) throw unavailable();
    if (!payload || !Object.hasOwn(payload,'skill_choice')) return delegate(action,payload,engine);
    const { skill_choice:choice, ...rest } = payload;
    if (action !== 'start' || !enabled() || !exact(choice,['identity','inventory_revision','skill_revision','bundle_digest'])
      || !validIdentity(choice.identity) || !validRevision(choice.inventory_revision) || !validRevision(choice.skill_revision) || !validRevision(choice.bundle_digest)
      || !exact(rest.tool_choice,['workspace_ids','toolkit_ids'])) throw unavailable();
    const key = `${engine}:${rest.chat_id}:${rest.run_id}`, intent = hash(canonical(payload));
    if (replay.has(key)) { const existing = replay.get(key); if (existing.intent !== intent) throw unavailable(); return existing.promise; }
    const promise = (async () => {
      const context = scope(rest.tool_choice); await features();
      let bundle; try { bundle = await unchain.openboxSkillV2('prepare', { schema:'openbox.skill.prepare.v2', ...choice, chat_id:rest.chat_id, operation_id:rest.run_id, ...context }); }
      catch (error) {
        if (error?.code === 'skill_operation_unknown') throw new Error('OPENBOX_SKILL_OUTCOME_UNKNOWN');
        if (['inventory_stale','skill_stale'].includes(error?.code)) throw stale();
        throw unavailable();
      }
      if (!validBundle(bundle,choice,rest.run_id)) throw unavailable();
      const { lease_id, artifact_ref, ...skill_snapshot } = bundle;
      const { schema, body, ...manifest } = skill_snapshot;
      const skill_bundle = { ...manifest, artifact_ref };
      const needsBinding = rest.tool_choice.toolkit_ids.length > 0 || bundle.resources.length > 0 || bundle.scripts.length > 0;
      let started;
      if (needsBinding) started = await delegate(action,{ ...rest, skill_snapshot, skill_lease_id:lease_id },engine);
      else { const { tool_choice:_choice, ...withoutChoice } = rest; started = await delegate(action,{ ...withoutChoice, skill_snapshot },engine); }
      return { ...started, skill_bundle };
    })();
    replay.set(key,{ intent,promise });
    while (replay.size > 256) replay.delete(replay.keys().next().value);
    return promise;
  };
  return { inventory, preview, request };
}
module.exports = { createOfflineSkills };

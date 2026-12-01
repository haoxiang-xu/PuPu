const { createHash } = require('node:crypto');

const revision = /^sha256:[0-9a-f]{64}$/;
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === keys;
const unavailable = () => new Error('OPENBOX_SKILL_UNAVAILABLE');
const stale = () => new Error('OPENBOX_SKILL_STALE');
const validIdentity = value => exact(value, 'name,source,source_id')
  && value.source === 'skillpack' && typeof value.source_id === 'string' && /^skillpack\.[A-Za-z0-9_.-]{1,190}$/.test(value.source_id)
  && typeof value.name === 'string' && value.name.length > 0 && value.name.length <= 200
  && !/[\x00-\x1f\x7f]/.test(value.name);
const sameIdentity = (left, right) => left?.source === right.source && left.source_id === right.source_id && left.name === right.name;
const validRevision = value => typeof value === 'string' && revision.test(value);

function createOfflineSkills({ host, unchain }) {
  const enabled = () => host.enabled && host.skillEnabled;
  const preview = async value => {
    if (!enabled() || !exact(value, 'identity,inventory_revision') || !validIdentity(value.identity)
      || !validRevision(value.inventory_revision)) throw unavailable();
    const inventory = await unchain.getMisoSkillInventoryPayload({ workspaceRoot: '', includeUserDirs: false, toolkits: [] });
    if (inventory?.schema !== 'pupu.skill_inventory.v1' || inventory.revision !== value.inventory_revision) throw stale();
    if (!inventory.skills?.some(entry => entry.user_invocable === true && sameIdentity(entry, value.identity))) throw unavailable();
    const result = await unchain.runMisoSkeletonResourceCommand('skill_preview', { skill: value.identity, include_user_dirs: false });
    if (result?.schema !== 'pupu.skeleton_skill_preview.v1' || !sameIdentity(result.identity, value.identity)
      || !validRevision(result.revision)) throw unavailable();
    return { identity: value.identity, inventory_revision: value.inventory_revision, skill_revision: result.revision };
  };
  const request = async (action, payload, engine) => {
    if (payload && Object.hasOwn(payload, 'skill_snapshot')) throw unavailable();
    if (!payload || !Object.hasOwn(payload, 'skill_choice')) return host.request(action, payload, engine);
    const { skill_choice: choice, ...rest } = payload;
    if (action !== 'start' || !enabled() || !exact(choice, 'identity,inventory_revision,skill_revision')
      || !validIdentity(choice.identity) || !validRevision(choice.inventory_revision) || !validRevision(choice.skill_revision)) throw unavailable();
    let snapshot;
    try {
      snapshot = await unchain.openboxPrepareSkill({ schema: 'openbox.skill.prepare.v1', ...choice });
    } catch (error) {
      if (['inventory_stale', 'skill_stale'].includes(error?.code)) throw stale();
      throw unavailable();
    }
    if (!exact(snapshot, 'body,body_sha256,identity,inventory_revision,schema,skill_revision')
      || snapshot.schema !== 'openbox.skill.snapshot.v1'
      || !validIdentity(snapshot.identity)
      || !sameIdentity(snapshot.identity, choice.identity)
      || snapshot.inventory_revision !== choice.inventory_revision || snapshot.skill_revision !== choice.skill_revision
      || typeof snapshot.body !== 'string' || !snapshot.body.trim() || Buffer.byteLength(snapshot.body) > 65536
      || createHash('sha256').update(snapshot.body).digest('hex') !== snapshot.body_sha256) throw unavailable();
    const { schema, ...verified } = snapshot;
    return host.request(action, { ...rest, skill_snapshot: verified }, engine);
  };
  return { preview, request };
}

module.exports = { createOfflineSkills };

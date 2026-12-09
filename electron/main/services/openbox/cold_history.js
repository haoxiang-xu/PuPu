// The retained history endpoint returns one complete snapshot or an error;
// no cursor or truncation is accepted by this closed shape.
const { createHash } = require('node:crypto');
const hash = value => createHash('sha256').update(value).digest('hex');
const canonical = value => JSON.stringify(value, (_k,v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)) : v);
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join(',') === keys.slice().sort().join(',');
const str = v => typeof v === 'string' && v.length > 0 && v.length <= 512;
const types = new Set(['user.message', 'host.started', 'tool.approval', 'tool.decision', 'openbox.tool.call', 'openbox.tool.result', 'assistant.message', 'openbox.run.failed', 'openbox.question', 'openbox.question.response', 'openbox.skill.prepared', 'openbox.skill.aborted']);
function validPage(page, chat) {
  if (!exact(page, ['schema', 'chat_id', 'events']) || page.schema !== 'openbox.history.page.v1' || page.chat_id !== chat
    || !Array.isArray(page.events) || page.events.length > 10000) return false;
  const seen = new Set();
  return page.events.every((e, i) => {
    const a=e?.attempt, g=a?.generation, o=e?.operation;
    if (!(exact(e, ['schema', 'event_id', 'event_type', 'attempt', 'operation', 'store_seq', 'payload', 'resource_refs'])
      && e.schema === 'unchain.journal_event.v1' && str(e.event_id) && !seen.has(e.event_id) && types.has(e.event_type) && e.store_seq === i+1
      && exact(a, ['schema', 'attempt_id', 'generation']) && a.schema === 'unchain.attempt_ref.v1' && str(a.attempt_id)
      && exact(g, ['schema', 'execution_id', 'generation_id']) && g.schema === 'unchain.generation_ref.v1' && g.execution_id === chat && g.generation_id === 'offline-v1'
      && exact(o, ['schema', 'operation_id', 'payload_sha256']) && o.schema === 'unchain.operation_ref.v1' && str(o.operation_id) && /^[a-f0-9]{64}$/.test(o.payload_sha256)
      && e.payload && typeof e.payload === 'object' && !Array.isArray(e.payload) && Array.isArray(e.resource_refs))) return false;
    seen.add(e.event_id); return true;
  });
}
function currentUser(e, key) {
  const choice = key.skill_snapshot && { identity:key.skill_snapshot.identity, inventory_revision:key.skill_snapshot.inventory_revision,
    skill_revision:key.skill_snapshot.skill_revision, bundle_digest:key.skill_snapshot.bundle_digest };
  return e?.event_type === 'user.message' && e.attempt.attempt_id === key.run_id && e.payload.run_id === key.run_id
    && e.payload.engine === key.engine && e.payload.text === key.text
    && ['tool_choice', 'model_id', 'reasoning_effort'].every(field => canonical(e.payload[field]) === canonical(key[field]))
    && canonical(e.payload.skill_choice) === canonical(choice || undefined)
    && !['attachments', 'media_parts'].some(field => Object.hasOwn(e.payload, field));
}
function prepared(e, key) {
  const s=key.skill_snapshot, bundle=e?.payload?.skill_bundle;
  if (!exact(s,['schema','identity','inventory_revision','skill_revision','body','body_sha256','resources','scripts','bundle_digest'])
    || s.schema !== 'openbox.skill.bundle.v2' || typeof s.body !== 'string' || hash(s.body) !== s.body_sha256
    || !/^[a-f0-9]{48}$/.test(key.skill_lease_id || '') || !exact(e?.payload,['skill_bundle'])
    || !exact(bundle,['identity','inventory_revision','skill_revision','body_sha256','resources','scripts','bundle_digest','artifact_ref'])) return false;
  const core={identity:s.identity,inventory_revision:s.inventory_revision,skill_revision:s.skill_revision,body_sha256:s.body_sha256,resources:s.resources,scripts:s.scripts};
  if (s.bundle_digest !== 'sha256:' + hash(canonical(core)) || canonical({...core,bundle_digest:s.bundle_digest}) !== canonical(Object.fromEntries(Object.entries(bundle).filter(([k]) => k !== 'artifact_ref')))) return false;
  const ref=bundle.artifact_ref, rr=ref?.ref; let preview; try { preview=JSON.parse(ref?.preview); } catch (_) { return false; }
  const eventHash=hash(JSON.stringify([key.chat_id,key.run_id,'skill-prepared']));
  return e.event_type === 'openbox.skill.prepared' && e.attempt.attempt_id === key.run_id
    && e.event_id === 'skill-prepared-' + eventHash && e.operation.operation_id === 'obsp-' + eventHash
    && exact(ref,['schema','ref','media_type','byte_length','sha256','preview']) && ref.schema === 'unchain.artifact_ref.v1'
    && exact(rr,['schema','kind','id','revision','fragment']) && rr.schema === 'unchain.resource_ref.v1' && rr.kind === 'artifact'
    && /^artifact-[a-f0-9]{64}$/.test(rr.id) && rr.revision === 1 && rr.fragment === ''
    && ref.media_type === 'application/vnd.openbox.skill-bundle+json' && Number.isSafeInteger(ref.byte_length) && ref.byte_length > 0 && ref.byte_length <= 4*1024*1024
    && /^[a-f0-9]{64}$/.test(ref.sha256) && exact(preview,['bundle_digest','operation_id'])
    && preview.bundle_digest === s.bundle_digest && preview.operation_id === key.run_id;
}
function currentTail(page, key) {
  const n=key.skill_snapshot ? 2 : 1;
  if (page.events.length < n || !currentUser(page.events[page.events.length-n],key)) return null;
  if (n === 2 && !prepared(page.events.at(-1),key)) return null;
  return page.events.slice(0,-n);
}
function isFreshHistory(page, key, notDispatched = []) {
  if (!validPage(page,key.chat_id)) return false;
  const prior=currentTail(page,key);
  if (prior === null || prior.some(e => !notDispatched.includes(e.attempt.attempt_id))) return false;
  return notDispatched.every(rid => {
    const rows=prior.filter(e => e.attempt.attempt_id === rid), user=rows.filter(e => e.event_type === 'user.message'), failed=rows.filter(e => e.event_type === 'openbox.run.failed');
    return user.length === 1 && failed.length === 1 && user[0].payload.run_id === rid && user[0].payload.engine === key.engine
      && user[0].store_seq < failed[0].store_seq
      && rows.every(e => ['user.message','openbox.run.failed','openbox.skill.prepared','openbox.skill.aborted'].includes(e.event_type));
  });
}
function matchesCompletedHistory(page, key, head, notDispatched = []) {
  if (!validPage(page,key.chat_id) || !head || !str(head.run_id) || !str(head.sid)) return false;
  const prior=currentTail(page,key); if (!prior) return false;
  const users=prior.filter(e => e.event_type === 'user.message' && e.attempt.attempt_id === head.run_id);
  const started=prior.filter(e => e.event_type === 'host.started' && e.attempt.attempt_id === head.run_id);
  const completed=prior.filter(e => e.event_type === 'assistant.message' && e.attempt.attempt_id === head.run_id);
  if (users.length !== 1 || started.length !== 1 || completed.length !== 1 || users[0].payload.run_id !== head.run_id || users[0].payload.engine !== key.engine
    || started[0].payload.run_id !== head.run_id || started[0].payload.thread_id !== head.sid || started[0].payload.engine !== key.engine
    || completed[0].payload.run_id !== head.run_id || !(users[0].store_seq < started[0].store_seq && started[0].store_seq < completed[0].store_seq)) return false;
  const later=prior.filter(e => e.store_seq > completed[0].store_seq);
  if (later.some(e => !notDispatched.includes(e.attempt.attempt_id))) return false;
  return notDispatched.every(rid => {
    const rows=later.filter(e => e.attempt.attempt_id === rid), user=rows.filter(e => e.event_type === 'user.message'), failed=rows.filter(e => e.event_type === 'openbox.run.failed');
    return user.length === 1 && failed.length === 1 && user[0].payload.run_id === rid && user[0].payload.engine === key.engine
      && user[0].store_seq < failed[0].store_seq
      && rows.every(e => ['user.message','openbox.run.failed','openbox.skill.prepared','openbox.skill.aborted'].includes(e.event_type));
  });
}
module.exports = { isFreshHistory, matchesCompletedHistory };

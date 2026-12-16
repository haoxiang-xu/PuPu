const { isFreshHistory, matchesCompletedHistory } = require('../../main/services/openbox/cold_history');
const event = () => ({ schema:'unchain.journal_event.v1', event_id:'e1', event_type:'user.message', store_seq:1,
  attempt:{schema:'unchain.attempt_ref.v1',attempt_id:'run',generation:{schema:'unchain.generation_ref.v1',execution_id:'chat',generation_id:'offline-v1'}},
  operation:{schema:'unchain.operation_ref.v1',operation_id:'op',payload_sha256:'a'.repeat(64)},
  payload:{run_id:'run',engine:'codex',text:'hi'},resource_refs:[] });
const page = () => ({schema:'openbox.history.page.v1',chat_id:'chat',events:[event()]});
test('only a complete, closed first-user snapshot establishes a fresh chat', () => {
  expect(isFreshHistory(page(),{chat_id:'chat',run_id:'run',engine:'codex',text:'hi'})).toBe(true);
  for (const mutate of [
    p => { p.extra = 1; }, p => { p.events[0].store_seq = 2; },
    p => { p.events[0].attempt.generation.execution_id = 'other'; },
    p => { p.events[0].payload.run_id = 'other'; },
    p => { p.events[0].payload.engine = 'claude'; },
    p => { p.events[0].payload.text = 'different'; },
    p => { p.events[0].extra = true; },
    p => { p.events.push({...event(),store_seq:2,event_id:'e2',event_type:'host.started'}); },
  ]) { const p=page(); mutate(p); expect(isFreshHistory(p,{chat_id:'chat',run_id:'run',engine:'codex',text:'hi'})).toBe(false); }
});
test('continuation requires the persisted completed run and native SID in contiguous history', () => {
  const old = event(); old.attempt.attempt_id='old'; old.payload.run_id='old';
  const started = JSON.parse(JSON.stringify(old)); started.event_id='e2'; started.store_seq=2; started.event_type='host.started'; started.payload={run_id:'old',thread_id:'sid',engine:'codex'};
  const completed = JSON.parse(JSON.stringify(old)); completed.event_id='e3'; completed.store_seq=3; completed.event_type='assistant.message'; completed.payload={run_id:'old',text:'done'};
  const current=event(); current.event_id='e4'; current.store_seq=4;
  const p={schema:'openbox.history.page.v1',chat_id:'chat',events:[old,started,completed,current]};
  const key={chat_id:'chat',run_id:'run',engine:'codex',text:'hi'}, head={run_id:'old',sid:'sid',scope:'a'.repeat(64)};
  expect(matchesCompletedHistory(p,key,head)).toBe(true);
  started.payload.thread_id='different'; expect(matchesCompletedHistory(p,key,head)).toBe(false);
});

test('fresh Skill tool admission requires the same validated prepared snapshot and artifact', () => {
  const { createHash }=require('node:crypto');
  const hash=x=>createHash('sha256').update(x).digest('hex');
  const canonical=x=>JSON.stringify(x,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0)):v);
  const core={identity:{name:'skill',source:'skillpack',source_id:'skillpack.test'},inventory_revision:'sha256:'+ 'a'.repeat(64),skill_revision:'sha256:'+ 'b'.repeat(64),body_sha256:hash('body'),resources:[],scripts:[]};
  const digest='sha256:'+hash(canonical(core)),snapshot={schema:'openbox.skill.bundle.v2',...core,body:'body',bundle_digest:digest};
  const p=page();p.events[0].payload.skill_choice={identity:core.identity,inventory_revision:core.inventory_revision,skill_revision:core.skill_revision,bundle_digest:digest};
  const suffix=hash(JSON.stringify(['chat','run','skill-prepared']));
  const artifact_ref={schema:'unchain.artifact_ref.v1',ref:{schema:'unchain.resource_ref.v1',kind:'artifact',id:'artifact-'+ 'c'.repeat(64),revision:1,fragment:''},media_type:'application/vnd.openbox.skill-bundle+json',byte_length:100,sha256:'d'.repeat(64),preview:JSON.stringify({bundle_digest:digest,operation_id:'run'})};
  const prepared=event(); prepared.store_seq=2;prepared.event_id='skill-prepared-'+suffix;prepared.event_type='openbox.skill.prepared';prepared.operation.operation_id='obsp-'+suffix;prepared.payload={skill_bundle:{...core,bundle_digest:digest,artifact_ref}};p.events.push(prepared);
  const k={chat_id:'chat',run_id:'run',engine:'codex',text:'hi',skill_snapshot:snapshot,skill_lease_id:'e'.repeat(48)};
  expect(isFreshHistory(p,k)).toBe(true);
  prepared.payload.skill_bundle.artifact_ref.preview=JSON.stringify({bundle_digest:digest,operation_id:'foreign'});
  expect(isFreshHistory(p,k)).toBe(false);
});

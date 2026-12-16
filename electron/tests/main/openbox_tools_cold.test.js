const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPupuTools } = require('../../main/services/openbox/tools');
const { createRunLedger } = require('../../main/services/openbox/run_ledger');
const tick = () => new Promise(r => setTimeout(r, 20));
const key = {engine:'codex',chat_id:'chat',run_id:'run'};
const choice = {toolkit_ids:['core'],workspace_ids:['work']};
const payload = {chat_id:'chat',run_id:'run',text:'hello',tool_choice:choice};
const strictBinding = b => {
  if (!b || Object.keys(b).sort().join(',') !== 'binding_id,revision,schema,scope_digest,tools'
    || b.schema !== 'openbox.tools.binding.v2' || !/^[a-f0-9]{64}$/.test(b.scope_digest)
    || !/^[a-f0-9]{64}$/.test(b.revision) || !/^[a-f0-9]{48}$/.test(b.binding_id) || !Array.isArray(b.tools)) throw new Error('STRICT_HOST_REJECT');
};
const event = {schema:'unchain.journal_event.v1',event_id:'e1',event_type:'user.message',store_seq:1,
  attempt:{schema:'unchain.attempt_ref.v1',attempt_id:'run',generation:{schema:'unchain.generation_ref.v1',execution_id:'chat',generation_id:'offline-v1'}},
  operation:{schema:'unchain.operation_ref.v1',operation_id:'op',payload_sha256:'a'.repeat(64)},payload:{run_id:'run',engine:'codex',text:'hello',tool_choice:choice},resource_refs:[]};
function make(profile, start, root = "/work", isCancelled = () => false) {
  const host={pupuTools:true,pupuToolsMultiturn:true,pupuToolsCancel:true,pupuToolsColdRequested:true,pupuToolsColdResume:true,
    ensurePupuToolsCapabilities:jest.fn(async()=>true),getColdAuthority:()=>({principal:{kind:'local-os-profile',uid:1,profile},provider:{kind:'offline-loopback-fixture',engine:'codex',port:1234}}),
    executorRequest:jest.fn(async()=>({claim:null})),request:jest.fn(async()=>({state:'completed',thread_id:'sid'}))};
  const prepared={binding_id:'a'.repeat(48),descriptor_digest:'b'.repeat(64),tools:[{name:'write',description:'write',inputSchema:{type:'object'},toolkit_id:'core'}],unsupported:[],presentation:[]};
  const unchain={openboxFeatures:jest.fn(async()=>({tool_execution:2})),openboxOfflineHistory:jest.fn(async()=>({schema:'openbox.history.page.v1',chat_id:'chat',events:[event]})),
    openboxTools:jest.fn(async action=>action==='prepare'?prepared:{state:'closed'})};
  const delegate=jest.fn(async(action,value)=>{
    if (action!=='start') return {state:'completed',thread_id:'sid'};
    const b=value.tool_binding;
    strictBinding(b);
    if (b.revision!==prepared.descriptor_digest || b.binding_id!==prepared.binding_id
      || JSON.stringify(b.tools)!==JSON.stringify(prepared.tools)) throw new Error('STRICT_HOST_REJECT');
    return start(value);
  });
  const service=createPupuTools({host,unchain,delegate,settings:{getBootstrapSnapshot:()=>({namespaces:{runtime:{workspaces:[{id:'work',path:root}]}}})},runtime:{validateWorkspaceRootPath:v=>({valid:true,resolvedPath:v})},realpath:v=>v,isCancelled});
  return {host,unchain,delegate,service};
}
test('lost start response preserves the original binding and RID for reconciliation',async()=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'pupu-cold-test-'));
  try {
    let wire; const a=make(profile, async value=>{wire=value;throw new Error('lost response');});
    await expect(a.service.request('start',payload,'codex')).rejects.toThrow('lost response');
    for(let i=0;i<50 && createRunLedger(profile).read(key)?.state!=='completed';i++) await tick();
    expect(wire.tool_binding.schema).toBe('openbox.tools.binding.v2');
    expect(wire.tool_binding.scope_digest).toMatch(/^[a-f0-9]{64}$/);
    expect(() => strictBinding({...wire.tool_binding, extra:true})).toThrow('STRICT_HOST_REJECT');
    expect(() => strictBinding({...wire.tool_binding, schema:'openbox.tools.binding.v3'})).toThrow('STRICT_HOST_REJECT');
    expect(createRunLedger(profile).read(key).state).toBe('completed');
    const b=make(profile,async()=>{throw new Error('must not dispatch');});
    await expect(b.service.request('start',payload,'codex')).rejects.toThrow('OPENBOX_RUN_RECONCILE_REQUIRED');
    expect(b.unchain.openboxTools).not.toHaveBeenCalled();
    expect(b.delegate).not.toHaveBeenCalled();
    a.service.close(); b.service.close();
  } finally {fs.rmSync(profile,{recursive:true,force:true});}
});

test('a completed head requires Host poll and matching scope before a new prompt',async()=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'pupu-cold-test-'));
  try {
    const a=make(profile, async value=>({run_id:value.run_id,thread_id:'sid'}));
    await a.service.request('start',payload,'codex');
    for(let i=0;i<50 && createRunLedger(profile).read(key)?.state!=='completed';i++) await tick();
    expect(createRunLedger(profile).head('codex','chat').sid).toBe('sid');
    a.service.close();
    const second={...payload,run_id:'run2',text:'next'};
    const old=JSON.parse(JSON.stringify(event));
    const started=JSON.parse(JSON.stringify(event));started.store_seq=2;started.event_id='e2';started.event_type='host.started';started.payload={run_id:'run',thread_id:'sid',engine:'codex'};
    const done=JSON.parse(JSON.stringify(event));done.store_seq=3;done.event_id='e3';done.event_type='assistant.message';done.payload={run_id:'run',text:'done'};
    const current=JSON.parse(JSON.stringify(event));current.store_seq=4;current.event_id='e4';current.attempt.attempt_id='run2';current.payload={run_id:'run2',engine:'codex',text:'next',tool_choice:choice};
    const page={schema:'openbox.history.page.v1',chat_id:'chat',events:[old,started,done,current]};
    const b=make(profile,async()=>{throw new Error('must not dispatch');});b.unchain.openboxOfflineHistory.mockResolvedValue(page);
    b.delegate.mockImplementation(async action=>{if(action==='poll') throw new Error('Host state lost');throw new Error('must not dispatch');});
    await expect(b.service.request('start',second,'codex')).rejects.toThrow('Host state lost');
    expect(b.unchain.openboxTools).not.toHaveBeenCalled();
    expect(b.delegate.mock.calls.some(([action])=>action==='start')).toBe(false);
    b.service.close();
  } finally {fs.rmSync(profile,{recursive:true,force:true});}
});


test('changed canonical workspace refuses before a second Host start',async()=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'pupu-cold-test-'));
  try {
    const a=make(profile, async value=>({run_id:value.run_id,thread_id:'sid'}));
    await a.service.request('start',payload,'codex');
    for(let i=0;i<50 && createRunLedger(profile).read(key)?.state!=='completed';i++) await tick();
    expect(createRunLedger(profile).read(key).state).toBe('completed'); a.service.close();
    const old=JSON.parse(JSON.stringify(event));
    const started=JSON.parse(JSON.stringify(event));started.store_seq=2;started.event_id='e2';started.event_type='host.started';started.payload={run_id:'run',thread_id:'sid',engine:'codex'};
    const done=JSON.parse(JSON.stringify(event));done.store_seq=3;done.event_id='e3';done.event_type='assistant.message';done.payload={run_id:'run',text:'done'};
    const current=JSON.parse(JSON.stringify(event));current.store_seq=4;current.event_id='e4';current.attempt.attempt_id='run2';current.payload={run_id:'run2',engine:'codex',text:'next',tool_choice:choice};
    const b=make(profile,async()=>{throw new Error('must not dispatch');},'/other');
    b.unchain.openboxOfflineHistory.mockResolvedValue({schema:'openbox.history.page.v1',chat_id:'chat',events:[old,started,done,current]});
    await expect(b.service.request('start',{...payload,run_id:'run2',text:'next'},'codex')).rejects.toThrow('OPENBOX_TOOL_SESSION_RESTART_REQUIRED');
    expect(b.delegate.mock.calls.some(([action])=>action==='start')).toBe(false);
    expect(createRunLedger(profile).read({...key,run_id:'run2'}).state).toBe('not_dispatched');
    b.service.close();
  } finally {fs.rmSync(profile,{recursive:true,force:true});}
});

test('a mismatched Host acknowledgement is fenced before any tool claim',async()=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'pupu-cold-test-'));
  try {
    const a=make(profile,async()=>({run_id:'foreign',thread_id:'sid'}));
    await expect(a.service.request('start',payload,'codex')).rejects.toThrow('OPENBOX_SESSION_IDENTITY_UNKNOWN');
    expect(a.host.executorRequest).not.toHaveBeenCalled();
    expect(a.delegate.mock.calls.some(([action])=>action==='cancel')).toBe(true);
    expect(createRunLedger(profile).read(key).state).toBe('unknown');
    a.service.close();
  } finally {fs.rmSync(profile,{recursive:true,force:true});}
});


test('Stop during authenticated history preflight retains a no-dispatch RID fence',async()=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'pupu-cold-test-'));
  try {
    let stopped=false,release; const a=make(profile,async()=>{throw new Error('must not dispatch');},'/work',()=>stopped);
    a.unchain.openboxOfflineHistory.mockImplementation(()=>new Promise(resolve=>{release=resolve;}));
    const start=a.service.request('start',payload,'codex');
    for(let i=0;i<50&&!release;i++) await tick();
    expect(typeof release).toBe('function');
    stopped=true;release({schema:'openbox.history.page.v1',chat_id:'chat',events:[event]});
    await expect(start).rejects.toThrow('OPENBOX_STOPPED_BEFORE_DISPATCH');
    expect(createRunLedger(profile).read(key).state).toBe('not_dispatched');
    expect(a.delegate).not.toHaveBeenCalled();a.service.close();
  } finally {fs.rmSync(profile,{recursive:true,force:true});}
});

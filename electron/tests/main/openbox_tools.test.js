const { createPupuTools } = require('../../main/services/openbox/tools');

const tool = { name: 'write', description: 'Write a file', inputSchema: { type: 'object' }, toolkit_id: 'core' };
const prepared = { binding_id: 'a'.repeat(48), descriptor_digest: 'b'.repeat(64), tools: [tool], unsupported: [] };
const payload = { chat_id: 'chat', run_id: 'run', text: 'test', tool_choice: { toolkit_ids: ['core'], workspace_ids: ['workspace'] } };
const make = () => {
  const host = { pupuTools: true, executorRequest: jest.fn(), request: jest.fn(async () => ({ state: 'completed' })) };
  const unchain = { openboxTools: jest.fn(async action => action === 'prepare' ? prepared : { state: 'closed' }) };
  const delegate = jest.fn(async () => ({ run_id: 'run', thread_id: 'native' }));
  const settings = { getBootstrapSnapshot: () => ({ namespaces: { runtime: { workspaces: [{ id: 'workspace', path: '/authorized' }] } } }) };
  const runtime = { validateWorkspaceRootPath: value => ({ valid: value === '/authorized', resolvedPath: value }) };
  const service = createPupuTools({ host, unchain, delegate, settings, runtime, realpath: value => value });
  return { host, unchain, delegate, service };
};
const until = async predicate => {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('Timed out waiting for the executor');
};

test('Stop reaches Host while start is still waiting for its response', async () => {
  const { service, host, delegate } = make();
  host.pupuToolsCancel = true;
  let release;
  delegate.mockImplementation(action => action === 'start' ? new Promise(resolve => { release = resolve; })
    : Promise.resolve({ schema: 'openbox.offline.cancel.v1', status: 'cancelled', cleanup: 'confirmed', effects: 'unchanged' }));
  const starting = service.request('start', payload, 'codex');
  await until(() => release);
  const stopping = service.request('cancel', { chat_id: 'chat', run_id: 'run' }, 'codex');
  await until(() => delegate.mock.calls.some(([action]) => action === 'cancel'));
  release({ run_id: 'run', thread_id: 'native' });
  await starting.catch(() => {});
  await stopping;
  service.close();
});

test('rejects renderer bindings and unknown workspace IDs before preparing or starting', async () => {
  const { service, unchain, delegate } = make();
  await expect(service.request('start', { ...payload, tool_binding: {} }, 'codex')).rejects.toThrow('OPENBOX_TOOLS_UNAVAILABLE');
  await expect(service.request('start', { ...payload, tool_choice: { ...payload.tool_choice, workspace_ids: ['unknown'] } }, 'codex')).rejects.toThrow('OPENBOX_WORKSPACE_UNAVAILABLE');
  expect(unchain.openboxTools).not.toHaveBeenCalled();
  expect(delegate).not.toHaveBeenCalled();
});

test.each(['allow', 'deny'])('proxies one authoritative %s decision and binds the actual result', async decision => {
  const { service, host, unchain, delegate } = make();
  const claim = { claim_id: 'claim', chat_id: 'chat', run_id: 'run', call_id: 'call', binding_id: prepared.binding_id, name: 'write', arguments: { path: 'note', content: 'hello' } };
  let delivered = false;
  let responded = false;
  let result;
  host.executorRequest.mockImplementation(async (action, value) => {
    if (action === 'claim') return { claim: delivered ? null : (delivered = true, claim) };
    if (action === 'decision') return { decision };
    if (value.kind === 'result') result = value.result;
    return { ok: true };
  });
  unchain.openboxTools.mockImplementation(async (action, value) => {
    if (action === 'prepare') return prepared;
    if (action === 'close') return { state: 'closed' };
    if (action === 'respond') {
      expect(value).toEqual({ binding_id: prepared.binding_id, operation_id: 'run', call_id: 'call', interaction_id: 'approval', approved: decision === 'allow' });
      responded = true;
      return { state: 'running' };
    }
    if (responded) return { call_id: 'call', name: 'write', state: 'completed', result: decision === 'allow' ? { content: 'written', is_error: false } : { denied: true } };
    return { call_id: 'call', name: 'write', state: 'waiting', interaction: { id: 'approval', kind: 'permission', tool_name: 'write', arguments: claim.arguments, interact_type: 'code_diff', interact_config: { old_content: '', new_content: 'hello' } } };
  });
  await service.request('start', payload, 'codex');
  await until(() => result !== undefined);
  expect(delegate.mock.calls[0][1]).not.toHaveProperty('tool_choice');
  expect(delegate.mock.calls[0][1].tool_binding.tools).toEqual([tool]);
  expect(unchain.openboxTools.mock.calls.filter(([action]) => action === 'call')).toHaveLength(1);
  expect(unchain.openboxTools.mock.calls.filter(([action]) => action === 'respond')).toHaveLength(1);
  expect(result.isError).toBe(decision === 'deny');
  expect(host.executorRequest.mock.calls.find(([action, value]) => action === 'update' && value.kind === 'interaction')[1].interaction).toEqual({
    id: 'approval', tool: 'write', arguments: claim.arguments, interact_type: 'code_diff', interact_config: { old_content: '', new_content: 'hello' },
  });
  expect(result.receipt).toEqual(expect.objectContaining({ schema: 'openbox.tool.receipt.v1', operation_id: 'run', call_id: 'call', toolkit_id: 'core', tool_name: 'write', status: 'completed' }));
  expect(result.receipt.arguments_sha256).toMatch(/^[0-9a-f]{64}$/);
  await until(() => unchain.openboxTools.mock.calls.some(([action]) => action === 'close'));
  service.close();
});

test('a possible effect with a lost response is reported unknown and is never called twice', async () => {
  const { service, host, unchain } = make();
  const claim = { claim_id: 'claim', chat_id: 'chat', run_id: 'run', call_id: 'call', binding_id: prepared.binding_id, name: 'write', arguments: {} };
  let terminal;
  host.executorRequest.mockImplementation(async (action, value) => {
    if (action === 'claim') return { claim };
    if (action === 'update') terminal = value.result;
    return { ok: true };
  });
  unchain.openboxTools.mockImplementation(async action => {
    if (action === 'prepare') return prepared;
    if (action === 'call') throw new Error('Connection lost');
    return { state: 'closed' };
  });
  await service.request('start', payload, 'claude');
  await until(() => terminal !== undefined);
  expect(terminal.receipt.status).toBe('unknown');
  expect(unchain.openboxTools.mock.calls.filter(([action]) => action === 'call')).toHaveLength(1);
  await until(() => unchain.openboxTools.mock.calls.some(([action]) => action === 'close'));
  service.close();
});

test('simultaneous identical starts share preparation and conflicting intent is refused', async () => {
  const { service, host, unchain, delegate } = make();
  host.executorRequest.mockResolvedValue({ claim: null });
  let resolvePrepare;
  unchain.openboxTools.mockImplementation(action => action === 'prepare'
    ? new Promise(resolve => { resolvePrepare = resolve; }) : Promise.resolve({ state: 'closed' }));
  const first = service.request('start', payload, 'codex');
  const second = service.request('start', payload, 'codex');
  await expect(service.request('start', { ...payload, text: 'changed' }, 'codex')).rejects.toThrow('OPENBOX_TOOLS_UNAVAILABLE');
  resolvePrepare(prepared);
  expect(await second).toEqual(await first);
  expect(unchain.openboxTools.mock.calls.filter(([action]) => action === 'prepare')).toHaveLength(1);
  expect(delegate).toHaveBeenCalledTimes(1);
  await until(() => unchain.openboxTools.mock.calls.some(([action]) => action === 'close'));
  await service.request('start', payload, 'codex');
  expect(delegate).toHaveBeenCalledTimes(1);
  service.close();
});

test.each([
  { ...prepared, tools: [] },
  { ...prepared, tools: [{ ...tool, description: 'x'.repeat(4097) }] },
])('invalid preparation closes a valid binding and cannot dispatch a model: %#', async invalid => {
  const { service, unchain, delegate } = make();
  unchain.openboxTools.mockImplementation(async action => action === 'prepare' ? invalid : { state: 'closed' });
  await expect(service.request('start', payload, 'codex')).rejects.toThrow('OPENBOX_TOOLS_UNAVAILABLE');
  expect(unchain.openboxTools).toHaveBeenCalledWith('close', { binding_id: prepared.binding_id, operation_id: 'run' });
  expect(delegate).not.toHaveBeenCalled();
  service.close();
});

test('terminal runs do not consume active capacity permanently', async () => {
  const { service, host, unchain, delegate } = make();
  host.executorRequest.mockResolvedValue({ claim: null });
  for (let index = 0; index < 270; index += 1) {
    await service.request('start', { ...payload, run_id: `run-${index}` }, 'codex');
    for (let spin = 0; unchain.openboxTools.mock.calls.filter(([action]) => action === 'close').length <= index; spin += 1) {
      if (spin > 50) throw new Error('Completed operation was not retired');
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  expect(delegate).toHaveBeenCalledTimes(270);
  service.close();
});

test('oversized encoded receipts become unknown without redispatching the effect', async () => {
  const { service, host, unchain } = make();
  const claim = { claim_id: 'claim', chat_id: 'chat', run_id: 'run', call_id: 'call', binding_id: prepared.binding_id, name: 'write', arguments: {} };
  let terminal;
  host.executorRequest.mockImplementation(async (action, value) => {
    if (action === 'claim') return { claim };
    if (value.kind === 'result') terminal = value.result;
    return { ok: true };
  });
  // Below the raw bound but above the wire bound after receipt duplication
  // and JSON-string escaping, as can happen with a file full of backslashes.
  unchain.openboxTools.mockImplementation(async action => {
    if (action === 'prepare') return prepared;
    if (action === 'call') return { call_id: 'call', name: 'write', state: 'completed', result: { content: '\\'.repeat(50000) } };
    return { state: 'closed' };
  });
  await service.request('start', payload, 'codex');
  await until(() => terminal !== undefined);
  expect(terminal.receipt.status).toBe('unknown');
  expect(Buffer.byteLength(JSON.stringify(terminal))).toBeLessThan(250000);
  expect(unchain.openboxTools.mock.calls.filter(([action]) => action === 'call')).toHaveLength(1);
  service.close();
});

test('multi-turn keeps session scope and fences each operation and binding', async () => {
  const { service, host, unchain, delegate } = make();
  host.pupuToolsMultiturn = true;
  const delivered = new Set();
  const responded = new Set();
  const terminal = new Set();
  const receipts = [];
  const values = { one: 'allow', two: 'deny', three: 'allow' };
  const bindingFor = run => ({ one: '1', two: '2', three: '3' }[run].repeat(48));
  unchain.openboxTools.mockImplementation(async (action, data) => {
    if (action === 'prepare') return { ...prepared, binding_id: bindingFor(data.operation_id) };
    if (action === 'close') return { state: 'closed' };
    if (action === 'respond') { responded.add(data.operation_id); return { state: 'running' }; }
    if (responded.has(data.operation_id)) return { call_id: `call-${data.operation_id}`, name: 'write', state: 'completed', result: values[data.operation_id] === 'deny' ? { denied: true } : { written: data.operation_id } };
    return { call_id: `call-${data.operation_id}`, name: 'write', state: 'waiting', interaction: { id: `approval-${data.operation_id}`, kind: 'permission', tool_name: 'write', arguments: { turn: data.operation_id }, interact_type: 'confirmation', interact_config: {} } };
  });
  host.executorRequest.mockImplementation(async (action, data) => {
    if (action === 'claim') {
      if (delivered.has(data.run_id)) return { claim: null };
      delivered.add(data.run_id);
      return { claim: { claim_id: `claim-${data.run_id}`, chat_id: 'chat', run_id: data.run_id, call_id: `call-${data.run_id}`, binding_id: bindingFor(data.run_id), name: 'write', arguments: { turn: data.run_id } } };
    }
    if (action === 'decision') return { decision: values[data.run_id] };
    if (action === 'update' && data.kind === 'result') { receipts.push(data.result.receipt); terminal.add(data.run_id); }
    return { ok: true };
  });
  host.request.mockImplementation(async (_action, data) => ({ state: terminal.has(data.run_id) ? 'completed' : 'running' }));
  delegate.mockImplementation(async (_action, data) => ({ run_id: data.run_id, thread_id: 'same-native' }));
  for (const run of ['one', 'two', 'three']) {
    const result = await service.request('start', { ...payload, run_id: run, text: run }, 'codex');
    expect(result.thread_id).toBe('same-native');
    await until(() => terminal.has(run));
  }
  await until(() => unchain.openboxTools.mock.calls.filter(([action]) => action === 'close').length === 3);
  expect(receipts.map(item => [item.operation_id, item.call_id, item.binding_id, Boolean(item.result.denied)])).toEqual([
    ['one', 'call-one', bindingFor('one'), false], ['two', 'call-two', bindingFor('two'), true], ['three', 'call-three', bindingFor('three'), false],
  ]);
  await service.request('start', { ...payload, run_id: 'two', text: 'two' }, 'codex');
  expect(delegate).toHaveBeenCalledTimes(3);
  expect(unchain.openboxTools.mock.calls.filter(([action]) => action === 'prepare')).toHaveLength(3);
  await expect(service.request('start', { ...payload, run_id: 'four', tool_choice: { toolkit_ids: ['core'], workspace_ids: [] } }, 'codex')).rejects.toThrow('OPENBOX_TOOLS_UNAVAILABLE');
  await expect(service.request('start', { chat_id: 'chat', run_id: 'four', text: 'plain' }, 'codex')).rejects.toThrow('OPENBOX_TOOLS_UNAVAILABLE');
  await expect(service.request('start', { ...payload, run_id: 'four' }, 'claude')).rejects.toThrow('OPENBOX_TOOLS_UNAVAILABLE');
  expect(delegate).toHaveBeenCalledTimes(3);
  service.close();
});

test('multi-turn unknown cleanup fences subsequent runs', async () => {
  const { service, host, unchain, delegate } = make();
  host.pupuToolsMultiturn = true;
  host.executorRequest.mockResolvedValue({ claim: null });
  unchain.openboxTools.mockImplementation(async action => action === 'prepare' ? prepared : { state: 'unknown' });
  await service.request('start', payload, 'codex');
  await until(() => unchain.openboxTools.mock.calls.some(([action]) => action === 'close'));
  await expect(service.request('start', { ...payload, run_id: 'next' }, 'codex')).rejects.toThrow('OPENBOX_TOOLS_UNAVAILABLE');
  expect(delegate).toHaveBeenCalledTimes(1);
  service.close();
});

test('multi-turn known predispatch effort refusal permits a fresh run in the same scope', async () => {
  const { service, host, unchain, delegate } = make();
  host.pupuToolsMultiturn = true;
  host.executorRequest.mockResolvedValue({ claim: null });
  delegate.mockResolvedValueOnce({ run_id: 'run', thread_id: 'same-native' })
    .mockRejectedValueOnce(new Error('OPENBOX_EFFORT_UNAVAILABLE'))
    .mockResolvedValueOnce({ run_id: 'third', thread_id: 'same-native' });
  await service.request('start', payload, 'codex');
  await until(() => unchain.openboxTools.mock.calls.some(([action]) => action === 'close'));
  await expect(service.request('start', { ...payload, run_id: 'second', reasoning_effort: 'unsupported' }, 'codex')).rejects.toThrow('OPENBOX_EFFORT_UNAVAILABLE');
  await expect(service.request('start', { ...payload, run_id: 'third', reasoning_effort: 'high' }, 'codex')).resolves.toMatchObject({ thread_id: 'same-native' });
  expect(delegate).toHaveBeenCalledTimes(3);
  service.close();
});

test('a terminal poll is not reported complete when tool cleanup is unknown', async () => {
  const { service, host, unchain, delegate } = make();
  host.pupuToolsMultiturn = true;
  host.executorRequest.mockResolvedValue({ claim: null });
  unchain.openboxTools.mockImplementation(async action => action === 'prepare' ? prepared : { state: 'unknown' });
  delegate.mockImplementation(async action => action === 'poll'
    ? { state: 'completed', thread_id: 'native', approval_history: [], tool_history: [] }
    : { run_id: 'run', thread_id: 'native' });
  await service.request('start', payload, 'codex');
  const result = await service.request('poll', { chat_id: 'chat', run_id: 'run' }, 'codex');
  expect(result.state).toBe('unknown');
  await expect(service.request('start', { ...payload, run_id: 'next' }, 'codex')).rejects.toThrow('OPENBOX_TOOLS_UNAVAILABLE');
  service.close();
});

test('concurrent identical starts cannot race through capability negotiation', async () => {
  const { service, host, unchain, delegate } = make();
  host.pupuToolsMultiturn = true;
  host.executorRequest.mockResolvedValue({ claim: null });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  host.ensurePupuToolsCapabilities = jest.fn(async () => { await gate; return true; });
  const first = service.request('start', payload, 'codex');
  const same = service.request('start', payload, 'codex');
  const conflict = service.request('start', { ...payload, text: 'different' }, 'codex');
  release();
  await expect(conflict).rejects.toThrow('OPENBOX_TOOLS_UNAVAILABLE');
  expect(await same).toEqual(await first);
  expect(unchain.openboxTools.mock.calls.filter(([action]) => action === 'prepare')).toHaveLength(1);
  expect(delegate).toHaveBeenCalledTimes(1);
  service.close();
});

test('keeps an owned tool binding alive during a native question', async () => {
  const { service, host, unchain, delegate } = make();
  let answered = false; let polls = 0;
  delegate.mockImplementation(async action => { if (action === 'question_respond') { answered = true; return { ok: true }; } return { run_id: 'run', thread_id: 'native' }; });
  host.executorRequest.mockResolvedValue({ claim: null });
  host.request.mockImplementation(async action => {
    if (action === 'question_respond') { answered = true; return { ok: true }; }
    polls += 1; return { state: answered ? 'completed' : 'question' };
  });
  await service.request('start', payload, 'codex');
  await until(() => polls > 0);
  expect(unchain.openboxTools.mock.calls.filter(([action]) => action === 'close')).toHaveLength(0);
  await service.request('question_respond', { chat_id: 'chat', run_id: 'run' }, 'codex');
  await until(() => unchain.openboxTools.mock.calls.some(([action]) => action === 'close'));
  service.close();
});

test.each(['unknown','completed'])('script Unknown fences session even when sidecar wrapper is %s', async state => {
  const { service, host, unchain, delegate }=make();
  host.pupuToolsMultiturn=true; host.ensurePupuToolsCapabilities=jest.fn(async()=>true);
  const script={...tool,name:'skill_script_run'}; const bundle={...prepared,tools:[script]};
  let delivered=false; let receipt;
  host.executorRequest.mockImplementation(async (action,value)=>{
    if(action==='claim') return {claim:delivered?null:(delivered=true,{claim_id:'claim',chat_id:'chat',run_id:'run',call_id:'call',binding_id:bundle.binding_id,name:'skill_script_run',arguments:{}})};
    if(action==='update') receipt=value.result.receipt;
    return {ok:true};
  });
  host.request.mockResolvedValue({state:'completed'});
  unchain.openboxTools.mockImplementation(async action=> action==='prepare'?bundle: action==='call'?{call_id:'call',name:'skill_script_run',state,result:{status:'unknown',reason:'timeout'}}:{state:'closed'});
  delegate.mockResolvedValue({run_id:'run',thread_id:'native'});
  await service.request('start',payload,'codex'); await until(()=>receipt);
  expect(receipt.status).toBe('unknown');
  await until(()=>unchain.openboxTools.mock.calls.some(([action])=>action==='close'));
  await expect(service.request('start',{...payload,run_id:'next'},'codex')).rejects.toThrow('OPENBOX_TOOLS_UNAVAILABLE');
  expect(unchain.openboxTools.mock.calls.filter(([action])=>action==='call')).toHaveLength(1);
  service.close();
});

test('script explicit failure becomes an error receipt even if wrapped as completed',async()=>{
 const {service,host,unchain}=make(); const script={...tool,name:'skill_script_run'}, bundle={...prepared,tools:[script]}; let delivered=false,receipt;
 host.executorRequest.mockImplementation(async(action,value)=>{if(action==='claim')return {claim:delivered?null:(delivered=true,{claim_id:'claim',chat_id:'chat',run_id:'run',call_id:'call',binding_id:bundle.binding_id,name:'skill_script_run',arguments:{}})};if(action==='update')receipt=value.result;return {ok:true};});
 host.request.mockResolvedValue({state:'completed'});
 unchain.openboxTools.mockImplementation(async action=>action==='prepare'?bundle:action==='call'?{call_id:'call',name:'skill_script_run',state:'completed',result:{status:'failed',reason:'dependency_unavailable'}}:{state:'closed'});
 await service.request('start',payload,'codex');await until(()=>receipt);
 expect(receipt.isError).toBe(true);expect(receipt.receipt.status).toBe('failed'); service.close();
});

test('workspace roots use trusted canonical paths and fail if they disappear',async()=>{
 const settings={getBootstrapSnapshot:()=>({namespaces:{runtime:{workspaces:[{id:'ws',path:'/var/fixture'}]}}})};
 const runtime={validateWorkspaceRootPath:()=>({valid:true,resolvedPath:'/var/fixture'})};
 const realpath=jest.fn(()=>'/private/var/fixture');
 const service=createPupuTools({host:{},unchain:{},delegate:jest.fn(),settings,runtime,realpath});
 expect(service.resolveRoots(['ws'])).toEqual(['/private/var/fixture']);
 realpath.mockImplementation(()=>{throw new Error('gone')});
 expect(()=>service.resolveRoots(['ws'])).toThrow('OPENBOX_WORKSPACE_UNAVAILABLE');
});


test('canonical workspace aliases are deduplicated after resolution',()=>{
 const settings={getBootstrapSnapshot:()=>({namespaces:{runtime:{workspace_root:'/private/var/fixture',workspaces:[{id:'ws',path:'/var/fixture'}]}}})};
 const runtime={validateWorkspaceRootPath:p=>({valid:true,resolvedPath:p})};
 const service=createPupuTools({host:{},unchain:{},delegate:jest.fn(),settings,runtime,realpath:()=>'/private/var/fixture'});
 expect(service.resolveRoots(['ws'])).toEqual(['/private/var/fixture']);
});


test.each(['text','binary','nul','digest','base64','extra'])('skill resource projection validates %s without altering receipt',async kind=>{
 const {createHash}=require('node:crypto');
 const bytes=kind==='binary'?Buffer.from([255,254]):kind==='nul'?Buffer.from([65,0,66]):Buffer.from('REFERENCE MARKER ✓');
 const result={path:'references/demo.txt',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),content_base64:bytes.toString('base64')};
 if(kind==='digest') result.sha256='0'.repeat(64);
 if(kind==='base64') result.content_base64+='!';
 if(kind==='extra') result.mime_type='text/plain';
 const {service,host,unchain}=make(); const resource={...tool,name:'skill_resource_read'}, bundle={...prepared,tools:[resource]}; let delivered=false,output;
 host.executorRequest.mockImplementation(async(action,value)=>{if(action==='claim')return {claim:delivered?null:(delivered=true,{claim_id:'claim',chat_id:'chat',run_id:'run',call_id:'call',binding_id:bundle.binding_id,name:'skill_resource_read',arguments:{}})};if(action==='update')output=value.result;return {ok:true};});
 host.request.mockResolvedValue({state:'completed'});
 unchain.openboxTools.mockImplementation(async action=>action==='prepare'?bundle:action==='call'?{call_id:'call',name:'skill_resource_read',state:'completed',result}:{state:'closed'});
 await service.request('start',payload,'codex');await until(()=>output);
 expect(output.receipt.result).toEqual(result);
 if(kind==='text'){expect(output.content[0].text).toBe('REFERENCE MARKER ✓');expect(output.isError).toBe(false);}
 else if(['binary','nul'].includes(kind)){expect(output.content[0].text).toBe(`Binary resource (base64): ${result.content_base64}`);expect(output.isError).toBe(false);}
 else {expect(output.isError).toBe(true);expect(output.content[0].text).toBe('Skill resource failed integrity validation.');}
 service.close();
});

test.each([
 ['completed', ['completed'], 'closed', 'completed'],
 ['failed', ['failed'], 'closed', 'failed'],
 ['retire race', ['running','completed'], 'closed', 'completed'],
 ['still active', ['running','running','running','running'], 'closed', 'unknown'],
 ['unknown', ['unknown'], 'closed', 'unknown'],
 ['poll error', ['error'], 'closed', 'unknown'],
 ['close failed', ['completed'], 'unknown', 'unknown'],
])('claim failure reconciliation: %s', async (_name, states, cleanup, expected) => {
 const {service,host,unchain,delegate}=make();host.pupuToolsMultiturn=true;
 host.executorRequest.mockRejectedValue(new Error('unknown run'));
 let n=0;host.request.mockImplementation(async()=>{const state=states[Math.min(n++,states.length-1)];if(state==='error')throw new Error('poll failed');return {state};});
 unchain.openboxTools.mockImplementation(async action=>action==='prepare'?prepared:{state:cleanup});
 delegate.mockImplementation(async action=>action==='poll'?{state:states.at(-1)==='failed'?'failed':'completed'}:{run_id:'run',thread_id:'native'});
 await service.request('start',payload,'codex');
 const outcome=await service.request('poll',{chat_id:'chat',run_id:'run'},'codex');
 expect(outcome.state).toBe(expected);expect(unchain.openboxTools.mock.calls.filter(([a])=>a==='close')).toHaveLength(1);
 expect(unchain.openboxTools.mock.calls.filter(([a])=>a==='call')).toHaveLength(0);expect(delegate.mock.calls.filter(([a])=>a==='start')).toHaveLength(1);
 service.close();
});

test('claimed call failure remains unknown even when Host subsequently completed',async()=>{
 const {service,host,unchain,delegate}=make();host.pupuToolsMultiturn=true;
 host.executorRequest.mockImplementation(async action=>action==='claim'?{claim:{claim_id:'claim',chat_id:'chat',run_id:'run',call_id:'call',binding_id:prepared.binding_id,name:'write',arguments:{}}}:{ok:true});
 host.request.mockResolvedValue({state:'completed'});
 unchain.openboxTools.mockImplementation(async action=>{if(action==='prepare')return prepared;if(action==='call')throw new Error('lost response');return {state:'closed'};});
 delegate.mockImplementation(async action=>action==='poll'?{state:'completed'}:{run_id:'run',thread_id:'native'});
 await service.request('start',payload,'codex');const outcome=await service.request('poll',{chat_id:'chat',run_id:'run'},'codex');
 expect(outcome.state).toBe('unknown');expect(unchain.openboxTools.mock.calls.filter(([a])=>a==='call')).toHaveLength(1);service.close();
});

test('v2 freezes actual prepared descriptor before dispatching another turn', async () => {
  const { service, host, unchain, delegate } = make();
  host.pupuToolsMultiturn = true;
  host.executorRequest.mockResolvedValue({ claim: null });
  unchain.openboxFeatures = jest.fn(async () => ({ tool_execution: 2 }));
  let next = {...prepared,presentation:[]};
  unchain.openboxTools.mockImplementation(async action => action === 'prepare' ? next : { state: 'closed' });
  await service.request('start', payload, 'codex');
  await until(() => unchain.openboxTools.mock.calls.some(([action]) => action === 'close'));
  expect(unchain.openboxTools.mock.calls[0][1].effect_policy).toEqual({ version: 1, shell: true, mcp: false, vault: false });
  expect(unchain.openboxTools.mock.calls[0][2]).toBe(2);
  next = { ...prepared, presentation:[], binding_id: 'c'.repeat(48), descriptor_digest: 'd'.repeat(64) };
  await expect(service.request('start', { ...payload, run_id: 'next' }, 'codex')).rejects.toThrow('OPENBOX_TOOL_SESSION_RESTART_REQUIRED');
  expect(delegate).toHaveBeenCalledTimes(1);
  service.close();
});

test('v2 rejects a Shell completion without its own approval', async () => {
  const { service, host, unchain } = make();
  unchain.openboxFeatures = jest.fn(async () => ({ tool_execution: 2 }));
  const shell = { ...tool, name: 'shell' };
  let sent = false, result;
  host.executorRequest.mockImplementation(async (action, value) => {
    if (action === 'claim') return { claim: sent ? null : (sent = true, { claim_id:'claim', chat_id:'chat', run_id:'run', call_id:'call', binding_id:prepared.binding_id, name:'shell', arguments:{} }) };
    if (action === 'update' && value.kind === 'result') result = value.result;
    return {};
  });
  unchain.openboxTools.mockImplementation(async action => action === 'prepare' ? { ...prepared, presentation:[], tools: [shell] } : action === 'call' ? { call_id:'call', name:'shell', state:'completed', result:{output:'done'} } : { state:'closed' });
  await service.request('start', payload, 'codex');
  await until(() => result);
  expect(result.receipt.status).toBe('unknown');
  service.close();
});

test('vault use is bound and native-confirmed in Main before sidecar response', async () => {
  const { host, unchain, delegate } = make();
  host.pupuToolsMultiturn = true;
  unchain.openboxFeatures = jest.fn(async () => ({ tool_execution:2, vault_execution:1 }));
  let releaseNative;
  const vault = { bindPreparedUseIntent: jest.fn(() => ({handled:true,bound:true})), registerOpenboxUseIntent: jest.fn(() => ({kind:'shell',command:'echo ok',cwd:'/authorized',secret_fields:['TOKEN']})), confirmBoundUseIntent: jest.fn(() => new Promise(resolve=>{releaseNative=resolve;})), cancelUseIntent: jest.fn(() => ({status:'cancelled'})) };
  const settings = { getBootstrapSnapshot: () => ({ namespaces: { runtime: { workspaces: [{ id:'workspace', path:'/authorized' }] } } }) };
  const runtime = { validateWorkspaceRootPath: value => ({valid:true,resolvedPath:value}) };
  const service = createPupuTools({host,unchain,delegate,settings,runtime,memoryVaultService:vault,realpath:value=>value});
  const binding = {intent_id:'intent', interaction_id:'approval',operation_id:'broker-op',owner_chat_id:'chat',session_id:'s',attempt_id:'a',run_id:'r',call_id:'call'};
  const ownership = {engine:'codex',owner_chat_id:'chat',operation_id:'run',binding_id:prepared.binding_id,session_id:'s',attempt_id:'a',run_id:'r',call_id:'call'};
  let claimed=false, responded=false, projection, result, hostDecision=null;
  delegate.mockImplementation(async (action, value) => { if(action==='respond'){hostDecision=value.decision;return {ok:true};} return {run_id:'run',thread_id:'native'}; });
  host.executorRequest.mockImplementation(async (action, value) => {
    if (action==='claim') return {claim:claimed ? null : (claimed=true,{claim_id:'claim',chat_id:'chat',run_id:'run',call_id:'call',binding_id:prepared.binding_id,name:'shell',arguments:{command:'echo ok',secret_env:{TOKEN:'pvh1_'+ 'a'.repeat(64)}}})};
    if (action==='decision') return {decision:hostDecision};
    if (action==='update' && value.kind==='interaction') projection=value.interaction;
    if (action==='update' && value.kind==='result') result=value.result;
    return {};
  });
  unchain.openboxTools.mockImplementation(async (action, data) => {
    if(action==='prepare') return { ...prepared, presentation:[], tools:[{...tool,name:'shell'}] };
    if(action==='close') return {state:'closed'};
    if(action==='respond') { expect(vault.confirmBoundUseIntent).toHaveBeenCalled(); responded=true; return {call_id:'call',name:'shell',state:'running'}; }
    if(responded) return {call_id:'call',name:'shell',state:'completed',result:{ok:true,status:'complete'}};
    return {call_id:'call',name:'shell',state:'waiting',interaction:{id:'approval',kind:'permission',tool_name:'shell',description:'private',vault_use:binding,ownership,audit_arguments:{},arguments_projection:{schema:'openbox.vault-call.v1',proof_id:'pvp1_'+ 'b'.repeat(48),public_arguments:{command:'echo ok'},object_orders:[{path:[],keys:['command','secret_env']},{path:['secret_env'],keys:['TOKEN']}],references:[{path:['secret_env','TOKEN'],marker:'pvh1_'+ 'a'.repeat(64)}]}}};
  });
  await service.request('start',payload,'codex');
  await until(() => projection);
  const rawArguments={command:'echo ok',secret_env:{TOKEN:'pvh1_'+ 'a'.repeat(64)}};
  delegate.mockImplementation(async (action, value) => {
    if (action==='poll') return {state:'approval',approval:{...projection},approval_history:[],tool_history:[{call_id:'call',tool:'shell',arguments:rawArguments,receipt:{arguments_sha256:'fixture'}}]};
    if (action==='respond') { hostDecision=value.decision; return {ok:true}; }
    return {run_id:'run',thread_id:'native'};
  });
  const view=await service.request('poll',{chat_id:'chat',run_id:'run'},'codex');
  expect(view.approval.vault_preview.fields).toEqual(['TOKEN']);
  expect(view.approval.vault_preview.secret_fields).toBeUndefined();
  expect(view.approval.arguments).toBeUndefined();
  expect(view.tool_history[0].arguments).toBeUndefined();
  expect(view.tool_history[0].vault_arguments.schema).toBe('openbox.vault-call.v1');
  const response = service.request('respond' ,{chat_id:'chat',run_id:'run',approval_id:'approval',decision:'allow'},'codex');
  await until(()=>releaseNative);
  const duplicate = service.request('respond',{chat_id:'chat',run_id:'run',approval_id:'approval',decision:'allow'},'codex');
  await expect(service.request('respond',{chat_id:'chat',run_id:'run',approval_id:'approval',decision:'deny'},'codex')).rejects.toThrow();
  const oldNow=Date.now(); const clock=jest.spyOn(Date,'now').mockReturnValue(oldNow+121000);
  expect(hostDecision).toBeNull(); expect(responded).toBe(false);
  clock.mockRestore(); releaseNative({handled:true,approved:true}); await Promise.all([response,duplicate]);
  expect(vault.confirmBoundUseIntent).toHaveBeenCalledTimes(1);
  await until(() => responded);
  await until(() => result);
  expect(vault.bindPreparedUseIntent).toHaveBeenCalledWith(binding);
  expect(vault.confirmBoundUseIntent).toHaveBeenCalledWith({interactionId:'approval',rendererApproved:true});
  expect(JSON.stringify(projection)).not.toContain('broker-op');
  expect(result.receipt.status).toBe('completed');
  service.close();
});

test('closing a pending Vault approval cancels its exact binding and rejects late decisions', async () => {
  const { host, unchain, delegate } = make();
  unchain.openboxFeatures = jest.fn(async () => ({tool_execution:2,vault_execution:1}));
  const vault = { bindPreparedUseIntent: jest.fn(() => ({handled:true,bound:true})), registerOpenboxUseIntent: jest.fn(() => ({kind:'shell',command:'echo ok',cwd:'/authorized',secret_fields:['TOKEN']})), confirmBoundUseIntent: jest.fn(), cancelUseIntent: jest.fn(() => ({ok:true})) };
  const settings = {getBootstrapSnapshot:()=>({namespaces:{runtime:{workspaces:[{id:'workspace',path:'/authorized'}]}}})};
  const runtime = {validateWorkspaceRootPath:value=>({valid:true,resolvedPath:value})};
  const service=createPupuTools({host,unchain,delegate,settings,runtime,memoryVaultService:vault,realpath:value=>value});
  const binding={intent_id:'intent',interaction_id:'approval',operation_id:'broker-op',owner_chat_id:'chat',session_id:'s',attempt_id:'a',run_id:'r',call_id:'call'};
  const ownership={engine:'codex',owner_chat_id:'chat',operation_id:'run',binding_id:prepared.binding_id,session_id:'s',attempt_id:'a',run_id:'r',call_id:'call'};
  let claimed=false, release;
  host.executorRequest.mockImplementation(async (action) => {
    if(action==='claim') return {claim:claimed?null:(claimed=true,{claim_id:'claim',chat_id:'chat',run_id:'run',call_id:'call',binding_id:prepared.binding_id,name:'shell',arguments:{command:'echo ok',secret_env:{TOKEN:'pvh1_'+ 'a'.repeat(64)}}})};
    if(action==='decision') return new Promise(resolve=>{release=resolve;});
    return {};
  });
  unchain.openboxTools.mockImplementation(async action => action==='prepare'?{...prepared,presentation:[],tools:[{...tool,name:'shell'}]}:action==='close'?{state:'closed'}:{call_id:'call',name:'shell',state:'waiting',interaction:{id:'approval',kind:'permission',tool_name:'shell',description:'private',vault_use:binding,ownership,audit_arguments:{},arguments_projection:{schema:'openbox.vault-call.v1',proof_id:'pvp1_'+ 'b'.repeat(48),public_arguments:{command:'echo ok'},object_orders:[{path:[],keys:['command','secret_env']},{path:['secret_env'],keys:['TOKEN']}],references:[{path:['secret_env','TOKEN'],marker:'pvh1_'+ 'a'.repeat(64)}]}}});
  await service.request('start',payload,'codex');
  await until(()=>release);
  service.close();
  release({decision:'allow'});
  await until(()=>vault.cancelUseIntent.mock.calls.length===1);
  expect(vault.cancelUseIntent.mock.calls[0][0]).toEqual(expect.objectContaining({intent_id:'intent',interaction_id:'approval',reason_code:'operation_closed'}));
  await new Promise(resolve=>setTimeout(resolve,20));
  expect(vault.confirmBoundUseIntent).not.toHaveBeenCalled();
  expect(unchain.openboxTools.mock.calls.filter(([action])=>action==='respond')).toHaveLength(0);
});

test('closing after a Vault response was accepted attempts to cancel the still-owned intent', async () => {
  const {host,unchain,delegate}=make(); unchain.openboxFeatures=jest.fn(async()=>({tool_execution:2,vault_execution:1}));
  const vault={bindPreparedUseIntent:jest.fn(()=>({handled:true,bound:true})),registerOpenboxUseIntent:jest.fn(()=>({kind:'shell',command:'echo ok',cwd:'/authorized',secret_fields:['TOKEN']})),confirmBoundUseIntent:jest.fn(async()=>({handled:true,approved:true})),cancelUseIntent:jest.fn(()=>({status:'cancelled'}))};
  const settings={getBootstrapSnapshot:()=>({namespaces:{runtime:{workspaces:[{id:'workspace',path:'/authorized'}]}}})};
  const service=createPupuTools({host,unchain,delegate,settings,runtime:{validateWorkspaceRootPath:value=>({valid:true,resolvedPath:value})},memoryVaultService:vault,realpath:value=>value});
  const v={intent_id:'intent',interaction_id:'approval',operation_id:'broker-op',owner_chat_id:'chat',session_id:'s',attempt_id:'a',run_id:'r',call_id:'call'};
  const ownership={engine:'codex',owner_chat_id:'chat',operation_id:'run',binding_id:prepared.binding_id,session_id:'s',attempt_id:'a',run_id:'r',call_id:'call'};
  let claimed=false,accepted=false,release,hostDecision=null,projection=false;
  delegate.mockImplementation(async(action,value)=>{if(action==='respond'){hostDecision=value.decision;return {ok:true};}return {run_id:'run',thread_id:'native'};});
  host.executorRequest.mockImplementation(async (action,value)=>action==='claim'?{claim:claimed?null:(claimed=true,{claim_id:'claim',chat_id:'chat',run_id:'run',call_id:'call',binding_id:prepared.binding_id,name:'shell',arguments:{command:'echo ok',secret_env:{TOKEN:'pvh1_'+ 'a'.repeat(64)}}})}:action==='decision'?{decision:hostDecision}:action==='update'&&value.kind==='interaction'?(projection=true,{}):{});
  unchain.openboxTools.mockImplementation(async action=>{
    if(action==='prepare') return {...prepared,presentation:[],tools:[{...tool,name:'shell'}]};
    if(action==='close') return {state:'closed'};
    if(action==='respond'){accepted=true;return {call_id:'call',name:'shell',state:'running'};}
    if(accepted) return new Promise(resolve=>{release=resolve;});
    return {call_id:'call',name:'shell',state:'waiting',interaction:{id:'approval',kind:'permission',tool_name:'shell',description:'',vault_use:v,ownership,audit_arguments:{},arguments_projection:{schema:'openbox.vault-call.v1',proof_id:'pvp1_'+ 'b'.repeat(48),public_arguments:{command:'echo ok'},object_orders:[{path:[],keys:['command','secret_env']},{path:['secret_env'],keys:['TOKEN']}],references:[{path:['secret_env','TOKEN'],marker:'pvh1_'+ 'a'.repeat(64)}]}}};
  });
  await service.request('start',payload,'codex'); await until(()=>projection);
  await service.request('respond',{chat_id:'chat',run_id:'run',approval_id:'approval',decision:'allow'},'codex'); await until(()=>release);
  service.close(); release({call_id:'call',name:'shell',state:'unknown'});
  expect(vault.cancelUseIntent).toHaveBeenCalledWith(expect.objectContaining({intent_id:'intent',interaction_id:'approval'}));
});

test('MCP presentation is verified against alias and kept out of Host descriptors',async()=>{
  const {service,host,unchain,delegate}=make(); host.executorRequest.mockResolvedValue({claim:null});
  unchain.openboxFeatures=jest.fn(async()=>({tool_execution:2}));
  const name='mcp_'+require('node:crypto').createHash('sha256').update(JSON.stringify(['mcp.fixture','search'])).digest('hex').slice(0,40);
  const presentation=[{name,toolkit_id:'mcp.fixture',server_name:'Fixture',tool_name:'search'}];
  unchain.openboxTools.mockImplementation(async action=>action==='prepare'?{...prepared,tools:[{...tool,name,toolkit_id:'mcp.fixture'}],presentation}:{state:'closed'});
  const input={...payload,tool_choice:{toolkit_ids:['mcp.fixture'],workspace_ids:['workspace']}};
  const result=await service.request('start',input,'codex');
  expect(result.tool_capabilities.presentation).toEqual(presentation);
  expect(delegate.mock.calls[0][1].tool_binding.tools[0]).toEqual({name,toolkit_id:'mcp.fixture',description:tool.description,inputSchema:tool.inputSchema});
  await until(()=>unchain.openboxTools.mock.calls.some(([action])=>action==='close')); service.close();
});

test('closing during native Vault modal fences the later answer before Host decision',async()=>{
 const {host,unchain,delegate}=make();unchain.openboxFeatures=jest.fn(async()=>({tool_execution:2,vault_execution:1}));
 let release;const vault={bindPreparedUseIntent:jest.fn(()=>({handled:true,bound:true})),registerOpenboxUseIntent:jest.fn(()=>({kind:'shell',command:'echo ok',cwd:'/authorized',secret_fields:['TOKEN']})),confirmBoundUseIntent:jest.fn(()=>new Promise(r=>{release=r})),cancelUseIntent:jest.fn(()=>({status:'cancelled'}))};
 const service=createPupuTools({host,unchain,delegate,settings:{getBootstrapSnapshot:()=>({namespaces:{runtime:{workspaces:[{id:'workspace',path:'/authorized'}]}}})},runtime:{validateWorkspaceRootPath:v=>({valid:true,resolvedPath:v})},memoryVaultService:vault,realpath:v=>v});
 const v={intent_id:'intent',interaction_id:'approval',operation_id:'broker-op',owner_chat_id:'chat',session_id:'s',attempt_id:'a',run_id:'r',call_id:'call'};
 const owner={engine:'codex',owner_chat_id:'chat',operation_id:'run',binding_id:prepared.binding_id,session_id:'s',attempt_id:'a',run_id:'r',call_id:'call'};let claimed=false,presented=false;
 host.executorRequest.mockImplementation(async (action,value)=>action==='claim'?{claim:claimed?null:(claimed=true,{claim_id:'claim',chat_id:'chat',run_id:'run',call_id:'call',binding_id:prepared.binding_id,name:'shell',arguments:{command:'echo ok',secret_env:{TOKEN:'pvh1_'+ 'a'.repeat(64)}}})}:action==='decision'?{decision:null}:action==='update'&&value.kind==='interaction'?(presented=true,{}):{});
 unchain.openboxTools.mockImplementation(async action=>action==='prepare'?{...prepared,presentation:[],tools:[{...tool,name:'shell'}]}:action==='close'?{state:'closed'}:{call_id:'call',name:'shell',state:'waiting',interaction:{id:'approval',kind:'permission',tool_name:'shell',description:'',vault_use:v,ownership:owner,audit_arguments:{},arguments_projection:{schema:'openbox.vault-call.v1',proof_id:'pvp1_'+ 'b'.repeat(48),public_arguments:{command:'echo ok'},object_orders:[{path:[],keys:['command','secret_env']},{path:['secret_env'],keys:['TOKEN']}],references:[{path:['secret_env','TOKEN'],marker:'pvh1_'+ 'a'.repeat(64)}]}}});
 await service.request('start',payload,'codex');await until(()=>presented);
 const response=service.request('respond',{chat_id:'chat',run_id:'run',approval_id:'approval',decision:'allow'},'codex');await until(()=>release);
 service.close();release({handled:true,approved:true});await expect(response).rejects.toThrow();
 expect(delegate.mock.calls.filter(([action])=>action==='respond')).toHaveLength(0);expect(vault.cancelUseIntent).toHaveBeenCalledTimes(1);
});

test('unnegotiated cold capability cannot upgrade a warm tool binding', async () => {
  const { host, service, delegate } = make();
  host.pupuToolsColdResume = true;
  host.executorRequest.mockResolvedValue({ claim: null });
  await service.request('start', payload, 'codex');
  expect(delegate.mock.calls[0][1].tool_binding.schema).toBe('openbox.tools.binding.v1');
  expect(delegate.mock.calls[0][1].tool_binding).not.toHaveProperty('scope_digest');
  service.close();
});

test('lost ordinary Start acknowledgement remains fenced Unknown and never repeats Start or exposes interactions', async () => {
  const { service, host, delegate, unchain } = make();
  host.pupuToolsMultiturn = true; host.pupuToolsCancel = true;
  let pollFails = false;
  delegate.mockImplementation(async action => {
    if (action === 'start') throw new Error('ack lost');
    if (action === 'poll') { if (pollFails) throw new Error('poll lost'); return {state:'question',question:{id:'q'},approval:{id:'a'},tool_history:[{call_id:'c'}]}; }
    if (action === 'cancel') return {schema:'openbox.offline.cancel.v1',status:'cancelled',cleanup:'confirmed',effects:'unchanged'};
    return {ok:true};
  });
  await expect(service.request('start',payload,'codex')).rejects.toThrow('ack lost');
  await until(() => unchain.openboxTools.mock.calls.some(([action])=>action==='close'));
  const view = await service.request('poll',{chat_id:'chat',run_id:'run'},'codex');
  expect(view.state).toBe('unknown'); expect(view.approval).toBeNull(); expect(view.question).toBeUndefined(); expect(view.tool_history).toEqual([]);
  expect(delegate.mock.calls.filter(([action])=>action==='poll')).toEqual([['poll',{chat_id:'chat',run_id:'run'},'codex']]);
  pollFails = true; expect((await service.request('poll',{chat_id:'chat',run_id:'run'},'codex')).state).toBe('unknown');
  await expect(service.request('respond',{chat_id:'chat',run_id:'run',approval_id:'a',decision:'allow'},'codex')).rejects.toThrow();
  await expect(service.request('question_respond',{chat_id:'chat',run_id:'run',question_id:'q',answer:'yes'},'codex')).rejects.toThrow();
  await expect(service.request('start',payload,'codex')).rejects.toThrow();
  await expect(service.request('poll',{chat_id:'foreign',run_id:'run'},'codex')).rejects.toThrow();
  expect(delegate.mock.calls.filter(([action])=>action==='poll')).toHaveLength(2);
  const foreign = await service.request('cancel',{chat_id:'foreign',run_id:'run'},'codex');
  expect(foreign.status).toBe('unavailable');
  const stop = await service.request('cancel',{chat_id:'chat',run_id:'run'},'codex');
  expect(stop.status).toBe('unknown');
  expect(delegate.mock.calls.filter(([action])=>action==='cancel')).toHaveLength(1);
  expect(delegate.mock.calls.filter(([action])=>action==='start')).toHaveLength(1);
  expect(host.executorRequest).not.toHaveBeenCalled(); service.close();
});

test.each([['closed','cancelled'],['unknown','unknown'],['lost','unknown']])('v1 Stop requires a confirmed worker close: %s', async (cleanup, expected) => {
  const { service, host, delegate, unchain } = make(); host.pupuToolsCancel = true;
  let release; host.executorRequest.mockImplementation(action => action==='claim' ? new Promise(resolve => { release=resolve; }) : Promise.resolve({}));
  delegate.mockImplementation(async action => action==='cancel' ? {schema:'openbox.offline.cancel.v1',status:'cancelled',cleanup:'confirmed',effects:'unchanged'} : {run_id:'run',thread_id:'native'});
  unchain.openboxTools.mockImplementation(async action => { if (action==='prepare') return prepared; if (cleanup==='lost') throw new Error('close ack lost'); return {state:cleanup}; });
  await service.request('start',payload,'codex'); await until(()=>release);
  const stopping=service.request('cancel',{chat_id:'chat',run_id:'run'},'codex'); release({claim:null});
  const outcome=await stopping; expect(outcome.status).toBe(expected);
  expect(unchain.openboxTools.mock.calls.filter(([action])=>action==='close')).toHaveLength(1); service.close();
});


test('v1 Stop does not confirm an in-flight tool effect', async () => {
  const {service,host,unchain,delegate}=make(); host.pupuToolsCancel=true;
  let release, claimed=false;
  host.executorRequest.mockImplementation(async action => action==='claim' ? {claim:claimed ? null : (claimed=true,{claim_id:'claim',chat_id:'chat',run_id:'run',call_id:'call',binding_id:prepared.binding_id,name:'write',arguments:{}})} : {});
  delegate.mockImplementation(async action => action==='cancel' ? {schema:'openbox.offline.cancel.v1',status:'cancelled',cleanup:'confirmed',effects:'unchanged'} : {run_id:'run',thread_id:'native'});
  unchain.openboxTools.mockImplementation(async action => { if(action==='prepare') return prepared; if(action==='call') return new Promise(resolve=>{release=resolve;}); return {state:'closed'}; });
  await service.request('start',payload,'codex'); await until(()=>release);
  const stopping=service.request('cancel',{chat_id:'chat',run_id:'run'},'codex');
  release({call_id:'call',name:'write',state:'completed',result:{ok:true}});
  expect((await stopping).status).toBe('unknown');
  expect(unchain.openboxTools.mock.calls.filter(([action])=>action==='call')).toHaveLength(1); service.close();
});

test('Stop fences an allow decision returned after the local stop', async () => {
  const {service,host,unchain,delegate}=make(); host.pupuToolsCancel=true;
  let release, claimed=false;
  host.executorRequest.mockImplementation(async action => {
    if(action==='claim') return {claim:claimed?null:(claimed=true,{claim_id:'claim',chat_id:'chat',run_id:'run',call_id:'call',binding_id:prepared.binding_id,name:'write',arguments:{}})};
    if(action==='decision') return new Promise(resolve=>{release=resolve;});
    return {};
  });
  delegate.mockImplementation(async action=>action==='cancel'?{schema:'openbox.offline.cancel.v1',status:'cancelled',cleanup:'confirmed',effects:'unchanged'}:{run_id:'run',thread_id:'native'});
  unchain.openboxTools.mockImplementation(async action=>action==='prepare'?prepared:action==='close'?{state:'closed'}:{call_id:'call',name:'write',state:'waiting',interaction:{id:'approval',kind:'permission',tool_name:'write'}});
  await service.request('start',payload,'codex'); await until(()=>release);
  const stopping=service.request('cancel',{chat_id:'chat',run_id:'run'},'codex');
  release({decision:'allow'}); await stopping;
  expect(unchain.openboxTools.mock.calls.filter(([action])=>action==='respond')).toHaveLength(0); service.close();
});

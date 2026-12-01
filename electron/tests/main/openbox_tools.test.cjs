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
  const service = createPupuTools({ host, unchain, delegate, settings, runtime });
  return { host, unchain, delegate, service };
};
const until = async predicate => {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('Timed out waiting for the executor');
};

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

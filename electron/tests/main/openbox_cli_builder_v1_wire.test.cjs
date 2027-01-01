const {
  prepareCliBuilderV1Request: prepare, sendCliBuilderV1Request: send, parseCliBuilderV1Reply: parse,
} = require('../../main/services/openbox/cli_builder_v1_wire');

const original = { chat_id: '1507b8a1-b8af-4626-b4f1-417f35a5ec7d', run_id: 'a'.repeat(32) };
const thread = '6f68e4d0-f60d-4b70-b0c4-c9ecfd732aaa';
const questionId = 'b'.repeat(32);
const revision = 'c'.repeat(32);
const binding = {
  schema: 'openbox.tools.binding.v2', binding_id: 'builder-1', revision: 'd'.repeat(64),
  scope_digest: 'f'.repeat(64),
  tools: [{ name: 'read_note', toolkit_id: 'notes', description: 'Read a note', inputSchema: { type: 'object' } }],
};
const invalidRequest = 'OPENBOX_BUILDER_V1_REQUEST_INVALID';
const invalidReply = 'OPENBOX_BUILDER_V1_REPLY_INVALID';

// Fixture keys are transcribed from the producer's 10d1febe transport.rs,
// acp_sessions.rs, generic_broker.rs and question.rs, not from the consumer.
const snapshot = {
  state: 'running', text: 'Partial answer', approval: null, approval_history: [], tool_history: [],
  effective_reasoning_effort: null, no_request_sent: null, error: null, receipt: null,
  thread_id: thread, question: null, question_history: [],
};
const ask = {
  schema: 'openbox.question.v1', id: questionId, revision, session_id: thread,
  tool_call_id: null, message: 'Select a language',
  fields: [{ key: 'locale', kind: 'single', title: 'Language', description: '', required: true,
    options: [{ value: 'en', label: 'English', description: '' }], custom_for: null }],
};
const approval = { id: 'owned-approval', tool: 'read_note', arguments: { id: 'note' },
  interact_type: 'confirmation', interact_config: { title: 'Read note?' } };
const receipt = {
  schema: 'openbox.tool.receipt.v1', chat_id: original.chat_id, operation_id: original.run_id,
  call_id: 'tool-call-1', binding_id: binding.binding_id, descriptor_digest: binding.revision,
  toolkit_id: 'notes', tool_name: 'read_note', arguments_sha256: 'e'.repeat(64), result_sha256: '9'.repeat(64),
  status: 'completed', result: { text: 'read' },
};
const toolHistory = { call_id: 'tool-call-1', tool: 'read_note', arguments: {}, receipt };

test.each(['claude', 'codex'])('sends the exact v1 commands over the selected %s lease', async engine => {
  const request = jest.fn().mockImplementation(async (_action, body) => body);
  const selected = { engine, request };
  const answer = { question_id: questionId, revision, action: 'accept', answers: { locale: 'en' } };
  const approvalDecision = { approval_id: approval.id, decision: 'deny' };
  const prompt = { text: 'Read a note', model_id: 'small-model', reasoning_effort: 'low', tool_binding: binding };
  for (const [action, input, expected] of [
    ['start', prompt, { ...original, ...prompt }],
    ['poll', {}, original],
    ['respond', approvalDecision, { ...original, ...approvalDecision }],
    ['question_respond', answer, { ...original, ...answer }],
    ['cancel', {}, original],
  ]) {
    const prepared = prepare(action, original, input);
    expect(prepared).toEqual({ action, body: expected });
    await expect(send(selected, engine, prepared)).resolves.toEqual(expected);
    expect(request).toHaveBeenLastCalledWith(action, expected);
  }
  expect(request).toHaveBeenCalledTimes(5);
});

test('takes an immutable snapshot of trusted nested request fields', () => {
  const tool_binding = JSON.parse(JSON.stringify(binding));
  const command = prepare('start', original, { text: 'Read note', tool_binding });
  tool_binding.tools[0].inputSchema.type = 'array';
  expect(command.body.tool_binding.tools[0].inputSchema.type).toBe('object');
  expect(Object.isFrozen(command.body.tool_binding.tools[0].inputSchema)).toBe(true);
});

test.each([
  ['unlisted runtime action', 'runtime', {}],
  ['normal poll with extra fields', 'poll', { revision }],
  ['start field injection', 'start', { text: 'hello', chat_id: 'foreign' }],
  ['renderer-only fields', 'start', { text: 'hello', tool_choice: {} }],
  ['effort without a model', 'start', { text: 'hello', reasoning_effort: 'high' }],
  ['prompt over producer UTF-8 bound', 'start', { text: '界'.repeat(1400) }],
  ['unrecognized binding field', 'start', { text: 'hello', tool_binding: { ...binding, extra: true } }],
  ['incomplete scoped binding', 'start', { text: 'hello', tool_binding: { ...binding, scope_digest: null } }],
  ['question for permission route', 'respond', { approval_id: 'approval', decision: 'accept' }],
  ['permission for question route', 'question_respond', { approval_id: 'approval', decision: 'allow' }],
  ['wrong question version', 'question_respond', { question_id: questionId, revision: 'wrong', action: 'accept', answers: {} }],
  ['attached answers on decline', 'question_respond', { question_id: questionId, revision, action: 'decline', answers: { a: 'b' } }],
  ['undefined omitted on JSON serialization', 'start', { text: 'hello', model_id: undefined }],
])('rejects %s before constructing a wire request', (_label, action, input) => {
  expect(() => prepare(action, original, input)).toThrow(invalidRequest);
});

test('rejects hyphenated, malformed or changed original identities and unprepared bindings', async () => {
  const request = jest.fn();
  const selected = { engine: 'claude', request };
  for (const run_id of ['4a39ba12-1911-4afc-9d30-b41ec46a99c1', original.run_id + '\n', 'A'.repeat(32)]) {
    expect(() => prepare('start', { ...original, run_id }, { text: 'Read note' })).toThrow(invalidRequest);
  }
  const prepared = prepare('poll', original);
  await expect(send(selected, 'codex', prepared)).rejects.toThrow(invalidRequest);
  await expect(send(selected, 'claude', { ...prepared })).rejects.toThrow(invalidRequest);
  expect(request).not.toHaveBeenCalled();
});

test('one transport failure remains one attempt and retains the original error', async () => {
  const lostReply = new Error('lost reply');
  const request = jest.fn().mockRejectedValue(lostReply);
  await expect(send({ engine: 'codex', request }, 'codex', prepare('start', original, { text: 'Test' })))
    .rejects.toBe(lostReply);
  expect(request).toHaveBeenCalledTimes(1);
});

test('only an exact Start acceptance for the original RID provides the SID', () => {
  const ack = { run_id: original.run_id, thread_id: thread, effective_reasoning_effort: 'low' };
  expect(parse('start', ack, original)).toEqual({ sid: thread, effective_reasoning_effort: 'low' });
  expect(() => parse('start', { ...ack, run_id: '2'.repeat(32) }, original)).toThrow(invalidReply);
  expect(() => parse('start', { ...ack, chat_id: original.chat_id }, original)).toThrow(invalidReply);
  expect(() => parse('start', { ...ack, thread_id: 'not-native' }, original)).toThrow(invalidReply);
});

test('validates independent permission and question acknowledgments', () => {
  expect(parse('respond', { ok: true }, original)).toEqual({ ok: true });
  expect(parse('question_respond', { ok: true, replayed: true }, original)).toEqual({ ok: true, replayed: true });
  expect(() => parse('respond', { ok: true, replayed: false }, original)).toThrow(invalidReply);
  expect(() => parse('question_respond', { ok: true }, original)).toThrow(invalidReply);
});

test('cancel keeps cleanup and effect evidence separate without projecting completion', () => {
  const reply = { schema: 'openbox.offline.cancel.v1', status: 'unknown', cleanup: 'unconfirmed', effects: 'unknown' };
  expect(parse('cancel', reply, original)).toEqual(reply);
  expect(parse('cancel', { ...reply, status: 'cancelled', cleanup: 'confirmed' }, original)).toEqual({
    ...reply, status: 'cancelled', cleanup: 'confirmed',
  });
  expect(() => parse('cancel', { ...reply, cleanup: 'confirmed' }, original)).toThrow(invalidReply);
  expect(() => parse('cancel', { ...reply, status: ['unknown'] }, original)).toThrow(invalidReply);
  expect(() => parse('cancel', { ...reply, schema: 'openbox.offline.cancel.v2' }, original)).toThrow(invalidReply);
});

test('normalizes poll with independent question, permission and tool-result shapes', () => {
  const question = parse('poll', { ...snapshot, state: 'question', question: ask }, original);
  expect(question).toEqual({ sid: thread, state: 'question', text: 'Partial answer',
    pending: { kind: 'question', id: questionId, revision, question: ask }, reason: null,
    receipts: [], no_request_sent: false });
  expect(parse('poll', { ...snapshot, state: 'approval', approval }, original).pending)
    .toEqual({ kind: 'permission', ...approval });
  expect(parse('poll', { ...snapshot, state: 'completed', tool_history: [toolHistory] }, original).receipts)
    .toEqual([{ call_id: receipt.call_id, tool: receipt.tool_name, status: receipt.status,
      result: receipt.result, result_sha256: receipt.result_sha256 }]);
});

test.each([
  ['poll extension', { ...snapshot, schema: 'new' }],
  ['question from another SID', { ...snapshot, state: 'question', question: { ...ask, session_id: 'foreign' } }],
  ['unsupported question schema', { ...snapshot, state: 'question', question: { ...ask, schema: 'openbox.question.v2' } }],
  ['malformed question option', { ...snapshot, state: 'question', question: { ...ask, fields: [{ ...ask.fields[0], options: [] }] } }],
  ['simultaneous inconsistent pending kinds', { ...snapshot, state: 'question', question: ask, approval }],
  ['unsupported approval shape', { ...snapshot, state: 'approval', approval: { ...approval, extra: true } }],
  ['foreign tool receipt', { ...snapshot, tool_history: [{ ...toolHistory, receipt: { ...receipt, chat_id: 'foreign' } }] }],
  ['mismatched receipt RID', { ...snapshot, tool_history: [{ ...toolHistory, receipt: { ...receipt, operation_id: '2'.repeat(32) } }] }],
  ['duplicate receipt call', { ...snapshot, tool_history: [toolHistory, toolHistory] }],
  ['unknown with predispatch claim', { ...snapshot, state: 'unknown', no_request_sent: true }],
])('refuses %s at the strict consumer', (_label, reply) => {
  expect(() => parse('poll', reply, original)).toThrow(invalidReply);
});

test('structured reasons avoid exposing a raw upstream failure', () => {
  const failure = parse('poll', { ...snapshot, state: 'unknown', error: 'private native path' }, original);
  expect(failure.reason).toBe('OPENBOX_HOST_RUN_UNKNOWN');
  expect(failure).not.toHaveProperty('error');
  const undespatched = parse('poll', { ...snapshot, state: 'failed', no_request_sent: true, error: 'OPENBOX_IMAGE_UNSUPPORTED' }, original);
  expect(undespatched.reason).toBe('OPENBOX_IMAGE_UNSUPPORTED');
  expect(undespatched.no_request_sent).toBe(true);
});


test.each(['confirmed','unconfirmed'])('accepts producer already-terminal cleanup %s without inventing effect certainty', cleanup => {
 const receipt={schema:'openbox.offline.cancel.v1',status:'already_terminal',cleanup,effects:'unknown'};
 expect(parse('cancel',receipt,original)).toEqual(receipt);
 expect(()=>parse('cancel',{...receipt,effects:'unchanged'},original)).toThrow(invalidReply);
});

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCliBuilderRunLedger } = require('../../main/services/openbox/cli_builder_run_ledger');
const { createCliBuilderRunService } = require('../../main/services/openbox/cli_builder_run_service');

const nativeSid = '6f68e4d0-f60d-4b70-b0c4-c9ecfd732aaa';
const qid = 'b'.repeat(32);
const qrev = 'c'.repeat(32);
const shape = (value, keys) => expect(Object.keys(value).sort()).toEqual(keys.sort());
const ids = ({ chat_id, run_id }) => ({ chat_id, run_id });
const question = { schema: 'openbox.question.v1', id: qid, revision: qrev, session_id: nativeSid,
  tool_call_id: null, message: 'Choose a label', fields: [{ key: 'label', kind: 'text', title: 'Label',
    description: '', required: true, options: [], custom_for: null }] };
const approval = { id: 'approve-read', tool: 'read_note', arguments: { private: 'internal' },
  interact_type: 'confirmation', interact_config: { title: 'Read a note?' } };
const answer = { question_id: qid, revision: qrev, action: 'accept', answers: { label: 'example' } };
const approve = { approval_id: approval.id, decision: 'allow' };
const cancelReply = (status, cleanup, effects) => ({ schema: 'openbox.offline.cancel.v1', status, cleanup, effects });
const first = { request_id: 'request-one', revision_digest: '1'.repeat(64), policy_digest: '2'.repeat(64),
  bundle_digest: '3'.repeat(64), scope_digest: '4'.repeat(64) };
const second = { ...first, request_id: 'request-two' };
const toolBinding = { schema: 'openbox.tools.binding.v2', binding_id: 'binding', revision: '4'.repeat(64),
  scope_digest: first.scope_digest, tools: [{ name: 'read_note', toolkit_id: 'notes', description: 'Read a note',
    inputSchema: { type: 'object' } }] };
const prompt = { text: 'Fixture task', tool_binding: toolBinding };

let profile;
beforeEach(() => { profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pupu-builder-coordinator-')); });
afterEach(() => fs.rmSync(profile, { recursive: true, force: true }));

function defer() {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
}

// Independent producer examples of the source-pinned v1/H4 replies.
function harness(engine = 'codex') {
  const session = { session_id: 'builder-session', resource_id: 'fixture-agent', engine, actor_digest: 'a'.repeat(64) };
  const runs = new Map();
  const ledger = createCliBuilderRunLedger(profile);
  const runtimeComponent = { role: 'runtime', name: 'node', version: '24.18.0', sha256: '4'.repeat(64),
    launch: 'host_spawned' };
  const adapter = { role: 'adapter', name: engine === 'claude' ? '@agentclientprotocol/claude-agent-acp'
    : '@agentclientprotocol/codex-acp', version: engine === 'claude' ? '0.113.0' : '2.12.1',
  sha256: '5'.repeat(64), launch: 'host_spawned' };
  const cli = { role: 'cli', name: engine, version: engine === 'claude' ? null : '0.172.0',
    sha256: '6'.repeat(64), launch: 'pinned_path_for_adapter' };
  const helper = { role: 'helper', name: 'codex-code-mode-host', version: '0.172.0', sha256: '7'.repeat(64),
    launch: 'sandbox_allowed_not_observed' };
  const identity = { status: 'verified', verified_at_unix_ms: 42,
    host: { sha256: '9'.repeat(64), contract: 'openbox.offline.capabilities.v1' },
    engine, components: engine === 'claude' ? [adapter, cli] : [runtimeComponent, adapter, cli, helper],
    protocol: { acp: 1 }, agent: { name: adapter.name, version: adapter.version },
    effective: { mode: engine === 'codex' ? 'read-only' : 'default', model: 'test-model', reasoning_effort: null },
    capabilities: { pupu_tools_multiturn: true, pupu_tools_cancel: 1, pupu_tools_cold_resume: 0, question: engine === 'claude' } };
  const env = { unsafe: false, lostAck: false, noPoll: false, noH4: false, mismatch: false, decisionLost: false,
    terminal: false, badClosure: false, startup: null, slowStartAck: null, slowCancel: null, slowPoll: null, initial: 'running',
    hiddenH4Record: false, extraH4Field: false, refuseH4Http: false, effectiveMode: undefined,
    dispatchNotStarted: false,
    stopReply: cancelReply('cancelled', 'confirmed', 'unchanged') };
  const snapshot = (chat_id, run_id) => {
    const row = runs.get(run_id);
    if (!row || row.chat_id !== chat_id) throw new Error('unknown run');
    const state = row.state;
    const tool_history = row.receipt ? [{ call_id: 'effect-1', tool: approval.tool, arguments: { private: 'tool' },
      receipt: { schema: 'openbox.tool.receipt.v1', chat_id, operation_id: run_id, call_id: 'effect-1',
        binding_id: 'binding', descriptor_digest: '4'.repeat(64), toolkit_id: 'notes', tool_name: approval.tool,
        arguments_sha256: 'e'.repeat(64), result_sha256: 'd'.repeat(64), status: 'completed',
        result: { private: 'tool-result' } } }] : [];
    return { state, text: state === 'completed' ? 'done' : 'working', approval: state === 'approval' ? approval : null,
      approval_history: [], tool_history, effective_reasoning_effort: null, no_request_sent: null, error: null,
      receipt: null, thread_id: row.sid, question: state === 'question' ? question : null, question_history: [] };
  };
  const lease = {
    engine,
    allowsBuilderStart: jest.fn(async () => {
      if (env.startup) await env.startup.promise;
      return !env.unsafe;
    }),
    readQuestionCapabilities: jest.fn(async () => ({ schema: 'openbox.offline.question-capabilities.v1', supported: true })),
    matchesRuntime: jest.fn(actual => actual.host.sha256 === identity.host.sha256 && !env.badClosure),
    readRuntime: jest.fn(async request => {
      if (!Object.keys(request).every(key => ['schema', 'chat_id', 'run_id'].includes(key))) {
        throw Object.assign(new Error('invalid control JSON'), { status: 422 });
      }
      shape(request, ['schema', 'chat_id', 'run_id']);
      expect(request.schema).toBe('openbox.offline.runtime-request.v1');
      if (env.refuseH4Http) throw Object.assign(new Error('invalid control JSON'), { status: 422 });
      if (env.noH4) throw new Error('disconnected');
      const result = { schema: 'openbox.offline.runtime.v1', ...ids(request), record: 'not_found' };
      if (env.mismatch) result.run_id = '0'.repeat(32);
      if (env.cleanupUnconfirmed) result.process = { cleanup: 'unconfirmed' };
      if (env.refused) return { ...result, record: 'found',
        identity: { status: 'refused', engine, code: 'OPENBOX_RUNTIME_IDENTITY_MISMATCH',
          checked_at_unix_ms: 42, mismatched_roles: ['cli'] }, dispatch: { status: 'none' } };
      if (env.hiddenH4Record || !runs.has(request.run_id)) return result;
      const status = env.dispatchNotStarted ? 'none'
        : ['completed', 'failed'].includes(runs.get(request.run_id).state) ? 'observed' : 'unknown';
      return { ...result, record: 'found',
        identity: env.effectiveMode === undefined ? identity : { ...identity,
          effective: env.effectiveMode === null ? null : { ...identity.effective, mode: env.effectiveMode } },
        dispatch: status === 'observed' ? { status, observed_at_unix_ms: 43 } : { status },
        ...(env.extraH4Field ? { extra: true } : {}) };
    }),
    request: jest.fn(async (action, body) => {
      const { chat_id, run_id } = body;
      expect(run_id).toMatch(/^[0-9a-f]{32}$/);
      expect(chat_id).toBe(ledger.openSession(session).chat_id);
      if (action === 'start') {
        shape(body, ['chat_id', 'run_id', 'text', 'tool_binding']);
        expect(body.tool_binding).toStrictEqual(toolBinding);
        expect(ledger.queryRun({ ...session, chat_id, run_id }).dispatch_fenced).toBe(true);
        if (env.refused) throw new Error('refused');
        expect(runs.has(run_id)).toBe(false);
        runs.set(run_id, { chat_id, sid: nativeSid, state: env.terminal ? 'completed' : env.initial });
        if (env.slowStartAck) await env.slowStartAck.promise;
        if (env.lostAck) throw new Error('lost reply');
        return { run_id, thread_id: nativeSid, effective_reasoning_effort: null };
      }
      if (action === 'poll') {
        shape(body, ['chat_id', 'run_id']);
        if (env.noPoll) throw new Error('disconnected');
        const observed = snapshot(chat_id, run_id);
        if (env.slowPoll) await env.slowPoll.promise;
        return observed;
      }
      if (action === 'question_respond') {
        expect(body).toStrictEqual({ chat_id, run_id, ...answer });
        runs.get(run_id).state = 'approval';
        return { ok: true, replayed: false };
      }
      if (action === 'respond') {
        shape(body, ['chat_id', 'run_id', 'approval_id', 'decision']);
        expect(body.approval_id).toBe(approval.id);
        if (env.decisionLost) throw new Error('lost decision reply');
        runs.get(run_id).state = 'completed';
        runs.get(run_id).receipt = body.decision === 'allow';
        return { ok: true };
      }
      expect(action).toBe('cancel');
      shape(body, ['chat_id', 'run_id']);
      if (env.slowCancel) await env.slowCancel.promise;
      return env.stopReply;
    }),
  };
  const selectVerifiedHost = jest.fn(async () => lease);
  const service = createCliBuilderRunService({ ledger, selectVerifiedHost });
  const start = (turn = first, input = prompt) => service.start(session, turn, input);
  const callCount = action => lease.request.mock.calls.filter(call => call[0] === action).length;
  return { ledger, session, service, runs, start, lease, env, selectVerifiedHost, callCount };
}

test.each(['codex', 'claude'])('runs two explicit %s turns with one native SID, typed interactions and separate receipts', async engine => {
  const h = harness(engine);
  h.env.initial = engine === 'claude' ? 'question' : 'approval';
  const first = h.start();
  if (engine === 'claude') {
    expect(await first.settled).toMatchObject({ status: 'waiting', pending: { kind: 'human_input', id: qid, revision: qrev } });
    await expect(h.service.respond(first.key, 'respond', { ...approve, approval_id: qid }))
      .rejects.toMatchObject({ code: 'OPENBOX_BUILDER_INTERACTION_STALE' });
    expect(h.callCount('respond')).toBe(0);
    expect(await h.service.respond(first.key, 'question_respond', answer))
      .toMatchObject({ status: 'waiting', pending: { kind: 'tool_approval', id: approval.id } });
    await expect(h.service.respond(first.key, 'question_respond', answer)).rejects.toThrow('INTERACTION_STALE');
    expect(h.callCount('question_respond')).toBe(1);
  } else {
    expect(await first.settled).toMatchObject({ status: 'waiting', pending: { kind: 'tool_approval', id: approval.id } });
    expect(h.lease.readQuestionCapabilities).not.toHaveBeenCalled();
  }
  const result = await h.service.respond(first.key, 'respond', approve);
  expect(result).toMatchObject({ status: 'completed', pending: null, output: { message: 'done' },
    receipts: [{ call_id: 'effect-1', tool: approval.tool, status: 'completed', result_sha256: 'd'.repeat(64) }] });
  expect(JSON.stringify(result)).not.toMatch(/internal|tool-result/);
  h.env.initial = 'approval';
  const next = h.start(second);
  expect(next.key.chat_id).toBe(first.key.chat_id);
  expect(next.key.run_id).not.toBe(first.key.run_id);
  await expect(next.settled).resolves.toMatchObject({ status: 'waiting' });
  await expect(h.service.respond(next.key, 'respond', { ...approve, decision: 'deny' }))
    .resolves.toMatchObject({ status: 'completed', receipts: [] });
  expect(h.ledger.queryRun(first.key).sid).toBe(h.ledger.queryRun(next.key).sid);
  expect(h.callCount('start')).toBe(2);
  expect(h.callCount('respond')).toBe(2);
});

test('lost ACK, offline read and fresh service reconcile original IDs without new interaction authority', async () => {
  const h = harness('claude');
  h.env.lostAck = true;
  h.env.noPoll = true;
  h.env.noH4 = true;
  h.env.initial = 'question';
  const original = h.start();
  await expect(original.settled).resolves.toMatchObject({ status: 'outcome_unknown', pending: null });
  const reopened = createCliBuilderRunService({
    ledger: createCliBuilderRunLedger(profile), selectVerifiedHost: h.selectVerifiedHost,
  });
  const duplicate = reopened.start(h.session, first, prompt);
  expect(duplicate.key).toEqual(original.key);
  await expect(duplicate.settled).resolves.toMatchObject({ status: 'outcome_unknown' });
  expect(() => reopened.start(h.session, first, { ...prompt, text: 'another intent' })).toThrow('RUN_CONFLICT');
  expect(() => reopened.start(h.session, second, prompt)).toThrow('RUN_CONFLICT');
  await expect(reopened.poll({ ...original.key, actor_digest: '0'.repeat(64) })).rejects.toThrow('RUN_CONFLICT');
  h.env.noPoll = false;
  h.env.noH4 = false;
  const projection = await reopened.poll(original.key);
  expect(projection).toMatchObject({ status: 'outcome_unknown', pending: null });
  await expect(reopened.respond(original.key, 'question_respond', answer)).rejects.toThrow('INTERACTION_STALE');
  h.runs.get(original.key.run_id).state = 'completed';
  await expect(reopened.poll(original.key)).resolves.toMatchObject({ status: 'completed' });
  expect(h.callCount('start')).toBe(1);
  expect(h.callCount('question_respond')).toBe(0);
  for (const [, body] of h.lease.request.mock.calls) expect(ids(body)).toEqual(ids(original.key));
  for (const [body] of h.lease.readRuntime.mock.calls) expect(ids(body)).toEqual(ids(original.key));
});

test('O7: H4 not_found after a persisted dispatch fence permits only original-RID readback', async () => {
  const h = harness();
  h.env.hiddenH4Record = true;
  h.env.terminal = true;
  const original = h.start();
  await expect(original.settled).resolves.toMatchObject({ status: 'outcome_unknown' });
  expect(h.ledger.queryRun(original.key)).toMatchObject({ state: 'unknown', dispatch_fenced: true });
  const reopened = createCliBuilderRunService({ ledger: createCliBuilderRunLedger(profile), selectVerifiedHost: h.selectVerifiedHost });
  expect(reopened.start(h.session, first, prompt).key).toEqual(original.key);
  await expect(reopened.poll(original.key)).resolves.toMatchObject({ status: 'outcome_unknown' });
  expect(() => reopened.start(h.session, second, prompt)).toThrow('RUN_CONFLICT');
  h.env.hiddenH4Record = false;
  await expect(reopened.poll(original.key)).resolves.toMatchObject({ status: 'completed' });
  expect(h.callCount('start')).toBe(1);
  for (const [, body] of h.lease.request.mock.calls) expect(ids(body)).toEqual(ids(original.key));
  for (const [body] of h.lease.readRuntime.mock.calls) expect(ids(body)).toEqual(ids(original.key));
});

test('O8: a fixture 422 or an extra H4 response field leaves the original run inconclusive', async () => {
  const h = harness();
  h.env.terminal = true;
  h.env.extraH4Field = true;
  const original = h.start();
  await expect(original.settled).resolves.toMatchObject({ status: 'outcome_unknown', output: null });
  await expect(h.lease.readRuntime({ schema: 'openbox.offline.runtime-request.v1', ...ids(original.key), extra: 1 }))
    .rejects.toMatchObject({ status: 422 });
  h.env.extraH4Field = false;
  h.env.refuseH4Http = true;
  await expect(h.service.poll(original.key)).resolves.toMatchObject({ status: 'outcome_unknown', output: null });
  h.env.refuseH4Http = false;
  h.env.effectiveMode = null;
  await expect(h.service.poll(original.key)).resolves.toMatchObject({ status: 'outcome_unknown', output: null });
  h.env.effectiveMode = 'default';
  await expect(h.service.poll(original.key)).resolves.toMatchObject({ status: 'outcome_unknown', output: null });
  h.env.effectiveMode = undefined;
  await expect(h.service.poll(original.key)).resolves.toMatchObject({ status: 'completed' });
  expect(h.callCount('start')).toBe(1);
});

test.each([
  ['not_found', 'outcome_unknown', 'unconfirmed', 'unknown'],
  ['refused', 'unavailable', 'refused', 'none'],
])('retains %s cleanup doubt by original RID across Main restart and sparse H4', async (kind, status, identity, dispatch) => {
  const h = harness();
  h.env.cleanupUnconfirmed = true;
  h.env.hiddenH4Record = kind === 'not_found';
  h.env.refused = kind === 'refused';
  const original = h.start();
  const evidence = { identity, dispatch, cleanup: 'unconfirmed' };
  const initial = { status, action: 'refresh', runtime_evidence: evidence, pending: null };
  if (kind === 'refused') initial.reason = 'OPENBOX_RUNTIME_IDENTITY_MISMATCH';
  await expect(original.settled).resolves.toMatchObject(initial);
  const reopened = createCliBuilderRunService({ ledger: createCliBuilderRunLedger(profile), selectVerifiedHost: h.selectVerifiedHost });
  expect(reopened.read(original.key)).toMatchObject(initial);
  h.env.cleanupUnconfirmed = false;
  const duplicate = reopened.start(h.session, first, prompt);
  expect(duplicate.key).toEqual(original.key);
  await expect(duplicate.settled).resolves.toMatchObject(initial);
  expect(() => reopened.start(h.session, second, prompt)).toThrow('RUN_CONFLICT');
  h.env.noH4 = true;
  await expect(reopened.poll(original.key)).resolves.toMatchObject(initial);
  expect(h.callCount('start')).toBe(1);
  for (const [, body] of h.lease.request.mock.calls) expect(ids(body)).toEqual(ids(original.key));
  for (const [body] of h.lease.readRuntime.mock.calls) expect(ids(body)).toEqual(ids(original.key));
});

test('an omitted marker and Stop without confirmed exit preserve H4 cleanup doubt', async () => {
  const h = harness();
  h.env.initial = 'approval';
  h.env.hiddenH4Record = true;
  h.env.cleanupUnconfirmed = true;
  const original = h.start();
  await expect(original.settled).resolves.toMatchObject({
    pending: null, runtime_evidence: { identity: 'unconfirmed', dispatch: 'unknown', cleanup: 'unconfirmed' },
  });
  expect(h.ledger.queryRun(original.key).sid).toBeNull();
  await expect(h.service.respond(original.key, 'respond', approve)).rejects.toThrow('INTERACTION_STALE');
  h.env.hiddenH4Record = false;
  h.env.cleanupUnconfirmed = false;
  h.env.stopReply = cancelReply('cancelled', 'not_applicable', 'unchanged');
  await expect(h.service.stop(original.key)).resolves.toMatchObject({
    status: 'outcome_unknown', stop_cleanup: 'unconfirmed', runtime_evidence: { cleanup: 'unconfirmed' },
  });
  h.env.stopReply = cancelReply('cancelled', 'confirmed', 'unchanged');
  const final = await h.service.stop(original.key);
  expect(final).toMatchObject({ status: 'cancelled', stop_cleanup: 'not_required' });
  expect(final).not.toHaveProperty('runtime_evidence');
  expect(createCliBuilderRunLedger(profile).queryRun(original.key).state).toBe('not_dispatched');
  expect(h.callCount('start')).toBe(1);
  expect(h.callCount('cancel')).toBe(2);
});

test.each([
  ['not_found', 'outcome_unknown', 'unconfirmed', 'unknown'],
  ['refused', 'unavailable', 'refused', 'none'],
])('Stop first after Main restart keeps %s H4 ownership without sending Cancel', async (kind, status, identity, dispatch) => {
  const h = harness();
  h.env.noH4 = true;
  const original = h.start();
  await expect(original.settled).resolves.toMatchObject({ status: 'outcome_unknown' });
  const reopened = createCliBuilderRunService({ ledger: createCliBuilderRunLedger(profile), selectVerifiedHost: h.selectVerifiedHost });
  h.env.noH4 = false;
  h.env.cleanupUnconfirmed = true;
  h.env.hiddenH4Record = kind === 'not_found';
  h.env.refused = kind === 'refused';
  const expected = { status, pending: null, runtime_evidence: { identity, dispatch, cleanup: 'unconfirmed' } };
  await expect(reopened.stop(original.key)).resolves.toMatchObject(expected);
  expect(reopened.read(original.key)).toMatchObject(expected);
  expect(h.callCount('cancel')).toBe(0);
  expect(h.callCount('start')).toBe(1);
});

test('a contradictory late refusal does not assert no dispatch for an already admitted SID', async () => {
  const h = harness();
  const original = h.start();
  await expect(original.settled).resolves.toMatchObject({ status: 'running' });
  expect(h.ledger.queryRun(original.key).sid).toBe(nativeSid);
  h.env.refused = true;
  h.env.cleanupUnconfirmed = true;
  const result = await h.service.poll(original.key);
  expect(result).toMatchObject({ status: 'outcome_unknown', pending: null });
  expect(result).not.toHaveProperty('runtime_evidence');
  expect(h.callCount('start')).toBe(1);
});

test('a temporary missing H4 before Start ACK preserves only the existing live lease for a later question', async () => {
  const h = harness('claude');
  h.env.initial = 'question';
  h.env.slowStartAck = defer();
  h.env.hiddenH4Record = true;
  const run = h.start();
  await new Promise(resolve => setImmediate(resolve));
  await expect(h.service.poll(run.key)).resolves.toMatchObject({ status: 'outcome_unknown', pending: null });
  h.env.hiddenH4Record = false;
  h.env.dispatchNotStarted = true;
  h.env.slowStartAck.resolve();
  await expect(run.settled).resolves.toMatchObject({ status: 'starting', pending: null });
  h.env.dispatchNotStarted = false;
  await expect(h.service.poll(run.key)).resolves.toMatchObject({ status: 'waiting', pending: { kind: 'human_input', id: qid } });
  await expect(h.service.respond(run.key, 'question_respond', answer))
    .resolves.toMatchObject({ status: 'waiting', pending: { kind: 'tool_approval', id: approval.id } });
  expect(h.callCount('start')).toBe(1);
  expect(h.callCount('question_respond')).toBe(1);
});

test('the generic Builder lane rejects a missing or foreign tool scope before selecting a Host', () => {
  const h = harness();
  expect(() => h.start(first, { text: 'no scoped broker' })).toThrow('BUILDER_SCOPE_MISMATCH');
  expect(() => h.start(first, { ...prompt, tool_binding: { ...toolBinding, scope_digest: '7'.repeat(64) } }))
    .toThrow('BUILDER_SCOPE_MISMATCH');
  expect(h.selectVerifiedHost).not.toHaveBeenCalled();
  expect(h.lease.request).not.toHaveBeenCalled();
});

test('Claude question capability and Host preflight both reject before the durable fence', async () => {
  const h = harness('claude');
  h.lease.readQuestionCapabilities.mockResolvedValueOnce({ schema: 'openbox.offline.question-capabilities.v2', supported: true });
  const badQuestionCapability = h.start();
  await expect(badQuestionCapability.settled)
    .resolves.toMatchObject({ status: 'unavailable', reason: 'OPENBOX_QUESTION_UNAVAILABLE' });
  h.env.unsafe = true;
  const badHost = h.start(second);
  await expect(badHost.settled).resolves.toMatchObject({ status: 'unavailable' });
  expect(h.ledger.queryRun(badQuestionCapability.key).dispatch_fenced).toBe(false);
  expect(h.ledger.queryRun(badHost.key).dispatch_fenced).toBe(false);
  expect(h.lease.request).not.toHaveBeenCalled();
  expect(h.lease.readRuntime).not.toHaveBeenCalled();
});

test('Stop during admission fences the original reservation without dispatching or contacting Cancel', async () => {
  const h = harness();
  h.env.startup = defer();
  const attempt = h.start();
  expect(h.start().key).toEqual(attempt.key);
  expect(h.service.read(attempt.key).status).toBe('starting');
  await expect(h.service.stop(attempt.key)).resolves.toMatchObject({ status: 'cancelled', stop_cleanup: 'not_required' });
  h.env.startup.resolve();
  await expect(attempt.settled).resolves.toMatchObject({ status: 'cancelled' });
  expect(h.lease.request).not.toHaveBeenCalled();
});

test('Stop suppresses a pending approval and rejects a stale Poll without losing the cleanup verdict', async () => {
  const h = harness();
  h.env.initial = 'approval';
  const attempt = h.start();
  await attempt.settled;
  h.env.slowPoll = defer();
  h.env.slowCancel = defer();
  const oldPoll = h.service.poll(attempt.key);
  const stop = h.service.stop(attempt.key);
  expect(h.service.read(attempt.key)).toMatchObject({ status: 'stopping', pending: null, stop_cleanup: 'unconfirmed' });
  await expect(h.service.respond(attempt.key, 'respond', approve)).rejects.toThrow('INTERACTION_STALE');
  h.env.slowCancel.resolve();
  await expect(stop).resolves.toMatchObject({ status: 'cancelled', stop_cleanup: 'confirmed' });
  h.env.slowPoll.resolve();
  await expect(oldPoll).resolves.toMatchObject({ status: 'cancelled', pending: null, stop_cleanup: 'confirmed' });
  expect(h.callCount('cancel')).toBe(1);
  expect(h.callCount('respond')).toBe(0);
});

test('unconfirmed Stop is Unknown and cannot be turned into another prompt or approval', async () => {
  const h = harness();
  h.env.initial = 'approval';
  h.env.stopReply = cancelReply('unknown', 'unconfirmed', 'unknown');
  const attempt = h.start();
  await attempt.settled;
  await expect(h.service.stop(attempt.key)).resolves.toMatchObject({
    status: 'outcome_unknown', pending: null, stop_cleanup: 'unconfirmed',
  });
  expect(h.ledger.queryRun(attempt.key).state).toBe('stop_requested');
  expect(() => h.start(second)).toThrow('RUN_CONFLICT');
  expect(h.callCount('start')).toBe(1);
  await expect(h.service.respond(attempt.key, 'respond', approve)).rejects.toThrow('INTERACTION_STALE');
});

test.each([
  ['confirmed', 'unchanged', 'not_required', 'not_dispatched'],
  ['not_applicable', 'unchanged', 'not_required', 'not_dispatched'],
])('Stop with %s cleanup can settle before any Start acknowledgement', async (cleanup, effects, expected, state) => {
  const h = harness();
  h.env.slowStartAck = defer();
  h.env.stopReply = cancelReply('cancelled', cleanup, effects);
  const attempt = h.start();
  await new Promise(resolve => setImmediate(resolve));
  expect(h.callCount('start')).toBe(1);
  expect(h.ledger.queryRun(attempt.key)).toMatchObject({ state: 'dispatched', sid: null });
  expect(h.service.read(attempt.key)).toMatchObject({ status: 'starting' });
  await expect(h.service.stop(attempt.key)).resolves.toMatchObject({ status: 'cancelled', stop_cleanup: expected });
  h.env.slowStartAck.resolve();
  await expect(attempt.settled).resolves.toMatchObject({ status: 'cancelled', stop_cleanup: expected });
  expect(h.ledger.queryRun(attempt.key)).toMatchObject({ state, sid: null });
  expect(h.callCount('cancel')).toBe(1);
  expect(h.callCount('start')).toBe(1);
});

test('after Main restart, explicit Stop first proves the existing scoped Host record', async () => {
  const h = harness();
  const run = h.start();
  await run.settled;
  const reopened = createCliBuilderRunService({
    ledger: createCliBuilderRunLedger(profile), selectVerifiedHost: h.selectVerifiedHost,
  });
  h.env.mismatch = true;
  await expect(reopened.stop(run.key)).resolves.toMatchObject({ status: 'outcome_unknown' });
  expect(h.callCount('cancel')).toBe(0);
  h.env.mismatch = false;
  await expect(reopened.stop(run.key)).resolves.toMatchObject({ status: 'cancelled', stop_cleanup: 'confirmed' });
  expect(h.callCount('cancel')).toBe(1);
});

test('a dormant reservation left by Main restart cannot be sent as Start', async () => {
  const h = harness();
  const original = h.start();
  const secondSession = { ...h.session, session_id: 'dormant-session' };
  const ledger2 = createCliBuilderRunLedger(profile);
  const { intent_digest, request_id, revision_digest, policy_digest, bundle_digest, scope_digest } = h.ledger.queryRun(original.key);
  ledger2.openSession(secondSession);
  const reserved = ledger2.reserveTurn(secondSession, { request_id, intent_digest, revision_digest, policy_digest, bundle_digest, scope_digest });
  const reopened = createCliBuilderRunService({
    ledger: createCliBuilderRunLedger(profile), selectVerifiedHost: h.selectVerifiedHost,
  });
  const duplicate = reopened.start(secondSession, first, prompt);
  expect(duplicate.key.run_id).toBe(reserved.run_id);
  await expect(duplicate.settled).resolves.toMatchObject({ status: 'cancelled', stop_cleanup: 'not_required' });
  await original.settled;
  expect(h.callCount('start')).toBe(1);
});

test('refused H4 with affirmative no dispatch is a setup failure; mismatched IDs and closures are inconclusive', async () => {
  const h = harness();
  h.env.refused = true;
  const refused = h.start();
  await expect(refused.settled).resolves.toMatchObject({ status: 'unavailable', reason: 'OPENBOX_RUNTIME_IDENTITY_MISMATCH' });
  expect(h.ledger.queryRun(refused.key).state).toBe('not_dispatched');
  h.env.refused = false;
  h.env.mismatch = true;
  h.env.terminal = true;
  const attempt = h.start(second);
  await expect(attempt.settled).resolves.toMatchObject({ status: 'outcome_unknown', output: null });
  h.env.mismatch = false;
  h.env.badClosure = true;
  await expect(h.service.poll(attempt.key)).resolves.toMatchObject({ status: 'outcome_unknown', output: null });
  h.env.badClosure = false;
  await expect(h.service.poll(attempt.key)).resolves.toMatchObject({ status: 'completed' });
  h.env.noH4 = true;
  await expect(h.service.poll(attempt.key)).resolves.toMatchObject({ status: 'completed' });
  expect(h.callCount('start')).toBe(2);
});

test('a lost interaction response is never submitted again even if the Host still shows the old card', async () => {
  const h = harness();
  h.env.initial = 'approval';
  const attempt = h.start();
  await attempt.settled;
  h.env.decisionLost = true;
  await expect(h.service.respond(attempt.key, 'respond', approve)).resolves.toMatchObject({ pending: null });
  await expect(h.service.respond(attempt.key, 'respond', approve)).rejects.toThrow('INTERACTION_STALE');
  expect(h.callCount('respond')).toBe(1);
  expect(h.callCount('start')).toBe(1);
});

test('ignores stale and foreign approval presentation after switching the saved revision', async () => {
  const h = harness();
  h.env.initial = 'approval';
  const run = h.start();
  await run.settled;
  await expect(h.service.respond({ ...run.key, resource_id: 'different' }, 'respond', approve)).rejects.toThrow('RUN_CONFLICT');
  expect(() => h.start({ ...second, revision_digest: '5'.repeat(64) })).toThrow('RUN_CONFLICT');
  expect(h.service.read(run.key)).toMatchObject({ revision_digest: first.revision_digest, status: 'waiting' });
  expect(h.callCount('start')).toBe(1);
  expect(h.callCount('respond')).toBe(0);
});

test.each(['badClosure', 'mismatch', 'noH4', 'dispatchNotStarted', 'cleanupUnconfirmed'])(
  'a %s observation never attaches the Builder executor', async issue => {
    const h = harness();
    h.env[issue] = true;
    h.lease.onVerifiedRun = jest.fn(() => true);
    await h.start().settled;
    expect(h.lease.onVerifiedRun).not.toHaveBeenCalled();
  });

test('a sidecar close failure cannot be cleared by another terminal Host poll', async () => {
  const h = harness();
  h.lease.onVerifiedRun = jest.fn((run, terminal) => !terminal);
  const firstRun = h.start();
  await firstRun.settled;
  h.runs.get(firstRun.key.run_id).state = 'completed';
  for (let i = 0; i < 2; i++) {
    expect(await h.service.poll(firstRun.key)).toMatchObject({ status: 'outcome_unknown', pending: null });
  }
  expect(() => h.start(second)).toThrow('RUN_CONFLICT');
  expect(h.callCount('start')).toBe(1);
});

test('the Main-generated tool operation ID is durable before transport and may not be reused', async () => {
  const h = harness();
  h.env.terminal = true;
  const id = '7'.repeat(32);
  const turn = h.service.start(h.session, first, prompt, id);
  expect(turn.key.run_id).toBe(id);
  expect(h.ledger.queryRun(turn.key).run_id).toBe(id);
  await turn.settled;
  for (const invalid of ['malformed', id, '', '8'.repeat(33)]) {
    expect(() => h.service.start(h.session, second, prompt, invalid)).toThrow('RUN_CONFLICT');
  }
  expect(h.callCount('start')).toBe(1);
});


test('confirmed stop with unknown effects remains Unknown', async () => {
 const h=harness(); h.env.initial='approval'; h.env.stopReply=cancelReply('cancelled','confirmed','unknown');
 const attempt=h.start(); await attempt.settled;
 expect(await h.service.stop(attempt.key)).toMatchObject({status:'outcome_unknown',pending:null});
 expect(h.ledger.queryRun(attempt.key).state).toBe('stop_requested');
 expect(h.callCount('start')).toBe(1);
});

test.each([['confirmed','completed'],['unconfirmed','outcome_unknown']])('already terminal with %s cleanup reconciles safely', async (cleanup,expected) => {
 const h=harness(); const attempt=h.start(); await attempt.settled;
 h.runs.get(attempt.key.run_id).state='completed'; h.env.stopReply=cancelReply('already_terminal',cleanup,'unknown');
 expect((await h.service.stop(attempt.key)).status).toBe(expected);
 expect(h.callCount('start')).toBe(1);
});

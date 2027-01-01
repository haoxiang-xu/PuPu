const { projectCliBuilderRun } = require('../../main/services/openbox/cli_builder_projection');

const turn = {
  chat_id: 'builder-chat', run_id: 'builder-run', request_id: 'builder-request',
  engine: 'claude', revision_digest: 'a'.repeat(64), state: 'dispatched', sid: 'native-session',
  actor_digest: 'main-only-actor', policy_digest: 'main-only-policy',
};
const live = {
  chat_id: turn.chat_id, run_id: turn.run_id, sid: turn.sid, state: 'running',
  text: 'Progress', pending: null, receipts: [], reason: null, no_request_sent: null,
};
const field = {
  key: 'pick', kind: 'single', title: 'Choose', description: '', required: true,
  options: [{ value: 'a', label: 'A', description: '' }], custom_for: null,
};
const question = {
  kind: 'question', id: 'question-a', revision: 'rev-1',
  question: {
    schema: 'openbox.question.v1', id: 'question-a', revision: 'rev-1',
    session_id: turn.sid, tool_call_id: null, message: 'Choose A', fields: [field],
  },
};
const approval = {
  kind: 'permission', id: 'permission-b', tool: 'workspace.search', arguments: { token: 'private' },
  interact_type: 'confirmation', interact_config: { native: 'private' },
};
const receipt = {
  call_id: 'call-b', tool: 'workspace.search', status: 'completed',
  result: { private: 'tool payload' }, result_sha256: 'd'.repeat(64),
};

test('projects running progress in a separate closed view with the original revision and no native identity', () => {
  expect(projectCliBuilderRun(turn, live)).toEqual({
    schema: 'pupu.builder-cli-run-view.v1',
    run_id: turn.run_id, request_id: turn.request_id, revision_digest: turn.revision_digest, engine: 'claude',
    status: 'running', reason: null, action: 'stop', pending: null, receipts: [],
    progress: 'Progress', output: null, stop_cleanup: null,
  });
});

test('question and tool approval stay distinct and never leak native config, credentials or result bodies', () => {
  const asked = projectCliBuilderRun(turn, { ...live, state: 'question', pending: question });
  const approvalView = projectCliBuilderRun(turn, { ...live, state: 'approval', pending: approval, receipts: [receipt] });
  expect(asked.pending).toEqual({ kind: 'human_input', id: 'question-a', revision: 'rev-1', message: 'Choose A', fields: [field] });
  expect(approvalView.pending).toEqual({ kind: 'tool_approval', id: 'permission-b', tool: 'workspace.search' });
  expect(asked.status).toBe('waiting');
  expect(approvalView.status).toBe('waiting');
  expect(approvalView.receipts).toEqual([{ call_id: 'call-b', tool: 'workspace.search', status: 'completed', result_sha256: 'd'.repeat(64) }]);
  for (const forbidden of [turn.sid, turn.chat_id, 'private', 'native', 'arguments', 'actor_digest', 'policy_digest']) {
    expect(JSON.stringify([asked, approvalView])).not.toContain(forbidden);
  }
});

test.each([
  [{ ...live, chat_id: 'foreign' }, 'chat'],
  [{ ...live, run_id: 'foreign' }, 'run'],
  [{ ...live, sid: 'new-generation' }, 'session'],
  [{ ...live, extra: 'unsupported' }, 'closed fields'],
  [{ ...live, state: 'done' }, 'unknown state'],
  [{ ...live, state: 'running', reason: '/Users/red/private' }, 'raw reason'],
  [{ ...live, state: 'question', pending: approval }, 'wrong interaction kind'],
  [{ ...live, state: 'question', pending: null }, 'missing interaction'],
  [{ ...live, state: 'question', pending: { ...question, revision: 'replaced' } }, 'question revision drift'],
  [{ ...live, state: 'question', pending: { ...question, question: { ...question.question, session_id: 'foreign' } } }, 'foreign question'],
  [{ ...live, state: 'question', pending: { ...question, question: { ...question.question, fields: [{ ...field, token: 'private' }] } } }, 'unknown question field'],
  [{ ...live, state: 'running', receipts: [receipt, receipt] }, 'ambiguous duplicate receipt'],
])('refuses %s (%s) without exposing a pending action', (observation) => {
  expect(() => projectCliBuilderRun(turn, observation)).toThrow('OPENBOX_BUILDER_PROJECTION_INVALID');
});

test('missing proof preserves original IDs, reports Unknown and withholds prior pending interaction', () => {
  const waiting = { ...live, state: 'approval', pending: approval, receipts: [receipt] };
  const unknown = { ...turn, state: 'unknown' };
  expect(projectCliBuilderRun(turn).status).toBe('outcome_unknown');
  const value = projectCliBuilderRun(unknown, waiting);
  expect(value.status).toBe('outcome_unknown');
  expect(value.action).toBe('refresh');
  expect(value.run_id).toBe(turn.run_id);
  expect(value.pending).toBeNull();
  expect(value.progress).toBeNull();
  expect(value.receipts).toHaveLength(1);
});

test('only original durable completion settles output and no observation can regress it', () => {
  const completed = { ...live, state: 'completed', text: 'Done', receipts: [receipt] };
  expect(projectCliBuilderRun(turn, completed).status).toBe('outcome_unknown');
  const durable = { ...turn, state: 'completed' };
  expect(projectCliBuilderRun(durable, completed).output).toEqual({ message: 'Done' });
  expect(projectCliBuilderRun(durable).status).toBe('completed');
  expect(projectCliBuilderRun(durable, { ...live, state: 'question', pending: question }).pending).toBeNull();
});

test('Stop acknowledged, Stop confirmed and unresolved cleanup have independent projections', () => {
  const stopping = { ...turn, state: 'stop_requested' };
  const stalePending = { ...live, state: 'approval', pending: approval, receipts: [receipt] };
  const awaiting = projectCliBuilderRun(stopping, stalePending);
  expect(awaiting.status).toBe('stopping');
  expect(awaiting.stop_cleanup).toBe('unconfirmed');
  expect(awaiting.pending).toBeNull();
  expect(projectCliBuilderRun(stopping, { ...live, state: 'unknown' }).status).toBe('outcome_unknown');
  const stopped = projectCliBuilderRun({ ...turn, state: 'stopped' }, stalePending);
  expect(stopped.status).toBe('cancelled');
  expect(stopped.stop_cleanup).toBe('confirmed');
  expect(stopped.pending).toBeNull();
  expect(stopped.receipts.map(item => item.call_id)).toEqual(['call-b']);
});

test('explicit predispatch setup refusal has a generic setup action and no run pending', () => {
  const refused = { ...turn, state: 'not_dispatched', sid: null };
  const unavailable = { ...live, sid: null, state: 'unavailable', text: null,
    reason: 'OPENBOX_QUESTION_UNAVAILABLE', no_request_sent: true };
  const value = projectCliBuilderRun(refused, unavailable);
  expect(value.status).toBe('unavailable');
  expect(value.action).toBe('setup');
  expect(value.reason).toBe('OPENBOX_QUESTION_UNAVAILABLE');
  expect(value.pending).toBeNull();
  expect(projectCliBuilderRun(refused).stop_cleanup).toBe('not_required');
});

test('confirmed Stop before the start acknowledgement does not need an observed native SID', () => {
  const stopped = { ...turn, state: 'stopped', sid: null };
  const cancelled = { ...live, sid: null, state: 'cancelled', text: null, receipts: [receipt] };
  const value = projectCliBuilderRun(stopped, cancelled);
  expect(value.status).toBe('cancelled');
  expect(value.stop_cleanup).toBe('confirmed');
  expect(value.receipts.map(item => item.call_id)).toEqual([receipt.call_id]);
  expect(() => projectCliBuilderRun({ ...stopped, state: 'stop_requested' }, cancelled))
    .toThrow('OPENBOX_BUILDER_PROJECTION_INVALID');
});

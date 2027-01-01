const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCliBuilderRunLedger } = require('../../main/services/openbox/cli_builder_run_ledger');

const session = { session_id: 'builder-session-a', resource_id: 'agent-a', actor_digest: 'a'.repeat(64), engine: 'codex' };
const firstTurn = {
  request_id: 'builder-request-1',
  revision_digest: 'b'.repeat(64),
  policy_digest: 'c'.repeat(64),
  bundle_digest: 'd'.repeat(64),
  scope_digest: 'e'.repeat(64),
  intent_digest: '1'.repeat(64),
};
const nextTurn = { ...firstTurn, request_id: 'builder-request-2', intent_digest: '2'.repeat(64) };
const conflict = 'OPENBOX_BUILDER_RUN_CONFLICT';
let profile;
let ledger;

beforeEach(() => {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pupu-cli-builder-ledger-'));
  ledger = createCliBuilderRunLedger(profile);
});

afterEach(() => fs.rmSync(profile, { recursive: true, force: true }));

function open() {
  return ledger.openSession(session);
}

function reserve(turn = firstTurn) {
  open();
  return ledger.reserveTurn(session, turn);
}

function keyOf(row) {
  return { ...session, chat_id: row.chat_id, run_id: row.run_id };
}

test('reopens the same isolated Test chat and records two distinct turns', () => {
  const first = reserve();
  const key = keyOf(first);
  expect(first).toEqual({ fresh: true, chat_id: open().chat_id, run_id: first.run_id, state: 'reserved' });
  ledger.markDispatched(key);
  ledger.recordAdmission(key, 'native-session-a');
  ledger.recordOutcome(key, 'completed');
  ledger = createCliBuilderRunLedger(profile);
  expect(open().chat_id).toBe(first.chat_id);
  const second = ledger.reserveTurn(session, nextTurn);
  expect(second).toMatchObject({ fresh: true, chat_id: first.chat_id, state: 'reserved' });
  expect(second.run_id).not.toBe(first.run_id);
  expect(ledger.reserveTurn(session, firstTurn)).toMatchObject({ fresh: false, run_id: first.run_id, state: 'completed' });
  expect(ledger.queryRun(key)).toMatchObject({ revision_digest: firstTurn.revision_digest, policy_digest: firstTurn.policy_digest, bundle_digest: firstTurn.bundle_digest, sid: 'native-session-a' });
  expect(ledger.openSession({ ...session, session_id: 'builder-session-b' }).chat_id).not.toBe(first.chat_id);
  expect(fs.existsSync(path.join(profile, 'openbox-run-ledger'))).toBe(false);
});

test('rejects reusing a request with changed input, and does not make post-save edits part of a prior run', () => {
  const first = reserve();
  const key = keyOf(first);
  ledger.markDispatched(key);
  ledger.recordAdmission(key, 'native-session-a');
  ledger.recordOutcome(key, 'completed');
  expect(() => ledger.reserveTurn(session, { ...firstTurn, intent_digest: '2'.repeat(64) })).toThrow(conflict);
  expect(() => ledger.reserveTurn(session, { ...nextTurn, revision_digest: '3'.repeat(64) })).toThrow(conflict);
  expect(() => ledger.reserveTurn(session, { ...nextTurn, policy_digest: '4'.repeat(64) })).toThrow(conflict);
  expect(() => ledger.reserveTurn(session, { ...nextTurn, bundle_digest: '5'.repeat(64) })).toThrow(conflict);
  expect(ledger.queryRun(key)).toMatchObject({ revision_digest: firstTurn.revision_digest, state: 'completed' });
});

test('after lost admission reply, retries use the original run and cannot mark another dispatch', () => {
  const first = reserve();
  const key = keyOf(first);
  ledger.markDispatched(key);
  ledger = createCliBuilderRunLedger(profile);
  expect(ledger.reserveTurn(session, firstTurn)).toMatchObject({ fresh: false, run_id: first.run_id, state: 'dispatched' });
  expect(() => ledger.markDispatched(key)).toThrow(conflict);
  expect(() => ledger.reserveTurn(session, nextTurn)).toThrow(conflict);
  ledger.recordOutcome(key, 'unknown');
  expect(ledger.queryRun(key)).toMatchObject({ state: 'unknown', sid: null });
  expect(() => ledger.markDispatched(key)).toThrow(conflict);
  expect(ledger.requestStop(key).state).toBe('stop_requested');
  ledger.recordOutcome(key, 'stopped');
  expect(createCliBuilderRunLedger(profile).queryRun(key).state).toBe('stopped');
});

test('Stop before dispatch fences the original reservation across reopen', () => {
  const first = reserve();
  const key = keyOf(first);
  expect(ledger.requestStop(key).state).toBe('not_dispatched');
  ledger = createCliBuilderRunLedger(profile);
  expect(ledger.requestStop(key).state).toBe('not_dispatched');
  expect(ledger.reserveTurn(session, firstTurn)).toMatchObject({ fresh: false, run_id: first.run_id, state: 'not_dispatched' });
  expect(() => ledger.markDispatched(key)).toThrow(conflict);
});

test('reopening a pending reservation cannot reacquire permission to dispatch', () => {
  const first = reserve();
  const key = keyOf(first);
  ledger = createCliBuilderRunLedger(profile);
  expect(ledger.reserveTurn(session, firstTurn)).toMatchObject({ fresh: false, run_id: first.run_id, state: 'reserved' });
  expect(() => ledger.markDispatched(key)).toThrow(conflict);
  expect(ledger.requestStop(key).state).toBe('not_dispatched');
});

test('a run can be queried and stopped only inside its authorized session and chat scope', () => {
  const key = keyOf(reserve());
  expect(() => ledger.queryRun({ ...key, actor_digest: '0'.repeat(64) })).toThrow(conflict);
  expect(() => ledger.requestStop({ ...key, engine: 'claude' })).toThrow(conflict);
  expect(() => ledger.queryRun({ ...key, chat_id: 'ordinary-chat' })).toThrow(conflict);
  expect(() => ledger.queryRun({ ...key, resource_id: 'agent-b' })).toThrow(conflict);
  expect(ledger.queryRun({ ...key, run_id: 'missing' })).toBeNull();
  expect(() => ledger.openSession({ ...session, bearer: 'not-saved' })).toThrow(conflict);
  expect(() => ledger.reserveTurn(session, { ...nextTurn, prompt: 'not-saved' })).toThrow(conflict);
});

test('preserves the original IDs across inconclusive reads and settles late authoritative admission', () => {
  const first = reserve();
  const key = keyOf(first);
  ledger.markDispatched(key);
  for (const reason of ['not_found', 'unconfirmed']) {
    expect(ledger.reconcileMissing(key, reason)).toMatchObject({
      state: 'unknown', chat_id: first.chat_id, run_id: first.run_id, sid: null,
    });
  }
  ledger = createCliBuilderRunLedger(profile);
  expect(ledger.reserveTurn(session, firstTurn)).toMatchObject({ fresh: false, run_id: first.run_id, state: 'unknown' });
  expect(() => ledger.markDispatched(key)).toThrow(conflict);
  expect(ledger.recordAdmission(key, 'native-session-a')).toMatchObject({ state: 'unknown', sid: 'native-session-a' });
  expect(ledger.recordOutcome(key, 'completed').state).toBe('completed');
  expect(ledger.reconcileMissing(key, 'not_found').state).toBe('completed');
});

test('a Stop race still allows definitive completion on the original dispatched RID', () => {
  const key = keyOf(reserve());
  ledger.markDispatched(key);
  expect(ledger.requestStop(key).state).toBe('stop_requested');
  expect(ledger.recordAdmission(key, 'native-session-a').state).toBe('stop_requested');
  expect(ledger.recordOutcome(key, 'completed').state).toBe('completed');
});

test('a second admitted turn must agree with the previous completed native session', () => {
  const first = keyOf(reserve());
  ledger.markDispatched(first);
  ledger.recordAdmission(first, 'native-session-a');
  ledger.recordOutcome(first, 'completed');
  const second = keyOf(ledger.reserveTurn(session, nextTurn));
  ledger.markDispatched(second);
  expect(() => ledger.recordAdmission(second, 'native-session-b')).toThrow(conflict);
  expect(() => ledger.recordOutcome(second, 'completed')).toThrow(conflict);
  expect(ledger.recordAdmission(second, 'native-session-a').sid).toBe('native-session-a');
  expect(ledger.recordOutcome(second, 'completed').state).toBe('completed');
});

test('rejects a corrupt or aliased private session record without resetting it', () => {
  open();
  const sessions = path.join(profile, 'openbox-cli-builder', 'sessions');
  const file = path.join(sessions, fs.readdirSync(sessions)[0]);
  const original = fs.readFileSync(file);
  fs.writeFileSync(file, JSON.stringify({ schema: 'wrong' }));
  expect(() => open()).toThrow(conflict);
  fs.writeFileSync(file, original);
  if (process.platform !== 'win32') {
    const outside = path.join(profile, 'outside-session.json');
    fs.renameSync(file, outside);
    fs.symlinkSync(outside, file);
    expect(() => open()).toThrow(conflict);
    expect(fs.readFileSync(outside)).toEqual(original);
  }
});

test.each(['hardlink','fifo','replacement'])('private ledger rejects %s after opening', kind => {
  open(); const sessions=path.join(profile,'openbox-cli-builder','sessions');
  const file=path.join(sessions,fs.readdirSync(sessions)[0]); const backup=path.join(profile,'other');
  if(kind==='replacement') {
    const original=fs.fstatSync; let swapped=false;
    const spy=jest.spyOn(fs,'fstatSync').mockImplementation(fd=>{
      const stat=original(fd); if(!swapped && stat.isFile()) { swapped=true; fs.renameSync(file,backup); fs.copyFileSync(backup,file); fs.chmodSync(file,0o600); } return stat;
    });
    try { expect(()=>open()).toThrow(); } finally { spy.mockRestore(); }
  } else {
    fs.renameSync(file,backup);
    if(kind==='hardlink') fs.linkSync(backup,file);
    else require('node:child_process').execFileSync('/usr/bin/mkfifo',[file]);
    expect(()=>open()).toThrow();
  }
});

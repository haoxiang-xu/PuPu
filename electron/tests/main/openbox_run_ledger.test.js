const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRunLedger } = require('../../main/services/openbox/run_ledger');

test('a reserved run survives restart and cannot be reserved with a changed intent', () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openbox-ledger-'));
  try {
    const key = { engine: 'codex', chat_id: 'chat', run_id: 'run' };
    const first = createRunLedger(profile);
    expect(first.reserve(key, 'a'.repeat(64))).toEqual({ fresh: true, state: 'reserved' });
    expect(createRunLedger(profile).reserve(key, 'a'.repeat(64))).toEqual({ fresh: false, state: 'reserved' });
    expect(() => createRunLedger(profile).reserve(key, 'b'.repeat(64))).toThrow('OPENBOX_RUN_CONFLICT');
    first.transition(key, 'stop_requested');
    first.transition(key, 'stopped');
    expect(createRunLedger(profile).reserve(key, 'a'.repeat(64))).toEqual({ fresh: false, state: 'stopped' });
    expect(() => first.transition(key, 'dispatched')).toThrow('OPENBOX_RUN_CONFLICT');
  } finally { fs.rmSync(profile, { recursive: true, force: true }); }
});

test('closed ledger rejects corrupt records and foreign identities', () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openbox-ledger-'));
  try {
    const ledger = createRunLedger(profile);
    expect(() => ledger.reserve({ engine: 'codex', chat_id: 'chat', run_id: 'run', extra: 1 }, 'a'.repeat(64))).toThrow();
    ledger.reserve({ engine: 'codex', chat_id: 'chat', run_id: 'run' }, 'a'.repeat(64));
    const directory = path.join(profile, 'openbox-run-ledger');
    fs.writeFileSync(path.join(directory, fs.readdirSync(directory)[0]), '{"schema":"wrong"}');
    expect(() => createRunLedger(profile).reserve({ engine: 'codex', chat_id: 'chat', run_id: 'run' }, 'a'.repeat(64))).toThrow();
  } finally { fs.rmSync(profile, { recursive: true, force: true }); }
});

test('completed head retains original SID and changed chat or engine cannot steal a run', () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openbox-ledger-'));
  try {
    const ledger = createRunLedger(profile), key = { engine: 'codex', chat_id: 'chat', run_id: 'run' };
    ledger.reserve(key, 'a'.repeat(64));
    ledger.bind(key, 'b'.repeat(64));
    ledger.transition(key, 'dispatched');
    ledger.accepted(key, 'native-sid');
    ledger.transition(key, 'completed');
    expect(createRunLedger(profile).head('codex', 'chat')).toEqual({ run_id: 'run', sid: 'native-sid', scope: 'b'.repeat(64) });
    expect(() => ledger.reserve({ ...key, chat_id: 'foreign' }, 'a'.repeat(64))).toThrow();
    expect(() => ledger.reserve({ ...key, engine: 'claude', run_id: 'new' }, 'a'.repeat(64))).toThrow();
    expect(() => ledger.reserve({ ...key, engine: 'claude', chat_id: 'foreign' }, 'a'.repeat(64))).toThrow();
    const second = { ...key, run_id: 'run2' };
    ledger.reserve(second, 'c'.repeat(64));
    ledger.transition(second, 'not_dispatched');
    expect(ledger.head('codex', 'chat')).toEqual({ run_id: 'run', sid: 'native-sid', scope: 'b'.repeat(64) });
    expect(ledger.reserve({ ...key, run_id: 'run3' }, 'd'.repeat(64))).toEqual({ fresh: true, state: 'reserved' });
  } finally { fs.rmSync(profile, { recursive: true, force: true }); }
});

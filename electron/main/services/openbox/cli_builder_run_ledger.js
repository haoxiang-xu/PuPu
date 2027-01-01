// Main-only Builder records. Access is serialized by Electron's single
// instance lock. Records contain opaque identifiers and digests, never input,
// credentials, pending interaction answers, or tool result bodies.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { isRuntimeRefusalCode } = require('./cli_builder_runtime_observation');

const schema = 'pupu.openbox.builder-session.v1';
const sessionKeys = ['session_id', 'resource_id', 'engine', 'actor_digest'];
const turnKeys = ['request_id', 'revision_digest', 'policy_digest', 'bundle_digest', 'scope_digest', 'intent_digest'];
const storedTurnKeys = [...turnKeys, 'run_id', 'dispatch_fenced', 'state', 'sid'];
const frozenKeys = ['revision_digest', 'policy_digest', 'bundle_digest', 'scope_digest'];
const lookupKeys = [...sessionKeys, 'chat_id', 'run_id'];
const maxTurns = 10000;
const maxBytes = 8 * 1024 * 1024;
const errorCode = 'OPENBOX_BUILDER_RUN_CONFLICT';

const fail = () => new Error(errorCode);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isDigest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const isId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/.test(value);
const hasKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const match = (left, right, keys) => keys.every(key => left[key] === right[key]);
const validSession = value => isId(value.session_id) && isId(value.resource_id) && isDigest(value.actor_digest)
  && ['codex', 'claude'].includes(value.engine);
const validTurn = value => isId(value.request_id) && turnKeys.slice(1).every(key => isDigest(value[key]));
const canContinue = state => ['completed', 'not_dispatched'].includes(state);
const terminal = state => ['completed', 'failed', 'not_dispatched', 'stopped'].includes(state);
const outcomes = {
  reserved: ['not_dispatched', 'unknown'],
  dispatched: ['not_dispatched', 'completed', 'failed', 'unknown'],
  stop_requested: ['not_dispatched', 'completed', 'failed', 'stopped', 'unknown'],
  unknown: ['not_dispatched', 'completed', 'failed', 'stopped'],
};
const openStates = ['reserved', 'dispatched', 'stop_requested', 'unknown'];
function validStoredState(turn) {
  const cleanup = turn.process_cleanup;
  return typeof turn.dispatch_fenced === 'boolean'
    && (openStates.includes(turn.state) || terminal(turn.state))
    && (turn.sid === null || (turn.dispatch_fenced && isId(turn.sid)))
    && (turn.state !== 'reserved' || !turn.dispatch_fenced)
    && (!['dispatched', 'stop_requested', 'completed', 'failed', 'stopped'].includes(turn.state) || turn.dispatch_fenced)
    && (turn.state !== 'not_dispatched' || turn.sid === null)
    && (!['completed', 'failed'].includes(turn.state) || turn.sid !== null)
    && (!Object.hasOwn(turn, 'process_cleanup') || (turn.dispatch_fenced
      && ['unknown', 'stop_requested', 'not_dispatched'].includes(turn.state)
      && hasKeys(cleanup, ['refusal_code'])
      && (cleanup.refusal_code === null || isRuntimeRefusalCode(cleanup.refusal_code))));
}
const privateToMain = stat => !(stat.mode & 0o077) && (typeof process.getuid !== 'function' || stat.uid === process.getuid());

function syncDirectory(directory) {
  const fd = fs.openSync(directory, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function ensurePrivateDirectory(directory) {
  try {
    fs.mkdirSync(directory, { mode: 0o700 });
    syncDirectory(path.dirname(directory));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !privateToMain(stat)) throw fail();
}

function readSession(file) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
  let fd;
  try { fd = fs.openSync(file, flags); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  try {
    const stat = fs.fstatSync(fd);
    const prior = fs.lstatSync(file);
    if (!prior.isFile() || prior.isSymbolicLink()) throw fail();
    if (!stat.isFile() || stat.dev !== prior.dev || stat.ino !== prior.ino || stat.nlink !== 1
      || !privateToMain(stat) || stat.size <= 0 || stat.size > maxBytes) throw fail();
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = fs.readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== stat.size) throw fail();
    const record = JSON.parse(bytes.subarray(0, length).toString('utf8'));
    if (!hasKeys(record, [...sessionKeys, 'schema', 'chat_id', 'turns']) || record.schema !== schema
      || !validSession(record) || !isId(record.chat_id)
      || !Array.isArray(record.turns) || record.turns.length > maxTurns
      || record.turns.some(turn => !(hasKeys(turn, storedTurnKeys) || hasKeys(turn, [...storedTurnKeys, 'process_cleanup'])) || !isId(turn.run_id)
        || !validTurn(turn) || !validStoredState(turn) || !match(turn, record.turns[0], frozenKeys))
      || new Set(record.turns.map(turn => turn.run_id)).size !== record.turns.length
      || new Set(record.turns.map(turn => turn.request_id)).size !== record.turns.length) throw fail();
    return record;
  } finally { fs.closeSync(fd); }
}

function writeSession(directory, file, record) {
  const bytes = Buffer.from(JSON.stringify(record));
  if (bytes.length > maxBytes) throw fail();
  const temporary = path.join(directory, `.tmp-${randomUUID()}`);
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, file);
    syncDirectory(directory);
  } finally {
    try { fs.unlinkSync(temporary); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

function createCliBuilderRunLedger(profileDir) {
  if (typeof profileDir !== 'string' || !path.isAbsolute(profileDir)) throw fail();
  const root = path.join(fs.realpathSync(profileDir), 'openbox-cli-builder');
  const sessions = path.join(root, 'sessions');
  ensurePrivateDirectory(root);
  ensurePrivateDirectory(sessions);
  // Freeze the Builder binding and outcome in one record per test chat.
  // The ordinary-chat ledger retains its independent transition contract.
  const dispatchable = new Set();
  const sessionFile = sessionId => path.join(sessions, `${digest(sessionId)}.json`);
  const lookup = key => {
    if (!validSession(key)) throw fail();
    const session = readSession(sessionFile(key.session_id));
    if (session && !match(session, key, sessionKeys)) throw fail();
    return session;
  };
  const persist = session => writeSession(sessions, sessionFile(session.session_id), session);
  const view = (session, turn) => ({ ...turn, engine: session.engine, chat_id: session.chat_id });
  const original = key => {
    if (!hasKeys(key, lookupKeys) || !isId(key.chat_id) || !isId(key.run_id)) throw fail();
    const session = lookup(key);
    if (session && session.chat_id !== key.chat_id) throw fail();
    const turn = session?.turns.find(item => item.run_id === key.run_id);
    return turn ? { session, turn } : null;
  };
  const update = (key, change) => {
    const entry = original(key);
    if (!entry) throw fail();
    const { session, turn } = entry;
    const before = { ...turn };
    change(turn, session);
    if (!validStoredState(turn)) throw fail();
    if (!match(before, turn, ['state', 'dispatch_fenced', 'sid', 'process_cleanup'])) persist(session);
    return view(session, turn);
  };
  // Do not return private filesystem paths or raw parse errors to a consumer.
  const guard = operation => (...args) => {
    try { return operation(...args); }
    catch (_) { throw fail(); }
  };

  const openSession = guard(key => {
    if (!hasKeys(key, sessionKeys)) throw fail();
    const current = lookup(key);
    if (current) return { chat_id: current.chat_id };
    const session = { ...key, schema, chat_id: randomUUID(), turns: [] };
    persist(session);
    return { chat_id: session.chat_id };
  });

  const reserveTurn = guard((key, input, runId = randomUUID().replaceAll('-', '')) => {
    if (!hasKeys(key, sessionKeys) || !hasKeys(input, turnKeys) || !validTurn(input)) throw fail();
    const session = lookup(key);
    if (!session) throw fail();
    const prior = session.turns.find(turn => turn.request_id === input.request_id);
    if (prior) {
      if (!match(prior, input, turnKeys)) throw fail();
      return { fresh: false, chat_id: session.chat_id, run_id: prior.run_id, state: prior.state };
    }
    if (session.turns.length >= maxTurns
      || (session.turns.length && !match(session.turns[0], input, frozenKeys))
      || session.turns.some(turn => !canContinue(turn.state) || turn.process_cleanup)) throw fail();
    // Host v1 uses a compact UUID for run IDs; the Builder chat keeps its
    // existing UUID representation.
    if (typeof runId !== 'string' || !/^[a-f0-9]{32}$/.test(runId)
      || session.turns.some(item => item.run_id === runId)) throw fail();
    const turn = { ...input, run_id: runId, dispatch_fenced: false, state: 'reserved', sid: null };
    session.turns.push(turn);
    persist(session);
    // A persisted reservation is a lookup key, not a dispatch authorization.
    dispatchable.add(turn.run_id);
    return { fresh: true, chat_id: session.chat_id, run_id: turn.run_id, state: turn.state };
  });

  const queryRun = guard(key => {
    const entry = original(key);
    return entry ? view(entry.session, entry.turn) : null;
  });

  // Main must write this fence before it can attempt the external Start.
  const markDispatched = guard(key => update(key, turn => {
    if (turn.state !== 'reserved' || !dispatchable.delete(turn.run_id)) throw fail();
    turn.dispatch_fenced = true;
    turn.state = 'dispatched';
  }));

  // Call only with authoritative evidence for this original run. A SID
  // observed after ACK loss may be attached without clearing Unknown.
  const recordAdmission = guard((key, sid) => update(key, (turn, session) => {
    if (!turn.dispatch_fenced || !isId(sid)) throw fail();
    if (terminal(turn.state) && turn.sid !== sid) throw fail();
    if (turn.sid && turn.sid !== sid) throw fail();
    const preceding = session.turns.slice(0, session.turns.indexOf(turn)).findLast(item => item.state === 'completed');
    if (preceding && preceding.sid !== sid) throw fail();
    turn.sid = sid;
  }));

  const requestStop = guard(key => update(key, turn => {
    dispatchable.delete(turn.run_id);
    if (terminal(turn.state)) return;
    turn.state = turn.dispatch_fenced ? 'stop_requested' : 'not_dispatched';
  }));

  const recordOutcome = guard((key, state, cleanupConfirmed = false) => update(key, turn => {
    if (!['completed', 'failed', 'not_dispatched', 'stopped', 'unknown'].includes(state)) throw fail();
    if (turn.process_cleanup) {
      if (cleanupConfirmed !== true || !['stopped', 'not_dispatched'].includes(state)) throw fail();
      delete turn.process_cleanup;
    }
    if (turn.state === state) return;
    if (!outcomes[turn.state]?.includes(state)) throw fail();
    dispatchable.delete(turn.run_id);
    turn.state = state;
  }));

  const reconcileMissing = guard((key, reason) => update(key, turn => {
    if (!['not_found', 'unconfirmed'].includes(reason)) throw fail();
    if (terminal(turn.state)) return;
    dispatchable.delete(turn.run_id);
    turn.state = 'unknown';
  }));

  const recordUnconfirmedCleanup = guard((key, refusalCode) => update(key, turn => {
    if (!turn.dispatch_fenced || !(refusalCode === null || isRuntimeRefusalCode(refusalCode))) throw fail();
    if (['completed', 'failed', 'stopped'].includes(turn.state)) return;
    if (turn.sid && refusalCode !== null) throw fail();
    const knownRefusal = turn.process_cleanup?.refusal_code ?? refusalCode;
    if (!turn.process_cleanup || turn.process_cleanup.refusal_code !== knownRefusal) {
      turn.process_cleanup = { refusal_code: knownRefusal };
    }
    if (!terminal(turn.state) && turn.state !== 'stop_requested') turn.state = 'unknown';
  }));

  const listRuns = guard(key => {
    const session = lookup(key);
    return session ? { chat_id: session.chat_id, turns: session.turns.map(turn => view(session, turn)) } : null;
  });

  return { openSession, reserveTurn, queryRun, listRuns, markDispatched, recordAdmission, requestStop, recordOutcome,
    reconcileMissing, recordUnconfirmedCleanup };
}

module.exports = { createCliBuilderRunLedger };

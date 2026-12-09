// Durable Main admission. Records contain opaque digests and identities, never
// prompts, bearer tokens, credentials, or tool results.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const fail = () => new Error('OPENBOX_RUN_CONFLICT');
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join(',') === keys.slice().sort().join(',');
const bounded = v => typeof v === 'string' && v.length > 0 && v.length <= 160 && !/[\x00-\x1f\x7f]/.test(v);
const hex = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const validKey = v => exact(v, ['engine', 'chat_id', 'run_id']) && ['codex', 'claude'].includes(v.engine) && bounded(v.chat_id) && bounded(v.run_id);
const hash = v => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
function createRunLedger(profile) {
  if (!path.isAbsolute(profile)) throw fail();
  const root = path.join(fs.realpathSync(profile), 'openbox-run-ledger');
  try {
    fs.mkdirSync(root, { mode: 0o700 });
    const parent = fs.openSync(path.dirname(root), 'r');
    try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
  } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const st = fs.lstatSync(root);
  if (!st.isDirectory() || st.isSymbolicLink() || (st.mode & 0o077) || (typeof process.getuid === 'function' && st.uid !== process.getuid())) throw fail();
  const filename = (engine, chat) => `${hash([engine, chat])}.json`;
  const syncRoot = () => { const fd = fs.openSync(root, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } };
  const parse = file => {
    const p = path.join(root, file), limit = 4 * 1024 * 1024;
    let value, fd;
    try {
      const before = fs.lstatSync(p);
      if (!before.isFile() || before.isSymbolicLink()) throw fail();
      fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.dev !== before.dev || st.ino !== before.ino || (st.mode & 0o077)
        || (typeof process.getuid === 'function' && st.uid !== process.getuid()) || !Number.isSafeInteger(st.size) || st.size < 0 || st.size > limit) throw fail();
      const buffer = Buffer.alloc(st.size + 1); let length = 0, count;
      while (length < buffer.length && (count = fs.readSync(fd, buffer, length, buffer.length - length, null)) > 0) length += count;
      if (length !== st.size) throw fail();
      value = JSON.parse(buffer.subarray(0, length).toString('utf8'));
    } catch (_) { throw fail(); }
    finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) { throw fail(); } } }
    if (!exact(value, ['schema', 'engine', 'chat_id', 'runs']) || value.schema !== 'pupu.openbox.chat-ledger.v1'
      || !['codex', 'claude'].includes(value.engine) || !bounded(value.chat_id) || filename(value.engine, value.chat_id) !== file
      || !Array.isArray(value.runs) || value.runs.length > 10000
      || value.runs.some(r => !exact(r, ['run_id', 'intent', 'state', 'scope', 'sid']) || !bounded(r.run_id) || !hex(r.intent)
        || !['reserved', 'dispatched', 'stop_requested', 'not_dispatched', 'stopped', 'completed', 'unknown'].includes(r.state)
        || !(r.scope === null || hex(r.scope)) || !(r.sid === null || bounded(r.sid))
        || (r.state === 'completed' && (!r.scope || !r.sid)))
      || new Set(value.runs.map(r => r.run_id)).size !== value.runs.length) throw fail();
    return value;
  };
  const readAll = () => fs.readdirSync(root).filter(name => name.endsWith('.json')).map(parse);
  const save = value => {
    const file = path.join(root, filename(value.engine, value.chat_id)), tmp = path.join(root, `.tmp-${crypto.randomUUID()}`);
    try {
      const fd = fs.openSync(tmp, 'wx', 0o600);
      try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, file); syncRoot();
    } finally { try { fs.unlinkSync(tmp); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
  };
  // Main holds Electron's single-instance lock; all mutations here are
  // synchronous and cannot interleave. No stale file lock survives SIGKILL.
  const locked = fn => fn();
  const lookup = (all, key) => {
    if (!validKey(key)) throw fail();
    if (all.some(c => c.chat_id === key.chat_id && c.engine !== key.engine)) throw fail();
    const owners = all.filter(c => c.runs.some(r => r.run_id === key.run_id));
    if (owners.length > 1) throw fail();
    const owner = owners[0];
    if (owner && (owner.chat_id !== key.chat_id || owner.engine !== key.engine)) throw fail();
    const chat = all.find(c => c.engine === key.engine && c.chat_id === key.chat_id);
    return { chat, run: chat?.runs.find(r => r.run_id === key.run_id) };
  };
  const reserve = (key, intent) => locked(() => {
    if (!validKey(key) || !hex(intent)) throw fail();
    const { chat, run } = lookup(readAll(), key);
    if (run) { if (run.intent !== intent) throw fail(); return { fresh: false, state: run.state }; }
    if (chat?.runs.some(r => !['completed', 'not_dispatched'].includes(r.state))) throw fail();
    const value = chat || { schema: 'pupu.openbox.chat-ledger.v1', engine: key.engine, chat_id: key.chat_id, runs: [] };
    if (value.runs.length >= 10000) throw fail();
    value.runs.push({ run_id: key.run_id, intent, state: 'reserved', scope: null, sid: null }); save(value);
    return { fresh: true, state: 'reserved' };
  });
  const mutate = (key, fn) => locked(() => {
    const { chat, run } = lookup(readAll(), key); if (!run) throw fail(); fn(run); save(chat);
  });
  const transition = (key, state) => mutate(key, run => {
    const allowed = { reserved: ['dispatched', 'not_dispatched', 'stop_requested', 'unknown'], dispatched: ['not_dispatched', 'stop_requested', 'completed', 'unknown'], stop_requested: ['not_dispatched', 'stopped', 'unknown'], unknown: ['stop_requested', 'completed'], not_dispatched: [], stopped: [], completed: [] };
    if (!allowed[run.state].includes(state) || (state === 'completed' && (!run.sid || !run.scope))) throw fail(); run.state = state;
  });
  const bind = (key, scope) => mutate(key, run => { if (run.state !== 'reserved' || !hex(scope) || run.scope) throw fail(); run.scope = scope; });
  const accepted = (key, sid) => mutate(key, run => { if (run.state !== 'dispatched' || !bounded(sid) || (run.sid && run.sid !== sid)) throw fail(); run.sid = sid; });
  const read = key => { const { run } = lookup(readAll(), key); return run ? { ...run, ...key } : null; };
  const head = (engine, chat_id) => {
    if (!['codex', 'claude'].includes(engine) || !bounded(chat_id)) throw fail();
    const chat = readAll().find(c => c.engine === engine && c.chat_id === chat_id);
    if (!chat?.runs.length) return null;
    if (chat.runs.some(r => !['completed', 'not_dispatched'].includes(r.state))) throw fail();
    const run = chat.runs.findLast(r => r.state === 'completed');
    if (!run) return null;
    return { run_id: run.run_id, sid: run.sid, scope: run.scope };
  };
  const notDispatchedAfterHead = (engine, chat_id) => {
    if (!['codex', 'claude'].includes(engine) || !bounded(chat_id)) throw fail();
    const chat = readAll().find(c => c.engine === engine && c.chat_id === chat_id);
    if (!chat) return [];
    if (chat.runs.some(r => !['completed', 'not_dispatched'].includes(r.state))) throw fail();
    const index = chat.runs.findLastIndex(r => r.state === 'completed');
    return chat.runs.slice(index + 1).map(r => r.run_id);
  };
  return { reserve, read, bind, accepted, transition, head, notDispatchedAfterHead };
}
module.exports = { createRunLedger };

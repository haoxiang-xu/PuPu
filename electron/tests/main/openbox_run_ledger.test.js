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

test('ledger reads only the verified descriptor when a pathname is swapped', () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openbox-ledger-race-'));
  const key = { engine: 'codex', chat_id: 'chat', run_id: 'run' };
  let spy;
  try {
    const ledger = createRunLedger(profile); ledger.reserve(key, 'a'.repeat(64));
    const directory = fs.realpathSync(path.join(profile, 'openbox-run-ledger'));
    const file = path.join(directory, fs.readdirSync(directory)[0]);
    const attacker = path.join(profile, 'attacker');
    fs.copyFileSync(file, attacker); fs.chmodSync(attacker, 0o600);
    const realOpen = fs.openSync;
    jest.spyOn(fs, 'openSync').mockImplementation((p, flags, ...args) => realOpen(p, typeof flags === 'number' ? flags & ~(fs.constants.O_NOFOLLOW || 0) : flags, ...args));
    const real = fs.lstatSync;
    spy = jest.spyOn(fs, 'lstatSync').mockImplementation((p, ...args) => {
      const st = real(p, ...args);
      if (p === file) { spy.mockRestore(); fs.unlinkSync(file); fs.renameSync(attacker, file); }
      return st;
    });
    expect(() => ledger.read(key)).toThrow('OPENBOX_RUN_CONFLICT');
  } finally { spy?.mockRestore(); jest.restoreAllMocks(); fs.rmSync(profile, { recursive:true, force:true }); }
});

test('ledger rejects symlink, oversized and non-private records', () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openbox-ledger-invalid-'));
  try {
    const ledger = createRunLedger(profile), key={engine:'codex',chat_id:'chat',run_id:'run'};
    ledger.reserve(key,'a'.repeat(64));
    const directory=path.join(profile,'openbox-run-ledger'), file=path.join(directory,fs.readdirSync(directory)[0]);
    const original=fs.readFileSync(file);
    if (process.platform !== 'win32') { fs.chmodSync(file,0o644); expect(()=>ledger.read(key)).toThrow('OPENBOX_RUN_CONFLICT'); fs.chmodSync(file,0o600); }
    fs.writeFileSync(file,Buffer.alloc(4*1024*1024+1,0x20));
    expect(()=>ledger.read(key)).toThrow('OPENBOX_RUN_CONFLICT');
    if (process.platform !== 'win32') { fs.unlinkSync(file); const other=path.join(profile,'other'); fs.writeFileSync(other,original,{mode:0o600}); fs.symlinkSync(other,file); expect(()=>ledger.read(key)).toThrow('OPENBOX_RUN_CONFLICT'); }
  } finally { fs.rmSync(profile,{recursive:true,force:true}); }
});

test('ledger rejects a descriptor whose owner differs and masks read errors', () => {
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'openbox-ledger-owner-'));
  let statSpy, readSpy;
  try {
    const ledger=createRunLedger(profile),key={engine:'codex',chat_id:'chat',run_id:'run'};ledger.reserve(key,'a'.repeat(64));
    const real=fs.fstatSync;
    statSpy=jest.spyOn(fs,'fstatSync').mockImplementation(fd=>{const st=real(fd);return new Proxy(st,{get(target,prop){if(prop==='uid')return process.getuid()+1;return Reflect.get(target,prop);}});});
    if(typeof process.getuid==='function')expect(()=>ledger.read(key)).toThrow('OPENBOX_RUN_CONFLICT');
    statSpy.mockRestore();
    readSpy=jest.spyOn(fs,'readSync').mockImplementation(()=>{throw new Error('private system detail');});
    expect(()=>ledger.read(key)).toThrow(/^OPENBOX_RUN_CONFLICT$/);
  } finally {statSpy?.mockRestore();readSpy?.mockRestore();fs.rmSync(profile,{recursive:true,force:true});}
});

test('malformed run entries fail with the generic conflict', () => {
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'openbox-ledger-schema-'));
  try {
    const ledger=createRunLedger(profile),key={engine:'codex',chat_id:'chat',run_id:'run'};ledger.reserve(key,'a'.repeat(64));
    const dir=path.join(profile,'openbox-run-ledger'),file=path.join(dir,fs.readdirSync(dir)[0]);
    fs.writeFileSync(file,JSON.stringify({schema:'pupu.openbox.chat-ledger.v1',engine:'codex',chat_id:'chat',runs:[null]}));
    expect(()=>ledger.read(key)).toThrow(/^OPENBOX_RUN_CONFLICT$/);
  } finally {fs.rmSync(profile,{recursive:true,force:true});}
});

test('ledger uses nonblocking open and rejects a nonregular descriptor', () => {
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'openbox-ledger-fd-'));
  try {
    const ledger=createRunLedger(profile),key={engine:'codex',chat_id:'chat',run_id:'run'};ledger.reserve(key,'a'.repeat(64));
    const open=jest.spyOn(fs,'openSync'), real=fs.fstatSync;
    jest.spyOn(fs,'fstatSync').mockImplementation(fd=>{const st=real(fd);return new Proxy(st,{get(target,prop){return prop==='isFile'?()=>false:Reflect.get(target,prop);}});});
    expect(()=>ledger.read(key)).toThrow('OPENBOX_RUN_CONFLICT');
    const flags=open.mock.calls.find(([p])=>typeof p==='string'&&p.endsWith('.json'))[1];
    if (fs.constants.O_NONBLOCK) expect(flags & fs.constants.O_NONBLOCK).toBe(fs.constants.O_NONBLOCK);
  } finally {jest.restoreAllMocks();fs.rmSync(profile,{recursive:true,force:true});}
});

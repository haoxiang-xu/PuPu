const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
jest.mock('../../main/services/openbox/claude_keychain', () => ({ prepareClaudeKeychain: jest.fn(async () => {}) }));
const { createOfficialTerminal } = require('../../main/services/openbox/official_terminal');
let root;
beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pupu-login-'))); });
afterEach(() => fs.rmSync(root, { recursive:true, force:true }));

test.each(['codex', 'claude'])('%s login reports only its own bounded, private completion receipt', async engine => {
  let script;
  const native = createOfficialTerminal({ profileDir:root, resources:root,
    openPath:async file => { script = file; return ''; } });
  const attempt = await native.login(engine, root);
  expect(attempt).toMatchObject({ ok:true, attempt_id:expect.stringMatching(/^[a-f0-9-]{36}$/) });
  execFileSync('/bin/bash', ['-n', script]);
  expect(await native.loginStatus(engine, attempt.attempt_id)).toEqual({ state:'connecting' });
  await expect(native.loginStatus(engine === 'codex' ? 'claude' : 'codex', attempt.attempt_id)).rejects.toThrow();
  await expect(native.loginStatus(engine, 'a'.repeat(36))).rejects.toThrow();
  const receipt = path.join(path.dirname(script), 'login-' + attempt.attempt_id + '.json');
  const save = (exit, fields = {}) => fs.writeFileSync(receipt, JSON.stringify({
    schema:'pupu.cli-login-result.v1', attempt_id:attempt.attempt_id, exit_code:exit, ...fields,
  }), { mode:0o600 });
  for (const [exit, state] of [[0,'checking'],[130,'cancelled'],[143,'cancelled'],[1,'login_failed']]) {
    save(exit);
    expect(await native.loginStatus(engine, attempt.attempt_id)).toEqual({ state });
  }
  for (const fields of [{ attempt_id:'foreign' },{ schema:'unknown' },{ detail:'extra' },{ exit_code:-1 },{ exit_code:'0' }]) {
    save(0,fields);
    await expect(native.loginStatus(engine, attempt.attempt_id)).rejects.toThrow();
  }
  save(0); fs.chmodSync(receipt,0o644);
  await expect(native.loginStatus(engine, attempt.attempt_id)).rejects.toThrow();
});

test.each(['codex','claude'])('shared Models/chat checks serialize the same %s account without a false busy error',async engine=>{
 const first=createOfficialTerminal({profileDir:root,resources:root,openPath:async()=>''});
 const second=createOfficialTerminal({profileDir:root,resources:root,openPath:async()=>''});
 let unlock,entered;
 const ready=new Promise(resolve=>{entered=resolve;});
 const gate=new Promise(resolve=>{unlock=resolve;});
 const a=first.withLease(engine,async()=>{entered();await gate;return 'first';});
 await ready;
 const used=jest.fn(async()=>'second');
 const b=second.withLease(engine,used).then(value=>({value}),error=>({error}));
 await new Promise(resolve=>setTimeout(resolve,15));
 expect(used).not.toHaveBeenCalled();
 expect(await second.withLease(engine==='codex'?'claude':'codex',async()=>'independent')).toBe('independent');
 unlock();expect(await a).toBe('first');
 expect(await b).toEqual({value:'second'});expect(used).toHaveBeenCalledTimes(1);
 await expect(first.withLease(engine,async()=>{throw Error('read failed');})).rejects.toThrow('read failed');
 expect(await second.withLease(engine,async()=>'recovered')).toBe('recovered');
});

test('login receipt rejects symlinks and hardlinks before reading', async () => {
 let script; const native=createOfficialTerminal({profileDir:root,resources:root,openPath:async file=>{script=file;return '';}});
 const attempt=await native.login('codex',root); const receipt=path.join(path.dirname(script),'login-'+attempt.attempt_id+'.json');
 const source=path.join(root,'other'); fs.writeFileSync(source,JSON.stringify({schema:'pupu.cli-login-result.v1',attempt_id:attempt.attempt_id,exit_code:0}),{mode:0o600});
 fs.symlinkSync(source,receipt); await expect(native.loginStatus('codex',attempt.attempt_id)).rejects.toThrow(); fs.unlinkSync(receipt);
 fs.linkSync(source,receipt); await expect(native.loginStatus('codex',attempt.attempt_id)).rejects.toThrow();
});

test('login receipt rejects a FIFO without waiting for a writer', async () => {
 let script; const native=createOfficialTerminal({profileDir:root,resources:root,openPath:async file=>{script=file;return '';}});
 const attempt=await native.login('codex',root); const receipt=path.join(path.dirname(script),'login-'+attempt.attempt_id+'.json');
 execFileSync('/usr/bin/mkfifo',[receipt]);
 await expect(native.loginStatus('codex',attempt.attempt_id)).rejects.toThrow();
});

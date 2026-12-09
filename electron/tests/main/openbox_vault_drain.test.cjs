const { createVaultSinkExecutor } = require('../../main/services/memory_vault/vault_sink_executor');
const os = require('os');

const worker = `
let chunks=[]; process.stdin.on('data',x=>chunks.push(x)); process.stdin.on('end',()=>{
  const request=JSON.parse(Buffer.concat(chunks).subarray(4));
  const body=Buffer.from(JSON.stringify({version:1,ok:true,sink_kind:request.sink_kind,result:{}}));
  const header=Buffer.alloc(4); header.writeUInt32BE(body.length); process.stdout.end(Buffer.concat([header,body]));
});`;
const payload = {
  intentId:'pvi1_0123456789abcdef0123456789abcdef', interactionId:'interaction-1',
  ownerChatId:'chat-1', sessionId:'session-1', attemptId:'attempt-1', runId:'run-1', callId:'call-1',
  sinkKind:'shell_secret_env', auditArguments:{action:'run',command:'true',secret_fields:['TOKEN']},
  targetHash:'a'.repeat(64), schemaFingerprint:'', secrets:[{field:'TOKEN',plaintext:'synthetic'}],
};
const error = (code) => Object.assign(new Error(code), {code});

async function closedLease(probes) {
  const calls=[];
  const processKill = (pid, signal) => {
    calls.push({pid,signal});
    if (signal === 0) {
      const next = probes.length > 1 ? probes.shift() : probes[0];
      if (next !== 'present') throw error(next);
    }
  };
  const provider=createVaultSinkExecutor({command:process.execPath,args:['-e',worker,'--','--vault-sink-worker'],dataDir:os.tmpdir(),processKill,platform:'darwin'});
  const lease=await provider.prepare({sinkKind:'shell_secret_env',openbox:true,signal:new AbortController().signal});
  await lease.execute(payload);
  return {lease,calls};
}

describe('OpenBox group drain bounded probes', () => {
  afterEach(() => jest.useRealTimers());
  test.each([['EPERM'], ['present']])('%s then ESRCH waits and succeeds only after absence', async first => {
    const {lease,calls}=await closedLease([first,'ESRCH']);
    jest.useFakeTimers();
    let settled=false;
    const drain=lease.awaitDrained().finally(()=>{settled=true;});
    const verdict=drain.then(()=>null, e=>e.code);
    await Promise.resolve(); await Promise.resolve();
    expect(settled).toBe(false);
    for (let i=0; i<5; i++) { jest.advanceTimersByTime(25); await Promise.resolve(); }
    expect(await verdict).toBeNull();
    expect(calls.filter(call=>call.signal===0)).toHaveLength(2);
    expect(calls.filter(call=>call.signal==='SIGKILL')).toHaveLength(1);
  });
  test.each([['EPERM'], ['present']])('persistent %s times out on the original deadline', async state => {
    const {lease,calls}=await closedLease([state]);
    jest.useFakeTimers();
    const drain=lease.awaitDrained();
    const verdict=drain.then(()=> 'success', e=>e.code);
    for (let i=0; i<205; i++) { jest.advanceTimersByTime(25); await Promise.resolve(); }
    expect(await verdict).toBe('vault_worker_timeout');
    expect(calls.filter(call=>call.signal==='SIGKILL')).toHaveLength(1);
  });
  test('other group probe errors fail immediately', async () => {
    const {lease}=await closedLease(['EACCES']);
    await expect(lease.awaitDrained()).rejects.toMatchObject({code:'vault_worker_unavailable'});
  });
  test('does not accept a later ESRCH after the deadline', async () => {
    const {lease,calls}=await closedLease(['EPERM','ESRCH']);
    jest.useFakeTimers();
    const verdict=lease.awaitDrained().then(()=> 'success', e=>e.code);
    await Promise.resolve(); await Promise.resolve();
    jest.advanceTimersByTime(5001);
    await Promise.resolve();
    expect(await verdict).toBe('vault_worker_timeout');
    expect(calls.filter(call=>call.signal===0)).toHaveLength(1);
  });
});

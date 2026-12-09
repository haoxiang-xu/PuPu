const {createCancelCoordinator}=require('../../main/services/openbox/cancel_coordinator');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('a restart with no in-memory entry delegates Stop to the durable owner',async()=>{
 const c=createCancelCoordinator(),p={chat_id:'c',run_id:'r'};
 const abort=jest.fn(async()=>({schema:'openbox.offline.cancel.v1',status:'unknown',cleanup:'unconfirmed',effects:'unknown'}));
 await expect(c.cancel(p,'codex',abort)).resolves.toMatchObject({status:'unknown'});
 expect(abort).toHaveBeenCalledTimes(1);
});
test('uncertain Stop can be retried without lifting the local fence',async()=>{
 const c=createCancelCoordinator(),p={chat_id:'c',run_id:'r'};let release;
 const start=c.start(p,'codex',()=>c.dispatch(p,'codex',()=>new Promise(r=>{release=r}))); await tick();
 const abort=jest.fn().mockResolvedValueOnce({status:'unknown',cleanup:'unconfirmed'}).mockResolvedValueOnce({status:'cancelled',cleanup:'confirmed'});
 const first=c.cancel(p,'codex',abort);release({run_id:'r'});await start;
 expect((await first).status).toBe('unknown');
 expect((await c.cancel(p,'codex',abort)).status).toBe('cancelled');
 expect(abort).toHaveBeenCalledTimes(2);
 expect(c.isCancelled(p,'codex')).toBe(true);
});
test('delayed preparation cannot dispatch after cancellation',async()=>{
 const c=createCancelCoordinator(); let release; const send=jest.fn(async()=>({ok:true}));
 const start=c.start({chat_id:'c',run_id:'r'},'codex',async()=>{await new Promise(r=>{release=r}); return c.guard({chat_id:'c',run_id:'r'},'codex',send);});
 await tick(); const cancel=c.cancel({chat_id:'c',run_id:'r'},'codex',async()=>({status:'unavailable'})); release();
 await expect(start).rejects.toThrow('OPENBOX_STOPPED_BEFORE_DISPATCH');
 await expect(cancel).resolves.toMatchObject({status:'cancelled',cleanup:'confirmed',effects:'unchanged'}); expect(send).not.toHaveBeenCalled();
});
test('inflight start acknowledged late is still cancelled exactly once',async()=>{
 const c=createCancelCoordinator();let release; const p={chat_id:'c',run_id:'r'};
 const start=c.start(p,'codex',async()=>new Promise(r=>{release=r})); await tick();
 const abort=jest.fn(async()=>({schema:'openbox.offline.cancel.v1',status:'cancelled',cleanup:'confirmed',effects:'unknown'}));
 const stopped=c.cancel(p,'codex',abort); release({run_id:'r'}); await start;
 await expect(stopped).resolves.toMatchObject({status:'cancelled',effects:'unknown'}); expect(abort).toHaveBeenCalledTimes(1);
});

test('timed-out cancellation retains fence until delayed preparation settles',async()=>{
 jest.useFakeTimers();
 try {
  const c=createCancelCoordinator(),p={chat_id:'c',run_id:'r'};let release;
  const start=c.start(p,'codex',async()=>{await new Promise(r=>{release=r});return c.guard(p,'codex',()=>{throw new Error('unexpected dispatch');});});
  await Promise.resolve(); const cancel=c.cancel(p,'codex',async()=>({status:'unavailable'}));
  await Promise.resolve(); jest.advanceTimersByTime(5001); expect((await cancel).status).toBe('unknown');
  release(); await expect(start).rejects.toThrow('OPENBOX_STOPPED_BEFORE_DISPATCH');
 } finally {jest.useRealTimers();}
});

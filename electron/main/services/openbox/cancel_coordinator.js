// Main-only per-run fence. Renderer cannot supply or clear these records.
const keyFor = (value, engine) => {
  if (!value || typeof value.chat_id !== 'string' || !value.chat_id || typeof value.run_id !== 'string' || !value.run_id || !['codex','claude'].includes(engine)) throw new Error('OPENBOX_TOOLS_UNAVAILABLE');
  return JSON.stringify([engine,value.chat_id,value.run_id]);
};
const unknown = effects => ({schema:'openbox.offline.cancel.v1',status:'unknown',cleanup:'unconfirmed',effects});
function createCancelCoordinator() {
  const entries = new Map();
  const isCancelled = (value, engine) => entries.get(keyFor(value, engine))?.cancelled === true;
  const guard = (value, engine, next) => {
    if (isCancelled(value,engine)) throw new Error('OPENBOX_STOPPED_BEFORE_DISPATCH');
    return next();
  };
  const dispatch = (value,engine,next) => guard(value,engine,() => {
    const entry=entries.get(keyFor(value,engine));
    if (entry) entry.dispatched=true;
    return next();
  });
  const start = (value, engine, next) => {
    const key=keyFor(value,engine);
    if (entries.has(key) || entries.size >= 256) throw new Error('OPENBOX_TOOLS_UNAVAILABLE');
    const entry={cancelled:false}; entries.set(key,entry);
    entry.promise=Promise.resolve().then(next);
    entry.promise.then(()=>{entry.settled=true;},()=>{entry.settled=true; if(!entry.dispatched && entries.get(key)===entry) entries.delete(key);});
    return entry.promise;
  };
  const cancel = async (value,engine,abort) => {
    const entry=entries.get(keyFor(value,engine));
    if (!entry) {
      // After Main restart only the durable owner can resolve this RID.
      try { return await abort(); } catch (_) { return unknown('unknown'); }
    }
    if (entry.cancelPromise) return entry.cancelPromise;
    entry.cancelled=true;
    entry.cancelPromise=(async()=>{
      let result; try {result=await abort();} catch (_) {result=unknown('unknown');}
      let settled=false;
      let timer;
      await Promise.race([entry.promise.catch(()=>{}).then(()=>{settled=true;}),new Promise(resolve=>{timer=setTimeout(resolve,5000);})]);
      clearTimeout(timer);
      if (!settled) return unknown('unknown');
      if (result?.status==='unavailable' && !entry.dispatched) return {schema:'openbox.offline.cancel.v1',status:'cancelled',cleanup:'confirmed',effects:'unchanged'};
      if (result?.status==='unavailable') return unknown('unknown');
      return result || unknown('unknown');
    })().then(result => {
      // Preserve the local fence, but permit a later Stop to reconcile an
      // uncertain delivery against the same durable RID.
      if (result?.status === 'unknown' || result?.status === 'unavailable' || result?.cleanup === 'unconfirmed') entry.cancelPromise = null;
      return result;
    }).finally(()=>{if(entry.settled && !entry.dispatched && entries.get(keyFor(value,engine))===entry) entries.delete(keyFor(value,engine));});
    return entry.cancelPromise;
  };
  const retire = (value,engine) => entries.delete(keyFor(value,engine));
  return {start,cancel,guard,dispatch,isCancelled,retire};
}
module.exports={createCancelCoordinator};

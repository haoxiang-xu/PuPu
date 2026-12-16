async function boundedJson(response, limit) {
  const declared = response.headers?.get?.('content-length');
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > limit)) throw new Error('OPENBOX_MEDIA_UNAVAILABLE');
  const reader = response.body?.getReader?.();
  if (!reader) throw new Error('OPENBOX_MEDIA_UNAVAILABLE');
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read(); if (done) break;
      size += value.byteLength; if (size > limit) throw new Error('OPENBOX_MEDIA_UNAVAILABLE');
      chunks.push(Buffer.from(value));
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  if (!response.ok) throw new Error('OPENBOX_MEDIA_UNAVAILABLE');
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch (_) { throw new Error('OPENBOX_MEDIA_UNAVAILABLE'); }
}
module.exports = { boundedJson };

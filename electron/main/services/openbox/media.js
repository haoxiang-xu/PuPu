const { createHash, randomBytes } = require('node:crypto');
const { TextDecoder, isDeepStrictEqual } = require('node:util');
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === keys.slice().sort().join(',');
const bounded = (value, max) => typeof value === 'string' && value.length > 0
  && Buffer.byteLength(value) <= max && !/[\x00-\x1f\x7f]/.test(value);
const fail = () => new Error('OPENBOX_MEDIA_UNAVAILABLE');

// Renderer supplies only bytes from the existing attachment store, never a
// filesystem path. A prepared lease is bound to one chat and one run.
const validArtifact = (ref, meta, run) => {
  let preview; try { preview = JSON.parse(ref?.preview); } catch (_) { return false; }
  return exact(preview, ['id','name','operation_id']) && preview.id === meta.id && preview.name === meta.name && preview.operation_id === run
  && exact(ref, ['schema','ref','media_type','byte_length','sha256','preview'])
  && ref.schema === 'unchain.artifact_ref.v1' && exact(ref.ref, ['schema','kind','id','revision','fragment'])
  && ref.ref.schema === 'unchain.resource_ref.v1' && ref.ref.kind === 'artifact'
  && /^artifact-[0-9a-f]{64}$/.test(ref.ref.id) && ref.ref.revision === 1 && ref.ref.fragment === ''
  && ref.media_type === meta.mime_type && ref.byte_length === meta.size && ref.sha256 === meta.sha256
  && bounded(ref.preview, 2048);
};

function createOfflineMedia({ delegate, unchain, pdfRenderer, imageValidator, getCapabilities }) {
  const leases = new Map();
  const prepare = async value => {
    if (!exact(value, ['chat_id', 'run_id', 'engine', 'attachments']) || !bounded(value.chat_id, 160)
      || !bounded(value.run_id, 160) || !['codex','claude'].includes(value.engine) || !Array.isArray(value.attachments)
      || !value.attachments.length || value.attachments.length > 16) throw fail();
    const ids = new Set(); let total = 0;
    const parts = value.attachments.map(item => {
      if (!exact(item, ['id', 'name', 'mime_type', 'data_base64']) || !bounded(item.id, 160)
        || !bounded(item.name, 255) || !bounded(item.mime_type, 128) || ids.has(item.id)
        || typeof item.data_base64 !== 'string' || item.data_base64.length > 11184812
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(item.data_base64)) throw fail();
      ids.add(item.id);
      const bytes = Buffer.from(item.data_base64, 'base64');
      if (!bytes.length || bytes.length > (item.mime_type === 'application/pdf' ? 8 : 4) * 1024 * 1024 || bytes.toString('base64') !== item.data_base64) throw fail();
      total += bytes.length; if (total > 8 * 1024 * 1024) throw fail();
      let type;
      if (item.mime_type === 'image/png' && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) type = 'image';
      else if (item.mime_type === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) type = 'image';
      else if (item.mime_type === 'text/plain') {
        try { const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes); if (decoded.includes('\0')) throw fail(); }
        catch (_) { throw fail(); }
        type = 'text';
      } else if (item.mime_type === 'application/pdf' && bytes.subarray(0,5).toString('ascii') === '%PDF-' && typeof pdfRenderer === 'function') type = 'pdf';
      else throw fail();
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      return { part: { type, name: item.name, mime_type: item.mime_type, data_base64: item.data_base64, sha256, attachment_id: item.id, source_sha256: sha256, page_number: null },
        meta: { id: item.id, name: item.name, mime_type: item.mime_type, size: bytes.length, sha256 } };
    });
    let features, caps;
    try { features = await unchain.openboxFeatures(); caps = await getCapabilities(value.engine); } catch (_) { throw fail(); }
    if (features?.media_artifacts !== 1 || !caps || caps.schema !== 'openbox.offline.media-capabilities.v1') throw fail();
    if (parts.some(item => item.part.type === 'image') && (!caps.image || typeof imageValidator !== 'function'
      || (value.engine === 'codex' && caps.model_image_guard !== 'adapter'))) throw fail();
    for (const item of parts) if (item.part.type === 'image') await imageValidator(Buffer.from(item.part.data_base64, 'base64'), item.meta.mime_type);
    for (const [key, lease] of leases) if (lease.expires <= Date.now()) leases.delete(key);
    if (leases.size >= 32) throw fail();
    const store = async (meta, content) => {
      const result = await unchain.openboxAttachment('put', { schema:'openbox.attachment.put.v1', chat_id:value.chat_id, operation_id:value.run_id, ...meta, content_base64:content });
      if (!exact(result, ['schema','artifact_ref','id','name','mime_type','size','sha256']) || result.schema !== 'openbox.attachment.stored.v1'
        || Object.keys(meta).some(key => result[key] !== meta[key]) || !validArtifact(result.artifact_ref, meta, value.run_id)) throw fail();
      return { ...meta, artifact_ref:result.artifact_ref };
    };
    // Render and validate the whole batch before persisting any artifact.
    const plans = []; let partCount = 0, partBytes = 0;
    for (const item of parts) {
      if (item.part.type !== 'pdf') {
        plans.push({ original:item, pages:null }); partCount += 1; partBytes += item.meta.size; continue;
      }
      const pages = await pdfRenderer(Buffer.from(item.part.data_base64, 'base64'));
      if (!Array.isArray(pages) || !pages.length || pages.length > 12) throw fail();
      if (value.engine === 'claude' && caps.native_pdf) {
        if (item.meta.size > caps.max_part_bytes) throw fail();
        plans.push({ original:item, pages:null, nativePdf:true }); partCount += 1; partBytes += item.meta.size; continue;
      }
      if (!caps.image || (value.engine === 'codex' && caps.model_image_guard !== 'adapter')) throw fail();
      const checked = pages.map((bytes, index) => {
        if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 4 * 1024 * 1024 || !bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) throw fail();
        const page_number = index + 1, sha256 = createHash('sha256').update(bytes).digest('hex');
        const idHash = createHash('sha256').update(JSON.stringify([item.meta.id, page_number, sha256])).digest('hex');
        partCount += 1; partBytes += bytes.length;
        return { bytes, page_number, meta:{ id:`derived-${idHash}`, name:`derived-${idHash}.png`, mime_type:'image/png', size:bytes.length, sha256 } };
      });
      plans.push({ original:item, pages:checked });
    }
    if (partCount > 16 || partBytes > 8 * 1024 * 1024) throw fail();
    const stored = [], prompt = [], derived = [];
    for (const plan of plans) {
      const item = plan.original, original = await store(item.meta, item.part.data_base64); stored.push(original);
      if (!plan.pages) { prompt.push({ meta:original, attachment_id:original.id, source_sha256:original.sha256, page_number:null }); continue; }
      for (const itemPage of plan.pages) {
        const page = await store(itemPage.meta, itemPage.bytes.toString('base64'));
        prompt.push({ meta:page, attachment_id:original.id, source_sha256:original.sha256, page_number:itemPage.page_number });
        derived.push({ attachment_id:original.id, source_sha256:original.sha256, page_number:itemPage.page_number, sha256:page.sha256, mime_type:'image/png', size:page.size, artifact_ref:page.artifact_ref });
      }
    }
    const token = randomBytes(24).toString('hex');
    leases.set(token, { chat:value.chat_id, run:value.run_id, engine:value.engine, prompt, expires:Date.now() + 5 * 60 * 1000 });
    return { schema:'openbox.media.prepare.v1', token, attachments:stored, ...(derived.length ? { media_parts:derived } : {}) };
  };
  const read = async value => {
    if (!exact(value, ['chat_id','operation_id','id','name','mime_type','size','sha256','artifact_ref'])
      || !bounded(value.chat_id,160) || !bounded(value.operation_id,160) || !bounded(value.id,160) || !bounded(value.name,255)
      || !['image/png','image/jpeg','application/pdf','text/plain'].includes(value.mime_type) || !Number.isSafeInteger(value.size) || value.size < 1 || value.size > 8 * 1024 * 1024
      || !/^[0-9a-f]{64}$/.test(value.sha256) || !validArtifact(value.artifact_ref,value,value.operation_id)) throw fail();
    let features; try { features = await unchain.openboxFeatures(); } catch (_) { throw fail(); }
    if (features?.media_artifacts !== 1) throw fail();
    const result = await unchain.openboxAttachment('read', { schema:'openbox.attachment.read.v1', ...value });
    if (!exact(result,['schema','artifact_ref','id','name','mime_type','size','sha256','content_base64'])
      || result.schema !== 'openbox.attachment.read-result.v1' || !isDeepStrictEqual(result.artifact_ref,value.artifact_ref)
      || ['id','name','mime_type','size','sha256'].some(key => result[key] !== value[key])
      || typeof result.content_base64 !== 'string' || result.content_base64.length > 11184812) throw fail();
    const bytes = Buffer.from(result.content_base64,'base64');
    if (bytes.length !== value.size || bytes.toString('base64') !== result.content_base64 || createHash('sha256').update(bytes).digest('hex') !== value.sha256) throw fail();
    return { type:value.mime_type === 'application/pdf' ? 'pdf' : value.mime_type === 'text/plain' ? 'text_file' : 'image',
      source:{type:'base64',media_type:value.mime_type,data:result.content_base64,filename:value.name} };
  };
  const request = async (action, payload, engine) => {
    if (payload && Object.hasOwn(payload, 'prompt_parts')) throw fail();
    if (!payload || !Object.hasOwn(payload, 'media_token')) return delegate(action, payload, engine);
    if (action !== 'start' || Object.hasOwn(payload, 'prompt_parts')) throw fail();
    const { media_token: token, ...rest } = payload;
    const lease = leases.get(token);
    if (!lease || lease.expires <= Date.now() || lease.chat !== rest.chat_id || lease.run !== rest.run_id || lease.engine !== engine) throw fail();
    const parts = [];
    for (const entry of lease.prompt) {
      const meta = entry.meta;
      const result = await unchain.openboxAttachment('read', { schema:'openbox.attachment.read.v1', chat_id:lease.chat, operation_id:lease.run, ...meta });
      if (!exact(result, ['schema','artifact_ref','id','name','mime_type','size','sha256','content_base64']) || result.schema !== 'openbox.attachment.read-result.v1'
        || Object.keys(meta).some(key => key !== 'artifact_ref' && result[key] !== meta[key]) || !validArtifact(result.artifact_ref, meta, lease.run)
        || !isDeepStrictEqual(result.artifact_ref, meta.artifact_ref) || typeof result.content_base64 !== 'string' || result.content_base64.length > 5592408) throw fail();
      const bytes = Buffer.from(result.content_base64, 'base64');
      if (bytes.toString('base64') !== result.content_base64 || bytes.length !== meta.size || createHash('sha256').update(bytes).digest('hex') !== meta.sha256) throw fail();
      parts.push({ type:meta.mime_type === 'text/plain' ? 'text' : meta.mime_type === 'application/pdf' ? 'pdf' : 'image', name:meta.name, mime_type:meta.mime_type, data_base64:result.content_base64, sha256:meta.sha256, attachment_id:entry.attachment_id, source_sha256:entry.source_sha256, page_number:entry.page_number });
    }
    // Retain exact lease for the Host's idempotent same-run replay, never for a different run.
    return delegate(action, { ...rest, prompt_parts: parts }, engine);
  };
  return { prepare, read, request, close: () => leases.clear() };
}
module.exports = { createOfflineMedia };

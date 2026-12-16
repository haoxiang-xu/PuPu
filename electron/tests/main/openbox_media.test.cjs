const { createOfflineMedia } = require('../../main/services/openbox/media');
const artifact = (x) => ({ schema:'unchain.artifact_ref.v1', ref:{schema:'unchain.resource_ref.v1',kind:'artifact',id:'artifact-'+'a'.repeat(64),revision:1,fragment:''},media_type:x.mime_type,byte_length:x.size,sha256:x.sha256,preview:JSON.stringify({id:x.id,name:x.name,operation_id:x.operation_id}) });
const setup = (pdfRenderer) => {
  const blobs=new Map();
  const unchain={openboxFeatures:jest.fn(async()=>({media_artifacts:1})),openboxAttachment:jest.fn(async (action,x) => {
    if(action==='put'){ const {schema,chat_id,operation_id,content_base64,...meta}=x; const out={schema:'openbox.attachment.stored.v1',artifact_ref:artifact(x),...meta}; blobs.set(x.id,{...out,content_base64});return out; }
    return {...blobs.get(x.id),schema:'openbox.attachment.read-result.v1'};
  })};
  const delegate=jest.fn(async (_action,payload)=>payload);
  const imageValidator=jest.fn(async()=>{});
  const getCapabilities=jest.fn(async()=>({schema:'openbox.offline.media-capabilities.v1',image:true,native_pdf:false,model_image_guard:'adapter',max_part_bytes:4194304,max_total_bytes:8388608,max_parts:16}));
  return {unchain,delegate,getCapabilities,imageValidator,service:createOfflineMedia({unchain,delegate,pdfRenderer,imageValidator,getCapabilities})};
};
const input={chat_id:'chat',run_id:'run',engine:'codex',attachments:[{id:'one',name:'note.txt',mime_type:'text/plain',data_base64:Buffer.from('hello').toString('base64')}]};
test('persists original bytes and resolves verified parts for the bound run',async()=>{
 const {service,delegate,unchain}=setup(); const prepared=await service.prepare(input);
 expect(prepared.attachments[0]).toHaveProperty('artifact_ref');
 expect(JSON.stringify(prepared)).not.toContain(input.attachments[0].data_base64);
 const out=await service.request('start',{chat_id:'chat',run_id:'run',text:'hi',media_token:prepared.token},'codex');
 expect(out.prompt_parts[0]).toMatchObject({type:'text',attachment_id:'one',data_base64:input.attachments[0].data_base64,page_number:null});
 expect(unchain.openboxAttachment.mock.calls.map(x=>x[0])).toEqual(['put','read']); expect(delegate).toHaveBeenCalledTimes(1);
 await expect(service.request('start',{chat_id:'other',run_id:'run',media_token:prepared.token},'codex')).rejects.toThrow('OPENBOX_MEDIA_UNAVAILABLE');
 await expect(service.request('start',{chat_id:'chat',run_id:'run',prompt_parts:[]},'codex')).rejects.toThrow('OPENBOX_MEDIA_UNAVAILABLE');
});
test.each([
 {id:'one',name:'a',mime_type:'image/png',data_base64:Buffer.from('not png').toString('base64')},
 {id:'one',name:'a',mime_type:'text/plain',data_base64:Buffer.from([0xff]).toString('base64')},
 {id:'one',name:'a',mime_type:'application/pdf',data_base64:Buffer.from('%PDF-1').toString('base64')},
])('rejects invalid or unavailable inputs before persisting',async attachment=>{
 const {service,unchain}=setup(); await expect(service.prepare({...input,attachments:[attachment]})).rejects.toThrow('OPENBOX_MEDIA_UNAVAILABLE'); expect(unchain.openboxAttachment).not.toHaveBeenCalled();
});


test('stores each derived PDF page and preserves source lineage', async () => {
 const page=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.from('page')]);
 const {service,unchain}=setup(jest.fn(async()=>[page,page]));
 const inputPdf={chat_id:'chat',run_id:'run',engine:'codex',attachments:[{id:'pdf-1',name:'report.pdf',mime_type:'application/pdf',data_base64:Buffer.from('%PDF-1.7\nfixture').toString('base64')}]};
 const prepared=await service.prepare(inputPdf);
 expect(prepared.attachments).toHaveLength(1); expect(prepared.media_parts).toHaveLength(2);
 expect(prepared.media_parts.map(x=>x.page_number)).toEqual([1,2]);
 expect(prepared.media_parts.every(x=>x.attachment_id==='pdf-1' && x.source_sha256===prepared.attachments[0].sha256)).toBe(true);
 const out=await service.request('start',{chat_id:'chat',run_id:'run',media_token:prepared.token},'codex');
 expect(out.prompt_parts.map(x=>x.page_number)).toEqual([1,2]);
 expect(out.prompt_parts.every(x=>x.attachment_id==='pdf-1' && x.source_sha256===prepared.attachments[0].sha256)).toBe(true);
 expect(unchain.openboxAttachment.mock.calls.filter(x=>x[0]==='put')).toHaveLength(3);
});

test('missing backend feature refuses media before storing',async()=>{
 const {service,unchain}=setup(); unchain.openboxFeatures.mockResolvedValue({media_artifacts:null});
 await expect(service.prepare(input)).rejects.toThrow('OPENBOX_MEDIA_UNAVAILABLE');
 expect(unchain.openboxAttachment).not.toHaveBeenCalled();
});
test('changed verified artifact bytes never reach Host',async()=>{
 const {service,unchain,delegate}=setup(); const prepared=await service.prepare(input);
 const previous=unchain.openboxAttachment.getMockImplementation();
 unchain.openboxAttachment.mockImplementation(async (action,value)=>{ const result=await previous(action,value); return action==='read'?{...result,content_base64:Buffer.from('changed').toString('base64')}:result; });
 await expect(service.request('start',{chat_id:'chat',run_id:'run',media_token:prepared.token},'codex')).rejects.toThrow('OPENBOX_MEDIA_UNAVAILABLE');
 expect(delegate).not.toHaveBeenCalled();
});

test('history recovers original bytes only through the verified bound artifact',async()=>{
 const {service}=setup(); const result=await service.prepare(input); const meta=result.attachments[0];
 const payload=await service.read({chat_id:'chat',operation_id:'run',...meta});
 expect(payload).toEqual({type:'text_file',source:{type:'base64',media_type:'text/plain',data:'aGVsbG8=',filename:'note.txt'}});
 await expect(service.read({chat_id:'chat',operation_id:'other',...meta})).rejects.toThrow('OPENBOX_MEDIA_UNAVAILABLE');
});

test('failed PDF conversion rejects whole batch before any artifact put',async()=>{
 const {service,unchain}=setup(jest.fn(async()=>{throw new Error('invalid PDF');}));
 const pdf={id:'pdf',name:'x.pdf',mime_type:'application/pdf',data_base64:Buffer.from('%PDF-bad').toString('base64')};
 await expect(service.prepare({...input,attachments:[...input.attachments,pdf]})).rejects.toThrow();
 expect(unchain.openboxAttachment).not.toHaveBeenCalled();
});

test('Claude native PDF is validated first and remains original artifact',async()=>{
 const page=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.from('page')]);
 const render=jest.fn(async()=>[page]);const {service,getCapabilities,unchain}=setup(render);
 getCapabilities.mockResolvedValue({schema:'openbox.offline.media-capabilities.v1',image:true,native_pdf:true,model_image_guard:'unknown',max_part_bytes:4194304,max_total_bytes:8388608,max_parts:16});
 const prepared=await service.prepare({chat_id:'chat',run_id:'run',engine:'claude',attachments:[{id:'pdf',name:'x.pdf',mime_type:'application/pdf',data_base64:Buffer.from('%PDF-test').toString('base64')}]});
 expect(render).toHaveBeenCalledTimes(1); expect(prepared.media_parts).toBeUndefined();
 const sent=await service.request('start',{chat_id:'chat',run_id:'run',media_token:prepared.token},'claude');
 expect(sent.prompt_parts[0]).toMatchObject({type:'pdf',attachment_id:'pdf',page_number:null,mime_type:'application/pdf'});
 expect(unchain.openboxAttachment.mock.calls.filter(x=>x[0]==='put')).toHaveLength(1);
 await expect(service.request('start',{chat_id:'chat',run_id:'run',media_token:prepared.token},'codex')).rejects.toThrow('OPENBOX_MEDIA_UNAVAILABLE');
});


test('image must pass real decoder seam before any artifact is stored',async()=>{
 const {service,unchain,imageValidator}=setup(); imageValidator.mockRejectedValueOnce(new Error('corrupt'));
 const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.from('invalid')]);
 await expect(service.prepare({...input,attachments:[{id:'png',name:'bad.png',mime_type:'image/png',data_base64:png.toString('base64')}]})).rejects.toThrow();
 expect(imageValidator).toHaveBeenCalledTimes(1); expect(unchain.openboxAttachment).not.toHaveBeenCalled();
});

test('Codex image with an unknown model guard is rejected before persistence',async()=>{
 const {service,getCapabilities,unchain}=setup();getCapabilities.mockResolvedValue({schema:'openbox.offline.media-capabilities.v1',image:true,native_pdf:false,model_image_guard:'unknown',max_part_bytes:4194304,max_total_bytes:8388608,max_parts:16});
 const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.from('image')]);
 await expect(service.prepare({...input,attachments:[{id:'png',name:'a.png',mime_type:'image/png',data_base64:png.toString('base64')}]})).rejects.toThrow('OPENBOX_MEDIA_UNAVAILABLE');
 expect(unchain.openboxAttachment).not.toHaveBeenCalled();
});

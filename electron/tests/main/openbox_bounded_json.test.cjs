const { boundedJson }=require('../../main/services/openbox/bounded_json');
const response=(chunks,ok=true,length=null)=>({ok,headers:{get:()=>length},body:{getReader:()=>{let i=0;return {read:async()=>i<chunks.length?{value:Buffer.from(chunks[i++]),done:false}:{done:true},cancel:jest.fn(async()=>{})};}}});
test('accepts streamed JSON greater than four MiB inside the explicit bound',async()=>{
 const value='x'.repeat(4*1024*1024+1); expect((await boundedJson(response([JSON.stringify({value})]),12*1024*1024)).value.length).toBe(value.length);
});
test('rejects oversized or unsuccessful responses',async()=>{
 await expect(boundedJson(response(['{}'],true,'200'),100)).rejects.toThrow('OPENBOX_MEDIA_UNAVAILABLE');
 await expect(boundedJson(response(['x'.repeat(101)]),100)).rejects.toThrow('OPENBOX_MEDIA_UNAVAILABLE');
 await expect(boundedJson(response(['{}'],false),100)).rejects.toThrow('OPENBOX_MEDIA_UNAVAILABLE');
});

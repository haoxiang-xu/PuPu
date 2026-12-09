const { createHash }=require('node:crypto');
const { createOfflineSkills }=require('../../main/services/openbox/skills');
const identity={source:'project-agents',source_id:'/authorized/.agents/skills/demo/SKILL.md',name:'demo'};
const inventory_revision='sha256:'+'1'.repeat(64), skill_revision='sha256:'+'2'.repeat(64);
let choice;
const canonical=value=>JSON.stringify(value,function(_,v){return v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0)):v;});
const digest=x=>createHash('sha256').update(x).digest('hex');
const makeBundle=()=>{const body='do task';const core={identity,inventory_revision,skill_revision,body_sha256:digest(body),resources:[{path:'SKILL.md',size:7,sha256:digest(body)}],scripts:[]};const bundle_digest='sha256:'+digest(canonical(core));const artifact_ref={schema:'unchain.artifact_ref.v1',ref:{schema:'unchain.resource_ref.v1',kind:'artifact',id:'artifact-'+'b'.repeat(64),revision:1,fragment:''},media_type:'application/vnd.openbox.skill-bundle+json',byte_length:100,sha256:'c'.repeat(64),preview:JSON.stringify({bundle_digest,operation_id:'run'})};return {schema:'openbox.skill.bundle.v2',...core,body,bundle_digest,lease_id:'a'.repeat(48),artifact_ref};};
choice={identity,inventory_revision,skill_revision,bundle_digest:makeBundle().bundle_digest};
const create=()=>{
 const host={enabled:true,skillEnabled:true,request:jest.fn(async()=>({run_id:'run'}))};
 const unchain={openboxFeatures:jest.fn(async()=>({skill_bundle:2,skill_scripts:1})),getMisoSkillInventoryPayload:jest.fn(async()=>({schema:'pupu.skill_inventory.v1',revision:inventory_revision,skills:[{...identity,user_invocable:true}]})),openboxSkillV2:jest.fn(async action=>action==='preview'?{schema:'openbox.skill.preview-result.v2',...choice}:makeBundle())};
 const delegate=jest.fn(async()=>({run_id:'run'}));
 const service=createOfflineSkills({host,unchain,delegate,resolveRoots:ids=>ids.length?['/authorized']:[]});
 return {service,unchain,delegate};
};
const scope={workspace_ids:['ws'],toolkit_ids:[]};
test('discovers and previews only through Main-resolved scope',async()=>{
 const {service,unchain}=create(); await service.inventory(scope);
 expect(unchain.getMisoSkillInventoryPayload).toHaveBeenCalledWith({workspaceRoot:'/authorized',includeUserDirs:false,toolkits:[]});
 expect(await service.preview({...choice,skill_revision:undefined,...scope}).catch(()=>null)).toBeNull();
 await expect(service.preview({identity,inventory_revision,...scope})).resolves.toEqual(choice);
 expect(unchain.openboxSkillV2).toHaveBeenCalledWith('preview',expect.objectContaining({workspace_roots:['/authorized'],skill_workspace_root:'/authorized',include_user_dirs:false}));
});
test('prepares verified bundle before the tool lease and never accepts renderer-owned lease',async()=>{
 const {service,delegate}=create(); const payload={chat_id:'chat',run_id:'run',text:'hello',skill_choice:choice,tool_choice:scope};
 await service.request('start',payload,'codex'); const sent=delegate.mock.calls[0][1];
 expect(sent.skill_lease_id).toBe('a'.repeat(48)); expect(sent.skill_snapshot).not.toHaveProperty('lease_id'); expect(sent.skill_snapshot).not.toHaveProperty('artifact_ref');
 await service.request('start',payload,'codex'); expect(delegate).toHaveBeenCalledTimes(1);
 await expect(service.request('start',{...payload,text:'different'},'codex')).rejects.toThrow('OPENBOX_SKILL_UNAVAILABLE');
 await expect(service.request('start',{...payload,skill_lease_id:'fake'},'codex')).rejects.toThrow('OPENBOX_SKILL_UNAVAILABLE');
});
test('stale or tampered resource manifests fail before dispatch',async()=>{
 const {service,unchain,delegate}=create(); const bad=makeBundle();bad.resources[0].sha256='0'.repeat(64);
 unchain.openboxSkillV2.mockResolvedValueOnce(bad);
 await expect(service.request('start',{chat_id:'chat',run_id:'run',text:'hello',skill_choice:choice,tool_choice:scope},'codex')).rejects.toThrow('OPENBOX_SKILL_UNAVAILABLE');
 expect(delegate).not.toHaveBeenCalled();
});

test('directory Skill supplies its own tool lease without selecting Core',async()=>{
 const {createPupuTools}=require('../../main/services/openbox/tools'); const {service:_,unchain}=create();
 const descriptor={name:'skill_resource_read',description:'Frozen resource',inputSchema:{type:'object'},toolkit_id:'openbox.skill'};
 const host={enabled:true,skillEnabled:true,pupuTools:true,pupuToolsMultiturn:false,request:jest.fn(async()=>({run_id:'run',thread_id:'native'})),executorRequest:jest.fn(async action=>action==='claim'?{claim:null}:{ok:true})};
 unchain.openboxTools=jest.fn(async action=>action==='prepare'?{binding_id:'b'.repeat(48),descriptor_digest:'c'.repeat(64),tools:[descriptor],unsupported:[]}:{state:'closed'});
 const tools=createPupuTools({host,unchain,delegate:host.request,settings:{getBootstrapSnapshot:()=>({namespaces:{runtime:{workspaces:[{id:'ws',path:'/authorized'}]}}})},runtime:{validateWorkspaceRootPath:()=>({valid:true,resolvedPath:'/authorized'})},realpath:p=>p});
 const skills=createOfflineSkills({host,unchain,delegate:tools.request,resolveRoots:tools.resolveRoots});
 await skills.request('start',{chat_id:'chat',run_id:'run',text:'go',skill_choice:choice,tool_choice:scope},'codex');
 expect(unchain.openboxTools).toHaveBeenCalledWith('prepare',expect.objectContaining({toolkit_ids:[],skill_lease_id:'a'.repeat(48)}));
 expect(host.request.mock.calls.find(([action])=>action==='start')[1].tool_binding.tools).toEqual([descriptor]);
 tools.close();
});

test('an already claimed skill operation remains unknown and is never dispatched again',async()=>{
 const {service,unchain,delegate}=create(); unchain.openboxSkillV2.mockRejectedValueOnce(Object.assign(new Error('unknown'),{code:'skill_operation_unknown'}));
 const payload={chat_id:'chat',run_id:'run',text:'hello',skill_choice:choice,tool_choice:scope};
 await expect(service.request('start',payload,'codex')).rejects.toThrow('OPENBOX_SKILL_OUTCOME_UNKNOWN');
 await expect(service.request('start',payload,'codex')).rejects.toThrow('OPENBOX_SKILL_OUTCOME_UNKNOWN');
 expect(unchain.openboxSkillV2).toHaveBeenCalledTimes(1);expect(delegate).not.toHaveBeenCalled();
});

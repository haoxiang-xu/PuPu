import { act, renderHook, waitFor } from "@testing-library/react";
import { useOpenboxOffline } from "./use_openbox_offline";

const metadata = {
  auth: "authenticated", metadata_status: "available",
  model_options: [{ id: "native", name: "Native" }], current_model: "native", inspected_model: "native",
  reasoning_option: { id: "reasoning_effort", current_value: "low", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
};
const makeBridge = ({ multiturn = true, rejectAttempt = 0 } = {}) => {
  const events = [];
  const calls = new Map();
  let attempts = 0;
  const bridge = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }], pupu_tools: true, ...(multiturn ? { pupu_tools_multiturn: true } : {}) })),
    inspect: jest.fn(async () => metadata),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) { if (!events.some(item => item.event_id === event.event_id)) events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] };
    }),
    request: jest.fn(async (action, payload) => {
      if (action === "start") {
        attempts += 1;
        if (attempts === rejectAttempt) throw new Error("OPENBOX_EFFORT_UNAVAILABLE");
        calls.set(payload.run_id, { attempt: attempts, decision: null });
        const skill_bundle = payload.skill_choice ? { ...payload.skill_choice, body_sha256:"a".repeat(64), resources:[], scripts:[], artifact_ref:{} } : undefined;
        return { run_id: payload.run_id, thread_id: "same-native", effective_reasoning_effort: payload.reasoning_effort ?? null, ...(skill_bundle ? {skill_bundle} : {}) };
      }
      const call = calls.get(payload.run_id);
      if (!call) return { state: "unknown", approval_history: [] };
      const approval = { id: `approval-${call.attempt}`, tool: "write", arguments: { turn: call.attempt }, interact_type: "confirmation", interact_config: {} };
      if (action === "respond") { call.decision = payload.decision; return { ok: true }; }
      if (!call.decision) return { state: "approval", thread_id: "same-native", approval, approval_history: [], tool_history: [] };
      const receipt = { status: "completed", result: call.decision === "deny" ? { denied: true } : { written: call.attempt } };
      return { state: "completed", thread_id: "same-native", text: `done-${call.attempt}`, effective_reasoning_effort: null,
        approval_history: [{ ...approval, call_id: `call-${call.attempt}`, decision: call.decision, receipt }],
        tool_history: [{ call_id: `call-${call.attempt}`, tool: "write", arguments: approval.arguments, receipt }] };
    }),
  };
  return { bridge, events };
};
const props = () => ({ chatId: "chat", input: "write", gateOutgoingText: async ({ text }) => text, setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex", selectedToolkits: ["core"], selectedWorkspaceIds: ["ws"] });
const ready = async result => {
  await waitFor(() => expect(result.current.historyReady && result.current.officialReady).toBe(true));
  act(() => result.current.setNativeModel("native"));
  await waitFor(() => expect(result.current.officialReady && result.current.reasoningOption).toBeTruthy());
};
const turn = async (result, approvalId, effort, approved) => {
  act(() => result.current.selectReasoningEffort(effort));
  act(() => { result.current.send(); });
  await waitFor(() => expect(result.current.pending[approvalId]).toBeDefined());
  await act(async () => { await result.current.decide({ confirmationId: approvalId, approved }); });
  await waitFor(() => expect(result.current.running).toBe(false));
};
afterEach(() => { delete window.openboxOfflineAPI; window.localStorage.clear(); });

test("negotiated three-turn chat keeps scope, distinct runs, decisions and effort", async () => {
  const { bridge, events } = makeBridge(); window.openboxOfflineAPI = bridge;
  const options = props();
  const { result, rerender } = renderHook(value => useOpenboxOffline(value), { initialProps: options });
  await ready(result);
  await turn(result, "approval-1", "high", true);
  expect(result.current.requiresNewChat).toBe(false);
  rerender({ ...options, selectedToolkits: [], selectedWorkspaceIds: [] });
  await turn(result, "approval-2", "low", false);
  await turn(result, "approval-3", "high", true);
  const starts = bridge.request.mock.calls.filter(([action]) => action === "start").map(([, payload]) => payload);
  expect(new Set(starts.map(item => item.run_id)).size).toBe(3);
  expect(starts.map(item => item.reasoning_effort)).toEqual(["high", "low", "high"]);
  expect(starts.every(item => item.model_id === "native" && JSON.stringify(item.tool_choice) === JSON.stringify({ toolkit_ids: ["core"], workspace_ids: ["ws"] }))).toBe(true);
  expect(events.filter(item => item.event_type === "host.started").map(item => item.payload.thread_id)).toEqual(["same-native", "same-native", "same-native"]);
  const decisions = events.filter(item => item.event_type === "tool.decision");
  expect(decisions.map(item => item.payload.decision)).toEqual(["allow", "deny", "allow"]);
  expect(new Set(decisions.map(item => item.attempt.attempt_id)).size).toBe(3);
  const messages = options.setMessages.mock.calls.map(([value]) => value).filter(Array.isArray).at(-1);
  for (const index of [1, 2, 3]) {
    const frames = messages.find(message => message.content === `done-${index}`).traceFrames;
    expect(frames.map(frame => frame.payload.call_id)).toEqual([`call-${index}`, `call-${index}`]);
  }
});

test("old Host retains one-tool-turn restriction", async () => {
  const { bridge } = makeBridge({ multiturn: false }); window.openboxOfflineAPI = bridge;
  const options = props();
  const { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result); await turn(result, "approval-1", "high", true);
  expect(result.current.requiresNewChat).toBe(true);
  await act(async () => { await result.current.send(); });
  expect(bridge.request.mock.calls.filter(([action]) => action === "start")).toHaveLength(1);
});

test("known predispatch refusal allows retry in same frozen scope", async () => {
  const { bridge } = makeBridge({ rejectAttempt: 2 }); window.openboxOfflineAPI = bridge;
  const options = props();
  const { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result); await turn(result, "approval-1", "high", true);
  act(() => result.current.selectReasoningEffort("low"));
  await act(async () => { await result.current.send(); });
  expect(result.current.uncertain).toBe(false);
  expect(result.current.requiresNewChat).toBe(false);
  await turn(result, "approval-3", "high", true);
  expect(bridge.request.mock.calls.filter(([action]) => action === "start")).toHaveLength(3);
});

test("reopening during second-turn approval resumes that run without redispatch", async () => {
  const { bridge, events } = makeBridge(); window.openboxOfflineAPI = bridge;
  const options = props();
  const first = renderHook(() => useOpenboxOffline(options));
  await ready(first.result);
  await turn(first.result, "approval-1", "high", true);
  act(() => first.result.current.selectReasoningEffort("low"));
  act(() => { first.result.current.send(); });
  await waitFor(() => expect(first.result.current.pending["approval-2"]).toBeDefined());
  const secondRun = bridge.request.mock.calls.filter(([action]) => action === "start")[1][1].run_id;
  const original = bridge.request.getMockImplementation();
  let held = false;
  bridge.request.mockImplementation((action, payload, engine) => {
    if (!held && action === "poll" && payload.run_id === secondRun) { held = true; return new Promise(() => {}); }
    return original(action, payload, engine);
  });
  await waitFor(() => expect(held).toBe(true));
  first.unmount();
  bridge.request.mockImplementation(original);
  const reopened = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(reopened.result.current.pending["approval-2"]).toBeDefined());
  expect(reopened.result.current.toolBinding).toMatchObject({ toolkitIds: ["core"], workspaceIds: ["ws"] });
  await act(async () => { await reopened.result.current.decide({ confirmationId: "approval-2", approved: false }); });
  await waitFor(() => expect(events.some(item => item.event_type === "assistant.message" && item.payload.text === "done-2")).toBe(true));
  expect(bridge.request.mock.calls.filter(([action]) => action === "start")).toHaveLength(2);
  expect(events.filter(item => item.event_type === "tool.decision").map(item => item.payload.decision)).toEqual(["allow", "deny"]);
  reopened.unmount();
});

test("text-only follow-up retains the frozen tool scope without replaying old cards", async () => {
  const { bridge } = makeBridge(); window.openboxOfflineAPI = bridge;
  const options = props();
  const { result, rerender } = renderHook(value => useOpenboxOffline(value), { initialProps: options });
  await ready(result); await turn(result, "approval-1", "high", true);
  const original = bridge.request.getMockImplementation();
  const textRuns = new Set();
  bridge.request.mockImplementation((action, payload, engine) => {
    if (action === "start" && payload.text === "Explain what happened") {
      textRuns.add(payload.run_id);
      return Promise.resolve({ run_id: payload.run_id, thread_id: "same-native", effective_reasoning_effort: payload.reasoning_effort });
    }
    if (action === "poll" && textRuns.has(payload.run_id)) return Promise.resolve({ state: "completed", thread_id: "same-native", text: "Explanation", approval_history: [], tool_history: [] });
    return original(action, payload, engine);
  });
  rerender({ ...options, input: "Explain what happened" });
  await act(async () => { await result.current.send(); });
  const starts = bridge.request.mock.calls.filter(([action]) => action === "start").map(([, payload]) => payload);
  expect(starts).toHaveLength(2);
  expect(starts[1].tool_choice).toEqual({ toolkit_ids: ["core"], workspace_ids: ["ws"] });
  const messages = options.setMessages.mock.calls.map(([value]) => value).filter(Array.isArray).at(-1);
  expect(messages.find(item => item.content === "Explanation").traceFrames).toEqual([]);
});

test("isolated loopback chatTool lane runs multiple turns without an account inspection", async () => {
  const { bridge } = makeBridge();
  bridge.status.mockResolvedValue({ enabled: true, engines: [{ id: "codex", installed: true }], pupu_tools: true, pupu_tools_multiturn: true, fixture_engines: { schema: "openbox.fixture-engines.v1", ids: ["codex"] } });
  window.openboxOfflineAPI = bridge;
  const options = props();
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady && result.current.officialReady).toBe(true));
  expect(result.current.engines[0].fixture).toBe(true);
  await turn(result, "approval-1", "high", true);
  expect(result.current.requiresNewChat).toBe(false);
  await turn(result, "approval-2", "low", false);
  expect(bridge.inspect).not.toHaveBeenCalled();
  const starts = bridge.request.mock.calls.filter(([action]) => action === "start");
  expect(starts).toHaveLength(2);
  expect(starts.every(([, payload]) => !Object.hasOwn(payload, "model_id") && !Object.hasOwn(payload, "reasoning_effort"))).toBe(true);
});

test("a capability discovered by the first start unlocks only later turns", async () => {
  const { bridge } = makeBridge();
  let started = false;
  const original = bridge.request.getMockImplementation();
  bridge.status.mockImplementation(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }], pupu_tools: true, ...(started ? { pupu_tools_multiturn: true } : {}) }));
  bridge.request.mockImplementation((action, payload, engine) => { if (action === "start") started = true; return original(action, payload, engine); });
  window.openboxOfflineAPI = bridge;
  const options = props();
  const { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result); await turn(result, "approval-1", "high", true);
  expect(result.current.pupuToolsMultiturn).toBe(true);
  expect(result.current.requiresNewChat).toBe(false);
  await turn(result, "approval-2", "low", false);
  expect(bridge.request.mock.calls.filter(([action]) => action === "start")).toHaveLength(2);
});


test.each([
  { schema: "openbox.fixture-engines.v1", ids: ["codex"], extra: true },
  { schema: "openbox.fixture-engines.v1", ids: ["codex", "codex"] },
  { schema: "openbox.fixture-engines.v1", ids: ["unknown"] },
  { schema: "old", ids: ["codex"] },
])("malformed fixture metadata cannot advertise an engine", async fixture => {
  const { bridge } = makeBridge();
  bridge.status.mockResolvedValue({ enabled: true, engines: [{ id: "codex", installed: true }], pupu_tools: true, fixture_engines: fixture });
  window.openboxOfflineAPI = bridge;
  const { result } = renderHook(() => useOpenboxOffline(props()));
  await waitFor(() => expect(result.current.engines.length).toBe(1));
  expect(result.current.engines[0].fixture).toBe(false);
});

test("native question uses a separate whole-form response and persists its history", async () => {
  const { bridge, events } = makeBridge();
  const oldRequest = bridge.request.getMockImplementation();
  const question = { schema:"openbox.question.v1", id:"q1", revision:"rev1", session_id:"same-native", tool_call_id:null, message:"Choose", fields:[{key:"choice",kind:"single",title:"Choice",description:"",required:true,options:[{value:"a",label:"A",description:""}],custom_for:null}] };
  let answered = false;
  bridge.request.mockImplementation(async (action, payload, ...rest) => {
    if (action === "question_respond") { answered = true; return {ok:true,replayed:false}; }
    if (action === "poll") return answered
      ? {state:"completed",thread_id:"same-native",text:"done-question",approval_history:[],question:null,question_history:[{question,response:{action:"accept",answers:{choice:"a"}}}]}
      : {state:"question",thread_id:"same-native",approval_history:[],question_supported:true,question,question_history:[]};
    return oldRequest(action,payload,...rest);
  });
  window.openboxOfflineAPI = bridge;
  const options = props(); const {result} = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady && result.current.officialReady).toBe(true));
  act(() => { result.current.send(); });
  await waitFor(() => expect(result.current.pending.q1).toBeDefined());
  await act(async () => { await result.current.decide({confirmationId:"q1",questionResponse:{action:"accept",answers:{choice:"a"}}}); });
  await waitFor(() => expect(result.current.running).toBe(false));
  const responseCall = bridge.request.mock.calls.find(([action]) => action === "question_respond");
  expect(responseCall[1]).toEqual(expect.objectContaining({chat_id:"chat",question_id:"q1",revision:"rev1",action:"accept",answers:{choice:"a"}}));
  expect(responseCall[1]).not.toHaveProperty("approved");
  expect(events.filter(e => e.event_type === "openbox.question.response")).toHaveLength(1);
  expect(events.filter(e => e.event_type === "tool.decision")).toHaveLength(0);
});


test("malformed question acknowledgement marks outcome unknown", async () => {
  const {bridge} = makeBridge(); const original = bridge.request.getMockImplementation();
  const q={schema:"openbox.question.v1",id:"q-bad",revision:"r",session_id:"same-native",tool_call_id:null,message:"?",fields:[]};
  let submitted=false;
  bridge.request.mockImplementation(async (action,payload,...rest) => {
    if (action === "question_respond") { submitted=true; return {ok:true}; }
    if (action === "poll") return submitted ? {state:"unknown",approval_history:[]} : {state:"question",thread_id:"same-native",approval_history:[],question_supported:true,question:q,question_history:[]};
    return original(action,payload,...rest);
  });
  window.openboxOfflineAPI=bridge;
  const options=props(); const {result,unmount}=renderHook(()=>useOpenboxOffline(options));
  await waitFor(()=>expect(result.current.historyReady && result.current.officialReady).toBe(true));
  act(()=>{result.current.send();}); await waitFor(()=>expect(result.current.pending["q-bad"]).toBeDefined());
  await act(async()=>{await result.current.decide({confirmationId:"q-bad",questionResponse:{action:"cancel",answers:{}}});});
  expect(result.current.uncertain).toBe(true);
  expect(result.current.error).toMatch(/unknown/i);
  unmount();
});

test("stores attachment metadata before dispatch and sends only the prepared lease", async () => {
  const {bridge,events}=makeBridge(); window.openboxOfflineAPI=bridge;
  const meta={id:"att-1",name:"note.txt",mime_type:"text/plain",size:5,sha256:"a".repeat(64),artifact_ref:{schema:"unchain.artifact_ref.v1"}};
  bridge.prepareMedia=jest.fn(async()=>({schema:"openbox.media.prepare.v1",token:"opaque",attachments:[meta]}));
  const options={...props(),draftAttachments:[{id:"att-1",name:"note.txt",mimeType:"text/plain"}],setDraftAttachments:jest.fn(),attachmentApi:{hydrateAttachmentPayloads:jest.fn(),resolveAttachmentPayloads:jest.fn(()=>({payloads:[{source:{data:"aGVsbG8="}}],missingAttachmentNames:[]}))}};
  const {result}=renderHook(()=>useOpenboxOffline(options)); await ready(result);
  act(()=>{result.current.send();});
  await waitFor(()=>expect(result.current.pending["approval-1"]).toBeDefined());
  const request=bridge.request.mock.calls.find(([action])=>action==="start")[1];
  expect(request.media_token).toBe("opaque"); expect(JSON.stringify(request)).not.toContain("aGVsbG8=");
  expect(events.find(event=>event.event_type==="user.message").payload.attachments).toEqual([meta]);
  expect(options.setDraftAttachments).toHaveBeenCalled();
  await act(async()=>{await result.current.decide({confirmationId:"approval-1",approved:false});});
  await waitFor(()=>expect(result.current.running).toBe(false));
});

test('unknown old chat does not lock an empty new chat and returning stays fenced', async () => {
  const {bridge}=makeBridge(); const original=bridge.request.getMockImplementation();
  bridge.request.mockImplementation(async (action,payload,...rest)=> action==='poll' ? {state:'unknown',approval_history:[]} : original(action,payload,...rest));
  window.openboxOfflineAPI=bridge;
  const first=props(); const {result,rerender}=renderHook(value=>useOpenboxOffline(value),{initialProps:first});
  await ready(result); act(()=>{result.current.send();}); await waitFor(()=>expect(result.current.uncertain).toBe(true));
  rerender({...first,chatId:'new-chat',selectedModelId:''});
  await waitFor(()=>expect(result.current.uncertain).toBe(false));
  rerender({...first,chatId:'chat'}); await waitFor(()=>expect(result.current.uncertain).toBe(true));
});

test('late old-chat poll failure cannot fence a newer empty chat', async () => {
  const {bridge}=makeBridge(); const original=bridge.request.getMockImplementation(); let rejectPoll;
  bridge.request.mockImplementation(async (action,payload,...rest)=>action==='poll' ? new Promise((_,reject)=>{rejectPoll=reject;}) : original(action,payload,...rest));
  window.openboxOfflineAPI=bridge;
  const first=props(); const {result,rerender}=renderHook(value=>useOpenboxOffline(value),{initialProps:first});
  await ready(result); act(()=>{result.current.send();}); await waitFor(()=>expect(rejectPoll).toBeDefined());
  rerender({...first,chatId:'new-chat',selectedModelId:''}); expect(result.current.running).toBe(false);
  await act(async()=>{rejectPoll(new Error('lost'));});
  expect(result.current.uncertain).toBe(false); expect(result.current.running).toBe(false);
  rerender({...first,chatId:'chat'}); await waitFor(()=>expect(result.current.uncertain).toBe(true));
});

test('selected project Skill uses workspace IDs and stays pinned for following turns',async()=>{
 const {bridge}=makeBridge(); const inv='sha256:'+'1'.repeat(64),rev='sha256:'+'2'.repeat(64);
 const identity={source:'project-agents',source_id:'/fixture/.agents/skills/demo/SKILL.md',name:'demo'}; const bundle_digest='sha256:'+'3'.repeat(64);
 bridge.status.mockResolvedValue({enabled:true,service:'official',engines:[{id:'codex',installed:true}],pupu_tools:true,pupu_tools_multiturn:true,skill_enabled:true});
 bridge.skillInventory=jest.fn(async()=>({schema:'pupu.skill_inventory.v1',revision:inv,diagnostics:[],skills:[{...identity,id:'demo',description:'',aliases:[],model_invocable:true,user_invocable:true,reserved:false}]}));
 bridge.skillPreview=jest.fn(async()=>({identity,inventory_revision:inv,skill_revision:rev,bundle_digest})); window.openboxOfflineAPI=bridge;
 const options=props();const {result}=renderHook(()=>useOpenboxOffline(options)); await ready(result);
 await waitFor(()=>expect(result.current.skills.length).toBe(1)); const key=result.current.skills[0].key;
 await act(async()=>{await result.current.chooseSkill(key);});
 expect(bridge.skillInventory).toHaveBeenCalledWith({workspace_ids:['ws'],toolkit_ids:['core']});
 expect(bridge.skillPreview).toHaveBeenCalledWith(expect.objectContaining({workspace_ids:['ws'],toolkit_ids:['core']}));
 await turn(result,'approval-1','high',true); await turn(result,'approval-2','low',true);
 const starts=bridge.request.mock.calls.filter(([action])=>action==='start').map(([,payload])=>payload);
 expect(starts.map(x=>x.skill_choice)).toEqual([{identity,inventory_revision:inv,skill_revision:rev,bundle_digest},{identity,inventory_revision:inv,skill_revision:rev,bundle_digest}]);
});

test('changed bound Skill instructs the user to choose it in a new chat',async()=>{
 const {bridge}=makeBridge();const inv='sha256:'+'1'.repeat(64),rev='sha256:'+'2'.repeat(64),bundle_digest='sha256:'+'3'.repeat(64);
 const identity={source:'project-agents',source_id:'/fixture/.agents/skills/demo/SKILL.md',name:'demo'};
 bridge.status.mockResolvedValue({enabled:true,service:'official',engines:[{id:'codex',installed:true}],pupu_tools:true,pupu_tools_multiturn:true,skill_enabled:true});
 bridge.skillInventory=jest.fn(async()=>({schema:'pupu.skill_inventory.v1',revision:inv,diagnostics:[],skills:[{...identity,id:'demo',description:'',aliases:[],model_invocable:true,user_invocable:true,reserved:false}]}));
 bridge.skillPreview=jest.fn(async()=>({identity,inventory_revision:inv,skill_revision:rev,bundle_digest}));window.openboxOfflineAPI=bridge;
 const options=props(),{result}=renderHook(()=>useOpenboxOffline(options));await ready(result);await waitFor(()=>expect(result.current.skills.length).toBe(1));
 await act(async()=>{await result.current.chooseSkill(result.current.skills[0].key);});await turn(result,'approval-1','high',true);
 const original=bridge.request.getMockImplementation();bridge.request.mockImplementation(async(action,payload,...rest)=>{if(action==='start')throw new Error('OPENBOX_SKILL_STALE');return original(action,payload,...rest);});
 await act(async()=>{await result.current.send();});
 expect(result.current.error).toMatch(/new chat/i);expect(result.current.uncertain).toBe(false);
});

test('journal reload presents question and tool steps in first-observed order',async()=>{
 const {bridge}=makeBridge(),run='a'.repeat(32),q={schema:'openbox.question.v1',id:'q',revision:'r',session_id:'s',tool_call_id:null,message:'First?',fields:[]};
 const event=(event_type,payload,event_id)=>({event_type,payload,event_id,attempt:{attempt_id:run}});
 const events=[event('user.message',{text:'do it',engine:'codex'},'u'),event('openbox.question',{question:q},'q'),event('openbox.question.response',{question_id:'q',revision:'r',response:{action:'accept',answers:{}}},'qr'),event('openbox.tool.call',{call_id:'read',tool:'read',arguments:{}},'read'),event('openbox.tool.result',{call_id:'read',receipt:{status:'completed'}},'rr'),event('tool.approval',{id:'approval',tool:'write',arguments:{}},'approval'),event('openbox.tool.call',{call_id:'write',tool:'write',arguments:{},approval_id:'approval'},'write'),event('openbox.tool.result',{call_id:'write',receipt:{status:'completed'}},'wr'),event('assistant.message',{text:'done'},'assistant')];
 bridge.history.mockImplementation(async()=>({schema:'openbox.history.page.v1',chat_id:'chat',events}));window.openboxOfflineAPI=bridge;
 const options=props();const {result,unmount}=renderHook(()=>useOpenboxOffline(options));await waitFor(()=>expect(result.current.historyReady).toBe(true));
 const messages=options.setMessages.mock.calls.map(([v])=>v).filter(Array.isArray).at(-1),frames=messages.find(x=>x.content==='done').traceFrames;
 expect(frames.filter(f=>f.type==='tool_call').map(f=>f.payload.tool_name)).toEqual(['Ask user','read','write']);
 expect(frames.map(f=>f.payload.call_id)).toEqual(['q','q','read','read','write','write']);unmount();
});

test('Skill acknowledgement accepts identical identity fields in sidecar JSON key order',async()=>{
 const {bridge}=makeBridge();const inv='sha256:'+'1'.repeat(64),rev='sha256:'+'2'.repeat(64),bundle_digest='sha256:'+'3'.repeat(64);
 const identity={source:'project-agents',source_id:'/fixture/.agents/skills/demo/SKILL.md',name:'demo'};
 bridge.status.mockResolvedValue({enabled:true,service:'official',engines:[{id:'codex',installed:true}],pupu_tools:true,pupu_tools_multiturn:true,skill_enabled:true});
 bridge.skillInventory=jest.fn(async()=>({schema:'pupu.skill_inventory.v1',revision:inv,diagnostics:[],skills:[{...identity,id:'demo',description:'',aliases:[],model_invocable:true,user_invocable:true,reserved:false}]}));
 bridge.skillPreview=jest.fn(async()=>({identity,inventory_revision:inv,skill_revision:rev,bundle_digest}));
 const original=bridge.request.getMockImplementation();bridge.request.mockImplementation(async(action,payload,...rest)=>{const result=await original(action,payload,...rest);if(action==='start'&&result.skill_bundle){const i=result.skill_bundle.identity;result.skill_bundle.identity={name:i.name,source:i.source,source_id:i.source_id};}return result;});
 window.openboxOfflineAPI=bridge;const options=props();const {result}=renderHook(()=>useOpenboxOffline(options));await ready(result);
 await waitFor(()=>expect(result.current.skills.length).toBe(1));await act(async()=>{await result.current.chooseSkill(result.current.skills[0].key);});
 act(()=>{result.current.send();});await waitFor(()=>expect(result.current.pending['approval-1']).toBeDefined());
 expect(result.current.uncertain).toBe(false);await act(async()=>{await result.current.decide({confirmationId:'approval-1',approved:false});});await waitFor(()=>expect(result.current.running).toBe(false));
});

test('Skill acknowledgement with a changed identity remains unknown',async()=>{
 const {bridge}=makeBridge();const inv='sha256:'+'1'.repeat(64),rev='sha256:'+'2'.repeat(64),bundle_digest='sha256:'+'3'.repeat(64);
 const identity={source:'project-agents',source_id:'/fixture/.agents/skills/demo/SKILL.md',name:'demo'};
 bridge.status.mockResolvedValue({enabled:true,service:'official',engines:[{id:'codex',installed:true}],pupu_tools:true,pupu_tools_multiturn:true,skill_enabled:true});
 bridge.skillInventory=jest.fn(async()=>({schema:'pupu.skill_inventory.v1',revision:inv,diagnostics:[],skills:[{...identity,id:'demo',description:'',aliases:[],model_invocable:true,user_invocable:true,reserved:false}]}));
 bridge.skillPreview=jest.fn(async()=>({identity,inventory_revision:inv,skill_revision:rev,bundle_digest}));
 const original=bridge.request.getMockImplementation();bridge.request.mockImplementation(async(action,payload,...rest)=>{const result=await original(action,payload,...rest);if(action==='start'&&result.skill_bundle)result.skill_bundle.identity={...identity,source_id:'/different'};return result;});
 window.openboxOfflineAPI=bridge;const options=props();const {result}=renderHook(()=>useOpenboxOffline(options));await ready(result);
 await waitFor(()=>expect(result.current.skills.length).toBe(1));await act(async()=>{await result.current.chooseSkill(result.current.skills[0].key);});
 act(()=>{result.current.send();});await waitFor(()=>expect(result.current.uncertain).toBe(true));
 expect(result.current.pending['approval-1']).toBeUndefined();expect(bridge.request.mock.calls.filter(([action])=>action==='start')).toHaveLength(1);
});

test('secret gate rejects before history or native dispatch', async () => {
  const { bridge, events } = makeBridge(); window.openboxOfflineAPI = bridge;
  const options = { ...props(), gateOutgoingText: jest.fn(async () => null) };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result);
  await act(async () => { await result.current.send(); });
  expect(options.gateOutgoingText).toHaveBeenCalledWith({ chatId: 'chat', text: 'write' });
  expect(events).toHaveLength(0);
  expect(bridge.request).not.toHaveBeenCalled();
});

test('stored handle replaces secret before history and native dispatch', async () => {
  const { bridge, events } = makeBridge(); window.openboxOfflineAPI = bridge;
  const marker = '<secret-handle label="fixture" handle="pvh1_synthetic"/>';
  const options = { ...props(), input: '{{secret:fixture}}synthetic-value{{/secret}}', gateOutgoingText: jest.fn(async () => marker) };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result);
  act(() => { result.current.send(); });
  await waitFor(() => expect(result.current.pending['approval-1']).toBeDefined());
  const start = bridge.request.mock.calls.find(([action]) => action === 'start')[1];
  expect(start.text).toBe(marker);
  expect(JSON.stringify(events)).not.toContain('synthetic-value');
  await act(async () => { await result.current.decide({confirmationId:'approval-1',approved:false}); });
});

test('stop during media preparation fences later model dispatch', async () => {
  const {bridge}=makeBridge(); const old=bridge.status;
  bridge.status=jest.fn(async()=>({...await old(),pupu_tools_cancel:1}));
  let release; bridge.prepareMedia=jest.fn(()=>new Promise(resolve=>{release=resolve;}));
  const attachment={id:'image',name:'x.png',mimeType:'image/png'};
  const attachmentApi={hydrateAttachmentPayloads:jest.fn(async()=>{}),resolveAttachmentPayloads:()=>({missingAttachmentNames:[],payloads:[{source:{data:'eA=='}}]})};
  window.openboxOfflineAPI=bridge;
  const options={...props(),draftAttachments:[attachment],attachmentApi};
  const {result}=renderHook(()=>useOpenboxOffline(options));
  await ready(result); act(()=>{result.current.send();}); await waitFor(()=>expect(release).toBeDefined());
  await act(async()=>{await result.current.stop();});
  release({schema:'openbox.media.prepare.v1',token:'lease',attachments:[{}]});
  await waitFor(()=>expect(result.current.running).toBe(false));
  expect(bridge.request.mock.calls.filter(([action])=>action==='start')).toHaveLength(0);
});

test('refreshes installed CLI engines when the sidecar becomes ready', async () => {
 const {bridge}=makeBridge(); let readyState=false;
 bridge.status=jest.fn(async()=>({enabled:true,engines:[{id:'codex',installed:readyState}],pupu_tools:true,fixture_engines:{schema:'openbox.fixture-engines.v1',ids:readyState?['codex']:[]},pupu_tools_multiturn:true,pupu_tool_execution:2,pupu_tools_cancel:1}));
 window.openboxOfflineAPI=bridge;const options={...props(),ready:false};
 const {result,rerender}=renderHook(value=>useOpenboxOffline(value),{initialProps:options});
 await waitFor(()=>expect(result.current.engines[0]?.installed).toBe(false));
 readyState=true;rerender({...options,ready:true});
 await waitFor(()=>expect(result.current.engines[0]?.fixture).toBe(true));
});

test('bounded bootstrap retries discover a CLI installed after the first ready status', async () => {
 const {bridge}=makeBridge();let calls=0;
 bridge.status=jest.fn(async()=>{calls+=1;const installed=calls>1;return {enabled:true,engines:[{id:'codex',installed}],pupu_tools:true,fixture_engines:{schema:'openbox.fixture-engines.v1',ids:installed?['codex']:[]},pupu_tools_multiturn:true,pupu_tool_execution:installed?2:undefined};});
 window.openboxOfflineAPI=bridge;const options=props();const {result}=renderHook(()=>useOpenboxOffline(options));
 await waitFor(()=>expect(result.current.engines[0]?.fixture).toBe(true));expect(calls).toBeGreaterThan(1);
});

test('late initial status cannot replace the ready-generation engine catalog', async () => {
 const {bridge}=makeBridge();let release, count=0;
 bridge.status=jest.fn(()=>{count+=1;if(count===1)return new Promise(resolve=>{release=resolve;});return Promise.resolve({enabled:true,engines:[{id:'codex',installed:true}],pupu_tools:true,fixture_engines:{schema:'openbox.fixture-engines.v1',ids:['codex']},pupu_tool_execution:2});});
 window.openboxOfflineAPI=bridge;const options={...props(),ready:false};const {result,rerender}=renderHook(value=>useOpenboxOffline(value),{initialProps:options});
 await waitFor(()=>expect(release).toBeDefined());rerender({...options,ready:true});await waitFor(()=>expect(result.current.engines[0]?.fixture).toBe(true));
 await act(async()=>{release({enabled:true,engines:[{id:'codex',installed:false}]});});expect(result.current.engines[0].fixture).toBe(true);
});

test('bootstrap status stays scoped to its original chat without refetching on chat switch', async () => {
  const { bridge } = makeBridge();
  let rejectFirst;
  bridge.status = jest.fn()
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject; }))
    .mockResolvedValue({ enabled: true, engines: [{ id: 'codex', installed: true }], pupu_tools: true, pupu_tool_execution: 2 });
  window.openboxOfflineAPI = bridge;
  const options = { ...props(), chatId: 'chat-a', ready: false };
  const { result, rerender } = renderHook(value => useOpenboxOffline(value), { initialProps: options });
  expect(bridge.status).toHaveBeenCalledTimes(1);
  rerender({ ...options, chatId: 'chat-b' });
  expect(bridge.status).toHaveBeenCalledTimes(1);
  await act(async () => { rejectFirst(new Error('offline')); });
  expect(result.current.error).toBe('');
  rerender(options);
  expect(result.current.error).toBe('Engine status unavailable');
  rerender({ ...options, chatId: 'chat-b', ready: true });
  await waitFor(() => expect(bridge.status).toHaveBeenCalledTimes(2));
});

test('lost start acknowledgement reconciles the original run without redispatch', async () => {
  const { bridge, events } = makeBridge();
  const original = bridge.request.getMockImplementation();
  bridge.request.mockImplementation(async (action, payload, ...rest) => {
    const reply = await original(action, payload, ...rest);
    if (action === 'start') throw new Error('transport disconnected after acceptance');
    return reply;
  });
  window.openboxOfflineAPI = bridge;
  const options = props();
  const { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result);
  act(() => { result.current.send(); });
  await waitFor(() => expect(result.current.pending['approval-1']).toBeDefined());
  const starts = bridge.request.mock.calls.filter(([action]) => action === 'start');
  const polls = bridge.request.mock.calls.filter(([action]) => action === 'poll');
  expect(starts).toHaveLength(1);
  expect(polls.every(([, payload]) => payload.run_id === starts[0][1].run_id)).toBe(true);
  expect(events.filter(event => event.event_type === 'openbox.run.failed')).toHaveLength(0);
  await act(async () => { await result.current.decide({ confirmationId: 'approval-1', approved: false }); });
  await waitFor(() => expect(result.current.running).toBe(false));
  expect(events.some(event => event.event_type === 'assistant.message')).toBe(true);
  expect(bridge.request.mock.calls.filter(([action]) => action === 'start')).toHaveLength(1);
});

test('reopened disconnected run keeps Stop on its recorded engine and run ID', async () => {
  const { bridge, events } = makeBridge();
  const run = 'd'.repeat(32);
  const choice = { toolkit_ids: ['core'], workspace_ids: ['ws'] };
  events.push({ event_id: 'old-user', event_type: 'user.message', attempt: { attempt_id: run },
    payload: { text: 'old request', engine: 'codex', run_id: run, tool_choice: choice } });
  events.push({ event_id: 'old-start', event_type: 'host.started', attempt: { attempt_id: run },
    payload: { engine: 'codex', run_id: run, thread_id: 'same-native', tool_choice: choice } });
  const status = bridge.status;
  bridge.status = jest.fn(async () => ({ ...await status(), pupu_tools_cancel: 1 }));
  bridge.request.mockImplementation(async action => {
    if (action === 'poll') throw new Error('Host temporarily unavailable');
    if (action === 'cancel') return { schema: 'openbox.offline.cancel.v1', status: 'cancelled', cleanup: 'confirmed', effects: 'unchanged' };
    throw new Error('Unexpected dispatch');
  });
  window.openboxOfflineAPI = bridge;
  const options = props();
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.uncertain).toBe(true));
  expect(result.current.canStop).toBe(true);
  await act(async () => { await result.current.stop(); });
  expect(bridge.request.mock.calls.filter(([action]) => action === 'start')).toHaveLength(0);
  expect(bridge.request.mock.calls.filter(([action]) => action === 'cancel')).toEqual([
    ['cancel', { chat_id: 'chat', run_id: run }, 'codex'],
  ]);
  expect(result.current.canStop).toBe(false);
});

test('confirmed cancellation before dispatch records a terminal failure', async () => {
  const { bridge, events } = makeBridge();
  bridge.request.mockRejectedValue(new Error('OPENBOX_CANCELLED_BEFORE_DISPATCH'));
  window.openboxOfflineAPI = bridge;
  const options = props();
  const { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result);
  await act(async () => { await result.current.send(); });
  expect(result.current.uncertain).toBe(false);
  expect(events.filter(event => event.event_type === 'openbox.run.failed')).toHaveLength(1);
  expect(result.current.error).toMatch(/request was not sent/i);
  expect(bridge.request.mock.calls.filter(([action]) => action === 'poll')).toHaveLength(0);
});

test('stop fences an approval while its journal append is pending', async () => {
  const { bridge } = makeBridge();
  const status = bridge.status, history = bridge.history.getMockImplementation(), request = bridge.request.getMockImplementation();
  bridge.status = jest.fn(async () => ({ ...await status(), pupu_tools_cancel: 1 }));
  let release;
  bridge.history.mockImplementation(async args => {
    if (args.event?.event_type === 'tool.approval') await new Promise(resolve => { release = resolve; });
    return history(args);
  });
  bridge.request.mockImplementation((action, payload, engine) => action === 'cancel'
    ? Promise.resolve({ schema: 'openbox.offline.cancel.v1', status: 'cancelled', cleanup: 'confirmed', effects: 'unchanged' })
    : request(action, payload, engine));
  window.openboxOfflineAPI = bridge;
  const options = props(), { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result);
  act(() => { result.current.send(); });
  await waitFor(() => expect(release).toBeDefined());
  await act(async () => { await result.current.stop(); });
  await act(async () => { release(); });
  expect(result.current.pending['approval-1']).toBeUndefined();
  expect(bridge.request.mock.calls.filter(([action]) => action === 'respond')).toHaveLength(0);
});

test('lost Stop acknowledgement permits another Stop only for the original run', async () => {
  const { bridge, events } = makeBridge();
  const run = 'e'.repeat(32), status = bridge.status;
  events.push({ event_id: 'u', event_type: 'user.message', attempt: { attempt_id: run }, payload: { text: 'old', engine: 'codex', run_id: run, tool_choice: { toolkit_ids: ['core'], workspace_ids: ['ws'] } } });
  bridge.status = jest.fn(async () => ({ ...await status(), pupu_tools_cancel: 1 }));
  let cancels = 0;
  bridge.request.mockImplementation(async action => {
    if (action === 'poll') throw new Error('disconnected');
    if (action === 'cancel' && ++cancels === 1) throw new Error('ack lost');
    if (action === 'cancel') return { schema: 'openbox.offline.cancel.v1', status: 'cancelled', cleanup: 'confirmed', effects: 'unchanged' };
    throw new Error('unexpected dispatch');
  });
  window.openboxOfflineAPI = bridge;
  const options = props(), { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.canStop).toBe(true));
  await act(async () => { await result.current.stop(); });
  expect(result.current.canStop).toBe(true);
  await act(async () => { await result.current.stop(); });
  expect(result.current.canStop).toBe(false);
  expect(bridge.request.mock.calls.filter(([action]) => action === 'cancel').map(([, payload, engine]) => [payload.run_id, engine])).toEqual([[run, 'codex'], [run, 'codex']]);
  expect(bridge.request.mock.calls.filter(([action]) => action === 'start')).toHaveLength(0);
});

test('late start acknowledgement cannot revive a stopped run', async () => {
  const { bridge } = makeBridge(), status = bridge.status, request = bridge.request.getMockImplementation();
  bridge.status = jest.fn(async () => ({ ...await status(), pupu_tools_cancel: 1 }));
  let release;
  bridge.request.mockImplementation(async (action, payload, engine) => {
    if (action === 'start') { const reply = await request(action, payload, engine); return new Promise(resolve => { release = () => resolve(reply); }); }
    if (action === 'cancel') return { schema: 'openbox.offline.cancel.v1', status: 'cancelled', cleanup: 'confirmed', effects: 'unchanged' };
    return request(action, payload, engine);
  });
  window.openboxOfflineAPI = bridge;
  const options = props(), { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result);
  act(() => { result.current.send(); });
  await waitFor(() => expect(release).toBeDefined());
  await act(async () => { await result.current.stop(); });
  await act(async () => { release(); });
  expect(result.current.pending).toEqual({});
  expect(result.current.uncertain).toBe(true);
  expect(bridge.request.mock.calls.filter(([action]) => action === 'start')).toHaveLength(1);
  const start = bridge.request.mock.calls.find(([action]) => action === 'start')[1];
  expect(bridge.request.mock.calls.filter(([action]) => action === 'poll').every(([, payload]) => payload.run_id === start.run_id)).toBe(true);
});

test('returning to a chat preserves its pending Stop fence', async () => {
  const { bridge } = makeBridge(), status = bridge.status, history = bridge.history.getMockImplementation(), request = bridge.request.getMockImplementation();
  bridge.status = jest.fn(async () => ({ ...await status(), pupu_tools_cancel: 1 }));
  let releaseApproval, releaseStop;
  bridge.history.mockImplementation(async args => {
    if (args.chatId === 'other' && !args.event) return { schema: 'openbox.history.page.v1', chat_id: 'other', events: [] };
    if (args.event?.event_type === 'tool.approval') await new Promise(resolve => { releaseApproval = resolve; });
    return history(args);
  });
  bridge.request.mockImplementation((action, payload, engine) => action === 'cancel'
    ? new Promise(resolve => { releaseStop = () => resolve({ schema: 'openbox.offline.cancel.v1', status: 'cancelled', cleanup: 'confirmed', effects: 'unchanged' }); })
    : request(action, payload, engine));
  window.openboxOfflineAPI = bridge;
  const options = props(), { result, rerender } = renderHook(value => useOpenboxOffline(value), { initialProps: options });
  await ready(result); act(() => { result.current.send(); });
  await waitFor(() => expect(releaseApproval).toBeDefined());
  act(() => { result.current.stop(); });
  await waitFor(() => expect(releaseStop).toBeDefined());
  rerender({ ...options, chatId: 'other' });
  await waitFor(() => expect(result.current.historyReady).toBe(true));
  rerender(options);
  await waitFor(() => expect(result.current.historyReady).toBe(true));
  await act(async () => { releaseApproval(); releaseStop(); });
  expect(result.current.pending).toEqual({});
  expect(bridge.request.mock.calls.filter(([action]) => action === 'respond')).toHaveLength(0);
});

test('missing approval acknowledgement never records an assumed decision', async () => {
  const { bridge, events } = makeBridge(), request = bridge.request.getMockImplementation();
  bridge.request.mockImplementation((action, payload, engine) => action === 'respond' ? Promise.resolve({}) : request(action, payload, engine));
  window.openboxOfflineAPI = bridge;
  const options = props(), { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result); act(() => { result.current.send(); });
  await waitFor(() => expect(result.current.pending['approval-1']).toBeDefined());
  await act(async () => { await result.current.decide({ confirmationId: 'approval-1', approved: true }); });
  expect(result.current.uncertain).toBe(true);
  expect(events.filter(event => event.event_type === 'tool.decision')).toHaveLength(0);
});

test('Stop reconciles once more after an older poll finishes', async () => {
  const { bridge, events } = makeBridge(), status = bridge.status, request = bridge.request.getMockImplementation();
  bridge.status = jest.fn(async () => ({ ...await status(), pupu_tools_cancel: 1 }));
  let releaseOld, polls = 0;
  bridge.request.mockImplementation(async (action, payload, engine) => {
    if (action === 'cancel') return { schema: 'openbox.offline.cancel.v1', status: 'cancelled', cleanup: 'confirmed', effects: 'unchanged' };
    if (action === 'poll' && ++polls === 1) return new Promise(resolve => { releaseOld = () => resolve({ state: 'running', approval_history: [] }); });
    if (action === 'poll') return { state: 'failed', error: 'Stopped', approval_history: [] };
    return request(action, payload, engine);
  });
  window.openboxOfflineAPI = bridge;
  const options = props(), { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result); act(() => { result.current.send(); });
  await waitFor(() => expect(releaseOld).toBeDefined());
  await act(async () => { await result.current.stop(); });
  await act(async () => { releaseOld(); });
  await waitFor(() => expect(events.some(event => event.event_type === 'openbox.run.failed')).toBe(true));
  const start = bridge.request.mock.calls.find(([action]) => action === 'start')[1];
  expect(bridge.request.mock.calls.filter(([action]) => action === 'poll').map(([, payload]) => payload.run_id)).toEqual([start.run_id, start.run_id]);
  expect(result.current.uncertain).toBe(false);
});

test('background Stop reconciliation cannot take ownership of another chat approval', async () => {
  const { bridge } = makeBridge(), status = bridge.status, request = bridge.request.getMockImplementation();
  bridge.status = jest.fn(async () => ({ ...await status(), pupu_tools_cancel: 1 }));
  const histories = new Map();
  bridge.history.mockImplementation(async ({ chatId, event }) => {
    if (!histories.has(chatId)) histories.set(chatId, []);
    const events = histories.get(chatId);
    if (event) { if (!events.some(item => item.event_id === event.event_id)) events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; }
    return { schema: 'openbox.history.page.v1', chat_id: chatId, events: [...events] };
  });
  let releaseStop, aRun;
  bridge.request.mockImplementation(async (action, payload, engine) => {
    if (action === 'start' && payload.chat_id === 'chat') aRun = payload.run_id;
    if (action === 'cancel') return new Promise(resolve => { releaseStop = () => resolve({ schema: 'openbox.offline.cancel.v1', status: 'cancelled', cleanup: 'confirmed', effects: 'unchanged' }); });
    if (action === 'poll' && payload.run_id === aRun) throw new Error('offline');
    return request(action, payload, engine);
  });
  window.openboxOfflineAPI = bridge;
  const options = props(), { result, rerender } = renderHook(value => useOpenboxOffline(value), { initialProps: options });
  await ready(result); act(() => { result.current.send(); });
  await waitFor(() => expect(result.current.canStop && result.current.uncertain).toBe(true));
  act(() => { result.current.stop(); }); await waitFor(() => expect(releaseStop).toBeDefined());
  rerender({ ...options, chatId: 'other' }); await ready(result);
  act(() => { result.current.send(); }); await waitFor(() => expect(result.current.pending['approval-2']).toBeDefined());
  await act(async () => { releaseStop(); });
  await act(async () => { await result.current.decide({ confirmationId: 'approval-2', approved: false }); });
  expect(bridge.request.mock.calls.filter(([action, payload]) => action === 'respond' && payload.chat_id === 'other')).toHaveLength(1);
});

test('Main not-dispatched poll and concurrent cancelled start write one identical terminal event', async () => {
  const { bridge, events } = makeBridge(), status = bridge.status, request = bridge.request.getMockImplementation();
  const history = bridge.history.getMockImplementation();
  bridge.status = jest.fn(async () => ({ ...await status(), pupu_tools_cancel: 1 }));
  bridge.history.mockImplementation(async args => {
    const existing = events.find(item => item.event_id === args.event?.event_id);
    if (existing && JSON.stringify(existing.payload) !== JSON.stringify(args.event.payload)) throw new Error('conflicting event');
    return history(args);
  });
  let rejectStart;
  bridge.request.mockImplementation(async (action, payload, engine) => {
    if (action === 'start') return new Promise((resolve, reject) => { rejectStart = () => reject(new Error('OPENBOX_CANCELLED_BEFORE_DISPATCH')); });
    if (action === 'cancel') return { schema:'openbox.offline.cancel.v1', status:'cancelled', cleanup:'confirmed', effects:'unchanged' };
    if (action === 'poll') throw new Error('OPENBOX_RUN_NOT_DISPATCHED');
    return request(action, payload, engine);
  });
  window.openboxOfflineAPI = bridge;
  const options = props(), { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result); act(() => { result.current.send(); });
  await waitFor(() => expect(rejectStart).toBeDefined());
  await act(async () => { await result.current.stop(); });
  await act(async () => { rejectStart(); });
  await waitFor(() => expect(events.filter(event => event.event_type === 'openbox.run.failed')).toHaveLength(1));
  expect(result.current.uncertain).toBe(false);
  const failedWrites = bridge.history.mock.calls.map(([args]) => args.event).filter(event => event?.event_type === 'openbox.run.failed');
  expect(failedWrites.length).toBeGreaterThanOrEqual(1);
  expect(new Set(failedWrites.map(event => JSON.stringify([event.event_id, event.payload]))).size).toBe(1);
  expect(bridge.request.mock.calls.filter(([action]) => action === 'start')).toHaveLength(1);
});

test('confirmed cancelled start clears Stop uncertainty after durable failure', async () => {
  const { bridge, events } = makeBridge(), status = bridge.status;
  bridge.status = jest.fn(async () => ({ ...await status(), pupu_tools_cancel: 1 }));
  let rejectStart;
  bridge.request.mockImplementation(async action => {
    if (action === 'start') return new Promise((resolve, reject) => { rejectStart = () => reject(new Error('OPENBOX_CANCELLED_BEFORE_DISPATCH')); });
    if (action === 'cancel') return { schema:'openbox.offline.cancel.v1', status:'cancelled', cleanup:'confirmed', effects:'unchanged' };
    if (action === 'poll') throw new Error('network unavailable');
    throw new Error('unexpected');
  });
  window.openboxOfflineAPI = bridge;
  const options = props(), { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result); act(() => { result.current.send(); });
  await waitFor(() => expect(rejectStart).toBeDefined());
  await act(async () => { await result.current.stop(); });
  await act(async () => { rejectStart(); });
  await waitFor(() => expect(events.some(event => event.event_type === 'openbox.run.failed')).toBe(true));
  expect(result.current.uncertain).toBe(false);
});

test('Stop during started journal append retains acknowledged tool capabilities in reconciliation', async () => {
  const { bridge, events } = makeBridge(), status = bridge.status, history = bridge.history.getMockImplementation(), request = bridge.request.getMockImplementation();
  const capabilities = { descriptor_digest:'a'.repeat(64), unsupported:[] };
  bridge.status = jest.fn(async () => ({ ...await status(), pupu_tools_cancel: 1 }));
  let releaseStarted;
  bridge.history.mockImplementation(async args => {
    if (args.event?.event_type === 'host.started' && !releaseStarted) await new Promise(resolve => { releaseStarted = resolve; });
    const existing = events.find(item => item.event_id === args.event?.event_id);
    if (existing && JSON.stringify(existing.payload) !== JSON.stringify(args.event.payload)) throw new Error('conflicting started event');
    return history(args);
  });
  bridge.request.mockImplementation(async (action, payload, engine) => {
    if (action === 'start') return { ...await request(action, payload, engine), tool_capabilities:capabilities };
    if (action === 'cancel') return { schema:'openbox.offline.cancel.v1', status:'already_terminal', cleanup:'confirmed', effects:'unchanged' };
    if (action === 'poll') return { state:'failed', error:'Stopped', thread_id:'same-native', approval_history:[] };
    return request(action, payload, engine);
  });
  window.openboxOfflineAPI = bridge;
  const options = props(), { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result); act(() => { result.current.send(); });
  await waitFor(() => expect(releaseStarted).toBeDefined());
  await act(async () => { await result.current.stop(); });
  await act(async () => { releaseStarted(); });
  await waitFor(() => expect(events.some(event => event.event_type === 'openbox.run.failed')).toBe(true));
  const writes = bridge.history.mock.calls.map(([args]) => args.event).filter(event => event?.event_type === 'host.started');
  expect(writes.length).toBeGreaterThanOrEqual(2);
  expect(new Set(writes.map(event => JSON.stringify(event.payload))).size).toBe(1);
  expect(writes.every(event => event.payload.tool_capabilities?.descriptor_digest === capabilities.descriptor_digest)).toBe(true);
});

test('late start transport failure cannot overwrite durable not-dispatched result', async () => {
  const { bridge, events } = makeBridge(), status = bridge.status;
  bridge.status = jest.fn(async () => ({ ...await status(), pupu_tools_cancel: 1 }));
  let rejectStart;
  bridge.request.mockImplementation(async action => {
    if (action === 'start') return new Promise((resolve, reject) => { rejectStart = () => reject(new Error('late disconnect')); });
    if (action === 'cancel') return { schema:'openbox.offline.cancel.v1', status:'cancelled', cleanup:'confirmed', effects:'unchanged' };
    if (action === 'poll') throw new Error('OPENBOX_RUN_NOT_DISPATCHED');
    throw new Error('unexpected');
  });
  window.openboxOfflineAPI = bridge;
  const options = props(), { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result); act(() => { result.current.send(); });
  await waitFor(() => expect(rejectStart).toBeDefined());
  await act(async () => { await result.current.stop(); });
  await waitFor(() => expect(events.some(event => event.event_type === 'openbox.run.failed')).toBe(true));
  await act(async () => { rejectStart(); });
  expect(result.current.uncertain).toBe(false);
  expect(result.current.error).toMatch(/request was not sent/i);
});

test('late Stop transport failure cannot overwrite durable not-dispatched result', async () => {
  const { bridge, events } = makeBridge(), status = bridge.status;
  bridge.status = jest.fn(async () => ({ ...await status(), pupu_tools_cancel: 1 }));
  let rejectPoll, rejectStop;
  bridge.request.mockImplementation(async action => {
    if (action === 'start') throw new Error('lost start acknowledgement');
    if (action === 'poll') return new Promise((resolve, reject) => { rejectPoll = () => reject(new Error('OPENBOX_RUN_NOT_DISPATCHED')); });
    if (action === 'cancel') return new Promise((resolve, reject) => { rejectStop = () => reject(new Error('late disconnect')); });
    throw new Error('unexpected');
  });
  window.openboxOfflineAPI = bridge;
  const options = props(), { result } = renderHook(() => useOpenboxOffline(options));
  await ready(result); act(() => { result.current.send(); });
  await waitFor(() => expect(rejectPoll).toBeDefined());
  act(() => { result.current.stop(); }); await waitFor(() => expect(rejectStop).toBeDefined());
  await act(async () => { rejectPoll(); });
  await waitFor(() => expect(events.some(event => event.event_type === 'openbox.run.failed')).toBe(true));
  await act(async () => { rejectStop(); });
  expect(result.current.uncertain).toBe(false);
  expect(result.current.error).toMatch(/request was not sent/i);
});

test.each([false, true])('Claude fixture accepts implicit native default and reconciles the original run (lost ACK: %s)', async lostAck => {
  const { bridge, events } = makeBridge(), request = bridge.request.getMockImplementation();
  bridge.status.mockResolvedValue({ enabled:true, engines:[{id:'claude',installed:true}], pupu_tools:true, pupu_tools_multiturn:true,
    fixture_engines:{schema:'openbox.fixture-engines.v1',ids:['claude']} });
  bridge.request.mockImplementation(async (action, payload, engine) => {
    const result = await request(action, payload, engine);
    if (action === 'start') {
      if (lostAck) throw new Error('lost acknowledgement');
      return { ...result, effective_reasoning_effort:'default' };
    }
    if (action === 'poll') return { ...result, effective_reasoning_effort:'default' };
    return result;
  });
  window.openboxOfflineAPI = bridge;
  const options = { ...props(), selectedModelId:'openbox:claude' }, { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady && result.current.officialReady).toBe(true));
  act(() => { result.current.send(); });
  await waitFor(() => expect(result.current.pending['approval-1']).toBeDefined());
  const starts = bridge.request.mock.calls.filter(([action]) => action === 'start');
  expect(starts).toHaveLength(1);
  expect(starts[0][1]).not.toHaveProperty('reasoning_effort');
  expect(bridge.request.mock.calls.filter(([action]) => action === 'poll').every(([, payload]) => payload.run_id === starts[0][1].run_id)).toBe(true);
  expect(events.find(event => event.event_type === 'user.message').payload).not.toHaveProperty('reasoning_effort');
  expect(events.find(event => event.event_type === 'host.started').payload).not.toHaveProperty('reasoning_effort');
  await act(async () => { await result.current.decide({confirmationId:'approval-1',approved:false}); });
  await waitFor(() => expect(result.current.running).toBe(false));
  expect(result.current.uncertain).toBe(false);
});

test.each([['claude','high'],['codex','default']])('fixture %s rejects unsolicited %s effort', async (engine, effective) => {
  const { bridge } = makeBridge(), request = bridge.request.getMockImplementation();
  bridge.status.mockResolvedValue({ enabled:true, engines:[{id:engine,installed:true}], pupu_tools:true,
    fixture_engines:{schema:'openbox.fixture-engines.v1',ids:[engine]} });
  bridge.request.mockImplementation(async (action, payload, id) => {
    const result = await request(action, payload, id);
    return action === 'start' ? {...result,effective_reasoning_effort:effective} : result;
  });
  window.openboxOfflineAPI = bridge;
  const options = {...props(),selectedModelId:`openbox:${engine}`}, {result} = renderHook(()=>useOpenboxOffline(options));
  await waitFor(()=>expect(result.current.historyReady && result.current.officialReady).toBe(true));
  await act(async()=>{await result.current.send();});
  expect(result.current.uncertain).toBe(true);
  expect(result.current.pending).toEqual({});
  expect(bridge.request.mock.calls.filter(([action])=>action==='start')).toHaveLength(1);
});

test('explicit effort mismatch remains unknown', async () => {
  const {bridge} = makeBridge(), request = bridge.request.getMockImplementation();
  bridge.request.mockImplementation(async (action,payload,engine)=>{
    const result = await request(action,payload,engine);
    return action === 'start' ? {...result,effective_reasoning_effort:'low'} : result;
  });
  window.openboxOfflineAPI=bridge;
  const options=props(), {result}=renderHook(()=>useOpenboxOffline(options));
  await ready(result); act(()=>result.current.selectReasoningEffort('high'));
  await act(async()=>{await result.current.send();});
  expect(result.current.uncertain).toBe(true);
  expect(result.current.pending).toEqual({});
});

test('official Claude unsolicited default remains unknown', async () => {
  const {bridge} = makeBridge(), request = bridge.request.getMockImplementation();
  bridge.status.mockResolvedValue({enabled:true,service:'official',engines:[{id:'claude',installed:true}],pupu_tools:true});
  bridge.request.mockImplementation(async (action,payload,engine)=>{
    const result = await request(action,payload,engine);
    return action === 'start' ? {...result,effective_reasoning_effort:'default'} : result;
  });
  window.openboxOfflineAPI=bridge;
  const options={...props(),selectedModelId:'openbox:claude'}, {result}=renderHook(()=>useOpenboxOffline(options));
  await ready(result);
  await act(async()=>{await result.current.send();});
  expect(result.current.uncertain).toBe(true);
  expect(result.current.pending).toEqual({});
});

test('lost ACK with unsolicited non-default poll effort stays unknown', async () => {
  const {bridge} = makeBridge(), request = bridge.request.getMockImplementation();
  bridge.status.mockResolvedValue({ enabled:true, engines:[{id:'claude',installed:true}], pupu_tools:true,
    fixture_engines:{schema:'openbox.fixture-engines.v1',ids:['claude']} });
  bridge.request.mockImplementation(async (action,payload,engine)=>{
    const result = await request(action,payload,engine);
    if (action === 'start') throw new Error('lost acknowledgement');
    return action === 'poll' ? {...result,effective_reasoning_effort:'high'} : result;
  });
  window.openboxOfflineAPI=bridge;
  const options={...props(),selectedModelId:'openbox:claude'}, {result}=renderHook(()=>useOpenboxOffline(options));
  await waitFor(()=>expect(result.current.historyReady && result.current.officialReady).toBe(true));
  act(()=>{result.current.send();});
  await waitFor(()=>expect(result.current.uncertain).toBe(true));
  expect(result.current.pending).toEqual({});
  expect(bridge.request.mock.calls.filter(([action])=>action==='start')).toHaveLength(1);
});

test('late Claude default ACK after timeout leaves the original run monitored', async () => {
  const {bridge} = makeBridge(), request = bridge.request.getMockImplementation();
  bridge.status.mockResolvedValue({ enabled:true, engines:[{id:'claude',installed:true}], pupu_tools:true,
    fixture_engines:{schema:'openbox.fixture-engines.v1',ids:['claude']} });
  let releaseStart;
  bridge.request.mockImplementation(async (action,payload,engine)=>{
    const result = await request(action,payload,engine);
    if (action === 'start') return new Promise(resolve=>{releaseStart=()=>resolve({...result,effective_reasoning_effort:'default'});});
    return action === 'poll' ? {...result,effective_reasoning_effort:'default'} : result;
  });
  window.openboxOfflineAPI=bridge;
  const options={...props(),selectedModelId:'openbox:claude'}, {result}=renderHook(()=>useOpenboxOffline(options));
  await waitFor(()=>expect(result.current.historyReady && result.current.officialReady).toBe(true));
  jest.useFakeTimers();
  try {
    act(()=>{result.current.send();});
    await act(async()=>{for(let i=0;i<20 && !releaseStart;i+=1) await Promise.resolve();});
    expect(releaseStart).toBeDefined();
    await act(async()=>{jest.advanceTimersByTime(15001); for(let i=0;i<20;i+=1) await Promise.resolve();});
    await act(async()=>{releaseStart();});
  } finally { jest.useRealTimers(); }
  await waitFor(()=>expect(result.current.pending['approval-1']).toBeDefined());
  const start=bridge.request.mock.calls.find(([action])=>action==='start')[1];
  expect(bridge.request.mock.calls.filter(([action])=>action==='start')).toHaveLength(1);
  expect(bridge.request.mock.calls.filter(([action])=>action==='poll').every(([,payload])=>payload.run_id===start.run_id)).toBe(true);
  await act(async()=>{await result.current.decide({confirmationId:'approval-1',approved:false});});
});

test('reopened Claude fixture accepts default from the recorded run poll', async () => {
  const {bridge,events}=makeBridge(), run='c'.repeat(32);
  bridge.status.mockResolvedValue({enabled:true,engines:[{id:'claude',installed:true}],pupu_tools:true,
    fixture_engines:{schema:'openbox.fixture-engines.v1',ids:['claude']}});
  events.push({event_id:'u',event_type:'user.message',attempt:{attempt_id:run},payload:{text:'old',engine:'claude',run_id:run,tool_choice:{toolkit_ids:['core'],workspace_ids:['ws']}}});
  bridge.request.mockImplementation(async (action,payload)=>{
    if(action==='poll') return {state:'approval',thread_id:'same-native',effective_reasoning_effort:'default',approval_history:[],
      approval:{id:'approval-reopened',tool:'write',arguments:{}}};
    throw new Error('unexpected dispatch');
  });
  window.openboxOfflineAPI=bridge;
  const options={...props(),selectedModelId:'openbox:claude'}, {result,unmount}=renderHook(()=>useOpenboxOffline(options));
  await waitFor(()=>expect(result.current.pending['approval-reopened']).toBeDefined());
  expect(result.current.uncertain).toBe(false);
  expect(bridge.request.mock.calls.filter(([action])=>action==='start')).toHaveLength(0);
  expect(bridge.request.mock.calls.filter(([action])=>action==='poll').every(([,payload,engine])=>payload.run_id===run && engine==='claude')).toBe(true);
  unmount();
});

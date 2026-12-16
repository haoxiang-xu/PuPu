import React from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { ConfigContext } from "../../../CONTAINERs/config/context";
import TraceChain from "../../../COMPONENTs/chat-bubble/trace_chain";
import { useOpenboxOffline } from "./use_openbox_offline";

const run="a".repeat(32);
const receipt={schema:"openbox.tool.receipt.v1",chat_id:"private-chat-id",operation_id:"private-operation-id",binding_id:"private-binding-id",call_id:"c1",descriptor_digest:"private-descriptor",arguments_sha256:"private-args-sha",result_sha256:"private-result-sha",toolkit_id:"CoreToolkit",tool_name:"read",status:"completed",result:{content:"VISIBLE FILE CONTENT"}};
const ev=(event_type,payload,event_id)=>({event_type,payload,event_id,attempt:{attempt_id:run}});
const events=[ev("user.message",{text:"read",engine:"codex"},"user"),ev("openbox.tool.call",{call_id:"c1",tool:"read",arguments:{path:"note.txt"}},"call"),ev("openbox.tool.result",{call_id:"c1",receipt},"result"),ev("assistant.message",{text:"done"},"answer")];
const props=()=>({chatId:"chat",input:"",setInput:jest.fn(),setMessages:jest.fn(),setChatMessages:jest.fn(),markChatStarted:jest.fn(),ready:true,selectedModelId:"openbox:codex"});
test("history retains the receipt internally while collapsed and expanded cards display only tool data",async()=>{
 window.openboxOfflineAPI={status:jest.fn(async()=>({enabled:true,engines:[{id:"codex",installed:true}]})),history:jest.fn(async()=>({schema:"openbox.history.page.v1",chat_id:"chat",events}))};
 const options=props();const hook=renderHook(()=>useOpenboxOffline(options));await waitFor(()=>expect(hook.result.current.historyReady).toBe(true));
 const messages=options.setMessages.mock.calls.map(([v])=>v).filter(Array.isArray).at(-1),frames=messages.find(m=>m.content==="done").traceFrames;
 expect(frames[1].payload.result).toEqual({content:"VISIBLE FILE CONTENT"});expect(frames[1].payload.openbox_receipt).toEqual(receipt);
 render(<ConfigContext.Provider value={{theme:{color:"#222",font:{fontFamily:"sans-serif"}},onThemeMode:"light_mode"}}><TraceChain frames={frames} status="done" messageId="answer" /></ConfigContext.Provider>);
 expect(screen.getByText(/Used 1 step/)).toBeInTheDocument();
 expect(screen.queryByText(/private-binding-id/)).not.toBeInTheDocument();
 fireEvent.click(screen.getByText(/Used 1 step/));
 await waitFor(()=>expect(screen.getByText("read")).toBeInTheDocument());
 fireEvent.click(screen.getByText("read"));
 await waitFor(()=>expect(screen.getByText("VISIBLE FILE CONTENT")).toBeInTheDocument());
 for(const value of ["private-chat-id","private-operation-id","private-binding-id","private-descriptor","private-args-sha","private-result-sha","openbox.tool.receipt.v1"]) expect(screen.queryByText(value)).not.toBeInTheDocument();
 hook.unmount();delete window.openboxOfflineAPI;
});

test.each([
 ["failed",{error:"Denied by user"},{error:"Denied by user",status:"failed"}],
 ["unknown",{error:"Outcome unknown"},{error:"Outcome unknown",status:"unknown"}],
 ["completed",{denied:true},{denied:true}],
])("retains meaningful %s status and full journal evidence",async(status,result,expected)=>{
 const saved={...receipt,status,result}; const history=events.map(e=>e.event_type==="openbox.tool.result"?{...e,payload:{...e.payload,receipt:saved}}:e);
 window.openboxOfflineAPI={status:jest.fn(async()=>({enabled:true,engines:[{id:"codex",installed:true}]})),history:jest.fn(async()=>({schema:"openbox.history.page.v1",chat_id:"chat",events:history}))};
 const options=props(),hook=renderHook(()=>useOpenboxOffline(options));await waitFor(()=>expect(hook.result.current.historyReady).toBe(true));
 const messages=options.setMessages.mock.calls.map(([v])=>v).filter(Array.isArray).at(-1),frame=messages.find(m=>m.content==="done").traceFrames[1];
 expect(frame.payload.result).toEqual(expected);expect(frame.payload.openbox_receipt).toEqual(saved);hook.unmount();delete window.openboxOfflineAPI;
});

test.each(['text','digest','base64','binary','extra','unavailable'])('skill resource history verifies %s before showing text',async kind=>{
 const {webcrypto,createHash}=require('crypto'); const {TextDecoder}=require('util');
 const originalCrypto=Object.getOwnPropertyDescriptor(globalThis,'crypto'), originalDecoder=globalThis.TextDecoder;
 Object.defineProperty(globalThis,'crypto',{configurable:true,value:kind==='unavailable'?{}:webcrypto}); globalThis.TextDecoder=TextDecoder;
 const bytes=kind==='binary'?Buffer.from([255,254]):Buffer.from('REFERENCE MARKER ✓');
 const resource={path:'references/demo.txt',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),content_base64:bytes.toString('base64')};
 if(kind==='digest') resource.sha256='0'.repeat(64); if(kind==='base64') resource.content_base64+='!'; if(kind==='extra') resource.mime_type='text/plain';
 const saved={...receipt,tool_name:'skill_resource_read',result:resource};
 const history=events.map(e=>e.event_type==='openbox.tool.result'?{...e,payload:{...e.payload,receipt:saved}}:e);
 window.openboxOfflineAPI={status:jest.fn(async()=>({enabled:true,engines:[{id:'codex',installed:true}]})),history:jest.fn(async()=>({schema:'openbox.history.page.v1',chat_id:'chat',events:history}))};
 const options=props(),hook=renderHook(()=>useOpenboxOffline(options));await waitFor(()=>expect(hook.result.current.historyReady).toBe(true));
 const messages=options.setMessages.mock.calls.map(([v])=>v).filter(Array.isArray).at(-1),frame=messages.find(m=>m.content==='done').traceFrames[1];
 expect(frame.payload.result).toEqual(kind==='text'?{path:resource.path,content:'REFERENCE MARKER ✓'}:resource);expect(frame.payload.openbox_receipt).toEqual(saved);
 hook.unmount();delete window.openboxOfflineAPI;Object.defineProperty(globalThis,'crypto',originalCrypto);globalThis.TextDecoder=originalDecoder;
});

test('verified MCP presentation survives history reload while receipt retains alias',async()=>{
 const alias='mcp_'+'a'.repeat(40), cap={descriptor_digest:'b'.repeat(64),unsupported:[],presentation:[{name:alias,toolkit_id:'mcp.fixture',server_name:'Fixture server',tool_name:'search'}]};
 const saved=[ev('user.message',{text:'find',engine:'codex'},'user'),ev('host.started',{engine:'codex',tool_capabilities:cap},'started'),ev('openbox.tool.call',{call_id:'c1',tool:alias,arguments:{}},'call'),ev('openbox.tool.result',{call_id:'c1',receipt:{...receipt,tool_name:alias}},'result'),ev('assistant.message',{text:'done'},'answer')];
 window.openboxOfflineAPI={status:jest.fn(async()=>({enabled:true,engines:[{id:'codex',installed:true}]})),history:jest.fn(async()=>({schema:'openbox.history.page.v1',chat_id:'chat',events:saved}))};
 const options=props(),hook=renderHook(()=>useOpenboxOffline(options));await waitFor(()=>expect(hook.result.current.historyReady).toBe(true));
 const messages=options.setMessages.mock.calls.map(([v])=>v).filter(Array.isArray).at(-1),frames=messages.find(m=>m.content==='done').traceFrames;
 expect(frames[0].payload.tool_name).toBe('Fixture server · search'); expect(frames[1].payload.openbox_receipt.tool_name).toBe(alias);
 hook.unmount(); delete window.openboxOfflineAPI;
});

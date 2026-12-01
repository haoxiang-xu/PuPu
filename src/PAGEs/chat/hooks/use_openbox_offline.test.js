import { act, renderHook, waitFor } from "@testing-library/react";
import { useOpenboxOffline } from "./use_openbox_offline";

test("persists intent before dispatch and reads the Host outcome back into the journal", async () => {
  const events = [];
  const calls = [];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engine: "codex" })),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) { calls.push(event.event_type); if (!events.some(e => e.event_id === event.event_id)) events.push(event); return {}; }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] };
    }),
    request: jest.fn(async (action, payload) => {
      calls.push(action);
      if (action === "start") return { run_id: payload.run_id, thread_id: "native-thread" };
      return { state: "completed", text: "done", approval: null, approval_history: [], receipt: null };
    }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady).toBe(true));
  await act(async () => { await result.current.send(); });
  expect(calls.indexOf("user.message")).toBeLessThan(calls.indexOf("start"));
  expect(calls).toEqual(expect.arrayContaining(["host.started", "poll", "assistant.message"]));
  expect(events.find(e => e.event_type === "host.started").payload.thread_id).toBe("native-thread");
  delete window.openboxOfflineAPI;
});

test("leaves ordinary browser chat enabled when no Electron bridge exists", async () => {
  delete window.openboxOfflineAPI;
  const options = { chatId: "chat-1", input: "", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.checking).toBe(false));
  expect(result.current.enabled).toBe(false);
});

test("reconciles an unfinished journal operation by polling, never starting it again", async () => {
  const run = "0123456789abcdef0123456789abcdef";
  const events = [{ event_id: `ob-${run}.user`, event_type: "user.message", attempt: { attempt_id: run }, operation: { operation_id: "user-write" }, payload: { text: "hello", run_id: run } }];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engine: "codex" })),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) { events.push({ ...event, attempt: { attempt_id: event.attempt_id }, operation: { operation_id: event.event_id } }); return {}; }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] };
    }),
    request: jest.fn(async () => ({ state: "completed", text: "done", approval: null, approval_history: [] })),
  };
  const options = { chatId: "chat-1", input: "", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true };
  renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(window.openboxOfflineAPI.request).toHaveBeenCalledWith("poll", { chat_id: "chat-1", run_id: run }));
  expect(window.openboxOfflineAPI.request).not.toHaveBeenCalledWith("start", expect.anything());
  delete window.openboxOfflineAPI;
});

test("journals an approval decision before releasing the Host Callable", async () => {
  const events = [];
  const calls = [];
  let decided = false;
  const approval = { id: "approval-1", tool: "sha256_bytes", arguments: { text: "abc" } };
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engine: "codex" })),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) { calls.push(event.event_type); if (!events.some(e => e.event_id === event.event_id)) events.push(event); return {}; }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] };
    }),
    request: jest.fn(async (action, payload) => {
      calls.push(action);
      if (action === "start") return { run_id: payload.run_id, thread_id: "native-thread" };
      if (action === "respond") { decided = true; return { ok: true }; }
      return decided
        ? { state: "completed", text: "done", approval: null, approval_history: [{ ...approval, decision: "allow", receipt: { status: "completed" } }] }
        : { state: "approval", text: "", approval, approval_history: [] };
    }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady).toBe(true));
  act(() => { result.current.send(); });
  await waitFor(() => expect(result.current.pending[approval.id]).toBeDefined());
  await act(async () => { await result.current.decide({ confirmationId: approval.id, approved: true }); });
  expect(calls.indexOf("tool.decision")).toBeLessThan(calls.indexOf("respond"));
  await waitFor(() => expect(events.some(event => event.event_type === "assistant.message")).toBe(true));
  delete window.openboxOfflineAPI;
});

test("treats multiple journal writes under the same attempt as one completed run", async () => {
  const run = "0123456789abcdef0123456789abcdef";
  const events = [
    { event_id: "e-user", event_type: "user.message", attempt: { attempt_id: run }, operation: { operation_id: "write-1" }, payload: { text: "hello" } },
    { event_id: "e-start", event_type: "host.started", attempt: { attempt_id: run }, operation: { operation_id: "write-2" }, payload: { thread_id: "native-thread" } },
    { event_id: "e-done", event_type: "assistant.message", attempt: { attempt_id: run }, operation: { operation_id: "write-3" }, payload: { text: "done" } },
  ];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engine: "codex" })),
    history: jest.fn(async ({ chatId }) => ({ schema: "openbox.history.page.v1", chat_id: chatId, events })),
    request: jest.fn(),
  };
  const options = { chatId: "chat-1", input: "", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady).toBe(true));
  expect(window.openboxOfflineAPI.request).not.toHaveBeenCalled();
  expect(options.setMessages).toHaveBeenCalledWith(expect.arrayContaining([
    expect.objectContaining({ role: "user", content: "hello" }),
    expect.objectContaining({ role: "assistant", content: "done" }),
  ]));
  delete window.openboxOfflineAPI;
});

test("recovers the authenticated Host thread binding before recording the completed result", async () => {
  const run = "0123456789abcdef0123456789abcdef";
  const events = [{ event_id: `ob-${run}.user`, event_type: "user.message", attempt: { attempt_id: run }, payload: { text: "hello", run_id: run } }];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engine: "claude" })),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) { events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] };
    }),
    request: jest.fn(async () => ({ state: "completed", text: "done", approval: null, approval_history: [], thread_id: "native-thread" })),
  };
  const options = { chatId: "chat-1", input: "", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(events.some(event => event.event_type === "assistant.message")).toBe(true));
  expect(result.current.engine).toBe("claude");
  expect(events.find(event => event.event_type === "host.started").payload).toEqual({ run_id: run, thread_id: "native-thread" });
  delete window.openboxOfflineAPI;
});

test("a restarted Host reporting unknown fences an old approval and never sends a reply", async () => {
  const run = "0123456789abcdef0123456789abcdef";
  const events = [{ event_id: `ob-${run}.user`, event_type: "user.message", attempt: { attempt_id: run }, payload: { text: "hello", run_id: run } }];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engine: "claude" })),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) { events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] };
    }),
    request: jest.fn(async () => ({ state: "unknown", error: "Host restarted", approval: null, approval_history: [], thread_id: "native-thread" })),
  };
  const options = { chatId: "chat-1", input: "", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.uncertain).toBe(true));
  expect(result.current.error).toContain("run outcome is unknown");
  await act(async () => { await result.current.decide({ confirmationId: "old", approved: true }); });
  expect(window.openboxOfflineAPI.request).not.toHaveBeenCalledWith("respond", expect.anything());
  delete window.openboxOfflineAPI;
});

test("an unknown snapshot fences a decision still being journaled", async () => {
  const events = [];
  let releaseDecision;
  const heldDecision = new Promise(resolve => { releaseDecision = resolve; });
  let polls = 0;
  const approval = { id: "approval-1", tool: "sha256_bytes", arguments: { text: "abc" } };
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engine: "claude" })),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) {
        if (event.event_type === "tool.decision") await heldDecision;
        if (!events.some(item => item.event_id === event.event_id)) events.push(event);
        return {};
      }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] };
    }),
    request: jest.fn(async (action, payload) => {
      if (action === "start") return { run_id: payload.run_id, thread_id: "native-thread" };
      polls += 1;
      return polls === 1
        ? { state: "approval", approval, approval_history: [], thread_id: "native-thread" }
        : { state: "unknown", error: "Host restarted", approval: null, approval_history: [], thread_id: "native-thread" };
    }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady).toBe(true));
  act(() => { result.current.send(); });
  await waitFor(() => expect(result.current.pending[approval.id]).toBeDefined());
  let decision;
  act(() => { decision = result.current.decide({ confirmationId: approval.id, approved: true }); });
  await waitFor(() => expect(result.current.uncertain).toBe(true));
  await act(async () => { releaseDecision(); await decision; });
  expect(window.openboxOfflineAPI.request).not.toHaveBeenCalledWith("respond", expect.anything());
  delete window.openboxOfflineAPI;
});

test("managed engines are selected per chat and installed only on explicit send", async () => {
  const events = [];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engines: [{ id: "codex", installed: false }, { id: "claude", installed: false }] })),
    install: jest.fn(async () => ({})),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) { events.push(event); return {}; }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events };
    }),
    request: jest.fn(async (action, payload) => action === "start"
      ? { run_id: payload.run_id, thread_id: "thread" }
      : { state: "completed", text: "done", approval_history: [] }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:claude" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady).toBe(true));
  expect(window.openboxOfflineAPI.install).not.toHaveBeenCalled();
  await act(async () => { await result.current.send(); });
  expect(window.openboxOfflineAPI.install).toHaveBeenCalledWith("claude");
  expect(window.openboxOfflineAPI.request).toHaveBeenCalledWith("start", expect.any(Object), "claude");
  delete window.openboxOfflineAPI;
});

test("managed runs record their engine on each complete turn", async () => {
  const events = [];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engines: [{ id: "codex" }, { id: "claude" }] })),
    install: jest.fn(async () => ({})),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) { if (!events.some(e => e.event_id === event.event_id)) events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] };
    }),
    request: jest.fn(async (action, payload) => action === "start"
      ? { run_id: payload.run_id, thread_id: "thread" }
      : { state: "completed", text: "done", thread_id: "thread", approval_history: [] }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady).toBe(true));
  await act(async () => { await result.current.send(); });
  await act(async () => { await result.current.send(); });
  const bound = events.filter(e => ["user.message", "host.started"].includes(e.event_type));
  expect(bound).toHaveLength(4);
  expect(bound.every(e => e.payload.engine === "codex")).toBe(true);
  delete window.openboxOfflineAPI;
});

test("managed recovery rejects missing or conflicting engine binding before polling", async () => {
  const run = "0123456789abcdef0123456789abcdef";
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engines: [{ id: "codex" }, { id: "claude" }] })),
    history: jest.fn(async ({ chatId }) => ({ schema: "openbox.history.page.v1", chat_id: chatId, events: [{ event_type: "user.message", attempt: { attempt_id: run }, payload: { text: "x", engine: "codex" } }] })),
    request: jest.fn(),
  };
  const options = { chatId: "chat-1", input: "", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:claude" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.uncertain).toBe(true));
  expect(window.openboxOfflineAPI.request).not.toHaveBeenCalled();
  expect(result.current.error).toMatch(/different engine/);
  delete window.openboxOfflineAPI;
});

test("installation failure is safe to retry without recording or dispatching a message", async () => {
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engines: [{ id: "claude" }] })),
    install: jest.fn(async () => { throw new Error("download failed"); }),
    history: jest.fn(async ({ chatId }) => ({ schema: "openbox.history.page.v1", chat_id: chatId, events: [] })),
    request: jest.fn(),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:claude" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady).toBe(true));
  await act(async () => { await result.current.send(); });
  expect(result.current.error).toMatch(/Claude Code CLI.*No message was sent/);
  expect(result.current.uncertain).toBe(false);
  expect(window.openboxOfflineAPI.request).not.toHaveBeenCalled();
  expect(window.openboxOfflineAPI.history).not.toHaveBeenCalledWith(expect.objectContaining({ event: expect.anything() }));
  delete window.openboxOfflineAPI;
});

test("cold pending recovery polls and decides using the recorded engine", async () => {
  const run = "0123456789abcdef0123456789abcdef";
  const events = [{ event_id: "user", event_type: "user.message", attempt: { attempt_id: run }, payload: { text: "x", engine: "claude" } }];
  let decided = false;
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engines: [{ id: "codex" }, { id: "claude" }] })),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) { if (!events.some(e => e.event_id === event.event_id)) events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] };
    }),
    request: jest.fn(async (action) => {
      if (action === "respond") { decided = true; return {}; }
      return decided ? { state: "completed", text: "done", approval_history: [] } : { state: "approval", approval: { id: "a", tool: "read", arguments: {} }, approval_history: [] };
    }),
  };
  const options = { chatId: "chat-1", input: "", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:claude" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.pending.a).toBeDefined());
  await act(async () => { await result.current.decide({ confirmationId: "a", approved: true }); });
  expect(window.openboxOfflineAPI.request).toHaveBeenCalledWith("poll", { chat_id: "chat-1", run_id: run }, "claude");
  expect(window.openboxOfflineAPI.request).toHaveBeenCalledWith("respond", expect.objectContaining({ run_id: run, approval_id: "a" }), "claude");
  await waitFor(() => expect(result.current.running).toBe(false));
  delete window.openboxOfflineAPI;
});

test("installed managed engine skips installation and keeps fixture tool names only in the journal", async () => {
  const events = [];
  const setMessages = jest.fn();
  let decided = false;
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engines: [{ id: "codex", installed: true }] })),
    install: jest.fn(),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) { if (!events.some(e => e.event_id === event.event_id)) events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] };
    }),
    request: jest.fn(async (action, payload) => {
      if (action === "start") return { run_id: payload.run_id, thread_id: "thread" };
      if (action === "respond") { decided = true; return {}; }
      return decided ? { state: "completed", text: "done", approval_history: [] } : { state: "approval", approval: { id: "a", tool: "mcp.openbox_offline.sha256_bytes", arguments: {} }, approval_history: [] };
    }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages, setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady).toBe(true));
  act(() => { result.current.send(); });
  await waitFor(() => expect(result.current.pending.a?.toolName).toBe("SHA-256"));
  expect(window.openboxOfflineAPI.install).not.toHaveBeenCalled();
  expect(events.find(e => e.event_type === "tool.approval").payload.tool).toBe("mcp.openbox_offline.sha256_bytes");
  await act(async () => { await result.current.decide({ confirmationId: "a", approved: false }); });
  await waitFor(() => expect(result.current.running).toBe(false));
  delete window.openboxOfflineAPI;
});

test("official engine gates send on authentication and passes the selected native model", async () => {
  const events = [];
  let authenticated = false;
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }] })),
    inspect: jest.fn(async () => ({ auth: authenticated ? "authenticated" : "unauthenticated", metadata_status: "available", model_options: [{ id: "actual-model", name: "Actual model" }] })),
    connect: jest.fn(async () => { authenticated = true; }),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) { if (!events.some(e => e.event_id === event.event_id)) events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] };
    }),
    request: jest.fn(async (action, payload) => action === "start" ? { run_id: payload.run_id, thread_id: "native-thread" } : { state: "completed", text: "Real reply", approval_history: [] }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.inspection?.auth).toBe("unauthenticated"));
  await act(async () => { await result.current.send(); });
  expect(window.openboxOfflineAPI.request).not.toHaveBeenCalled();
  expect(events).toHaveLength(0);
  await act(async () => { await result.current.connect(); });
  await act(async () => { await result.current.refreshInspection(); });
  await waitFor(() => expect(result.current.officialReady).toBe(true));
  act(() => result.current.setNativeModel("actual-model"));
  await waitFor(() => expect(result.current.officialReady).toBe(true));
  await act(async () => { await result.current.send(); });
  expect(window.openboxOfflineAPI.request).toHaveBeenCalledWith("start", expect.objectContaining({ text: "hello", model_id: "actual-model" }), "codex");
  expect(events.find(e => e.event_type === "assistant.message").payload.text).toBe("Real reply");
  delete window.openboxOfflineAPI;
});

test("stale inspection cannot replace the newly selected engine and unknown auth blocks dispatch", async () => {
  let resolveCodex;
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }, { id: "claude", installed: true }] })),
    inspect: jest.fn(engine => engine === "codex" ? new Promise(resolve => { resolveCodex = resolve; }) : Promise.resolve({ auth: "unknown" })),
    history: jest.fn(async ({ chatId }) => ({ schema: "openbox.history.page.v1", chat_id: chatId, events: [] })),
    request: jest.fn(),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result, rerender } = renderHook(props => useOpenboxOffline(props), { initialProps: options });
  await waitFor(() => expect(resolveCodex).toBeDefined());
  rerender({ ...options, selectedModelId: "openbox:claude" });
  await waitFor(() => expect(result.current.inspection?.engine).toBe("claude"));
  await act(async () => { resolveCodex({ auth: "authenticated", metadata_status: "available", model_options: [] }); });
  expect(result.current.inspection.engine).toBe("claude");
  expect(result.current.officialReady).toBe(false);
  await act(async () => { await result.current.send(); });
  expect(window.openboxOfflineAPI.request).not.toHaveBeenCalled();
  delete window.openboxOfflineAPI;
});

test.each([["offline", "allow"], ["offline", "deny"], ["official", "allow"], ["official", "deny"]])("%s tool selection journals and replays a structured %s result", async (service, decision) => {
  const events = [];
  const setMessages = jest.fn();
  let answered = false;
  const item = { id: "approval-1", tool: "openbox_offline: sha256_bytes", arguments: { text: "abc" } };
  const receipt = { status: "completed", digest: "abc123" };
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service, engines: [{ id: "codex", installed: true }], tool_options: [{ id: "sha256_bytes", name: "SHA-256" }] })),
    inspect: jest.fn(async () => ({ auth: "authenticated", metadata_status: "available", model_options: [] })),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) { if (!events.some(e => e.event_id === event.event_id)) events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] };
    }),
    request: jest.fn(async (action, payload) => {
      if (action === "start") return { run_id: payload.run_id, thread_id: "thread" };
      if (action === "respond") { answered = true; return {}; }
      return answered ? { state: "completed", text: "done", approval_history: [{ ...item, decision, ...(decision === "allow" ? { receipt } : {}) }] } : { state: "approval", approval: item, approval_history: [] };
    }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages, setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex", selectedToolkits: ["sha256_bytes"] };
  const { result, unmount } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady && result.current.officialReady).toBe(true));
  act(() => { result.current.send(); });
  await waitFor(() => expect(result.current.pending["approval-1"]).toBeDefined());
  expect(window.openboxOfflineAPI.request).toHaveBeenCalledWith("start", expect.objectContaining({ tool_id: "sha256_bytes" }), "codex");
  await act(async () => { await result.current.decide({ confirmationId: "approval-1", approved: decision === "allow" }); });
  await waitFor(() => expect(result.current.running).toBe(false));
  const messages = setMessages.mock.calls.map(([value]) => value).filter(Array.isArray).at(-1);
  const frames = messages.find(message => message.content === "done").traceFrames;
  expect(frames.map(frame => frame.type)).toEqual(["tool_call", "tool_result"]);
  expect(frames[1].payload.result).toEqual(decision === "allow" ? receipt : { content: "Denied by user" });
  if (service === "official") {
    expect(result.current.requiresNewChat).toBe(true);
    await act(async () => { await result.current.send(); });
    expect(window.openboxOfflineAPI.request.mock.calls.filter(call => call[0] === "start")).toHaveLength(1);
  }
  unmount();
  const replay = renderHook(() => useOpenboxOffline({ ...options, selectedToolkits: [] }));
  await waitFor(() => expect(replay.result.current.toolBinding?.toolId).toBe("sha256_bytes"));
  const replayMessages = setMessages.mock.calls.map(([value]) => value).filter(Array.isArray).at(-1);
  expect(replayMessages.find(message => message.content === "done").traceFrames).toEqual(frames);
  replay.unmount();
  delete window.openboxOfflineAPI;
});

test("offline status without explicit tool capability cannot send a selected tool", async () => {
  const events = [];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engines: [{ id: "codex", installed: true }] })),
    history: jest.fn(async ({ chatId, event }) => { if (event) { events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; } return { schema: "openbox.history.page.v1", chat_id: chatId, events }; }),
    request: jest.fn(async (action, payload) => action === "start" ? { run_id: payload.run_id, thread_id: "thread" } : { state: "completed", text: "done", approval_history: [] }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex", selectedToolkits: ["sha256_bytes"] };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady).toBe(true));
  await act(async () => { await result.current.send(); });
  expect(window.openboxOfflineAPI.request.mock.calls.find(call => call[0] === "start")[1]).not.toHaveProperty("tool_id");
  delete window.openboxOfflineAPI;
});

test("unknown fences approval but journals and displays the already confirmed receipt", async () => {
  const events = [];
  const setMessages = jest.fn();
  const item = { id: "approval-1", tool: "openbox_offline: sha256_bytes", arguments: { text: "abc" }, decision: "allow", receipt: { status: "completed", digest: "known-digest" } };
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engines: [{ id: "codex", installed: true }], tool_options: [{ id: "sha256_bytes", name: "SHA-256" }] })),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) { if (!events.some(e => e.event_id === event.event_id)) events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] };
    }),
    request: jest.fn(async (action, payload) => action === "start" ? { run_id: payload.run_id, thread_id: "thread" } : { state: "unknown", approval_history: [item] }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages, setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex", selectedToolkits: ["sha256_bytes"] };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady).toBe(true));
  await act(async () => { await result.current.send(); });
  expect(result.current.uncertain).toBe(true);
  expect(events.find(event => event.event_type === "tool.decision").payload.decision).toBe("allow");
  expect(events.find(event => event.event_type === "openbox.tool.result").payload.receipt).toEqual(item.receipt);
  const messages = setMessages.mock.calls.map(([value]) => value).filter(Array.isArray).at(-1);
  expect(messages.find(message => message.content === "The run outcome is unknown.").traceFrames[1].payload.result).toEqual(item.receipt);
  await act(async () => { await result.current.send(); await result.current.decide({ confirmationId: "approval-1", approved: true }); });
  expect(window.openboxOfflineAPI.request.mock.calls.filter(call => call[0] === "start")).toHaveLength(1);
  expect(window.openboxOfflineAPI.request.mock.calls.filter(call => call[0] === "respond")).toHaveLength(0);
  delete window.openboxOfflineAPI;
});

test.each(["offline", "official"])("%s read-only Skill is selected and journaled only as version metadata", async service => {
  const api = require("../../../SERVICEs/api").default;
  const inventoryRevision = `sha256:${"a".repeat(64)}`;
  const skillRevision = `sha256:${"b".repeat(64)}`;
  const identity = { source: "skillpack", source_id: "skillpack.notes", name: "notes" };
  const spy = jest.spyOn(api.unchain, "getSkillInventory").mockResolvedValue({ schema: "pupu.skill_inventory.v1", revision: inventoryRevision, diagnostics: [], skills: [{ id: "id", ...identity, description: "Notes", aliases: [], model_invocable: true, user_invocable: true, reserved: false }] });
  const events = [];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service, skill_enabled: true, engines: [{ id: "codex", installed: true }] })),
    inspect: jest.fn(async () => ({ auth: "authenticated", metadata_status: "available", model_options: [] })),
    skillPreview: jest.fn(async () => ({ identity, inventory_revision: inventoryRevision, skill_revision: skillRevision })),
    history: jest.fn(async ({ chatId, event }) => { if (event) { if (!events.some(e => e.event_id === event.event_id)) events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; } return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] }; }),
    request: jest.fn(async (action, payload) => action === "start" ? { run_id: payload.run_id, thread_id: "thread" } : { state: "completed", text: "done", approval_history: [] }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.skills).toHaveLength(1));
  expect(spy).toHaveBeenCalledWith({ workspaceRoot: "", includeUserDirs: false, toolkits: [] });
  await act(async () => { await result.current.chooseSkill(result.current.skills[0].key); });
  const choice = { identity, inventory_revision: inventoryRevision, skill_revision: skillRevision };
  await waitFor(() => expect(result.current.skillSelection?.choice).toEqual(choice));
  await waitFor(() => expect(result.current.officialReady && result.current.historyReady).toBe(true));
  await act(async () => { await result.current.send(); });
  expect(window.openboxOfflineAPI.request).toHaveBeenCalledWith("start", expect.objectContaining({ skill_choice: choice }), "codex");
  expect(window.openboxOfflineAPI.request.mock.calls.find(call => call[0] === "start")[1]).not.toHaveProperty("tool_id");
  expect(events.find(event => event.event_type === "user.message").payload.skill_choice).toEqual(choice);
  expect(JSON.stringify(events)).not.toContain("Use concise notes");
  await act(async () => { await result.current.chooseSkill(""); });
  expect(result.current.skillSelection).toBeNull();
  spy.mockRestore(); delete window.openboxOfflineAPI;
});

test.each(["OPENBOX_SKILL_STALE", "OPENBOX_SKILL_UNAVAILABLE"])("known %s does not fence the chat", async code => {
  const api = require("../../../SERVICEs/api").default;
  const revision = `sha256:${"a".repeat(64)}`;
  const identity = { source: "skillpack", source_id: "skillpack.notes", name: "notes" };
  const spy = jest.spyOn(api.unchain, "getSkillInventory").mockResolvedValue({ schema: "pupu.skill_inventory.v1", revision, diagnostics: [], skills: [{ id: "id", ...identity, description: "", aliases: [], model_invocable: true, user_invocable: true, reserved: false }] });
  const events = [];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, skill_enabled: true, engines: [{ id: "codex", installed: true }] })),
    skillPreview: jest.fn(async () => ({ identity, inventory_revision: revision, skill_revision: revision })),
    history: jest.fn(async ({ chatId, event }) => { if (event) { events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; } return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] }; }),
    request: jest.fn(async () => { throw new Error(code); }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.skills).toHaveLength(1));
  await act(async () => { await result.current.chooseSkill(result.current.skills[0].key); });
  await act(async () => { await result.current.send(); });
  expect(result.current.uncertain).toBe(false);
  expect(result.current.skillSelection).toBeNull();
  expect(events.some(event => event.event_type === "openbox.run.failed")).toBe(true);
  spy.mockRestore(); delete window.openboxOfflineAPI;
});

test("a Skill preview finishing after switching chats cannot select for the new chat", async () => {
  const api = require("../../../SERVICEs/api").default;
  const revision = `sha256:${"a".repeat(64)}`;
  const identity = { source: "skillpack", source_id: "skillpack.notes", name: "notes" };
  const spy = jest.spyOn(api.unchain, "getSkillInventory").mockResolvedValue({ schema: "pupu.skill_inventory.v1", revision, diagnostics: [], skills: [{ id: "id", ...identity, description: "", aliases: [], model_invocable: true, user_invocable: true, reserved: false }] });
  let finishPreview;
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, skill_enabled: true, engines: [{ id: "codex", installed: true }] })),
    skillPreview: jest.fn(() => new Promise(resolve => { finishPreview = resolve; })),
    history: jest.fn(async ({ chatId }) => ({ schema: "openbox.history.page.v1", chat_id: chatId, events: [] })),
  };
  const options = { chatId: "chat-1", input: "", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result, rerender } = renderHook(props => useOpenboxOffline(props), { initialProps: options });
  await waitFor(() => expect(result.current.skills).toHaveLength(1));
  act(() => { result.current.chooseSkill(result.current.skills[0].key); });
  await waitFor(() => expect(finishPreview).toBeDefined());
  rerender({ ...options, chatId: "chat-2" });
  await act(async () => { finishPreview({ identity, inventory_revision: revision, skill_revision: revision }); });
  expect(result.current.skillSelection).toBeNull();
  spy.mockRestore(); delete window.openboxOfflineAPI;
});

test("loads the Skill inventory automatically when the sidecar becomes ready", async () => {
  const api = require("../../../SERVICEs/api").default;
  const revision = `sha256:${"a".repeat(64)}`;
  const identity = { source: "skillpack", source_id: "skillpack.notes", name: "notes" };
  const inventory = { schema: "pupu.skill_inventory.v1", revision, diagnostics: [], skills: [
    { id: "id", ...identity, description: "Notes", aliases: [], model_invocable: true, user_invocable: true, reserved: false },
  ] };
  const spy = jest.spyOn(api.unchain, "getSkillInventory").mockResolvedValue(inventory);
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, skill_enabled: true, engines: [{ id: "codex", installed: true }] })),
    history: jest.fn(async ({ chatId }) => ({ schema: "openbox.history.page.v1", chat_id: chatId, events: [] })),
  };
  const options = {
    chatId: "chat-1", input: "", setInput: jest.fn(), setMessages: jest.fn(),
    setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: false, selectedModelId: "openbox:codex",
  };
  try {
    const { result, rerender } = renderHook(props => useOpenboxOffline(props), { initialProps: options });
    await waitFor(() => expect(result.current.skillEnabled).toBe(true));
    expect(spy).not.toHaveBeenCalled();
    expect(result.current.skills).toEqual([]);

    rerender({ ...options, ready: true });

    await waitFor(() => expect(result.current.skills).toEqual([{
      key: JSON.stringify([identity.source, identity.source_id, identity.name]),
      identity,
      inventory_revision: revision,
    }]));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(result.current.skillError).toBe("");
  } finally {
    spy.mockRestore();
    delete window.openboxOfflineAPI;
  }
});

test("malformed inventory is rejected instead of showing a partial Skill list", async () => {
  const api = require("../../../SERVICEs/api").default;
  const spy = jest.spyOn(api.unchain, "getSkillInventory").mockResolvedValue({ schema: "pupu.skill_inventory.v1", revision: `sha256:${"a".repeat(64)}`, diagnostics: [], skills: [{ source: "skillpack", name: "bad" }] });
  window.openboxOfflineAPI = { status: jest.fn(async () => ({ enabled: true, skill_enabled: true, engines: [{ id: "codex", installed: true }] })), history: jest.fn(async ({ chatId }) => ({ schema: "openbox.history.page.v1", chat_id: chatId, events: [] })) };
  const options = { chatId: "chat-1", input: "", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.skillError).toMatch(/Could not load/));
  expect(result.current.skills).toEqual([]);
  spy.mockRestore(); delete window.openboxOfflineAPI;
});

test("official legacy chat retains no tool even when a tool is selected elsewhere", async () => {
  const events = [
    { event_type: "user.message", payload: { text: "old", engine: "codex" }, attempt: { attempt_id: "old" } },
    { event_type: "host.started", payload: { engine: "codex", thread_id: "thread" }, attempt: { attempt_id: "old" } },
    { event_type: "assistant.message", payload: { text: "done" }, attempt: { attempt_id: "old" } },
  ];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }], tool_options: [{ id: "sha256_bytes", name: "SHA-256" }] })),
    inspect: jest.fn(async () => ({ auth: "authenticated" })),
    history: jest.fn(async ({ chatId, event }) => { if (event) { events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; } return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] }; }),
    request: jest.fn(async (action, payload) => action === "start" ? { run_id: payload.run_id, thread_id: "thread" } : { state: "completed", text: "done", approval_history: [] }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex", selectedToolkits: ["sha256_bytes"] };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady && result.current.officialReady).toBe(true));
  expect(result.current.toolBinding.toolId).toBeNull();
  await act(async () => { await result.current.send(); });
  expect(window.openboxOfflineAPI.request.mock.calls.find(call => call[0] === "start")[1]).not.toHaveProperty("tool_id");
  delete window.openboxOfflineAPI;
});

test("official unavailable tool is a definite pre-dispatch failure", async () => {
  const events = [];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }], tool_options: [{ id: "sha256_bytes", name: "SHA-256" }] })),
    inspect: jest.fn(async () => ({ auth: "authenticated" })),
    history: jest.fn(async ({ chatId, event }) => { if (event) { events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; } return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] }; }),
    request: jest.fn(async () => { throw new Error("OPENBOX_TOOL_SELECTION_UNAVAILABLE"); }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex", selectedToolkits: ["sha256_bytes"] };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady && result.current.officialReady).toBe(true));
  await act(async () => { await result.current.send(); });
  expect(result.current.uncertain).toBe(false);
  expect(result.current.error).toMatch(/No request was sent/);
  expect(events.some(event => event.event_type === "openbox.run.failed")).toBe(true);
  delete window.openboxOfflineAPI;
});


test("provider CLI refresh preserves a valid native model and fences a removed model", async () => {
  const { emitModelCatalogRefresh } = require("../../../SERVICEs/model_catalog_refresh");
  const model = { id: "actual-model", name: "Actual model" };
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }] })),
    inspect: jest.fn(async () => ({ auth: "authenticated", metadata_status: "available", model_options: [model] })),
    history: jest.fn(async ({ chatId }) => ({ schema: "openbox.history.page.v1", chat_id: chatId, events: [] })),
    request: jest.fn(),
  };
  const options = { chatId: "chat-refresh", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.inspection?.auth).toBe("authenticated"));
  await waitFor(() => expect(result.current.officialReady).toBe(true));
  act(() => result.current.setNativeModel(model.id));
  act(() => emitModelCatalogRefresh({ source: "cli", engine: "codex", metadata: { auth: "authenticated", metadata_status: "available", model_options: [model] } }));
  expect(result.current.nativeModel).toBe(model.id);
  await waitFor(() => expect(result.current.officialReady).toBe(true));
  act(() => emitModelCatalogRefresh({ source: "cli", engine: "codex", metadata: { auth: "authenticated", metadata_status: "available", model_options: [] } }));
  expect(result.current.nativeModel).toBe(model.id);
  expect(result.current.officialReady).toBe(false);
  await act(async () => { await result.current.send(); });
  expect(window.openboxOfflineAPI.request).not.toHaveBeenCalled();
  delete window.openboxOfflineAPI;
});

test("a late CLI history read cannot replace messages after switching to an API model", async () => {
  let finishHistory;
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engines: [{ id: "codex", installed: true }] })),
    history: jest.fn(() => new Promise(resolve => { finishHistory = resolve; })),
  };
  const options = { chatId: "shared-chat", input: "", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { rerender } = renderHook(props => useOpenboxOffline(props), { initialProps: options });
  await waitFor(() => expect(finishHistory).toBeDefined());
  rerender({ ...options, selectedModelId: "openai:actual-model" });
  await act(async () => { finishHistory({ schema: "openbox.history.page.v1", chat_id: options.chatId, events: [] }); });
  expect(options.setMessages).not.toHaveBeenCalled();
  expect(options.setChatMessages).not.toHaveBeenCalled();
  delete window.openboxOfflineAPI;
});

test("a delayed saved intent does not clear the newly active chat draft", async () => {
  let saveIntent;
  const events = new Map();
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, engine: "codex" })),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) {
        if (event.event_type === "user.message") await new Promise(resolve => { saveIntent = resolve; });
        events.set(chatId, [...(events.get(chatId) || []), { ...event, attempt: { attempt_id: event.attempt_id } }]);
        return {};
      }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events: events.get(chatId) || [] };
    }),
    request: jest.fn(async (action, payload) => action === "start" ? { run_id: payload.run_id, thread_id: "thread" } : { state: "completed", text: "done", approval_history: [] }),
  };
  const options = { chatId: "original-chat", input: "original message", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true };
  const { result, rerender } = renderHook(props => useOpenboxOffline(props), { initialProps: options });
  await waitFor(() => expect(result.current.historyReady).toBe(true));
  let sending;
  act(() => { sending = result.current.send(); });
  await waitFor(() => expect(saveIntent).toBeDefined());
  rerender({ ...options, chatId: "new-chat", input: "new draft" });
  await act(async () => { saveIntent(); await sending; });
  expect(options.setInput).not.toHaveBeenCalled();
  expect(events.get("original-chat").some(event => event.event_type === "assistant.message")).toBe(true);
  expect(events.has("new-chat")).toBe(false);
  delete window.openboxOfflineAPI;
});

test("an older provider status response cannot undo a later uninstall", async () => {
  const { emitModelCatalogRefresh } = require("../../../SERVICEs/model_catalog_refresh");
  let finishOlder, finishLatest;
  const snapshot = installed => ({ enabled: true, service: "official", engines: [{ id: "codex", installed }] });
  const metadata = { auth: "authenticated", metadata_status: "available", model_options: [] };
  window.openboxOfflineAPI = {
    status: jest.fn().mockResolvedValueOnce(snapshot(true))
      .mockImplementationOnce(() => new Promise(resolve => { finishOlder = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { finishLatest = resolve; })),
    inspect: jest.fn(async () => metadata),
    history: jest.fn(async ({ chatId }) => ({ schema: "openbox.history.page.v1", chat_id: chatId, events: [] })),
  };
  const options = { chatId: "refresh-race", input: "", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.inspection?.auth).toBe("authenticated"));
  act(() => emitModelCatalogRefresh({ source: "cli", engine: "codex", metadata }));
  act(() => emitModelCatalogRefresh({ source: "cli", engine: "codex", metadata }));
  await act(async () => { finishLatest(snapshot(false)); });
  expect(result.current.engineInstalled).toBe(false);
  await act(async () => { finishOlder(snapshot(true)); });
  expect(result.current.engineInstalled).toBe(false);
  expect(result.current.officialReady).toBe(false);
  delete window.openboxOfflineAPI;
});

test("provider refresh during initial status loading adopts the full latest status", async () => {
  const { emitModelCatalogRefresh } = require("../../../SERVICEs/model_catalog_refresh");
  let finishInitial;
  const snapshot = { enabled: true, service: "official", skill_enabled: true, engines: [{ id: "codex", installed: true }] };
  window.openboxOfflineAPI = {
    status: jest.fn().mockImplementationOnce(() => new Promise(resolve => { finishInitial = resolve; })).mockResolvedValue(snapshot),
    inspect: jest.fn(async () => ({ auth: "unauthenticated", metadata_status: "unavailable", model_options: [] })),
    history: jest.fn(async ({ chatId }) => ({ schema: "openbox.history.page.v1", chat_id: chatId, events: [] })),
  };
  const options = { chatId: "initial-status", input: "", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: false, selectedModelId: "openbox:codex" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(finishInitial).toBeDefined());
  act(() => emitModelCatalogRefresh({ source: "cli", engine: "codex" }));
  await waitFor(() => expect(result.current.checking).toBe(false));
  expect(result.current.official && result.current.managed && result.current.skillEnabled).toBe(true);
  await act(async () => { finishInitial({ enabled: false, engines: [] }); });
  expect(result.current.available && result.current.official && result.current.engineInstalled).toBe(true);
  delete window.openboxOfflineAPI;
});

test("each CLI rail receives its own catalog and cross-engine model selection survives switching", async () => {
  const catalogs = { codex: [{ id: "codex-model", name: "Codex model" }], claude: [{ id: "claude-model", name: "Claude model" }] };
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }, { id: "claude", installed: true }] })),
    inspect: jest.fn(async id => ({ auth: "authenticated", metadata_status: "available", model_options: catalogs[id] })),
    history: jest.fn(async ({ chatId }) => ({ schema: "openbox.history.page.v1", chat_id: chatId, events: [] })),
  };
  const options = { chatId: "catalogs", input: "", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result, rerender } = renderHook(props => useOpenboxOffline(props), { initialProps: options });
  await waitFor(() => expect(result.current.modelsByEngine).toEqual(catalogs));
  act(() => result.current.selectNativeModel("claude", "claude-model"));
  rerender({ ...options, selectedModelId: "openbox:claude" });
  await waitFor(() => expect(result.current.inspection?.engine).toBe("claude"));
  expect(result.current.nativeModel).toBe("claude-model");
  expect(result.current.officialReady).toBe(true);
  expect(result.current.modelsByEngine.codex).toEqual(catalogs.codex);
  delete window.openboxOfflineAPI;
});


test.each([true, false])("generic PuPu calls preserve native selection and project read plus %s approval once", async approved => {
  const events = [];
  const setMessages = jest.fn();
  let answered = false;
  const approval = { id: "approval-edit", tool: "write", arguments: { path: "/workspace/a", content: "x" }, interact_type: "code_diff", interact_config: { unified_diff: "+x" } };
  const capabilities = { descriptor_digest: "a".repeat(64), unsupported: [{ toolkit_id: "core", tool_name: "shell", reason: "tool_capability_unavailable" }] };
  const read = { call_id: "call-read", tool: "read", arguments: { path: "/workspace/a" }, receipt: { status: "completed", result: { content: "old" } } };
  const write = { call_id: "call-write", tool: "write", arguments: approval.arguments, receipt: { status: "completed", result: approved ? { bytes_written: 1 } : { denied: true } } };
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }], pupu_tools: true })),
    inspect: jest.fn(async () => ({ auth: "authenticated", metadata_status: "available", model_options: [] })),
    history: jest.fn(async ({ chatId, event }) => {
      if (event) { if (!events.some(e => e.event_id === event.event_id)) events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; }
      return { schema: "openbox.history.page.v1", chat_id: chatId, events: [...events] };
    }),
    request: jest.fn(async (action, payload) => {
      if (action === "start") return { run_id: payload.run_id, thread_id: "thread", tool_capabilities: capabilities };
      if (action === "respond") { answered = true; return {}; }
      if (!answered) return { state: "approval", approval, approval_history: [], tool_history: [read] };
      return { state: "completed", text: "done", approval_history: [{ ...approval, call_id: "call-write", decision: approved ? "allow" : "deny", receipt: write.receipt }], tool_history: [read, write] };
    }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages, setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex", selectedToolkits: ["core"], selectedWorkspaceIds: ["workspace-1"] };
  const { result, unmount } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady && result.current.officialReady).toBe(true));
  act(() => { result.current.send(); });
  await waitFor(() => expect(result.current.pending[approval.id]).toBeDefined());
  expect(result.current.pending[approval.id]).toMatchObject({ interactType: "code_diff", interactConfig: { unified_diff: "+x" } });
  expect(window.openboxOfflineAPI.request).toHaveBeenCalledWith("start", expect.objectContaining({ tool_choice: { toolkit_ids: ["core"], workspace_ids: ["workspace-1"] } }), "codex");
  await act(async () => { await result.current.decide({ confirmationId: approval.id, approved }); });
  await waitFor(() => expect(result.current.running).toBe(false));
  const messages = setMessages.mock.calls.map(([value]) => value).filter(Array.isArray).at(-1);
  const frames = messages.find(message => message.content === "done").traceFrames;
  expect(frames.map(frame => [frame.type, frame.payload.call_id])).toEqual([["tool_call", "call-read"], ["tool_result", "call-read"], ["tool_call", "call-write"], ["tool_result", "call-write"]]);
  expect(frames[3].payload.result).toEqual(write.receipt);
  expect(events.filter(event => event.event_type === "tool.decision")).toHaveLength(1);
  expect(events.filter(event => event.event_type === "openbox.tool.call")).toHaveLength(2);
  unmount();
  const replay = renderHook(() => useOpenboxOffline({ ...options, selectedToolkits: [], selectedWorkspaceIds: [] }));
  await waitFor(() => expect(replay.result.current.toolBinding?.toolkitIds).toEqual(["core"]));
  expect(replay.result.current.toolBinding.workspaceIds).toEqual(["workspace-1"]);
  expect(replay.result.current.toolCapabilities).toEqual(capabilities);
  expect(events.find(event => event.event_type === "host.started").payload.tool_capabilities).toEqual(capabilities);
  replay.unmount();
  delete window.openboxOfflineAPI;
});

test("generic pre-dispatch tool failure is recorded without an unknown outcome", async () => {
  const events = [];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }], pupu_tools: true })),
    inspect: jest.fn(async () => ({ auth: "authenticated", metadata_status: "available", model_options: [] })),
    history: jest.fn(async ({ chatId, event }) => { if (event) { events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; } return { schema: "openbox.history.page.v1", chat_id: chatId, events }; }),
    request: jest.fn(async () => { throw new Error("OPENBOX_TOOLS_UNAVAILABLE"); }),
  };
  const options = { chatId: "chat-1", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex", selectedToolkits: ["core"], selectedWorkspaceIds: ["w"] };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.historyReady && result.current.officialReady).toBe(true));
  await act(async () => { await result.current.send(); });
  expect(result.current.uncertain).toBe(false);
  expect(events.some(event => event.event_type === "openbox.run.failed")).toBe(true);
  delete window.openboxOfflineAPI;
});

const cliMetadata = (model, values = ["low", "high"]) => ({
  auth: "authenticated", metadata_status: "available",
  model_options: [{ id: "model-a", name: "Model A" }, { id: "model-b", name: "Model B" }],
  inspected_model: model,
  reasoning_option: { id: "reasoning_effort", current_value: values[0], options: values.map(value => ({ value, name: `Native ${value}` })) },
});

test("CLI effort uses inspected model values, records requested and verified effective values, and restores them", async () => {
  window.localStorage.clear();
  const events = [];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }] })),
    inspect: jest.fn(async (_engine, model) => cliMetadata(model || "model-a")),
    history: jest.fn(async ({ chatId, event }) => { if (event) { if (!events.some(e => e.event_id === event.event_id)) events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; } return { schema: "openbox.history.page.v1", chat_id: chatId, events }; }),
    request: jest.fn(async (action, payload) => action === "start" ? { run_id: payload.run_id, thread_id: "thread", effective_reasoning_effort: payload.reasoning_effort } : { state: "completed", text: "done", approval_history: [] }),
  };
  const options = { chatId: "effort-chat", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const mounted = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(mounted.result.current.reasoningOption?.options).toEqual([{ value: "low", name: "Native low" }, { value: "high", name: "Native high" }]));
  act(() => mounted.result.current.setNativeModel("model-a"));
  await waitFor(() => expect(mounted.result.current.officialReady && mounted.result.current.reasoningOption).toBeTruthy());
  act(() => mounted.result.current.selectReasoningEffort("high"));
  await act(async () => { await mounted.result.current.send(); });
  expect(window.openboxOfflineAPI.request).toHaveBeenCalledWith("start", expect.objectContaining({ model_id: "model-a", reasoning_effort: "high" }), "codex");
  expect(events.find(event => event.event_type === "user.message").payload).toMatchObject({ model_id: "model-a", reasoning_effort: "high" });
  expect(events.find(event => event.event_type === "host.started").payload).toMatchObject({ model_id: "model-a", reasoning_effort: "high", effective_reasoning_effort: "high" });
  mounted.unmount();
  const replay = renderHook(() => useOpenboxOffline({ ...options, input: "next" }));
  await waitFor(() => expect(replay.result.current.reasoningEffort).toBe("high"));
  expect(replay.result.current.nativeModel).toBe("model-a");
  replay.unmount();
  delete window.openboxOfflineAPI;
});

test("changing the native model fences late effort metadata", async () => {
  window.localStorage.clear();
  let resolveA;
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }] })),
    inspect: jest.fn((_engine, model) => model === "model-a" ? new Promise(resolve => { resolveA = resolve; }) : Promise.resolve(cliMetadata(model || "model-b", model === "model-b" ? ["native-b"] : ["default"]))),
    history: jest.fn(async ({ chatId }) => ({ schema: "openbox.history.page.v1", chat_id: chatId, events: [] })),
    request: jest.fn(),
  };
  const options = { chatId: "chat", input: "", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.inspection?.auth === "authenticated" && result.current.reasoningOption).toBeTruthy());
  act(() => result.current.setNativeModel("model-a"));
  await waitFor(() => expect(resolveA).toBeDefined());
  expect(result.current.reasoningOption).toBeNull();
  act(() => result.current.setNativeModel("model-b"));
  await waitFor(() => expect(result.current.reasoningOption?.current_value).toBe("native-b"));
  await act(async () => resolveA(cliMetadata("model-a", ["stale-a"])));
  expect(result.current.reasoningOption.options[0].value).toBe("native-b");
  delete window.openboxOfflineAPI;
});

test("mismatched effective effort is unknown and never retried", async () => {
  window.localStorage.clear();
  const events = [];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }] })),
    inspect: jest.fn(async (_engine, model) => cliMetadata(model || "model-a")),
    history: jest.fn(async ({ chatId, event }) => { if (event) { events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; } return { schema: "openbox.history.page.v1", chat_id: chatId, events }; }),
    request: jest.fn(async (_action, payload) => ({ run_id: payload.run_id, thread_id: "thread", effective_reasoning_effort: "different" })),
  };
  const options = { chatId: "chat", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.officialReady && result.current.reasoningOption).toBeTruthy());
  act(() => result.current.setNativeModel("model-a"));
  await waitFor(() => expect(result.current.officialReady && result.current.reasoningOption).toBeTruthy());
  act(() => result.current.selectReasoningEffort("high"));
  await act(async () => { await result.current.send(); });
  expect(result.current.uncertain).toBe(true);
  expect(events.some(event => event.event_type === "host.started")).toBe(false);
  expect(window.openboxOfflineAPI.request.mock.calls.filter(([action]) => action === "start")).toHaveLength(1);
  delete window.openboxOfflineAPI;
});

test("inspected defaults do not override an existing native session without an explicit selection", async () => {
  window.localStorage.clear();
  const events = [];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }] })),
    inspect: jest.fn(async (_engine, model) => cliMetadata(model || "model-a")),
    history: jest.fn(async ({ chatId, event }) => { if (event) { if (!events.some(e => e.event_id === event.event_id)) events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; } return { schema: "openbox.history.page.v1", chat_id: chatId, events }; }),
    request: jest.fn(async (action, payload) => action === "start" ? { run_id: payload.run_id, thread_id: "thread", effective_reasoning_effort: null } : { state: "completed", text: "done", approval_history: [] }),
  };
  const options = { chatId: "chat", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.officialReady && result.current.reasoningOption).toBeTruthy());
  expect(result.current.reasoningEffort).toBeNull();
  act(() => result.current.selectReasoningEffort("high"));
  expect(result.current.reasoningEffort).toBeNull();
  await act(async () => { await result.current.send(); });
  const start = window.openboxOfflineAPI.request.mock.calls.find(([action]) => action === "start")[1];
  expect(start).not.toHaveProperty("model_id");
  expect(start).not.toHaveProperty("reasoning_effort");
  delete window.openboxOfflineAPI;
});

test("predispatch effort rejection leaves tool selection retryable after reopen", async () => {
  window.localStorage.clear();
  const events = [];
  let attempts = 0;
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }], pupu_tools: true })),
    inspect: jest.fn(async (_engine, model) => cliMetadata(model || "model-a")),
    history: jest.fn(async ({ chatId, event }) => { if (event) { if (!events.some(e => e.event_id === event.event_id)) events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; } return { schema: "openbox.history.page.v1", chat_id: chatId, events }; }),
    request: jest.fn(async (action, payload) => {
      if (action === "start") {
        if (++attempts === 1) throw new Error("OPENBOX_EFFORT_UNAVAILABLE");
        return { run_id: payload.run_id, thread_id: "thread", effective_reasoning_effort: payload.reasoning_effort };
      }
      return { state: "completed", text: "done", approval_history: [] };
    }),
  };
  const options = { chatId: "chat", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex", selectedToolkits: ["core"], selectedWorkspaceIds: ["ws"] };
  const first = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(first.result.current.officialReady && first.result.current.reasoningOption).toBeTruthy());
  act(() => first.result.current.setNativeModel("model-a"));
  await waitFor(() => expect(first.result.current.officialReady && first.result.current.reasoningOption).toBeTruthy());
  act(() => first.result.current.selectReasoningEffort("high"));
  await act(async () => { await first.result.current.send(); });
  expect(first.result.current.uncertain).toBe(false);
  expect(first.result.current.requiresNewChat).toBe(false);
  first.unmount();
  const reopened = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(reopened.result.current.historyReady && reopened.result.current.reasoningEffort === "high").toBe(true));
  expect(reopened.result.current.toolBinding).toBeNull();
  act(() => reopened.result.current.selectReasoningEffort("low"));
  await act(async () => { await reopened.result.current.send(); });
  const starts = window.openboxOfflineAPI.request.mock.calls.filter(([action]) => action === "start");
  expect(starts).toHaveLength(2);
  expect(starts[1][1]).toMatchObject({ reasoning_effort: "low", tool_choice: { toolkit_ids: ["core"], workspace_ids: ["ws"] } });
  reopened.unmount();
  delete window.openboxOfflineAPI;
});

test("reopening with an unavailable saved native effort blocks sending until explicitly corrected", async () => {
  window.localStorage.clear();
  const run = "0123456789abcdef0123456789abcdef";
  const events = [
    { event_id: "user", event_type: "user.message", attempt: { attempt_id: run }, payload: { text: "old", engine: "codex", model_id: "model-a", reasoning_effort: "retired" } },
    { event_id: "done", event_type: "assistant.message", attempt: { attempt_id: run }, payload: { text: "done" } },
  ];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }] })),
    inspect: jest.fn(async (_engine, model) => cliMetadata(model || "model-a")),
    history: jest.fn(async ({ chatId }) => ({ schema: "openbox.history.page.v1", chat_id: chatId, events })),
    request: jest.fn(),
  };
  const options = { chatId: "chat", input: "next", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.reasoningEffort).toBe("retired"));
  expect(result.current.officialReady).toBe(false);
  expect(result.current.error).toMatch(/saved reasoning effort is unavailable/);
  await act(async () => { await result.current.send(); });
  expect(window.openboxOfflineAPI.request).not.toHaveBeenCalled();
  act(() => result.current.selectReasoningEffort("low"));
  await waitFor(() => expect(result.current.officialReady).toBe(true));
  delete window.openboxOfflineAPI;
});

test("refresh cannot silently drop a chosen effort when the native option disappears", async () => {
  window.localStorage.clear();
  let available = ["low", "high"];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }] })),
    inspect: jest.fn(async (_engine, model) => cliMetadata(model || "model-a", available)),
    history: jest.fn(async ({ chatId }) => ({ schema: "openbox.history.page.v1", chat_id: chatId, events: [] })),
    request: jest.fn(),
  };
  const options = { chatId: "chat", input: "hello", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  await waitFor(() => expect(result.current.officialReady && result.current.reasoningOption).toBeTruthy());
  act(() => result.current.setNativeModel("model-a"));
  await waitFor(() => expect(result.current.officialReady && result.current.reasoningOption).toBeTruthy());
  act(() => result.current.selectReasoningEffort("high"));
  available = ["low"];
  await act(async () => { await result.current.refreshInspection(); });
  await waitFor(() => expect(result.current.reasoningOption?.options).toEqual([{ value: "low", name: "Native low" }]));
  expect(result.current.reasoningEffort).toBe("high");
  expect(result.current.officialReady).toBe(false);
  await act(async () => { await result.current.send(); });
  expect(window.openboxOfflineAPI.request).not.toHaveBeenCalled();
  delete window.openboxOfflineAPI;
});

test.each(["high", null])("recovery journals only a poll-proven native effort (%s)", async effective => {
  window.localStorage.clear();
  const run = "0123456789abcdef0123456789abcdef";
  const events = [{ event_id: `ob-${run}.user`, event_type: "user.message", attempt: { attempt_id: run }, payload: { text: "hello", engine: "codex", model_id: "model-a", reasoning_effort: "high" } }];
  window.openboxOfflineAPI = {
    status: jest.fn(async () => ({ enabled: true, service: "official", engines: [{ id: "codex", installed: true }] })),
    inspect: jest.fn(async (_engine, model) => cliMetadata(model || "model-a")),
    history: jest.fn(async ({ chatId, event }) => { if (event) { if (!events.some(e => e.event_id === event.event_id)) events.push({ ...event, attempt: { attempt_id: event.attempt_id } }); return {}; } return { schema: "openbox.history.page.v1", chat_id: chatId, events }; }),
    request: jest.fn(async () => ({ state: "completed", thread_id: "thread", text: "done", approval_history: [], effective_reasoning_effort: effective })),
  };
  const options = { chatId: "chat", input: "", setInput: jest.fn(), setMessages: jest.fn(), setChatMessages: jest.fn(), markChatStarted: jest.fn(), ready: true, selectedModelId: "openbox:codex" };
  const { result } = renderHook(() => useOpenboxOffline(options));
  if (effective) {
    await waitFor(() => expect(events.some(event => event.event_type === "assistant.message")).toBe(true));
    expect(events.find(event => event.event_type === "host.started").payload.effective_reasoning_effort).toBe("high");
  } else {
    await waitFor(() => expect(result.current.uncertain).toBe(true));
    expect(events.some(event => event.event_type === "host.started")).toBe(false);
  }
  expect(window.openboxOfflineAPI.request.mock.calls.every(([action]) => action === "poll")).toBe(true);
  delete window.openboxOfflineAPI;
});

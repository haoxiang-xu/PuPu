import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { RETRY_LIMIT, createGooseDevRunController } from "./goose_dev_run_controller";
import GooseDevRunPanel from "./goose_dev_run_panel";

/* PuPu#522 S4, Code Owner review of 31ce7890 (S4-CO-01, 03, 04, 05): the run
 * controller outside the panel. Timers are a manual queue so every ordering is
 * explicit. */

const manualTimers = () => {
  const due = new Map();
  let next = 1;
  return {
    timers: {
      set: (fn, delay) => { const id = next++; due.set(id, { fn, delay }); return id; },
      clear: (id) => due.delete(id),
    },
    pending: () => [...due.values()],
    // Run every timer that is due now (each one schedules at most one more).
    fire: async () => {
      const now = [...due.entries()];
      due.clear();
      for (const [, t] of now) t.fn();
      await flush();
    },
  };
};
const flush = () => act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); });
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};
const snap = (runId, status, extra = {}) => ({ run_id: runId, status, refusal: null, pending: null, output: null, invocations: [], ...extra });
const session = { document: { id: "goose-dev-copy", kind: "agent" }, edit_token: "tok-1", dirty: false };
const err = (code, runId) => Object.assign(new Error(code), { code, ...(runId ? { runId } : {}) });

test("S4-CO-01: a start whose reply was lost is read by its original ID; Run stays off and nothing is started again", async () => {
  const t = manualTimers();
  const api = {
    start: jest.fn(async () => { throw err("goose_dev_start_unconfirmed", "run-a"); }),
    poll: jest.fn(async (id) => snap(id, "waiting", { pending: { interaction_id: "i-1", tool: "file_sha256", environment_id: "env", arguments: {} } })),
    respond: jest.fn(), cancel: jest.fn(async (id) => snap(id, "cancelled")),
  };
  const c = createGooseDevRunController(api, t.timers);
  await act(() => c.start({ session, onSave: jest.fn(), text: "x" }));
  expect(c.getState().runId).toBe("run-a");
  expect(c.live()).toBe(true);
  await act(() => c.start({ session, onSave: jest.fn(), text: "again" }));
  expect(api.start).toHaveBeenCalledTimes(1);
  await t.fire();
  expect(api.poll).toHaveBeenCalledWith("run-a");
  expect(c.getState().run.pending.interaction_id).toBe("i-1");
  await act(() => c.stop());
  expect(api.cancel).toHaveBeenCalledWith("run-a");
  expect(c.live()).toBe(false);
});

test("S4-CO-01: the Host not knowing the start yet keeps the original ID and Run off; the run found later is shown", async () => {
  const t = manualTimers();
  const api = {
    start: jest.fn(async () => { throw err("goose_dev_start_unconfirmed", "run-a"); }),
    poll: jest.fn()
      .mockRejectedValueOnce(err("goose_dev_start_unconfirmed", "run-a"))
      .mockResolvedValue(snap("run-a", "running")),
    respond: jest.fn(), cancel: jest.fn(),
  };
  const c = createGooseDevRunController(api, t.timers);
  await act(() => c.start({ session, onSave: jest.fn(), text: "x" }));
  await t.fire(); // not known yet
  expect(c.getState()).toMatchObject({ runId: "run-a", run: null });
  expect(c.live()).toBe(true);
  await act(() => c.start({ session, onSave: jest.fn(), text: "again" }));
  expect(api.start).toHaveBeenCalledTimes(1);
  await t.fire(); // registered now
  expect(c.getState().run).toMatchObject({ run_id: "run-a", status: "running" });
});

test("S4-CO-04: a failed read is retried (read-only), and waiting, completion and a lost Host stay observable", async () => {
  const t = manualTimers();
  const replies = [
    () => { throw err("goose_dev_unconfirmed"); },
    async (id) => snap(id, "waiting", { pending: { interaction_id: "i-1", tool: "t", environment_id: "e", arguments: {} } }),
    () => { throw err("goose_dev_unconfirmed"); },
    async (id) => snap(id, "completed", { output: { message: "done" } }),
  ];
  const api = {
    start: jest.fn(async () => snap("run-a", "running")),
    poll: jest.fn(async (id) => replies.shift()(id)),
    respond: jest.fn(), cancel: jest.fn(),
  };
  const c = createGooseDevRunController(api, t.timers);
  await act(() => c.start({ session, onSave: jest.fn(), text: "x" }));
  await t.fire(); // fails
  expect(c.getState().error.code).toBe("goose_dev_unconfirmed");
  expect(t.pending()).toHaveLength(1); // retry scheduled
  await t.fire(); // waiting
  expect(c.getState()).toMatchObject({ error: null, run: { status: "waiting" } });
  await t.fire(); // fails again
  await t.fire(); // completed
  expect(c.getState().run).toMatchObject({ status: "completed", output: { message: "done" } });
  expect(t.pending()).toEqual([]);
  expect(api.start).toHaveBeenCalledTimes(1);
});

test("S4-CO-04: after the retry limit reading stops; Refresh reads once more and resumes, Host-lost Unknown included", async () => {
  const t = manualTimers();
  let fail = true;
  const api = {
    start: jest.fn(async () => snap("run-a", "running")),
    poll: jest.fn(async (id) => {
      if (fail) throw err("goose_dev_unconfirmed");
      return snap(id, "outcome_unknown", { host_lost: { code: "goose_dev_host_lost", message: "The OpenBox Host exited", detail: "log" } });
    }),
    respond: jest.fn(), cancel: jest.fn(),
  };
  const c = createGooseDevRunController(api, t.timers);
  await act(() => c.start({ session, onSave: jest.fn(), text: "x" }));
  for (let i = 0; i < RETRY_LIMIT; i += 1) await t.fire();
  expect(c.getState().stalled).toBe(true);
  expect(t.pending()).toEqual([]);
  expect(api.poll).toHaveBeenCalledTimes(RETRY_LIMIT);
  fail = false;
  await act(() => c.refresh());
  expect(c.getState()).toMatchObject({ stalled: false, run: { status: "outcome_unknown", host_lost: { code: "goose_dev_host_lost" } } });
  expect(api.start).toHaveBeenCalledTimes(1);
});

test("S4-CO-05: a late read of run A cannot replace run B or take over its polling", async () => {
  const t = manualTimers();
  const lateA = deferred();
  const api = {
    start: jest.fn()
      .mockResolvedValueOnce(snap("run-a", "running"))
      .mockResolvedValueOnce(snap("run-b", "running")),
    poll: jest.fn((id) => (id === "run-a" ? lateA.promise : Promise.resolve(snap(id, "running")))),
    respond: jest.fn(),
    cancel: jest.fn(async (id) => snap(id, "cancelled")),
  };
  const c = createGooseDevRunController(api, t.timers);
  await act(() => c.start({ session, onSave: jest.fn(), text: "a" }));
  await t.fire(); // poll A is now in flight
  await act(() => c.stop()); // A ends
  expect(c.getState().run).toMatchObject({ run_id: "run-a", status: "cancelled" });
  await act(() => c.start({ session, onSave: jest.fn(), text: "b" }));
  expect(c.getState().runId).toBe("run-b");
  const bTimers = t.pending().length;
  lateA.resolve(snap("run-a", "running"));
  await flush();
  expect(c.getState().run).toMatchObject({ run_id: "run-b", status: "running" });
  expect(t.pending()).toHaveLength(bTimers); // B's poll is still the only one
  await t.fire();
  expect(api.poll).toHaveBeenLastCalledWith("run-b");
  await act(() => c.stop());
  expect(api.cancel).toHaveBeenLastCalledWith("run-b");
});

test("S4-CO-03: hiding and reopening the panel keeps the run, its approval, Stop and the Unknown gate", async () => {
  const t = manualTimers();
  const pending = { interaction_id: "i-1", invocation_id: "v-1", tool: "file_sha256", environment_id: "env.rust.core", arguments: { path: "a" } };
  const reads = [snap("run-a", "waiting", { pending }), snap("run-a", "outcome_unknown")];
  const api = {
    start: jest.fn(async () => snap("run-a", "running")),
    poll: jest.fn(async () => reads.shift()),
    respond: jest.fn(), cancel: jest.fn(),
  };
  const controller = createGooseDevRunController(api, t.timers);
  const doc = {
    schema_version: 1, kind: "agent", id: "goose-dev-copy", name: "copy",
    nodes: [{ id: "end", type: "end", config: { execution: { inputs: [{ name: "message", missing: "error", value: { kind: "ref", node_id: "agent", path: ["message"] } }],
      outputs: [{ name: "message", source: { kind: "input", path: ["message"] } }] } } }],
    edges: [],
  };
  const deps = { status: jest.fn(async () => ({ enabled: true })), controller };
  const view = () => <GooseDevRunPanel session={{ document: doc, edit_token: "tok-1", dirty: false }} onSave={jest.fn()} isDark={false} deps={deps} />;

  const first = render(view());
  fireEvent.change(await screen.findByTestId("goose-dev-task"), { target: { value: "x" } });
  await act(async () => { fireEvent.click(screen.getByTestId("goose-dev-run")); });
  first.unmount(); // Run closed while running
  await t.fire(); // the controller keeps reading: now waiting for approval
  render(view());
  expect(await screen.findByTestId("goose-dev-approval")).toBeTruthy();
  expect(screen.getByTestId("goose-dev-stop")).toBeTruthy();
  await t.fire(); // outcome_unknown
  expect(screen.getByTestId("goose-dev-unknown")).toBeTruthy();
  fireEvent.click(screen.getByTestId("goose-dev-unknown-ack"));
  expect(controller.getState().unknownAcknowledged).toBe("run-a");
  // The confirmation survives closing the panel too.
  const again = render(view());
  await flush();
  expect(again.queryAllByTestId("goose-dev-unknown")).toEqual([]);
  expect(api.respond).not.toHaveBeenCalled();
  expect(api.cancel).not.toHaveBeenCalled();
});

test("within one run, an older read that answers late does not overwrite a newer snapshot", async () => {
  const t = manualTimers();
  const slow = deferred();
  const api = {
    start: jest.fn(async () => snap("run-a", "running")),
    poll: jest.fn().mockImplementationOnce(() => slow.promise).mockResolvedValue(snap("run-a", "completed", { output: { message: "done" } })),
    respond: jest.fn(), cancel: jest.fn(),
  };
  const c = createGooseDevRunController(api, t.timers);
  await act(() => c.start({ session, onSave: jest.fn(), text: "x" }));
  await t.fire(); // read 1 in flight
  await act(() => c.refresh()); // read 2 answers first: completed
  expect(c.getState().run.status).toBe("completed");
  slow.resolve(snap("run-a", "running"));
  await flush();
  expect(c.getState().run.status).toBe("completed");
  expect(t.pending()).toEqual([]);
});

describe("S4 guardian review of 9f528b93: a run is bound to the Agent shown when Run was pressed", () => {
  const dirtyA = { document: { id: "agent-a", kind: "agent" }, edit_token: "tok-a0", dirty: true };
  const savedA = { document: { id: "agent-a", kind: "agent" }, edit_token: "tok-a1", dirty: false };
  const savedB = { document: { id: "agent-b", kind: "agent" }, edit_token: "tok-b1", dirty: false };
  const api = () => ({ start: jest.fn(async (cmd) => snap("run-x", "running", { cmd })), poll: jest.fn(), respond: jest.fn(), cancel: jest.fn() });

  test("a save that comes back with another Agent's session (B opened meanwhile) never starts, with either ID", async () => {
    const a = api();
    const save = deferred();
    const c = createGooseDevRunController(a, manualTimers().timers);
    const started = c.start({ session: dirtyA, onSave: () => save.promise, text: "x", isOpen: () => true });
    save.resolve(savedB);
    await act(() => started);
    expect(a.start).not.toHaveBeenCalled();
    expect(c.getState()).toMatchObject({ runId: null, busy: false, error: { code: "goose_dev_target_changed" } });
  });

  test("a save of A that finishes after the author opened B is dropped too", async () => {
    const a = api();
    const save = deferred();
    let open = "agent-a";
    const c = createGooseDevRunController(a, manualTimers().timers);
    const started = c.start({ session: dirtyA, onSave: () => save.promise, text: "x", isOpen: (id) => id === open });
    open = "agent-b";
    save.resolve(savedA);
    await act(() => started);
    expect(a.start).not.toHaveBeenCalled();
    expect(c.getState().error.code).toBe("goose_dev_target_changed");
  });

  test("a save of A that finishes while A is still open starts A with A's new token", async () => {
    const a = api();
    const save = deferred();
    const c = createGooseDevRunController(a, manualTimers().timers);
    const started = c.start({ session: dirtyA, onSave: () => save.promise, text: "x", isOpen: (id) => id === "agent-a" });
    save.resolve(savedA);
    await act(() => started);
    expect(a.start).toHaveBeenCalledWith(expect.objectContaining({ resource_id: "agent-a", expected_edit_token: "tok-a1" }));
  });

  test("a save that comes back for a new sitting of the same Agent (reopened while saving) never starts", async () => {
    const a = api();
    const save = deferred();
    const c = createGooseDevRunController(a, manualTimers().timers);
    const started = c.start({ session: { ...dirtyA, open_id: 3 }, onSave: () => save.promise, text: "x", isOpen: () => true });
    save.resolve({ ...savedA, open_id: 4 });
    await act(() => started);
    expect(a.start).not.toHaveBeenCalled();
    expect(c.getState().error.code).toBe("goose_dev_target_changed");
  });

  test("through the panel: reopening the same Agent during a slow save sends nothing; a started run still shows when reopened", async () => {
    const save = deferred();
    const start = jest.fn(async () => snap("run-x", "running"));
    const deps = { status: jest.fn(async () => ({ enabled: true })), start, poll: jest.fn(async (id) => snap(id, "running")), respond: jest.fn(), cancel: jest.fn() };
    const doc = { schema_version: 1, kind: "agent", id: "agent-a", name: "a", nodes: [
      { id: "start", type: "start", config: { execution: { outputs: [{ name: "text", source: { kind: "result", path: ["text"] } }] } } },
      { id: "end", type: "end", config: { execution: { inputs: [], outputs: [{ name: "message", source: { kind: "input", path: ["message"] } }] } } },
    ], edges: [] };
    const onSave = jest.fn(() => save.promise);
    const view = render(<GooseDevRunPanel session={{ document: doc, open_id: 1, edit_token: "tok-a0", dirty: true }} onSave={onSave} isDark={false} deps={deps} />);
    fireEvent.change(await screen.findByTestId("goose-dev-task"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("goose-dev-run"));
    // The same Agent opened again (breadcrumb back, or reopened): a new sitting.
    view.rerender(<GooseDevRunPanel session={{ document: doc, open_id: 2, edit_token: "tok-a1", dirty: false }} onSave={onSave} isDark={false} deps={deps} />);
    // The save answers for the old sitting (its token), or for the new one.
    save.resolve({ document: doc, open_id: 1, edit_token: "tok-a1", dirty: false });
    await flush();
    expect(start).not.toHaveBeenCalled();
    // In the new sitting a run starts normally, and reopening shows it again.
    fireEvent.change(screen.getByTestId("goose-dev-task"), { target: { value: "y" } });
    fireEvent.click(screen.getByTestId("goose-dev-run"));
    await flush();
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ resource_id: "agent-a", expected_edit_token: "tok-a1" }));
    view.rerender(<GooseDevRunPanel session={{ document: doc, open_id: 3, edit_token: "tok-a1", dirty: false }} onSave={onSave} isDark={false} deps={deps} />);
    expect(screen.getByTestId("goose-dev-status").textContent).toMatch(/running/);
  });

  test.each(["a", "b"])("through the panel: switching from A to B during a slow save sends nothing (save returns %s)", async (saveResult) => {
    const save = deferred();
    const start = jest.fn(async () => snap("run-x", "running"));
    const deps = { status: jest.fn(async () => ({ enabled: true })), start, poll: jest.fn(), respond: jest.fn(), cancel: jest.fn() };
    const doc = (id) => ({ schema_version: 1, kind: "agent", id, name: id, nodes: [
      { id: "start", type: "start", config: { execution: { outputs: [{ name: "text", source: { kind: "result", path: ["text"] } }] } } },
      { id: "end", type: "end", config: { execution: { inputs: [], outputs: [{ name: "message", source: { kind: "input", path: ["message"] } }] } } },
    ], edges: [] });
    const onSave = jest.fn(() => save.promise);
    const view = render(<GooseDevRunPanel session={{ document: doc("agent-a"), edit_token: "tok-a0", dirty: true }} onSave={onSave} isDark={false} deps={deps} />);
    fireEvent.change(await screen.findByTestId("goose-dev-task"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("goose-dev-run"));
    view.rerender(<GooseDevRunPanel session={{ document: doc("agent-b"), edit_token: "tok-b1", dirty: false }} onSave={onSave} isDark={false} deps={deps} />);
    save.resolve(saveResult === "b" ? { document: doc("agent-b"), edit_token: "tok-b1", dirty: false } : { document: doc("agent-a"), edit_token: "tok-a1", dirty: false });
    await flush();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
  });
});

describe("S4 guardian review of b451126e: Run reads the editor's session as it is now", () => {
  const sittingA = (over = {}) => ({ document: { id: "agent-a", kind: "agent" }, open_id: 1, version: 5, edit_token: "tok-a0", dirty: false, ...over });
  const api = () => ({ start: jest.fn(async () => snap("run-x", "running")), poll: jest.fn(), respond: jest.fn(), cancel: jest.fn() });

  test("a stale button (its view not re-rendered) for a sitting the editor already replaced saves nothing and sends nothing", async () => {
    const a = api();
    const onSave = jest.fn();
    let editor = sittingA({ open_id: 2, edit_token: "tok-a9" }); // reopened; the panel still shows open_id 1
    const c = createGooseDevRunController(a, manualTimers().timers);
    await act(() => c.start({ session: sittingA({ dirty: true }), onSave, text: "x", current: () => editor }));
    expect(onSave).not.toHaveBeenCalled();
    expect(a.start).not.toHaveBeenCalled();
    expect(c.getState().error.code).toBe("goose_dev_target_changed");
    void editor;
  });

  test("the editor's own state decides the save: edits newer than the rendered view are saved before the run", async () => {
    const a = api();
    let editor = sittingA({ dirty: true, version: 6 }); // typed after the last render, which showed a clean v5
    const onSave = jest.fn(async () => { editor = sittingA({ version: 7, edit_token: "tok-a1" }); return editor; });
    const c = createGooseDevRunController(a, manualTimers().timers);
    await act(() => c.start({ session: sittingA(), onSave, text: "x", current: () => editor }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(a.start).toHaveBeenCalledWith(expect.objectContaining({ resource_id: "agent-a", expected_edit_token: "tok-a1" }));
  });

  test("a new edit in the same sitting after the save finished drops the start (no run of the older draft)", async () => {
    const a = api();
    const save = deferred();
    let editor = sittingA({ dirty: true });
    const c = createGooseDevRunController(a, manualTimers().timers);
    const started = c.start({ session: editor, onSave: () => save.promise, text: "x", current: () => editor });
    const saved = sittingA({ version: 6, edit_token: "tok-a1" });
    editor = { ...saved, version: 7, dirty: true }; // the author typed again right after the save landed
    save.resolve(saved);
    await act(() => started);
    expect(a.start).not.toHaveBeenCalled();
    expect(c.getState().error.code).toBe("goose_dev_draft_changed");
  });

  test("a save answer with a token the editor no longer holds drops the start", async () => {
    const a = api();
    let editor = sittingA({ dirty: true });
    const onSave = jest.fn(async () => { editor = sittingA({ version: 6, edit_token: "tok-a2" }); return sittingA({ version: 6, edit_token: "tok-a1" }); });
    const c = createGooseDevRunController(a, manualTimers().timers);
    await act(() => c.start({ session: editor, onSave, text: "x", current: () => editor }));
    expect(a.start).not.toHaveBeenCalled();
    expect(c.getState().error.code).toBe("goose_dev_draft_changed");
  });

  test("through the panel: the editor's getter is what the Run button checks, even before the panel re-renders", async () => {
    const start = jest.fn(async () => snap("run-x", "running"));
    const deps = { status: jest.fn(async () => ({ enabled: true })), start, poll: jest.fn(async (id) => snap(id, "running")), respond: jest.fn(), cancel: jest.fn() };
    const doc = { schema_version: 1, kind: "agent", id: "agent-a", name: "a", nodes: [
      { id: "start", type: "start", config: { execution: { outputs: [{ name: "text", source: { kind: "result", path: ["text"] } }] } } },
      { id: "end", type: "end", config: { execution: { inputs: [], outputs: [{ name: "message", source: { kind: "input", path: ["message"] } }] } } },
    ], edges: [] };
    const rendered = { document: doc, open_id: 1, version: 5, edit_token: "tok-a0", dirty: false };
    let editor = { ...rendered, open_id: 2, edit_token: "tok-a3" }; // the editor moved on; this panel has not re-rendered
    const onSave = jest.fn();
    render(<GooseDevRunPanel session={rendered} onSave={onSave} currentSession={() => editor} isDark={false} deps={deps} />);
    fireEvent.change(await screen.findByTestId("goose-dev-task"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("goose-dev-run"));
    await flush();
    expect(onSave).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    editor = rendered;
    void editor;
  });
});

describe("S4 guardian review of d02789c9: Run follows the Builder's own write rules", () => {
  const ready = (over = {}) => ({ status: "ready", document: { id: "agent-a", kind: "agent" }, open_id: 1, version: 5,
    edit_token: "tok-a0", dirty: false, saving: false, converting: false, conflict: null, ...over });
  const api = () => ({ start: jest.fn(async () => snap("run-x", "running")), poll: jest.fn(), respond: jest.fn(), cancel: jest.fn() });

  test.each([
    ["a legacy pool conversion in progress (same version and token)", { converting: true }],
    ["a save in progress", { saving: true }],
    ["an edit conflict", { conflict: { saved_elsewhere: true } }],
    ["a dirty draft that cannot be saved now (conversion running)", { dirty: true, converting: true }],
  ])("%s: nothing is saved or sent", async (_, over) => {
    const a = api();
    const onSave = jest.fn();
    const editor = ready(over);
    const c = createGooseDevRunController(a, manualTimers().timers);
    await act(() => c.start({ session: editor, onSave, text: "x", current: () => editor }));
    expect(onSave).not.toHaveBeenCalled();
    expect(a.start).not.toHaveBeenCalled();
    expect(c.getState().error.code).toBe("goose_dev_draft_changed");
  });

  test("a conversion that starts after the save, before sending, also drops the start", async () => {
    const a = api();
    let editor = ready({ dirty: true });
    const onSave = jest.fn(async () => {
      const saved = ready({ version: 6, edit_token: "tok-a1" });
      editor = { ...saved, converting: true }; // same version and token, now converting
      return saved;
    });
    const c = createGooseDevRunController(a, manualTimers().timers);
    await act(() => c.start({ session: editor, onSave, text: "x", current: () => editor }));
    expect(a.start).not.toHaveBeenCalled();
    expect(c.getState().error.code).toBe("goose_dev_draft_changed");
  });

  test("a clean, settled Builder session runs with its token", async () => {
    const a = api();
    const editor = ready();
    const c = createGooseDevRunController(a, manualTimers().timers);
    await act(() => c.start({ session: editor, onSave: jest.fn(), text: "x", current: () => editor }));
    expect(a.start).toHaveBeenCalledWith(expect.objectContaining({ resource_id: "agent-a", expected_edit_token: "tok-a0" }));
  });
});

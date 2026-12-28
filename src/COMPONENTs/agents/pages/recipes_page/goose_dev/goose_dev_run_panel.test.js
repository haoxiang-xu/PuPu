import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import GooseDevRunPanel, { end_returns_message } from "./goose_dev_run_panel";

/* PuPu#522 S4. The Goose dev panel draws nothing unless Main reports the dev
 * switch on; it then runs the SAVED Agent through Main only. The documents
 * here use the Start/Agent/End mapping PuPu's Builder writes for a new Agent
 * (the OpenBox S3 fixture `copy`, produced by PuPu's own modules). */
const agentDoc = (endOutputs) => ({
  schema_version: 1, kind: "agent", id: "goose-dev-copy", name: "copy",
  nodes: [
    { id: "start", type: "start", config: { execution: { outputs: [{ name: "text", source: { kind: "result", path: ["text"] } }] } } },
    { id: "agent", type: "agent", config: { execution: { inputs: [], outputs: [{ name: "message", source: { kind: "result", path: ["message"] } }] } } },
    { id: "end", type: "end", config: { execution: {
      inputs: [{ name: "message", missing: "error", value: { kind: "ref", node_id: "agent", path: ["message"] } }],
      outputs: endOutputs,
    } } },
  ],
  edges: [],
});
const DEFAULT_END = [{ name: "message", source: { kind: "input", path: ["message"] } }];
const saved = (document) => ({ document, edit_token: "tok-1", dirty: false });

const deps = (over = {}) => ({
  status: jest.fn(async () => ({ enabled: true })),
  start: jest.fn(async () => ({ run_id: "run-1", status: "completed", refusal: null, pending: null, output: { message: "done" }, invocations: [] })),
  poll: jest.fn(), respond: jest.fn(), cancel: jest.fn(),
  ...over,
});

afterEach(() => { delete window.gooseDevAPI; });

test("dev switch off: nothing is drawn and no start is possible", async () => {
  const d = deps({ status: jest.fn(async () => ({ enabled: false, reason: "switch_off" })) });
  const { container } = render(<GooseDevRunPanel session={saved(agentDoc(DEFAULT_END))} onSave={jest.fn()} isDark={false} deps={d} />);
  await waitFor(() => expect(d.status).toHaveBeenCalled());
  expect(container.innerHTML).toBe("");
  expect(d.start).not.toHaveBeenCalled();
});

test("no bridge at all (web build): nothing is drawn and Main is never asked", async () => {
  const { container } = render(<GooseDevRunPanel session={saved(agentDoc(DEFAULT_END))} onSave={jest.fn()} isDark={false} />);
  await act(async () => {});
  expect(container.innerHTML).toBe("");
});

test("dev switch on: runs the saved Agent with its edit token and shows the output", async () => {
  const d = deps();
  render(<GooseDevRunPanel session={saved(agentDoc(DEFAULT_END))} onSave={jest.fn()} isDark={false} deps={d} />);
  const box = await screen.findByTestId("goose-dev-task");
  fireEvent.change(box, { target: { value: "copy README" } });
  await act(async () => { fireEvent.click(screen.getByTestId("goose-dev-run")); });
  expect(d.start).toHaveBeenCalledWith(expect.objectContaining({ resource_id: "goose-dev-copy", expected_edit_token: "tok-1", inputs: { text: "copy README" } }));
  expect(screen.getByTestId("goose-dev-output").textContent).toBe("done");
});

test("an End mapping other than `message` is explained up front and Run stays off", async () => {
  const d = deps();
  const renamed = [{ name: "answer", source: { kind: "input", path: ["message"] } }];
  render(<GooseDevRunPanel session={saved(agentDoc(renamed))} onSave={jest.fn()} isDark={false} deps={d} />);
  expect(await screen.findByTestId("goose-dev-end-hint")).toBeTruthy();
  fireEvent.change(screen.getByTestId("goose-dev-task"), { target: { value: "x" } });
  expect(screen.getByTestId("goose-dev-run").disabled).toBe(true);
  expect(end_returns_message(agentDoc(DEFAULT_END))).toBe(true);
  expect(end_returns_message(agentDoc([]))).toBe(false);
  expect(end_returns_message(agentDoc([...DEFAULT_END, { name: "context", source: { kind: "input", path: ["message"] } }]))).toBe(false);
});

test("a pending approval is answered through Main", async () => {
  const waiting = { run_id: "run-1", status: "waiting", refusal: null, output: null, invocations: [],
    pending: { interaction_id: "ap-1", tool: "write", environment_id: "env.python.core", arguments: { path: "/w/x" }, arguments_sha256: "a".repeat(64) } };
  const d = deps({
    start: jest.fn(async () => waiting),
    poll: jest.fn(async () => waiting),
    respond: jest.fn(async () => ({ ...waiting, status: "completed", pending: null, output: { message: "ok" } })),
  });
  render(<GooseDevRunPanel session={saved(agentDoc(DEFAULT_END))} onSave={jest.fn()} isDark={false} deps={d} />);
  fireEvent.change(await screen.findByTestId("goose-dev-task"), { target: { value: "write" } });
  await act(async () => { fireEvent.click(screen.getByTestId("goose-dev-run")); });
  await act(async () => { fireEvent.click(screen.getByTestId("goose-dev-deny")); });
  expect(d.respond).toHaveBeenCalledWith("run-1", "ap-1", "deny");
});

test("an unknown outcome is explained and blocks Run until the author confirms they checked", async () => {
  const unknown = { run_id: "run-u", status: "outcome_unknown", refusal: null, pending: null, output: null, invocations: [] };
  const d = deps({ start: jest.fn(async () => unknown) });
  render(<GooseDevRunPanel session={saved(agentDoc(DEFAULT_END))} onSave={jest.fn()} isDark={false} deps={d} />);
  fireEvent.change(await screen.findByTestId("goose-dev-task"), { target: { value: "x" } });
  await act(async () => { fireEvent.click(screen.getByTestId("goose-dev-run")); });
  expect(screen.getByTestId("goose-dev-unknown").textContent).toMatch(/unknown/);
  expect(screen.getByTestId("goose-dev-run").disabled).toBe(true);
  fireEvent.click(screen.getByTestId("goose-dev-unknown-ack"));
  expect(screen.getByTestId("goose-dev-run").disabled).toBe(false);
});

test.each([
  ["exited", true],
  ["unknown", false],
  ["stopping", false],
  ["running", false],
  [null, false],
])("an unknown outcome says Goose stopped only when its exit was observed (process_state %s)", async (state, stopped) => {
  const unknown = { run_id: "run-u", status: "outcome_unknown", refusal: null, pending: null, output: null, invocations: [],
    goose: state === null ? null : { session_id: "g", pid: 7, process_group: 7, process_state: state } };
  const d = deps({ start: jest.fn(async () => unknown) });
  render(<GooseDevRunPanel session={saved(agentDoc(DEFAULT_END))} onSave={jest.fn()} isDark={false} deps={d} />);
  fireEvent.change(await screen.findByTestId("goose-dev-task"), { target: { value: "x" } });
  await act(async () => { fireEvent.click(screen.getByTestId("goose-dev-run")); });
  const text = screen.getByTestId("goose-dev-unknown").textContent;
  expect(/was stopped/.test(text)).toBe(stopped);
  expect(/could not confirm that the Goose process stopped/.test(text)).toBe(!stopped);
  expect(text).toMatch(/Check the dev workspace/);
});

test("a refusal shows the Host's detail, including any manual step", async () => {
  const refused = { run_id: "run-r", status: "refused", pending: null, output: null, invocations: [],
    refusal: { code: "goose_unavailable", detail: "The previous children record could not be read and was kept as /p/children.json.unresolved. Manual step: ..." } };
  const d = deps({ start: jest.fn(async () => refused) });
  render(<GooseDevRunPanel session={saved(agentDoc(DEFAULT_END))} onSave={jest.fn()} isDark={false} deps={d} />);
  fireEvent.change(await screen.findByTestId("goose-dev-task"), { target: { value: "x" } });
  await act(async () => { fireEvent.click(screen.getByTestId("goose-dev-run")); });
  expect(screen.getByTestId("goose-dev-refusal-detail").textContent).toMatch(/children\.json\.unresolved.*Manual step/);
});

test("an unconfirmed start says Run stays off until the Host reports it or stops, and how to clear it", async () => {
  const unconfirmed = Object.assign(new Error("The Host may have started this run"), { code: "goose_dev_start_unconfirmed", runId: "run-u" });
  const d = deps({
    start: jest.fn(async () => { throw unconfirmed; }),
    poll: jest.fn(async () => { throw Object.assign(new Error("not yet"), { code: "goose_dev_start_unconfirmed", runId: "run-u" }); }),
  });
  render(<GooseDevRunPanel session={saved(agentDoc(DEFAULT_END))} onSave={jest.fn()} isDark={false} deps={d} />);
  fireEvent.change(await screen.findByTestId("goose-dev-task"), { target: { value: "x" } });
  await act(async () => { fireEvent.click(screen.getByTestId("goose-dev-run")); });
  const note = await screen.findByTestId("goose-dev-start-unconfirmed");
  expect(note.textContent).toMatch(/run-u/);
  expect(note.textContent).toMatch(/for every Agent, until the Host\s+reports it or the Host stops/);
  expect(note.textContent).toMatch(/quit and reopen PuPu/);
  expect(screen.getByTestId("goose-dev-run").disabled).toBe(true);
});

test("a run whose Host exited is shown as unknown with the Host's reason, and polling stops", async () => {
  const live = { run_id: "run-h", status: "running", refusal: null, pending: null, output: null, invocations: [] };
  const lost = { ...live, status: "outcome_unknown", host_lost: { code: "goose_dev_host_lost",
    message: "The OpenBox Host exited (code 101) while this run was in progress. Goose was stopped with it, so the result is unknown.",
    detail: "thread 'main' panicked (log: /p/host.stderr.log)" } };
  const d = deps({ start: jest.fn(async () => live), poll: jest.fn(async () => lost) });
  render(<GooseDevRunPanel session={saved(agentDoc(DEFAULT_END))} onSave={jest.fn()} isDark={false} deps={d} />);
  fireEvent.change(await screen.findByTestId("goose-dev-task"), { target: { value: "x" } });
  await act(async () => { fireEvent.click(screen.getByTestId("goose-dev-run")); });
  await waitFor(() => expect(screen.getByTestId("goose-dev-unknown").textContent).toMatch(/OpenBox Host exited/), { timeout: 3000 });
  expect(screen.getByTestId("goose-dev-host-lost-detail").textContent).toMatch(/host\.stderr\.log/);
  expect(screen.queryByTestId("goose-dev-error")).toBe(null);
  expect(screen.getByTestId("goose-dev-run").disabled).toBe(true);
  await new Promise((r) => setTimeout(r, 1300));
  expect(d.poll).toHaveBeenCalledTimes(1);
});

test("tool calls a previous Host left unknown are listed", async () => {
  const d = deps({ status: jest.fn(async () => ({ enabled: true, recovered_unknown: ["inv-left-1"] })) });
  render(<GooseDevRunPanel session={saved(agentDoc(DEFAULT_END))} onSave={jest.fn()} isDark={false} deps={d} />);
  expect((await screen.findByTestId("goose-dev-recovered-unknown")).textContent).toMatch(/1 tool call whose[\s\S]*inv-left-1/);
});

test("S4-CO-04: one failed read does not freeze the panel; the run's completion still shows", async () => {
  const live = { run_id: "run-p", status: "running", refusal: null, pending: null, output: null, invocations: [] };
  const done = { ...live, status: "completed", output: { message: "finished" } };
  const poll = jest.fn()
    .mockRejectedValueOnce(Object.assign(new Error("x"), { code: "goose_dev_unconfirmed" }))
    .mockResolvedValue(done);
  const d = deps({ start: jest.fn(async () => live), poll });
  render(<GooseDevRunPanel session={saved(agentDoc(DEFAULT_END))} onSave={jest.fn()} isDark={false} deps={d} />);
  fireEvent.change(await screen.findByTestId("goose-dev-task"), { target: { value: "x" } });
  await act(async () => { fireEvent.click(screen.getByTestId("goose-dev-run")); });
  await waitFor(() => expect(screen.getByTestId("goose-dev-output").textContent).toBe("finished"), { timeout: 4000 });
  expect(d.start).toHaveBeenCalledTimes(1);
});

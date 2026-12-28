// #655 / #484 BC-APP-01, SEQ-APP-01: queue once, retry only the wake URL.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createCodexAppDelivery } = require("../../main/services/room/codex_app_delivery");

const THREAD = "01a16ad6-9def-7a23-bd6f-0f7ba3fcbd5e";
const OTHER_THREAD = "01a16ad6-9def-7a23-bd6f-0f7ba3fcbd5f";
const QUEUE_ID = "01a2b54b-ef4a-72d1-bb9d-f878b8e4c53f";
const PREFIX = "room.codex-app-delivery.v1:";
const KEY = "agt_one:room_one:mem_one:2913";
const FIXED_NOW = 1798337982000;

describe("#655 Codex App delivery", () => {
  let dir;
  let app;
  let binary;
  let recipe;
  let records;
  let calls;
  let responses;
  let helper;
  let make;

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pupu-codex-delivery-")));
    app = path.join(dir, "ChatGPT.app");
    binary = path.join(app, "Contents", "Resources", "codex-cli", "CodexCLI.app", "Contents", "MacOS", "codex");
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(binary, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    recipe = { kind: "codex", session_id: THREAD, cwd: dir };
    records = new Map();
    calls = [];
    responses = [];
    const store = {
      getMeta: (key) => records.get(key) ?? null,
      setMeta: (key, value) => records.set(key, value),
    };
    const execFile = (file, args, options, callback) => {
      const stored = records.get(PREFIX + KEY);
      calls.push({ file, args, options, stored });
      const response = responses.shift() || (args[0] === "queue"
        ? { stdout: `Queued message ${QUEUE_ID} for thread ${THREAD}.\n` }
        : {});
      setTimeout(() => callback(response.error || null, response.stdout || "", ""), 1);
      return {};
    };
    make = (overrides = {}) => createCodexAppDelivery({ store, fs, path, execFile, platform: "darwin", now: () => FIXED_NOW, ...overrides });
    helper = make();
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const deliver = (text = "read the room") => helper.deliver({ key: KEY, recipe, binary, text });
  const record = (changes = {}) => ({ version: 1, thread_id: THREAD, phase: "queued", queue_id: QUEUE_ID, created_at: FIXED_NOW, ...changes });

  test("journals before queueing, invokes exact argv, and preserves the returned queue identity", async () => {
    expect(await deliver()).toEqual({ result: "queued", queue_id: QUEUE_ID });
    expect(calls.map(({ file, args }) => ({ file, args }))).toEqual([
      { file: binary, args: ["queue", "--thread", THREAD, "--message", "read the room"] },
      { file: "/usr/bin/open", args: ["-g", "-a", app, `codex://threads/${THREAD}`] },
    ]);
    // The wake route only resumes a thread the App already holds; the queued
    // turn starts only from the open conversation (#655).
    expect(calls.some(({ args }) => args.some((arg) => String(arg).includes("threads/wake")))).toBe(false);
    expect(JSON.parse(calls[0].stored)).toEqual(record({ phase: "queuing", queue_id: null }));
    expect(JSON.parse(records.get(PREFIX + KEY))).toEqual(record());
    expect(calls[0].options).toEqual({ cwd: dir, encoding: "utf8", timeout: 20000, maxBuffer: 1024 * 1024, windowsHide: true });
    expect(calls[1].options).toEqual({ cwd: dir, encoding: "utf8", timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true });
  });

  test("retrying after success and recreating the helper only reopens the original wake URL", async () => {
    await deliver();
    helper = make();
    expect(await deliver("do not enqueue this again")).toEqual({ result: "queued", queue_id: QUEUE_ID });
    expect(calls.filter((call) => call.args[0] === "queue")).toHaveLength(1);
    expect(calls.filter((call) => call.file === "/usr/bin/open")).toHaveLength(2);
  });

  test("concurrent calls for the same delivery share a single queue and URL operation", async () => {
    expect(await Promise.all([deliver(), deliver()])).toEqual([
      { result: "queued", queue_id: QUEUE_ID },
      { result: "queued", queue_id: QUEUE_ID },
    ]);
    expect(calls).toHaveLength(2);
  });

  test.each(["ETIMEDOUT", 1])("an ambiguous queue error %s is retained and never queued a second time", async (code) => {
    responses.push({ error: Object.assign(new Error("uncertain outcome"), { code }) });
    expect(await deliver()).toEqual({ result: "uncertain", queue_id: null });
    expect(JSON.parse(records.get(PREFIX + KEY))).toEqual(record({ phase: "uncertain", queue_id: null }));
    helper = make();
    expect(await deliver()).toEqual({ result: "uncertain", queue_id: null });
    expect(calls.filter((call) => call.args[0] === "queue")).toHaveLength(1);
    expect(calls.filter((call) => call.file === "/usr/bin/open")).toHaveLength(2);
  });

  test("an open failure keeps the queue identity and retry dispatches only that URL", async () => {
    responses.push({ stdout: `Queued message ${QUEUE_ID} for thread ${THREAD}.\n` }, { error: new Error("open failed") });
    expect(await deliver()).toEqual({ result: "uncertain", queue_id: QUEUE_ID });
    expect(await deliver()).toEqual({ result: "queued", queue_id: QUEUE_ID });
    expect(calls.filter((call) => call.args[0] === "queue")).toHaveLength(1);
  });

  test("a journal left at queuing after a crash dispatches only the wake URL", async () => {
    records.set(PREFIX + KEY, JSON.stringify(record({ phase: "queuing", queue_id: null })));
    expect(await deliver()).toEqual({ result: "uncertain", queue_id: null });
    expect(calls.map((call) => call.file)).toEqual(["/usr/bin/open"]);
  });

  test.each([
    "not-json",
    JSON.stringify(record({ extra: true })),
    JSON.stringify(record({ version: 2 })),
    JSON.stringify(record({ thread_id: OTHER_THREAD })),
    JSON.stringify(record({ queue_id: "wrong" })),
    JSON.stringify(record({ queue_id: null })),
    JSON.stringify(record({ created_at: "now" })),
  ])("a malformed or differently bound journal fails closed", async (stored) => {
    records.set(PREFIX + KEY, stored);
    expect(await deliver()).toEqual({ result: "failed", queue_id: null });
    expect(calls).toHaveLength(0);
  });

  test("unsupported platforms and binaries outside an App do not enqueue", async () => {
    helper = make({ platform: "linux" });
    expect(await deliver()).toEqual({ result: "unsupported", queue_id: null });
    helper = make();
    const standalone = path.join(dir, "codex");
    fs.writeFileSync(standalone, "#!/bin/sh\n", { mode: 0o700 });
    expect(await helper.deliver({ key: KEY, recipe, binary: standalone, text: "hi" })).toEqual({ result: "unsupported", queue_id: null });
    expect(calls).toHaveLength(0);
  });

  test("invalid thread identities and empty messages never reach a process", async () => {
    expect(await helper.deliver({ key: KEY, recipe: { ...recipe, session_id: "../wrong" }, binary, text: "hi" })).toEqual({ result: "failed", queue_id: null });
    expect(await deliver("   ")).toEqual({ result: "failed", queue_id: null });
    expect(calls).toHaveLength(0);
  });

  test("shell punctuation remains one message argument", async () => {
    const text = "read $(touch /tmp/should-not-exist); `whoami`\nnext line";
    await deliver(text);
    expect(calls[0].args).toEqual(["queue", "--thread", THREAD, "--message", text]);
    expect(calls[0].options.shell).toBeUndefined();
  });

  test("a missing executable is a definite failure and leaves the no-repeat journal", async () => {
    responses.push({ error: Object.assign(new Error("missing"), { code: "ENOENT" }) });
    expect(await deliver()).toEqual({ result: "failed", queue_id: null });
    expect(calls).toHaveLength(1);
    expect(JSON.parse(records.get(PREFIX + KEY)).phase).toBe("uncertain");
  });


  test("a stopped service never reserves or queues a new wake", async () => {
    helper = make({ isRunning: () => false });
    expect(await deliver()).toEqual({ result: "failed", queue_id: null });
    expect(records.size).toBe(0);
    expect(calls).toHaveLength(0);
  });

  test("stopping an in-flight queue kills it and prevents opening the App afterwards", async () => {
    let running = true;
    let finish;
    const child = { kill: jest.fn() };
    helper = make({
      isRunning: () => running,
      execFile: (_file, _args, _options, callback) => { finish = callback; return child; },
    });
    const delivery = deliver();
    running = false;
    helper.stop();
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    finish(null, `Queued message ${QUEUE_ID} for thread ${THREAD}.\n`);
    expect(await delivery).toEqual({ result: "uncertain", queue_id: QUEUE_ID });
    expect(JSON.parse(records.get(PREFIX + KEY))).toEqual(record());
    helper = make();
    expect(await deliver()).toEqual({ result: "queued", queue_id: QUEUE_ID });
    expect(calls.map((call) => call.file)).toEqual(["/usr/bin/open"]);
  });

  test("a reservation that cannot be saved never enqueues", async () => {
    helper = make({ store: { getMeta: () => null, setMeta: () => { throw new Error("disk full"); } } });
    expect(await deliver()).toEqual({ result: "failed", queue_id: null });
    expect(calls).toHaveLength(0);
  });

  test("a concurrent request bound to a different thread cannot borrow the first receipt", async () => {
    const other = { key: KEY, recipe: { ...recipe, session_id: OTHER_THREAD }, binary, text: "other" };
    const [one, two] = await Promise.all([deliver(), helper.deliver(other)]);
    expect(one).toEqual({ result: "queued", queue_id: QUEUE_ID });
    expect(two).toEqual({ result: "failed", queue_id: null });
    expect(calls.filter((call) => call.args[0] === "queue")).toHaveLength(1);
  });

  test("the real CLI receipt with an actual newline yields the queue UUID", async () => {
    const stdout = ["Queued message", QUEUE_ID, "for thread", THREAD + "."].join(" ") + String.fromCharCode(10);
    responses.push({ stdout });
    expect(await deliver()).toEqual({ result: "queued", queue_id: QUEUE_ID });
    expect(JSON.parse(records.get(PREFIX + KEY))).toEqual(record());
  });

  test("unknown CLI output never becomes a confirmed queue receipt", async () => {
    responses.push({ stdout: "accepted\n" });
    expect(await deliver()).toEqual({ result: "uncertain", queue_id: null });
    expect(JSON.parse(records.get(PREFIX + KEY)).phase).toBe("uncertain");
  });
});

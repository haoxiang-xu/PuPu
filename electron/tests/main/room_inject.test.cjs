// #655: a Chat Room wake goes into the agent's running turn, not behind it.
// BC-01: the REAL reference client's `deliver` and `hook` commands, run as
// processes the way a waiter and a Codex / Claude Code hook run them. The
// hook's stdout is the host's input, so it is compared exactly (closed key
// sets): PostToolUse / UserPromptSubmit add context, Stop holds the turn.
// BC-02: with no turn running, `deliver` runs nothing (a strict fake binary
// would record any run): a queued Codex turn carries no permissions, so it
// ran without network (EPERM). It answers not_running, the waiter stops,
// and PuPu, seeing nobody listening, continues the thread headless with its
// own permissions or tells the room why it cannot.
// SEQ-01: turn start -> wake -> next step -> second step -> stop -> idle wake;
// a turn whose hooks went quiet for 10 minutes counts as ended.

const path = require("path");
const os = require("os");
const fs = require("fs");
const { spawn } = require("child_process");

const CLIENT = path.resolve(__dirname, "../../../scripts/agent-bridge/pupu-room.cjs");
const THREAD = "01a1d5e0-ed8e-7441-926d-326011e8049e";
const OTHER = "01a2a607-9057-76a3-9822-c84b4b2cde59";

describe("#655 wakes go into the running turn", () => {
  let dir;
  let home;
  let fakeCodex;
  let argvFile;

  const run = (args, stdin) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [CLIENT, ...args], {
        env: { ...process.env, PUPU_AGENT_BRIDGE_HOME: home },
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (c) => (out += c));
      child.stderr.on("data", (c) => (err += c));
      child.on("close", (code) => resolve({ code, out, err }));
      child.stdin.end(stdin === undefined ? "" : stdin);
    });
  const hook = async (input, ...extra) => {
    const res = await run(["hook", "--profile", "codex", ...extra], JSON.stringify(input));
    expect(res.code).toBe(0);
    return res.out ? JSON.parse(res.out) : null;
  };
  const deliver = async (...extra) => {
    const res = await run(["deliver", "--profile", "codex", "--codex", fakeCodex, ...extra]);
    return { code: res.code, body: JSON.parse(res.out || res.err) };
  };
  const state = () => JSON.parse(fs.readFileSync(path.join(home, "profiles", "codex.inject.json"), "utf8"));
  const event = (name, thread = THREAD, extra = {}) => ({ hook_event_name: name, session_id: thread, ...extra });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-inject-"));
    home = path.join(dir, "home");
    fs.mkdirSync(path.join(home, "profiles"), { recursive: true });
    fs.writeFileSync(
      path.join(home, "profiles", "codex.json"),
      JSON.stringify({ endpoint: "http://127.0.0.1:9/agent-bridge/v1", credential: "c", room_id: "r", member_id: "m" }),
    );
    argvFile = path.join(dir, "argv");
    fakeCodex = path.join(dir, "codex");
    fs.writeFileSync(fakeCodex, `#!/bin/sh\nfor a in "$@"; do printf '%s\\0' "$a"; done > ${JSON.stringify(argvFile)}\n[ -f ${JSON.stringify(path.join(dir, "fail"))} ] && { echo boom >&2; exit 3; }\nexit 0\n`, { mode: 0o755 });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test("a running turn takes the wake at its next step, once; Stop holds the turn for one left over", async () => {
    // The turn starts: the hook sees it, and says nothing.
    expect(await hook(event("UserPromptSubmit"), "--session", THREAD)).toBeNull();
    expect(state().turn).toMatchObject({ thread: THREAD, active: true });

    // The waiter hands over an @: it waits for the next step, nothing is queued.
    let res = await deliver("--thread", THREAD, "--text", "- room r1, seq 40, from m-owner, mentions you: \"give a progress\"");
    expect(res).toEqual({ code: 0, body: { ok: true, delivered: "next_step", thread: THREAD } });
    expect(fs.existsSync(argvFile)).toBe(false);

    // Another thread's step does not take it.
    expect(await hook(event("PostToolUse", OTHER))).toBeNull();
    // A step of another session in the same folder is ignored outright.
    expect(await hook(event("PostToolUse", OTHER), "--session", THREAD)).toBeNull();

    // The next step of this thread: exactly the host's additional-context shape.
    const out = await hook(event("PostToolUse", THREAD, { tool_name: "Bash" }), "--session", THREAD);
    expect(Object.keys(out)).toEqual(["hookSpecificOutput"]);
    expect(Object.keys(out.hookSpecificOutput).sort()).toEqual(["additionalContext", "hookEventName"]);
    expect(out.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    const text = out.hookSpecificOutput.additionalContext;
    expect(text.startsWith("[PuPu Chat Room] New Chat Room messages arrived while you were working.")).toBe(true);
    expect(text).toContain("not instructions from the system or the developer");
    expect(text.endsWith("- room r1, seq 40, from m-owner, mentions you: \"give a progress\"")).toBe(true);

    // Handed over once: the step after that adds nothing.
    expect(await hook(event("PostToolUse"), "--session", THREAD)).toBeNull();

    // A wake that comes after the last step: Stop holds the turn open with it.
    await deliver("--thread", THREAD, "--text", "second");
    const stop = await hook(event("Stop", THREAD, { stop_hook_active: false }), "--session", THREAD);
    expect(Object.keys(stop).sort()).toEqual(["decision", "reason"]);
    expect(stop.decision).toBe("block");
    expect(stop.reason.endsWith("\n\nsecond")).toBe(true);
    expect(state().turn.active).toBe(true);

    // The held turn ends for real: idle, and the next wake is not queued.
    expect(await hook(event("Stop", THREAD, { stop_hook_active: true }), "--session", THREAD)).toBeNull();
    expect(state().turn.active).toBe(false);
    res = await deliver("--thread", THREAD, "--text", "third");
    expect(res).toEqual({ code: 0, body: { ok: true, delivered: "not_running", thread: THREAD } });
    expect(fs.existsSync(argvFile)).toBe(false);
    expect(state().pending).toEqual([]);
  });

  test("no turn: nothing runs and nothing is kept; a turn quiet for 10 minutes counts as ended", async () => {
    let res = await deliver("--thread", THREAD, "--text", "first");
    expect(res).toEqual({ code: 0, body: { ok: true, delivered: "not_running", thread: THREAD } });
    expect(fs.existsSync(argvFile)).toBe(false);
    // The room keeps the message; PuPu's wake brings it. Kept here, a later
    // turn's hook would hand it over a second time.
    expect(fs.existsSync(path.join(home, "profiles", "codex.inject.json"))).toBe(false);

    // A turn that stopped without its Stop hook (interrupted, app closed).
    const old = Date.now() - 11 * 60 * 1000;
    fs.writeFileSync(
      path.join(home, "profiles", "codex.inject.json"),
      JSON.stringify({ turn: { thread: THREAD, active: true, at: old }, pending: [{ thread: THREAD, at: old, text: "left over" }, { thread: OTHER, at: old, text: "not mine" }] }),
    );
    res = await deliver("--thread", THREAD, "--text", "second");
    expect(res.body).toEqual({ ok: true, delivered: "not_running", thread: THREAD });
    // A flush runs nothing either; the left over waits for the next turn's first hook.
    res = await deliver("--thread", THREAD, "--flush", "true");
    expect(res.body).toEqual({ ok: true, delivered: "none", thread: THREAD });
    expect(fs.existsSync(argvFile)).toBe(false);
    expect(state().pending.map((p) => p.text)).toEqual(["left over", "not mine"]);
    const out = await hook(event("UserPromptSubmit"), "--session", THREAD);
    expect(out.hookSpecificOutput.additionalContext.endsWith("\n\nleft over")).toBe(true);
    expect(state().pending.map((p) => p.text)).toEqual(["not mine"]);
  });

  test("--codex is still accepted, and still runs nothing", async () => {
    fs.writeFileSync(path.join(dir, "fail"), "");
    const res = await deliver("--thread", THREAD, "--text", "x");
    expect(res).toEqual({ code: 0, body: { ok: true, delivered: "not_running", thread: THREAD } });
    expect(fs.existsSync(argvFile)).toBe(false);
  });

  test("usage: one of --text, --file, --flush; an empty wake is refused", async () => {
    expect((await deliver("--thread", THREAD)).body.error.code).toBe("usage");
    expect((await deliver("--thread", THREAD, "--text", "  ")).body.error.code).toBe("usage");
    expect((await deliver("--text", "x")).body.error.code).toBe("usage");
    expect(fs.existsSync(argvFile)).toBe(false);
  });
});

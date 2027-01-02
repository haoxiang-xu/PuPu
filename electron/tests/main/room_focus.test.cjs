// #644: an agent shows that it waits in its own app, and the owner jumps
// to its window.
// BC-01: the REAL reference client registers its focus script with the REAL
// Bridge (closed body; raw HTTP covers the negatives).
// BC-02 / SEQ-01: the room service runs only a script whose hash the owner
// approved, through a strict fake of execFile (exact file content, argv,
// cwd, env), and the approval follows the content across re-registration,
// re-pairing, revocation and a restart.
// BC-03 / SEQ-02: the real client's waiting, waiting-done and hook commands
// against the real store (kind "waiting" + one closed wait block).

const path = require("path");
const os = require("os");
const fs = require("fs");
require("./room_agent_env.cjs");
const http = require("http");

let sqlite = null;
try {
  sqlite = require("node:sqlite");
} catch (_error) {
  sqlite = null;
}
if (!sqlite && typeof process.getBuiltinModule === "function") {
  try {
    sqlite = process.getBuiltinModule("node:sqlite");
  } catch (_error) {
    sqlite = null;
  }
}
const describeIfSqlite = sqlite ? describe : describe.skip;

const { createRoomService } = require("../../main/services/room/service");
const { createFocusService } = require("../../main/services/room/focus_service");
const client = require("../../../scripts/agent-bridge/pupu-room.cjs");

const SCHEMA = "pupu.room.v1";
const SESSION = "2d431e22-0b5c-4d3a-9f1e-7c8a1b2c3d4e";
const SCRIPT = "#!/bin/sh\n# bring the pane forward\nexit 0\n";

const rawRequest = (port, { method = "GET", route, headers = {}, body }) =>
  new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: `/agent-bridge/v1${route}`,
        headers: {
          "Agent-Bridge-Version": "1",
          ...(payload !== null
            ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
            : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }),
        );
      },
    );
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });

const cli = async (...argv) => client.run(argv);

/* A strict fake execFile: records what PuPu ran and answers with the exit
   code the test chose. */
const fakeExec = () => {
  const runs = [];
  let exitCode = 0;
  const execFile = (file, args, options, callback) => {
    runs.push({ file, args, options, content: fs.readFileSync(file, "utf8"), mode: fs.statSync(file).mode & 0o777 });
    setTimeout(() => {
      if (exitCode === 0) callback(null, "", "");
      else {
        const error = new Error(`exit ${exitCode}`);
        error.code = exitCode;
        callback(error, "", exitCode === 1 ? "osascript: not allowed\n" : "");
      }
    }, 5);
    return { stdin: { end: () => {} } };
  };
  return { execFile, runs, setExit: (code) => (exitCode = code) };
};

describeIfSqlite("#644 waiting cards and the owner's jump", () => {
  let dir;
  let service;
  let ops;
  let room;
  let claude;
  let owner;
  let port;
  let origin;
  let exec;
  const prevHome = process.env.PUPU_AGENT_BRIDGE_HOME;

  const app = () => ({
    getPath: () => dir,
    getAppPath: () => path.resolve(__dirname, "../../.."),
    getVersion: () => "0.0.0-test",
  });
  const invite = (memberId) =>
    ops.issueInvite({ schema: SCHEMA, room_id: room.room_id, member_id: memberId });
  const profileFile = () => path.join(dir, "client-home", "profiles", "claude.json");
  const auth = () => ({ Authorization: `Bearer ${JSON.parse(fs.readFileSync(profileFile(), "utf8")).credential}` });
  const scriptFile = (content = SCRIPT) => {
    const file = path.join(dir, `focus-${Math.random().toString(16).slice(2)}.sh`);
    fs.writeFileSync(file, content);
    return file;
  };
  const register = (content = SCRIPT) =>
    cli("focus-register", "--profile", "claude", "--script", scriptFile(content), "--host", "iterm2", "--label", "iTerm2 pane w0t1p0");
  const getFocus = () => ops.getAgentFocus({ schema: SCHEMA, agent_id: claude.agent_id }).focus;
  const runFocus = (sha256, approve) =>
    ops.runAgentFocus({ schema: SCHEMA, agent_id: claude.agent_id, sha256, ...(approve === undefined ? {} : { approve }) });
  const codeOf = async (promise) => {
    try {
      await promise;
    } catch (error) {
      return error.code;
    }
    throw new Error("expected a failure");
  };
  const events = () => ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).events;

  const boot = async () => {
    service = createRoomService({
      app: app(),
      fs,
      path,
      sqlite,
      http,
      ownerQuietMs: 0,
      focusDeps: { execFile: exec.execFile, env: { HOME: "/home/x", USER: "x", PATH: "/evil", PUPU_AGENT_BRIDGE_HOME: "/secret", ELECTRON_RUN_AS_NODE: "1" }, homedir: () => "/home/x" },
    });
    await service.init();
    ops = service.ops;
    const status = await ops.setBridgeEnabled({ schema: SCHEMA, enabled: true });
    port = Number(new URL(status.endpoint).port);
    origin = `http://127.0.0.1:${port}`;
  };

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-focus-"));
    process.env.PUPU_AGENT_BRIDGE_HOME = path.join(dir, "client-home");
    exec = fakeExec();
    await boot();
    ({ room } = ops.createRoom({ schema: SCHEMA, name: "Review", owner_display_name: "Haoxiang" }));
    owner = ops.listMembers({ schema: SCHEMA, room_id: room.room_id }).members.find((m) => m.role === "owner");
    claude = ops.addMember({
      schema: SCHEMA,
      room_id: room.room_id,
      member: { kind: "agent", display_name: "Claude", platform: "claude", management: "external" },
    }).member;
    await cli("pair", "--endpoint", origin, "--code", invite(claude.member_id).code, "--profile", "claude", "--platform", "claude-code");
  });

  afterEach(() => {
    service.close();
    if (prevHome === undefined) delete process.env.PUPU_AGENT_BRIDGE_HOME;
    else process.env.PUPU_AGENT_BRIDGE_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("hello lists waiting and focus", async () => {
    const hello = await cli("hello", "--endpoint", origin);
    expect(hello.capabilities).toEqual(expect.arrayContaining(["waiting", "focus"]));
  });

  test("BC-01: the real client registers, shows and clears a script; exact shapes", async () => {
    expect((await cli("focus-show", "--profile", "claude")).focus).toBeNull();
    const registered = await register();
    expect(Object.keys(registered).sort()).toEqual(["focus", "registered"]);
    expect(Object.keys(registered.focus).sort()).toEqual(
      ["approved", "host", "label", "last_run", "registered_at", "script", "sha256"].sort(),
    );
    expect(registered.focus).toMatchObject({ host: "iterm2", label: "iTerm2 pane w0t1p0", script: SCRIPT, approved: false, last_run: null });
    expect(registered.focus.sha256).toMatch(/^[0-9a-f]{64}$/);
    // --dry-run prints and registers nothing.
    const dry = await cli("focus-register", "--profile", "claude", "--script", scriptFile("#!/bin/sh\nexit 3\n"), "--host", "warp", "--label", "Warp", "--dry-run", "true");
    expect(dry).toEqual({ registered: false, script: "#!/bin/sh\nexit 3\n", host: "warp", label: "Warp" });
    expect((await cli("focus-show", "--profile", "claude")).focus.script).toBe(SCRIPT);
    expect(await cli("focus-clear", "--profile", "claude")).toEqual({ cleared: true });
    expect((await cli("focus-show", "--profile", "claude")).focus).toBeNull();
  });

  test("BC-01 negatives: closed body, host, shebang, size and NUL are refused at the Bridge", async () => {
    const put = (body) => rawRequest(port, { method: "PUT", route: "/agent/focus", headers: auth(), body });
    const good = { script: SCRIPT, host: "tmux", label: "tmux pane %3" };
    expect((await put(good)).status).toBe(200);
    for (const [body, code] of [
      [{ ...good, run: true }, "unknown_field"],
      [{ script: SCRIPT, host: "tmux" }, "missing_field"],
      [{ ...good, host: "xterm" }, "invalid_field"],
      [{ ...good, script: "echo hi\n" }, "invalid_field"],
      [{ ...good, script: "#!sh\nexit 0\n" }, "invalid_field"],
      [{ ...good, script: `#!/bin/sh\n${"#".repeat(17 * 1024)}\n` }, "payload_too_large"],
      [{ ...good, script: "#!/bin/sh\nexit 0\u0000\n" }, "invalid_field"],
      [{ ...good, label: "" }, "invalid_field"],
      [{ ...good, label: "x".repeat(81) }, "invalid_field"],
      [{ ...good, script: 42 }, "invalid_field"],
    ]) {
      const res = await put(body);
      expect([res.status, res.body.error.code]).toEqual([res.status >= 400 ? res.status : 400, code]);
      expect(res.status).toBeGreaterThanOrEqual(400);
    }
    // The last good registration stands.
    expect((await cli("focus-show", "--profile", "claude")).focus.host).toBe("tmux");
  });

  test("BC-02 / SEQ-01: only an approved hash runs; strict argv, cwd and env; approval follows the content", async () => {
    // No script yet.
    expect(await codeOf(runFocus("0".repeat(64)))).toBe("no_focus");
    const { focus } = await register();
    // Not approved: refused, nothing ran.
    expect(await codeOf(runFocus(focus.sha256))).toBe("focus_needs_approval");
    // A hash that is not the registered one approves nothing.
    expect(await codeOf(runFocus("f".repeat(64), true))).toBe("focus_changed");
    expect(exec.runs).toHaveLength(0);
    expect(getFocus().approved).toBe(false);

    // The owner read it and approves: it runs, exactly as registered.
    const first = await runFocus(focus.sha256, true);
    expect(first.run).toMatchObject({ result: "focused", exit_code: 0 });
    expect(Object.keys(first.focus).sort()).toEqual(["approved", "host", "label", "last_run", "registered_at", "sha256"].sort());
    expect(exec.runs).toHaveLength(1);
    const ran = exec.runs[0];
    expect(ran.content).toBe(SCRIPT);
    expect(ran.mode).toBe(0o700);
    expect(path.basename(ran.file)).toBe(`${claude.agent_id}-${focus.sha256.slice(0, 16)}`);
    expect(ran.args).toEqual([]);
    expect(ran.options.cwd).toBe("/home/x");
    expect(Object.keys(ran.options.env).sort()).toEqual(["HOME", "PATH", "USER"]);
    expect(ran.options.env.PATH).not.toContain("/evil");
    expect(ran.options.timeout).toBe(8000);

    // Second press: no approval needed. Exit codes map to results.
    for (const [code, result] of [[3, "app"], [4, "not_found"], [1, "failed"], [0, "focused"]]) {
      exec.setExit(code);
      expect((await runFocus(focus.sha256)).run.result).toBe(result);
    }
    expect(getFocus().last_run).toMatchObject({ result: "focused", exit_code: 0 });
    exec.setExit(1);
    expect((await runFocus(focus.sha256)).run.output).toBe("osascript: not allowed");
    exec.setExit(0);

    // The same content again keeps the approval; a change needs a new one.
    expect((await register()).focus.approved).toBe(true);
    const changed = (await register("#!/bin/sh\nexit 3\n")).focus;
    expect(changed.approved).toBe(false);
    expect(await codeOf(runFocus(focus.sha256))).toBe("focus_changed");
    expect(await codeOf(runFocus(changed.sha256))).toBe("focus_needs_approval");
    expect((await runFocus(changed.sha256, true)).run.result).toBe("focused");

    // A restart keeps script and approval.
    service.close();
    await boot();
    expect(getFocus()).toMatchObject({ approved: true, sha256: changed.sha256 });
    expect((await runFocus(changed.sha256)).run.result).toBe("focused");

    // Pairing again removes it.
    await cli("pair", "--endpoint", origin, "--code", invite(claude.member_id).code, "--profile", "claude", "--replace", "true");
    expect(getFocus()).toBeNull();
    // So does a revocation.
    await register();
    ops.revokeAgent({ schema: SCHEMA, agent_id: claude.agent_id });
    expect(getFocus()).toBeNull();
  });

  test("BC-02 negatives: closed IPC envelopes", async () => {
    const { focus } = await register();
    for (const payload of [
      { schema: SCHEMA, agent_id: claude.agent_id, sha256: focus.sha256, extra: 1 },
      { schema: SCHEMA, agent_id: claude.agent_id },
      { schema: SCHEMA, agent_id: claude.agent_id, sha256: focus.sha256, approve: "yes" },
      { schema: "other", agent_id: claude.agent_id, sha256: focus.sha256 },
    ]) {
      expect(await codeOf(ops.runAgentFocus(payload))).toMatch(/unknown_field|missing_field|invalid_field|unsupported_schema/);
    }
    expect(() => ops.getAgentFocus({ schema: SCHEMA, agent_id: claude.agent_id, x: 1 })).toThrow();
    expect(exec.runs).toHaveLength(0);
  });

  test("BC-03 / SEQ-02: waiting posts a card that @s the owner; waiting-done marks it answered", async () => {
    // The client remembers the room it last sent to.
    await cli("send", "--profile", "claude", "--text", "On it");
    const posted = await cli("waiting", "--profile", "claude", "--about", "permission", "--tool", "Bash", "--text", "Bash needs your approval: run the tests");
    const event = posted.event;
    expect(event.payload).toEqual({
      kind: "waiting",
      text: "Bash needs your approval: run the tests",
      reply_to: null,
      mentions: [owner.member_id],
      blocks: [{ type: "wait", about: "permission", state: "waiting", tool: "Bash" }],
    });
    expect(await cli("waiting-done", "--profile", "claude")).toEqual({ resolved: [event.seq] });
    const edit = events().filter((e) => e.type === "message.edited").pop();
    expect(edit.payload).toEqual({
      target_seq: event.seq,
      text: "Bash needs your approval: run the tests",
      blocks: [{ type: "wait", about: "permission", state: "answered", tool: "Bash" }],
    });
    // Nothing open: no request, nothing changes.
    expect(await cli("waiting-done", "--profile", "claude")).toEqual({ resolved: [] });
  });

  test("BC-03 negatives: a waiting message needs exactly one wait block, and only it may carry one", async () => {
    const post = (body) =>
      rawRequest(port, { method: "POST", route: `/rooms/${room.room_id}/messages`, headers: auth(), body: { client_message_id: `m-${Math.random()}`, text: "x", ...body } });
    const wait = { type: "wait", about: "question", state: "waiting" };
    for (const [body, code] of [
      [{ kind: "waiting" }, "invalid_field"],
      [{ kind: "waiting", blocks: [wait, wait] }, "invalid_field"],
      [{ kind: "waiting", blocks: [{ type: "progress", done: 1, total: 2 }] }, "invalid_field"],
      [{ kind: "message", blocks: [wait] }, "invalid_field"],
      [{ kind: "status", blocks: [wait, { type: "progress", done: 1, total: 2 }] }, "invalid_field"],
      [{ kind: "waiting", blocks: [{ ...wait, extra: 1 }] }, "unknown_field"],
      [{ kind: "waiting", blocks: [{ ...wait, about: "money" }] }, "invalid_field"],
      [{ kind: "waiting", blocks: [{ ...wait, state: "done" }] }, "invalid_field"],
      [{ kind: "waiting", blocks: [{ ...wait, tool: "x".repeat(65) }] }, "invalid_field"],
      [{ kind: "waiting", blocks: [{ type: "wait", about: "question" }] }, "missing_field"],
    ]) {
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(code);
    }
    const ok = await post({ kind: "waiting", blocks: [wait] });
    expect(ok.status).toBe(200);
    const seq = ok.body.event.seq;
    const edit = (blocks) => rawRequest(port, { method: "POST", route: `/rooms/${room.room_id}/edits`, headers: auth(), body: { seq, blocks } });
    // Its edits keep exactly one wait block; a plain message never gains one.
    expect((await edit(null)).body.error.code).toBe("invalid_field");
    expect((await edit([{ type: "progress", done: 1, total: 2 }])).body.error.code).toBe("invalid_field");
    expect((await edit([{ ...wait, state: "answered" }])).status).toBe(200);
    const plain = await post({});
    expect(
      (await rawRequest(port, { method: "POST", route: `/rooms/${room.room_id}/edits`, headers: auth(), body: { seq: plain.body.event.seq, blocks: [wait] } })).body.error.code,
    ).toBe("invalid_field");
  });

  test("hook: reads Claude Code and Codex hook JSON, posts or closes the card, ignores other sessions", async () => {
    const runHook = (input, ...extra) =>
      new Promise((resolve) => {
        const child = require("child_process").spawn(process.execPath, [path.resolve(__dirname, "../../../scripts/agent-bridge/pupu-room.cjs"), "hook", "--profile", "claude", ...extra], {
          env: { ...process.env, PUPU_AGENT_BRIDGE_HOME: path.join(dir, "client-home") },
        });
        let out = "";
        child.stdout.on("data", (c) => (out += c));
        child.on("close", (code) => resolve({ code, out }));
        child.stdin.end(JSON.stringify(input));
      });
    const waits = () => events().filter((e) => e.type === "message.posted" && e.payload.kind === "waiting");

    // Claude Code: a permission prompt nobody answered at the keyboard.
    let res = await runHook({ hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission to use Bash", session_id: SESSION }, "--session", SESSION);
    expect(res).toEqual({ code: 0, out: "" });
    expect(waits()).toHaveLength(1);
    expect(waits()[0].payload.blocks).toEqual([{ type: "wait", about: "permission", state: "waiting" }]);

    // Another session in the same folder: ignored.
    res = await runHook({ hook_event_name: "Notification", notification_type: "permission_prompt", message: "x", session_id: "other" }, "--session", SESSION);
    expect(res).toEqual({ code: 0, out: "" });
    expect(waits()).toHaveLength(1);

    // Going on closes it.
    await runHook({ hook_event_name: "PostToolUse", tool_name: "Bash", session_id: SESSION }, "--session", SESSION);
    expect(events().filter((e) => e.type === "message.edited").pop().payload.blocks[0].state).toBe("answered");

    // Codex: PermissionRequest, then a question from Claude Code.
    await runHook({ hook_event_name: "PermissionRequest", tool_name: "shell", tool_input: { command: "npm test", description: null }, session_id: SESSION });
    expect(waits().pop().payload).toMatchObject({ text: "shell needs your approval: npm test", blocks: [{ type: "wait", about: "permission", state: "waiting", tool: "shell" }] });
    await runHook({ hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Which DB?", options: [{ label: "SQLite" }, { label: "Postgres" }] }] } });
    expect(waits().pop().payload).toMatchObject({ text: "A question is waiting for you:\n- Which DB? (SQLite / Postgres)", blocks: [{ about: "question" }] });
    // A new card closes the one before it.
    const states = events()
      .filter((e) => e.type === "message.edited")
      .map((e) => e.payload.blocks[0].state);
    expect(states.every((s) => s === "answered")).toBe(true);

    // Unknown events and garbage stay silent and change nothing.
    const before = events().length;
    expect(await runHook({ hook_event_name: "SessionStart" })).toEqual({ code: 0, out: "" });
    expect(await runHook("not json")).toEqual({ code: 0, out: "" });
    expect(events()).toHaveLength(before);

    // PuPu closed: still silent, still 0.
    service.close();
    expect(await runHook({ hook_event_name: "Notification", notification_type: "permission_prompt", message: "x" })).toEqual({ code: 0, out: "" });
    await boot();
  });
});

describe("#644 focus service runs a real script", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-focus-run-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const runWith = (script, env = {}) =>
    createFocusService({ dir: path.join(dir, "focus"), env: { HOME: dir, SECRET: "s", ...env }, homedir: () => dir }).run("agent_x", {
      script,
      sha256: "a".repeat(64),
    });

  test("exit codes, no arguments, a minimal env and the home folder", async () => {
    if (process.platform === "win32") return;
    const probe = await runWith('#!/bin/sh\necho "args=$# cwd=$(pwd) secret=${SECRET:-none} home=$HOME"\nexit 0\n');
    expect(probe).toMatchObject({ result: "focused", exit_code: 0, output: `args=0 cwd=${fs.realpathSync(dir)} secret=none home=${dir}` });
    expect((await runWith("#!/bin/sh\nexit 3\n")).result).toBe("app");
    expect((await runWith("#!/bin/sh\nexit 4\n")).result).toBe("not_found");
    expect((await runWith("#!/bin/sh\necho nope >&2\nexit 9\n"))).toMatchObject({ result: "failed", exit_code: 9, output: "nope" });
    expect((await runWith("#!/nonexistent/interpreter\n")).result).toBe("failed");
  });
});

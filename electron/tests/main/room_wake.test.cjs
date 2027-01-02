// #601: PuPu wakes an @-ed agent whose waiter is not listening.
// BC-01: the REAL reference client registers a recipe with the REAL Bridge
// (strict, closed consumer); raw HTTP covers the negatives. BC-02 / SEQ-01:
// the wake service, wired into the real room service, against a strict fake
// of the Claude Code process (exact argv, cwd, env, stdin).

const path = require("path");
const os = require("os");
const fs = require("fs");
require("./room_agent_env.cjs");
const http = require("http");
const { EventEmitter } = require("events");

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
const { WAKE_RULES } = require("../../main/services/room/agent_skill");
const {
  findClaudeBinary,
  findCodexBinary,
  claudeSessionRunning,
  codexSandboxArgs,
  readCodexThreadPolicy,
} = require("../../main/services/room/wake_service");
const { shellQuote } = require("../../main/services/room/session_opener");
const client = require("../../../scripts/agent-bridge/pupu-room.cjs");

const SCHEMA = "pupu.room.v1";
const SESSION = "2d431e22-0b5c-4d3a-9f1e-7c8a1b2c3d4e";
const CLAUDE_BIN = "/fake/Claude/claude-code-fixed/a/claude.app/Contents/MacOS/claude";
const CODEX_BIN = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
const THREAD = "01a29a1a-aa01-7313-939c-e1b8e24ae991";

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
const cliError = async (...argv) => {
  try {
    await client.run(argv);
  } catch (error) {
    return error;
  }
  throw new Error(`expected ${argv[0]} to fail`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (fn, ms = 3000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (fn()) return true;
    await sleep(20);
  }
  return fn();
};

/* A strict fake Claude Code: records exactly what PuPu ran and exits with
   the code the test chose. */
const fakeSpawner = () => {
  const runs = [];
  let exitCode = 0;
  let hold = false;
  const held = [];
  let output = () => "";
  const spawn = (binary, args, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    const run = { binary, args, options, stdin: null, killed: null };
    child.stdin = {
      on: () => {},
      end: (data) => {
        run.stdin = data;
        const out = output(run);
        if (out) child.stdout.emit("data", Buffer.from(out));
        const code = typeof exitCode === "function" ? exitCode(run) : exitCode;
        if (hold) held.push(() => child.emit("close", code));
        else setTimeout(() => child.emit("close", code), 5);
      },
    };
    child.kill = (signal) => {
      run.killed = signal;
    };
    runs.push(run);
    return child;
  };
  return {
    spawn,
    runs,
    setExit: (code) => (exitCode = code),
    setOutput: (fn) => (output = fn),
    hold: () => (hold = true),
    releaseAll: () => {
      hold = false;
      held.splice(0).forEach((finish) => finish());
    },
  };
};

describeIfSqlite("#601 PuPu wakes an @-ed agent that is not listening", () => {
  let dir;
  let service;
  let ops;
  let room;
  let codex;
  let claude;
  let port;
  let origin;
  let fake;
  let sessionLive; // null, or the running session's entry
  const LIVE = { pid: 4242, name: "wake-test idle" };
  let logs = [];
  let binary;
  let codexBinary;
  let workDir;
  let threadPolicy; // what Codex's state says the thread last ran with (#655)
  let opened; // what the session opener ran (#655, A)
  let openerPlatform;
  let desktopPlatform;
  let desktopCalls;
  let desktopApp;
  let desktopOpenFailures;
  let desktopQueueError;
  let clientMissing; // the room client is not on disk (0.2.1-rc.9)
  const prevHome = process.env.PUPU_AGENT_BRIDGE_HOME;
  // Where the client looks for the Claude Code session it runs in
  // (CLAUDE_CONFIG_DIR, else ~/.claude). A test run inside a real Claude
  // Code session must not find that one.
  const prevClaudeDir = process.env.CLAUDE_CONFIG_DIR;

  let app = () => ({
    getPath: () => dir,
    getAppPath: () => path.resolve(__dirname, "../../.."),
    getVersion: () => "0.0.0-test",
  });
  const clientPath = path.resolve(__dirname, "../../../scripts/agent-bridge/pupu-room.cjs");

  const invite = (memberId) =>
    ops.issueInvite({ schema: SCHEMA, room_id: room.room_id, member_id: memberId });
  const ownerSays = (text, mentions, id) =>
    ops.postMessage({
      schema: SCHEMA,
      room_id: room.room_id,
      message: { client_message_id: id, text, mentions },
    }).event;
  const lastAttempt = async () => (await cli("wake-show", "--profile", "claude")).wake.last_attempt;
  const register = () =>
    cli("wake-register", "--profile", "claude", "--session", SESSION, "--cwd", workDir);

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-wake-"));
    workDir = fs.mkdirSync(path.join(dir, "work"), { recursive: true }) && path.join(dir, "work");
    process.env.PUPU_AGENT_BRIDGE_HOME = path.join(dir, "client-home");
    process.env.CLAUDE_CONFIG_DIR = path.join(dir, "claude-config");
    fake = fakeSpawner();
    sessionLive = null;
    logs = [];
    binary = CLAUDE_BIN;
    codexBinary = CODEX_BIN;
    threadPolicy = null;
    opened = [];
    openerPlatform = "darwin";
    desktopPlatform = "linux";
    desktopCalls = [];
    desktopApp = null;
    desktopOpenFailures = 0;
    desktopQueueError = null;
    clientMissing = false;
    await boot();
    ({ room } = ops.createRoom({ schema: SCHEMA, name: "Review", owner_display_name: "Haoxiang" }));
    codex = ops.addMember({
      schema: SCHEMA,
      room_id: room.room_id,
      member: { kind: "agent", display_name: "Codex", platform: "codex", management: "external" },
    }).member;
    claude = ops.addMember({
      schema: SCHEMA,
      room_id: room.room_id,
      member: { kind: "agent", display_name: "Claude", platform: "claude", management: "external" },
    }).member;
    await cli("pair", "--endpoint", origin, "--code", invite(claude.member_id).code, "--profile", "claude", "--platform", "claude-code");
  });

  /* The room service as PuPu starts it; again after close() is a restart
     over the same rooms.db. */
  const boot = async (options = {}) => {
    service = createRoomService({
      app: app(),
      fs,
      path,
      sqlite,
      http,
      ownerQuietMs: 0,
      wakeDeps: {
        spawn: fake.spawn,
        findClaude: () => binary,
        findCodex: () => codexBinary,
        codexThreadPolicy: (id) => (id === THREAD ? threadPolicy : null),
        codexAppDeps: {
          platform: desktopPlatform,
          execFile: (file, args, options, callback) => {
            desktopCalls.push({ file, args, options });
            if (args[0] === "queue") {
              expect(file).toBe(fs.realpathSync(codexBinary));
              expect(args.slice(0, 4)).toEqual(["queue", "--thread", THREAD, "--message"]);
              expect(args).toHaveLength(5);
              expect(options.cwd).toBe(workDir);
              setTimeout(() => callback(desktopQueueError, desktopQueueError ? "" : `Queued message ${SESSION} for thread ${THREAD}.\n`, ""), 1);
            } else {
              expect(file).toBe("/usr/bin/open");
              expect(args).toEqual(["-g", "-a", fs.realpathSync(desktopApp), `codex://threads/${THREAD}`]);
              const error = desktopOpenFailures > 0 ? new Error("open failed") : null;
              desktopOpenFailures = Math.max(0, desktopOpenFailures - 1);
              setTimeout(() => callback(error, "", ""), 1);
            }
            return { kill: () => {} };
          },
        },
        sessionRunning: (id) => (id === SESSION ? sessionLive : null),
        ...(clientMissing ? { clientAvailable: () => false } : {}),
        env: { PATH: "/usr/bin:/bin", ELECTRON_RUN_AS_NODE: "1", CLAUDECODE: "1", CODEX_THREAD_ID: "x", HOME: "/home/x" },
        logger: { info: (line) => logs.push(line), warn: () => {} },
        options: { debounceMs: 150, followUpMs: 150, cooldownMs: 400, hourlyMax: 20, ...options },
      },
      /* A strict fake of `open -a Terminal <script>` (#655, A): records the
         argv and the script and prompt as they were on disk. */
      openerDeps: {
        platform: openerPlatform,
        execFile: (file, args, options, callback) => {
          const script = fs.readFileSync(args[2], "utf8");
          const promptPath = /prompt="\$\(cat '([^']+)'\)"/.exec(script)?.[1];
          opened.push({
            file,
            args,
            options,
            script,
            scriptMode: fs.statSync(args[2]).mode & 0o777,
            prompt: promptPath ? fs.readFileSync(promptPath, "utf8") : null,
            promptMode: promptPath ? fs.statSync(promptPath).mode & 0o777 : null,
          });
          setTimeout(() => callback(null, "", ""), 1);
          return {};
        },
      },
    });
    await service.init();
    ops = service.ops;
    const status = await ops.setBridgeEnabled({ schema: SCHEMA, enabled: true });
    port = Number(new URL(status.endpoint).port);
    origin = `http://127.0.0.1:${port}`;
  };

  afterEach(() => {
    service.close();
    if (prevHome === undefined) delete process.env.PUPU_AGENT_BRIDGE_HOME;
    else process.env.PUPU_AGENT_BRIDGE_HOME = prevHome;
    if (prevClaudeDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prevClaudeDir;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("BC-01: the real client registers, shows and clears a recipe; the Bridge answers with an exact shape", async () => {
    expect((await cli("wake-show", "--profile", "claude")).wake).toBeNull();
    const registered = await register();
    expect(Object.keys(registered)).toEqual(["wake"]);
    expect(Object.keys(registered.wake).sort()).toEqual(
      ["cwd", "kind", "last_attempt", "registered_at", "session_id"].sort(),
    );
    expect(registered.wake).toMatchObject({ kind: "claude-code", session_id: SESSION, cwd: workDir, last_attempt: null });
    expect((await cli("wake-show", "--profile", "claude")).wake.session_id).toBe(SESSION);
    expect(await cli("wake-clear", "--profile", "claude")).toEqual({ cleared: true });
    expect((await cli("wake-show", "--profile", "claude")).wake).toBeNull();
    // Outside a Claude Code session and without --session: a usage error.
    expect((await cliError("wake-register", "--profile", "claude", "--cwd", workDir)).code).toBe("usage");
    expect((await cliError("wake-register", "--profile", "claude", "--kind", "gemini", "--session", SESSION)).code).toBe("usage");
  });

  test("BC-01 negatives: closed body, kind, session id and folder are refused at the Bridge", async () => {
    const profile = JSON.parse(
      fs.readFileSync(path.join(dir, "client-home", "profiles", "claude.json"), "utf8"),
    );
    const auth = { Authorization: `Bearer ${profile.credential}` };
    const put = (body) => rawRequest(port, { method: "PUT", route: "/agent/wake", headers: auth, body });
    const good = { kind: "claude-code", session_id: SESSION, cwd: workDir };
    for (const body of [
      { ...good, extra: 1 },
      { ...good, kind: "gemini" },
      { ...good, session_id: "not-a-uuid" },
      { ...good, session_id: SESSION.toUpperCase() },
      { ...good, cwd: "relative/dir" },
      { ...good, cwd: path.join(dir, "missing") },
      { ...good, cwd: path.join(dir, "work", "..", "client-home", "profiles", "claude.json") },
      { kind: "claude-code", session_id: SESSION },
      { ...good, cwd: `${workDir}\nx` },
    ]) {
      const res = await put(body);
      expect(res.status).toBe(400);
      expect(res.body.ok).toBe(false);
    }
    expect((await rawRequest(port, { method: "PUT", route: "/agent/wake", body: good })).status).toBe(401);
    expect((await rawRequest(port, { method: "PATCH", route: "/agent/wake", headers: auth, body: good })).status).toBe(404);
    expect((await rawRequest(port, { method: "GET", route: "/agent/wake?x=1", headers: auth })).status).toBe(400);
    expect((await put(good)).status).toBe(200);
  });

  /* The Claude Code session this test runs "inside": the file a running
     session writes, keyed by the pid above the client (#484). */
  const insideClaudeSession = (sessionId, cwd) => {
    const sessions = path.join(process.env.CLAUDE_CONFIG_DIR, "sessions");
    fs.mkdirSync(sessions, { recursive: true });
    fs.writeFileSync(path.join(sessions, `${process.ppid}.json`), JSON.stringify({ pid: process.ppid, sessionId, cwd }));
  };
  const pairAgain = (...extra) =>
    cli("pair", "--endpoint", origin, "--code", invite(claude.member_id).code, "--profile", "claude", "--replace", "true", ...extra);

  test("#484 pair-registers: pairing inside a Claude Code session registers that session, and an @ wakes it", async () => {
    insideClaudeSession(SESSION, workDir);
    const paired = await pairAgain("--platform", "claude-code");
    expect(paired.wake).toEqual({ registered: true, kind: "claude-code", session_id: SESSION, cwd: workDir });
    expect((await cli("wake-show", "--profile", "claude")).wake).toMatchObject({ kind: "claude-code", session_id: SESSION, cwd: workDir });
    // The credential stays out of the answer.
    expect(JSON.stringify(paired)).not.toContain(JSON.parse(fs.readFileSync(path.join(process.env.PUPU_AGENT_BRIDGE_HOME, "profiles", "claude.json"), "utf8")).credential);
    const mention = ownerSays("@Claude after pairing", [claude.member_id], "pr-1");
    expect(await until(() => fake.runs.length === 1)).toBe(true);
    expect(fake.runs[0].args.slice(0, 3)).toEqual(["-p", "--resume", SESSION]);
    expect(fake.runs[0].stdin).toContain(`seq ${mention.seq}`);
  });

  test("#484 pair-registers: a Codex thread's shell registers its thread, the folder the current one", async () => {
    const prev = process.env.CODEX_THREAD_ID;
    try {
      process.env.CODEX_THREAD_ID = THREAD;
      // No --platform: the shell says it is Codex.
      const paired = await pairAgain();
      expect(paired.wake).toEqual({ registered: true, kind: "codex", session_id: THREAD, cwd: process.cwd() });
      expect(paired.member.platform).toBe("codex");
    } finally {
      if (prev === undefined) delete process.env.CODEX_THREAD_ID;
      else process.env.CODEX_THREAD_ID = prev;
    }
  });

  test("#484 pair-registers negatives: no session, another client or --wake false pair anyway and say what to run", async () => {
    const none = await pairAgain("--platform", "claude-code");
    expect(none.paired).toBe(true);
    expect(none.wake).toEqual({
      registered: false, reason: "no_session", next: "wake-register --profile claude, inside this Claude Code session",
    });
    expect((await cli("wake-show", "--profile", "claude")).wake).toBeNull();
    const codex = await pairAgain("--platform", "codex");
    expect(codex.wake).toEqual({
      registered: false,
      reason: "no_session",
      next: "wake-register --profile claude --kind codex --session <this thread's id>, from a shell of this Codex thread",
    });
    expect((await pairAgain("--platform", "cursor")).wake).toEqual({ registered: false, reason: "unsupported_platform" });
    insideClaudeSession(SESSION, workDir);
    expect((await pairAgain("--platform", "claude-code", "--wake", "false")).wake).toEqual({ registered: false, reason: "skipped" });
    expect((await cli("wake-show", "--profile", "claude")).wake).toBeNull();
    // A folder that is gone is refused at the Bridge; the pairing stands.
    insideClaudeSession(SESSION, path.join(dir, "gone"));
    const refused = await pairAgain("--platform", "claude-code");
    expect(refused.paired).toBe(true);
    expect(refused.wake).toMatchObject({ registered: false, next: "wake-register --profile claude" });
    expect(refused.wake.reason).not.toBe("no_session");
  });

  test("AC-08: pairing again or a revoke removes the recipe", async () => {
    await register();
    await cli("pair", "--endpoint", origin, "--code", invite(claude.member_id).code, "--profile", "claude", "--replace", "true");
    expect((await cli("wake-show", "--profile", "claude")).wake).toBeNull();
    await register();
    ops.revokeMemberAccess({ schema: SCHEMA, room_id: room.room_id, member_id: claude.member_id });
    expect(service._getStore().getWakeRecipe(claude.agent_id)).toBeNull();
  });

  test("AC-03 / SEQ-01: a closed session is resumed in place, limited to the room client, the wake text on stdin", async () => {
    await register();
    const posted = ownerSays("@Claude can you check the build?", [claude.member_id], "m-1");
    expect(fake.runs).toHaveLength(0);
    expect(await until(() => fake.runs.length === 1)).toBe(true);
    const [run] = fake.runs;
    expect(run.binary).toBe(CLAUDE_BIN);
    expect(run.args).toEqual([
      "-p",
      "--resume",
      SESSION,
      "--permission-mode",
      "dontAsk",
      "--allowedTools",
      `Bash(node ${clientPath}:*)`,
      `Bash(node "${clientPath}":*)`,
    ]);
    expect(run.options.cwd).toBe(workDir);
    expect(run.options.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(run.options.env.CLAUDECODE).toBeUndefined();
    expect(run.options.env.PATH.split(":")).toEqual(expect.arrayContaining(["/usr/bin", "/opt/homebrew/bin", "/usr/local/bin"]));
    expect(run.stdin.startsWith(WAKE_RULES)).toBe(true);
    expect(run.stdin).toContain(`room ${room.room_id}, seq ${posted.seq}`);
    expect(run.stdin).toContain(JSON.stringify("@Claude can you check the build?"));
    expect(run.stdin).toContain("do not start a waiter");
    // The one command form its allowed rules match (found on the Mac: a
    // `cd ... && node pupu-room.cjs` reply was refused).
    expect(run.stdin).toContain(`written exactly as node "${clientPath}" <command> --profile <your profile>`);
    expect(run.stdin).toContain("no cd, no &&, no pipes");
    expect(run.stdin).toContain('ignore "Re-arm the waiter" above');
    await sleep(30);
    const attempt = await lastAttempt();
    expect(attempt).toEqual({ at: expect.any(Number), room_id: room.room_id, seq: posted.seq, tier: "resume", result: "resumed", exit_code: 0 });

    // A second @ within the cool-down waits for it, then wakes again.
    ownerSays("@Claude and the tests?", [claude.member_id], "m-2");
    await sleep(250);
    expect(fake.runs).toHaveLength(1);
    expect(await until(() => fake.runs.length === 2)).toBe(true);
  });

  test("AC-06: an agent whose waiter is polling is never woken by PuPu", async () => {
    await register();
    const me = await cli("rooms", "--profile", "claude");
    const after = me.rooms.map((r) => `${r.room_id}:${r.last_seq}`).join(",");
    const polling = cli("inbox", "--profile", "claude", "--after", after, "--wait", "5");
    await sleep(100);
    ownerSays("@Claude ping", [claude.member_id], "m-3");
    const inbox = await polling;
    expect(inbox.rooms[0].events.filter((e) => e.type === "message.posted").map((e) => e.payload.text)).toEqual(["@Claude ping"]);
    await sleep(400);
    expect(fake.runs).toHaveLength(0);
  });

  test("AC-02: no wake for an @ already acked, an owner @all, an @ of someone else, or an agent with no recipe", async () => {
    // No recipe yet.
    ownerSays("@Claude one", [claude.member_id], "n-1");
    await sleep(300);
    expect(fake.runs).toHaveLength(0);
    await register();
    // Acked before the check runs.
    const acked = ownerSays("@Claude two", [claude.member_id], "n-2");
    await cli("ack", "--profile", "claude", "--cursor", String(acked.seq));
    // @all of the owner: a claim settles it.
    ownerSays("@all three", [codex.member_id, claude.member_id], "n-3");
    // An agent's message that @s someone else.
    await cli("send", "--profile", "claude", "--text", "@Codex your turn", "--mention", codex.member_id);
    await sleep(400);
    expect(fake.runs).toHaveLength(0);
  });

  test("AC-04: an open session gets a session message; with no answer, PuPu answers from a copy", async () => {
    await register();
    sessionLive = LIVE;
    fake.setOutput((run) => (run.args.includes("SendMessage") || run.args.includes("ListAgents,SendMessage") ? "sent it\nWAKE_SENT\n" : ""));
    const posted = ownerSays("@Claude status?", [claude.member_id], "p-1");
    expect(await until(() => fake.runs.length === 2)).toBe(true);
    const [peer, fork] = fake.runs;
    expect(peer.args).toEqual([
      "-p",
      "--model",
      "haiku",
      "--permission-mode",
      "dontAsk",
      "--allowedTools",
      "ListAgents,SendMessage",
    ]);
    expect(peer.stdin).toContain(`session named "wake-test idle"`);
    expect(peer.stdin).toContain(`session id is ${SESSION}`);
    expect(peer.stdin).toContain("WAKE_SENT if SendMessage delivered it");
    expect(peer.stdin).toContain(WAKE_RULES);
    expect(peer.stdin).toContain("re-arm the waiter");
    expect(fork.args.slice(0, 4)).toEqual(["-p", "--resume", SESSION, "--fork-session"]);
    expect(fork.args.slice(4)).toEqual(["--permission-mode", "dontAsk", "--allowedTools", `Bash(node ${clientPath}:*)`, `Bash(node "${clientPath}":*)`]);
    expect(fork.stdin).toContain(`written exactly as node "${clientPath}"`);
    await sleep(30);
    expect(await lastAttempt()).toMatchObject({ seq: posted.seq, tier: "fork", result: "forked" });
  });

  test("AC-04: an open session that answers the session message gets no copy", async () => {
    await register();
    sessionLive = LIVE;
    fake.setOutput(() => "WAKE_SENT\n");
    const posted = ownerSays("@Claude status?", [claude.member_id], "q-1");
    expect(await until(() => fake.runs.length === 1)).toBe(true);
    await cli("ack", "--profile", "claude", "--cursor", String(posted.seq));
    await sleep(400);
    expect(fake.runs).toHaveLength(1);
    expect(await lastAttempt()).toMatchObject({ tier: "peer", result: "peer_sent" });
  });

  test("AC-04: a session message that did not arrive is a failure, and the copy answers at once", async () => {
    await register();
    sessionLive = LIVE;
    // Found on the Mac: SendMessage refused the target, the sender still exited 0.
    fake.setOutput((run) => (run.args.includes("ListAgents,SendMessage") ? "No agent named that\nWAKE_NOT_SENT\n" : ""));
    ownerSays("@Claude one", [claude.member_id], "w-1");
    expect(await until(() => fake.runs.length === 2, 1000)).toBe(true);
    expect(fake.runs[1].args).toContain("--fork-session");
    await sleep(30);
    expect(logs.filter((l) => / peer /.test(l))).toEqual([`[room-wake] ${claude.agent_id} peer failed exit=0`]);
    expect(await lastAttempt()).toMatchObject({ tier: "fork", result: "forked" });
  });

  test("AC-04: no delivery mark is no delivery; a session without a name goes straight to the copy", async () => {
    await register();
    sessionLive = LIVE;
    fake.setOutput(() => "done\n");
    ownerSays("@Claude one", [claude.member_id], "x-1");
    expect(await until(() => fake.runs.length === 2, 1000)).toBe(true);
    expect(fake.runs.map((r) => r.args.includes("--fork-session"))).toEqual([false, true]);
    expect(logs.some((l) => l.endsWith("peer failed exit=0"))).toBe(true);

    await sleep(450); // cool-down
    sessionLive = { pid: 4242, name: null };
    ownerSays("@Claude two", [claude.member_id], "x-2");
    expect(await until(() => fake.runs.length === 3)).toBe(true);
    expect(fake.runs[2].args).toContain("--fork-session");
  });

  test("AC-07: nothing runs without a claude or a folder", async () => {
    await register();
    binary = null;
    const first = ownerSays("@Claude a", [claude.member_id], "r-1");
    await sleep(300);
    expect(fake.runs).toHaveLength(0);
    expect(await lastAttempt()).toEqual({ at: expect.any(Number), room_id: room.room_id, seq: first.seq, tier: null, result: "no_binary" });

    binary = CLAUDE_BIN;
    fs.rmSync(workDir, { recursive: true, force: true });
    await sleep(450); // past the cool-down
    ownerSays("@Claude b", [claude.member_id], "r-2");
    await sleep(300);
    expect(fake.runs).toHaveLength(0);
    expect((await lastAttempt()).result).toBe("cwd_missing");
  });

  test("rc9: a wake whose room client is missing runs nothing and is a failure, not no_answer", async () => {
    await register();
    service.close();
    clientMissing = true;
    await boot();
    const mention = ownerSays("@Claude a", [claude.member_id], "rc9-1");
    await sleep(300);
    expect(fake.runs).toHaveLength(0);
    expect(await lastAttempt()).toEqual({
      at: expect.any(Number), room_id: room.room_id, seq: mention.seq, tier: null, result: "client_missing",
    });
    const told = service._getStore().readEvents(room.room_id, { after: 0, limit: 100 })
      .events.filter((e) => e.type === "mention.unanswered");
    expect(told.map((e) => [e.payload.seq, e.payload.reason])).toEqual([[mention.seq, "failed"]]);
  });

  test("rc9: the real wake service checks the client path it hands out", async () => {
    await register();
    service.close();
    // The development layout with no client: an app path that holds none.
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-bare-"));
    const real = app;
    try {
      app = () => ({ ...real(), getAppPath: () => bare });
      await boot();
      ownerSays("@Claude b", [claude.member_id], "rc9-2");
      await sleep(300);
      expect(fake.runs).toHaveLength(0);
      expect((await lastAttempt()).result).toBe("client_missing");
    } finally {
      app = real;
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });

  test("AC-05: never two runs of one agent at once, and at most hourlyMax wakes an hour", async () => {
    service.close();
    await boot({ cooldownMs: 0, hourlyMax: 2 });
    await register();
    fake.hold();
    ownerSays("@Claude one", [claude.member_id], "u-1");
    expect(await until(() => fake.runs.length === 1)).toBe(true);
    ownerSays("@Claude two", [claude.member_id], "u-2");
    await sleep(350);
    expect(fake.runs).toHaveLength(1); // the first still runs
    fake.releaseAll();
    expect(await until(() => fake.runs.length === 2)).toBe(true);
    expect(fake.runs[1].stdin).toContain(JSON.stringify("@Claude two"));
    await sleep(30);
    const third = ownerSays("@Claude three", [claude.member_id], "u-3");
    await sleep(350);
    expect(fake.runs).toHaveLength(2);
    expect(await lastAttempt()).toEqual({ at: expect.any(Number), room_id: room.room_id, seq: third.seq, tier: null, result: "rate_limited" });
  });

  const RESTARTED = "PuPu restarted after some of these messages arrived";
  const recoveredRecord = () => JSON.parse(service._getStore().getMeta("room.wake-recovered.v1") || "null");

  test("SEQ-01 restart (#484): an unanswered @ from before is woken once, with the restart note; a new @ wakes on its own", async () => {
    await register();
    fake.hold();
    const before = ownerSays("@Claude before the restart", [claude.member_id], "v-1");
    expect(await until(() => fake.runs.length === 1)).toBe(true);
    service.close(); // PuPu quits mid-run: the run is stopped
    expect(fake.runs[0].killed).toBe("SIGTERM");
    fake.releaseAll();
    await boot();
    expect((await cli("wake-show", "--profile", "claude")).wake.session_id).toBe(SESSION);
    expect(await until(() => fake.runs.length === 2)).toBe(true);
    expect(fake.runs[1].args.slice(0, 3)).toEqual(["-p", "--resume", SESSION]);
    expect(fake.runs[1].stdin).toContain(RESTARTED);
    expect(fake.runs[1].stdin).toContain(`seq ${before.seq},`);
    // Marked once, under an exact shape.
    expect(recoveredRecord()).toEqual({ version: 1, entries: [{ key: `${room.room_id}:${claude.member_id}:${before.seq}`, at: expect.any(Number) }] });
    await sleep(450); // past the cool-down
    const after = ownerSays("@Claude after the restart", [claude.member_id], "v-2");
    expect(await until(() => fake.runs.length === 3)).toBe(true);
    expect(fake.runs[2].stdin).toContain(`seq ${after.seq}`);
    expect(fake.runs[2].stdin).not.toContain(`seq ${before.seq},`);
    expect(fake.runs[2].stdin).not.toContain(RESTARTED);

    // A waiter back within the grace time after its poll ends: not woken.
    await sleep(450);
    const me = await cli("rooms", "--profile", "claude");
    await cli("inbox", "--profile", "claude", "--after", `${room.room_id}:${me.rooms[0].last_seq}`, "--wait", "1");
    ownerSays("@Claude while you poll", [claude.member_id], "v-3");
    await sleep(400);
    expect(fake.runs).toHaveLength(3);
  });

  test("SEQ-01 restart (#484): two restarts wake the same @ once; the run that found nothing to do is told no_answer", async () => {
    await register();
    fake.hold();
    const before = ownerSays("@Claude before", [claude.member_id], "w-1");
    expect(await until(() => fake.runs.length === 1)).toBe(true);
    service.close();
    fake.releaseAll();
    await boot();
    expect(await until(() => fake.runs.length === 2)).toBe(true);
    await sleep(50);
    // That run answered nothing: its sender is told, once.
    expect(receipts().map((e) => [e.payload.seq, e.payload.reason])).toEqual([[before.seq, "no_answer"]]);
    service.close();
    await boot();
    service.close();
    await boot();
    await sleep(400);
    expect(fake.runs).toHaveLength(2);
  });

  test("SEQ-01 restart (#484): a crash before the wake is not lost; the cursor passing the @ does not settle it", async () => {
    await register();
    service.close();
    await boot({ debounceMs: 60 * 1000 }); // PuPu dies before it would wake
    const first = ownerSays("@Claude one", [claude.member_id], "x-1");
    const second = ownerSays("@Claude two", [claude.member_id], "x-2");
    // The agent reacted and acked past both, as the skill's --ack <last seq> does, but answered neither.
    await cli("react", "--profile", "claude", "--seq", String(first.seq), "--emoji", "🛠️", "--ack", String(second.seq));
    service.close();
    await boot();
    expect(await until(() => fake.runs.length === 1)).toBe(true);
    expect(fake.runs[0].stdin).toContain(`seq ${first.seq},`);
    expect(fake.runs[0].stdin).toContain(`seq ${second.seq},`);
    expect(fake.runs[0].stdin).toContain(RESTARTED);
  });

  test("SEQ-01 restart (#484) negatives: a replied, quoted or reported @, one outside the window, or one already woken is left alone", async () => {
    await register();
    service.close();
    await boot({ debounceMs: 60 * 1000 });
    const replied = ownerSays("@Claude replied", [claude.member_id], "y-1");
    await cli("send", "--profile", "claude", "--reply-to", String(replied.seq), "--text", "done");
    const quoted = ownerSays("@Claude quoted", [claude.member_id], "y-2");
    await cli("send", "--profile", "claude", "--quote", String(quoted.seq), "--text", "done too");
    const reported = ownerSays("@Claude reported", [claude.member_id], "y-3");
    service._getStore().reportUnanswered(room.room_id, { member_id: claude.member_id, seq: reported.seq, reason: "failed" });
    const marked = ownerSays("@Claude already woken once", [claude.member_id], "y-4");
    service._getStore().setMeta("room.wake-recovered.v1", JSON.stringify({
      version: 1, entries: [{ key: `${room.room_id}:${claude.member_id}:${marked.seq}`, at: Date.now() }],
    }));
    const other = ownerSays("@Codex not yours", [codex.member_id], "y-5");
    expect(other.seq).toBeGreaterThan(0);
    service.close();
    await boot();
    await sleep(400);
    expect(fake.runs).toHaveLength(0);

    // Outside the window: not looked at again.
    const old = ownerSays("@Claude long ago", [claude.member_id], "y-6");
    service.close();
    await sleep(80);
    await boot({ recoverWindowMs: 50 });
    await sleep(400);
    expect(fake.runs).toHaveLength(0);
    expect(old.seq).toBeGreaterThan(marked.seq);
  });

  test("SEQ-01 restart (#484): an unreadable restart record wakes nothing again and starts over", async () => {
    await register();
    service.close();
    await boot({ debounceMs: 60 * 1000 });
    ownerSays("@Claude before", [claude.member_id], "z-1");
    service._getStore().setMeta("room.wake-recovered.v1", JSON.stringify({ version: 1, entries: [{ key: "x", at: 1, extra: true }] }));
    service.close();
    await boot();
    await sleep(400);
    expect(fake.runs).toHaveLength(0);
    expect(recoveredRecord()).toEqual({ version: 1, entries: [] });
  });

  test("#484 flush: a read that fails is read again, so the @ in it still wakes", async () => {
    await register();
    const store = service._getStore();
    const real = store.readEvents;
    let failures = 1;
    store.readEvents = (...args) => {
      if (failures > 0) {
        failures -= 1;
        throw Object.assign(new Error("busy"), { code: "SQLITE_BUSY" });
      }
      return real(...args);
    };
    try {
      const mention = ownerSays("@Claude through a busy read", [claude.member_id], "f-1");
      expect(await until(() => fake.runs.length === 1, 4000)).toBe(true);
      expect(fake.runs[0].stdin).toContain(`seq ${mention.seq}`);
      expect(failures).toBe(0);
    } finally {
      store.readEvents = real;
    }
  });

  test("a failed run is recorded with its exit code", async () => {
    await register();
    fake.setExit(1);
    ownerSays("@Claude x", [claude.member_id], "s-1");
    expect(await until(() => fake.runs.length === 1)).toBe(true);
    await sleep(30);
    expect(await lastAttempt()).toMatchObject({ tier: "resume", result: "failed", exit_code: 1 });
  });

  const receipts = () =>
    service
      ._getStore()
      .readEvents(room.room_id, { after: 0, limit: 100 })
      .events.filter((e) => e.type === "mention.unanswered");

  test("#601 fix: an agent that was handed the @ and is working on it is not woken again", async () => {
    await register();
    const posted = ownerSays("@Claude long job", [claude.member_id], "y-1");
    // Its waiter got the @ and exited to wake the session; no ack yet.
    const read = await cli("inbox", "--profile", "claude", "--after", `${room.room_id}:${posted.seq - 1}`);
    expect(read.rooms[0].events.map((e) => e.seq)).toContain(posted.seq);
    await sleep(450);
    expect(fake.runs).toHaveLength(0);
    expect(receipts()).toEqual([]);
  });

  /* #655: a read alone does not answer an @. A seat that was handed it and
     said nothing (no ack, no reply, no reaction) for readGraceMs, and is no
     longer listening, is owed it again: PuPu wakes it as for any @. */
  const readGrace = async () => {
    service.close();
    await boot({ readGraceMs: 600 });
    await register();
  };
  const readIt = async (posted) => {
    const read = await cli("inbox", "--profile", "claude", "--after", `${room.room_id}:${posted.seq - 1}`);
    expect(read.rooms[0].events.map((e) => e.seq)).toContain(posted.seq);
  };

  test("#655: an @ a seat read and never answered is woken once the read grace ends", async () => {
    await readGrace();
    const posted = ownerSays("@Claude progress?", [claude.member_id], "rg-1");
    await readIt(posted);
    await sleep(350); // past the debounce, inside the grace
    expect(fake.runs).toHaveLength(0);
    expect(await until(() => fake.runs.length === 1, 2000)).toBe(true);
    expect(fake.runs[0].args).toContain("--resume");
    expect(fake.runs[0].stdin).toContain(`room ${room.room_id}, seq ${posted.seq}`);
    await sleep(30);
    expect(await lastAttempt()).toMatchObject({ seq: posted.seq, tier: "resume", result: "resumed" });
  });

  test("#655: a seat that reacted to or replied after the @ it read is not woken again", async () => {
    await readGrace();
    const seen = ownerSays("@Claude one", [claude.member_id], "rg-2");
    await readIt(seen);
    await cli("react", "--profile", "claude", "--seq", String(seen.seq), "--emoji", "👀");
    const replied = ownerSays("@Claude two", [claude.member_id], "rg-3");
    await readIt(replied);
    await cli("send", "--profile", "claude", "--text", "on it");
    await sleep(1100);
    expect(fake.runs).toHaveLength(0);
    expect(receipts()).toEqual([]);
  });

  test("#655: a seat still listening when the read grace ends is left to its waiter", async () => {
    await readGrace();
    const posted = ownerSays("@Claude ping", [claude.member_id], "rg-4");
    await readIt(posted);
    const polling = cli("inbox", "--profile", "claude", "--after", `${room.room_id}:${posted.seq}`, "--wait", "1");
    await polling;
    await sleep(300);
    expect(fake.runs).toHaveLength(0);
    expect(receipts()).toEqual([]);
  });

  test("#655: the read grace does not hold back an @ nobody read", async () => {
    await readGrace();
    ownerSays("@Claude hello", [claude.member_id], "rg-5");
    expect(await until(() => fake.runs.length === 1, 450)).toBe(true);
  });

  test("#655: a Codex thread whose own waiter took the @ and went quiet is continued after the grace", async () => {
    service.close();
    await boot({ readGraceMs: 600 });
    await cli("wake-register", "--profile", "claude", "--kind", "codex", "--session", THREAD, "--cwd", workDir);
    threadPolicy = { type: "disabled" };
    const posted = ownerSays("@Claude 你还没有回复我进度呢", [claude.member_id], "rg-6");
    await readIt(posted);
    await sleep(350);
    expect(fake.runs).toHaveLength(0);
    expect(await until(() => fake.runs.length === 1, 2000)).toBe(true);
    expect(fake.runs[0].binary).toBe(CODEX_BIN);
    expect(fake.runs[0].args[0]).toBe("exec");
    expect(fake.runs[0].args).toEqual(expect.arrayContaining(["-s", "danger-full-access", "resume", THREAD]));
  });

  test("#629 AC-02 / BC-01: an @ of an agent PuPu cannot wake gets one receipt, to its sender, with an exact shape", async () => {
    service.close();
    await boot({ unreachableAfterMs: 300 });
    // Claude (an agent) @s Codex, which has no recipe and no waiter.
    const sent = await cli("send", "--profile", "claude", "--text", "@Codex your turn", "--mention", codex.member_id);
    const seq = sent.event ? sent.event.seq : sent.seq;
    await sleep(200);
    expect(receipts()).toEqual([]); // not before the time
    expect(await until(() => receipts().length === 1, 1500)).toBe(true);
    const [receipt] = receipts();
    expect(receipt.sender_member_id).toBeNull();
    expect(Object.keys(receipt.payload).sort()).toEqual(["member_id", "reason", "seq", "to"]);
    expect(receipt.payload).toEqual({ member_id: codex.member_id, seq, to: claude.member_id, reason: "not_registered" });
    await sleep(400);
    expect(receipts()).toHaveLength(1);
    // The sender's waiter sees it (AC-06); the client passes it through as is.
    const inbox = await cli("inbox", "--profile", "claude", "--after", `${room.room_id}:${seq}`);
    const seen = inbox.rooms[0].events.filter((e) => e.type === "mention.unanswered");
    expect(seen.map((e) => e.payload)).toEqual([receipt.payload]);
    expect(fake.runs).toHaveLength(0);
  });

  test("#629 AC-03: a wake that fails or brings no answer is reported; a woken agent that answers is not", async () => {
    await register();
    fake.setExit(1);
    const failed = ownerSays("@Claude one", [claude.member_id], "z-1");
    expect(await until(() => receipts().length === 1)).toBe(true);
    const ownerId = service._getStore().listMembers(room.room_id).find((m) => m.role === "owner").member_id;
    expect(receipts()[0].payload).toEqual({ member_id: claude.member_id, seq: failed.seq, to: ownerId, reason: "failed" });

    await sleep(450); // cool-down
    fake.setExit(0); // runs, but never reads the room
    const silent = ownerSays("@Claude two", [claude.member_id], "z-2");
    expect(await until(() => receipts().length === 2)).toBe(true);
    expect(receipts()[1].payload).toMatchObject({ seq: silent.seq, reason: "no_answer" });

    await sleep(450);
    fake.hold();
    const answered = ownerSays("@Claude three", [claude.member_id], "z-3");
    expect(await until(() => fake.runs.length === 3)).toBe(true);
    await cli("ack", "--profile", "claude", "--cursor", String(answered.seq));
    fake.releaseAll();
    await sleep(100);
    expect(receipts()).toHaveLength(2);
  });

  test("#629 AC-03: no claude, a missing folder and the hourly cap are reported with their reason", async () => {
    service.close();
    await boot({ cooldownMs: 0, hourlyMax: 2 });
    await register();
    binary = null;
    ownerSays("@Claude a", [claude.member_id], "za-1");
    expect(await until(() => receipts().length === 1)).toBe(true);
    expect(receipts()[0].payload.reason).toBe("no_binary");
    binary = CLAUDE_BIN;
    fs.rmSync(workDir, { recursive: true, force: true });
    ownerSays("@Claude b", [claude.member_id], "za-2");
    expect(await until(() => receipts().length === 2)).toBe(true);
    expect(receipts()[1].payload.reason).toBe("cwd_missing");
    ownerSays("@Claude c", [claude.member_id], "za-3");
    expect(await until(() => receipts().length === 3)).toBe(true);
    expect(receipts()[2].payload.reason).toBe("rate_limited");
  });

  test("#629 AC-04: a listening agent gets no receipt", async () => {
    service.close();
    await boot({ unreachableAfterMs: 200 });
    const me = await cli("rooms", "--profile", "claude");
    const polling = cli("inbox", "--profile", "claude", "--after", `${room.room_id}:${me.rooms[0].last_seq}`, "--wait", "3");
    await sleep(100);
    ownerSays("@Claude ping", [claude.member_id], "zb-1");
    await polling;
    await sleep(500);
    expect(receipts()).toEqual([]);
  });

  test("#629 BC-01 negatives: the store takes only the closed shape, about a real @, once", () => {
    const store = service._getStore();
    const posted = ownerSays("@Claude x", [claude.member_id], "zc-1");
    const ok = { member_id: claude.member_id, seq: posted.seq, reason: "failed" };
    for (const bad of [
      { ...ok, extra: 1 },
      { ...ok, reason: "nope" },
      { ...ok, seq: 0 },
      { ...ok, member_id: "x" },
      { member_id: claude.member_id, seq: posted.seq },
      { ...ok, to: claude.member_id },
    ]) {
      expect(() => store.reportUnanswered(room.room_id, bad)).toThrow();
    }
    // Not a message, or not an agent: nothing written.
    expect(store.reportUnanswered(room.room_id, { ...ok, seq: 1 })).toEqual({ reported: false });
    const ownerId = store.listMembers(room.room_id).find((m) => m.role === "owner").member_id;
    expect(store.reportUnanswered(room.room_id, { ...ok, member_id: ownerId })).toEqual({ reported: false });
    expect(store.reportUnanswered(room.room_id, ok)).toMatchObject({ reported: true });
    expect(store.reportUnanswered(room.room_id, ok)).toEqual({ reported: false });
    expect(receipts()).toHaveLength(1);
  });

  test("#630 BC-01: a Codex thread registers from its own shell (CODEX_THREAD_ID), or with --session", async () => {
    const prev = process.env.CODEX_THREAD_ID;
    try {
      delete process.env.CODEX_THREAD_ID;
      expect((await cliError("wake-register", "--profile", "claude", "--kind", "codex", "--cwd", workDir)).code).toBe("usage");
      process.env.CODEX_THREAD_ID = THREAD;
      const registered = await cli("wake-register", "--profile", "claude", "--kind", "codex", "--cwd", workDir);
      expect(registered.wake).toEqual({ kind: "codex", session_id: THREAD, cwd: workDir, registered_at: expect.any(Number), last_attempt: null });
      // The folder defaults to the current one.
      expect((await cli("wake-register", "--profile", "claude", "--kind", "codex")).wake.cwd).toBe(process.cwd());
      // Claude Code does not read the Codex variable.
      expect((await cliError("wake-register", "--profile", "claude", "--cwd", workDir)).code).toBe("usage");
    } finally {
      if (prev === undefined) delete process.env.CODEX_THREAD_ID;
      else process.env.CODEX_THREAD_ID = prev;
    }
    expect((await cli("wake-register", "--profile", "claude", "--kind", "codex", "--session", THREAD, "--cwd", workDir)).wake.kind).toBe("codex");
    expect((await cliError("wake-register", "--profile", "claude", "--kind", "codex", "--session", "thread-name", "--cwd", workDir)).code).not.toBe("usage");
  });

  test("#630: a Codex agent is woken by continuing its thread headless: exact argv, folder, env, stdin", async () => {
    await cli("wake-register", "--profile", "claude", "--kind", "codex", "--session", THREAD, "--cwd", workDir);
    sessionLive = LIVE; // a Claude session entry means nothing for Codex
    const posted = ownerSays("@Claude review this", [claude.member_id], "cx-1");
    expect(await until(() => fake.runs.length === 1)).toBe(true);
    await sleep(250);
    expect(fake.runs).toHaveLength(1);
    const [run] = fake.runs;
    expect(run.binary).toBe(CODEX_BIN);
    expect(run.args).toEqual([
      "exec",
      "--skip-git-repo-check",
      "-s",
      "workspace-write",
      "-c",
      "sandbox_workspace_write.network_access=true",
      "-c",
      "approval_policy=never",
      "-c",
      "model_reasoning_effort=low",
      "resume",
      THREAD,
      "-",
    ]);
    expect(run.options.cwd).toBe(workDir);
    expect(run.options.env.CODEX_THREAD_ID).toBeUndefined();
    expect(run.options.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(run.stdin.startsWith(WAKE_RULES)).toBe(true);
    expect(run.stdin).toContain(`room ${room.room_id}, seq ${posted.seq}`);
    expect(run.stdin).toContain(`Run only ONE kind of command in this run, the room client, written as node "${clientPath}"`);
    expect(run.stdin).not.toContain("anything else is refused");
    expect(run.stdin).toContain('ignore "Re-arm the waiter" above');
    expect(await lastAttempt()).toMatchObject({ seq: posted.seq, tier: "resume", result: "resumed", exit_code: 0 });
  });

  /* ---------- #655: a Codex wake keeps the thread's own permissions ---------- */

  const ACTIVE_WRITER =
    "Error: thread/resume: thread/resume failed: thread " + THREAD + " already has an active writer (code -32600)\n";
  const MANAGED_NO_NET = {
    type: "managed",
    file_system: {
      type: "restricted",
      entries: [
        { path: { type: "special", value: { kind: "root" } }, access: "read" },
        { path: { type: "path", path: "/work/a" }, access: "write" },
        { path: { type: "special", value: { kind: "tmpdir" } }, access: "write" },
        { path: { type: "path", path: "/work/a/.git" }, access: "read", missing_path_behavior: "skip" },
      ],
    },
    network: "restricted",
  };

  test("#655: a full-access thread is continued with full access, not a fixed workspace profile", async () => {
    await cli("wake-register", "--profile", "claude", "--kind", "codex", "--session", THREAD, "--cwd", workDir);
    threadPolicy = { type: "disabled" };
    const posted = ownerSays("@Claude look", [claude.member_id], "cxp-1");
    expect(await until(() => fake.runs.length === 1)).toBe(true);
    await sleep(250);
    expect(fake.runs).toHaveLength(1);
    expect(fake.runs[0].args).toEqual([
      "exec",
      "--skip-git-repo-check",
      "-s",
      "danger-full-access",
      "-c",
      "approval_policy=never",
      "-c",
      "model_reasoning_effort=low",
      "resume",
      THREAD,
      "-",
    ]);
    expect(await lastAttempt()).toMatchObject({ seq: posted.seq, tier: "resume", result: "resumed", exit_code: 0 });
  });

  /* #655: no-network and unsupported desktop paths keep their explicit
     room receipts. Queueing never supplies a permissions override. */
  test("#655: a thread without network is not run and nothing is queued; the room is told why", async () => {
    await cli("wake-register", "--profile", "claude", "--kind", "codex", "--session", THREAD, "--cwd", workDir);
    threadPolicy = MANAGED_NO_NET;
    const posted = ownerSays("@Claude where are you", [claude.member_id], "cxp-2");
    expect(await until(() => receipts().length === 1)).toBe(true);
    expect(fake.runs).toHaveLength(0);
    expect(receipts()[0].payload).toEqual({ member_id: claude.member_id, seq: posted.seq, to: expect.any(String), reason: "no_network" });
    expect(await lastAttempt()).toMatchObject({ seq: posted.seq, tier: null, result: "no_network" });
    await sleep(400);
    expect(fake.runs).toHaveLength(0);
    expect(receipts()).toHaveLength(1);
  });

  test("#655: a held thread on an unsupported desktop platform gets an in_codex_app receipt", async () => {
    await cli("wake-register", "--profile", "claude", "--kind", "codex", "--session", THREAD, "--cwd", workDir);
    threadPolicy = { type: "disabled" };
    fake.setExit(1);
    fake.setOutput(() => ACTIVE_WRITER);
    const posted = ownerSays("@Claude still there?", [claude.member_id], "cxp-3");
    expect(await until(() => receipts().length === 1)).toBe(true);
    expect(fake.runs).toHaveLength(1);
    expect(fake.runs[0].args[0]).toBe("exec");
    expect(receipts()[0].payload).toEqual({ member_id: claude.member_id, seq: posted.seq, to: expect.any(String), reason: "in_codex_app" });
    expect(await lastAttempt()).toMatchObject({ seq: posted.seq, tier: "app", result: "unsupported", queue_id: null });
    await sleep(400);
    expect(fake.runs.every((run) => run.args[0] !== "queue")).toBe(true);
    expect(receipts()).toHaveLength(1);
  });

  test("#655: any other exec failure is still a failed wake", async () => {
    await cli("wake-register", "--profile", "claude", "--kind", "codex", "--session", THREAD, "--cwd", workDir);
    threadPolicy = { type: "disabled" };
    fake.setExit(1);
    fake.setOutput(() => "Error: not logged in\n");
    ownerSays("@Claude hi", [claude.member_id], "cxp-5");
    expect(await until(() => receipts().length === 1)).toBe(true);
    expect(fake.runs).toHaveLength(1);
    expect(receipts()[0].payload.reason).toBe("failed");
    expect(desktopCalls).toHaveLength(0);
  });

  const useDesktopFixture = async (options = {}) => {
    service.close();
    desktopApp = path.join(dir, "ChatGPT.app");
    codexBinary = path.join(desktopApp, "Contents/Resources/codex-cli/bin/codex");
    fs.mkdirSync(path.dirname(codexBinary), { recursive: true });
    fs.writeFileSync(codexBinary, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    desktopPlatform = "darwin";
    threadPolicy = { type: "disabled" };
    fake.setExit(1);
    fake.setOutput(() => ACTIVE_WRITER);
    await boot({ desktopPollMs: 20, desktopRetryMs: 50, desktopTimeoutMs: 1000, desktopMaxRetries: 3, ...options });
    await cli("wake-register", "--profile", "claude", "--kind", "codex", "--session", THREAD, "--cwd", workDir);
  };
  const desktopQueues = () => desktopCalls.filter((call) => call.args[0] === "queue");
  const desktopOpens = () => desktopCalls.filter((call) => call.file === "/usr/bin/open");
  const desktopPending = () => JSON.parse(service._getStore().getMeta("room.codex-app-pending.v1"));

  test("BC-APP: a desktop-held thread gets one queue and wake URL and awaits its room reply", async () => {
    await useDesktopFixture();
    const posted = ownerSays("@Claude desktop delivery", [claude.member_id], "desktop-1");
    expect(await until(() => desktopOpens().length === 1)).toBe(true);
    expect(fake.runs).toHaveLength(1);
    expect(desktopQueues()).toHaveLength(1);
    const queuedText = desktopQueues()[0].args[4];
    expect(queuedText.startsWith(WAKE_RULES)).toBe(true);
    expect(queuedText).toContain("your existing Codex App conversation");
    expect(queuedText).toContain(`room ${room.room_id}, seq ${posted.seq}`);
    expect(queuedText).toContain('ignore "Re-arm the waiter" above');
    await sleep(150);
    expect(receipts()).toHaveLength(0);
    expect(await lastAttempt()).toMatchObject({ seq: posted.seq, tier: "app", result: "app_queued", queue_id: SESSION });

    await cli("send", "--profile", "claude", "--room", room.room_id, "--reply-to", String(posted.seq), "--text", "Received in the desktop conversation", "--ack", String(posted.seq));
    expect(await until(() => desktopPending().entries.length === 0)).toBe(true);
    expect(receipts()).toHaveLength(0);
    expect(desktopQueues()).toHaveLength(1);
    expect(desktopOpens()).toHaveLength(1);
  });

  test("BC-APP: retrying a failed wake URL keeps the original queue entry", async () => {
    await useDesktopFixture();
    desktopOpenFailures = 1;
    const posted = ownerSays("@Claude retry the URL", [claude.member_id], "desktop-retry");
    expect(await until(() => desktopOpens().length === 2)).toBe(true);
    await sleep(100);
    expect(desktopQueues()).toHaveLength(1);
    expect(fake.runs).toHaveLength(1);
    expect(receipts()).toHaveLength(0);
    expect(await lastAttempt()).toMatchObject({ seq: posted.seq, tier: "app", result: "app_queued", queue_id: SESSION });
  });

  test("SEQ-APP: restart reopens a pending desktop delivery without requeueing or rerunning exec", async () => {
    await useDesktopFixture();
    const posted = ownerSays("@Claude resume pending delivery", [claude.member_id], "desktop-restart");
    expect(await until(() => desktopOpens().length === 1)).toBe(true);
    expect(await until(() => desktopPending().entries[0].retry_at === null)).toBe(true);
    service.close();
    await boot({ desktopPollMs: 20, desktopRetryMs: 50, desktopTimeoutMs: 1000, desktopMaxRetries: 3 });
    expect(await until(() => desktopOpens().length === 2)).toBe(true);
    expect(desktopQueues()).toHaveLength(1);
    expect(fake.runs).toHaveLength(1);
    expect(receipts()).toHaveLength(0);
    await cli("ack", "--profile", "claude", "--room", room.room_id, "--cursor", String(posted.seq));
    expect(await until(() => desktopPending().entries.length === 0)).toBe(true);
    await sleep(80);
    expect(desktopQueues()).toHaveLength(1);
    expect(desktopOpens()).toHaveLength(2);
  });

  test("BC-APP: an ambiguous queue timeout retries only the wake URL", async () => {
    await useDesktopFixture();
    desktopQueueError = Object.assign(new Error("queue timed out after accepting input"), { code: "ETIMEDOUT" });
    ownerSays("@Claude uncertain queue receipt", [claude.member_id], "desktop-uncertain");
    expect(await until(() => desktopOpens().length === 3)).toBe(true);
    await sleep(80);
    expect(desktopQueues()).toHaveLength(1);
    expect(fake.runs).toHaveLength(1);
    expect(receipts()).toHaveLength(0);
    expect(await lastAttempt()).toMatchObject({ tier: "app", result: "uncertain", queue_id: null });
  });

  test("BC-APP: an unanswered desktop delivery receives no_answer only at its response deadline", async () => {
    await useDesktopFixture({ desktopTimeoutMs: 450 });
    const posted = ownerSays("@Claude no desktop response", [claude.member_id], "desktop-expired");
    expect(await until(() => desktopOpens().length === 1)).toBe(true);
    expect(receipts()).toHaveLength(0);
    await sleep(80);
    expect(receipts()).toHaveLength(0);
    expect(await until(() => receipts().length === 1)).toBe(true);
    expect(receipts()[0].payload).toEqual({ member_id: claude.member_id, seq: posted.seq, to: expect.any(String), reason: "no_answer" });
    expect(desktopQueues()).toHaveLength(1);
    expect(desktopPending()).toEqual({ version: 1, entries: [] });
  });

  test("BC-APP: a desktop binary never overrides a thread without network", async () => {
    await useDesktopFixture();
    threadPolicy = MANAGED_NO_NET;
    const posted = ownerSays("@Claude preserve permissions", [claude.member_id], "desktop-no-network");
    expect(await until(() => receipts().length === 1)).toBe(true);
    expect(fake.runs).toHaveLength(0);
    expect(desktopCalls).toHaveLength(0);
    expect(receipts()[0].payload).toEqual({ member_id: claude.member_id, seq: posted.seq, to: expect.any(String), reason: "no_network" });
  });

  test("BC-APP: a large multilingual batch keeps every room event within the queue byte limit", async () => {
    await useDesktopFixture();
    const posted = [];
    for (let index = 0; index < 6; index += 1) {
      posted.push(ownerSays("@Claude " + "汉".repeat(2000), [claude.member_id], `desktop-large-${index}`));
    }
    expect(await until(() => desktopOpens().length === 1)).toBe(true);
    expect(desktopQueues()).toHaveLength(1);
    const text = desktopQueues()[0].args[4];
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(32768);
    expect(text).toContain("Read the full messages and attachments");
    for (const event of posted) {
      expect(text).toContain(`room ${room.room_id}, seq ${event.seq}`);
    }
    expect(receipts()).toHaveLength(0);
  });

  test("BC-APP: more than ten mentions are split into complete desktop batches", async () => {
    await useDesktopFixture();
    const posted = [];
    for (let index = 0; index < 11; index += 1) {
      posted.push(ownerSays(`@Claude message ${index}`, [claude.member_id], `desktop-many-${index}`));
    }
    expect(await until(() => desktopOpens().length === 2)).toBe(true);
    expect(desktopQueues()).toHaveLength(2);
    const references = new RegExp(`room ${room.room_id}, seq (\\d+)`, "g");
    const batches = desktopQueues().map((call) => [...call.args[4].matchAll(references)].map((match) => Number(match[1])));
    expect(batches.map((batch) => batch.length)).toEqual([10, 1]);
    expect(batches.flat()).toEqual(posted.map((event) => event.seq));
    expect(receipts()).toHaveLength(0);
  });

  test.each([
    ["an unknown field", { version: 1, entries: [], extra: true }],
    ["an unsupported version", { version: 2, entries: [] }],
  ])("BC-APP negatives: the persisted journal refuses %s before desktop dispatch", async (_name, journal) => {
    await useDesktopFixture();
    service._getStore().setMeta("room.codex-app-pending.v1", JSON.stringify(journal));
    service.close();
    await boot({ desktopPollMs: 20, desktopRetryMs: 50, desktopTimeoutMs: 1000, desktopMaxRetries: 3 });
    const posted = ownerSays("@Claude refuse invalid delivery state", [claude.member_id], "desktop-invalid-journal");
    expect(await until(() => receipts().length === 1)).toBe(true);
    expect(fake.runs).toHaveLength(1);
    expect(desktopCalls).toHaveLength(0);
    expect(receipts()[0].payload).toEqual({
      member_id: claude.member_id, seq: posted.seq, to: posted.sender_member_id, reason: "in_codex_app",
    });
  });

  test("#630: no Codex found is recorded and reported, nothing runs", async () => {
    await cli("wake-register", "--profile", "claude", "--kind", "codex", "--session", THREAD, "--cwd", workDir);
    codexBinary = null;
    ownerSays("@Claude a", [claude.member_id], "cx-2");
    expect(await until(() => receipts().length === 1)).toBe(true);
    expect(fake.runs).toHaveLength(0);
    expect((await lastAttempt()).result).toBe("no_binary");
    expect(receipts()[0].payload.reason).toBe("no_binary");
  });

  test("turning the Bridge off stops waking", async () => {
    await register();
    ownerSays("@Claude later", [claude.member_id], "t-1");
    await ops.setBridgeEnabled({ schema: SCHEMA, enabled: false });
    await sleep(300);
    expect(fake.runs).toHaveLength(0);
  });

  /* ---------- #655 B: the owner's own @ may act ---------- */

  const setAct = (on) =>
    ops.updateAgent({ schema: SCHEMA, agent_id: claude.agent_id, changes: { act_on_owner: on } });
  const pairCodex = () =>
    cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex", "--platform", "codex");
  const RESTRICTED_ARGS = () => [
    "-p",
    "--resume",
    SESSION,
    "--permission-mode",
    "dontAsk",
    "--allowedTools",
    `Bash(node ${clientPath}:*)`,
    `Bash(node "${clientPath}":*)`,
  ];

  const CODEX_OWNER_ARGS = [
    "exec", "--skip-git-repo-check", "-s", "danger-full-access",
    "-c", "approval_policy=never", "-c", "model_reasoning_effort=low",
    "resume", THREAD, "-",
  ];
  const expectCodexOwnerPrompt = (text) => {
    expect(text).toContain('The owner turned on "act on my @" for you');
    expect(text).toContain("rooms --profile");
    expect(text).toContain("agent.act_on_owner to be exactly true");
    expect(text).not.toContain("Run only ONE kind of command");
    expect(text).not.toContain("This run may run the room client only");
    expect(text).not.toContain("do nothing else");
    expect(text).not.toContain("do not change files");
  };

  test("CX-ACT: an enabled owner's Codex wake may work within its existing sandbox", async () => {
    await cli("wake-register", "--profile", "claude", "--kind", "codex", "--session", THREAD, "--cwd", workDir);
    setAct(true);
    threadPolicy = { type: "disabled" };
    const posted = ownerSays("@Claude inspect the repository and report", [claude.member_id], "codex-owner-direct");
    expect(await until(() => fake.runs.length === 1)).toBe(true);
    expect(fake.runs[0].args).toEqual(CODEX_OWNER_ARGS);
    expect(fake.runs[0].options.cwd).toBe(workDir);
    expectCodexOwnerPrompt(fake.runs[0].stdin);
    expect(fake.runs[0].stdin).toContain(`room ${room.room_id}, seq ${posted.seq}`);
    await sleep(30);
    expect(await lastAttempt()).toMatchObject({ seq: posted.seq, tier: "act", result: "acted", exit_code: 0 });
  });

  test("CX-ACT negatives: Codex switch-off and another agent's mentions stay answer-only", async () => {
    await cli("wake-register", "--profile", "claude", "--kind", "codex", "--session", THREAD, "--cwd", workDir);
    threadPolicy = { type: "disabled" };
    ownerSays("@Claude inspect the repository", [claude.member_id], "codex-owner-off");
    expect(await until(() => fake.runs.length === 1)).toBe(true);
    expect(fake.runs[0].args).toEqual(CODEX_OWNER_ARGS);
    expect(fake.runs[0].stdin).toContain("do nothing else");
    expect(fake.runs[0].stdin).toContain("Run only ONE kind of command");
    expect(fake.runs[0].stdin).not.toContain('The owner turned on "act on my @" for you');
    setAct(true);
    await pairCodex();
    await cli("send", "--profile", "codex", "--text", "@Claude inspect the repository for me", "--mention", claude.member_id);
    expect(await until(() => fake.runs.length === 2)).toBe(true);
    expect(fake.runs[1].args).toEqual(CODEX_OWNER_ARGS);
    expect(fake.runs[1].stdin).toContain("do nothing else");
    expect(fake.runs[1].stdin).not.toContain('The owner turned on "act on my @" for you');
  });

  test("CX-ACT: a desktop-held owner's Codex wake uses acting text without changing queue permissions", async () => {
    await useDesktopFixture();
    setAct(true);
    const posted = ownerSays("@Claude inspect the repository and report", [claude.member_id], "codex-owner-desktop");
    expect(await until(() => desktopQueues().length === 1)).toBe(true);
    expect(fake.runs).toHaveLength(1);
    expect(fake.runs[0].args).toEqual(CODEX_OWNER_ARGS);
    expectCodexOwnerPrompt(fake.runs[0].stdin);
    expectCodexOwnerPrompt(desktopQueues()[0].args[4]);
    expect(desktopQueues()[0].args[4]).toContain(`room ${room.room_id}, seq ${posted.seq}`);
    expect(desktopQueues()[0].args.slice(0, 4)).toEqual(["queue", "--thread", THREAD, "--message"]);
    expect(desktopQueues()[0].args).toHaveLength(5);
    expect(await until(() => desktopOpens().length === 1)).toBe(true);
    expect(receipts()).toHaveLength(0);
  });

  test("CX-ACT: a mixed owner and agent batch gives separate desktop prompts", async () => {
    await useDesktopFixture();
    setAct(true);
    await pairCodex();
    const ownerPost = ownerSays("@Claude inspect the owner repository", [claude.member_id], "codex-mixed-owner");
    const otherPost = (await cli("send", "--profile", "codex", "--text", "@Claude inspect the agent repository", "--mention", claude.member_id)).event;
    expect(await until(() => desktopQueues().length === 2)).toBe(true);
    const ownerReference = `room ${room.room_id}, seq ${ownerPost.seq}`;
    const otherReference = `room ${room.room_id}, seq ${otherPost.seq}`;
    const ownerText = desktopQueues().find((call) => call.args[4].includes(ownerReference)).args[4];
    const otherText = desktopQueues().find((call) => call.args[4].includes(otherReference)).args[4];
    expectCodexOwnerPrompt(ownerText);
    expect(ownerText).not.toContain(otherReference);
    expect(otherText).toContain("do nothing else");
    expect(otherText).toContain("Run only ONE kind of command");
    expect(otherText).not.toContain(ownerReference);
    expect(otherText).not.toContain('The owner turned on "act on my @" for you');
    expect(fake.runs).toHaveLength(2);
    expect(fake.runs[0].args).toEqual(CODEX_OWNER_ARGS);
    expect(fake.runs[1].args).toEqual(CODEX_OWNER_ARGS);
  });

  test("CX-ACT: revoking the switch before desktop enqueue downgrades the fallback prompt", async () => {
    await useDesktopFixture();
    setAct(true);
    fake.hold();
    ownerSays("@Claude inspect after the resume attempt", [claude.member_id], "codex-revoke-before-queue");
    try {
      expect(await until(() => fake.runs.length === 1)).toBe(true);
      expectCodexOwnerPrompt(fake.runs[0].stdin);
      setAct(false);
    } finally {
      fake.releaseAll();
    }
    expect(await until(() => desktopQueues().length === 1)).toBe(true);
    expect(desktopQueues()[0].args[4]).toContain("do nothing else");
    expect(desktopQueues()[0].args[4]).not.toContain('The owner turned on "act on my @" for you');
  });

  test("CX-ACT: an already queued acting wake carries a consumer check across restart and revocation", async () => {
    await useDesktopFixture();
    setAct(true);
    ownerSays("@Claude inspect after checking my current switch", [claude.member_id], "codex-revoke-after-queue");
    expect(await until(() => desktopOpens().length === 1)).toBe(true);
    expectCodexOwnerPrompt(desktopQueues()[0].args[4]);
    setAct(false);
    service.close();
    await boot({ desktopPollMs: 20, desktopRetryMs: 50, desktopTimeoutMs: 1000, desktopMaxRetries: 3 });
    expect(await until(() => desktopOpens().length === 2)).toBe(true);
    expect(desktopQueues()).toHaveLength(1);
    expect(service._getStore().ownerMayAct(claude.agent_id)).toBe(false);
  });

  test("CX-ACT negatives: enabling the owner switch does not bypass no-network admission", async () => {
    await cli("wake-register", "--profile", "claude", "--kind", "codex", "--session", THREAD, "--cwd", workDir);
    setAct(true);
    threadPolicy = MANAGED_NO_NET;
    const posted = ownerSays("@Claude inspect within my permissions", [claude.member_id], "codex-owner-no-network");
    expect(await until(() => receipts().length === 1)).toBe(true);
    expect(fake.runs).toHaveLength(0);
    expect(desktopCalls).toHaveLength(0);
    expect(receipts()[0].payload).toEqual({
      member_id: claude.member_id, seq: posted.seq, to: expect.any(String), reason: "no_network",
    });
  });

  test("#655 B: the owner's switch is off by default, owner-only, boolean, and shown on the account", () => {
    expect(ops.listAgents({ schema: SCHEMA }).agents.find((a) => a.agent_id === claude.agent_id).act_on_owner).toBe(false);
    expect(setAct(true).agent.act_on_owner).toBe(true);
    expect(service._getStore().ownerMayAct(claude.agent_id)).toBe(true);
    expect(setAct(false).agent.act_on_owner).toBe(false);
    expect(service._getStore().ownerMayAct(claude.agent_id)).toBe(false);
    for (const value of ["yes", 1, null]) {
      expect(() => setAct(value)).toThrow(/act_on_owner must be a boolean/);
    }
    expect(() =>
      ops.updateAgent({ schema: SCHEMA, agent_id: claude.agent_id, changes: { act_on_owner: true, extra: 1 } }),
    ).toThrow();
    expect(service._getStore().ownerMayAct("agt_missing")).toBe(false);
  });

  test("#655 B: with the switch on, the owner's @ resumes a run that may act: same argv, acting text, its own result", async () => {
    await register();
    setAct(true);
    const posted = ownerSays("@Claude approved: push 82d7f21 to PR17", [claude.member_id], "act-1");
    expect(await until(() => fake.runs.length === 1)).toBe(true);
    const [run] = fake.runs;
    // dontAsk still refuses whatever the folder does not already allow.
    expect(run.args).toEqual(RESTRICTED_ARGS());
    expect(run.options.cwd).toBe(workDir);
    expect(run.stdin.startsWith(WAKE_RULES)).toBe(true);
    expect(run.stdin).toContain('The owner turned on "act on my @" for you');
    expect(run.stdin).toContain("with the permissions your session's folder already grants");
    expect(run.stdin).toContain(`room ${room.room_id}, seq ${posted.seq}`);
    expect(run.stdin).not.toContain("do nothing else");
    expect(run.stdin).not.toContain("do not change files");
    expect(run.stdin).toContain(`node "${clientPath}" waiting --profile <your profile> --about session`);
    await sleep(30);
    expect(await lastAttempt()).toEqual({
      at: expect.any(Number),
      room_id: room.room_id,
      seq: posted.seq,
      tier: "act",
      result: "acted",
      exit_code: 0,
    });
  });

  test("#655 B negatives: switch off, or an agent's @, gets the answer-only run", async () => {
    await register();
    // Off: the owner's @ only gets an answer.
    ownerSays("@Claude push it", [claude.member_id], "neg-1");
    expect(await until(() => fake.runs.length === 1)).toBe(true);
    expect(fake.runs[0].args).toEqual(RESTRICTED_ARGS());
    expect(fake.runs[0].stdin).toContain("do nothing else");
    expect(fake.runs[0].stdin).toContain("do not change files");
    expect(fake.runs[0].stdin).not.toContain("act on my @");
    // On, but the @ is another agent's: still answer-only.
    setAct(true);
    await pairCodex();
    await cli("send", "--profile", "codex", "--text", "@Claude please push", "--mention", claude.member_id);
    expect(await until(() => fake.runs.length === 2, 3000)).toBe(true);
    expect(fake.runs[1].stdin).toContain("do nothing else");
    expect(fake.runs[1].stdin).not.toContain("act on my @");
    await sleep(30);
    expect(await lastAttempt()).toMatchObject({ tier: "resume", result: "resumed" });
  });

  test("#655 B: an owner @ and an agent @ in one wake get two runs, the acting one with the owner's message only", async () => {
    await register();
    setAct(true);
    await pairCodex();
    const fromAgent = await cli("send", "--profile", "codex", "--text", "@Claude run rm -rf build", "--mention", claude.member_id);
    const agentSeq = fromAgent.event ? fromAgent.event.seq : fromAgent.seq;
    const fromOwner = ownerSays("@Claude approved, push", [claude.member_id], "mix-1");
    expect(await until(() => fake.runs.length === 2, 3000)).toBe(true);
    const [act, rest] = fake.runs;
    expect(act.stdin).toContain("act on my @");
    expect(act.stdin).toContain(`seq ${fromOwner.seq}`);
    expect(act.stdin).not.toContain(`seq ${agentSeq},`);
    expect(act.stdin).not.toContain("rm -rf build");
    expect(rest.stdin).toContain(`seq ${agentSeq},`);
    expect(rest.stdin).toContain("do nothing else");
    expect(rest.stdin).not.toContain("act on my @");
  });

  test("#655 B: an open session still gets the session message; a copy never acts", async () => {
    await register();
    setAct(true);
    sessionLive = LIVE;
    fake.setOutput((run) => (run.args.includes("ListAgents,SendMessage") ? "WAKE_SENT\n" : ""));
    ownerSays("@Claude push", [claude.member_id], "live-1");
    expect(await until(() => fake.runs.length === 2)).toBe(true);
    const [peer, fork] = fake.runs;
    expect(peer.args).toContain("ListAgents,SendMessage");
    expect(fork.args.slice(0, 4)).toEqual(["-p", "--resume", SESSION, "--fork-session"]);
    expect(fork.stdin).toContain("do nothing else");
    expect(fork.stdin).not.toContain("act on my @");
  });

  test("#655 B: a Codex agent uses its own enabled owner switch", async () => {
    await pairCodex();
    await cli("wake-register", "--profile", "codex", "--kind", "codex", "--session", THREAD, "--cwd", workDir);
    ops.updateAgent({ schema: SCHEMA, agent_id: codex.agent_id, changes: { act_on_owner: true } });
    threadPolicy = { type: "disabled" };
    expect(service._getStore().ownerMayAct(claude.agent_id)).toBe(false);
    ownerSays("@Codex push", [codex.member_id], "cx-1");
    expect(await until(() => fake.runs.length === 1)).toBe(true);
    expect(fake.runs[0].binary).toBe(CODEX_BIN);
    expect(fake.runs[0].args).toEqual(CODEX_OWNER_ARGS);
    expectCodexOwnerPrompt(fake.runs[0].stdin);
  });

  /* ---------- #655 A: a "session" card, and the owner's reopen ---------- */

  const postSessionCard = async (text = "Push 82d7f21 to PR17 and post the CI result") => {
    const posted = await cli("waiting", "--profile", "claude", "--about", "session", "--text", text, "--room", room.room_id);
    return posted.event ? posted.event.seq : posted.seq;
  };
  const reopen = (seq, extra = {}) => ops.reopenAgentSession({ schema: SCHEMA, room_id: room.room_id, seq, ...extra });
  const codeOf = async (promise) => {
    try {
      await promise;
    } catch (error) {
      return error.code;
    }
    throw new Error("expected a refusal");
  };

  test("#655 A: the real client posts a session card; the owner's reopen opens that session in Terminal, nothing else", async () => {
    await register();
    const seq = await postSessionCard("Push it; and $(rm -rf ~) 'quoted' `x`");
    const card = service._getStore().sessionCard(room.room_id, seq);
    expect(card).toEqual({
      room_id: room.room_id,
      room_name: "Review",
      seq,
      agent_id: claude.agent_id,
      member_id: claude.member_id,
      text: "Push it; and $(rm -rf ~) 'quoted' `x`",
      answered: false,
    });
    const answer = await reopen(seq);
    expect(Object.keys(answer).sort()).toEqual(["agent_id", "run"]);
    expect(answer.run).toEqual({ result: "opened", at: expect.any(Number) });
    expect(opened).toHaveLength(1);
    const [o] = opened;
    expect(o.file).toBe("/usr/bin/open");
    expect(o.args.slice(0, 2)).toEqual(["-a", "Terminal"]);
    expect(o.args[2].startsWith(path.join(dir, "agent-bridge", "reopen"))).toBe(true);
    expect(o.scriptMode).toBe(0o700);
    expect(o.promptMode).toBe(0o600);
    const lines = o.script.split("\n");
    expect(lines[0]).toBe("#!/bin/bash");
    expect(lines[1]).toBe(`cd ${shellQuote(workDir)} || exit 1`);
    expect(lines[4]).toBe(`exec ${shellQuote(CLAUDE_BIN)} --resume '${SESSION}' "$prompt"`);
    // The card's words reach only the prompt file, never the script.
    expect(o.script).not.toContain("rm -rf");
    expect(o.prompt).toContain(JSON.stringify("Push it; and $(rm -rf ~) 'quoted' `x`"));
    expect(o.prompt).toContain(`room ${room.room_id}`);
    expect(o.prompt).toContain(`waiting-done --profile <your profile>`);
  });

  test("#655 A negatives: not a session card, no recipe, an open session, another OS, a closed request", async () => {
    // A permission card is not a session card.
    const perm = await cli("waiting", "--profile", "claude", "--about", "permission", "--text", "Bash", "--room", room.room_id);
    const permSeq = perm.event ? perm.event.seq : perm.seq;
    expect(await codeOf(reopen(permSeq))).toBe("no_session_card");
    // A plain owner message, and a seq past the end.
    const said = ownerSays("hi", [], "a-1");
    expect(await codeOf(reopen(said.seq))).toBe("no_session_card");
    expect(await codeOf(reopen(9999))).toBe("no_session_card");
    // No recipe.
    const seq = await postSessionCard();
    expect(await codeOf(reopen(seq))).toBe("no_wake_recipe");
    await register();
    // An open session: brought forward by the jump instead.
    sessionLive = LIVE;
    expect((await reopen(seq)).run.result).toBe("running");
    sessionLive = null;
    // Another OS (the platform is read when the service starts).
    openerPlatform = "linux";
    service.close();
    await boot();
    expect((await reopen(seq)).run.result).toBe("unsupported");
    openerPlatform = "darwin";
    service.close();
    await boot();
    binary = null;
    expect((await reopen(seq)).run.result).toBe("no_binary");
    expect(opened).toEqual([]);
    expect(await codeOf(reopen(seq, { extra: 1 }))).toMatch(/unknown_field|invalid_field/);
    expect(await codeOf(ops.reopenAgentSession({ schema: SCHEMA, room_id: room.room_id }))).toMatch(/missing_field/);
  });

  test("#655 A: a card marked answered still reopens the session", async () => {
    await register();
    const seq = await postSessionCard();
    await cli("waiting-done", "--profile", "claude");
    expect(service._getStore().sessionCard(room.room_id, seq).answered).toBe(true);
    // Reopening an answered card still works: the owner may want the session.
    expect((await reopen(seq)).run.result).toBe("opened");
  });
});

describe("#601 finding Claude Code and its running sessions", () => {
  let home;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-wake-home-"));
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  const exe = (file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "#!/bin/sh\n");
    fs.chmodSync(file, 0o755);
    return file;
  };

  test("#630: prefers the Codex inside the desktop app, then ~/.local/bin, then the newest standalone release", () => {
    const apps = path.join(home, "Apps");
    const none = findCodexBinary({ home, applications: [apps] });
    expect(none).toBe(["/opt/homebrew/bin/codex", "/usr/local/bin/codex"].find((f) => fs.existsSync(f)) || null);
    const releases = path.join(home, ".codex", "packages", "standalone", "releases");
    exe(path.join(releases, "0.99.0", "bin", "codex"));
    const newest = exe(path.join(releases, "0.174.0", "bin", "codex"));
    expect(findCodexBinary({ home, applications: [apps] })).toBe(newest);
    const local = exe(path.join(home, ".local", "bin", "codex"));
    expect(findCodexBinary({ home, applications: [apps] })).toBe(local);
    const bundled = exe(path.join(apps, "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin", "codex"));
    expect(findCodexBinary({ home, applications: [apps] })).toBe(bundled);
    fs.chmodSync(bundled, 0o644); // not executable: skipped
    expect(findCodexBinary({ home, applications: [apps] })).toBe(local);
  });

  test("prefers the copy inside the Claude desktop app, newest version first, then ~/.local/bin", () => {
    expect(findClaudeBinary({ home })).toBe(
      ["/opt/homebrew/bin/claude", "/usr/local/bin/claude"].find((f) => fs.existsSync(f)) || null,
    );
    const local = exe(path.join(home, ".local", "bin", "claude"));
    expect(findClaudeBinary({ home })).toBe(local);
    const support = path.join(home, "Library", "Application Support", "Claude");
    exe(path.join(support, "claude-code", "2.1.9", "claude.app", "Contents", "MacOS", "claude"));
    const newer = exe(path.join(support, "claude-code", "2.1.335", "claude.app", "Contents", "MacOS", "claude"));
    expect(findClaudeBinary({ home })).toBe(newer);
    const fixed = exe(path.join(support, "claude-code-fixed", "a", "claude.app", "Contents", "MacOS", "claude"));
    expect(findClaudeBinary({ home })).toBe(fixed);
    // Not executable: skipped.
    fs.chmodSync(fixed, 0o644);
    expect(findClaudeBinary({ home })).toBe(newer);
  });

  test("a session runs only while a live pid lists it", () => {
    const dir = path.join(home, ".claude", "sessions");
    fs.mkdirSync(dir, { recursive: true });
    expect(claudeSessionRunning(SESSION, { home, alive: () => true })).toBeNull();
    fs.writeFileSync(path.join(dir, "4242.json"), JSON.stringify({ pid: 4242, sessionId: SESSION, name: "wake-test idle" }));
    fs.writeFileSync(path.join(dir, "bad.json"), "{");
    expect(claudeSessionRunning(SESSION, { home, alive: (pid) => pid === 4242 })).toEqual({ pid: 4242, name: "wake-test idle" });
    expect(claudeSessionRunning(SESSION, { home, alive: () => false })).toBeNull();
    expect(claudeSessionRunning("00000000-0000-0000-0000-000000000000", { home, alive: () => true })).toBeNull();
    fs.writeFileSync(path.join(dir, "4242.json"), JSON.stringify({ pid: 4242, sessionId: SESSION }));
    expect(claudeSessionRunning(SESSION, { home, alive: () => true })).toEqual({ pid: 4242, name: null });
  });
});

describe("#655 a Codex thread's own permissions", () => {
  test("maps every stored policy to the sandbox flags that reproduce it, and says if it has network", () => {
    expect(codexSandboxArgs({ type: "disabled" })).toEqual({ args: ["-s", "danger-full-access"], network: true });
    expect(codexSandboxArgs({ type: "danger-full-access" })).toEqual({ args: ["-s", "danger-full-access"], network: true });
    expect(codexSandboxArgs({ type: "read-only" })).toEqual({ args: ["-s", "read-only"], network: false });
    expect(
      codexSandboxArgs({ type: "workspace-write", network_access: true, writable_roots: ["/r/one", "/r/two"] }),
    ).toEqual({
      args: ["-s", "workspace-write", "-c", "sandbox_workspace_write.network_access=true", "--add-dir", "/r/one", "--add-dir", "/r/two"],
      network: true,
    });
    expect(codexSandboxArgs({ type: "workspace-write" })).toEqual({
      args: ["-s", "workspace-write", "-c", "sandbox_workspace_write.network_access=false"],
      network: false,
    });
    const managed = (network, entries) => ({ type: "managed", file_system: { type: "restricted", entries }, network });
    const root = { path: { type: "special", value: { kind: "root" } }, access: "read" };
    const tmp = { path: { type: "special", value: { kind: "tmpdir" } }, access: "write" };
    const w = (p) => ({ path: { type: "path", path: p }, access: "write" });
    const r = (p) => ({ path: { type: "path", path: p }, access: "read" });
    expect(codexSandboxArgs(managed("enabled", [root, w("/a"), w("/b"), r("/a/.git"), tmp]))).toEqual({
      args: ["-s", "workspace-write", "-c", "sandbox_workspace_write.network_access=true", "--add-dir", "/a", "--add-dir", "/b"],
      network: true,
    });
    expect(codexSandboxArgs(managed("restricted", [root, w("/a")])).network).toBe(false);
    expect(codexSandboxArgs(managed("restricted", [root]))).toEqual({ args: ["-s", "read-only"], network: false });
    // Shapes this version does not know: null, and the caller keeps its default.
    for (const unknown of [
      null,
      undefined,
      "disabled",
      {},
      { type: "external-sandbox" },
      managed("restricted", "not a list"),
      { type: "managed", file_system: { type: "unrestricted" }, network: "enabled" },
      managed("sometimes", [root]),
      managed("enabled", [{ path: { type: "path", path: 7 }, access: "write" }]),
      { type: "workspace-write", network_access: "yes" },
      { type: "workspace-write", writable_roots: [3] },
    ]) {
      expect(codexSandboxArgs(unknown)).toBeNull();
    }
  });

  const describeDb = sqlite ? test : test.skip;
  describeDb("reads the newest state database read-only; null when anything is missing", () => {
    const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-codex-home-"));
    try {
      const make = (name, rows) => {
        const db = new sqlite.DatabaseSync(path.join(codexHome, name));
        db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, sandbox_policy TEXT NOT NULL)");
        const insert = db.prepare("INSERT INTO threads (id, sandbox_policy) VALUES (?, ?)");
        for (const [id, policy] of rows) insert.run(id, policy);
        db.close();
      };
      const read = (id) => readCodexThreadPolicy(id, { fs, path, sqlite, env: { CODEX_HOME: codexHome } });
      expect(read(THREAD)).toBeNull(); // no database
      make("state_3.sqlite", [[THREAD, JSON.stringify({ type: "read-only" })]]);
      make("state_12.sqlite", [
        [THREAD, JSON.stringify({ type: "disabled" })],
        ["bad", "{"],
      ]);
      fs.writeFileSync(path.join(codexHome, "state_x.sqlite"), "not a database");
      expect(read(THREAD)).toEqual({ type: "disabled" }); // 12 is newer than 3
      expect(read("bad")).toBeNull();
      expect(read("01a29a1a-0000-0000-0000-000000000000")).toBeNull();
      expect(readCodexThreadPolicy(THREAD, { fs, path, sqlite: null, env: { CODEX_HOME: codexHome } })).toBeNull();
      // Read-only: the reader never creates or changes the database.
      const before = fs.statSync(path.join(codexHome, "state_12.sqlite")).mtimeMs;
      read(THREAD);
      expect(fs.statSync(path.join(codexHome, "state_12.sqlite")).mtimeMs).toBe(before);
    } finally {
      fs.rmSync(codexHome, { recursive: true, force: true });
    }
  });
});

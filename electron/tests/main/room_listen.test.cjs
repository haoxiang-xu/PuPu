// #484: the waiter is the client's own command, `listen`. BC: the REAL
// client against the REAL Bridge and room service. It hands over the @
// as a wake text (Claude Code: prints it and exits; Codex: into the running
// turn through deliver), keeps one listener per profile with a lock it can
// take over from a dead holder, and runs the skill's section 3 rules.

const path = require("path");
const os = require("os");
const fs = require("fs");
require("./room_agent_env.cjs");
const http = require("http");
const { spawnSync } = require("child_process");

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
const client = require("../../../scripts/agent-bridge/pupu-room.cjs");

const SCHEMA = "pupu.room.v1";
const THREAD = "01a29a1a-aa01-7313-939c-e1b8e24ae991";
const cli = async (...argv) => client.run(argv);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const codeOf = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error.code;
  }
  throw new Error("expected a failure");
};

describe("#484 listen: the section 3 rules, no model", () => {
  const me = "mem_me";
  const members = [
    { member_id: "mem_owner", kind: "owner", display_name: "Haoxiang", platform: null },
    { member_id: me, kind: "agent", display_name: "Claude", platform: "claude-code" },
    { member_id: "mem_codex", kind: "agent", display_name: "Codex", platform: "codex" },
  ];
  const msg = (payload, sender = "mem_owner") => ({ seq: 9, type: "message.posted", sender_member_id: sender, payload });
  test.each([
    ["an @ of you", { text: "hi", mentions: [me] }, "mention"],
    ["an @ of someone else", { text: "hi Claude", mentions: ["mem_codex"] }, "no"],
    ["naming another member", { text: "Codex, fix the build" }, "no"],
    ["naming you", { text: "claude, fix the build" }, "yes"],
    ["naming you by your tool", { text: "can Claude look" }, "yes"],
    ["an acknowledgement", { text: "ok 👍" }, "no"],
    ["a quote of you", { text: "why this?", quoted_author_id: me }, "yes"],
    ["a quote of another member", { text: "why this?", quoted_author_id: "mem_codex" }, "no"],
    ["an owner message naming nobody", { text: "can someone check the build?" }, "yes"],
  ])("%s", (_name, payload, verdict) => {
    expect(client.checkMessage(msg(payload), me, members)).toBe(verdict);
  });
  test("an agent's message without an @ of you", () => {
    expect(client.checkMessage(msg({ text: "Claude, your turn" }, "mem_codex"), me, members)).toBe("no");
  });
});

describe("#484 listen: one listener per profile", () => {
  let home;
  const prevHome = process.env.PUPU_AGENT_BRIDGE_HOME;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-listen-lock-"));
    process.env.PUPU_AGENT_BRIDGE_HOME = home;
  });
  afterEach(() => {
    if (prevHome === undefined) delete process.env.PUPU_AGENT_BRIDGE_HOME;
    else process.env.PUPU_AGENT_BRIDGE_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  test("a live holder refuses a second listener; a dead one is taken over; release removes only its own lock", () => {
    const file = client.listenerLockPath("p");
    const lock = client.acquireListenerLock("p");
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ pid: process.pid, started_at: expect.any(String) });
    expect(() => client.acquireListenerLock("p", { alive: () => true })).toThrow(expect.objectContaining({ code: "listener_exists", pid: process.pid }));
    // A holder that exited (SIGKILL left its lock behind): taken over, no manual delete.
    const dead = spawnSync(process.execPath, ["-e", "process.exit(0)"]).pid;
    fs.writeFileSync(file, `${JSON.stringify({ pid: dead })}\n`);
    const taken = client.acquireListenerLock("p");
    expect(taken.pid).toBe(process.pid);
    // A pid reused by another program is not a listener: taken over as well.
    fs.writeFileSync(file, `${JSON.stringify({ pid: 424242 })}\n`);
    expect(client.acquireListenerLock("p", { alive: () => false }).pid).toBe(process.pid);
    // The old plain-pid format of a hand-written waiter is read too.
    fs.writeFileSync(file, `${process.pid}\n`);
    expect(() => client.acquireListenerLock("p", { alive: () => true })).toThrow(expect.objectContaining({ code: "listener_exists" }));
    // Someone else's lock is never removed by our release.
    fs.writeFileSync(file, `${JSON.stringify({ pid: 424242 })}\n`);
    client.releaseListenerLock(lock);
    expect(fs.existsSync(file)).toBe(true);
    fs.writeFileSync(file, `${JSON.stringify({ pid: process.pid })}\n`);
    client.releaseListenerLock(lock);
    expect(fs.existsSync(file)).toBe(false);
  });
});

describeIfSqlite("#484 listen against the real Bridge", () => {
  let dir;
  let service;
  let ops;
  let room;
  let claude;
  let codex;
  let origin;
  const prevHome = process.env.PUPU_AGENT_BRIDGE_HOME;

  const app = () => ({
    getPath: () => dir,
    getAppPath: () => path.resolve(__dirname, "../../.."),
    getVersion: () => "0.0.0-test",
  });
  const ownerSays = (text, mentions = []) =>
    ops.postMessage({
      schema: SCHEMA,
      room_id: room.room_id,
      message: { client_message_id: `o-${Math.random().toString(16).slice(2)}`, text, mentions },
    }).event;
  const presenceOf = (memberId) =>
    ops.listMembers({ schema: SCHEMA, room_id: room.room_id }).members.find((m) => m.member_id === memberId).presence;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-listen-"));
    process.env.PUPU_AGENT_BRIDGE_HOME = path.join(dir, "client-home");
    service = createRoomService({ app: app(), fs, path, sqlite, http, ownerQuietMs: 0 });
    await service.init();
    ops = service.ops;
    const status = await ops.setBridgeEnabled({ schema: SCHEMA, enabled: true });
    origin = `http://127.0.0.1:${Number(new URL(status.endpoint).port)}`;
    ({ room } = ops.createRoom({ schema: SCHEMA, name: "Build", owner_display_name: "Haoxiang" }));
    const add = (display_name, platform) =>
      ops.addMember({ schema: SCHEMA, room_id: room.room_id, member: { kind: "agent", display_name, platform, management: "external" } }).member;
    claude = add("Claude", "claude");
    codex = add("Codex", "codex");
    const invite = (id) => ops.issueInvite({ schema: SCHEMA, room_id: room.room_id, member_id: id }).code;
    await cli("pair", "--endpoint", origin, "--code", invite(claude.member_id), "--profile", "claude", "--platform", "claude-code");
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id), "--profile", "codex", "--platform", "codex");
  });

  afterEach(() => {
    service.close();
    if (prevHome === undefined) delete process.env.PUPU_AGENT_BRIDGE_HOME;
    else process.env.PUPU_AGENT_BRIDGE_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("Claude Code: an @ ends listen with the wake text; collected messages ride along; the lock is released and a hand-over mark left", async () => {
    const before = ownerSays("@Codex not yours", [codex.member_id]);
    const listening = cli("listen", "--profile", "claude", "--wait", "1");
    await sleep(300);
    expect(presenceOf(claude.member_id)).toBe("online");
    const lockFile = client.listenerLockPath("claude");
    expect(JSON.parse(fs.readFileSync(lockFile, "utf8")).pid).toBe(process.pid);
    // A second listener for the same profile is refused while this one runs.
    expect(await codeOf(cli("listen", "--profile", "claude", "--wait", "1"))).toBe("listener_exists");
    const mention = ownerSays("@Claude please check the build", [claude.member_id]);
    const result = await listening;
    const lines = result.plain.split("\n");
    expect(lines[0]).toBe(WAKE_RULES);
    expect(lines[1]).toBe(`Also collected, not shown: 1 messages, seq ${before.seq} to ${before.seq}`);
    expect(lines[2]).toBe(
      `- room ${room.room_id}, seq ${mention.seq}, from ${mention.sender_member_id}, mentions you: ${JSON.stringify("@Claude please check the build")}`,
    );
    expect(lines[3]).toContain("listen --profile claude");
    expect(fs.existsSync(lockFile)).toBe(false);
    const mark = JSON.parse(fs.readFileSync(lockFile.replace(/\.listener$/, ".handover"), "utf8"));
    expect(mark).toEqual({ at: expect.any(String), seqs: [mention.seq] });
    // It never acks: the @ is still unread for the agent.
    expect((await cli("rooms", "--profile", "claude")).rooms[0].cursor).toBe(0);
    // Handled and acked, the agent re-arms: that clears the mark.
    await cli("ack", "--profile", "claude", "--cursor", String(mention.seq));
    const again = cli("listen", "--profile", "claude", "--wait", "1");
    await sleep(200);
    expect(fs.existsSync(lockFile.replace(/\.listener$/, ".handover"))).toBe(false);
    const next = ownerSays("@Claude one more", [claude.member_id]);
    expect((await again).plain).toContain(`seq ${next.seq}, from`);
  });

  test("Claude Code: an owner message that names nobody passes the rules and wakes after the batch time", async () => {
    const listening = cli("listen", "--profile", "claude", "--wait", "1");
    await sleep(200);
    const open = ownerSays("can someone check the build?");
    const result = await listening;
    expect(result.plain).toContain(`seq ${open.seq}, from ${open.sender_member_id}, for your check:`);
  });

  test("Codex: with no turn running, the @ is not queued and listen stops so PuPu wakes the thread", async () => {
    const listening = cli("listen", "--profile", "codex", "--thread", THREAD, "--wait", "1");
    await sleep(200);
    ownerSays("@Codex please look", [codex.member_id]);
    expect(await listening).toEqual({ stopped: true, reason: "not_running", thread: THREAD });
    expect(fs.existsSync(client.listenerLockPath("codex"))).toBe(false);
  });

  test("Codex: with a turn running, each @ goes into that turn and listen keeps listening", async () => {
    const inject = client.listenerLockPath("codex").replace(/\.listener$/, ".inject.json");
    fs.writeFileSync(inject, JSON.stringify({ turn: { thread: THREAD, active: true, at: Date.now() }, pending: [] }));
    const listening = cli("listen", "--profile", "codex", "--thread", THREAD, "--wait", "1");
    await sleep(200);
    const first = ownerSays("@Codex first", [codex.member_id]);
    await sleep(1500);
    const pending = JSON.parse(fs.readFileSync(inject, "utf8")).pending;
    expect(pending).toHaveLength(1);
    expect(pending[0].thread).toBe(THREAD);
    expect(pending[0].text.split("\n")[0]).toBe(WAKE_RULES);
    expect(pending[0].text).toContain(`seq ${first.seq}, from`);
    expect(fs.existsSync(client.listenerLockPath("codex"))).toBe(true);
    // The turn ends: the next @ stops it.
    fs.writeFileSync(inject, JSON.stringify({ turn: { thread: THREAD, active: false, at: Date.now() }, pending: [] }));
    ownerSays("@Codex second", [codex.member_id]);
    expect((await listening).reason).toBe("not_running");
  });

  test("the usage rejects a thread id that is not one", async () => {
    expect(await codeOf(cli("listen", "--profile", "codex", "--thread", "my-thread"))).toBe("usage");
  });
});

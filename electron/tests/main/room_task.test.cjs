// #645: a lead agent tracks team work in one task card, and the team talks
// in that card's thread.
// BC-01: the REAL reference client posts and edits a message of kind "task"
// through the REAL Bridge into the real store: exactly one progress block
// (the overall bar), never inside a thread, kept by its edits.
// BC-02: the team's talk in a task's thread is not unread for the owner,
// unless it @s the owner; other threads count as before.
// SEQ-01: owner asks → lead claims with the task → helpers post status in
// its thread → lead edits the bar → lead reports in the room → restart.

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
const { MESSAGE_KINDS } = require("../../main/services/room/store");
const client = require("../../../scripts/agent-bridge/pupu-room.cjs");

const SCHEMA = "pupu.room.v1";

const cli = async (...argv) => client.run(argv);
const codeOf = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error.code;
  }
  throw new Error("expected a failure");
};

const bar = (done, total = 3) => ({ type: "progress", label: "Overall", done, total });
const plan = {
  type: "checklist",
  title: "Plan",
  items: [
    { text: "Claude: API", state: "doing" },
    { text: "Codex: UI", state: "todo" },
    { text: "Claude: tests", state: "todo" },
  ],
};

describeIfSqlite("#645 team tasks: one task card, the team in its thread", () => {
  let dir;
  let service;
  let ops;
  let room;
  let owner;
  let claude;
  let codex;
  let origin;
  const prevHome = process.env.PUPU_AGENT_BRIDGE_HOME;

  const app = () => ({
    getPath: () => dir,
    getAppPath: () => path.resolve(__dirname, "../../.."),
    getVersion: () => "0.0.0-test",
  });
  const boot = async () => {
    service = createRoomService({ app: app(), fs, path, sqlite, http, ownerQuietMs: 0 });
    await service.init();
    ops = service.ops;
    const status = await ops.setBridgeEnabled({ schema: SCHEMA, enabled: true });
    origin = `http://127.0.0.1:${Number(new URL(status.endpoint).port)}`;
  };
  const invite = (memberId) => ops.issueInvite({ schema: SCHEMA, room_id: room.room_id, member_id: memberId });
  const ownerSays = (text, extra = {}) =>
    ops.postMessage({
      schema: SCHEMA,
      room_id: room.room_id,
      message: { client_message_id: `o-${Math.random().toString(16).slice(2)}`, text, ...extra },
    }).event;
  const events = () => ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).events;
  const unread = () => {
    const r = ops.listRooms({ schema: SCHEMA }).rooms.find((x) => x.room_id === room.room_id);
    return { unread_count: r.unread_count, first_unread_seq: r.first_unread_seq };
  };
  const markRead = () => ops.setRoomRead({ schema: SCHEMA, room_id: room.room_id, read: true });
  const send = (profile, ...args) => cli("send", "--profile", profile, ...args);

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-task-"));
    process.env.PUPU_AGENT_BRIDGE_HOME = path.join(dir, "client-home");
    await boot();
    ({ room } = ops.createRoom({ schema: SCHEMA, name: "Build", owner_display_name: "Haoxiang" }));
    owner = ops.listMembers({ schema: SCHEMA, room_id: room.room_id }).members.find((m) => m.role === "owner");
    const add = (display_name, platform) =>
      ops.addMember({
        schema: SCHEMA,
        room_id: room.room_id,
        member: { kind: "agent", display_name, platform, management: "external" },
      }).member;
    claude = add("Claude", "claude");
    codex = add("Codex", "codex");
    await cli("pair", "--endpoint", origin, "--code", invite(claude.member_id).code, "--profile", "claude", "--platform", "claude-code");
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex", "--platform", "codex");
  });

  afterEach(() => {
    service.close();
    if (prevHome === undefined) delete process.env.PUPU_AGENT_BRIDGE_HOME;
    else process.env.PUPU_AGENT_BRIDGE_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("hello lists tasks, and task is a message kind", async () => {
    const hello = await cli("hello", "--endpoint", origin);
    expect(hello.capabilities).toContain("tasks");
    expect(MESSAGE_KINDS).toContain("task");
  });

  test("BC-01 / SEQ-01: the lead's task card, the team's status in its thread, the bar kept by edits, across a restart", async () => {
    const ask = ownerSays("@all build the export feature together", { mentions: [] }).seq;
    // The lead claims the ask with the task itself: the claim moves to working.
    const posted = await send(
      "claude", "--reply-to", String(ask), "--claim", "true", "--kind", "task",
      "--mention", owner.member_id, "--text", "Export feature. I lead; we talk in this thread.",
      "--blocks", JSON.stringify([bar(0), plan]),
    );
    expect(posted.sent).toBe(true);
    const task = posted.event;
    expect(Object.keys(task.payload).sort()).toEqual(["blocks", "kind", "mentions", "reply_to", "text"]);
    expect(task.payload.kind).toBe("task");
    expect(task.payload.blocks).toEqual([bar(0), plan]);
    expect(task.payload.thread_root).toBeUndefined();
    const second = await cli("claim", "--profile", "codex", "--seq", String(ask));
    expect(second.claim).toMatchObject({ granted: false, holder_member_id: claude.member_id, state: "working" });

    // The lead hands out a part in the thread; the helper reports there.
    const handout = await send(
      "claude", "--thread", String(task.seq), "--mention", codex.member_id, "--text", "@Codex the UI is yours",
    );
    expect(handout.event.payload.thread_root).toBe(task.seq);
    const status = await send(
      "codex", "--reply-to", String(handout.event.seq), "--kind", "status", "--text", "UI",
      "--blocks", JSON.stringify([{ type: "progress", label: "UI", done: 1, total: 4 }]),
    );
    expect(status.event.payload.thread_root).toBe(task.seq);
    await cli("edit", "--profile", "codex", "--seq", String(status.event.seq), "--blocks",
      JSON.stringify([{ type: "progress", label: "UI", done: 4, total: 4 }]));

    // The lead moves the overall bar by editing the task.
    const edited = await cli("edit", "--profile", "claude", "--seq", String(task.seq), "--blocks", JSON.stringify([bar(2), plan]));
    expect(edited.edit).toMatchObject({ changed: true, blocks: [bar(2), plan] });
    // The thread as an agent reads it: root and replies, edits applied.
    const { thread } = await cli("thread", "--profile", "codex", "--root", String(task.seq));
    expect(thread.messages.map((m) => m.seq)).toEqual([task.seq, handout.event.seq, status.event.seq]);
    expect(thread.messages[0].payload.blocks).toEqual([bar(2), plan]);
    expect(thread.messages[2].payload.blocks).toEqual([{ type: "progress", label: "UI", done: 4, total: 4 }]);

    // The result goes to the owner in the room, as a reply to the ask.
    const result = await send("claude", "--reply-to", String(ask), "--mention", owner.member_id, "--text", "Done.");
    expect(result.event.payload.thread_root).toBeUndefined();

    // Restart: the log replays the task, its thread and the latest bar.
    service.close();
    await boot();
    const { thread: replay } = await cli("thread", "--profile", "claude", "--root", String(task.seq));
    expect(replay.messages[0].payload).toMatchObject({ kind: "task", blocks: [bar(2), plan] });
    expect(events().filter((e) => e.type === "message.edited").map((e) => e.payload.target_seq)).toEqual([
      status.event.seq,
      task.seq,
    ]);
  });

  test("BC-01 negatives: one progress block, kept by edits, never in a thread", async () => {
    const usage = (args) => codeOf(send("claude", ...args));
    // No blocks, a checklist only, two bars.
    expect(await usage(["--kind", "task", "--text", "x"])).toBe("invalid_field");
    expect(await usage(["--kind", "task", "--text", "x", "--blocks", JSON.stringify([plan])])).toBe("invalid_field");
    expect(await usage(["--kind", "task", "--text", "x", "--blocks", JSON.stringify([bar(0), bar(1)])])).toBe("invalid_field");
    // An unknown field in the bar is still refused (CLOSED blocks).
    expect(await usage(["--kind", "task", "--text", "x", "--blocks", JSON.stringify([{ ...bar(0), owner: "x" }])])).toBe("unknown_field");

    const task = (await send("claude", "--kind", "task", "--text", "Export", "--blocks", JSON.stringify([bar(0)]))).event;
    // Not inside a thread: neither named, nor inherited from a reply in one.
    expect(await usage(["--kind", "task", "--thread", String(task.seq), "--text", "x", "--blocks", JSON.stringify([bar(0)])])).toBe("invalid_field");
    const inThread = (await send("codex", "--thread", String(task.seq), "--text", "hi")).event;
    expect(await usage(["--kind", "task", "--reply-to", String(inThread.seq), "--text", "x", "--blocks", JSON.stringify([bar(0)])])).toBe("invalid_field");

    // Its edits keep exactly one bar.
    const edit = (blocks) => codeOf(cli("edit", "--profile", "claude", "--seq", String(task.seq), "--blocks", blocks));
    expect(await edit("null")).toBe("invalid_field");
    expect(await edit(JSON.stringify([plan]))).toBe("invalid_field");
    expect(await edit(JSON.stringify([bar(1), bar(2)]))).toBe("invalid_field");
    // Text alone keeps the bar it has; only the sender edits.
    expect((await cli("edit", "--profile", "claude", "--seq", String(task.seq), "--text", "Export, v2")).edit).toMatchObject({
      changed: true,
      blocks: [bar(0)],
    });
    expect(await codeOf(cli("edit", "--profile", "codex", "--seq", String(task.seq), "--blocks", JSON.stringify([bar(3)])))).toBe("not_sender");
    // A status message may still carry several bars, or none.
    expect((await send("codex", "--kind", "status", "--text", "x", "--blocks", JSON.stringify([bar(0), bar(1)]))).event.payload.blocks).toHaveLength(2);
    expect((await send("codex", "--kind", "status", "--text", "y")).event.payload.blocks).toBeUndefined();
  });

  test("BC-02: talk in a task's thread is not unread for the owner unless it @s them; other threads count", async () => {
    const task = (await send("claude", "--kind", "task", "--text", "Export", "--blocks", JSON.stringify([bar(0)]))).event;
    markRead();
    expect(unread()).toEqual({ unread_count: 0, first_unread_seq: null });

    // Team talk and status in the task's thread: nothing for the owner.
    await send("claude", "--thread", String(task.seq), "--mention", codex.member_id, "--text", "@Codex UI is yours");
    await send("codex", "--thread", String(task.seq), "--kind", "status", "--text", "UI",
      "--blocks", JSON.stringify([{ type: "progress", done: 1, total: 4 }]));
    expect(unread()).toEqual({ unread_count: 0, first_unread_seq: null });

    // The lead's edit of the bar is not a message: still nothing.
    await cli("edit", "--profile", "claude", "--seq", String(task.seq), "--blocks", JSON.stringify([bar(1)]));
    expect(unread()).toEqual({ unread_count: 0, first_unread_seq: null });

    // A thread reply that @s the owner counts, and lands on the task.
    const ask = await send("codex", "--thread", String(task.seq), "--mention", owner.member_id, "--text", "@Haoxiang dark mode too?");
    expect(unread()).toEqual({ unread_count: 1, first_unread_seq: task.seq });
    markRead();

    // A thread under any other message counts as before.
    const plainRoot = (await send("codex", "--text", "Review done")).event;
    markRead();
    await send("claude", "--thread", String(plainRoot.seq), "--text", "thanks");
    expect(unread()).toEqual({ unread_count: 1, first_unread_seq: plainRoot.seq });
    markRead();

    // Mark as unread picks the last message that counts, not a quiet one.
    await send("claude", "--thread", String(task.seq), "--text", "quiet");
    const marked = ops.setRoomRead({ schema: SCHEMA, room_id: room.room_id, read: false });
    expect(marked).toMatchObject({ unread_count: 1 });
    expect(marked.first_unread_seq).toBe(plainRoot.seq);
    expect(ask.event.seq).toBeLessThan(plainRoot.seq);

    // Restart: the same counts, from the log.
    service.close();
    await boot();
    expect(unread()).toMatchObject({ unread_count: 1, first_unread_seq: plainRoot.seq });
  });
});

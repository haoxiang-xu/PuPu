// #556 S3: `pupu-room watch`, the generic wake-up. The REAL reference client
// watches the REAL loopback Agent Bridge; the wake command is a plain script
// standing in for any harness (the watcher knows nothing about which one).

const path = require("path");
const os = require("os");
const fs = require("fs");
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
const client = require("../../../scripts/agent-bridge/pupu-room.cjs");

const SCHEMA = "pupu.room.v1";

/* A stand-in harness: prints what it was given, so the test can check the
   contract (stdin prompt, env, cwd) from the reply the room receives. */
const AGENT_SCRIPT = `
const fs = require("fs");
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  const mode = process.env.FAKE_MODE || "reply";
  if (mode === "fail") process.exit(3);
  if (mode === "hang") return setTimeout(() => {}, 60000);
  if (mode === "silent") return;
  const ctx = JSON.parse(fs.readFileSync(process.env.PUPU_CONTEXT_FILE, "utf8"));
  const leaked = Object.keys(process.env).filter((k) => k.startsWith("PUPU_AGENT_BRIDGE"));
  process.stdout.write(JSON.stringify({
    seq: process.env.PUPU_TRIGGER_SEQ,
    from: process.env.PUPU_TRIGGER_FROM,
    text: process.env.PUPU_TRIGGER_TEXT,
    me: process.env.PUPU_MEMBER_NAME,
    room: process.env.PUPU_ROOM_NAME,
    cwdEntries: fs.readdirSync(process.cwd()).length,
    leaked,
    promptHasTrigger: input.includes(process.env.PUPU_TRIGGER_TEXT),
    promptHasHistory: input.includes("earlier context line"),
    contextMessages: ctx.messages.length,
  }));
});
`;

describeIfSqlite("pupu-room watch: a mention runs a command, stdout is the reply (#556 S3)", () => {
  let dir;
  let service;
  let ops;
  let room;
  let agent;
  let command;
  const prevHome = process.env.PUPU_AGENT_BRIDGE_HOME;
  const prevMode = process.env.FAKE_MODE;

  const say = (id, text, mentions = []) =>
    ops.postMessage({
      schema: SCHEMA,
      room_id: room.room_id,
      message: { client_message_id: id, text, mentions },
    });

  const agentPosts = () =>
    ops
      .readEvents({ schema: SCHEMA, room_id: room.room_id, limit: 100 })
      .events.filter((e) => e.type === "message.posted" && e.sender_member_id === agent.member_id);

  const watch = (extra = [], { until }) => {
    const options = { "on-mention": command, ...Object.fromEntries(extra) };
    return client.watchRoom(options, "agent", JSON.parse(fs.readFileSync(
      path.join(process.env.PUPU_AGENT_BRIDGE_HOME, "profiles", "agent.json"), "utf8")), {
      waitSeconds: 1,
      sleep: () => new Promise((r) => setTimeout(r, 10)),
      log: () => {},
      shouldStop: until,
    });
  };

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-room-watch-test-"));
    process.env.PUPU_AGENT_BRIDGE_HOME = path.join(dir, "client-home");
    delete process.env.FAKE_MODE;
    service = createRoomService({
      app: { getPath: () => dir, getAppPath: () => path.resolve(__dirname, "../../.."), getVersion: () => "0.0.0-test" },
      fs,
      path,
      sqlite,
      http,
    });
    await service.init();
    ops = service.ops;
    const status = await ops.setBridgeEnabled({ schema: SCHEMA, enabled: true });
    ({ room } = ops.createRoom({ schema: SCHEMA, name: "Review", owner_display_name: "Hao" }));
    agent = ops.addMember({
      schema: SCHEMA,
      room_id: room.room_id,
      member: { kind: "agent", display_name: "Helper", platform: "other", management: "external" },
    }).member;
    const code = ops.issueInvite({ schema: SCHEMA, room_id: room.room_id, member_id: agent.member_id }).code;
    await client.run(["pair", "--endpoint", new URL(status.endpoint).origin, "--code", code, "--profile", "agent"]);
    const script = path.join(dir, "fake_agent.js");
    fs.writeFileSync(script, AGENT_SCRIPT);
    command = `"${process.execPath}" "${script}"`;
  });

  afterEach(() => {
    service.close();
    if (prevHome === undefined) delete process.env.PUPU_AGENT_BRIDGE_HOME;
    else process.env.PUPU_AGENT_BRIDGE_HOME = prevHome;
    if (prevMode === undefined) delete process.env.FAKE_MODE;
    else process.env.FAKE_MODE = prevMode;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("a mention wakes the command with the room on stdin; its stdout is posted as the reply", async () => {
    say("o1", "earlier context line");
    say("o2", "just chatting, nobody mentioned");
    const run = watch([], { until: () => agentPosts().length >= 1 });
    setTimeout(() => say("o3", "@Helper are you there?", [agent.member_id]), 300);
    const result = await run;

    const [reply] = agentPosts();
    const seen = JSON.parse(reply.payload.text);
    const trigger = ops
      .readEvents({ schema: SCHEMA, room_id: room.room_id, limit: 100 })
      .events.find((e) => e.payload?.text === "@Helper are you there?");
    expect(seen).toEqual({
      seq: String(trigger.seq),
      from: "Hao",
      text: "@Helper are you there?",
      me: "Helper",
      room: "Review",
      cwdEntries: 0,
      leaked: [],
      promptHasTrigger: true,
      promptHasHistory: true,
      contextMessages: 2,
    });
    expect(reply.payload.reply_to).toBe(trigger.seq);
    expect(result.cursor).toBeGreaterThanOrEqual(trigger.seq);
    // Acked, and gone offline on stop.
    const me = ops.listMembers({ schema: SCHEMA, room_id: room.room_id }).members.find(
      (m) => m.member_id === agent.member_id,
    );
    expect(me.presence).toBe("offline");
  });

  test("a mention made while the watcher was down is answered when it starts; others are not", async () => {
    say("o1", "@Helper missed this one", [agent.member_id]);
    say("o2", "not for the helper");
    await watch([], { until: () => agentPosts().length >= 1 });
    const posts = agentPosts();
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0].payload.text).text).toBe("@Helper missed this one");
  });

  test("its own replies never wake it, and --trigger all answers every other message", async () => {
    say("o1", "one");
    say("o2", "two");
    let polls = 0;
    await watch([["trigger", "all"]], { until: () => (polls += 1) > 4 });
    expect(agentPosts().map((p) => JSON.parse(p.payload.text).text)).toEqual(["one", "two"]);
  });

  test("a failing or hanging command posts a status line instead of a reply", async () => {
    process.env.FAKE_MODE = "fail";
    say("o1", "@Helper fail please", [agent.member_id]);
    await watch([], { until: () => agentPosts().length >= 1 });
    expect(agentPosts()[0].payload).toMatchObject({ kind: "status", text: expect.stringMatching(/exit 3/) });

    process.env.FAKE_MODE = "hang";
    say("o2", "@Helper hang please", [agent.member_id]);
    await watch([["timeout", "1"]], { until: () => agentPosts().length >= 2 });
    expect(agentPosts()[1].payload).toMatchObject({ kind: "status", text: expect.stringMatching(/timeout/) });

    process.env.FAKE_MODE = "silent";
    say("o3", "@Helper say nothing", [agent.member_id]);
    let polls = 0;
    await watch([], { until: () => (polls += 1) > 3 });
    expect(agentPosts()).toHaveLength(2);
  });

  test("replies are rate limited, so two agents cannot answer each other forever", async () => {
    say("o1", "@Helper first", [agent.member_id]);
    say("o2", "@Helper second", [agent.member_id]);
    let polls = 0;
    await watch([["max-replies-per-hour", "1"]], { until: () => (polls += 1) > 3 });
    expect(agentPosts()).toHaveLength(1);
  });

  test("a revoked credential stops the watcher instead of retrying", async () => {
    const run = watch([], { until: () => false });
    setTimeout(
      () => ops.removeMember({ schema: SCHEMA, room_id: room.room_id, member_id: agent.member_id }),
      300,
    );
    await expect(run).rejects.toMatchObject({ code: "unauthorized" });
  });

  test("usage errors fail before anything runs", async () => {
    await expect(client.run(["watch", "--profile", "agent"])).rejects.toMatchObject({ code: "usage" });
    await expect(
      client.run(["watch", "--profile", "agent", "--on-mention", "true", "--trigger", "some"]),
    ).rejects.toMatchObject({ code: "usage" });
  });
});

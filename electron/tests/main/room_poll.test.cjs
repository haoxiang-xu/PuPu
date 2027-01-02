// #647: polls in a team.
// BC-P1: the REAL reference client posts a poll (kind "poll", one closed
// poll block) to the REAL Bridge; PuPu @s every other active member, and
// the poll wakes every agent seat it @s, the owner's poll included.
// BC-P2 / SEQ-P1: votes from the real client and the owner's IPC (closed
// body), change, take back, close, and a restart over the same rooms.db.
// BC-P3: GET /polls exact shape; closing only by the sender or the owner;
// agents never read vote.changed / poll.closed.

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
const client = require("../../../scripts/agent-bridge/pupu-room.cjs");

const SCHEMA = "pupu.room.v1";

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
  throw new Error("expected a failure");
};

describeIfSqlite("#647 polls", () => {
  let dir;
  let service;
  let ops;
  let room;
  let owner;
  let claude;
  let codex;
  let port;
  let origin;
  const prevHome = process.env.PUPU_AGENT_BRIDGE_HOME;

  const app = () => ({
    getPath: () => dir,
    getAppPath: () => path.resolve(__dirname, "../../.."),
    getVersion: () => "0.0.0-test",
  });
  const invite = (memberId) => ops.issueInvite({ schema: SCHEMA, room_id: room.room_id, member_id: memberId });
  const auth = (profile) => ({
    Authorization: `Bearer ${JSON.parse(fs.readFileSync(path.join(dir, "client-home", "profiles", `${profile}.json`), "utf8")).credential}`,
  });
  const events = () => ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).events;
  const ownerVote = (seq, choices) => ops.vote({ schema: SCHEMA, room_id: room.room_id, vote: { seq, choices } });
  const codeOf = async (fn) => {
    try {
      await fn();
    } catch (error) {
      return error.code;
    }
    throw new Error("expected a failure");
  };
  const startPoll = (...extra) =>
    cli("poll", "--profile", "claude", "--text", "Which store first?", "--option", "SQLite", "--option", "Postgres", "--option", "Both", ...extra);

  const boot = async () => {
    service = createRoomService({ app: app(), fs, path, sqlite, http, ownerQuietMs: 0 });
    await service.init();
    ops = service.ops;
    const status = await ops.setBridgeEnabled({ schema: SCHEMA, enabled: true });
    port = Number(new URL(status.endpoint).port);
    origin = `http://127.0.0.1:${port}`;
  };

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-poll-"));
    process.env.PUPU_AGENT_BRIDGE_HOME = path.join(dir, "client-home");
    await boot();
    ({ room } = ops.createRoom({ schema: SCHEMA, name: "Review", owner_display_name: "Haoxiang" }));
    owner = ops.listMembers({ schema: SCHEMA, room_id: room.room_id }).members.find((m) => m.role === "owner");
    claude = ops.addMember({
      schema: SCHEMA,
      room_id: room.room_id,
      member: { kind: "agent", display_name: "Claude", platform: "claude", management: "external" },
    }).member;
    codex = ops.addMember({
      schema: SCHEMA,
      room_id: room.room_id,
      member: { kind: "agent", display_name: "Codex", platform: "codex", management: "external" },
    }).member;
    await cli("pair", "--endpoint", origin, "--code", invite(claude.member_id).code, "--profile", "claude", "--platform", "claude-code");
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex", "--platform", "codex");
  });

  afterEach(() => {
    service.close();
    if (prevHome === undefined) delete process.env.PUPU_AGENT_BRIDGE_HOME;
    else process.env.PUPU_AGENT_BRIDGE_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("hello lists polls", async () => {
    expect((await cli("hello", "--endpoint", origin)).capabilities).toEqual(expect.arrayContaining(["polls"]));
  });

  test("BC-P1: the real client posts a poll; PuPu @s every other active member; it wakes every agent seat", async () => {
    const posted = await startPoll("--multiple", "true");
    const event = posted.event;
    expect(event.type).toBe("message.posted");
    expect(event.sender_member_id).toBe(claude.member_id);
    expect(event.payload).toEqual({
      kind: "poll",
      text: "Which store first?",
      reply_to: null,
      mentions: [owner.member_id, codex.member_id].sort((a, b) =>
        [owner, claude, codex].findIndex((m) => m.member_id === a) - [owner, claude, codex].findIndex((m) => m.member_id === b),
      ),
      blocks: [{ type: "poll", options: ["SQLite", "Postgres", "Both"], multiple: true }],
    });
    expect(new Set(event.payload.mentions)).toEqual(new Set([owner.member_id, codex.member_id]));
    // The agent's poll wakes the other agent seat.
    const store = service._getStore();
    expect(store.wakeTargets({ ...event, room_id: room.room_id }).map((t) => t.member_id)).toEqual([codex.member_id]);
    // The owner's poll (it is not claimable like an @all message) wakes every agent.
    const ownerPoll = ops.postMessage({
      schema: SCHEMA,
      room_id: room.room_id,
      message: { client_message_id: "owner-poll", kind: "poll", text: "Ship today?", blocks: [{ type: "poll", options: ["Yes", "No"] }] },
    });
    expect(ownerPoll.event.payload.mentions.sort()).toEqual([claude.member_id, codex.member_id].sort());
    expect(ownerPoll.event.payload.blocks).toEqual([{ type: "poll", options: ["Yes", "No"], multiple: false }]);
    expect(
      store
        .wakeTargets({ ...ownerPoll.event, room_id: room.room_id })
        .map((t) => t.member_id)
        .sort(),
    ).toEqual([claude.member_id, codex.member_id].sort());
    // A retry after someone joined is still the same poll.
    ops.addMember({
      schema: SCHEMA,
      room_id: room.room_id,
      member: { kind: "agent", display_name: "Gemini", platform: "gemini", management: "external" },
    });
    const again = ops.postMessage({
      schema: SCHEMA,
      room_id: room.room_id,
      message: { client_message_id: "owner-poll", kind: "poll", text: "Ship today?", blocks: [{ type: "poll", options: ["Yes", "No"] }] },
    });
    expect(again.duplicate).toBe(true);
    expect(again.event.seq).toBe(ownerPoll.event.seq);
  });

  test("BC-P1 negatives: closed block, option count and shape, kind pairing, own mentions, edits", async () => {
    const post = (body) =>
      rawRequest(port, { method: "POST", route: `/rooms/${room.room_id}/messages`, headers: auth("claude"), body });
    const good = { client_message_id: "p-1", kind: "poll", text: "Pick", blocks: [{ type: "poll", options: ["A", "B"] }] };
    for (const [body, code] of [
      [{ ...good, blocks: [{ type: "poll", options: ["A", "B"], anonymous: true }] }, "unknown_field"],
      [{ ...good, blocks: [{ type: "poll", options: ["A"] }] }, "invalid_field"],
      [{ ...good, blocks: [{ type: "poll", options: Array.from({ length: 11 }, (_, i) => `o${i}`) }] }, "invalid_field"],
      [{ ...good, blocks: [{ type: "poll", options: ["A", " a "] }] }, "invalid_field"],
      [{ ...good, blocks: [{ type: "poll", options: ["A", ""] }] }, "invalid_field"],
      [{ ...good, blocks: [{ type: "poll", options: ["A", "x".repeat(121)] }] }, "invalid_field"],
      [{ ...good, blocks: [{ type: "poll", options: ["A", "B"], multiple: "yes" }] }, "invalid_field"],
      [{ ...good, blocks: [{ type: "poll" }] }, "missing_field"],
      [{ ...good, blocks: undefined }, "invalid_field"],
      [{ ...good, blocks: [good.blocks[0], { type: "progress", done: 1, total: 2 }] }, "invalid_field"],
      [{ ...good, blocks: [good.blocks[0], good.blocks[0]] }, "invalid_field"],
      [{ ...good, kind: "message" }, "invalid_field"],
      [{ ...good, mentions: [owner.member_id] }, "invalid_field"],
    ]) {
      const res = await post(body);
      expect([res.status, res.body.error.code]).toEqual([400, code]);
    }
    const ok = await post(good);
    expect(ok.status).toBe(200);
    // A poll is never edited: votes name its options by index.
    const edit = await rawRequest(port, {
      method: "POST",
      route: `/rooms/${room.room_id}/edits`,
      headers: auth("claude"),
      body: { seq: ok.body.event.seq, text: "Pick again" },
    });
    expect([edit.status, edit.body.error.code]).toEqual([409, "poll_locked"]);
    // Nor may another message take on a poll block by an edit.
    const plain = await post({ client_message_id: "m-1", text: "hello" });
    const sneak = await rawRequest(port, {
      method: "POST",
      route: `/rooms/${room.room_id}/edits`,
      headers: auth("claude"),
      body: { seq: plain.body.event.seq, blocks: good.blocks },
    });
    expect([sneak.status, sneak.body.error.code]).toEqual([400, "invalid_field"]);
  });

  test("BC-P2 / SEQ-P1: vote, change, take back, close; the owner votes too; it all survives a restart", async () => {
    const seq = (await startPoll()).event.seq;
    // Codex votes with the real client; the result is exact.
    const first = await cli("vote", "--profile", "codex", "--seq", String(seq), "--pick", "1");
    expect(first).toEqual({ vote: { target_seq: seq, choices: [1], changed: true } });
    // The same vote again changes nothing and appends nothing.
    const before = events().length;
    expect((await cli("vote", "--profile", "codex", "--seq", String(seq), "--pick", "1")).vote.changed).toBe(false);
    expect(events().length).toBe(before);
    // Changing it replaces it.
    expect((await cli("vote", "--profile", "codex", "--seq", String(seq), "--pick", "0")).vote.choices).toEqual([0]);
    // The owner votes from PuPu's window; the starter votes too.
    expect(ownerVote(seq, [0]).vote).toEqual({ target_seq: seq, choices: [0], changed: true });
    await cli("vote", "--profile", "claude", "--seq", String(seq), "--pick", "2");
    // Taking a vote back.
    expect((await cli("vote", "--profile", "claude", "--seq", String(seq), "--clear", "true")).vote.choices).toEqual([]);

    const shown = (await cli("poll-show", "--profile", "claude", "--seq", String(seq))).poll;
    expect(Object.keys(shown).sort()).toEqual(
      ["closed", "closed_at", "closed_by", "counts", "multiple", "options", "question", "sender_member_id", "seq", "votes", "waiting_on"].sort(),
    );
    expect(shown).toMatchObject({
      seq,
      sender_member_id: claude.member_id,
      question: "Which store first?",
      options: ["SQLite", "Postgres", "Both"],
      multiple: false,
      closed: false,
      closed_by: null,
      counts: [2, 0, 0],
      waiting_on: [],
    });
    expect(shown.votes.map((v) => [v.member_id, v.choices]).sort()).toEqual(
      [
        [codex.member_id, [0]],
        [owner.member_id, [0]],
      ].sort(),
    );
    expect(Object.keys(shown.votes[0]).sort()).toEqual(["choices", "member_id", "voted_at"]);

    // The log holds every change, as the renderer replays it.
    const votes = events().filter((e) => e.type === "vote.changed");
    expect(votes.map((e) => [e.sender_member_id, e.payload])).toEqual([
      [codex.member_id, { target_seq: seq, choices: [1] }],
      [codex.member_id, { target_seq: seq, choices: [0] }],
      [owner.member_id, { target_seq: seq, choices: [0] }],
      [claude.member_id, { target_seq: seq, choices: [2] }],
      [claude.member_id, { target_seq: seq, choices: [] }],
    ]);

    // Codex may not close Claude's poll; Claude may.
    expect((await cliError("poll-close", "--profile", "codex", "--seq", String(seq))).code).toBe("not_poll_owner");
    const closed = await cli("poll-close", "--profile", "claude", "--seq", String(seq));
    expect(closed.changed).toBe(true);
    expect(closed.poll).toMatchObject({ closed: true, closed_by: claude.member_id, counts: [2, 0, 0] });
    // Again changes nothing.
    expect((await cli("poll-close", "--profile", "claude", "--seq", String(seq))).changed).toBe(false);
    expect(events().filter((e) => e.type === "poll.closed")).toHaveLength(1);
    // A closed poll takes no votes, from an agent or the owner.
    expect((await cliError("vote", "--profile", "codex", "--seq", String(seq), "--pick", "2")).code).toBe("poll_closed");
    expect(await codeOf(() => ownerVote(seq, [1]))).toBe("poll_closed");

    // Restart over the same rooms.db: the votes and the closing stand.
    service.close();
    await boot();
    const after = (await cli("poll-show", "--profile", "codex", "--seq", String(seq))).poll;
    expect(after).toMatchObject({ closed: true, closed_by: claude.member_id, counts: [2, 0, 0] });
    expect(await codeOf(() => ownerVote(seq, [1]))).toBe("poll_closed");
  });

  test("BC-P2 negatives: closed body, indexes, one choice, not a poll", async () => {
    const seq = (await startPoll()).event.seq;
    const plain = (await cli("send", "--profile", "claude", "--text", "hello")).event.seq;
    const vote = (body) => rawRequest(port, { method: "POST", route: `/rooms/${room.room_id}/votes`, headers: auth("codex"), body });
    for (const [body, status, code] of [
      [{ seq, choices: [0], why: "x" }, 400, "unknown_field"],
      [{ seq }, 400, "missing_field"],
      [{ seq, choices: 0 }, 400, "invalid_field"],
      [{ seq, choices: [3] }, 400, "invalid_field"],
      [{ seq, choices: [-1] }, 400, "invalid_field"],
      [{ seq, choices: ["0"] }, 400, "invalid_field"],
      [{ seq, choices: [0, 1] }, 400, "invalid_field"],
      [{ seq: plain, choices: [0] }, 400, "invalid_target"],
      [{ seq: 9999, choices: [0] }, 400, "invalid_target"],
    ]) {
      const res = await vote(body);
      expect([res.status, res.body.error.code]).toEqual([status, code]);
    }
    expect(events().filter((e) => e.type === "vote.changed")).toHaveLength(0);
    // A multiple-choice poll takes several, distinct.
    const multi = (await startPoll("--multiple", "true")).event.seq;
    expect((await vote({ seq: multi, choices: [2, 0] })).body.vote.choices).toEqual([0, 2]);
    expect((await vote({ seq: multi, choices: [1, 1] })).body.error.code).toBe("invalid_field");
    // The client refuses a vote that is not an index, and a vote of nothing.
    expect((await cliError("vote", "--profile", "codex", "--seq", String(seq), "--pick", "Postgres")).code).toBe("usage");
    expect((await cliError("vote", "--profile", "codex", "--seq", String(seq))).code).toBe("usage");
    // A poll needs two options at the client too.
    expect((await cliError("poll", "--profile", "claude", "--text", "Q", "--option", "A")).code).toBe("usage");
    // GET /polls: closed query.
    const bad = await rawRequest(port, { route: `/rooms/${room.room_id}/polls?seq=${seq}&x=1`, headers: auth("codex") });
    expect([bad.status, bad.body.error.code]).toEqual([400, "unknown_field"]);
    const none = await rawRequest(port, { route: `/rooms/${room.room_id}/polls`, headers: auth("codex") });
    expect([none.status, none.body.error.code]).toEqual([400, "missing_field"]);
    const close = await rawRequest(port, { method: "POST", route: `/rooms/${room.room_id}/polls`, headers: auth("claude"), body: { seq, state: "closed" } });
    expect([close.status, close.body.error.code]).toEqual([400, "unknown_field"]);
  });

  test("BC-P3: the owner closes any poll; agents never read votes or closings", async () => {
    const seq = (await startPoll()).event.seq;
    await cli("vote", "--profile", "codex", "--seq", String(seq), "--pick", "1");
    ownerVote(seq, [1]);
    const closed = ops.closePoll({ schema: SCHEMA, room_id: room.room_id, seq });
    expect(closed.changed).toBe(true);
    expect(closed.poll).toMatchObject({ closed: true, closed_by: owner.member_id, counts: [0, 2, 0], waiting_on: [] });
    // The owner sees every event; an agent's page has neither kind.
    const types = events().map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(["vote.changed", "poll.closed"]));
    const page = await cli("read", "--profile", "codex", "--after", "0", "--limit", "100");
    const agentTypes = page.events.map((e) => e.type);
    expect(agentTypes).not.toContain("vote.changed");
    expect(agentTypes).not.toContain("poll.closed");
    expect(agentTypes).toContain("message.posted");
    // waiting_on names whom the poll @ed and who has not voted, while in the room.
    const next = (await startPoll()).event.seq;
    expect((await cli("poll-show", "--profile", "claude", "--seq", String(next))).poll.waiting_on.sort()).toEqual(
      [owner.member_id, codex.member_id].sort(),
    );
  });
});

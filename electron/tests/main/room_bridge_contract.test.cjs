// #556 BC-002 contract tests: the REAL reference client (producer) against the
// REAL loopback Agent Bridge (strict consumer). Raw HTTP is used only for the
// negative cells a well-behaved client cannot produce.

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
    const payload = body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: `/agent-bridge/v1${route}`,
        headers: {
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

describeIfSqlite("Agent Bridge v1 contract (#556 BC-002 / SEQ-001 / AC-002 / AC-003)", () => {
  let dir;
  let service;
  let ops;
  let room;
  let codex;
  let claude;
  let port;
  let origin;
  const prevHome = process.env.PUPU_AGENT_BRIDGE_HOME;

  const app = () => ({
    getPath: () => dir,
    getAppPath: () => path.resolve(__dirname, "../../.."),
    getVersion: () => "0.0.0-test",
  });

  // The owner's 3 s quiet time is tested on its own; elsewhere agents
  // see owner messages at once.
  const startService = async (ownerQuietMs = 0) => {
    service = createRoomService({ app: app(), fs, path, sqlite, http, ownerQuietMs });
    await service.init();
    ops = service.ops;
  };

  const invite = (memberId) =>
    ops.issueInvite({ schema: SCHEMA, room_id: room.room_id, member_id: memberId });

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-agent-bridge-"));
    process.env.PUPU_AGENT_BRIDGE_HOME = path.join(dir, "client-home");
    await startService();
    const status = await ops.setBridgeEnabled({ schema: SCHEMA, enabled: true });
    expect(status.running).toBe(true);
    port = Number(new URL(status.endpoint).port);
    origin = `http://127.0.0.1:${port}`;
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
  });

  afterEach(() => {
    service.close();
    if (prevHome === undefined) delete process.env.PUPU_AGENT_BRIDGE_HOME;
    else process.env.PUPU_AGENT_BRIDGE_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("the client only ever talks to the literal IPv4 loopback address", () => {
    expect(client.normalizeEndpoint("http://127.0.0.1:4040")).toBe("http://127.0.0.1:4040/agent-bridge/v1");
    expect(client.normalizeEndpoint("http://127.0.0.1:4040/agent-bridge/v1")).toBe(
      "http://127.0.0.1:4040/agent-bridge/v1",
    );
    for (const raw of [
      "http://localhost:4040",
      "http://[::1]:4040",
      "https://127.0.0.1:4040",
      "http://127.0.0.1",
      "http://user:pw@127.0.0.1:4040",
      "http://127.0.0.1.example.com:4040",
      "http://10.0.0.2:4040",
      "not a url",
    ]) {
      expect(() => client.normalizeEndpoint(raw)).toThrow(/loopback-only|must be a URL/);
    }
  });

  test("a discovery file pointing off loopback is refused before the credential is sent", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    const discovery = path.join(dir, "agent-bridge", "endpoint.json");
    const doc = JSON.parse(fs.readFileSync(discovery, "utf8"));
    fs.writeFileSync(discovery, JSON.stringify({ ...doc, endpoint: "http://localhost:" + port }));
    expect((await cliError("whoami", "--profile", "codex")).code).toBe("usage");
  });

  test("hello negotiates an exact, closed capability document", async () => {
    const hello = await cli("hello", "--endpoint", origin);
    expect(Object.keys(hello).sort()).toEqual(
      ["capabilities", "limits", "protocol", "server", "unsupported", "versions"].sort(),
    );
    expect(hello.protocol).toBe("pupu.agent-bridge");
    expect(hello.versions).toEqual([1]);
    expect(hello.capabilities).toEqual([
      "read",
      "post",
      "ack",
      "presence",
      "long_poll",
      "reactions",
      "typing",
      "claims",
      "onboarding",
      "quiet_read",
      "accounts",
      "edits",
      "blocks",
      "open_rooms",
      "quotes",
      "threads",
      "attachments",
      "multi_quotes",
      "wake",
      "waiting",
      "focus",
      "tasks",
      "polls",
      "skill_updates",
      "thread_titles",
    ]);
    expect(hello.unsupported).toEqual(expect.arrayContaining(["steer", "push"]));
    // #601: PuPu wakes an agent that registered how (PUT /agent/wake).
    expect(hello.unsupported).not.toContain("wake");
    expect(hello.unsupported).not.toContain("edit");
    expect(hello.unsupported).not.toContain("attachments");
    expect(Object.keys(hello.limits).sort()).toEqual(
      [
        "blocks", "body_bytes", "checklist_items", "edits_per_message", "excerpt_chars",
        "long_poll_seconds", "mentions", "page_events", "quotes", "room_invitees",
        "rooms_opened_per_day", "text_bytes", "thread_messages", "thread_title_chars",
      ].sort(),
    );
  });

  test("pairing stores the credential privately and never prints it", async () => {
    const { code, instruction } = invite(codex.member_id);
    expect(instruction).toContain(code);
    expect(instruction).toContain(origin);
    const result = await cli("pair", "--endpoint", origin, "--code", code, "--profile", "codex");
    expect(JSON.stringify(result)).not.toMatch(/pupu-agt-/);
    expect(result.member.member_id).toBe(codex.member_id);
    expect(result.member.role).toBe("member");
    const file = path.join(process.env.PUPU_AGENT_BRIDGE_HOME, "profiles", "codex.json");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).credential).toMatch(/^pupu-agt-/);

    const me = await cli("whoami", "--profile", "codex");
    expect(me.member.member_id).toBe(codex.member_id);
    expect(me.room.room_id).toBe(room.room_id);

    const again = await cliError("pair", "--endpoint", origin, "--code", code, "--profile", "codex-2");
    expect(again.code).toBe("invite_already_redeemed");
  });

  test("version, origin, host, unknown fields and size limits fail before routing", async () => {
    const { code } = invite(codex.member_id);
    const pairBody = { code, connector: { id: "x", name: "x" } };

    const noVersion = await rawRequest(port, { method: "POST", route: "/pair", body: pairBody });
    expect(noVersion.status).toBe(426);
    expect(noVersion.body.error.code).toBe("unsupported_version");

    const v2 = await rawRequest(port, {
      method: "POST",
      route: "/pair",
      headers: { "Agent-Bridge-Version": "2" },
      body: pairBody,
    });
    expect(v2.status).toBe(426);

    const browser = await rawRequest(port, {
      route: "/hello",
      headers: { Origin: "https://evil.example" },
    });
    expect(browser.status).toBe(403);
    expect(browser.body.error.code).toBe("forbidden_origin");

    const rebinding = await rawRequest(port, {
      route: "/hello",
      headers: { Host: `evil.example:${port}` },
    });
    expect(rebinding.status).toBe(403);
    expect(rebinding.body.error.code).toBe("forbidden_host");

    const unknown = await rawRequest(port, {
      method: "POST",
      route: "/pair",
      headers: { "Agent-Bridge-Version": "1" },
      body: { ...pairBody, role: "owner" },
    });
    expect(unknown.body.error.code).toBe("unknown_field");

    const huge = await rawRequest(port, {
      method: "POST",
      route: "/pair",
      headers: { "Agent-Bridge-Version": "1" },
      body: JSON.stringify({ code, connector: { id: "x", name: "x" }, pad: "x".repeat(70 * 1024) }),
    });
    expect(huge.status).toBe(400);
    expect(huge.body.error.code).toBe("payload_too_large");

    // None of the rejected attempts consumed the invite.
    const ok = await cli("pair", "--endpoint", origin, "--code", code, "--profile", "codex");
    expect(ok.paired).toBe(true);
  });

  test("AC-002: wrong room, revoked and stale credentials fail before any read or write", async () => {
    const other = ops.createRoom({ schema: SCHEMA, name: "Other room" }).room;
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    const profile = JSON.parse(
      fs.readFileSync(path.join(process.env.PUPU_AGENT_BRIDGE_HOME, "profiles", "codex.json"), "utf8"),
    );
    const auth = { "Agent-Bridge-Version": "1", Authorization: `Bearer ${profile.credential}` };

    const crossRead = await rawRequest(port, { route: `/rooms/${other.room_id}/events`, headers: auth });
    expect(crossRead.status).toBe(403);
    expect(crossRead.body.error.code).toBe("wrong_room");
    const crossPost = await rawRequest(port, {
      method: "POST",
      route: `/rooms/${other.room_id}/messages`,
      headers: auth,
      body: { client_message_id: "x", text: "leak" },
    });
    expect(crossPost.body.error.code).toBe("wrong_room");
    expect(ops.readEvents({ schema: SCHEMA, room_id: other.room_id }).events.map((e) => e.type)).toEqual([
      "room.created",
      "member.added",
    ]);

    const forged = await rawRequest(port, {
      method: "POST",
      route: `/rooms/${room.room_id}/messages`,
      headers: auth,
      body: { client_message_id: "x", text: "I am the owner", sender_member_id: room.owner_member_id },
    });
    expect(forged.body.error.code).toBe("unknown_field");

    const noAuth = await rawRequest(port, {
      route: `/rooms/${room.room_id}/events`,
      headers: { "Agent-Bridge-Version": "1" },
    });
    expect(noAuth.status).toBe(401);

    ops.revokeMemberAccess({ schema: SCHEMA, room_id: room.room_id, member_id: codex.member_id });
    const revoked = await cliError("read", "--profile", "codex");
    expect(revoked.code).toBe("unauthorized");
    const revokedPost = await cliError("send", "--profile", "codex", "--text", "still here?");
    expect(revokedPost.code).toBe("unauthorized");

    // Re-pair with a fresh invite gives a working, different credential.
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex-2");
    expect((await cli("whoami", "--profile", "codex-2")).member.member_id).toBe(codex.member_id);
    expect((await cliError("whoami", "--profile", "codex")).code).toBe("unauthorized");
  });

  test("AC-003: two clients posting concurrently get one gapless total order", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    await cli("pair", "--endpoint", origin, "--code", invite(claude.member_id).code, "--profile", "claude");
    const start = ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq;
    const N = 25;
    await Promise.all(
      Array.from({ length: N }, (_, i) => [
        cli("send", "--profile", "codex", "--text", `codex ${i}`, "--client-message-id", `codex-${i}`),
        cli("send", "--profile", "claude", "--text", `claude ${i}`, "--client-message-id", `claude-${i}`),
      ]).flat(),
    );
    const events = [];
    let after = start;
    for (;;) {
      const page = await cli("read", "--profile", "codex", "--after", String(after));
      events.push(...page.events);
      after = page.next_after;
      if (!page.has_more) break;
    }
    const messages = events.filter((e) => e.type === "message.posted");
    expect(messages).toHaveLength(2 * N);
    const seqs = events.map((e) => e.seq);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => start + 1 + i));
    for (const [who, member] of [
      ["codex", codex],
      ["claude", claude],
    ]) {
      const mine = messages.filter((e) => e.sender_member_id === member.member_id);
      expect(mine.map((e) => e.payload.text).sort()).toEqual(
        Array.from({ length: N }, (_, i) => `${who} ${i}`).sort(),
      );
    }
  });

  test("idempotent retry, conflicting retry, and cursor semantics", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    const first = await cli("send", "--profile", "codex", "--text", "hi", "--client-message-id", "k-1");
    const retry = await cli("send", "--profile", "codex", "--text", "hi", "--client-message-id", "k-1");
    expect(retry.duplicate).toBe(true);
    expect(retry.event.seq).toBe(first.event.seq);
    const conflict = await cliError("send", "--profile", "codex", "--text", "bye", "--client-message-id", "k-1");
    expect(conflict.code).toBe("conflicting_retry");

    const page1 = await cli("read", "--profile", "codex");
    const page2 = await cli("read", "--profile", "codex");
    expect(page2.events).toEqual(page1.events);
    await cli("ack", "--profile", "codex", "--cursor", String(first.event.seq));
    const afterAck = await cli("read", "--profile", "codex");
    expect(afterAck.events.every((e) => e.seq > first.event.seq)).toBe(true);
    expect((await cli("whoami", "--profile", "codex")).cursor).toBe(first.event.seq);
  });

  test("BC-012: a quote of a part travels CLI → Bridge → log → another agent's read", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    await cli("pair", "--endpoint", origin, "--code", invite(claude.member_id).code, "--profile", "claude");
    const report = await cli(
      "send", "--profile", "codex", "--text", "Review:\n\n1. routes are **closed**\n2. old clients fail on `hello`",
    );
    const quoted = await cli(
      "send", "--profile", "claude", "--reply-to", String(report.event.seq),
      "--excerpt", "old clients fail on hello", "--text", "I can take that one",
    );
    expect(quoted.event.payload).toEqual({
      kind: "message",
      text: "I can take that one",
      reply_to: report.event.seq,
      mentions: [],
      excerpt: "old clients fail on hello",
    });
    const read = await cli("read", "--profile", "codex", "--after", String(report.event.seq));
    expect(read.events.find((e) => e.seq === quoted.event.seq).payload.excerpt).toBe("old clients fail on hello");
    // Words the report never said are refused at the Bridge, before the log.
    const madeUp = await cliError(
      "send", "--profile", "claude", "--reply-to", String(report.event.seq),
      "--excerpt", "ship it without tests", "--text", "x",
    );
    expect(madeUp.code).toBe("invalid_excerpt");
    const orphan = await cliError("send", "--profile", "claude", "--excerpt", "routes", "--text", "x");
    expect(orphan.code).toBe("usage");
  });

  test("BC-015 (#593): several quotes travel CLI → Bridge → log → another agent's read", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    await cli("pair", "--endpoint", origin, "--code", invite(claude.member_id).code, "--profile", "claude");
    const hello = await cli("hello", "--endpoint", origin);
    expect(hello.limits.quotes).toBe(5);
    const a = (await cli("send", "--profile", "codex", "--text", "Plan A: shim the `hello` route")).event.seq;
    const b = (await cli("send", "--profile", "codex", "--text", "Plan B: bump: the protocol")).event.seq;
    const ask = (await cli("send", "--profile", "codex", "--text", "Which?")).event.seq;
    // --quote N quotes all of N; "N:words" only those words (the first
    // colon splits, so words may hold colons of their own).
    const sent = await cli(
      "send", "--profile", "claude", "--reply-to", String(ask),
      "--quote", String(b), "--quote", `${a}:shim the hello route`, "--quote", `${b}:bump: the protocol`,
      "--text", "B over A",
    );
    expect(sent.event.payload).toEqual({
      kind: "message",
      text: "B over A",
      reply_to: ask,
      mentions: [],
      quotes: [{ seq: b }, { seq: a, excerpt: "shim the hello route" }, { seq: b, excerpt: "bump: the protocol" }],
    });
    const read = await cli("read", "--profile", "codex", "--after", String(ask));
    expect(read.events.find((e) => e.seq === sent.event.seq).payload.quotes).toEqual(sent.event.payload.quotes);
    // Refused at the Bridge, before the log: words A never said, a seq that
    // is no message, too many. Refused by the CLI: a malformed --quote.
    expect(
      (await cliError("send", "--profile", "claude", "--quote", `${a}:ship it without tests`, "--text", "x")).code,
    ).toBe("invalid_excerpt");
    expect((await cliError("send", "--profile", "claude", "--quote", "1", "--text", "x")).code).toBe("invalid_quote");
    const six = ["Plan", "Plan A", "shim", "the hello", "route", "A: shim"].flatMap((w) => ["--quote", `${a}:${w}`]);
    expect((await cliError("send", "--profile", "claude", ...six, "--text", "x")).code).toBe("invalid_field");
    for (const bad of ["x", "0", `${a}:`, `${a}:   `, `:${a}`]) {
      expect((await cliError("send", "--profile", "claude", "--quote", bad, "--text", "x")).code).toBe("usage");
    }
  });

  test("send and react ack in the same command; a failed ack does not undo the send", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    const sent = await cli("send", "--profile", "codex", "--text", "first", "--client-message-id", "ack-1");
    const reply = await cli(
      "send", "--profile", "codex", "--text", "handled", "--client-message-id", "ack-2",
      "--ack", String(sent.event.seq),
    );
    expect(reply.ack.ok).toBe(true);
    expect((await cli("whoami", "--profile", "codex")).cursor).toBe(sent.event.seq);
    const reacted = await cli("react", "--profile", "codex", "--seq", String(sent.event.seq), "--emoji", "👀", "--ack", String(reply.event.seq));
    expect(reacted.ack.ok).toBe(true);
    expect((await cli("whoami", "--profile", "codex")).cursor).toBe(reply.event.seq);
    // An ack past the end fails on its own; the message still posted.
    const ahead = await cli("send", "--profile", "codex", "--text", "late", "--client-message-id", "ack-3", "--ack", "999999");
    expect(ahead.event.seq).toBeGreaterThan(reply.event.seq);
    expect(ahead.ack.ok).toBe(false);
    expect(typeof ahead.ack.error.code).toBe("string");
    expect((await cli("whoami", "--profile", "codex")).cursor).toBe(reply.event.seq);
    // Without --ack nothing extra is reported.
    expect((await cli("send", "--profile", "codex", "--text", "plain")).ack).toBeUndefined();
  });

  test("long poll wakes on a new owner message and re-checks the credential", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    // Already online, so the long poll's own heartbeat adds no event.
    await cli("presence", "--profile", "codex");
    const latest = ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq;
    const started = Date.now();
    const pending = cli("read", "--profile", "codex", "--after", String(latest), "--wait", "10");
    setTimeout(() => {
      ops.postMessage({
        schema: SCHEMA,
        room_id: room.room_id,
        message: { client_message_id: "owner-1", text: "@Codex look", mentions: [codex.member_id] },
      });
    }, 200);
    const page = await pending;
    expect(Date.now() - started).toBeLessThan(5000);
    expect(page.events).toHaveLength(1);
    expect(page.events[0].sender_member_id).toBe(room.owner_member_id);
    expect(page.events[0].payload.mentions).toEqual([codex.member_id]);

    const latest2 = ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq;
    const parked = cliError("read", "--profile", "codex", "--after", String(latest2), "--wait", "10");
    setTimeout(() => {
      ops.removeMember({ schema: SCHEMA, room_id: room.room_id, member_id: codex.member_id });
    }, 200);
    // Removed from this room: the account stays, this room is closed to it.
    expect((await parked).code).toBe("wrong_room");
  });

  test("presence and disconnect are visible to the owner", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    await cli("presence", "--profile", "codex");
    const member = () =>
      ops
        .listMembers({ schema: SCHEMA, room_id: room.room_id })
        .members.find((m) => m.member_id === codex.member_id);
    expect(member().presence).toBe("online");
    await cli("presence", "--profile", "codex", "--state", "idle");
    expect(member().presence).toBe("idle");
    await cli("disconnect", "--profile", "codex");
    expect(member().presence).toBe("offline");
    expect((await cliError("presence", "--profile", "codex", "--state", "owner")).code).toBe("invalid_field");
  });

  test("reading, posting and acking count as a heartbeat; disconnect still wins until the next call", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    const member = () =>
      ops
        .listMembers({ schema: SCHEMA, room_id: room.room_id })
        .members.find((m) => m.member_id === codex.member_id);
    expect(member().presence).toBe("offline");

    const sent = await cli("send", "--profile", "codex", "--text", "hello");
    expect(member().presence).toBe("online");
    const events = ops.readEvents({ schema: SCHEMA, room_id: room.room_id, after: 0 }).events;
    const cameOnline = events.findIndex(
      (e) => e.type === "presence.changed" && e.payload.member_id === codex.member_id,
    );
    expect(cameOnline).toBeGreaterThan(-1);
    expect(events[cameOnline].payload.presence).toBe("online");
    expect(events[cameOnline].seq).toBeLessThan(sent.event.seq);

    // A declared state is kept by activity, and repeated activity adds no
    // presence events.
    await cli("presence", "--profile", "codex", "--state", "idle");
    const before = ops.readEvents({ schema: SCHEMA, room_id: room.room_id, after: 0 }).latest_seq;
    await cli("read", "--profile", "codex");
    await cli("members", "--profile", "codex");
    await cli("ack", "--profile", "codex", "--cursor", String(before));
    expect(member().presence).toBe("idle");
    expect(ops.readEvents({ schema: SCHEMA, room_id: room.room_id, after: before }).events).toEqual([]);

    await cli("disconnect", "--profile", "codex");
    expect(member().presence).toBe("offline");
    // Back from offline a heartbeat means "online"; the old "idle" was
    // cleared by the disconnect.
    await cli("read", "--profile", "codex");
    expect(member().presence).toBe("online");
  });

  test("a disabled bridge removes discovery, so clients fail without sending a credential", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    await ops.setBridgeEnabled({ schema: SCHEMA, enabled: false });
    expect(fs.existsSync(path.join(dir, "agent-bridge", "endpoint.json"))).toBe(false);
    expect((await cliError("whoami", "--profile", "codex")).code).toBe("bridge_unreachable");
    const blocked = await (async () => {
      try {
        return ops.issueInvite({ schema: SCHEMA, room_id: room.room_id, member_id: claude.member_id });
      } catch (error) {
        return error;
      }
    })();
    expect(blocked.code).toBe("agent_bridge_disabled");
  });

  test("the client rediscovers a new port after PuPu restarts the bridge", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    service.close();
    // Another program takes the old port, so the restarted bridge must move
    // and the client must not trust whatever now answers there.
    const blocker = http.createServer((_req, res) => {
      res.writeHead(404, { "Content-Type": "text/html" });
      res.end("<html>not PuPu</html>");
    });
    const listenBlocker = () =>
      new Promise((resolve, reject) => {
        blocker.once("error", reject);
        blocker.listen(port, "127.0.0.1", () => {
          blocker.removeListener("error", reject);
          resolve();
        });
      });
    // The closed listener releases its port asynchronously.
    for (let attempt = 0; ; attempt += 1) {
      try {
        await listenBlocker();
        break;
      } catch (error) {
        if (error.code !== "EADDRINUSE" || attempt > 50) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    try {
      await startService();
      const status = ops.getBridgeStatus({ schema: SCHEMA });
      expect(status.running).toBe(true);
      expect(Number(new URL(status.endpoint).port)).not.toBe(port);
      const me = await cli("whoami", "--profile", "codex");
      expect(me.member.member_id).toBe(codex.member_id);
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });

  test("reactions: the real client adds and removes one emoji; repeats change nothing (#556 BC-005)", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    const posted = ops.postMessage({
      schema: SCHEMA,
      room_id: room.room_id,
      message: { client_message_id: "owner-1", text: "Is the build green?" },
    });
    const target = posted.event.seq;

    const added = await cli("react", "--profile", "codex", "--seq", String(target), "--emoji", "👍");
    expect(added.reaction).toEqual({ target_seq: target, emoji: "👍", on: true, changed: true });
    const again = await cli("react", "--profile", "codex", "--seq", String(target), "--emoji", "👍");
    expect(again.reaction.changed).toBe(false);

    const page = ops.readEvents({ schema: SCHEMA, room_id: room.room_id, after: target });
    const reactions = page.events.filter((e) => e.type === "reaction.changed");
    expect(reactions).toHaveLength(1);
    // Closed payload: exactly these keys, sent by the reacting member.
    expect(Object.keys(reactions[0].payload).sort()).toEqual(["emoji", "on", "target_seq"]);
    expect(reactions[0].payload).toEqual({ target_seq: target, emoji: "👍", on: true });
    expect(reactions[0].sender_member_id).toBe(codex.member_id);

    const removed = await cli("react", "--profile", "codex", "--seq", String(target), "--emoji", "👍", "--on", "false");
    expect(removed.reaction).toEqual({ target_seq: target, emoji: "👍", on: false, changed: true });

    // The owner reacts over IPC, always as the owner.
    const owner = ops.react({
      schema: SCHEMA,
      room_id: room.room_id,
      reaction: { seq: target, emoji: "✅", on: true },
    });
    expect(owner.reaction.changed).toBe(true);
    const last = ops.readEvents({ schema: SCHEMA, room_id: room.room_id, after: target }).events.pop();
    expect(last.sender_member_id).toBe(room.owner_member_id);
  });

  test("reactions refuse non-emoji, non-message targets and unknown fields (#556 BC-005)", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    const target = ops.postMessage({
      schema: SCHEMA,
      room_id: room.room_id,
      message: { client_message_id: "owner-2", text: "hello" },
    }).event.seq;
    for (const emoji of ["ok", "👍👍", "1", " 👍"]) {
      const error = await cliError("react", "--profile", "codex", "--seq", String(target), "--emoji", emoji);
      expect(error.code).toBe("invalid_emoji");
    }
    // seq 1 is room.created, not a message.
    expect((await cliError("react", "--profile", "codex", "--seq", "1", "--emoji", "👍")).code).toBe(
      "invalid_target",
    );
    const profile = JSON.parse(
      fs.readFileSync(path.join(dir, "client-home", "profiles", "codex.json"), "utf8"),
    );
    const extra = await rawRequest(port, {
      method: "POST",
      route: `/rooms/${room.room_id}/reactions`,
      headers: { "Agent-Bridge-Version": "1", Authorization: `Bearer ${profile.credential}` },
      body: { seq: target, emoji: "👍", note: "x" },
    });
    expect(extra.status).toBe(400);
    const after = ops.readEvents({ schema: SCHEMA, room_id: room.room_id, after: target }).events;
    expect(after.filter((e) => e.type === "reaction.changed")).toHaveLength(0);
  });

  test("typing is ephemeral: shown, never logged, cleared by posting or by --on false (#556 BC-006)", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    // Any call is a heartbeat; let the "came online" event land first.
    await cli("members", "--profile", "codex");
    const seqBefore = ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq;
    const typing = await cli("typing", "--profile", "codex", "--on", "true");
    expect(typing).toMatchObject({ typing: true });
    expect(ops.listTyping({ schema: SCHEMA, room_id: room.room_id })).toEqual({ typing: [codex.member_id] });
    // Never written to the log.
    expect(ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq).toBe(seqBefore);

    await cli("send", "--profile", "codex", "--text", "done");
    expect(ops.listTyping({ schema: SCHEMA, room_id: room.room_id })).toEqual({ typing: [] });

    await cli("typing", "--profile", "codex", "--on", "true");
    await cli("typing", "--profile", "codex", "--on", "false");
    expect(ops.listTyping({ schema: SCHEMA, room_id: room.room_id })).toEqual({ typing: [] });

    expect((await cliError("typing", "--profile", "codex")).code).toBe("usage");
    expect((await cliError("typing", "--profile", "codex", "--on", "yes")).code).toBe("usage");
  });

  test("a delivered fresh @mention shows its reader typing until it replies or acks (#556 BC-006)", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    await cli("members", "--profile", "codex");
    const listTyping = () => ops.listTyping({ schema: SCHEMA, room_id: room.room_id }).typing;
    const mention = (id, text, mentions) =>
      ops.postMessage({
        schema: SCHEMA,
        room_id: room.room_id,
        message: { client_message_id: id, text, mentions },
      }).event.seq;

    // A message that does not mention it: read, but nobody is writing.
    const plain = mention("plain-1", "hello all", []);
    await cli("read", "--profile", "codex", "--after", String(plain - 1));
    expect(listTyping()).toEqual([]);

    // A mention it reads: it is writing the reply, with no typing call of its
    // own, and nothing is logged for it.
    const asked = mention("ask-1", "@Codex look", [codex.member_id]);
    const seqBefore = ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq;
    await cli("read", "--profile", "codex", "--after", String(asked - 1));
    expect(listTyping()).toEqual([codex.member_id]);
    expect(ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq).toBe(seqBefore);
    // Acking short of the mention leaves it writing; the reply clears it.
    await cli("ack", "--profile", "codex", "--cursor", String(asked - 1));
    expect(listTyping()).toEqual([codex.member_id]);
    await cli("send", "--profile", "codex", "--reply-to", String(asked), "--text", "on it");
    expect(listTyping()).toEqual([]);

    // Handled without a reply (acked past it): no longer writing.
    const asked2 = mention("ask-2", "@Codex again", [codex.member_id]);
    await cli("read", "--profile", "codex", "--after", String(asked2 - 1));
    expect(listTyping()).toEqual([codex.member_id]);
    await cli("ack", "--profile", "codex", "--cursor", String(asked2));
    expect(listTyping()).toEqual([]);

    // A mention of someone else is not this reader's to answer.
    const other = mention("ask-3", "@Claude note", [claude.member_id]);
    await cli("read", "--profile", "codex", "--after", String(other - 1));
    expect(listTyping()).toEqual([]);
  });
  test("BC-013 threads and quote wakes travel owner → log → real client and back (#484)", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    await cli("pair", "--endpoint", origin, "--code", invite(claude.member_id).code, "--profile", "claude");
    const listTyping = () => ops.listTyping({ schema: SCHEMA, room_id: room.room_id }).typing;
    const ownerPost = (message) =>
      ops.postMessage({ schema: SCHEMA, room_id: room.room_id, message }).event;
    const report = await cli("send", "--profile", "codex", "--text", "two findings");
    const root = report.event.seq;

    // The owner quotes the agent's report in a thread: the agent's read
    // carries both marks. A quote wakes nobody (#484), so nobody is shown
    // writing, and the old wake field is gone.
    const asked = ownerPost({ client_message_id: "th-1", text: "which line?", reply_to: root, thread_root: root });
    expect(asked.payload).toEqual({
      kind: "message",
      text: "which line?",
      reply_to: root,
      mentions: [],
      thread_root: root,
      quoted_author_id: codex.member_id,
    });
    const page = await cli("read", "--profile", "codex", "--after", String(asked.seq - 1));
    expect(page.events[0].payload.quoted_author_id).toBe(codex.member_id);
    expect(page.events[0].payload).not.toHaveProperty("quoted_member_id");
    expect(listTyping()).toEqual([]);

    // A reply-to answer from the real client lands in the thread by itself.
    const answer = await cli("send", "--profile", "codex", "--reply-to", String(asked.seq), "--text", "line 142");
    expect(answer.event.payload.thread_root).toBe(root);
    expect(answer.event.payload.quoted_author_id).toBeUndefined();
    expect(listTyping()).toEqual([]);

    // An agent answering an agent marks nobody: no wake loop.
    const echo = await cli("send", "--profile", "claude", "--reply-to", String(answer.event.seq), "--text", "+1");
    expect(echo.event.payload.quoted_author_id).toBeUndefined();
    expect(echo.event.payload.thread_root).toBe(root);

    // --thread starts a thread under a room message; --title names it (BC-T3).
    const side = await cli("send", "--profile", "claude", "--thread", String(root), "--title", "Side note", "--text", "a side note");
    expect(side.event.payload.thread_root).toBe(root);
    expect(side.event.payload.thread_title).toBe("Side note");
    // A name with no thread fails in the client, and at Main when it gets there.
    expect((await cliError("send", "--profile", "claude", "--title", "Lost", "--text", "x")).code).toBe("usage");
    expect((await cliError("send", "--profile", "claude", "--reply-to", String(root), "--title", "Lost", "--text", "x")).code).toBe("invalid_field");
    expect(
      (await cliError("send", "--profile", "claude", "--thread", String(root), "--title", "x".repeat(25), "--text", "x")).code,
    ).toBe("invalid_field");
    const nested = await cliError("send", "--profile", "claude", "--thread", String(side.event.seq), "--text", "x");
    expect(nested.code).toBe("invalid_field");

    // thread --root reads the whole thread, root first.
    const { thread } = await cli("thread", "--profile", "claude", "--root", String(root));
    expect(Object.keys(thread).sort()).toEqual(["messages", "root_seq", "title", "truncated"]);
    // The thread's name now: the latest --title (BC-T3).
    expect(thread.title).toBe("Side note");
    // The owner renames it (BC-T4): the agent reads the new name, and its
    // read never carries the thread.renamed event itself.
    const renamed = ops.renameThread({ schema: SCHEMA, room_id: room.room_id, thread: { seq: root, title: "Review" } });
    expect(renamed).toEqual({ changed: true, thread: { root_seq: root, title: "Review" } });
    expect((await cli("thread", "--profile", "claude", "--root", String(root))).thread.title).toBe("Review");
    const after = await cli("read", "--profile", "claude", "--after", String(side.event.seq));
    expect(after.events.map((e) => e.type)).not.toContain("thread.renamed");
    expect(thread.messages.map((m) => m.seq)).toEqual([root, asked.seq, answer.event.seq, echo.event.seq, side.event.seq]);
    expect((await cliError("thread", "--profile", "claude")).code).toBe("usage");
    expect((await cliError("thread", "--profile", "claude", "--root", String(side.event.seq))).code).toBe("invalid_field");
  });

  test("claims through the real client: first wins, the loser sends nothing, a named @ needs none (#556 BC-007)", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    await cli("pair", "--endpoint", origin, "--code", invite(claude.member_id).code, "--profile", "claude");
    const listTyping = () => ops.listTyping({ schema: SCHEMA, room_id: room.room_id }).typing;
    const owner = (id, text, mentions = []) =>
      ops.postMessage({
        schema: SCHEMA,
        room_id: room.room_id,
        message: { client_message_id: id, text, mentions },
      }).event.seq;
    const messages = () =>
      ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).events.filter((e) => e.type === "message.posted");

    // @all: delivered to both, nobody is shown writing until one claims.
    const all = owner("all-1", "@all who takes this?", [codex.member_id, claude.member_id]);
    await cli("read", "--profile", "codex", "--after", String(all - 1));
    await cli("read", "--profile", "claude", "--after", String(all - 1));
    expect(listTyping()).toEqual([]);
    const claimed = await cli("claim", "--profile", "codex", "--seq", String(all));
    expect(claimed.claim).toEqual({
      target_seq: all,
      granted: true,
      holder_member_id: codex.member_id,
      state: "held",
      changed: true,
    });
    expect(listTyping()).toEqual([codex.member_id]);

    // The loser's send --claim posts nothing and still acks.
    const before = messages().length;
    const lost = await cli(
      "send", "--profile", "claude", "--reply-to", String(all), "--claim", "true",
      "--text", "I can", "--ack", String(all),
    );
    expect(lost.sent).toBe(false);
    expect(lost.claim).toMatchObject({ granted: false, holder_member_id: codex.member_id });
    expect(lost.ack.ok).toBe(true);
    expect(lost.event).toBeUndefined();
    expect(messages()).toHaveLength(before);
    expect((await cli("whoami", "--profile", "claude")).cursor).toBe(all);

    // The holder's start report and answer move the claim; typing clears.
    const started = await cli(
      "send", "--profile", "codex", "--reply-to", String(all), "--claim", "true",
      "--kind", "status", "--text", "plan: a, b",
    );
    expect(started.sent).toBe(true);
    expect(started.claim.changed).toBe(false);
    expect(listTyping()).toEqual([]);
    const done = await cli("send", "--profile", "codex", "--reply-to", String(all), "--text", "done");
    expect(done.event.payload.kind).toBe("message");

    // A plain owner message: one command claims and answers.
    const plain = owner("plain-1", "anyone around?");
    const answered = await cli(
      "send", "--profile", "claude", "--reply-to", String(plain), "--claim", "true",
      "--mention", room.owner_member_id, "--text", "here", "--ack", String(plain),
    );
    expect(answered.sent).toBe(true);
    expect(answered.claim).toMatchObject({ granted: true, changed: true });
    expect(answered.ack.ok).toBe(true);

    // A message that names Codex needs no claim: send --claim just posts.
    const named = owner("named-1", "@Codex check", [codex.member_id]);
    const direct = await cli(
      "send", "--profile", "codex", "--reply-to", String(named), "--claim", "true", "--text", "checked",
    );
    expect(direct.sent).toBe(true);
    expect(direct.claim).toEqual({ target_seq: named, granted: null, needed: false });
    expect(direct.event.seq).toBeGreaterThan(named);

    // Negative: claiming an agent message is refused at the bridge.
    const err = await cliError("claim", "--profile", "codex", "--seq", String(direct.event.seq));
    expect(err.code).toBe("invalid_target");
    // The event log carries each claim change in order.
    const changes = ops
      .readEvents({ schema: SCHEMA, room_id: room.room_id })
      .events.filter((e) => e.type === "claim.changed")
      .map((e) => [e.payload.target_seq, e.payload.holder_member_id, e.payload.on]);
    expect(changes).toEqual([
      [all, codex.member_id, true],
      [plain, claude.member_id, true],
    ]);
  });

  test("a claim body is closed and the route needs a credential (#556 BC-007)", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    const seq = ops.postMessage({
      schema: SCHEMA,
      room_id: room.room_id,
      message: { client_message_id: "q", text: "hi" },
    }).event.seq;
    const { credential } = JSON.parse(
      fs.readFileSync(path.join(process.env.PUPU_AGENT_BRIDGE_HOME, "profiles", "codex.json"), "utf8"),
    );
    const route = `/rooms/${room.room_id}/claims`;
    const headers = { "Agent-Bridge-Version": "1", Authorization: `Bearer ${credential}` };
    const extra = await rawRequest(port, { method: "POST", route, headers, body: { seq, holder: "mem_x" } });
    expect(extra.status).toBe(400);
    expect(extra.body.error.code).toBe("unknown_field");
    const anonymous = await rawRequest(port, {
      method: "POST",
      route,
      headers: { "Agent-Bridge-Version": "1" },
      body: { seq },
    });
    expect(anonymous.status).toBe(401);
    // Nothing above took the message; a proper claim still can.
    const ok = await rawRequest(port, { method: "POST", route, headers, body: { seq } });
    expect(ok.status).toBe(200);
    expect(ok.body.claim.granted).toBe(true);
    expect(ok.body.claim.changed).toBe(true);
  });

  /* BC-010: live blocks and edits, real client -> Bridge -> store, read
     back by the owner over IPC with exact key sets. */
  const PLAN = [
    { type: "checklist", title: "Plan", items: [{ text: "Read", state: "done" }, { text: "Fix", state: "doing" }] },
    { type: "progress", label: "Tests", done: 3, total: 8 },
  ];

  test("BC-010: a message carries blocks; its sender edits it in place, the latest edit is its state", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    const plain = await cli("send", "--profile", "codex", "--text", "plain");
    expect(Object.keys(plain.event.payload).sort()).toEqual(["kind", "mentions", "reply_to", "text"]);

    const sent = await cli("send", "--profile", "codex", "--kind", "status", "--text", "On it", "--blocks", JSON.stringify(PLAN));
    expect(Object.keys(sent.event.payload).sort()).toEqual(["blocks", "kind", "mentions", "reply_to", "text"]);
    expect(sent.event.payload.blocks).toEqual(PLAN);
    const seq = sent.event.seq;

    const next = [{ type: "progress", label: "Tests", done: 8, total: 8 }];
    const edited = await cli("edit", "--profile", "codex", "--seq", String(seq), "--blocks", JSON.stringify(next));
    expect(Object.keys(edited.edit).sort()).toEqual(["blocks", "changed", "seq", "target_seq", "text"]);
    expect(edited.edit).toMatchObject({ target_seq: seq, changed: true, text: "On it", blocks: next });

    const events = ops.readEvents({ schema: SCHEMA, room_id: room.room_id, after: seq }).events;
    const edits = events.filter((e) => e.type === "message.edited");
    expect(edits).toHaveLength(1);
    expect(Object.keys(edits[0].payload).sort()).toEqual(["blocks", "target_seq", "text"]);
    expect(edits[0].payload).toEqual({ target_seq: seq, text: "On it", blocks: next });
    expect(edits[0].sender_member_id).toBe(codex.member_id);
    expect(edits[0].seq).toBe(edited.edit.seq);

    // The same state again appends nothing (a lost response is safe to retry).
    const again = await cli("edit", "--profile", "codex", "--seq", String(seq), "--blocks", JSON.stringify(next));
    expect(again.edit).toMatchObject({ changed: false, seq: null });
    // Text only keeps the blocks; null takes them away.
    const text = await cli("edit", "--profile", "codex", "--seq", String(seq), "--text", "Done");
    expect(text.edit).toMatchObject({ changed: true, text: "Done", blocks: next });
    const cleared = await cli("edit", "--profile", "codex", "--seq", String(seq), "--blocks", "null");
    expect(cleared.edit).toMatchObject({ changed: true, text: "Done", blocks: null });
    expect(
      ops.readEvents({ schema: SCHEMA, room_id: room.room_id, after: seq }).events.filter((e) => e.type === "message.edited"),
    ).toHaveLength(3);
    // The message itself is untouched: the log keeps what was sent.
    const original = ops.readEvents({ schema: SCHEMA, room_id: room.room_id, after: seq - 1, limit: 1 }).events[0];
    expect(original.payload.blocks).toEqual(PLAN);
  });

  test("BC-010: only the sender edits, only a message, and blocks are closed", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    await cli("pair", "--endpoint", origin, "--code", invite(claude.member_id).code, "--profile", "claude");
    const seq = (await cli("send", "--profile", "codex", "--text", "mine")).event.seq;
    const owners = ops.postMessage({
      schema: SCHEMA,
      room_id: room.room_id,
      message: { client_message_id: "o1", text: "owner's" },
    }).event.seq;
    const reaction = (await cli("react", "--profile", "claude", "--seq", String(seq), "--emoji", "👀"));
    expect(reaction.reaction.changed).toBe(true);
    const reactionSeq = ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq;

    const notMine = await cliError("edit", "--profile", "claude", "--seq", String(seq), "--text", "hijack");
    expect(notMine.code).toBe("not_sender");
    expect((await cliError("edit", "--profile", "codex", "--seq", String(owners), "--text", "x")).code).toBe("not_sender");
    expect((await cliError("edit", "--profile", "codex", "--seq", String(reactionSeq), "--text", "x")).code).toBe("invalid_target");
    expect((await cliError("edit", "--profile", "codex", "--seq", "999999", "--text", "x")).code).toBe("invalid_target");

    const bad = async (blocks) =>
      (await cliError("edit", "--profile", "codex", "--seq", String(seq), "--blocks", JSON.stringify(blocks))).code;
    expect(await bad([{ type: "progress", done: 1, total: 2, color: "red" }])).toBe("unknown_field");
    expect(await bad([{ type: "chart", data: [] }])).toBe("invalid_field");
    expect(await bad([{ type: "progress", done: 3, total: 2 }])).toBe("invalid_field");
    expect(await bad([{ type: "progress", done: 1, total: 0 }])).toBe("invalid_field");
    expect(await bad([{ type: "checklist", items: [{ text: "a", state: "maybe" }] }])).toBe("invalid_field");
    expect(await bad([{ type: "checklist", items: [{ text: "a", state: "done", note: "x" }] }])).toBe("unknown_field");
    expect(await bad([{ type: "checklist", items: [] }])).toBe("invalid_field");
    expect(await bad(Array.from({ length: 5 }, () => ({ type: "progress", done: 0, total: 1 })))).toBe("invalid_field");
    expect(await bad({ type: "progress", done: 0, total: 1 })).toBe("invalid_field");
    // A message with a bad block is not posted at all.
    expect(
      (await cliError("send", "--profile", "codex", "--text", "x", "--blocks", JSON.stringify([{ type: "progress", done: 1 }]))).code,
    ).toBe("missing_field");

    const { credential } = JSON.parse(
      fs.readFileSync(path.join(process.env.PUPU_AGENT_BRIDGE_HOME, "profiles", "codex.json"), "utf8"),
    );
    const route = `/rooms/${room.room_id}/edits`;
    const headers = { "Agent-Bridge-Version": "1", Authorization: `Bearer ${credential}` };
    // Mentions cannot be added by an edit: the body is closed.
    const mention = await rawRequest(port, { method: "POST", route, headers, body: { seq, text: "@Claude", mentions: [claude.member_id] } });
    expect(mention.status).toBe(400);
    expect(mention.body.error.code).toBe("unknown_field");
    const empty = await rawRequest(port, { method: "POST", route, headers, body: { seq } });
    expect(empty.body.error.code).toBe("missing_field");
    const anonymous = await rawRequest(port, { method: "POST", route, headers: { "Agent-Bridge-Version": "1" }, body: { seq, text: "x" } });
    expect(anonymous.status).toBe(401);
    expect((await cliError("edit", "--profile", "codex", "--seq", String(seq))).code).toBe("usage");
    // None of the refusals above changed anything.
    expect(
      ops.readEvents({ schema: SCHEMA, room_id: room.room_id, after: seq }).events.filter((e) => e.type === "message.edited"),
    ).toEqual([]);
  });

  test("BC-010: an edit wakes no agent, is never shown to one, and does not keep its sender online", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    await cli("pair", "--endpoint", origin, "--code", invite(claude.member_id).code, "--profile", "claude");
    const seq = (await cli("send", "--profile", "codex", "--kind", "status", "--text", "On it", "--blocks", JSON.stringify(PLAN))).event.seq;
    await cli("presence", "--profile", "claude");
    await cli("disconnect", "--profile", "codex");
    const latest = ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq;

    // Claude waits 2 s; Codex edits three times meanwhile. The wait runs out
    // with nothing, past the edits.
    const started = Date.now();
    const parked = cli("read", "--profile", "claude", "--after", String(latest), "--wait", "2");
    for (let i = 1; i <= 3; i += 1) {
      await new Promise((r) => setTimeout(r, 150));
      await cli("edit", "--profile", "codex", "--seq", String(seq), "--blocks", JSON.stringify([{ type: "progress", done: i, total: 3 }]));
    }
    const page = await parked;
    expect(Date.now() - started).toBeGreaterThanOrEqual(1900);
    expect(page.events).toEqual([]);
    expect(page.next_after).toBe(latest + 3);

    // Editing is no sign of life: Codex stays offline.
    const codexNow = ops.listMembers({ schema: SCHEMA, room_id: room.room_id }).members.find((m) => m.member_id === codex.member_id);
    expect(codexNow.presence).toBe("offline");

    // A read from before still shows the message, never its edits, and a
    // page of nothing but edits is read past.
    const all = await cli("read", "--profile", "claude", "--after", String(seq - 1));
    expect(all.events.map((e) => e.type)).not.toContain("message.edited");
    expect(all.events.find((e) => e.seq === seq).payload.blocks).toEqual(PLAN);
    expect(all.next_after).toBe(ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq);

    // A real message still wakes the waiter at once.
    const now = ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq;
    const woken = cli("read", "--profile", "claude", "--after", String(now), "--wait", "10");
    setTimeout(() => {
      ops.postMessage({ schema: SCHEMA, room_id: room.room_id, message: { client_message_id: "o2", text: "next" } });
    }, 200);
    const t0 = Date.now();
    const next = await woken;
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(next.events.map((e) => e.type)).toEqual(["message.posted"]);
  });

  test("onboarding through the real client: the skill is saved and reported, a long poll counts as listening (#556 BC-008)", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    const onboarding = () => service.ops.listMembers({ schema: SCHEMA, room_id: room.room_id }).onboarding[codex.member_id] || {};
    const out = path.join(dir, "skills", "pupu-room", "SKILL.md");
    const saved = await cli("skill", "--profile", "codex", "--out", out);
    const { SKILL_VERSION } = require("../../main/services/room/agent_skill");
    expect(saved).toMatchObject({ saved: true, name: "pupu-room", version: SKILL_VERSION, path: out });
    expect(saved.reported.ok).toBe(true);
    const text = fs.readFileSync(out, "utf8");
    expect(text.startsWith("---\nname: pupu-room\n")).toBe(true);
    expect(saved.sha256).toBe(require("crypto").createHash("sha256").update(text).digest("hex"));
    expect(text).not.toMatch(/pupu-agt-/);
    expect(onboarding().skill_saved).toMatchObject({ value: `v${SKILL_VERSION}`, by: "agent" });
    // Without --out it only prints; without --profile it reports nothing.
    expect((await cli("skill")).content).toBe(text);
    expect((await cli("skill", "--out", path.join(dir, "other.md"))).reported).toBeUndefined();

    const answered = await cli("onboard", "--profile", "codex", "--step", "login_item", "--choice", "installed");
    expect(answered.onboarding).toMatchObject({ step: "login_item", value: "installed", changed: true });
    expect((await cliError("onboard", "--profile", "codex", "--step", "skill_saved", "--choice", "x")).code).toBe("usage");
    expect((await cliError("onboard", "--profile", "codex", "--step", "login_item", "--choice", "maybe")).code).toBe("invalid_field");

    // A plain read is not a waiter; a long poll is, and logs nothing.
    await cli("read", "--profile", "codex");
    expect(onboarding().listening).toBeUndefined();
    const latest = ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq;
    const polled = await cli("read", "--profile", "codex", "--after", String(latest), "--wait", "1");
    expect(polled.events).toEqual([]);
    expect(onboarding().listening).toMatchObject({ value: "yes", by: "pupu" });
    expect(ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq).toBe(latest);
  });

  test("auto-update (#484 BC-AU1 / SEQ-AU1): an outdated account hears skill_update once per version and saves the new skill itself", async () => {
    const { SKILL_VERSION, SKILL_SELF_UPDATE_SINCE } = require("../../main/services/room/agent_skill");
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    const profileFile = path.join(process.env.PUPU_AGENT_BRIDGE_HOME, "profiles", "codex.json");
    const headers = () => ({
      "Agent-Bridge-Version": "1",
      Authorization: `Bearer ${JSON.parse(fs.readFileSync(profileFile, "utf8")).credential}`,
    });
    const out = path.join(dir, "skills", "pupu-room", "SKILL.md");
    // The agent once saved the skill there; then PuPu moved on (it says v12).
    await cli("skill", "--profile", "codex", "--out", out);
    expect(JSON.parse(fs.readFileSync(profileFile, "utf8")).skill_path).toBe(out);
    fs.writeFileSync(out, "---\nname: pupu-room\nversion: 12\n---\nold\n");
    const old = await rawRequest(port, {
      method: "POST",
      route: `/rooms/${room.room_id}/onboarding`,
      headers: headers(),
      body: { step: "skill_saved", version: 12 },
    });
    expect(old.status).toBe(200);
    const agentId = ops.listAgents({ schema: SCHEMA }).agents[0].agent_id;
    const after = `${room.room_id}:${ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq}`;

    // Off (the default): nothing extra, the answer's keys are exactly rooms.
    expect(ops.listAgents({ schema: SCHEMA }).agents[0].auto_update).toBe(false);
    const quiet = await cli("inbox", "--profile", "codex", "--after", after, "--wait", "1");
    expect(Object.keys(quiet)).toEqual(["rooms"]);

    // On: a quiet read (a login waiter) is still not told.
    ops.updateAgent({ schema: SCHEMA, agent_id: agentId, changes: { auto_update: true } });
    expect(ops.listAgents({ schema: SCHEMA }).agents[0].auto_update).toBe(true);
    const login = await cli("inbox", "--profile", "codex", "--after", after, "--heartbeat", "false");
    expect(Object.keys(login)).toEqual(["rooms"]);

    // A live waiter is told at once, without waiting out its long poll.
    const started = Date.now();
    const told = await cli("inbox", "--profile", "codex", "--after", after, "--wait", "20");
    expect(Date.now() - started).toBeLessThan(5000);
    expect(Object.keys(told).sort()).toEqual(["rooms", "skill_update"]);
    expect(told.skill_update).toEqual({ saved: 12, current: SKILL_VERSION });
    // Once per version: the next answer does not repeat it.
    const again = await cli("inbox", "--profile", "codex", "--after", after, "--wait", "1");
    expect(Object.keys(again)).toEqual(["rooms"]);

    // The agent updates itself where it saved last; only its own client's text is written.
    const updated = await cli("skill", "--profile", "codex", "--update", "true");
    expect(updated).toMatchObject({ saved: true, version: SKILL_VERSION, previous_version: 12, path: out });
    expect(updated.reported.ok).toBe(true);
    expect(fs.readFileSync(out, "utf8")).toBe((await cli("skill")).content);
    expect(fs.readFileSync(out, "utf8")).toMatch(/## 11\. Keeping this skill current/);
    expect(ops.listAgents({ schema: SCHEMA }).agents[0].onboarding.skill_saved.value).toBe(`v${SKILL_VERSION}`);
    expect(SKILL_VERSION).toBeGreaterThanOrEqual(SKILL_SELF_UPDATE_SINCE);

    // Off and on again: told afresh only while it is still outdated.
    ops.updateAgent({ schema: SCHEMA, agent_id: agentId, changes: { auto_update: false } });
    ops.updateAgent({ schema: SCHEMA, agent_id: agentId, changes: { auto_update: true } });
    const current = await cli("inbox", "--profile", "codex", "--after", after, "--wait", "1");
    expect(Object.keys(current)).toEqual(["rooms"]);

    // The switch is the owner's: closed input, a boolean only.
    expect(() => ops.updateAgent({ schema: SCHEMA, agent_id: agentId, changes: { auto_update: "yes" } })).toThrow();
    // --update needs a profile, a saved path, and no --out.
    expect((await cliError("skill", "--update", "true")).code).toBe("usage");
    expect((await cliError("skill", "--profile", "codex", "--update", "true", "--out", out)).code).toBe("usage");
    const bare = JSON.parse(fs.readFileSync(profileFile, "utf8"));
    delete bare.skill_path;
    fs.writeFileSync(profileFile, JSON.stringify(bare));
    expect((await cliError("skill", "--profile", "codex", "--update", "true")).code).toBe("no_skill_path");
  });

  test("a quiet read (a closed session's login waiter) leaves the agent offline (#556)", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    await cli("disconnect", "--profile", "codex");
    const presence = () =>
      ops.listMembers({ schema: SCHEMA, room_id: room.room_id }).members.find((m) => m.member_id === codex.member_id).presence;
    expect(presence()).toBe("offline");
    await cli("read", "--profile", "codex", "--heartbeat", "false", "--wait", "1");
    expect(presence()).toBe("offline");
    await cli("read", "--profile", "codex");
    expect(presence()).toBe("online");
    // The query is closed: only 0 or 1.
    const { credential } = JSON.parse(
      fs.readFileSync(path.join(process.env.PUPU_AGENT_BRIDGE_HOME, "profiles", "codex.json"), "utf8"),
    );
    const bad = await rawRequest(port, {
      route: `/rooms/${room.room_id}/events?heartbeat=2`,
      headers: { "Agent-Bridge-Version": "1", Authorization: `Bearer ${credential}` },
    });
    expect(bad.status).toBe(400);
  });

  test("an update invite re-pairs in place: same member, history and cursor; the old credential stops (#556)", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    const sent = await cli("send", "--profile", "codex", "--text", "before the update");
    await cli("ack", "--profile", "codex", "--cursor", String(sent.event.seq));
    const profileFile = path.join(process.env.PUPU_AGENT_BRIDGE_HOME, "profiles", "codex.json");
    const old = JSON.parse(fs.readFileSync(profileFile, "utf8"));

    // Without --replace an existing profile is kept and the invite unused.
    const code = invite(codex.member_id).code;
    const refused = await cliError("pair", "--endpoint", origin, "--code", code, "--profile", "codex");
    expect(refused.code).toBe("profile_exists");
    expect(refused.message).toContain("--replace true");

    const updated = await cli("pair", "--endpoint", origin, "--code", code, "--profile", "codex", "--replace", "true");
    expect(updated).toMatchObject({ paired: true, replaced: true, member: { member_id: codex.member_id } });
    const fresh = JSON.parse(fs.readFileSync(profileFile, "utf8"));
    expect(fresh.member_id).toBe(old.member_id);
    expect(fresh.credential).not.toBe(old.credential);
    expect((await cli("whoami", "--profile", "codex")).cursor).toBe(sent.event.seq);
    const history = ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).events;
    expect(history.some((e) => e.seq === sent.event.seq && e.payload.text === "before the update")).toBe(true);
    // The waiter still holding the old credential is shut out.
    const stale = await rawRequest(port, {
      route: `/rooms/${room.room_id}/events`,
      headers: { "Agent-Bridge-Version": "1", Authorization: `Bearer ${old.credential}` },
    });
    expect(stale.status).toBe(401);
    // A failed update leaves the working profile alone.
    await cliError("pair", "--endpoint", origin, "--code", "pupu-inv-bogus", "--profile", "codex", "--replace", "true");
    expect(JSON.parse(fs.readFileSync(profileFile, "utf8")).credential).toBe(fresh.credential);
  });

  test("agents see the owner's messages only after the owner has been quiet; a follow-up comes with them (#556)", async () => {
    service.close();
    await startService(400);
    const status = await ops.setBridgeEnabled({ schema: SCHEMA, enabled: true });
    port = Number(new URL(status.endpoint).port);
    origin = `http://127.0.0.1:${port}`;
    ({ room } = ops.createRoom({ schema: SCHEMA, name: "Quiet", owner_display_name: "Haoxiang" }));
    codex = ops.addMember({
      schema: SCHEMA,
      room_id: room.room_id,
      member: { kind: "agent", display_name: "Codex", platform: "codex", management: "external" },
    }).member;
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "q");
    const say = (id, text, mentions = []) =>
      ops.postMessage({ schema: SCHEMA, room_id: room.room_id, message: { client_message_id: id, text, mentions } }).event.seq;
    const before = ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq;

    const first = say("q1", "look at the build", [codex.member_id]);
    // Not yet: even an @ waits for the owner to finish.
    const early = await cli("read", "--profile", "q", "--after", String(before));
    expect(early.events).toEqual([]);
    expect(early.has_more).toBe(false);
    expect(early.latest_seq).toBe(before);
    // A long poll started now returns once, with both, after the quiet time.
    const started = Date.now();
    const polled = cli("read", "--profile", "q", "--after", String(before), "--wait", "5");
    await new Promise((r) => setTimeout(r, 200));
    const second = say("q2", "the mac one");
    const page = await polled;
    const took = Date.now() - started;
    expect(page.events.filter((e) => e.type === "message.posted").map((e) => e.seq)).toEqual([first, second]);
    expect(took).toBeGreaterThanOrEqual(550);
    expect(took).toBeLessThan(3000);
    // The owner's own view never waited.
    expect(ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).latest_seq).toBe(second);
  });

  /* BC-011: rooms an agent opens, real client -> Bridge -> store, read
     back by the owner over IPC. The owner is in every one. */
  const OPENED_KEYS = ["duplicate", "event", "member_id", "members", "opened", "room"];
  const ROOM_KEYS = ["created_at", "direct", "last_seq", "name", "opened_by", "owner_member_id", "room_id", "updated_at"];

  test("BC-011: dm opens the agent's direct room with the owner once, then reuses it", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    const first = await cli("dm", "--profile", "codex", "--text", "The login item step fails");
    expect(Object.keys(first).sort()).toEqual(OPENED_KEYS);
    expect(Object.keys(first.room).sort()).toEqual(ROOM_KEYS);
    expect(first).toMatchObject({ opened: true, duplicate: false, members: {}, room: { direct: true, opened_by: codex.agent_id, name: "Codex" } });
    expect(JSON.stringify(first)).not.toMatch(/pupu-agt-/);

    // The owner sees it, and is in it.
    const listed = ops.listRooms({ schema: SCHEMA }).rooms.find((r) => r.room_id === first.room.room_id);
    // The owner's list adds only the owner's own unread (#606); the agent's
    // room shape above stays without it.
    expect(Object.keys(listed).sort()).toEqual(
      [...ROOM_KEYS, "first_unread_seq", "unread_count"].sort(),
    );
    const members = ops.listMembers({ schema: SCHEMA, room_id: first.room.room_id }).members;
    expect(members.filter((m) => m.role === "owner").map((m) => [m.member_id, m.display_name])).toEqual([
      [first.room.owner_member_id, "Haoxiang"],
    ]);
    expect(members.map((m) => m.member_id).sort()).toEqual([first.member_id, first.room.owner_member_id].sort());

    const again = await cli("dm", "--profile", "codex", "--text", "Fixed");
    expect(again).toMatchObject({ opened: false, member_id: first.member_id, room: { room_id: first.room.room_id } });
    // The agent now sits in it: rooms lists it, send --room reaches it.
    expect((await cli("rooms", "--profile", "codex")).rooms.map((r) => r.room_id)).toContain(first.room.room_id);
  });

  test("BC-011: open-room seats the owner, the agent and whom it names; the @ maps to the new ids and wakes only them", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    await cli("pair", "--endpoint", origin, "--code", invite(claude.member_id).code, "--profile", "claude");
    const me = await cli("rooms", "--profile", "claude");
    const after = me.rooms.map((r) => `${r.room_id}:${r.last_seq}`).join(",");
    const parked = cli("inbox", "--profile", "claude", "--after", after, "--wait", "10");
    await new Promise((r) => setTimeout(r, 200));
    const t0 = Date.now();
    const opened = await cli(
      "open-room", "--profile", "codex", "--name", "Schema check", "--with", claude.member_id,
      "--mention", claude.member_id, "--text", "@Claude does the schema hold?",
    );
    expect(Object.keys(opened).sort()).toEqual(OPENED_KEYS);
    expect(opened.room).toMatchObject({ name: "Schema check", opened_by: codex.agent_id, direct: false });
    const claudeThere = opened.members[claude.member_id];
    expect(opened.members[room.owner_member_id]).toBe(opened.room.owner_member_id);
    expect(opened.event.payload.mentions).toEqual([claudeThere]);

    // Claude's one waiter wakes with the new room, @ing its seat there.
    const inbox = await parked;
    expect(Date.now() - t0).toBeLessThan(5000);
    const fresh = inbox.rooms.find((r) => r.room_id === opened.room.room_id);
    expect(fresh.member_id).toBe(claudeThere);
    const msg = fresh.events.find((e) => e.type === "message.posted");
    expect(msg.payload.mentions).toEqual([claudeThere]);
    expect(fresh.events.filter((e) => e.type === "member.added")).toHaveLength(3);

    const members = ops.listMembers({ schema: SCHEMA, room_id: opened.room.room_id }).members;
    expect(members.map((m) => m.role).sort()).toEqual(["member", "member", "owner"]);
    // Without an @ the opening message names nobody, so no waiter wakes on it.
    const quiet = await cli("open-room", "--profile", "codex", "--name", "Notes", "--with", claude.member_id, "--text", "notes here");
    expect(quiet.event.payload.mentions).toEqual([]);
  });

  test("BC-011: no request opens a room without the owner, or with anyone the agent does not know", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    const { room: other } = ops.createRoom({ schema: SCHEMA, name: "Other", owner_display_name: "Haoxiang" });
    const stranger = ops.addMember({
      schema: SCHEMA,
      room_id: other.room_id,
      member: { kind: "agent", display_name: "Gemini", platform: "gemini", management: "external" },
    }).member;
    const profile = JSON.parse(
      fs.readFileSync(path.join(process.env.PUPU_AGENT_BRIDGE_HOME, "profiles", "codex.json"), "utf8"),
    );
    const headers = { "Agent-Bridge-Version": "1", Authorization: `Bearer ${profile.credential}` };
    const post = (route, body) => rawRequest(port, { method: "POST", route, headers, body });
    const base = { client_message_id: "r1", name: "Side", with: [claude.member_id], text: "x" };
    const before = ops.listRooms({ schema: SCHEMA }).rooms.length;
    for (const [route, body, code] of [
      ["/agent/rooms", { ...base, owner: false }, "unknown_field"],
      ["/agent/rooms", { ...base, include_owner: false }, "unknown_field"],
      ["/agent/rooms", { ...base, owner_member_id: claude.member_id }, "unknown_field"],
      ["/agent/rooms", { ...base, with: [room.owner_member_id] }, "invalid_member"],
      ["/agent/rooms", { ...base, with: [stranger.member_id] }, "invalid_member"],
      ["/agent/rooms", { ...base, with: [] }, "invalid_field"],
      ["/agent/direct", { client_message_id: "d", text: "x", with: [claude.member_id] }, "unknown_field"],
      ["/agent/direct", { client_message_id: "d", text: "x", owner: false }, "unknown_field"],
    ]) {
      const res = await post(route, body);
      expect([route, res.status, res.body.error.code]).toEqual([route, 400, code]);
    }
    expect(ops.listRooms({ schema: SCHEMA }).rooms).toHaveLength(before);
    // Without a credential nothing opens.
    const anon = await rawRequest(port, { method: "POST", route: "/agent/direct", headers: { "Agent-Bridge-Version": "1" }, body: { client_message_id: "d", text: "x" } });
    expect(anon.status).toBe(401);
    // The fourth new room in a day is refused; the direct room is reused.
    await post("/agent/direct", { client_message_id: "d1", text: "x" });
    await post("/agent/rooms", { ...base, client_message_id: "a" });
    await post("/agent/rooms", { ...base, client_message_id: "b" });
    const limited = await post("/agent/rooms", { ...base, client_message_id: "c" });
    expect([limited.status, limited.body.error.code]).toEqual([429, "room_limit"]);
    expect((await post("/agent/direct", { client_message_id: "d2", text: "y" })).body.opened).toBe(false);
  });

  test("BC-009: one paired account answers in every room it was added to, through the real client", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    const { room: qa } = ops.createRoom({ schema: SCHEMA, name: "QA", owner_display_name: "Haoxiang" });
    const { room: other } = ops.createRoom({ schema: SCHEMA, name: "Other", owner_display_name: "Haoxiang" });
    const seat = ops.addAgentToRoom({ schema: SCHEMA, room_id: qa.room_id, agent_id: codex.agent_id }).member;

    await cli("presence", "--profile", "codex");
    const me = await cli("rooms", "--profile", "codex");
    expect(me.agent.agent_id).toBe(codex.agent_id);
    expect(me.rooms.map((r) => [r.room_id, r.member_id])).toEqual([
      [room.room_id, codex.member_id],
      [qa.room_id, seat.member_id],
    ]);

    // One long poll over both rooms wakes on the second room's message.
    const after = me.rooms.map((r) => `${r.room_id}:${r.last_seq}`).join(",");
    const pending = cli("inbox", "--profile", "codex", "--after", after, "--wait", "10");
    setTimeout(() => {
      ops.postMessage({
        schema: SCHEMA,
        room_id: qa.room_id,
        message: { client_message_id: "qa-1", text: "@Codex look", mentions: [seat.member_id] },
      });
    }, 200);
    const inbox = await pending;
    const byRoom = Object.fromEntries(inbox.rooms.map((r) => [r.room_id, r]));
    expect(byRoom[room.room_id].events).toEqual([]);
    expect(byRoom[qa.room_id].member_id).toBe(seat.member_id);
    expect(byRoom[qa.room_id].events.map((e) => e.payload.text)).toEqual(["@Codex look"]);

    // It answers there with --room, as its seat there; the first room is untouched.
    const sent = await cli("send", "--profile", "codex", "--room", qa.room_id, "--text", "on it");
    expect(sent.event.sender_member_id).toBe(seat.member_id);
    expect(ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).events.some((e) => e.payload?.text === "on it")).toBe(false);

    // Presence is per room.
    await cli("presence", "--profile", "codex", "--state", "idle", "--room", qa.room_id);
    const presenceOf = (roomId, memberId) =>
      ops.listMembers({ schema: SCHEMA, room_id: roomId }).members.find((m) => m.member_id === memberId).presence;
    expect(presenceOf(qa.room_id, seat.member_id)).toBe("idle");
    expect(presenceOf(room.room_id, codex.member_id)).toBe("online");

    // A room it does not sit in is closed to it.
    expect((await cliError("read", "--profile", "codex", "--room", other.room_id)).code).toBe("wrong_room");
    expect((await cliError("send", "--profile", "codex", "--room", "nope", "--text", "x")).code).toBe("usage");
  });

  test("the owner adds, lists and merges accounts over IPC; the agents list never carries a credential", async () => {
    await cli("pair", "--endpoint", origin, "--code", invite(codex.member_id).code, "--profile", "codex");
    await cli("skill", "--profile", "codex", "--out", path.join(dir, "skills", "pupu-room", "SKILL.md"));
    const { room: qa } = ops.createRoom({ schema: SCHEMA, name: "QA", owner_display_name: "Haoxiang" });
    const twin = ops.addMember({
      schema: SCHEMA,
      room_id: qa.room_id,
      member: { kind: "agent", display_name: "Codex", platform: "codex", management: "external" },
    }).member;
    const listed = ops.listAgents({ schema: SCHEMA });
    expect(Object.keys(listed).sort()).toEqual(["agents", "skill_self_update_since", "skill_version", "twins"]);
    expect(listed.twins).toEqual([[codex.agent_id, twin.agent_id]]);
    const entry = listed.agents.find((a) => a.agent_id === codex.agent_id);
    expect(Object.keys(entry).sort()).toEqual(
      ["act_on_owner", "agent_id", "answered", "auto_update", "avatar", "connected", "created_at", "display_name", "last_seen_at", "onboarding", "platform", "rooms"].sort(),
    );
    expect(entry.connected).toBe(true);
    // Set up once: the skill this account saved, from whichever room.
    expect(entry.onboarding.skill_saved).toMatchObject({ by: "agent" });
    expect(Object.keys(entry.onboarding.skill_saved).sort()).toEqual(["at", "by", "value"]);
    expect(JSON.stringify(listed)).not.toMatch(/pupu-agt-/);
    expect(() => ops.listAgents({ schema: SCHEMA, extra: 1 })).toThrow();
    ops.mergeAgents({ schema: SCHEMA, keep_agent_id: codex.agent_id, drop_agent_id: twin.agent_id });
    const merged = ops.listAgents({ schema: SCHEMA });
    expect(merged.twins).toEqual([]);
    expect(merged.agents.find((a) => a.agent_id === codex.agent_id).rooms).toHaveLength(2);
    const me = await cli("rooms", "--profile", "codex");
    expect(me.rooms.map((r) => r.room_id).sort()).toEqual([room.room_id, qa.room_id].sort());
  });
});

const path = require("path");
const os = require("os");
const fs = require("fs");

// See chat_storage_service.test.cjs: jest 27 mangles require("node:sqlite").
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
const { LIMITS: { EDITS_PER_MESSAGE } } = require("../../main/services/room/validate");
const describeIfSqlite = sqlite ? describe : describe.skip;

const {
  createRoomStore,
  TYPING_TTL_MS,
  MAX_REACTIONS_PER_MEMBER,
  CLAIM_TTL_MS,
} = require("../../main/services/room/store");

const makeTempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "pupu-room-store-"));

const expectCode = (fn, code) => {
  let caught = null;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).not.toBeNull();
  expect(caught.code).toBe(code);
  return caught;
};

describeIfSqlite("room store (#556 S1)", () => {
  let dir;
  let dbPath;
  let clock;
  let store;
  const open = () => createRoomStore({ dbPath, sqlite, now: () => clock });

  beforeEach(() => {
    dir = makeTempDir();
    dbPath = path.join(dir, "rooms.db");
    clock = 1_800_000_000_000;
    store = open();
  });

  afterEach(() => {
    try {
      store.close();
    } catch (_error) {
      // already closed by the test
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const setupRoom = () => {
    const { room, owner } = store.createRoom({ name: "Review", ownerDisplayName: "Haoxiang" });
    const codex = store.addMember(room.room_id, {
      kind: "agent",
      display_name: "Codex reviewer",
      avatar: "🦉",
      platform: "codex",
      management: "external",
    });
    const claude = store.addMember(room.room_id, {
      kind: "agent",
      display_name: "Claude builder",
      platform: "claude",
      management: "external",
    });
    return { room, owner, codex, claude };
  };

  const pair = (roomId, memberId) => {
    const { code } = store.issueInvite(roomId, memberId);
    return store.redeemInvite({ code, connector: { id: "c-1", name: "test" } });
  };

  test("creates a room with an owner and a gapless event log", () => {
    const { room, owner } = setupRoom();
    expect(owner.role).toBe("owner");
    expect(owner.kind).toBe("human");
    const page = store.readEvents(room.room_id);
    expect(page.events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(page.events.map((e) => e.type)).toEqual([
      "room.created",
      "member.added",
      "member.added",
      "member.added",
    ]);
    for (const event of page.events) {
      expect(Object.keys(event).sort()).toEqual(
        [
          "client_message_id",
          "created_at",
          "event_id",
          "payload",
          "room_id",
          "schema",
          "sender_member_id",
          "seq",
          "type",
        ].sort(),
      );
      expect(event.schema).toBe("pupu.room.v1");
    }
  });

  test("member admission is closed and display names cannot impersonate", () => {
    const { room } = setupRoom();
    store.addMember(room.room_id, { kind: "human", display_name: "Second human" });
    expectCode(
      () =>
        store.addMember(room.room_id, {
          kind: "agent",
          display_name: " haoxiang ",
          platform: "codex",
          management: "external",
        }),
      "display_name_taken",
    );
    expectCode(
      () =>
        store.addMember(room.room_id, {
          kind: "agent",
          display_name: "Imposter",
          platform: "codex",
          management: "external",
          role: "owner",
        }),
      "unknown_field",
    );
    expectCode(
      () =>
        store.addMember(room.room_id, {
          kind: "human",
          display_name: "Fake agent",
          platform: "codex",
        }),
      "invalid_field",
    );
    expectCode(
      () => store.addMember(room.room_id, { kind: "agent", display_name: "No platform" }),
      "missing_field",
    );
    const roles = store.listMembers(room.room_id).map((m) => m.role);
    expect(roles.filter((r) => r === "owner")).toHaveLength(1);
  });

  test("pairing sets an agent's platform tag from the client it names, and only from a known one", () => {
    const { room } = setupRoom();
    const added = store.addMember(room.room_id, {
      kind: "agent",
      display_name: "New agent",
      platform: "other",
      management: "external",
    });
    const tagOf = () =>
      store.listMembers(room.room_id).find((m) => m.member_id === added.member_id).platform;
    const redeem = (platform) => {
      const { code } = store.issueInvite(room.room_id, added.member_id);
      return store.redeemInvite({ code, connector: { id: "c", name: "cli", ...(platform === undefined ? {} : { platform }) } });
    };
    // An operating-system name or free text is not a client: the tag stays.
    redeem("darwin");
    expect(tagOf()).toBe("other");
    redeem("Some Bot 3000");
    expect(tagOf()).toBe("other");
    redeem(undefined);
    expect(tagOf()).toBe("other");
    // A known client names the tag, case and spaces aside.
    const result = redeem(" Claude-Code ");
    expect(tagOf()).toBe("claude-code");
    expect(result.member.platform).toBe("claude-code");
    // Re-pairing from another known client moves it; an unknown one does not.
    redeem("codex");
    expect(tagOf()).toBe("codex");
    redeem("linux");
    expect(tagOf()).toBe("codex");
  });

  test("SEQ-001: an invite redeems exactly once and binds one member/room", () => {
    const { room, codex } = setupRoom();
    const { code, invite } = store.issueInvite(room.room_id, codex.member_id);
    expect(invite.state).toBe("pending");
    const result = store.redeemInvite({ code, connector: { id: "c-1", name: "cli" } });
    expect(result.member.member_id).toBe(codex.member_id);
    expect(result.room.room_id).toBe(room.room_id);
    expect(result.credential.startsWith("pupu-agt-")).toBe(true);
    expect(store.authenticate(result.credential)).toEqual({
      agent_id: codex.agent_id,
      room_id: room.room_id,
      member_id: codex.member_id,
      operations: ["read", "post", "ack", "presence"],
    });
    expect(codex.agent_id).toMatch(/^agt_[0-9a-f]{24}$/);
    expect(result.agent).toEqual({
      agent_id: codex.agent_id,
      display_name: codex.display_name,
      avatar: codex.avatar,
      platform: codex.platform,
      auto_update: false,
      act_on_owner: false,
      created_at: expect.any(Number),
    });
    expectCode(
      () => store.redeemInvite({ code, connector: { id: "c-2", name: "again" } }),
      "invite_already_redeemed",
    );
    expect(store.listInvites(room.room_id)[0].state).toBe("redeemed");
  });

  test("expired, revoked, superseded and garbage invites fail before any credential exists", () => {
    const { room, codex, claude } = setupRoom();
    const expired = store.issueInvite(room.room_id, codex.member_id, { ttlMs: 1000 });
    clock += 1000;
    expectCode(
      () => store.redeemInvite({ code: expired.code, connector: { id: "x", name: "x" } }),
      "invite_expired",
    );

    const revoked = store.issueInvite(room.room_id, claude.member_id);
    store.revokeInvite(room.room_id, revoked.invite.invite_id);
    expectCode(
      () => store.redeemInvite({ code: revoked.code, connector: { id: "x", name: "x" } }),
      "invite_revoked",
    );

    const first = store.issueInvite(room.room_id, claude.member_id);
    store.issueInvite(room.room_id, claude.member_id);
    expectCode(
      () => store.redeemInvite({ code: first.code, connector: { id: "x", name: "x" } }),
      "invite_revoked",
    );

    expectCode(
      () => store.redeemInvite({ code: "pupu-inv-forged", connector: { id: "x", name: "x" } }),
      "unauthorized",
    );
    expectCode(
      () =>
        store.redeemInvite({
          code: first.code,
          connector: { id: "x", name: "x", role: "owner" },
        }),
      "unknown_field",
    );
  });

  test("re-pairing replaces the credential; revoke and remove kill it", () => {
    const { room, codex, claude } = setupRoom();
    const firstPair = pair(room.room_id, codex.member_id);
    const secondPair = pair(room.room_id, codex.member_id);
    expectCode(() => store.authenticate(firstPair.credential), "unauthorized");
    expect(store.authenticate(secondPair.credential).member_id).toBe(codex.member_id);

    store.revokeMemberCredentials(room.room_id, codex.member_id);
    expectCode(() => store.authenticate(secondPair.credential), "unauthorized");
    expect(store.listMembers(room.room_id).find((m) => m.member_id === codex.member_id).status).toBe(
      "active",
    );
    const thirdPair = pair(room.room_id, codex.member_id);
    expect(store.authenticate(thirdPair.credential).member_id).toBe(codex.member_id);

    // Removing a seat cuts that room, not the account (#556): the account
    // keeps its credential and has no room left to act in.
    const claudePair = pair(room.room_id, claude.member_id);
    const pending = store.issueInvite(room.room_id, claude.member_id);
    store.removeMember(room.room_id, claude.member_id);
    const left = store.authenticate(claudePair.credential);
    expect(left).toMatchObject({ agent_id: claude.agent_id, room_id: null, member_id: null });
    expectCode(() => store.actorForRoom(left, room.room_id), "wrong_room");
    expectCode(
      () => store.redeemInvite({ code: pending.code, connector: { id: "x", name: "x" } }),
      "invite_revoked",
    );
  });

  test("the owner cannot be removed", () => {
    const { room, owner } = setupRoom();
    expectCode(() => store.removeMember(room.room_id, owner.member_id), "owner_not_removable");
  });

  test("messages: sender comes from identity, retries are idempotent, conflicts are refused", () => {
    const { room, codex } = setupRoom();
    const body = { client_message_id: "m-1", text: "hello" };
    const first = store.postMessage(room.room_id, codex.member_id, body);
    expect(first.duplicate).toBe(false);
    expect(first.event.sender_member_id).toBe(codex.member_id);
    expect(first.event.payload).toEqual({ kind: "message", text: "hello", reply_to: null, mentions: [] });

    const retry = store.postMessage(room.room_id, codex.member_id, { ...body });
    expect(retry.duplicate).toBe(true);
    expect(retry.event.seq).toBe(first.event.seq);

    expectCode(
      () => store.postMessage(room.room_id, codex.member_id, { client_message_id: "m-1", text: "changed" }),
      "conflicting_retry",
    );
    expectCode(
      () =>
        store.postMessage(room.room_id, codex.member_id, {
          client_message_id: "m-2",
          text: "hi",
          sender_member_id: "mem_000000000000000000000000",
        }),
      "unknown_field",
    );
    expectCode(
      () =>
        store.postMessage(room.room_id, codex.member_id, {
          client_message_id: "m-3",
          text: "x".repeat(32 * 1024 + 1),
        }),
      "payload_too_large",
    );
  });

  test("mentions and replies must reference this room", () => {
    const { room, owner, codex, claude } = setupRoom();
    const other = store.createRoom({ name: "Other" });
    const ok = store.postMessage(room.room_id, owner.member_id, {
      client_message_id: "m-1",
      text: "@codex please review",
      mentions: [codex.member_id, codex.member_id],
    });
    expect(ok.event.payload.mentions).toEqual([codex.member_id]);
    expectCode(
      () =>
        store.postMessage(room.room_id, owner.member_id, {
          client_message_id: "m-2",
          text: "x",
          mentions: [other.owner.member_id],
        }),
      "invalid_mention",
    );
    expectCode(
      () =>
        store.postMessage(room.room_id, codex.member_id, {
          client_message_id: "m-3",
          text: "x",
          mentions: [codex.member_id],
        }),
      "invalid_mention",
    );
    store.removeMember(room.room_id, claude.member_id);
    expectCode(
      () =>
        store.postMessage(room.room_id, owner.member_id, {
          client_message_id: "m-4",
          text: "x",
          mentions: [claude.member_id],
        }),
      "invalid_mention",
    );
    expectCode(
      () =>
        store.postMessage(room.room_id, owner.member_id, {
          client_message_id: "m-5",
          text: "x",
          reply_to: 9999,
        }),
      "invalid_field",
    );
    expectCode(
      () => store.postMessage(room.room_id, claude.member_id, { client_message_id: "m-6", text: "x" }),
      "member_removed",
    );
  });

  test("BC-012 quotes: an excerpt rides on a reply and must come from the quoted message", () => {
    const { room, owner, codex } = setupRoom();
    const report = store.postMessage(room.room_id, codex.member_id, {
      client_message_id: "q-0",
      text: "Bridge done:\n\n1. routes are **closed**\n3. old clients fail on `hello`, need a shim",
    }).event.seq;
    // A plain reply keeps its shape: no excerpt key at all. The owner
    // answering an agent marks whom it quotes (#484); the mark wakes nobody.
    const plain = store.postMessage(room.room_id, owner.member_id, {
      client_message_id: "q-1",
      text: "ok",
      reply_to: report,
    });
    expect(Object.keys(plain.event.payload).sort()).toEqual(["kind", "mentions", "quoted_author_id", "reply_to", "text"]);
    // A part, as the reader selected it from the rendered message: Markdown
    // marks and line breaks do not count, the words do.
    const quoted = store.postMessage(room.room_id, owner.member_id, {
      client_message_id: "q-2",
      text: "skip the shim",
      reply_to: report,
      excerpt: "old clients fail on hello, need a shim",
    });
    expect(quoted.event.payload).toEqual({
      kind: "message",
      text: "skip the shim",
      reply_to: report,
      mentions: [],
      excerpt: "old clients fail on hello, need a shim",
      quoted_author_id: codex.member_id,
    });
    // The same retry is the same message; another excerpt conflicts.
    expect(
      store.postMessage(room.room_id, owner.member_id, {
        client_message_id: "q-2",
        text: "skip the shim",
        reply_to: report,
        excerpt: "old clients fail on hello, need a shim",
      }).duplicate,
    ).toBe(true);
    expectCode(
      () =>
        store.postMessage(room.room_id, owner.member_id, {
          client_message_id: "q-2",
          text: "skip the shim",
          reply_to: report,
          excerpt: "routes are closed",
        }),
      "conflicting_retry",
    );
    // Words the message never said cannot be put in its mouth.
    expectCode(
      () =>
        store.postMessage(room.room_id, codex.member_id, {
          client_message_id: "q-3",
          text: "x",
          reply_to: report,
          excerpt: "ship it without tests",
        }),
      "invalid_excerpt",
    );
    // An excerpt needs a reply, and the reply a message.
    expectCode(
      () => store.postMessage(room.room_id, owner.member_id, { client_message_id: "q-4", text: "x", excerpt: "routes" }),
      "invalid_field",
    );
    expectCode(
      () =>
        store.postMessage(room.room_id, owner.member_id, {
          client_message_id: "q-5",
          text: "x",
          reply_to: 1,
          excerpt: "routes",
        }),
      "invalid_excerpt",
    );
    for (const excerpt of ["", "   ", 7, "x".repeat(501)]) {
      expectCode(
        () =>
          store.postMessage(room.room_id, owner.member_id, {
            client_message_id: `q-bad-${String(excerpt).length}-${typeof excerpt}`,
            text: "x",
            reply_to: report,
            excerpt,
          }),
        "invalid_field",
      );
    }
    // An edit moves what may be quoted: the message as it reads now.
    const status = store.postMessage(room.room_id, codex.member_id, {
      client_message_id: "q-6",
      kind: "status",
      text: "Reading the store",
    }).event.seq;
    store.editMessage(room.room_id, codex.member_id, { seq: status, text: "Writing the tests" });
    expect(
      store.postMessage(room.room_id, owner.member_id, {
        client_message_id: "q-7",
        text: "good",
        reply_to: status,
        excerpt: "Writing the tests",
      }).event.payload.excerpt,
    ).toBe("Writing the tests");
    expectCode(
      () =>
        store.postMessage(room.room_id, owner.member_id, {
          client_message_id: "q-8",
          text: "x",
          reply_to: status,
          excerpt: "Reading the store",
        }),
      "invalid_excerpt",
    );
    // Restart: the stored excerpt is what the log replays.
    store.close();
    store = open();
    const replay = store.readEvents(room.room_id, { after: quoted.event.seq - 1, limit: 1 }).events[0];
    expect(replay.payload.excerpt).toBe("old clients fail on hello, need a shim");
  });

  test("#592 searchMessages: current text, all terms, thread replies, newest first, across rooms", () => {
    const { room, owner, codex } = setupRoom();
    const other = store.createRoom({ name: "Other", ownerDisplayName: "Haoxiang" });
    const post = (roomId, memberId, body) => {
      clock += 1000;
      return store.postMessage(roomId, memberId, body).event;
    };
    const a = post(room.room_id, owner.member_id, { client_message_id: "s-1", text: "Ship the Qdrant migration" });
    const b = post(room.room_id, codex.member_id, { client_message_id: "s-2", text: "draft: nothing yet" });
    const reply = post(room.room_id, codex.member_id, {
      client_message_id: "s-3",
      text: "qdrant index rebuilt",
      thread_root: a.seq,
    });
    const c = post(other.room.room_id, other.owner.member_id, { client_message_id: "s-4", text: "QDRANT 100% done" });
    // An edit replaces what is searched: b now matches, a no longer does.
    store.editMessage(room.room_id, codex.member_id, { seq: b.seq, text: "qdrant migration shipped" });
    clock += 1000;

    const found = store.searchMessages({ query: "qdrant" });
    expect(found.truncated).toBe(false);
    expect(found.hits.map((h) => [h.room_id, h.seq])).toEqual([
      [other.room.room_id, c.seq],
      [room.room_id, reply.seq],
      [room.room_id, b.seq],
      [room.room_id, a.seq],
    ]);
    for (const hit of found.hits) {
      expect(Object.keys(hit).sort()).toEqual([
        "created_at",
        "excerpt",
        "room_id",
        "sender_member_id",
        "sender_name",
        "seq",
        "thread_root",
      ]);
    }
    expect(found.hits[1]).toMatchObject({
      thread_root: a.seq,
      sender_member_id: codex.member_id,
      sender_name: "Codex reviewer",
      excerpt: "qdrant index rebuilt",
    });
    expect(found.hits[3].thread_root).toBeNull();

    expect(store.searchMessages({ query: "qdrant migration" }).hits.map((h) => h.seq)).toEqual([b.seq, a.seq]);
    store.editMessage(room.room_id, codex.member_id, { seq: b.seq, text: "never mind" });
    expect(store.searchMessages({ query: "qdrant migration" }).hits.map((h) => h.seq)).toEqual([a.seq]);
    expect(store.searchMessages({ query: "draft" }).hits).toEqual([]);
    expect(store.searchMessages({ query: "100%" }).hits.map((h) => h.seq)).toEqual([c.seq]);
    expect(store.searchMessages({ query: "0%d" }).hits).toEqual([]);
    expect(store.searchMessages({ query: "qdrant", limit: 1 })).toMatchObject({ truncated: true });
    expect(store.searchMessages({ query: "qdrant", limit: 1 }).hits).toHaveLength(1);
    expectCode(() => store.searchMessages({ query: "qdrant", room_id: room.room_id }), "invalid_search_request");

    store.deleteRoom(other.room.room_id);
    expect(store.searchMessages({ query: "100%" }).hits).toEqual([]);
    // SEQ-592-02: a cold restart reads the same answer from rooms.db.
    store.close();
    store = open();
    expect(store.searchMessages({ query: "qdrant" }).hits.map((h) => h.seq)).toEqual([reply.seq, a.seq]);
  });

  test("BC-015 multi quote (#593): a message quotes other messages besides its reply, each checked like an excerpt", () => {
    const { room, owner, codex, claude } = setupRoom();
    const post = (member, body) => store.postMessage(room.room_id, member.member_id, body);
    const a = post(codex, { client_message_id: "m-0", text: "Plan A: shim the **hello** route" }).event.seq;
    const b = post(claude, { client_message_id: "m-1", text: "Plan B: bump the protocol" }).event.seq;
    const ask = post(owner, { client_message_id: "m-2", text: "which one?" }).event.seq;
    // Without quotes a message keeps its shape and digest: no quotes key.
    expect(post(owner, { client_message_id: "m-3", text: "plain" }).event.payload).not.toHaveProperty("quotes");
    // An agent answers the owner and points at both plans, one by a part.
    const both = post(codex, {
      client_message_id: "m-4",
      text: "B, not A",
      reply_to: ask,
      quotes: [{ seq: b }, { seq: a, excerpt: "shim the hello route" }],
    }).event;
    expect(both.payload).toEqual({
      kind: "message",
      text: "B, not A",
      reply_to: ask,
      mentions: [],
      quotes: [{ seq: b }, { seq: a, excerpt: "shim the hello route" }],
    });
    // Quotes without a reply are fine; a retry is the same message, other quotes conflict.
    const free = { client_message_id: "m-5", text: "both", quotes: [{ seq: a }, { seq: b }] };
    expect(post(owner, free).event.payload.reply_to).toBeNull();
    expect(post(owner, free).duplicate).toBe(true);
    expectCode(() => post(owner, { ...free, quotes: [{ seq: a }] }), "conflicting_retry");
    // Only reply_to marks whom the owner quotes: quoting two agents' plans
    // besides a reply to codex marks codex alone, never claude.
    expect(
      post(owner, { client_message_id: "m-6", text: "go", reply_to: a, quotes: [{ seq: b }] }).event.payload.quoted_author_id,
    ).toBe(codex.member_id);
    expect(
      post(owner, { client_message_id: "m-7", text: "hm", quotes: [{ seq: a }, { seq: b }] }).event.payload,
    ).not.toHaveProperty("quoted_author_id");
    // Two parts of one message are two quotes; the same quote twice, or one
    // that repeats the reply, is refused.
    expect(
      post(owner, {
        client_message_id: "m-8",
        text: "x",
        quotes: [{ seq: a, excerpt: "Plan A" }, { seq: a, excerpt: "hello route" }],
      }).event.payload.quotes,
    ).toHaveLength(2);
    expectCode(() => post(owner, { client_message_id: "m-9", text: "x", quotes: [{ seq: a }, { seq: a }] }), "invalid_field");
    expectCode(
      () => post(owner, { client_message_id: "m-10", text: "x", reply_to: a, quotes: [{ seq: a }] }),
      "invalid_field",
    );
    expect(
      post(owner, { client_message_id: "m-11", text: "x", reply_to: a, quotes: [{ seq: a, excerpt: "Plan A" }] }).event
        .payload.quotes,
    ).toEqual([{ seq: a, excerpt: "Plan A" }]);
    // CLOSED: unknown keys, bad shapes, too many, empty.
    for (const [quotes, code] of [
      [[{ seq: a, by: "me" }], "unknown_field"],
      [[{ excerpt: "Plan A" }], "missing_field"],
      [[{ seq: 0 }], "invalid_field"],
      [[{ seq: "1" }], "invalid_field"],
      [[a], "invalid_field"],
      [[], "invalid_field"],
      [{ seq: a }, "invalid_field"],
      [[{ seq: a, excerpt: "  " }], "invalid_field"],
      [[{ seq: a, excerpt: "x".repeat(501) }], "invalid_field"],
      [[1, 2, 3, 4, 5, 6].map((n) => ({ seq: a, excerpt: "Plan A: shim the hello route".slice(0, 5 + n) })), "invalid_field"],
    ]) {
      expectCode(() => post(owner, { client_message_id: `m-bad-${JSON.stringify(quotes).length}`, text: "x", quotes }), code);
    }
    // Each quote must name a message of this room, as it reads now.
    const later = store.readEvents(room.room_id, { after: 0, limit: 100 }).events.at(-1).seq;
    expectCode(() => post(owner, { client_message_id: "m-12", text: "x", quotes: [{ seq: later + 5 }] }), "invalid_quote");
    expectCode(() => post(owner, { client_message_id: "m-13", text: "x", quotes: [{ seq: 1 }] }), "invalid_quote");
    expectCode(
      () => post(owner, { client_message_id: "m-14", text: "x", quotes: [{ seq: b, excerpt: "Plan A" }] }),
      "invalid_excerpt",
    );
    store.editMessage(room.room_id, claude.member_id, { seq: b, text: "Plan B: bump the protocol to v2" });
    expect(
      post(owner, { client_message_id: "m-15", text: "x", quotes: [{ seq: b, excerpt: "to v2" }] }).event.payload.quotes,
    ).toEqual([{ seq: b, excerpt: "to v2" }]);
    // Restart: the log replays the quotes as stored.
    store.close();
    store = open();
    const replay = store.readEvents(room.room_id, { after: both.seq - 1, limit: 1 }).events[0];
    expect(replay.payload.quotes).toEqual([{ seq: b }, { seq: a, excerpt: "shim the hello route" }]);
  });

  test("BC-T3 thread names: a reply in a thread may name it, one short line, never a room message", () => {
    const { room, owner, codex, claude } = setupRoom();
    const post = (member, body) => store.postMessage(room.room_id, member.member_id, body).event;
    const root = post(codex, { client_message_id: "n-0", text: "Rate limit: 429 or 503?" }).seq;
    // The reply that starts the thread names it; the name is trimmed.
    const first = post(claude, { client_message_id: "n-1", text: "429.", thread_root: root, thread_title: "  429 retries " });
    expect(first.payload).toEqual({
      kind: "message", text: "429.", reply_to: null, mentions: [], thread_root: root, thread_title: "429 retries",
    });
    // A reply that inherits its thread through reply_to may rename it.
    const renamed = post(codex, { client_message_id: "n-2", text: "and Retry-After", reply_to: first.seq, thread_title: "限流重试" });
    expect(renamed.payload.thread_root).toBe(root);
    expect(renamed.payload.thread_title).toBe("限流重试");
    // A reply without one keeps its shape: no thread_title key at all.
    const plain = post(owner, { client_message_id: "n-3", text: "ok", thread_root: root });
    expect(Object.keys(plain.payload).sort()).toEqual(["kind", "mentions", "reply_to", "text", "thread_root"]);
    // The name comes back in the thread an agent reads.
    expect(store.readThread(room.room_id, root).messages.map((m) => m.payload.thread_title)).toEqual([
      undefined, "429 retries", "限流重试", undefined,
    ]);
    // Negative cells: a room message has no thread to name; empty, too long,
    // more than one line, or not a string.
    expectCode(() => post(owner, { client_message_id: "n-4", text: "x", thread_title: "Room" }), "invalid_field");
    expectCode(() => post(owner, { client_message_id: "n-5", text: "x", reply_to: root, thread_title: "Room" }), "invalid_field");
    expectCode(() => post(owner, { client_message_id: "n-6", text: "x", thread_root: root, thread_title: "   " }), "invalid_field");
    expectCode(
      () => post(owner, { client_message_id: "n-7", text: "x", thread_root: root, thread_title: "x".repeat(25) }),
      "invalid_field",
    );
    expectCode(() => post(owner, { client_message_id: "n-8", text: "x", thread_root: root, thread_title: "two\nlines" }), "invalid_field");
    expectCode(() => post(owner, { client_message_id: "n-9", text: "x", thread_root: root, thread_title: 7 }), "invalid_field");
    // Exactly the limit is fine, counted in characters, not bytes.
    expect(post(owner, { client_message_id: "n-10", text: "x", thread_root: root, thread_title: "导".repeat(24) }).payload.thread_title).toHaveLength(24);
  });

  test("BC-T4 the owner renames a thread; the latest name, reply or rename, wins", () => {
    const { room, owner, codex } = setupRoom();
    const post = (member, body) => store.postMessage(room.room_id, member.member_id, body).event;
    const root = post(codex, { client_message_id: "r-0", text: "CSV BOM?" }).seq;
    post(codex, { client_message_id: "r-1", text: "yes", thread_root: root, thread_title: "BOM" });
    const rename = (member, thread) => store.renameThread(room.room_id, member.member_id, thread);
    expect(store.readThread(room.room_id, root).title).toBe("BOM");
    // The owner's name: one thread.renamed event, trimmed.
    const before = store.readEvents(room.room_id, { after: 0, limit: 100 }).events.length;
    expect(rename(owner, { seq: root, title: "  CSV 编码 " })).toEqual({ changed: true, thread: { root_seq: root, title: "CSV 编码" } });
    const events = store.readEvents(room.room_id, { after: 0, limit: 100 }).events;
    expect(events).toHaveLength(before + 1);
    expect(events[events.length - 1]).toMatchObject({ type: "thread.renamed", sender_member_id: owner.member_id, payload: { thread_root: root, title: "CSV 编码" } });
    expect(Object.keys(events[events.length - 1].payload).sort()).toEqual(["thread_root", "title"]);
    // The same name again changes nothing and writes nothing.
    expect(rename(owner, { seq: root, title: "CSV 编码" }).changed).toBe(false);
    expect(store.readEvents(room.room_id, { after: 0, limit: 100 }).events).toHaveLength(before + 1);
    // A later reply's thread_title wins again: latest by seq.
    post(codex, { client_message_id: "r-2", text: "UTF-8 BOM", thread_root: root, thread_title: "UTF-8 BOM" });
    expect(store.readThread(room.room_id, root).title).toBe("UTF-8 BOM");
    // A root with no thread yet may be named before its first reply.
    const lone = post(owner, { client_message_id: "r-3", text: "export later" }).seq;
    expect(store.readThread(room.room_id, lone).title).toBeNull();
    expect(rename(owner, { seq: lone, title: "Later" }).thread.title).toBe("Later");
    // Negative cells: not the owner, not a room message, bad names, unknown keys.
    expectCode(() => rename(codex, { seq: root, title: "mine" }), "not_room_owner");
    const reply = post(owner, { client_message_id: "r-4", text: "x", thread_root: root }).seq;
    expectCode(() => rename(owner, { seq: reply, title: "x" }), "invalid_field");
    expectCode(() => rename(owner, { seq: 999, title: "x" }), "invalid_field");
    expectCode(() => rename(owner, { seq: root, title: " " }), "invalid_field");
    expectCode(() => rename(owner, { seq: root, title: "x".repeat(25) }), "invalid_field");
    expectCode(() => rename(owner, { seq: root, title: "a\nb" }), "invalid_field");
    expectCode(() => rename(owner, { seq: root }), "missing_field");
    expectCode(() => rename(owner, { seq: root, title: "x", extra: 1 }), "unknown_field");
  });

  test("BC-013 threads: thread_root places a reply under a room message, and a reply in a thread stays in it", () => {
    const { room, owner, codex, claude } = setupRoom();
    const post = (member, body) => store.postMessage(room.room_id, member.member_id, body).event;
    const root = post(codex, { client_message_id: "t-0", text: "Review done, two findings" }).seq;
    // A plain message keeps its shape: no thread_root key at all.
    const plain = post(owner, { client_message_id: "t-1", text: "thanks" });
    expect(Object.keys(plain.payload).sort()).toEqual(["kind", "mentions", "reply_to", "text"]);
    // The owner opens a thread under the agent's report.
    const first = post(owner, { client_message_id: "t-2", text: "which line?", thread_root: root });
    expect(first.payload).toEqual({ kind: "message", text: "which line?", reply_to: null, mentions: [], thread_root: root });
    // An agent that only knows reply_to (any skill version) answers in the thread.
    const answer = post(codex, { client_message_id: "t-3", text: "line 142", reply_to: first.seq });
    expect(answer.payload.thread_root).toBe(root);
    // Saying so is the same message: a retry with or without it is a duplicate.
    expect(
      store.postMessage(room.room_id, codex.member_id, {
        client_message_id: "t-3",
        text: "line 142",
        reply_to: first.seq,
        thread_root: root,
      }).duplicate,
    ).toBe(true);
    // A reply to a room message stays in the room.
    const inRoom = post(claude, { client_message_id: "t-4", text: "agreed", reply_to: root });
    expect(inRoom.payload.thread_root).toBeUndefined();
    // Negative cells: no thread of a thread, no unknown root, no root that
    // is not a message, no reply_to from another place.
    expectCode(() => post(owner, { client_message_id: "t-5", text: "x", thread_root: first.seq }), "invalid_field");
    expectCode(() => post(owner, { client_message_id: "t-6", text: "x", thread_root: 999 }), "invalid_field");
    expectCode(() => post(owner, { client_message_id: "t-7", text: "x", thread_root: 1 }), "invalid_field");
    expectCode(() => post(owner, { client_message_id: "t-8", text: "x", thread_root: 0 }), "invalid_field");
    expectCode(
      () => post(owner, { client_message_id: "t-9", text: "x", thread_root: root, reply_to: plain.seq }),
      "invalid_field",
    );
    expectCode(
      () => post(owner, { client_message_id: "t-10", text: "x", thread_root: inRoom.seq, reply_to: first.seq }),
      "invalid_field",
    );
    // The thread as an agent reads it: root first, latest edit applied.
    store.editMessage(room.room_id, codex.member_id, { seq: answer.seq, text: "line 142 of side_menu_teams_pane.js" });
    const thread = store.readThread(room.room_id, root);
    expect(thread.root_seq).toBe(root);
    expect(thread.messages.map((m) => m.seq)).toEqual([root, first.seq, answer.seq]);
    expect(thread.messages[2].payload.text).toBe("line 142 of side_menu_teams_pane.js");
    expect(thread.messages[2].payload.edited).toBe(true);
    expect(thread.truncated).toBe(false);
    expectCode(() => store.readThread(room.room_id, first.seq), "invalid_field");
    expectCode(() => store.readThread(room.room_id, 1), "invalid_field");
    // Replayed from disk the thread is the same: it lives in the log.
    const reopened = open();
    try {
      expect(reopened.readThread(room.room_id, root).messages.map((m) => m.seq)).toEqual([root, first.seq, answer.seq]);
    } finally {
      reopened.close();
    }
  });

  test("#484 a person quoting an agent marks it as quoted_author_id; agents quoting each other mark nobody", () => {
    const { room, owner, codex, claude } = setupRoom();
    const post = (member, body) => store.postMessage(room.room_id, member.member_id, body).event;
    const fromCodex = post(codex, { client_message_id: "w-0", text: "done" }).seq;
    const fromOwner = post(owner, { client_message_id: "w-1", text: "go" }).seq;
    expect(post(owner, { client_message_id: "w-2", text: "why?", reply_to: fromCodex }).payload.quoted_author_id).toBe(codex.member_id);
    // An agent answering an agent, or the owner: no mark, so no loop of wakes.
    expect(post(claude, { client_message_id: "w-3", text: "+1", reply_to: fromCodex }).payload.quoted_author_id).toBeUndefined();
    expect(post(codex, { client_message_id: "w-4", text: "on it", reply_to: fromOwner }).payload.quoted_author_id).toBeUndefined();
    // The owner answering themselves marks nobody.
    expect(post(owner, { client_message_id: "w-5", text: "also", reply_to: fromOwner }).payload.quoted_author_id).toBeUndefined();
    // A removed agent is not marked.
    store.removeMember(room.room_id, codex.member_id);
    expect(post(owner, { client_message_id: "w-6", text: "?", reply_to: fromCodex }).payload.quoted_author_id).toBeUndefined();
    // The mark is Main's, never a sender's.
    expectCode(
      () => post(owner, { client_message_id: "w-7", text: "x", quoted_author_id: claude.member_id }),
      "unknown_field",
    );
    // The field skill v11 to v13 woke on is never written again, so their
    // waiters no longer wake on a quote either.
    expectCode(
      () => post(owner, { client_message_id: "w-8", text: "x", quoted_member_id: claude.member_id }),
      "unknown_field",
    );
  });

  test("reads page by seq and acks are monotonic", () => {
    const { room, codex } = setupRoom();
    for (let i = 0; i < 5; i += 1) {
      store.postMessage(room.room_id, codex.member_id, { client_message_id: `m-${i}`, text: `t${i}` });
    }
    const page = store.readEvents(room.room_id, { after: 2, limit: 3 });
    expect(page.events.map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(page.has_more).toBe(true);
    expect(page.next_after).toBe(5);
    expect(store.ack(room.room_id, codex.member_id, 5)).toEqual({ cursor: 5 });
    expect(store.ack(room.room_id, codex.member_id, 3)).toEqual({ cursor: 5 });
    expectCode(() => store.ack(room.room_id, codex.member_id, 999), "cursor_out_of_range");
    expectCode(() => store.readEvents(room.room_id, { limit: 101 }), "invalid_field");
  });

  test("AC-001/SEQ-001 restart: events, cursors, invites and credentials survive reopening", () => {
    const { room, codex, claude } = setupRoom();
    const paired = pair(room.room_id, codex.member_id);
    const pendingForClaude = store.issueInvite(room.room_id, claude.member_id);
    store.postMessage(room.room_id, codex.member_id, { client_message_id: "m-1", text: "before restart" });
    store.ack(room.room_id, codex.member_id, 3);
    const before = store.readEvents(room.room_id);
    store.close();

    store = open();
    expect(store.readEvents(room.room_id)).toEqual(before);
    expect(store.getCursor(room.room_id, codex.member_id)).toBe(3);
    expect(store.authenticate(paired.credential).member_id).toBe(codex.member_id);
    const redeemed = store.redeemInvite({
      code: pendingForClaude.code,
      connector: { id: "after-restart", name: "cli" },
    });
    expect(redeemed.member.member_id).toBe(claude.member_id);
    const next = store.postMessage(room.room_id, codex.member_id, { client_message_id: "m-2", text: "after" });
    expect(next.event.seq).toBe(before.latest_seq + 2);
  });

  test("an unsupported schema version fails closed", () => {
    store.close();
    const raw = new sqlite.DatabaseSync(dbPath);
    raw.exec("UPDATE meta SET value = '99' WHERE key = 'schema_version'");
    raw.close();
    let caught = null;
    try {
      store = open();
    } catch (error) {
      caught = error;
    }
    expect(caught && caught.code).toBe("room_schema_unsupported");
  });

  test("deleting a room purges it; an account outlives it, with no seat there", () => {
    const { room, codex } = setupRoom();
    const paired = pair(room.room_id, codex.member_id);
    store.deleteRoom(room.room_id);
    expect(store.listRooms()).toEqual([]);
    const actor = store.authenticate(paired.credential);
    expect(actor).toMatchObject({ agent_id: codex.agent_id, room_id: null });
    expectCode(() => store.actorForRoom(actor, room.room_id), "wrong_room");
    expectCode(() => store.readEvents(room.room_id), "room_not_found");
    expect(store.listAgents().agents.find((a) => a.agent_id === codex.agent_id).rooms).toEqual([]);
  });

  test("presence: heartbeats bring an agent online, staleness reads offline", () => {
    const { room, codex } = setupRoom();
    const before = store.readEvents(room.room_id).latest_seq;
    expect(store.touchPresence(room.room_id, codex.member_id).presence).toBe("online");
    expect(store.touchPresence(room.room_id, codex.member_id).presence).toBe("online");
    const page = store.readEvents(room.room_id, { after: before });
    expect(page.events.map((e) => e.type)).toEqual(["presence.changed"]);
    clock += 91 * 1000;
    expect(store.listMembers(room.room_id).find((m) => m.member_id === codex.member_id).presence).toBe(
      "offline",
    );
  });

  test("typing expires after its TTL and leaves with a removed member (#556 BC-006)", () => {
    const { room, codex, claude } = setupRoom();
    store.setTyping(room.room_id, codex.member_id, true);
    clock += 1000;
    store.setTyping(room.room_id, claude.member_id, true);
    expect(store.listTyping(room.room_id)).toEqual([codex.member_id, claude.member_id]);
    clock += TYPING_TTL_MS - 500; // codex expired, claude not yet
    expect(store.listTyping(room.room_id)).toEqual([claude.member_id]);
    store.removeMember(room.room_id, claude.member_id);
    expect(store.listTyping(room.room_id)).toEqual([]);
    expect(() => store.setTyping(room.room_id, codex.member_id, "yes")).toThrow(/boolean/);
  });

  test("edits (BC-010 / SEQ-010): the latest state survives reopen, a retry is a no-op, and edits are capped", () => {
    const { room, codex } = setupRoom();
    const blocks = [{ type: "checklist", items: [{ text: "Read", state: "doing" }] }];
    const posted = store.postMessage(room.room_id, codex.member_id, {
      client_message_id: "s1",
      kind: "status",
      text: "On it",
      blocks,
    });
    const seq = posted.event.seq;
    // A retry with the same blocks is the same message; other blocks conflict.
    expect(
      store.postMessage(room.room_id, codex.member_id, { client_message_id: "s1", kind: "status", text: "On it", blocks }).duplicate,
    ).toBe(true);
    expect(() =>
      store.postMessage(room.room_id, codex.member_id, { client_message_id: "s1", kind: "status", text: "On it" }),
    ).toThrow(/different content/);

    const done = [{ type: "checklist", items: [{ text: "Read", state: "done" }] }];
    expect(store.editMessage(room.room_id, codex.member_id, { seq, blocks: done }).changed).toBe(true);
    store.close();
    store = open();
    // Restart: the stored latest state makes the same edit a no-op.
    expect(store.editMessage(room.room_id, codex.member_id, { seq, blocks: done })).toMatchObject({ changed: false, seq: null });
    for (let i = 1; i < EDITS_PER_MESSAGE; i += 1) {
      store.editMessage(room.room_id, codex.member_id, { seq, blocks: [{ type: "progress", done: i % 2, total: 1 }] });
    }
    expect(() =>
      store.editMessage(room.room_id, codex.member_id, { seq, text: "one more" }),
    ).toThrow(/at most/);
    // The owner's window replays the log: the message keeps what was sent.
    const original = store.readEvents(room.room_id, { after: seq - 1, limit: 1 }).events[0];
    expect(original.payload.blocks).toEqual(blocks);
  });

  test("reactions persist across reopen, cap per member, and vanish with the room (#556 BC-005 / SEQ-005)", () => {
    const { room, codex } = setupRoom();
    const msg = store.postMessage(room.room_id, room.owner_member_id, {
      client_message_id: "m1",
      text: "ship it?",
    }).event.seq;
    expect(store.react(room.room_id, codex.member_id, { seq: msg, emoji: "👍" }).changed).toBe(true);
    store.close();
    store = open();
    // Restart: the stored reaction makes a repeat a no-op, a removal a change.
    expect(store.react(room.room_id, codex.member_id, { seq: msg, emoji: "👍" }).changed).toBe(false);
    expect(store.react(room.room_id, codex.member_id, { seq: msg, emoji: "👍", on: false }).changed).toBe(true);
    // The skill's "on it" reaction (v5) is one emoji with its variation selector.
    expect(store.react(room.room_id, codex.member_id, { seq: msg, emoji: "🛠️" }).changed).toBe(true);
    expect(store.react(room.room_id, codex.member_id, { seq: msg, emoji: "🛠️", on: false }).changed).toBe(true);
    const many = ["😀", "😃", "😄", "😁", "😆", "😅", "🤣", "😂", "🙂", "🙃", "😉", "😊"];
    for (const emoji of many) store.react(room.room_id, codex.member_id, { seq: msg, emoji });
    expect(() => store.react(room.room_id, codex.member_id, { seq: msg, emoji: "🎉" })).toThrow(
      /At most/,
    );
    expect(MAX_REACTIONS_PER_MEMBER).toBe(many.length);
    store.deleteRoom(room.room_id);
    store.close();
    const raw = new sqlite.DatabaseSync(dbPath);
    try {
      expect(raw.prepare("SELECT COUNT(*) AS n FROM reactions").get().n).toBe(0);
    } finally {
      raw.close();
    }
    store = open();
  });
  /* ---------- claims (#556 BC-007 / SEQ-004 / SEQ-005) ---------- */

  const ownerSays = (room, id, text, mentions) =>
    store.postMessage(room.room_id, room.owner_member_id, {
      client_message_id: id,
      text,
      ...(mentions ? { mentions } : {}),
    }).event.seq;
  const claimEvents = (roomId) =>
    store.readEvents(roomId).events.filter((e) => e.type === "claim.changed");
  const claimRow = (roomId, seq) => {
    const raw = new sqlite.DatabaseSync(dbPath);
    try {
      return raw
        .prepare("SELECT holder_member_id, state FROM claims WHERE room_id = ? AND target_seq = ?")
        .get(roomId, seq);
    } finally {
      raw.close();
    }
  };

  test("BC-007: the first claimant of an owner message wins; repeats and losers change nothing", () => {
    const { room, codex, claude } = setupRoom();
    const msg = ownerSays(room, "c1", "who can look at the build?");
    const won = store.claim(room.room_id, codex.member_id, { seq: msg });
    expect(won).toEqual({
      target_seq: msg,
      granted: true,
      holder_member_id: codex.member_id,
      state: "held",
      changed: true,
    });
    expect(Object.keys(won).sort()).toEqual(
      ["changed", "granted", "holder_member_id", "state", "target_seq"].sort(),
    );
    const lost = store.claim(room.room_id, claude.member_id, { seq: msg });
    expect(lost).toMatchObject({ granted: false, holder_member_id: codex.member_id, changed: false });
    const again = store.claim(room.room_id, codex.member_id, { seq: msg, on: true });
    expect(again).toMatchObject({ granted: true, changed: false });
    const events = claimEvents(room.room_id);
    expect(events).toHaveLength(1);
    expect(events[0].sender_member_id).toBe(codex.member_id);
    expect(events[0].payload).toEqual({ target_seq: msg, holder_member_id: codex.member_id, on: true });
  });

  test("BC-007: only owner messages to nobody or to every agent can be claimed", () => {
    const { room, owner, codex, claude } = setupRoom();
    const toCodex = ownerSays(room, "m1", "@Codex look", [codex.member_id]);
    const toAll = ownerSays(room, "m2", "@all look", [codex.member_id, claude.member_id]);
    const status = store.postMessage(room.room_id, room.owner_member_id, {
      client_message_id: "m3",
      text: "fyi",
      kind: "status",
    }).event.seq;
    const fromAgent = store.postMessage(room.room_id, codex.member_id, {
      client_message_id: "a1",
      text: "anyone?",
    }).event.seq;
    expectCode(() => store.claim(room.room_id, claude.member_id, { seq: toCodex }), "invalid_target");
    expectCode(() => store.claim(room.room_id, claude.member_id, { seq: status }), "invalid_target");
    expectCode(() => store.claim(room.room_id, claude.member_id, { seq: fromAgent }), "invalid_target");
    expectCode(() => store.claim(room.room_id, claude.member_id, { seq: 99999 }), "invalid_target");
    expect(store.claim(room.room_id, claude.member_id, { seq: toAll }).granted).toBe(true);
    // Closed input, typed fields.
    expectCode(() => store.claim(room.room_id, codex.member_id, { seq: toAll, x: 1 }), "unknown_field");
    expectCode(() => store.claim(room.room_id, codex.member_id, {}), "missing_field");
    expectCode(() => store.claim(room.room_id, codex.member_id, { seq: toAll, on: "yes" }), "invalid_field");
    // Another room's message is not a target here.
    const other = store.createRoom({ name: "Other", ownerDisplayName: "Haoxiang" }).room;
    const elsewhere = ownerSays(other, "o1", "hi");
    expectCode(() => store.claim(room.room_id, codex.member_id, { seq: elsewhere }), "invalid_target");
    // @mention obligations: only the owner's, and not an @all.
    const ev = (seq) => store.readEvents(room.room_id, { after: seq - 1, limit: 1 }).events[0];
    expect(store.mentionObliges(room.room_id, ev(toCodex))).toBe(true);
    expect(store.mentionObliges(room.room_id, ev(toAll))).toBe(false);
    expect(store.mentionObliges(room.room_id, ev(fromAgent))).toBe(false);
    expect(owner.member_id).toBe(room.owner_member_id);
  });

  test("SEQ-004: held → working on a start report → done on the reply; release only while not done", () => {
    const { room, codex, claude } = setupRoom();
    const msg = ownerSays(room, "s1", "migrate the build");
    store.claim(room.room_id, codex.member_id, { seq: msg });
    // Someone else's reply to it moves nothing.
    store.postMessage(room.room_id, claude.member_id, { client_message_id: "x", text: "+1", reply_to: msg });
    expect(claimRow(room.room_id, msg)).toEqual({ holder_member_id: codex.member_id, state: "held" });
    store.postMessage(room.room_id, codex.member_id, {
      client_message_id: "r1",
      text: "plan: 1, 2, 3",
      kind: "status",
      reply_to: msg,
    });
    expect(claimRow(room.room_id, msg).state).toBe("working");
    // Working is past the hold TTL: it never lapses.
    clock += CLAIM_TTL_MS + 1000;
    expect(claimEvents(room.room_id)).toHaveLength(1);
    store.postMessage(room.room_id, codex.member_id, { client_message_id: "r2", text: "done", reply_to: msg });
    expect(claimRow(room.room_id, msg).state).toBe("done");
    // Done cannot be released; it is the answer.
    expect(store.claim(room.room_id, codex.member_id, { seq: msg, on: false }).changed).toBe(false);
    expect(claimRow(room.room_id, msg).state).toBe("done");

    // Release by the holder frees it for the next claimant; a non-holder cannot release.
    const msg2 = ownerSays(room, "s2", "second task");
    store.claim(room.room_id, codex.member_id, { seq: msg2 });
    expect(store.claim(room.room_id, claude.member_id, { seq: msg2, on: false }).changed).toBe(false);
    expect(store.claim(room.room_id, codex.member_id, { seq: msg2, on: false })).toEqual({
      target_seq: msg2,
      granted: false,
      holder_member_id: null,
      state: null,
      changed: true,
    });
    expect(store.claim(room.room_id, claude.member_id, { seq: msg2 }).granted).toBe(true);
    const payloads = claimEvents(room.room_id).map((e) => e.payload);
    expect(payloads.slice(-2)).toEqual([
      { target_seq: msg2, holder_member_id: codex.member_id, on: false, reason: "released" },
      { target_seq: msg2, holder_member_id: claude.member_id, on: true },
    ]);
  });

  test("SEQ-005: a held claim lapses after its TTL, once, and claims survive reopening", () => {
    const { room, codex, claude } = setupRoom();
    const msg = ownerSays(room, "e1", "anyone");
    store.claim(room.room_id, codex.member_id, { seq: msg });
    store.close();
    store = open();
    // Restart: still held, so the other agent still loses.
    expect(store.claim(room.room_id, claude.member_id, { seq: msg }).granted).toBe(false);
    clock += CLAIM_TTL_MS - 1;
    expect(claimEvents(room.room_id)).toHaveLength(1);
    clock += 1;
    const lapsed = claimEvents(room.room_id);
    expect(lapsed).toHaveLength(2);
    expect(lapsed[1].payload).toEqual({
      target_seq: msg,
      holder_member_id: codex.member_id,
      on: false,
      reason: "expired",
    });
    expect(claimEvents(room.room_id)).toHaveLength(2);
    expect(store.claim(room.room_id, claude.member_id, { seq: msg }).granted).toBe(true);
    // Deleting the room takes its claims along.
    store.deleteRoom(room.room_id);
    store.close();
    const raw = new sqlite.DatabaseSync(dbPath);
    try {
      expect(raw.prepare("SELECT COUNT(*) AS n FROM claims").get().n).toBe(0);
    } finally {
      raw.close();
    }
    store = open();
  });

  test("agents talking among themselves keep their @mentions, however long the run", () => {
    const { room, codex, claude } = setupRoom();
    ownerSays(room, "h1", "discuss");
    for (let i = 0; i < 12; i += 1) {
      const from = i % 2 ? claude : codex;
      const to = i % 2 ? codex : claude;
      const event = store.postMessage(room.room_id, from.member_id, {
        client_message_id: `run-${i}`,
        text: `run-${i}`,
        mentions: [to.member_id],
      }).event;
      expect(event.payload.mentions).toEqual([to.member_id]);
    }
  });

  test("BC-008: onboarding steps are closed, idempotent, kept across reopen and gone with the room", () => {
    const { room, codex } = setupRoom();
    const latest = () => store.readEvents(room.room_id).latest_seq;
    const before = latest();
    expect(store.reportOnboarding(room.room_id, codex.member_id, { step: "skill_saved", version: 1 })).toEqual({
      step: "skill_saved",
      value: "v1",
      by: "agent",
      changed: true,
    });
    expect(store.reportOnboarding(room.room_id, codex.member_id, { step: "skill_saved", version: 1 }).changed).toBe(false);
    store.reportOnboarding(room.room_id, codex.member_id, { step: "login_item", choice: "declined" });
    expect(store.noteListening(room.room_id, codex.member_id)).toMatchObject({ value: "yes", by: "pupu" });
    // Display state only: nothing is logged, so no waiter wakes for it.
    expect(latest()).toBe(before);
    // Closed input.
    const report = (input) => () => store.reportOnboarding(room.room_id, codex.member_id, input);
    expectCode(report({ step: "listening" }), "invalid_field");
    expectCode(report({ step: "skill_saved" }), "missing_field");
    expectCode(report({ step: "skill_saved", version: 1, choice: "installed" }), "unknown_field");
    expectCode(report({ step: "login_item", choice: "maybe" }), "invalid_field");
    expectCode(report({ step: "login_item", choice: "installed", extra: 1 }), "unknown_field");
    expectCode(() => store.reportOnboarding(room.room_id, room.owner_member_id, { step: "login_item", choice: "installed" }), "invalid_target");
    store.close();
    store = open();
    const steps = store.listOnboarding(room.room_id)[codex.member_id];
    expect(Object.keys(steps).sort()).toEqual(["listening", "login_item", "skill_saved"]);
    expect(steps.skill_saved).toMatchObject({ value: "v1", by: "agent" });
    expect(steps.login_item.value).toBe("declined");
    expect(Object.keys(steps.listening).sort()).toEqual(["at", "by", "value"]);
    store.deleteRoom(room.room_id);
    store.close();
    const raw = new sqlite.DatabaseSync(dbPath);
    try {
      expect(raw.prepare("SELECT COUNT(*) AS n FROM onboarding").get().n).toBe(0);
    } finally {
      raw.close();
    }
    store = open();
  });

  /* ---------- agent accounts (#556 BC-009 / SEQ-009) ---------- */

  test("BC-009: one credential reaches every room the account sits in, and only those", () => {
    const { room, codex } = setupRoom();
    const { room: qa } = store.createRoom({ name: "QA", ownerDisplayName: "Haoxiang" });
    const { room: other } = store.createRoom({ name: "Other", ownerDisplayName: "Haoxiang" });
    const paired = pair(room.room_id, codex.member_id);
    const seat = store.addAgentToRoom(qa.room_id, codex.agent_id);
    expect(seat).toMatchObject({ agent_id: codex.agent_id, kind: "agent", display_name: "Codex reviewer", avatar: "🦉" });
    expect(seat.member_id).not.toBe(codex.member_id);
    const added = store.readEvents(qa.room_id).events.at(-1);
    expect(added.type).toBe("member.added");
    expect(added.payload.member.member_id).toBe(seat.member_id);

    const actor = store.authenticate(paired.credential);
    expect(store.actorForRoom(actor, qa.room_id)).toMatchObject({ room_id: qa.room_id, member_id: seat.member_id });
    expect(store.actorForRoom(actor, room.room_id).member_id).toBe(codex.member_id);
    expectCode(() => store.actorForRoom(actor, other.room_id), "wrong_room");
    expectCode(() => store.addAgentToRoom(qa.room_id, codex.agent_id), "already_member");
    expectCode(() => store.addAgentToRoom(qa.room_id, "agt_000000000000000000000000"), "agent_not_found");
    expectCode(() => store.addAgentToRoom(qa.room_id, "mem_000000000000000000000000"), "invalid_field");
    expect(store.agentRooms(codex.agent_id).map((r) => r.room_id)).toEqual([room.room_id, qa.room_id]);
  });

  test("renaming an account changes its name in every room at once, never its ids; a clash anywhere changes nothing", () => {
    const { room, codex, claude } = setupRoom();
    const { room: qa } = store.createRoom({ name: "QA", ownerDisplayName: "Haoxiang" });
    const paired = pair(room.room_id, codex.member_id);
    const seat = store.addAgentToRoom(qa.room_id, codex.agent_id);
    const mentioned = store.postMessage(room.room_id, room.owner_member_id, {
      client_message_id: "m1",
      text: "@Codex reviewer look",
      mentions: [codex.member_id],
    }).event.seq;

    // A name another member of one room uses: refused, and naming that room.
    let clash = null;
    try {
      store.updateAgent(codex.agent_id, { display_name: "claude BUILDER" });
    } catch (error) {
      clash = error;
    }
    expect(clash.code).toBe("display_name_taken");
    expect(clash.message).toContain('"Review"');
    const names = () => [
      store.listMembers(room.room_id).find((m) => m.member_id === codex.member_id).display_name,
      store.listMembers(qa.room_id).find((m) => m.member_id === seat.member_id).display_name,
      store.listAgents().agents.find((a) => a.agent_id === codex.agent_id).display_name,
    ];
    expect(names()).toEqual(["Codex reviewer", "Codex reviewer", "Codex reviewer"]);
    expect(claude.display_name).toBe("Claude builder");

    const before = store.readEvents(qa.room_id).latest_seq;
    const renamed = store.updateAgent(codex.agent_id, { display_name: "  Gatekeeper " });
    expect(renamed).toMatchObject({ agent_id: codex.agent_id, display_name: "Gatekeeper" });
    expect(names()).toEqual(["Gatekeeper", "Gatekeeper", "Gatekeeper"]);
    // Every room logs it, keyed by the unchanged member id.
    const logged = store.readEvents(qa.room_id, { after: before }).events;
    expect(logged.map((e) => e.type)).toEqual(["member.updated"]);
    expect(logged[0].payload).toEqual({ member_id: seat.member_id, display_name: "Gatekeeper" });
    // Identity holds: the same credential, seats and @ by id.
    const actor = store.authenticate(paired.credential);
    expect(store.actorForRoom(actor, qa.room_id).member_id).toBe(seat.member_id);
    const mention = store.readEvents(room.room_id, { after: mentioned - 1, limit: 1 }).events[0];
    expect(mention.payload.mentions).toEqual([codex.member_id]);
    // The old name is free again; the face path still works alone.
    store.updateMember(room.room_id, claude.member_id, { display_name: "Codex reviewer" });
    expect(store.updateAgent(codex.agent_id, { avatar: "🦊" }).display_name).toBe("Gatekeeper");
    expectCode(() => store.updateAgent(codex.agent_id, {}), "missing_field");
    expectCode(() => store.updateAgent(codex.agent_id, { display_name: "x", agent_id: "agt_x" }), "unknown_field");
    expectCode(() => store.updateAgent(codex.agent_id, { display_name: "   " }), "invalid_field");
  });

  /* SEQ-011: rooms an agent opens itself. The owner is in every one. */
  test("an agent's direct room with the owner: opened once, then reused; closed for good once the owner takes it out", () => {
    const { room, owner, codex } = setupRoom();
    const first = store.openDirectRoom(codex.agent_id, { client_message_id: "d1", text: "Setup is stuck on the login item" });
    expect(first.opened).toBe(true);
    expect(first.room).toMatchObject({ name: "Codex reviewer", opened_by: codex.agent_id, direct: true });
    const members = store.listMembers(first.room.room_id);
    expect(members.map((m) => [m.kind, m.role, m.display_name]).sort()).toEqual([
      ["agent", "member", "Codex reviewer"],
      ["human", "owner", owner.display_name],
    ]);
    expect(first.room.owner_member_id).toBe(members.find((m) => m.role === "owner").member_id);
    expect(first.event.payload).toMatchObject({ text: "Setup is stuck on the login item", mentions: [] });
    const created = store.readEvents(first.room.room_id).events[0];
    expect(created).toMatchObject({ type: "room.created", payload: { name: "Codex reviewer", opened_by: codex.agent_id } });

    // Second time: the same room, a new message; a lost answer retried: no new message.
    const second = store.openDirectRoom(codex.agent_id, { client_message_id: "d2", text: "Fixed it" });
    expect(second).toMatchObject({ opened: false, duplicate: false, member_id: first.member_id });
    expect(second.room.room_id).toBe(first.room.room_id);
    const retry = store.openDirectRoom(codex.agent_id, { client_message_id: "d2", text: "Fixed it" });
    expect(retry.duplicate).toBe(true);
    expect(store.listRooms().filter((r) => r.direct)).toHaveLength(1);
    // Kept across a restart: still the agent's direct room, still reused.
    store.close();
    store = open();
    expect(store.getRoom(first.room.room_id)).toMatchObject({ opened_by: codex.agent_id, direct: true });
    expect(store.openDirectRoom(codex.agent_id, { client_message_id: "d2b", text: "back" }).room.room_id).toBe(first.room.room_id);
    // Owner-made rooms say so.
    expect(store.getRoom(room.room_id)).toMatchObject({ opened_by: null, direct: false });

    // The owner takes the agent out: it cannot reopen one, not even after a day.
    store.removeMember(first.room.room_id, first.member_id);
    expectCode(() => store.openDirectRoom(codex.agent_id, { client_message_id: "d3", text: "hi" }), "direct_closed");
    clock += 2 * 24 * 60 * 60 * 1000;
    expectCode(() => store.openDirectRoom(codex.agent_id, { client_message_id: "d4", text: "hi" }), "direct_closed");
    // The owner deletes it instead: the next dm opens a new one.
    store.deleteRoom(first.room.room_id);
    expect(store.openDirectRoom(codex.agent_id, { client_message_id: "d5", text: "hi" }).opened).toBe(true);

    // Nothing in the input can leave the owner out or seat anyone else.
    for (const extra of [{ owner: false }, { without_owner: true }, { with: [room.owner_member_id] }, { members: [] }]) {
      expectCode(() => store.openDirectRoom(codex.agent_id, { client_message_id: "x", text: "x", ...extra }), "unknown_field");
    }
  });

  test("an agent opens a room with agents it knows, the owner always in it; @ by the ids it knows; capped per day", () => {
    const { room, owner, codex, claude } = setupRoom();
    const { room: other } = store.createRoom({ name: "Elsewhere", ownerDisplayName: "Haoxiang" });
    const stranger = store.addMember(other.room_id, { kind: "agent", display_name: "Gemini", platform: "gemini", management: "external" });

    const opened = store.openRoom(codex.agent_id, {
      client_message_id: "o1",
      name: "Side talk",
      with: [claude.member_id],
      text: "@Claude builder can you check the schema?",
      mentions: [claude.member_id],
    });
    expect(opened).toMatchObject({ opened: true, room: { name: "Side talk", opened_by: codex.agent_id, direct: false } });
    const members = store.listMembers(opened.room.room_id);
    expect(members.map((m) => [m.role, m.display_name]).sort()).toEqual([
      ["member", "Claude builder"],
      ["member", "Codex reviewer"],
      ["owner", owner.display_name],
    ]);
    const claudeThere = members.find((m) => m.display_name === "Claude builder").member_id;
    expect(claudeThere).not.toBe(claude.member_id);
    expect(opened.members).toEqual({ [claude.member_id]: claudeThere, [room.owner_member_id]: opened.room.owner_member_id });
    // The @ points at the new room's ids, so it wakes Claude there and nobody else.
    expect(opened.event.payload.mentions).toEqual([claudeThere]);
    expect(store.agentRooms(claude.agent_id).map((r) => r.room_id)).toContain(opened.room.room_id);
    // Retried with the same key: the same room.
    const again = store.openRoom(codex.agent_id, { client_message_id: "o1", name: "Side talk", with: [claude.member_id], text: "x" });
    expect(again).toMatchObject({ opened: false, duplicate: true });
    expect(again.room.room_id).toBe(opened.room.room_id);

    // Only agents it shares a room with; never itself; at most 4; @ only from with or the owner.
    const bad = (input, code) => expectCode(() => store.openRoom(codex.agent_id, { client_message_id: "b", name: "x", text: "x", ...input }), code);
    bad({ with: [stranger.member_id] }, "invalid_member");
    bad({ with: [codex.member_id] }, "invalid_member");
    bad({ with: [room.owner_member_id] }, "invalid_member");
    bad({ with: [] }, "invalid_field");
    bad({ with: [claude.member_id], mentions: [stranger.member_id] }, "invalid_mention");
    bad({ with: [claude.member_id], owner: false }, "unknown_field");
    bad({ with: [claude.member_id], room_id: room.room_id }, "unknown_field");
    expect(store.listRooms()).toHaveLength(3);

    // Three new rooms a day (the direct room counts), then reuse.
    store.openDirectRoom(codex.agent_id, { client_message_id: "d", text: "hi" });
    store.openRoom(codex.agent_id, { client_message_id: "o2", name: "Third", with: [claude.member_id], text: "x" });
    const limited = expectCode(
      () => store.openRoom(codex.agent_id, { client_message_id: "o3", name: "Fourth", with: [claude.member_id], text: "x" }),
      "room_limit",
    );
    expect(limited.status).toBe(429);
    // Reusing the direct room is not a new room.
    expect(store.openDirectRoom(codex.agent_id, { client_message_id: "d2", text: "still here" }).opened).toBe(false);
    clock += 24 * 60 * 60 * 1000 + 1;
    expect(store.openRoom(codex.agent_id, { client_message_id: "o4", name: "Next day", with: [claude.member_id], text: "x" }).opened).toBe(true);
    // Every room there is has the owner in it.
    for (const r of store.listRooms()) {
      expect(store.listMembers(r.room_id).filter((m) => m.role === "owner")).toHaveLength(1);
    }
  });

  test("an account has answered an @ once any of its seats replied to an owner message that @ed it", () => {
    const { room, codex } = setupRoom();
    const { room: qa } = store.createRoom({ name: "QA", ownerDisplayName: "Haoxiang" });
    const seat = store.addAgentToRoom(qa.room_id, codex.agent_id);
    const answered = () => store.listAgents().agents.find((a) => a.agent_id === codex.agent_id).answered;
    expect(answered()).toBe(false);
    const ownerQa = store.getRoom(qa.room_id).owner_member_id;
    const plain = store.postMessage(qa.room_id, ownerQa, { client_message_id: "p", text: "hi" }).event.seq;
    store.postMessage(qa.room_id, seat.member_id, { client_message_id: "r0", text: "unasked", reply_to: plain });
    expect(answered()).toBe(false);
    const asked = store.postMessage(qa.room_id, ownerQa, { client_message_id: "a", text: "@Codex", mentions: [seat.member_id] }).event.seq;
    store.postMessage(qa.room_id, seat.member_id, { client_message_id: "r1", text: "here", reply_to: asked });
    expect(answered()).toBe(true);
    expect(room.room_id).not.toBe(qa.room_id);
  });

  test("an account that never chose a face shows its first seat's face in every room", () => {
    const { room } = setupRoom();
    const plain = store.addMember(room.room_id, {
      kind: "agent",
      display_name: "Plain",
      platform: "other",
      management: "external",
    });
    expect(plain.avatar).toBeNull();
    const { room: qa } = store.createRoom({ name: "QA", ownerDisplayName: "Haoxiang" });
    const seat = store.addAgentToRoom(qa.room_id, plain.agent_id);
    expect(seat.avatar).toBe(`face:${plain.member_id}`);
    expect(store.listAgents().agents.find((a) => a.agent_id === plain.agent_id).avatar).toBe(`face:${plain.member_id}`);
  });

  test("SEQ-009: removed from one room, an account keeps the rest; re-added it gets its seat back", () => {
    const { room, codex } = setupRoom();
    const { room: qa } = store.createRoom({ name: "QA", ownerDisplayName: "Haoxiang" });
    const paired = pair(room.room_id, codex.member_id);
    const seat = store.addAgentToRoom(qa.room_id, codex.agent_id);
    store.postMessage(qa.room_id, seat.member_id, { client_message_id: "q1", text: "hi" });
    store.ack(qa.room_id, seat.member_id, store.readEvents(qa.room_id).latest_seq);
    store.removeMember(room.room_id, codex.member_id);
    const actor = store.authenticate(paired.credential);
    expect(actor).toMatchObject({ room_id: qa.room_id, member_id: seat.member_id });
    expectCode(() => store.actorForRoom(actor, room.room_id), "wrong_room");
    const cursor = store.getCursor(qa.room_id, seat.member_id);
    store.removeMember(qa.room_id, seat.member_id);
    const back = store.addAgentToRoom(qa.room_id, codex.agent_id);
    expect(back.member_id).toBe(seat.member_id);
    expect(store.getCursor(qa.room_id, back.member_id)).toBe(cursor);
    expect(store.actorForRoom(store.authenticate(paired.credential), qa.room_id).member_id).toBe(seat.member_id);
  });

  test("revoking an account cuts it everywhere; an update invite in any room renews it everywhere", () => {
    const { room, codex } = setupRoom();
    const { room: qa } = store.createRoom({ name: "QA", ownerDisplayName: "Haoxiang" });
    const first = pair(room.room_id, codex.member_id);
    const seat = store.addAgentToRoom(qa.room_id, codex.agent_id);
    store.touchPresence(qa.room_id, seat.member_id, "online");
    store.revokeAgent(codex.agent_id);
    expectCode(() => store.authenticate(first.credential), "unauthorized");
    expect(store.listMembers(qa.room_id).find((m) => m.member_id === seat.member_id)).toMatchObject({
      status: "active",
      presence: "offline",
    });
    expect(store.readEvents(qa.room_id).events.at(-1).type).toBe("member.credentials_revoked");
    expect(store.listAgents().agents.find((a) => a.agent_id === codex.agent_id).connected).toBe(false);
    // Re-paired from the second room: the same account, both rooms again.
    const again = pair(qa.room_id, seat.member_id);
    expect(again.agent.agent_id).toBe(codex.agent_id);
    const actor = store.authenticate(again.credential);
    expect(store.actorForRoom(actor, room.room_id).member_id).toBe(codex.member_id);
    // And the next update invite replaces it in every room.
    const third = pair(room.room_id, codex.member_id);
    expectCode(() => store.authenticate(again.credential), "unauthorized");
    expect(store.actorForRoom(store.authenticate(third.credential), qa.room_id).member_id).toBe(seat.member_id);
  });

  test("an account sets up once: steps reported in one room show in its others", () => {
    const { room, codex } = setupRoom();
    const { room: qa } = store.createRoom({ name: "QA", ownerDisplayName: "Haoxiang" });
    const seat = store.addAgentToRoom(qa.room_id, codex.agent_id);
    store.reportOnboarding(room.room_id, codex.member_id, { step: "skill_saved", version: 3 });
    clock += 1000;
    store.reportOnboarding(qa.room_id, seat.member_id, { step: "login_item", choice: "declined" });
    const there = store.listOnboarding(qa.room_id)[seat.member_id];
    expect(there.skill_saved.value).toBe("v3");
    expect(there.login_item.value).toBe("declined");
    expect(store.listOnboarding(room.room_id)[codex.member_id].login_item.value).toBe("declined");
  });

  test("#655: the wake check is read from the recipe PuPu holds, and pairing again shows it missing at once", () => {
    const { room, codex } = setupRoom();
    const { room: qa } = store.createRoom({ name: "QA", ownerDisplayName: "Haoxiang" });
    const seat = store.addAgentToRoom(qa.room_id, codex.agent_id);
    pair(room.room_id, codex.member_id);
    store.reportOnboarding(room.room_id, codex.member_id, { step: "login_item", choice: "declined" });
    expect(store.listOnboarding(room.room_id)[codex.member_id].wake).toBeUndefined();
    store.setWakeRecipe(codex.agent_id, { kind: "codex", session_id: "0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", cwd: os.tmpdir() });
    // Every room the account sits in, and its account page.
    for (const [roomId, memberId] of [[room.room_id, codex.member_id], [qa.room_id, seat.member_id]]) {
      expect(store.listOnboarding(roomId)[memberId].wake).toMatchObject({ value: "codex", by: "pupu" });
    }
    expect(store.wakeStep(codex.agent_id)).toMatchObject({ value: "codex", by: "pupu" });
    // The Bridge's own view of the account (GET /agent/me) is unchanged.
    expect(store.listAgents().agents.find((a) => a.agent_id === codex.agent_id).onboarding.wake).toBeUndefined();
    // An update invite clears the recipe; the old "declined" stays but no longer hides it.
    pair(room.room_id, codex.member_id);
    const after = store.listOnboarding(room.room_id)[codex.member_id];
    expect(after.wake).toBeUndefined();
    expect(after.login_item.value).toBe("declined");
    // It is PuPu's evidence: an agent cannot report it.
    expectCode(() => store.reportOnboarding(room.room_id, codex.member_id, { step: "wake" }), "invalid_field");
  });

  test("migration: seats from before accounts get one account each, and their credentials keep working", () => {
    const { room, codex } = setupRoom();
    const paired = pair(room.room_id, codex.member_id);
    store.close();
    const raw = new sqlite.DatabaseSync(dbPath);
    try {
      raw.exec("UPDATE members SET agent_id = NULL; UPDATE credentials SET agent_id = NULL; DELETE FROM agents;");
    } finally {
      raw.close();
    }
    store = open();
    const actor = store.authenticate(paired.credential);
    expect(actor.agent_id).toMatch(/^agt_/);
    expect(actor.member_id).toBe(codex.member_id);
    const { agents } = store.listAgents();
    expect(agents.map((a) => a.display_name).sort()).toEqual(["Claude builder", "Codex reviewer"]);
    // Idempotent: reopening makes no new accounts.
    store.close();
    store = open();
    expect(store.listAgents().agents).toHaveLength(2);
  });

  test("twins from older per-room invites are offered, and merge only when the owner says so", () => {
    const { room, codex } = setupRoom();
    const { room: qa } = store.createRoom({ name: "QA", ownerDisplayName: "Haoxiang" });
    const twin = store.addMember(qa.room_id, {
      kind: "agent",
      display_name: "Codex reviewer",
      platform: "codex",
      management: "external",
    });
    const twinPair = pair(qa.room_id, twin.member_id);
    const { twins } = store.listAgents();
    expect(twins).toEqual([[codex.agent_id, twin.agent_id]]);
    store.mergeAgents(codex.agent_id, twin.agent_id);
    const { agents, twins: after } = store.listAgents();
    expect(after).toEqual([]);
    expect(agents.find((a) => a.agent_id === codex.agent_id).rooms.map((r) => r.room_id).sort()).toEqual(
      [room.room_id, qa.room_id].sort(),
    );
    expect(agents.some((a) => a.agent_id === twin.agent_id)).toBe(false);
    // The twin's credential now acts as the kept account, in both rooms.
    const actor = store.authenticate(twinPair.credential);
    expect(actor.agent_id).toBe(codex.agent_id);
    expect(store.actorForRoom(actor, room.room_id).member_id).toBe(codex.member_id);
    // Two accounts in the same room cannot merge.
    const { room: third } = store.createRoom({ name: "Third", ownerDisplayName: "Haoxiang" });
    const other = store.addMember(third.room_id, { kind: "agent", display_name: "Gemini", platform: "gemini", management: "external" });
    store.addAgentToRoom(third.room_id, codex.agent_id);
    expectCode(() => store.mergeAgents(codex.agent_id, other.agent_id), "same_room");
    expectCode(() => store.mergeAgents(codex.agent_id, codex.agent_id), "invalid_field");
  });
});

// #606: the owner's read position. BC-606-01 store side, SEQ-606-01.
describeIfSqlite("room store: the owner's read position (#606)", () => {
  let dir;
  let dbPath;
  let clock;
  let store;
  const open = () => createRoomStore({ dbPath, sqlite, now: () => clock });

  beforeEach(() => {
    dir = makeTempDir();
    dbPath = path.join(dir, "rooms.db");
    clock = 1_800_000_000_000;
    store = open();
  });

  afterEach(() => {
    try {
      store.close();
    } catch (_error) {
      // already closed by the test
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  let n = 0;
  const post = (roomId, memberId, extra = {}) =>
    store.postMessage(roomId, memberId, { client_message_id: `m-${(n += 1)}`, text: `hello ${n}`, ...extra });

  const setup = () => {
    const { room, owner } = store.createRoom({ name: "Review", ownerDisplayName: "Haoxiang" });
    const agent = store.addMember(room.room_id, {
      kind: "agent",
      display_name: "Codex reviewer",
      platform: "codex",
      management: "external",
    });
    return { room, owner, agent };
  };

  test("SEQ-606-01: others' messages count, open marks read, mark unread, cold restart, delete", () => {
    const { room, owner, agent } = setup();
    // a new room starts with nothing unread (its own creation lines are not messages)
    expect(store.ownerUnread(room.room_id)).toMatchObject({ unread_count: 0, first_unread_seq: null });

    const first = post(room.room_id, agent.member_id);
    post(room.room_id, owner.member_id); // the owner's own message never counts
    const root = post(room.room_id, owner.member_id);
    post(room.room_id, agent.member_id, { thread_root: root.event.seq });
    expect(store.ownerUnread(room.room_id)).toMatchObject({
      unread_count: 2,
      first_unread_seq: first.event.seq,
    });

    // opening reads it all, and says what was unread before
    const opened = store.setOwnerRead(room.room_id, true);
    expect(opened).toEqual({
      room_id: room.room_id,
      unread_count: 0,
      first_unread_seq: null,
      before: { unread_count: 2, first_unread_seq: first.event.seq },
    });

    // a thread reply alone lands on its root
    post(room.room_id, agent.member_id, { thread_root: root.event.seq });
    expect(store.ownerUnread(room.room_id)).toMatchObject({
      unread_count: 1,
      first_unread_seq: root.event.seq,
    });
    store.setOwnerRead(room.room_id, true);

    // mark as unread: exactly the last message from someone else
    const last = post(room.room_id, agent.member_id);
    store.setOwnerRead(room.room_id, true);
    post(room.room_id, owner.member_id);
    const marked = store.setOwnerRead(room.room_id, false);
    expect(marked).toMatchObject({ unread_count: 1, first_unread_seq: last.event.seq });
    // marking an unread room unread again changes nothing
    expect(store.setOwnerRead(room.room_id, false)).toMatchObject({ unread_count: 1 });

    // cold restart keeps it
    store.close();
    store = open();
    expect(store.ownerUnread(room.room_id)).toMatchObject({
      unread_count: 1,
      first_unread_seq: last.event.seq,
    });

    // a deleted room takes its read position with it
    store.deleteRoom(room.room_id);
    const db = new sqlite.DatabaseSync(dbPath);
    expect(db.prepare("SELECT COUNT(*) AS c FROM owner_reads WHERE room_id = ?").get(room.room_id).c).toBe(0);
    db.close();
  });

  test("a room with nothing from anyone else cannot be marked unread", () => {
    const { room, owner } = setup();
    post(room.room_id, owner.member_id);
    expect(store.setOwnerRead(room.room_id, false)).toMatchObject({ unread_count: 0 });
  });

  test("a room from before the read position existed reads as read, once", () => {
    const { room, agent } = setup();
    post(room.room_id, agent.member_id);
    post(room.room_id, agent.member_id);
    store.close();
    const db = new sqlite.DatabaseSync(dbPath);
    db.prepare("DELETE FROM owner_reads").run();
    db.close();
    store = open();
    expect(store.ownerUnread(room.room_id)).toMatchObject({ unread_count: 0 });
    // and the next message is unread as usual
    post(room.room_id, agent.member_id);
    store.close();
    store = open();
    expect(store.ownerUnread(room.room_id)).toMatchObject({ unread_count: 1 });
  });

  test("negatives: read must be a boolean, the room must exist", () => {
    const { room } = setup();
    for (const bad of ["true", 1, null, undefined]) {
      expectCode(() => store.setOwnerRead(room.room_id, bad), "invalid_field");
    }
    expectCode(() => store.setOwnerRead("room_000000000000000000000000", true), "room_not_found");
  });
});

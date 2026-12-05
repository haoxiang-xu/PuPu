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
const describeIfSqlite = sqlite ? describe : describe.skip;

const {
  createRoomStore,
  TYPING_TTL_MS,
  MAX_REACTIONS_PER_MEMBER,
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
      room_id: room.room_id,
      member_id: codex.member_id,
      operations: ["read", "post", "ack", "presence"],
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

    const claudePair = pair(room.room_id, claude.member_id);
    const pending = store.issueInvite(room.room_id, claude.member_id);
    store.removeMember(room.room_id, claude.member_id);
    expectCode(() => store.authenticate(claudePair.credential), "unauthorized");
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

  test("deleting a room purges it and kills its credentials", () => {
    const { room, codex } = setupRoom();
    const paired = pair(room.room_id, codex.member_id);
    store.deleteRoom(room.room_id);
    expect(store.listRooms()).toEqual([]);
    expectCode(() => store.authenticate(paired.credential), "unauthorized");
    expectCode(() => store.readEvents(room.room_id), "room_not_found");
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
});

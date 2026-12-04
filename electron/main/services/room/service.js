// Room service (#556 S1): owns rooms.db and the optional local Agent Bridge.
//
// The renderer is the room OWNER and reaches this service only through the
// `room:*` IPC channels (BC-001). External agents reach it only through the
// Agent Bridge HTTP API (BC-002). Neither path can see the other's secrets:
// the renderer receives a one-time invite code (short-lived, single-use) but
// never a connector credential.

const { createRoomStore } = require("./store");
const { createAgentBridgeServer, BASE_PATH } = require("./bridge_server");
const { RoomError, invalid } = require("./errors");
const v = require("./validate");

const DB_FILE_NAME = "rooms.db";
const DISCOVERY_DIR = "agent-bridge";
const DISCOVERY_FILE = "endpoint.json";
const ROOM_IPC_SCHEMA = "pupu.room.v1";

const unavailable = (cause) =>
  new RoomError(
    "room_storage_unavailable",
    `Room storage is unavailable${cause ? `: ${cause}` : ""}`,
    503,
  );

const createRoomService = ({ app, fs, path, sqlite, http, now } = {}) => {
  if (!app || !fs || !path || !sqlite || !http) {
    throw new Error("createRoomService: missing dependencies");
  }

  let store = null;
  let bridge = null;
  let initError = null;

  const discoveryPath = () =>
    path.join(app.getPath("userData"), DISCOVERY_DIR, DISCOVERY_FILE);

  const referenceClientPath = () =>
    path.join(app.getAppPath(), "scripts", "agent-bridge", "pupu-room.cjs");

  const requireStore = () => {
    if (!store) throw unavailable(initError?.code || initError?.message);
    return store;
  };

  const startBridge = async () => {
    const s = requireStore();
    if (!bridge) {
      bridge = createAgentBridgeServer({
        store: s,
        http,
        fs,
        path,
        discoveryPath: discoveryPath(),
        appVersion: typeof app.getVersion === "function" ? app.getVersion() : "unknown",
      });
    }
    const preferredPort = Number(s.getMeta("bridge_port")) || 0;
    const result = await bridge.start({ preferredPort });
    s.setMeta("bridge_port", result.port);
    return result;
  };

  // Never throws: a broken rooms.db degrades rooms only, not the chat app.
  const init = async () => {
    try {
      store = createRoomStore({
        dbPath: path.join(app.getPath("userData"), DB_FILE_NAME),
        sqlite,
        now,
      });
      if (store.getMeta("bridge_enabled") === "1") {
        await startBridge();
      }
    } catch (error) {
      initError = error;
      console.error("[room] init failed:", error?.code || error?.message);
    }
  };

  // Synchronous on purpose: will-quit does not await. bridge.stop() releases
  // long-pollers, removes the discovery file and closes the listener in its
  // synchronous prefix; the store is closed immediately after.
  const close = () => {
    if (bridge) {
      bridge.stop().catch(() => {
        // Quit must proceed.
      });
    }
    if (store) store.close();
    store = null;
  };

  const bridgeStatus = () => {
    const enabled = store ? store.getMeta("bridge_enabled") === "1" : false;
    const status = bridge
      ? bridge.status()
      : { running: false, endpoint: null, port: null };
    return {
      enabled,
      running: status.running,
      endpoint: status.endpoint,
      available: Boolean(store),
    };
  };

  const setBridgeEnabled = async (enabled) => {
    const s = requireStore();
    if (typeof enabled !== "boolean") {
      throw invalid("invalid_field", "enabled must be a boolean");
    }
    s.setMeta("bridge_enabled", enabled ? "1" : "0");
    if (enabled) {
      await startBridge();
    } else if (bridge) {
      await bridge.stop();
    }
    return bridgeStatus();
  };

  const buildInstruction = ({ room, member, code, expiresAt, endpoint }) => {
    const origin = endpoint.slice(0, endpoint.length - BASE_PATH.length);
    return [
      `PuPu room invite: join "${room.name}" as "${member.display_name}".`,
      `This code is single-use and expires at ${new Date(expiresAt).toISOString()}.`,
      "",
      "Join with the PuPu reference client:",
      `  node "${referenceClientPath()}" pair --endpoint ${origin} --code ${code} --profile ${member.member_id}`,
      "",
      "Or over HTTP (loopback only):",
      `  POST ${endpoint}/pair`,
      "  Headers: Content-Type: application/json, Agent-Bridge-Version: 1",
      `  Body: {"code":"${code}","connector":{"id":"<unique client id>","name":"<client name>"}}`,
      "The response contains a long-lived credential. Store it privately and never paste it into a chat, issue or log.",
      "",
      "You can read and post only while this chat is active. PuPu cannot wake this chat later.",
      "",
      "To answer @mentions even when no chat is open, keep a watcher running after pairing.",
      "It runs your command once per mention, with the room on stdin, and posts its stdout as the reply:",
      `  node "${referenceClientPath()}" watch --profile ${member.member_id} --on-mention '<command that reads stdin and prints a reply>'`,
    ].join("\n");
  };

  const envelope = (payload, allowed, required = []) => {
    v.closedObject(payload, "room request", ["schema", ...allowed], [
      "schema",
      ...required,
    ]);
    if (payload.schema !== ROOM_IPC_SCHEMA) {
      throw new RoomError(
        "unsupported_schema",
        `Room requests must use schema ${ROOM_IPC_SCHEMA}`,
      );
    }
    return payload;
  };

  /* ---------- owner operations (renderer IPC) ---------- */

  const ops = {
    listRooms: (payload) => {
      envelope(payload, []);
      return { rooms: requireStore().listRooms() };
    },
    createRoom: (payload) => {
      const p = envelope(payload, ["name", "owner_display_name"], ["name"]);
      return requireStore().createRoom({
        name: p.name,
        ownerDisplayName: p.owner_display_name ?? "Owner",
      });
    },
    renameRoom: (payload) => {
      const p = envelope(payload, ["room_id", "name"], ["room_id", "name"]);
      return { room: requireStore().renameRoom(p.room_id, p.name) };
    },
    deleteRoom: (payload) => {
      const p = envelope(payload, ["room_id"], ["room_id"]);
      return requireStore().deleteRoom(p.room_id);
    },
    listMembers: (payload) => {
      const p = envelope(payload, ["room_id"], ["room_id"]);
      const s = requireStore();
      const members = s.listMembers(p.room_id);
      // Owner UI only: how far each member has acked, so the transcript can
      // say who has read a mention. The Bridge's member shape is unchanged.
      const read_cursors = {};
      for (const m of members) {
        read_cursors[m.member_id] = s.getCursor(p.room_id, m.member_id);
      }
      return { members, read_cursors };
    },
    addMember: (payload) => {
      const p = envelope(payload, ["room_id", "member"], ["room_id", "member"]);
      return { member: requireStore().addMember(p.room_id, p.member) };
    },
    updateMember: (payload) => {
      const p = envelope(payload, ["room_id", "member_id", "changes"], [
        "room_id",
        "member_id",
        "changes",
      ]);
      return {
        member: requireStore().updateMember(p.room_id, p.member_id, p.changes),
      };
    },
    removeMember: (payload) => {
      const p = envelope(payload, ["room_id", "member_id"], ["room_id", "member_id"]);
      return { member: requireStore().removeMember(p.room_id, p.member_id) };
    },
    revokeMemberAccess: (payload) => {
      const p = envelope(payload, ["room_id", "member_id"], ["room_id", "member_id"]);
      return {
        member: requireStore().revokeMemberCredentials(p.room_id, p.member_id),
      };
    },
    issueInvite: (payload) => {
      const p = envelope(payload, ["room_id", "member_id", "ttl_ms"], [
        "room_id",
        "member_id",
      ]);
      const status = bridgeStatus();
      if (!status.running || !status.endpoint) {
        throw new RoomError(
          "agent_bridge_disabled",
          "Enable the Agent Bridge before inviting an agent",
          409,
        );
      }
      const s = requireStore();
      const { invite, code } = s.issueInvite(p.room_id, p.member_id, {
        ttlMs: p.ttl_ms,
      });
      const room = s.getRoom(p.room_id);
      const member = s
        .listMembers(p.room_id)
        .find((m) => m.member_id === p.member_id);
      return {
        invite,
        code,
        instruction: buildInstruction({
          room,
          member,
          code,
          expiresAt: invite.expires_at,
          endpoint: status.endpoint,
        }),
      };
    },
    listInvites: (payload) => {
      const p = envelope(payload, ["room_id"], ["room_id"]);
      return { invites: requireStore().listInvites(p.room_id) };
    },
    revokeInvite: (payload) => {
      const p = envelope(payload, ["room_id", "invite_id"], ["room_id", "invite_id"]);
      return { invite: requireStore().revokeInvite(p.room_id, p.invite_id) };
    },
    postMessage: (payload) => {
      const p = envelope(payload, ["room_id", "message"], ["room_id", "message"]);
      const s = requireStore();
      const room = s.getRoom(p.room_id);
      // The renderer always posts as the owner; it cannot choose a sender.
      return s.postMessage(room.room_id, room.owner_member_id, p.message);
    },
    readEvents: (payload) => {
      const p = envelope(payload, ["room_id", "after", "limit"], ["room_id"]);
      return requireStore().readEvents(p.room_id, {
        after: p.after ?? 0,
        limit: p.limit ?? v.LIMITS.PAGE_EVENTS,
      });
    },
    getBridgeStatus: (payload) => {
      envelope(payload, []);
      return bridgeStatus();
    },
    setBridgeEnabled: async (payload) => {
      const p = envelope(payload, ["enabled"], ["enabled"]);
      return setBridgeEnabled(p.enabled);
    },
  };

  return {
    init,
    close,
    ops,
    bridgeStatus,
    // Test seam only.
    _getStore: () => store,
  };
};

module.exports = { createRoomService, ROOM_IPC_SCHEMA };

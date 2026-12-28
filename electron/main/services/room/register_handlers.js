const { CHANNELS } = require("../../../shared/channels");

// channel -> service op. Kept as data so the parity test can assert that every
// ROOM channel has exactly one handler and the preload bridge uses the same
// set.
const ROOM_CHANNEL_OPS = Object.freeze({
  [CHANNELS.ROOM.LIST_ROOMS]: "listRooms",
  [CHANNELS.ROOM.CREATE_ROOM]: "createRoom",
  [CHANNELS.ROOM.RENAME_ROOM]: "renameRoom",
  [CHANNELS.ROOM.DELETE_ROOM]: "deleteRoom",
  [CHANNELS.ROOM.LIST_MEMBERS]: "listMembers",
  [CHANNELS.ROOM.ADD_MEMBER]: "addMember",
  [CHANNELS.ROOM.UPDATE_MEMBER]: "updateMember",
  [CHANNELS.ROOM.REMOVE_MEMBER]: "removeMember",
  [CHANNELS.ROOM.REVOKE_MEMBER_ACCESS]: "revokeMemberAccess",
  [CHANNELS.ROOM.ISSUE_INVITE]: "issueInvite",
  [CHANNELS.ROOM.LIST_INVITES]: "listInvites",
  [CHANNELS.ROOM.REVOKE_INVITE]: "revokeInvite",
  [CHANNELS.ROOM.POST_MESSAGE]: "postMessage",
  [CHANNELS.ROOM.UPLOAD_FILE]: "uploadFile",
  [CHANNELS.ROOM.DISCARD_FILE]: "discardFile",
  [CHANNELS.ROOM.READ_EVENTS]: "readEvents",
  [CHANNELS.ROOM.SEARCH_MESSAGES]: "searchMessages",
  [CHANNELS.ROOM.SET_ROOM_READ]: "setRoomRead",
  [CHANNELS.ROOM.REACT]: "react",
  [CHANNELS.ROOM.LIST_TYPING]: "listTyping",
  [CHANNELS.ROOM.GET_BRIDGE_STATUS]: "getBridgeStatus",
  [CHANNELS.ROOM.SET_BRIDGE_ENABLED]: "setBridgeEnabled",
  [CHANNELS.ROOM.LIST_AGENTS]: "listAgents",
  [CHANNELS.ROOM.ADD_AGENT_TO_ROOM]: "addAgentToRoom",
  [CHANNELS.ROOM.UPDATE_AGENT]: "updateAgent",
  [CHANNELS.ROOM.REVOKE_AGENT]: "revokeAgent",
  [CHANNELS.ROOM.MERGE_AGENTS]: "mergeAgents",
  [CHANNELS.ROOM.VOTE]: "vote",
  [CHANNELS.ROOM.CLOSE_POLL]: "closePoll",
  [CHANNELS.ROOM.RENAME_THREAD]: "renameThread",
  [CHANNELS.ROOM.GET_AGENT_FOCUS]: "getAgentFocus",
  [CHANNELS.ROOM.RUN_AGENT_FOCUS]: "runAgentFocus",
  [CHANNELS.ROOM.REOPEN_AGENT_SESSION]: "reopenAgentSession",
});

const ROOM_INVOKE_CHANNELS = Object.freeze(Object.keys(ROOM_CHANNEL_OPS));

// Electron only serializes an Error's message across invoke, so failures are
// returned as data to keep the stable `code` contract.
const serializeError = (error) => ({
  code:
    typeof error?.code === "string" && error.code ? error.code : "room_failed",
  message:
    typeof error?.message === "string" && error.message
      ? error.message
      : "Room operation failed",
});

const registerRoomHandlers = ({ ipcMain, roomService } = {}) => {
  if (!ipcMain || !roomService || !roomService.ops) {
    throw new Error("registerRoomHandlers: missing dependencies");
  }
  for (const [channel, op] of Object.entries(ROOM_CHANNEL_OPS)) {
    const fn = roomService.ops[op];
    if (typeof fn !== "function") {
      throw new Error(`registerRoomHandlers: service has no op "${op}"`);
    }
    ipcMain.handle(channel, async (_event, payload) => {
      try {
        return { ok: true, value: await fn(payload) };
      } catch (error) {
        if (!error?.status || error.status >= 500) {
          console.warn("[room] ipc op failed:", op, error?.code || "room_failed");
        }
        return { ok: false, error: serializeError(error) };
      }
    });
  }
};

module.exports = { registerRoomHandlers, ROOM_CHANNEL_OPS, ROOM_INVOKE_CHANNELS };

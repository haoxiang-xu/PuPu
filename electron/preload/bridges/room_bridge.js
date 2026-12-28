const { CHANNELS } = require("../../shared/channels");

const ROOM_IPC_SCHEMA = "pupu.room.v1";

// window.roomAPI — the renderer's only path to rooms (#556 BC-001). Every call
// is wrapped in a "pupu.room.v1" envelope; Main validates it strictly and
// answers { ok, value } or { ok: false, error: { code, message } }.
const createRoomBridge = (ipcRenderer) => {
  if (!ipcRenderer) {
    throw new Error("createRoomBridge: ipcRenderer is required");
  }

  const call = (channel, args = {}) =>
    ipcRenderer
      .invoke(channel, { schema: ROOM_IPC_SCHEMA, ...args })
      .then((response) => {
        if (response && response.ok === true) return response.value;
        const error = new Error(
          response?.error?.message || "Room operation failed",
        );
        error.code = response?.error?.code || "room_ipc_failed";
        throw error;
      });

  const R = CHANNELS.ROOM;
  return {
    listRooms: () => call(R.LIST_ROOMS),
    createRoom: ({ name, owner_display_name } = {}) =>
      call(R.CREATE_ROOM, {
        name,
        ...(owner_display_name === undefined ? {} : { owner_display_name }),
      }),
    renameRoom: (room_id, name) => call(R.RENAME_ROOM, { room_id, name }),
    deleteRoom: (room_id) => call(R.DELETE_ROOM, { room_id }),
    listMembers: (room_id) => call(R.LIST_MEMBERS, { room_id }),
    addMember: (room_id, member) => call(R.ADD_MEMBER, { room_id, member }),
    updateMember: (room_id, member_id, changes) =>
      call(R.UPDATE_MEMBER, { room_id, member_id, changes }),
    removeMember: (room_id, member_id) =>
      call(R.REMOVE_MEMBER, { room_id, member_id }),
    revokeMemberAccess: (room_id, member_id) =>
      call(R.REVOKE_MEMBER_ACCESS, { room_id, member_id }),
    issueInvite: (room_id, member_id, options = {}) =>
      call(R.ISSUE_INVITE, {
        room_id,
        member_id,
        ...(options.ttl_ms === undefined ? {} : { ttl_ms: options.ttl_ms }),
      }),
    listInvites: (room_id) => call(R.LIST_INVITES, { room_id }),
    revokeInvite: (room_id, invite_id) =>
      call(R.REVOKE_INVITE, { room_id, invite_id }),
    postMessage: (room_id, message) => call(R.POST_MESSAGE, { room_id, message }),
    uploadFile: (room_id, { name, mime, bytes } = {}) =>
      call(R.UPLOAD_FILE, {
        room_id,
        file: { name, bytes, ...(mime ? { mime } : {}) },
      }),
    discardFile: (room_id, file_id) => call(R.DISCARD_FILE, { room_id, file_id }),
    readEvents: (room_id, { after, limit } = {}) =>
      call(R.READ_EVENTS, {
        room_id,
        ...(after === undefined ? {} : { after }),
        ...(limit === undefined ? {} : { limit }),
      }),
    searchMessages: (query, { limit } = {}) =>
      call(R.SEARCH_MESSAGES, { query, ...(limit === undefined ? {} : { limit }) }),
    setRoomRead: (room_id, read) => call(R.SET_ROOM_READ, { room_id, read }),
    react: (room_id, { seq, emoji, on = true } = {}) =>
      call(R.REACT, { room_id, reaction: { seq, emoji, on } }),
    // #647: the owner's vote on a poll ([] takes it back), and closing one.
    vote: (room_id, { seq, choices } = {}) => call(R.VOTE, { room_id, vote: { seq, choices } }),
    closePoll: (room_id, seq) => call(R.CLOSE_POLL, { room_id, seq }),
    // #484: the owner names thread `seq` (its root).
    renameThread: (room_id, { seq, title } = {}) => call(R.RENAME_THREAD, { room_id, thread: { seq, title } }),
    listTyping: (room_id) => call(R.LIST_TYPING, { room_id }),
    getBridgeStatus: () => call(R.GET_BRIDGE_STATUS),
    setBridgeEnabled: (enabled) => call(R.SET_BRIDGE_ENABLED, { enabled }),
    listAgents: () => call(R.LIST_AGENTS),
    addAgentToRoom: (room_id, agent_id) => call(R.ADD_AGENT_TO_ROOM, { room_id, agent_id }),
    updateAgent: (agent_id, changes) => call(R.UPDATE_AGENT, { agent_id, changes }),
    revokeAgent: (agent_id) => call(R.REVOKE_AGENT, { agent_id }),
    mergeAgents: (keep_agent_id, drop_agent_id) =>
      call(R.MERGE_AGENTS, { keep_agent_id, drop_agent_id }),
    getAgentFocus: (agent_id) => call(R.GET_AGENT_FOCUS, { agent_id }),
    runAgentFocus: (agent_id, sha256, { approve } = {}) =>
      call(R.RUN_AGENT_FOCUS, {
        agent_id,
        sha256,
        ...(approve === undefined ? {} : { approve }),
      }),
    reopenAgentSession: (room_id, seq) => call(R.REOPEN_AGENT_SESSION, { room_id, seq }),
  };
};

module.exports = { createRoomBridge, ROOM_IPC_SCHEMA };

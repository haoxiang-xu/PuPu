import { useSyncExternalStore } from "react";
import { pruneRoomDrafts } from "./room_drafts";

/* Chat rooms (#556) in the renderer. Rooms live in Main (rooms.db); the
   renderer only reaches them through window.roomAPI, which answers or throws
   an Error carrying a `.code`. This module keeps the room list and which room
   is open, so the side menu (the list) and the room view (what is open) share
   one source without a new context: a store read with useSyncExternalStore,
   like agents_sidebar_search. Which room is open is remembered across
   restarts, as the open chat is. Rooms live in Teams (#484), apart from the
   chats, so picking a chat leaves the open room alone. */

const roomAPI = () =>
  (typeof window !== "undefined" && window.roomAPI) || null;

export const isRoomsAvailable = () => Boolean(roomAPI());

const EMPTY = Object.freeze({
  available: false,
  loaded: false,
  rooms: Object.freeze([]),
  activeRoomId: null,
  /* The agent whose contact page Teams shows (#484), instead of a room. At
     most one of activeRoomId and activeAgentId is set. Not remembered. */
  activeAgentId: null,
  error: null,
  /* room_id → the members the sidebar draws as the room's icon, in list
     order, owner last. Filled after the room list, one listMembers per room
     whose activity changed since it was last read. */
  memberPreviews: Object.freeze({}),
  /* #606: rooms the owner marked unread by hand, this session. While one is
     open it stays unread (its badge shows) until it is opened again. */
  markedUnread: Object.freeze({}),
  /* A one-shot ask from the side menu (#484) to whatever shows the room or
     the agent: { kind: "add_agent", roomId } opens that room's Add agent
     page; { kind: "edit_agent", agentId, field: "name" | "face" } starts
     that edit on the agent's page. The page that acts on it clears it with
     consumeRoomsIntent; opening anything else drops it. */
  intent: null,
});

let state = EMPTY;
const listeners = new Set();

/* The open room, kept for the next launch. Restored once, after the first
   room list arrives, and only if that room still exists. */
const ACTIVE_ROOM_KEY = "pupu.rooms.active_room_id.v1";
let restoreChecked = false;

const readSavedActiveRoom = () => {
  try {
    return window.localStorage.getItem(ACTIVE_ROOM_KEY) || null;
  } catch {
    return null;
  }
};

const saveActiveRoom = (roomId) => {
  try {
    if (roomId) window.localStorage.setItem(ACTIVE_ROOM_KEY, roomId);
    else window.localStorage.removeItem(ACTIVE_ROOM_KEY);
  } catch {
    /* storage unavailable: the room just is not remembered */
  }
};

const setState = (patch) => {
  const next = { ...state, ...patch };
  if (
    next.available === state.available &&
    next.loaded === state.loaded &&
    next.rooms === state.rooms &&
    next.activeRoomId === state.activeRoomId &&
    next.activeAgentId === state.activeAgentId &&
    next.error === state.error &&
    next.memberPreviews === state.memberPreviews &&
    next.markedUnread === state.markedUnread &&
    next.intent === state.intent
  ) {
    return;
  }
  if (next.activeRoomId !== state.activeRoomId) saveActiveRoom(next.activeRoomId);
  state = next;
  listeners.forEach((listener) => listener());
};

export const getRoomsState = () => state;

export const subscribeRooms = (listener) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useRoomsState = () =>
  useSyncExternalStore(subscribeRooms, getRoomsState, getRoomsState);

/* Newest activity first, then name: the order the Chats list shows them. */
export const sortRooms = (rooms) =>
  [...rooms].sort(
    (a, b) =>
      (b.updated_at || 0) - (a.updated_at || 0) ||
      String(a.name).localeCompare(String(b.name)),
  );

const sameRooms = (a, b) =>
  a.length === b.length &&
  a.every(
    (room, i) =>
      room.room_id === b[i].room_id &&
      room.name === b[i].name &&
      room.last_seq === b[i].last_seq &&
      room.updated_at === b[i].updated_at &&
      room.unread_count === b[i].unread_count &&
      room.first_unread_seq === b[i].first_unread_seq,
  );

/* #606 strict consumer of the owner's unread, as listRooms and setRoomRead
   carry it. A count that is not a whole number ≥ 0, or a landing that is
   not a positive seq (or null when nothing is unread), is not trusted: the
   room reads as read rather than showing a wrong number. */
export const parseRoomUnread = (value) => {
  const count = value?.unread_count;
  const seq = value?.first_unread_seq;
  if (!Number.isInteger(count) || count < 0) {
    return { unread_count: 0, first_unread_seq: null };
  }
  if (count === 0 || !Number.isInteger(seq) || seq <= 0) {
    return { unread_count: 0, first_unread_seq: null };
  }
  return { unread_count: count, first_unread_seq: seq };
};

const SET_ROOM_READ_KEYS = ["before", "first_unread_seq", "room_id", "unread_count"];
const UNREAD_KEYS = ["first_unread_seq", "unread_count"];
const hasExactKeys = (value, keys) =>
  Boolean(value) &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(",") === keys.join(",");

/* The whole setRoomRead reply, CLOSED: any other key, or a wrong type,
   fails it. */
export const parseSetRoomReadReply = (reply, roomId) => {
  const fail = () =>
    Object.assign(new Error("The room's read state came back malformed."), {
      code: "room_read_reply_invalid",
    });
  if (!hasExactKeys(reply, SET_ROOM_READ_KEYS) || !hasExactKeys(reply.before, UNREAD_KEYS)) {
    throw fail();
  }
  if (reply.room_id !== roomId) throw fail();
  const strict = (v) => {
    const parsed = parseRoomUnread(v);
    if (parsed.unread_count !== v.unread_count || parsed.first_unread_seq !== v.first_unread_seq) {
      throw fail();
    }
    return parsed;
  };
  return { room_id: roomId, ...strict(reply), before: strict(reply.before) };
};

const withParsedUnread = (rooms) =>
  rooms.map((room) => ({ ...room, ...parseRoomUnread(room) }));

let inflight = null;
/* room_id → updated_at the preview was read at. Member add/remove/connect
   appends a room event, which moves updated_at, so this is enough to know
   when to read again. */
let previewStamps = {};

const PREVIEW_FIELDS = ["member_id", "kind", "role", "display_name", "avatar", "presence"];

export const toMemberPreview = (members = []) => {
  const active = members.filter((m) => m && m.status !== "removed");
  const others = active.filter((m) => m.role !== "owner");
  const owners = active.filter((m) => m.role === "owner");
  return [...others, ...owners].map((m) =>
    Object.fromEntries(PREVIEW_FIELDS.map((k) => [k, m[k] ?? null])),
  );
};

const refreshMemberPreviews = async (api, rooms) => {
  if (typeof api?.listMembers !== "function") return;
  const stale = rooms.filter(
    (room) => previewStamps[room.room_id] !== room.updated_at,
  );
  const live = new Set(rooms.map((room) => room.room_id));
  const gone = Object.keys(state.memberPreviews).filter((id) => !live.has(id));
  if (!stale.length && !gone.length) return;
  const read = await Promise.all(
    stale.map(async (room) => {
      try {
        const { members = [] } = (await api.listMembers(room.room_id)) || {};
        return [room, toMemberPreview(members)];
      } catch {
        return null;
      }
    }),
  );
  const next = { ...state.memberPreviews };
  let changed = gone.length > 0;
  gone.forEach((id) => {
    delete next[id];
    delete previewStamps[id];
  });
  for (const entry of read) {
    if (!entry) continue;
    const [room, preview] = entry;
    previewStamps[room.room_id] = room.updated_at;
    if (JSON.stringify(next[room.room_id]) !== JSON.stringify(preview)) {
      next[room.room_id] = preview;
      changed = true;
    }
  }
  if (changed) setState({ memberPreviews: next });
};

export const refreshRooms = async () => {
  const api = roomAPI();
  if (!api) {
    setState({ available: false, loaded: true });
    return state.rooms;
  }
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const { rooms = [] } = (await api.listRooms()) || {};
      const sorted = sortRooms(withParsedUnread(rooms));
      const activeGone =
        state.activeRoomId &&
        !sorted.some((room) => room.room_id === state.activeRoomId);
      let restored = null;
      if (!restoreChecked) {
        restoreChecked = true;
        const saved = readSavedActiveRoom();
        if (saved && !state.activeRoomId && sorted.some((room) => room.room_id === saved)) {
          restored = saved;
        } else if (saved && !state.activeRoomId) {
          saveActiveRoom(null);
        }
      }
      setState({
        available: true,
        loaded: true,
        rooms: sameRooms(sorted, state.rooms) ? state.rooms : sorted,
        error: null,
        ...(activeGone ? { activeRoomId: null } : {}),
        ...(restored ? { activeRoomId: restored } : {}),
      });
      // A room that is gone takes its drafts with it (#600).
      pruneRoomDrafts(sorted.map((room) => room.room_id));
      await refreshMemberPreviews(api, sorted);
    } catch (error) {
      setState({
        available: true,
        loaded: true,
        error: { code: error?.code || "room_ipc_failed", message: error?.message || "" },
      });
    } finally {
      inflight = null;
    }
    return state.rooms;
  })();
  return inflight;
};

export const openRoom = (roomId) => {
  setState({
    activeRoomId: typeof roomId === "string" && roomId ? roomId : null,
    activeAgentId: null,
    intent: null,
  });
};

/* #606: the owner read a room (read: true) or marks it unread (false).
   Answers the unread before and after; the list then catches up. */
export const setRoomRead = async (roomId, read) => {
  const api = roomAPI();
  if (!api || typeof api.setRoomRead !== "function") return null;
  const reply = parseSetRoomReadReply(await api.setRoomRead(roomId, read === true), roomId);
  const marked = { ...state.markedUnread };
  if (read === true) delete marked[roomId];
  else marked[roomId] = true;
  const rooms = state.rooms.map((room) =>
    room.room_id === roomId
      ? { ...room, unread_count: reply.unread_count, first_unread_seq: reply.first_unread_seq }
      : room,
  );
  setState({
    rooms,
    markedUnread:
      Boolean(state.markedUnread[roomId]) === (read !== true) ? state.markedUnread : marked,
  });
  return reply;
};

export const closeRoom = () =>
  setState({ activeRoomId: null, activeAgentId: null, intent: null });

const AGENT_EDIT_FIELDS = new Set(["name", "face"]);

/* An agent's contact page, in Teams' place of the room (#484). With
   `edit` ("name" or "face"), the page opens with that edit started: the
   side menu's Rename and Change Face land on the one place either is
   edited. */
export const openAgent = (agentId, { edit } = {}) => {
  const id = typeof agentId === "string" && agentId ? agentId : null;
  setState({
    activeAgentId: id,
    activeRoomId: null,
    intent: id && AGENT_EDIT_FIELDS.has(edit) ? { kind: "edit_agent", agentId: id, field: edit } : null,
  });
};

/* The page that acted on the intent drops it, so it runs once. */
export const consumeRoomsIntent = (intent) => {
  if (intent && state.intent === intent) setState({ intent: null });
};

/* Makes a room and goes to it; with `open: false` it only joins the list. */
export const createRoom = async ({ name, ownerDisplayName, open = true } = {}) => {
  const api = roomAPI();
  if (!api) throw Object.assign(new Error("Rooms are not available"), { code: "rooms_unavailable" });
  const created = await api.createRoom({
    name,
    ...(ownerDisplayName ? { owner_display_name: ownerDisplayName } : {}),
  });
  await refreshRooms();
  if (open && created?.room?.room_id) openRoom(created.room.room_id);
  return created;
};

/* Add an agent from the side menu (#484). An agent always joins through a
   room (its invite is a room seat), so this opens the open room's Add agent
   page; with no room open it makes a new room first. Resolves to the
   room's id, or null when rooms are unavailable or the room could not be
   made. */
export const requestAddAgent = async ({ newRoomName } = {}) => {
  if (!roomAPI()) return null;
  let roomId = state.activeRoomId;
  if (!roomId || !state.rooms.some((room) => room.room_id === roomId)) {
    const created = await createRoom({ name: newRoomName });
    roomId = created?.room?.room_id || null;
    if (!roomId) return null;
  }
  if (state.activeRoomId !== roomId) openRoom(roomId);
  setState({ intent: { kind: "add_agent", roomId } });
  return roomId;
};

export const renameRoom = async (roomId, name) => {
  const api = roomAPI();
  if (!api) return null;
  const result = await api.renameRoom(roomId, name);
  await refreshRooms();
  return result;
};

export const deleteRoom = async (roomId) => {
  const api = roomAPI();
  if (!api) return null;
  const result = await api.deleteRoom(roomId);
  if (state.activeRoomId === roomId) closeRoom();
  await refreshRooms();
  return result;
};

/* The room view's calls, passed through so components never read
   window.roomAPI themselves. Each throws when rooms are unavailable. */
const requireApi = () => {
  const api = roomAPI();
  if (!api) throw Object.assign(new Error("Rooms are not available"), { code: "rooms_unavailable" });
  return api;
};

export const roomsClient = {
  listMembers: (roomId) => requireApi().listMembers(roomId),
  addMember: (roomId, member) => requireApi().addMember(roomId, member),
  updateMember: (roomId, memberId, changes) =>
    requireApi().updateMember(roomId, memberId, changes),
  removeMember: (roomId, memberId) => requireApi().removeMember(roomId, memberId),
  revokeMemberAccess: (roomId, memberId) =>
    requireApi().revokeMemberAccess(roomId, memberId),
  issueInvite: (roomId, memberId, options) =>
    requireApi().issueInvite(roomId, memberId, options),
  listInvites: (roomId) => requireApi().listInvites(roomId),
  revokeInvite: (roomId, inviteId) => requireApi().revokeInvite(roomId, inviteId),
  postMessage: (roomId, message) => requireApi().postMessage(roomId, message),
  /* Files for the next message (#588): uploaded on pick, named by the
     message's attachments when it is sent. */
  uploadFile: (roomId, file) => requireApi().uploadFile(roomId, file),
  discardFile: (roomId, fileId) => requireApi().discardFile(roomId, fileId),
  readEvents: (roomId, options) => requireApi().readEvents(roomId, options),
  /* #592: messages across every room, for the side menu's search. */
  searchMessages: (query, options) => requireApi().searchMessages(query, options),
  react: (roomId, reaction) => requireApi().react(roomId, reaction),
  /* #647: the owner's vote on poll `seq` (choices are option indexes, []
     takes it back), and closing a poll. */
  vote: (roomId, vote) => requireApi().vote(roomId, vote),
  closePoll: (roomId, seq) => requireApi().closePoll(roomId, seq),
  // #484: the owner names a thread by its root's seq.
  renameThread: (roomId, thread) => requireApi().renameThread(roomId, thread),
  listTyping: (roomId) => requireApi().listTyping(roomId),
  getBridgeStatus: () => requireApi().getBridgeStatus(),
  setBridgeEnabled: (enabled) => requireApi().setBridgeEnabled(enabled),
  listAgents: () => requireApi().listAgents(),
  addAgentToRoom: (roomId, agentId) => requireApi().addAgentToRoom(roomId, agentId),
  updateAgent: (agentId, changes) => requireApi().updateAgent(agentId, changes),
  revokeAgent: (agentId) => requireApi().revokeAgent(agentId),
  mergeAgents: (keepId, dropId) => requireApi().mergeAgents(keepId, dropId),
  /* #644: an agent's focus script (read it), and running it once the owner
     approved that exact content (approve: true approves what was read). */
  getAgentFocus: (agentId) => requireApi().getAgentFocus(agentId),
  runAgentFocus: (agentId, sha256, options) => requireApi().runAgentFocus(agentId, sha256, options),
  /* #655: reopen the session of the agent that posted a "session" card. */
  reopenAgentSession: (roomId, seq) => requireApi().reopenAgentSession(roomId, seq),
  /* A room is only usable with the Agent Bridge running, so there is no
     switch: opening a room turns it on (and Main remembers that for the
     next launch). Resolves to the bridge status either way. */
  ensureBridge: async () => {
    const api = requireApi();
    const status = await api.getBridgeStatus();
    if (status?.running || status?.available === false) return status;
    return api.setBridgeEnabled(true);
  },
};

/* A fresh id per send: Main de-duplicates retries of the same message on it. */
export const newClientMessageId = () => {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `ui-${rand}`;
};

/* Test seam. */
export const __resetRoomsStoreForTests = () => {
  state = EMPTY;
  inflight = null;
  restoreChecked = false;
  previewStamps = {};
  listeners.clear();
};

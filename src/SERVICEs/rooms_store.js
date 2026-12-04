import { useSyncExternalStore } from "react";

/* Chat rooms (#556) in the renderer. Rooms live in Main (rooms.db); the
   renderer only reaches them through window.roomAPI, which answers or throws
   an Error carrying a `.code`. This module keeps the room list and which room
   is open, so the side menu (the list) and the room view (what is open) share
   one source without a new context: a store read with useSyncExternalStore,
   like agents_sidebar_search. Nothing here is persisted by the renderer; which
   room is open is session-only, like the Agents pane. */

const roomAPI = () =>
  (typeof window !== "undefined" && window.roomAPI) || null;

export const isRoomsAvailable = () => Boolean(roomAPI());

const EMPTY = Object.freeze({
  available: false,
  loaded: false,
  rooms: Object.freeze([]),
  activeRoomId: null,
  error: null,
});

let state = EMPTY;
const listeners = new Set();

const setState = (patch) => {
  const next = { ...state, ...patch };
  if (
    next.available === state.available &&
    next.loaded === state.loaded &&
    next.rooms === state.rooms &&
    next.activeRoomId === state.activeRoomId &&
    next.error === state.error
  ) {
    return;
  }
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
      room.updated_at === b[i].updated_at,
  );

let inflight = null;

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
      const sorted = sortRooms(rooms);
      const activeGone =
        state.activeRoomId &&
        !sorted.some((room) => room.room_id === state.activeRoomId);
      setState({
        available: true,
        loaded: true,
        rooms: sameRooms(sorted, state.rooms) ? state.rooms : sorted,
        error: null,
        ...(activeGone ? { activeRoomId: null } : {}),
      });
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
  setState({ activeRoomId: typeof roomId === "string" && roomId ? roomId : null });
};

export const closeRoom = () => setState({ activeRoomId: null });

export const createRoom = async ({ name, ownerDisplayName } = {}) => {
  const api = roomAPI();
  if (!api) throw Object.assign(new Error("Rooms are not available"), { code: "rooms_unavailable" });
  const created = await api.createRoom({
    name,
    ...(ownerDisplayName ? { owner_display_name: ownerDisplayName } : {}),
  });
  await refreshRooms();
  if (created?.room?.room_id) openRoom(created.room.room_id);
  return created;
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
  readEvents: (roomId, options) => requireApi().readEvents(roomId, options),
  getBridgeStatus: () => requireApi().getBridgeStatus(),
  setBridgeEnabled: (enabled) => requireApi().setBridgeEnabled(enabled),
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
  listeners.clear();
};

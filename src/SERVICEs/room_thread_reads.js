/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
/*  room_thread_reads                                                             */
/*                                                                                */
/*  How far the owner has read each thread of a chat room (#484), so the          */
/*  composer's thread list can say which threads have new replies. The room's     */
/*  own read cursor (Main's owner_reads) moves to the end as soon as the room     */
/*  opens, so it cannot tell a thread nobody looked at from one just read.        */
/*                                                                                */
/*  Per room: a floor (every reply at or below it counts as read) and, per        */
/*  thread root, the seq read up to. A room's floor is set the first time this    */
/*  device shows the room's threads, at the room's latest seq then: threads       */
/*  already there start read, and only what arrives after is new. A thread is     */
/*  read up to its latest reply while it is open, and all of them when the        */
/*  owner marks them read. Cursors only move forward.                             */
/*                                                                                */
/*  Renderer-only, one device: nothing here crosses to Main or to agents.         */
/*                                                                                */
/*  Stored shape: { version: 1, rooms: { "<room_id>": { floor, seen } } }         */
/*  with floor a whole number ≥ 0 and seen { "<root seq>": seq ≥ 1 }.             */
/*  CLOSED: another version, a missing one or non-JSON reads as empty; a room id  */
/*  that is not one, a floor or a seq that is not a whole number, or a key that   */
/*  is not a positive seq, is dropped. At most ROOM_LIMIT rooms (the most         */
/*  recently written kept) and THREAD_LIMIT threads a room (the newest roots).    */
/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

export const ROOM_THREAD_READS_STORAGE_KEY = "pupu.rooms.thread_reads.v1";
const READS_VERSION = 1;
export const ROOM_LIMIT = 200;
export const THREAD_LIMIT = 500;
const PERSIST_DELAY_MS = 250;

const ROOM_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SEQ_KEY_RE = /^[1-9]\d{0,11}$/;

const isSeq = (v, min) => Number.isInteger(v) && v >= min;

/* The room's threads with their roots in order, newest kept. */
const capThreads = (seen) => {
  const roots = Object.keys(seen).map(Number).sort((a, b) => a - b);
  if (roots.length <= THREAD_LIMIT) return seen;
  const out = {};
  for (const root of roots.slice(-THREAD_LIMIT)) out[root] = seen[root];
  return out;
};

export const sanitizeRoomThreadReads = (raw) => {
  const out = new Map();
  if (!raw || typeof raw !== "object" || raw.version !== READS_VERSION) return out;
  const rooms = raw.rooms;
  if (!rooms || typeof rooms !== "object" || Array.isArray(rooms)) return out;
  for (const [roomId, entry] of Object.entries(rooms)) {
    if (!ROOM_ID_RE.test(roomId)) continue;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    if (!isSeq(entry.floor, 0)) continue;
    const seen = {};
    const rawSeen = entry.seen && typeof entry.seen === "object" && !Array.isArray(entry.seen) ? entry.seen : {};
    for (const [root, seq] of Object.entries(rawSeen)) {
      if (!SEQ_KEY_RE.test(root) || !isSeq(seq, 1)) continue;
      seen[Number(root)] = seq;
    }
    out.set(roomId, { floor: entry.floor, seen: capThreads(seen) });
  }
  while (out.size > ROOM_LIMIT) out.delete(out.keys().next().value);
  return out;
};

const hasLocalStorage = () => typeof window !== "undefined" && !!window.localStorage;

/* room_id → { floor, seen }, oldest written first. Read once, on first use. */
let reads = null;
let persistTimer = null;
let version = 0;
const listeners = new Set();

const load = () => {
  if (reads) return reads;
  reads = new Map();
  if (!hasLocalStorage()) return reads;
  try {
    reads = sanitizeRoomThreadReads(
      JSON.parse(window.localStorage.getItem(ROOM_THREAD_READS_STORAGE_KEY) || "null"),
    );
  } catch (_error) {
    reads = new Map();
  }
  return reads;
};

export const flushRoomThreadReads = () => {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (!reads || !hasLocalStorage()) return;
  const rooms = {};
  for (const [roomId, entry] of reads) rooms[roomId] = entry;
  try {
    if (Object.keys(rooms).length) {
      window.localStorage.setItem(
        ROOM_THREAD_READS_STORAGE_KEY,
        JSON.stringify({ version: READS_VERSION, rooms }),
      );
    } else {
      window.localStorage.removeItem(ROOM_THREAD_READS_STORAGE_KEY);
    }
  } catch (_error) {
    // storage full or unavailable: the cursors still hold for this session
  }
};

let unloadHooked = false;
const changed = () => {
  version += 1;
  for (const listener of [...listeners]) listener();
  if (typeof window === "undefined") return;
  if (!unloadHooked) {
    unloadHooked = true;
    window.addEventListener("pagehide", flushRoomThreadReads);
    window.addEventListener("beforeunload", flushRoomThreadReads);
  }
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(flushRoomThreadReads, PERSIST_DELAY_MS);
};

/* Written last, kept longest. */
const put = (roomId, entry) => {
  const map = load();
  map.delete(roomId);
  map.set(roomId, { floor: entry.floor, seen: capThreads(entry.seen) });
  while (map.size > ROOM_LIMIT) map.delete(map.keys().next().value);
  changed();
};

/** For useSyncExternalStore: re-read when any cursor moves. */
export const subscribeRoomThreadReads = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const roomThreadReadsVersion = () => version;

/** A room's cursors, or null before its floor is set. */
export const readRoomThreadReads = (roomId) => {
  if (typeof roomId !== "string" || !ROOM_ID_RE.test(roomId)) return null;
  const entry = load().get(roomId);
  return entry ? { floor: entry.floor, seen: { ...entry.seen } } : null;
};

/* One object per room per change, for useSyncExternalStore's snapshot. */
let snapshots = new Map();
let snapshotsAt = -1;
export const roomThreadReadsSnapshot = (roomId) => {
  if (snapshotsAt !== version) {
    snapshots = new Map();
    snapshotsAt = version;
  }
  if (!snapshots.has(roomId)) snapshots.set(roomId, readRoomThreadReads(roomId));
  return snapshots.get(roomId);
};

/** The seq a thread is read up to: its own cursor, never below the floor. */
export const threadReadSeq = (entry, rootSeq) => {
  if (!entry) return Infinity;
  const own = entry.seen?.[rootSeq];
  return Math.max(entry.floor, Number.isInteger(own) ? own : 0);
};

/** Set the room's floor the first time; later calls leave it. */
export const ensureRoomThreadFloor = (roomId, latestSeq) => {
  if (typeof roomId !== "string" || !ROOM_ID_RE.test(roomId) || !isSeq(latestSeq, 0)) return;
  if (load().has(roomId)) return;
  put(roomId, { floor: latestSeq, seen: {} });
};

/** Read threads up to the given seqs: { rootSeq: seq }. Only forward. */
export const markRoomThreadsRead = (roomId, seqByRoot = {}) => {
  if (typeof roomId !== "string" || !ROOM_ID_RE.test(roomId)) return;
  const entry = load().get(roomId);
  if (!entry) return;
  let moved = false;
  const seen = { ...entry.seen };
  for (const [rootKey, seq] of Object.entries(seqByRoot)) {
    const root = Number(rootKey);
    if (!isSeq(root, 1) || !isSeq(seq, 1)) continue;
    if (seq <= threadReadSeq(entry, root)) continue;
    seen[root] = seq;
    moved = true;
  }
  if (moved) put(roomId, { floor: entry.floor, seen });
};

/* Tests only: forget what was loaded. */
export const __resetRoomThreadReadsForTests = () => {
  reads = null;
  version = 0;
  snapshots = new Map();
  snapshotsAt = -1;
  listeners.clear();
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = null;
};

import {
  ROOM_LIMIT,
  ROOM_THREAD_READS_STORAGE_KEY,
  THREAD_LIMIT,
  __resetRoomThreadReadsForTests,
  ensureRoomThreadFloor,
  flushRoomThreadReads,
  markRoomThreadsRead,
  readRoomThreadReads,
  roomThreadReadsVersion,
  sanitizeRoomThreadReads,
  subscribeRoomThreadReads,
  threadReadSeq,
} from "./room_thread_reads";

/* How far the owner has read each thread of a room (#484, BC-484-T1). */

beforeEach(() => {
  window.localStorage.clear();
  __resetRoomThreadReadsForTests();
});

const stored = () => JSON.parse(window.localStorage.getItem(ROOM_THREAD_READS_STORAGE_KEY) || "null");

describe("sanitizeRoomThreadReads (CLOSED)", () => {
  test("keeps a well-formed room exactly", () => {
    const map = sanitizeRoomThreadReads({ version: 1, rooms: { room_a: { floor: 4, seen: { 2: 9 } } } });
    expect([...map.entries()]).toEqual([["room_a", { floor: 4, seen: { 2: 9 } }]]);
  });

  test("another version, a missing one or a wrong shape reads as empty", () => {
    expect(sanitizeRoomThreadReads({ version: 2, rooms: { room_a: { floor: 1, seen: {} } } }).size).toBe(0);
    expect(sanitizeRoomThreadReads({ rooms: { room_a: { floor: 1, seen: {} } } }).size).toBe(0);
    expect(sanitizeRoomThreadReads({ version: 1, rooms: [] }).size).toBe(0);
    expect(sanitizeRoomThreadReads(null).size).toBe(0);
  });

  test("drops a bad room id, a bad floor, and bad thread entries", () => {
    const map = sanitizeRoomThreadReads({
      version: 1,
      rooms: {
        "bad room": { floor: 1, seen: {} },
        room_neg: { floor: -1, seen: {} },
        room_frac: { floor: 1.5, seen: {} },
        room_ok: { floor: 0, seen: { 3: 5, 0: 2, x: 4, 7: 0, 8: "9", 10: 2.5 } },
      },
    });
    expect([...map.keys()]).toEqual(["room_ok"]);
    expect(map.get("room_ok").seen).toEqual({ 3: 5 });
  });

  test("keeps the newest roots and the most recently written rooms", () => {
    const seen = {};
    for (let root = 1; root <= THREAD_LIMIT + 3; root += 1) seen[root] = root + 1;
    const rooms = { room_big: { floor: 0, seen } };
    for (let i = 0; i < ROOM_LIMIT; i += 1) rooms[`room_${i}`] = { floor: 0, seen: {} };
    const map = sanitizeRoomThreadReads({ version: 1, rooms });
    expect(map.size).toBe(ROOM_LIMIT);
    expect(map.has("room_big")).toBe(false);
    const one = sanitizeRoomThreadReads({ version: 1, rooms: { room_big: { floor: 0, seen } } });
    const roots = Object.keys(one.get("room_big").seen).map(Number);
    expect(roots.length).toBe(THREAD_LIMIT);
    expect(Math.min(...roots)).toBe(4);
  });
});

describe("cursors", () => {
  test("nothing is known before the floor; the floor is set once", () => {
    expect(readRoomThreadReads("room_a")).toBeNull();
    expect(threadReadSeq(null, 2)).toBe(Infinity);
    ensureRoomThreadFloor("room_a", 10);
    ensureRoomThreadFloor("room_a", 50);
    expect(readRoomThreadReads("room_a")).toEqual({ floor: 10, seen: {} });
  });

  test("a thread reads from its own cursor, never below the floor, and only moves forward", () => {
    ensureRoomThreadFloor("room_a", 10);
    markRoomThreadsRead("room_a", { 2: 8 });
    expect(readRoomThreadReads("room_a").seen).toEqual({});
    markRoomThreadsRead("room_a", { 2: 14, 5: 12 });
    markRoomThreadsRead("room_a", { 2: 13 });
    const entry = readRoomThreadReads("room_a");
    expect(entry.seen).toEqual({ 2: 14, 5: 12 });
    expect(threadReadSeq(entry, 2)).toBe(14);
    expect(threadReadSeq(entry, 99)).toBe(10);
  });

  test("marking a room with no floor does nothing", () => {
    markRoomThreadsRead("room_a", { 2: 8 });
    expect(readRoomThreadReads("room_a")).toBeNull();
  });

  test("a move tells subscribers; a non-move does not", () => {
    const listener = jest.fn();
    const off = subscribeRoomThreadReads(listener);
    ensureRoomThreadFloor("room_a", 3);
    const v = roomThreadReadsVersion();
    markRoomThreadsRead("room_a", { 2: 2 });
    expect(roomThreadReadsVersion()).toBe(v);
    markRoomThreadsRead("room_a", { 2: 5 });
    expect(roomThreadReadsVersion()).toBe(v + 1);
    expect(listener).toHaveBeenCalledTimes(2);
    off();
  });

  test("SEQ: cursors survive a restart (flush, forget, read again)", () => {
    ensureRoomThreadFloor("room_a", 10);
    markRoomThreadsRead("room_a", { 2: 14 });
    flushRoomThreadReads();
    expect(stored()).toEqual({ version: 1, rooms: { room_a: { floor: 10, seen: { 2: 14 } } } });
    __resetRoomThreadReadsForTests();
    expect(readRoomThreadReads("room_a")).toEqual({ floor: 10, seen: { 2: 14 } });
    ensureRoomThreadFloor("room_a", 40);
    expect(readRoomThreadReads("room_a").floor).toBe(10);
  });

  test("a corrupt store reads as empty and is replaced on the next write", () => {
    window.localStorage.setItem(ROOM_THREAD_READS_STORAGE_KEY, "{not json");
    expect(readRoomThreadReads("room_a")).toBeNull();
    ensureRoomThreadFloor("room_a", 2);
    flushRoomThreadReads();
    expect(stored()).toEqual({ version: 1, rooms: { room_a: { floor: 2, seen: {} } } });
  });
});

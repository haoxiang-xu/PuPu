import {
  DRAFT_LIMIT,
  ROOM_DRAFTS_STORAGE_KEY,
  __resetRoomDraftsForTests,
  flushRoomDrafts,
  pruneRoomDrafts,
  readRoomDraftQuotes,
  readRoomDraftText,
  roomDraftKey,
  sanitizeRoomDrafts,
  writeRoomDraftQuotes,
  writeRoomDraftText,
} from "./room_drafts";

const stored = () => JSON.parse(window.localStorage.getItem(ROOM_DRAFTS_STORAGE_KEY) || "null");

beforeEach(() => {
  window.localStorage.clear();
  __resetRoomDraftsForTests();
});

describe("room drafts (#600)", () => {
  test("keys: a room, a thread in it, and nothing without a room", () => {
    expect(roomDraftKey("room_ab12")).toBe("room_ab12");
    expect(roomDraftKey("room_ab12", 7)).toBe("room_ab12#t7");
    expect(roomDraftKey("room_ab12", null)).toBe("room_ab12");
    expect(roomDraftKey("")).toBe("");
    expect(roomDraftKey(undefined, 3)).toBe("");
    expect(roomDraftKey("room with space")).toBe("");
  });

  test("SEQ: each room keeps its own text, and a restart brings it back", () => {
    writeRoomDraftText("room_a", "hello");
    expect(readRoomDraftText("room_b")).toBe("");
    writeRoomDraftText("room_b", "bye");
    writeRoomDraftText("room_a#t2", "thread reply");
    expect(readRoomDraftText("room_a")).toBe("hello");
    flushRoomDrafts();
    expect(stored()).toEqual({
      version: 1,
      drafts: { room_a: "hello", room_b: "bye", "room_a#t2": "thread reply" },
    });
    __resetRoomDraftsForTests(); // restart
    expect(readRoomDraftText("room_a")).toBe("hello");
    expect(readRoomDraftText("room_b")).toBe("bye");
    expect(readRoomDraftText("room_a#t2")).toBe("thread reply");
  });

  test("writes wait for a pause; emptied drafts leave storage", () => {
    jest.useFakeTimers();
    try {
      writeRoomDraftText("room_a", "h");
      writeRoomDraftText("room_a", "hi");
      expect(stored()).toBeNull();
      jest.advanceTimersByTime(300);
      expect(stored().drafts).toEqual({ room_a: "hi" });
      writeRoomDraftText("room_a", "");
      jest.advanceTimersByTime(300);
      expect(stored()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test("text that looks like a secret stays in memory but is never written", () => {
    writeRoomDraftText("room_a", "token=abc123def456");
    writeRoomDraftText("room_b", "{{secret:db}}x{{/secret}}");
    writeRoomDraftText("room_c", "plain");
    expect(readRoomDraftText("room_a")).toBe("token=abc123def456");
    flushRoomDrafts();
    expect(stored().drafts).toEqual({ room_c: "plain" });
    expect(window.localStorage.getItem(ROOM_DRAFTS_STORAGE_KEY)).not.toContain("abc123");
  });

  test("BC: the stored shape is CLOSED", () => {
    expect(sanitizeRoomDrafts(null).size).toBe(0);
    expect(sanitizeRoomDrafts({ drafts: { room_a: "x" } }).size).toBe(0);
    expect(sanitizeRoomDrafts({ version: 2, drafts: { room_a: "x" } }).size).toBe(0);
    expect(sanitizeRoomDrafts({ version: 1, drafts: ["x"] }).size).toBe(0);
    const clean = sanitizeRoomDrafts({
      version: 1,
      drafts: {
        room_a: "ok",
        "room_a#t3": "thread",
        "bad key": "x",
        "room_b#tx": "x",
        room_c: "",
        room_d: 5,
        room_e: "sk-abcdefghijklmnopqrstu",
        room_f: "y".repeat(64 * 1024 + 1),
      },
    });
    expect(Object.fromEntries(clean)).toEqual({ room_a: "ok", "room_a#t3": "thread" });

    window.localStorage.setItem(ROOM_DRAFTS_STORAGE_KEY, "{not json");
    __resetRoomDraftsForTests();
    expect(readRoomDraftText("room_a")).toBe("");
  });

  test("at most DRAFT_LIMIT drafts, the most recently written kept", () => {
    for (let i = 0; i < DRAFT_LIMIT + 5; i += 1) writeRoomDraftText(`room_${i}`, `d${i}`);
    writeRoomDraftText("room_5", "touched"); // moves to newest
    writeRoomDraftText("room_new", "x");
    flushRoomDrafts();
    const keys = Object.keys(stored().drafts);
    expect(keys).toHaveLength(DRAFT_LIMIT);
    expect(keys).not.toContain("room_6");
    expect(keys).toContain("room_5");
    expect(keys[keys.length - 1]).toBe("room_new");
  });

  test("quotes are kept per key, in memory only", () => {
    const q = [{ seq: 2, name: "Codex", text: "Tests pass", excerpt: null }];
    writeRoomDraftQuotes("room_a", q);
    expect(readRoomDraftQuotes("room_a")).toBe(q);
    expect(readRoomDraftQuotes("room_b")).toEqual([]);
    flushRoomDrafts();
    expect(stored()).toBeNull();
    writeRoomDraftQuotes("room_a", []);
    expect(readRoomDraftQuotes("room_a")).toEqual([]);
  });

  test("a room that is gone takes its drafts and its threads' with it", () => {
    writeRoomDraftText("room_a", "keep");
    writeRoomDraftText("room_b", "drop");
    writeRoomDraftText("room_b#t4", "drop too");
    writeRoomDraftQuotes("room_b", [{ seq: 1 }]);
    pruneRoomDrafts(["room_a"]);
    flushRoomDrafts();
    expect(stored().drafts).toEqual({ room_a: "keep" });
    expect(readRoomDraftQuotes("room_b")).toEqual([]);
  });
});

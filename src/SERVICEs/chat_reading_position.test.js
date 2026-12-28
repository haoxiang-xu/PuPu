import {
  CHAT_READING_POSITION_STORAGE_KEY,
  POSITION_LIMIT,
  __resetChatReadingPositionsForTests,
  flushChatReadingPositions,
  readChatReadingPosition,
  sanitizeChatReadingPositions,
  writeChatReadingPosition,
} from "./chat_reading_position";

const stored = () =>
  JSON.parse(window.localStorage.getItem(CHAT_READING_POSITION_STORAGE_KEY) || "null");

beforeEach(() => {
  window.localStorage.clear();
  __resetChatReadingPositionsForTests();
});

describe("chat_reading_position (#655)", () => {
  test("a position written is read back, and survives a restart once flushed", () => {
    writeChatReadingPosition("chat-1", { messageId: "m-4", offset: -37.6, atBottom: false });
    expect(readChatReadingPosition("chat-1")).toEqual({ messageId: "m-4", offset: -38, atBottom: false });
    flushChatReadingPositions();
    expect(stored()).toEqual({
      version: 1,
      positions: { "chat-1": { messageId: "m-4", offset: -38, atBottom: false } },
    });
    __resetChatReadingPositionsForTests();
    expect(readChatReadingPosition("chat-1")).toEqual({ messageId: "m-4", offset: -38, atBottom: false });
  });

  test("it is written after a pause, not on every scroll", () => {
    jest.useFakeTimers();
    try {
      writeChatReadingPosition("chat-1", { messageId: "m-1", offset: 0, atBottom: true });
      expect(stored()).toBeNull();
      jest.advanceTimersByTime(500);
      expect(stored().positions["chat-1"]).toEqual({ messageId: "m-1", offset: 0, atBottom: true });
    } finally {
      jest.useRealTimers();
    }
  });

  test("bad input is not written", () => {
    writeChatReadingPosition("", { messageId: "m-1", offset: 0, atBottom: true });
    writeChatReadingPosition("chat-1", { messageId: "", offset: 0, atBottom: true });
    writeChatReadingPosition("chat-1", { messageId: "m-1", offset: Number.NaN, atBottom: true });
    writeChatReadingPosition("chat-1", { messageId: "m-1", offset: 0, atBottom: "yes" });
    writeChatReadingPosition("chat-1", null);
    expect(readChatReadingPosition("chat-1")).toBeNull();
  });

  test("stored data is fail-closed: another version, extra fields or bad values read as nothing", () => {
    const good = { messageId: "m-1", offset: 10, atBottom: false };
    expect(sanitizeChatReadingPositions({ version: 2, positions: { c: good } }).size).toBe(0);
    expect(sanitizeChatReadingPositions({ positions: { c: good } }).size).toBe(0);
    expect(sanitizeChatReadingPositions("nope").size).toBe(0);
    expect(sanitizeChatReadingPositions({ version: 1, positions: [] }).size).toBe(0);
    const out = sanitizeChatReadingPositions({
      version: 1,
      positions: {
        ok: good,
        extra: { ...good, scrollTop: 5 },
        missing: { messageId: "m-1", offset: 10 },
        badOffset: { ...good, offset: "10" },
        farOffset: { ...good, offset: 1e9 },
        badId: { ...good, messageId: "has space" },
        "bad key": good,
      },
    });
    expect([...out.keys()]).toEqual(["ok"]);
    window.localStorage.setItem(CHAT_READING_POSITION_STORAGE_KEY, "{not json");
    __resetChatReadingPositionsForTests();
    expect(readChatReadingPosition("ok")).toBeNull();
  });

  test("only the most recently read chats are kept", () => {
    for (let i = 0; i < POSITION_LIMIT + 5; i += 1) {
      writeChatReadingPosition(`chat-${i}`, { messageId: "m-1", offset: 0, atBottom: true });
    }
    writeChatReadingPosition("chat-5", { messageId: "m-2", offset: 0, atBottom: true });
    flushChatReadingPositions();
    const keys = Object.keys(stored().positions);
    expect(keys).toHaveLength(POSITION_LIMIT);
    expect(keys).not.toContain("chat-0");
    expect(keys).toContain("chat-5");
    expect(keys[keys.length - 1]).toBe("chat-5");
  });
});

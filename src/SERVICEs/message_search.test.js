import {
  buildExcerpt,
  isSearchableQuery,
  parseChatSearchReply,
  parseRoomSearchReply,
  searchChatMessages,
  searchRoomMessages,
  splitExcerpt,
  toSearchTerms,
} from "./message_search";
import { getChatsStore } from "./chat_storage";
import { isRoomsAvailable, roomsClient } from "./rooms_store";

jest.mock("./chat_storage", () => ({ getChatsStore: jest.fn() }));
jest.mock("./rooms_store", () => ({
  isRoomsAvailable: jest.fn(() => true),
  roomsClient: { searchMessages: jest.fn() },
}));

const chatHit = (over = {}) => ({
  chatId: "chat-b",
  messageId: "m-b1",
  role: "assistant",
  excerpt: "the qdrant url",
  createdAt: 50,
  ...over,
});
const roomHit = (over = {}) => ({
  room_id: "room_1",
  seq: 4,
  thread_root: null,
  sender_member_id: "mem_1",
  sender_name: "Codex",
  excerpt: "qdrant rebuilt",
  created_at: 70,
  ...over,
});

beforeEach(() => {
  // react-scripts resets mock implementations before every test.
  isRoomsAvailable.mockReturnValue(true);
});

afterEach(() => {
  delete window.chatStorageAPI;
  jest.clearAllMocks();
});

describe("message search helpers (#592)", () => {
  test("terms and searchable queries", () => {
    expect(toSearchTerms("  Foo bar FOO ")).toEqual(["foo", "bar"]);
    expect(isSearchableQuery("a")).toBe(false);
    expect(isSearchableQuery("ab")).toBe(true);
    expect(isSearchableQuery("猫")).toBe(true);
    expect(isSearchableQuery("   ")).toBe(false);
    expect(isSearchableQuery("x".repeat(201))).toBe(false);
  });

  test("excerpt matches Main's: one line around the first match", () => {
    const text = `${"a ".repeat(100)}\nneedle\n${"b ".repeat(200)}`;
    const excerpt = buildExcerpt(text, ["needle"]);
    expect(excerpt.startsWith("…")).toBe(true);
    expect(excerpt).toContain("needle");
    expect(excerpt).not.toMatch(/\n/);
  });

  test("splitExcerpt marks every match, overlapping terms merged", () => {
    expect(splitExcerpt("Qdrant and qdrant", ["qdrant"])).toEqual([
      { text: "Qdrant", match: true },
      { text: " and ", match: false },
      { text: "qdrant", match: true },
    ]);
    expect(splitExcerpt("abcdef", ["abc", "bcd"])).toEqual([
      { text: "abcd", match: true },
      { text: "ef", match: false },
    ]);
  });
});

describe("strict consumers of Main's replies (BC-592-01/02)", () => {
  test("accept the exact shapes", () => {
    expect(parseChatSearchReply({ hits: [chatHit()], truncated: false }).hits).toHaveLength(1);
    expect(parseRoomSearchReply({ hits: [roomHit(), roomHit({ thread_root: 2, sender_name: null })], truncated: true }).hits).toHaveLength(2);
  });

  test.each([
    ["extra reply key", { hits: [], truncated: false, more: 1 }],
    ["missing truncated", { hits: [] }],
    ["extra hit key", { hits: [chatHit({ content: "whole message" })], truncated: false }],
    ["system role", { hits: [chatHit({ role: "system" })], truncated: false }],
    ["empty message id", { hits: [chatHit({ messageId: "" })], truncated: false }],
    ["string time", { hits: [chatHit({ createdAt: "50" })], truncated: false }],
  ])("chat reply with %s fails closed", (_name, reply) => {
    expect(() => parseChatSearchReply(reply)).toThrow(
      expect.objectContaining({ code: "message_search_invalid_reply" }),
    );
  });

  test.each([
    ["extra hit key", roomHit({ payload: {} })],
    ["missing thread_root", (() => { const { thread_root, ...rest } = roomHit(); return rest; })()],
    ["seq 0", roomHit({ seq: 0 })],
    ["fractional thread_root", roomHit({ thread_root: 1.5 })],
    ["numeric sender name", roomHit({ sender_name: 3 })],
  ])("room hit with %s fails closed", (_name, hit) => {
    expect(() => parseRoomSearchReply({ hits: [hit], truncated: false })).toThrow(
      expect.objectContaining({ code: "message_search_invalid_reply" }),
    );
  });
});

describe("searchChatMessages", () => {
  const store = {
    chatsById: {
      "chat-a": {
        id: "chat-a",
        messages: [
          { id: "m-a1", role: "user", content: "configure QDRANT please", createdAt: 100 },
          { id: "m-a2", role: "system", content: "qdrant system", createdAt: 101 },
          { id: "m-a3", role: "assistant", content: "unrelated", createdAt: 102 },
        ],
      },
      "chat-b": { id: "chat-b", messages: [] },
    },
  };

  test("in-memory chats are searched here; Main hits for them are dropped", async () => {
    getChatsStore.mockReturnValue(store);
    const searchMessages = jest.fn().mockResolvedValue({
      hits: [
        chatHit({ chatId: "chat-a", messageId: "stale", createdAt: 999 }),
        chatHit(),
        chatHit({ chatId: "chat-gone", messageId: "m-x" }),
      ],
      truncated: false,
    });
    window.chatStorageAPI = { searchMessages };
    const result = await searchChatMessages("  qdrant ");
    expect(searchMessages).toHaveBeenCalledWith({ query: "qdrant", limit: 50 });
    expect(result).toEqual({
      hits: [
        {
          chatId: "chat-a",
          messageId: "m-a1",
          role: "user",
          excerpt: "configure QDRANT please",
          createdAt: 100,
        },
        chatHit(),
      ],
      truncated: false,
    });
  });

  test("without the IPC store only memory is searched", async () => {
    getChatsStore.mockReturnValue(store);
    const result = await searchChatMessages("qdrant");
    expect(result.hits.map((h) => h.messageId)).toEqual(["m-a1"]);
  });

  test("a malformed Main reply rejects", async () => {
    getChatsStore.mockReturnValue(store);
    window.chatStorageAPI = {
      searchMessages: jest.fn().mockResolvedValue({ hits: [chatHit({ extra: 1 })], truncated: false }),
    };
    await expect(searchChatMessages("qdrant")).rejects.toMatchObject({
      code: "message_search_invalid_reply",
    });
  });

  test("a blank query asks nobody", async () => {
    const searchMessages = jest.fn();
    window.chatStorageAPI = { searchMessages };
    await expect(searchChatMessages("   ")).resolves.toEqual({ hits: [], truncated: false });
    expect(searchMessages).not.toHaveBeenCalled();
  });
});

describe("searchRoomMessages", () => {
  test("passes the trimmed query and validates the reply", async () => {
    roomsClient.searchMessages.mockResolvedValue({ hits: [roomHit()], truncated: false });
    await expect(searchRoomMessages(" qdrant ")).resolves.toEqual({ hits: [roomHit()], truncated: false });
    expect(roomsClient.searchMessages).toHaveBeenCalledWith("qdrant", { limit: 50 });
    roomsClient.searchMessages.mockResolvedValue({ hits: [roomHit({ seq: "4" })], truncated: false });
    await expect(searchRoomMessages("qdrant")).rejects.toMatchObject({ code: "message_search_invalid_reply" });
  });

  test("no rooms, no call", async () => {
    isRoomsAvailable.mockReturnValueOnce(false);
    await expect(searchRoomMessages("qdrant")).resolves.toEqual({ hits: [], truncated: false });
    expect(roomsClient.searchMessages).not.toHaveBeenCalled();
  });
});

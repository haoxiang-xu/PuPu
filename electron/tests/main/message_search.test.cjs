const path = require("path");
const os = require("os");
const fs = require("fs");

let sqlite = null;
try {
  sqlite = require("node:sqlite");
} catch (_error) {
  sqlite = null;
}
if (!sqlite && typeof process.getBuiltinModule === "function") {
  try {
    sqlite = process.getBuiltinModule("node:sqlite");
  } catch (_error) {
    sqlite = null;
  }
}
const describeIfSqlite = sqlite ? describe : describe.skip;

const {
  normalizeSearchRequest,
  buildExcerpt,
  likeContains,
  likeContainsJson,
  matchesAllTerms,
} = require("../../main/services/message_search/message_search");
const { createChatStorageService } = require(
  "../../main/services/chat_storage/service",
);
const {
  registerChatStorageHandlers,
} = require("../../main/services/chat_storage/register_handlers");
const { CHANNELS } = require("../../shared/channels");

/* #592 BC-592-01: the hit shape the renderer's strict consumer accepts. */
const HIT_KEYS = ["chatId", "createdAt", "excerpt", "messageId", "role"];

describe("message search helpers (#592)", () => {
  test("terms are lower-cased, de-duplicated and whitespace-split", () => {
    expect(normalizeSearchRequest({ query: "  Foo bar FOO " })).toEqual({
      terms: ["foo", "bar"],
      limit: 50,
    });
    expect(normalizeSearchRequest({ query: "   " }).terms).toEqual([]);
  });

  test("the request is closed: unknown keys, wrong types and bad limits fail", () => {
    const bad = [
      null,
      "hello",
      [],
      { query: "a", extra: 1 },
      { query: 3 },
      { query: "x".repeat(201) },
      { query: "a", limit: 0 },
      { query: "a", limit: 101 },
      { query: "a", limit: 1.5 },
    ];
    for (const request of bad) {
      expect(() => normalizeSearchRequest(request)).toThrow(
        expect.objectContaining({ code: "invalid_search_request" }),
      );
    }
  });

  test("LIKE patterns take % _ and \\ literally, and match the JSON encoding", () => {
    expect(likeContains("50%_a\\b")).toBe("%50\\%\\_a\\\\b%");
    expect(likeContainsJson('say "hi"')).toBe('%say \\\\"hi\\\\"%');
  });

  test("every term must be present, case-insensitively, including non-ASCII", () => {
    expect(matchesAllTerms("Hello World", ["world", "hello"])).toBe(true);
    expect(matchesAllTerms("Hello World", ["world", "nope"])).toBe(false);
    expect(matchesAllTerms("ÉCOLE", ["école"])).toBe(true);
    expect(matchesAllTerms("", ["a"])).toBe(false);
  });

  test("the excerpt is one line around the first match", () => {
    const text = `${"a ".repeat(100)}\n\nneedle here\n${"b ".repeat(200)}`;
    const excerpt = buildExcerpt(text, ["needle"]);
    expect(excerpt.startsWith("…")).toBe(true);
    expect(excerpt.endsWith("…")).toBe(true);
    expect(excerpt).toContain("needle here");
    expect(excerpt).not.toMatch(/\n/);
    expect(excerpt.length).toBeLessThanOrEqual(202);
    expect(buildExcerpt("short needle", ["needle"])).toBe("short needle");
  });
});

describeIfSqlite("chat storage searchMessages (#592)", () => {
  let dir;
  let service;

  const msg = (id, role, content, createdAt) => ({ id, role, content, createdAt });
  const store = () => ({
    schemaVersion: 2,
    updatedAt: 3,
    activeChatId: "chat-new",
    lruChatIds: [],
    tree: {
      root: ["n-old", "n-new"],
      nodesById: {
        "n-old": { id: "n-old", entity: "chat", chatId: "chat-old" },
        "n-new": { id: "n-new", entity: "chat", chatId: "chat-new" },
      },
      selectedNodeId: "n-new",
      expandedFolderIds: [],
    },
    chatsById: {
      "chat-old": {
        id: "chat-old",
        title: "Old",
        updatedAt: 1,
        messages: [
          msg("m1", "user", "How do I configure the Qdrant vector store?", 10),
          msg("m2", "assistant", "Set the QDRANT url in settings.", 11),
        ],
      },
      "chat-new": {
        id: "chat-new",
        title: "New",
        updatedAt: 2,
        messages: [
          msg("m3", "user", 'He said "vector" twice: vector!', 20),
          msg("m4", "system", "vector system prompt", 21),
          {
            ...msg("m5", "assistant", "no match in the text", 22),
            traceFrames: [{ payload: { note: "vector in a trace frame" } }],
          },
          msg("m6", "assistant", "100% done_with it", 23),
        ],
      },
    },
  });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-message-search-"));
    service = createChatStorageService({
      app: { getPath: () => dir },
      fs,
      path,
      sqlite,
    });
    service.init();
    service.applyOps([{ type: "import_store", store: store() }]);
  });

  afterEach(() => {
    service.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("finds user and assistant text only, newest chat first, exact hit shape", () => {
    const result = service.searchMessages({ query: "vector" });
    expect(Object.keys(result).sort()).toEqual(["hits", "truncated"]);
    expect(result.truncated).toBe(false);
    expect(result.hits.map((h) => h.messageId)).toEqual(["m3", "m1"]);
    for (const hit of result.hits) {
      expect(Object.keys(hit).sort()).toEqual(HIT_KEYS);
    }
    expect(result.hits[0]).toEqual({
      chatId: "chat-new",
      messageId: "m3",
      role: "user",
      excerpt: 'He said "vector" twice: vector!',
      createdAt: 20,
    });
  });

  test("all terms must match; quotes and LIKE wildcards are literal", () => {
    expect(
      service.searchMessages({ query: "qdrant SETTINGS" }).hits.map((h) => h.messageId),
    ).toEqual(["m2"]);
    expect(
      service.searchMessages({ query: '"vector"' }).hits.map((h) => h.messageId),
    ).toEqual(["m3"]);
    expect(service.searchMessages({ query: "100%" }).hits.map((h) => h.messageId)).toEqual([
      "m6",
    ]);
    expect(service.searchMessages({ query: "0%d" }).hits).toEqual([]);
    expect(service.searchMessages({ query: "e_w" }).hits.map((h) => h.messageId)).toEqual(["m6"]);
    expect(service.searchMessages({ query: "h_i" }).hits).toEqual([]);
  });

  test("limit cuts the list and reports truncation; a blank query finds nothing", () => {
    expect(service.searchMessages({ query: "e", limit: 2 })).toMatchObject({
      truncated: true,
    });
    expect(service.searchMessages({ query: "e", limit: 2 }).hits).toHaveLength(2);
    expect(service.searchMessages({ query: "  " })).toEqual({ hits: [], truncated: false });
  });

  test("a deleted chat's messages are no longer found", () => {
    service.applyOps([{ type: "delete_chats", chatIds: ["chat-old"] }]);
    expect(service.searchMessages({ query: "qdrant" }).hits).toEqual([]);
  });

  test("SEQ-592-01: a write is found at once, and again after a cold restart", () => {
    service.applyOps([
      {
        type: "put_messages",
        chatId: "chat-old",
        messages: [msg("m9", "user", "brand new milvus question", 30)],
      },
    ]);
    expect(service.searchMessages({ query: "milvus" }).hits.map((h) => h.messageId)).toEqual(["m9"]);
    // put_messages replaces the chat's list: the old hit is gone.
    expect(service.searchMessages({ query: "qdrant settings" }).hits).toEqual([]);
    service.close();
    service = createChatStorageService({ app: { getPath: () => dir }, fs, path, sqlite });
    service.init();
    expect(service.searchMessages({ query: "milvus" }).hits.map((h) => h.messageId)).toEqual(["m9"]);
  });

  test("the IPC handler returns ok(result) or a coded failure", async () => {
    const handlers = new Map();
    const ipcMain = { on: jest.fn(), handle: (channel, fn) => handlers.set(channel, fn) };
    registerChatStorageHandlers({ ipcMain, chatStorageService: service });
    const handler = handlers.get(CHANNELS.CHAT_STORAGE.SEARCH_MESSAGES);
    expect(typeof handler).toBe("function");
    const okResult = await handler({}, { query: "qdrant" });
    expect(okResult.ok).toBe(true);
    expect(okResult.value.hits).toHaveLength(2);
    const failed = await handler({}, { query: "qdrant", chatId: "x" });
    expect(failed).toEqual({
      ok: false,
      error: { code: "invalid_search_request", message: "unknown search field: chatId" },
    });
  });
});

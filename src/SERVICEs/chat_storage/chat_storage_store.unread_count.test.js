/** @jest-environment jsdom */

// #597 unread count. Contract under test:
//  - BC-597-01: chat meta carries { hasUnreadGeneratedReply, unreadCount,
//    unreadFromMessageId } through put_chat_meta → SQLite (pass-through
//    JSON) → bootstrap chatMetasById → sanitizeChatUnread. The renderer
//    sanitizer is the strict consumer: bad counts/ids normalize, the legacy
//    flag alone reads as 1, an explicit false always means read.
//  - SEQ-597-01: replies in a closed chat count up and keep the first reply
//    as the start; opening the chat records the landing, then clears the
//    count durably; a cold restart restores whatever was persisted.

const CHAT_A = "chat-a";
const CHAT_B = "chat-b";
const NODE_A = `chn-${CHAT_A}`;
const NODE_B = `chn-${CHAT_B}`;

const makeMessage = (id, role, content) => ({
  id,
  role,
  content,
  createdAt: 1000,
  updatedAt: 1000,
  ...(role === "assistant" ? { status: "done" } : {}),
});

const makeMeta = (id, extra = {}) => ({
  id,
  kind: "default",
  title: id,
  createdAt: 1000,
  updatedAt: 2000,
  lastMessageAt: 1500,
  threadId: null,
  model: { id: "test-model" },
  agentOrchestration: { mode: "default" },
  selectedToolkits: [],
  selectedWorkspaceIds: [],
  systemPromptOverrides: {},
  draft: { text: "", attachments: [], updatedAt: 1000 },
  isTransientNewChat: false,
  hasUnreadGeneratedReply: false,
  isGenerating: false,
  stats: { messageCount: 2, approxBytes: 640 },
  ...extra,
});

const makeNode = (nodeId, chatId) => ({
  id: nodeId,
  entity: "chat",
  type: "file",
  chatId,
  label: chatId,
  createdAt: 1000,
  updatedAt: 2000,
});

const CHAT_B_MESSAGES = [
  makeMessage("msg-b1", "user", "hello"),
  makeMessage("msg-b2", "assistant", "first reply"),
  makeMessage("msg-b3", "user", "again"),
  makeMessage("msg-b4", "assistant", "second reply"),
];

const makeBootstrap = ({ metaA = {}, metaB = {} } = {}) => ({
  schemaVersion: 3,
  updatedAt: 3000,
  activeChatId: CHAT_A,
  tree: {
    root: [NODE_A, NODE_B],
    nodesById: {
      [NODE_A]: makeNode(NODE_A, CHAT_A),
      [NODE_B]: makeNode(NODE_B, CHAT_B),
    },
    selectedNodeId: NODE_A,
    expandedFolderIds: [],
  },
  chatMetasById: {
    [CHAT_A]: makeMeta(CHAT_A, metaA),
    [CHAT_B]: makeMeta(CHAT_B, { stats: { messageCount: 4, approxBytes: 900 }, ...metaB }),
  },
  activeChatMessages: [makeMessage("msg-a1", "user", "hi")],
});

describe("chat_storage unread count (#597)", () => {
  let bridge;

  const boot = (bootstrap) => {
    jest.resetModules();
    bridge = {
      bootstrap: jest.fn(() => bootstrap),
      write: jest.fn(),
      readMessages: jest.fn((chatId) =>
        chatId === CHAT_B ? CHAT_B_MESSAGES.map((m) => ({ ...m })) : [],
      ),
      applyOps: jest.fn(),
    };
    window.chatStorageAPI = bridge;
    const store = require("./chat_storage_store");
    const landing = require("../chat_open_landing");
    store.getChatsStore();
    bridge.applyOps.mockClear();
    return { store, landing };
  };

  const flushOps = () => Promise.resolve();
  const metaOpsFor = (chatId) =>
    bridge.applyOps.mock.calls
      .flatMap(([payload]) => (Array.isArray(payload) ? payload : payload?.ops || []))
      .filter((op) => op.type === "put_chat_meta" && op.chatId === chatId);

  beforeEach(() => {
    window.localStorage.clear();
    delete window.chatStorageAPI;
  });

  afterEach(() => {
    delete window.chatStorageAPI;
  });

  test("SEQ-597-01: replies count up, open lands then clears durably, cold restart restores", async () => {
    const { store } = boot(makeBootstrap());

    // two replies finish in B while A is open
    store.addChatUnreadReply(CHAT_B, { messageId: "msg-b2" }, { source: "test" });
    store.addChatUnreadReply(CHAT_B, { messageId: "msg-b4" }, { source: "test" });
    await flushOps();

    const chatB = store.getChatsStore().chatsById[CHAT_B];
    expect(chatB.unreadCount).toBe(2);
    expect(chatB.unreadFromMessageId).toBe("msg-b2");
    expect(chatB.hasUnreadGeneratedReply).toBe(true);
    const persisted = metaOpsFor(CHAT_B).pop().meta;
    expect(persisted).toMatchObject({
      unreadCount: 2,
      unreadFromMessageId: "msg-b2",
      hasUnreadGeneratedReply: true,
    });

    // cold restart from exactly what was persisted
    const restarted = boot(makeBootstrap({ metaB: persisted }));
    const restoredB = restarted.store.getChatsStore().chatsById[CHAT_B];
    expect(restoredB.unreadCount).toBe(2);
    expect(restoredB.unreadFromMessageId).toBe("msg-b2");

    // opening B records the landing, then clears the count durably
    restarted.store.selectTreeNode({ nodeId: NODE_B }, { source: "test" });
    const landing = restarted.landing.getChatOpenLanding();
    expect(landing).toMatchObject({
      chatId: CHAT_B,
      unreadCount: 2,
      unreadFromMessageId: "msg-b2",
    });
    await flushOps();
    const cleared = metaOpsFor(CHAT_B).pop().meta;
    expect(cleared).toMatchObject({
      unreadCount: 0,
      unreadFromMessageId: null,
      hasUnreadGeneratedReply: false,
    });
    expect(restarted.store.getChatsStore().chatsById[CHAT_B].unreadCount).toBe(0);

    // the landing resolves to the first unread reply in B's messages
    const { resolveChatOpenLanding } = restarted.landing;
    const messages = restarted.store.getChatsStore().chatsById[CHAT_B].messages;
    expect(resolveChatOpenLanding(messages, landing)).toEqual({
      landIndex: 1,
      unreadStartIndex: 1,
    });

    // a second opening with nothing unread lands on the last message
    restarted.store.selectTreeNode({ nodeId: NODE_A }, { source: "test" });
    restarted.store.selectTreeNode({ nodeId: NODE_B }, { source: "test" });
    const second = restarted.landing.getChatOpenLanding();
    expect(second.nonce).toBeGreaterThan(landing.nonce);
    expect(second.unreadCount).toBe(0);
    expect(resolveChatOpenLanding(messages, second)).toEqual({
      landIndex: 3,
      unreadStartIndex: -1,
    });
  });

  test("re-selecting the open chat with nothing unread keeps the current landing", () => {
    const { store, landing } = boot(makeBootstrap());
    store.selectTreeNode({ nodeId: NODE_B }, { source: "test" });
    const first = landing.getChatOpenLanding();
    store.selectTreeNode({ nodeId: NODE_B }, { source: "test" });
    expect(landing.getChatOpenLanding()).toBe(first);
  });

  test("mark as unread counts one with no start; mark as read clears", () => {
    const { store } = boot(makeBootstrap());
    store.setChatGeneratedUnread(CHAT_B, true, { source: "test" });
    expect(store.getChatsStore().chatsById[CHAT_B]).toMatchObject({
      unreadCount: 1,
      unreadFromMessageId: null,
      hasUnreadGeneratedReply: true,
    });
    // marking unread again does not lower a real count
    store.addChatUnreadReply(CHAT_B, { messageId: "msg-b4" }, { source: "test" });
    store.setChatGeneratedUnread(CHAT_B, true, { source: "test" });
    expect(store.getChatsStore().chatsById[CHAT_B].unreadCount).toBe(2);
    store.setChatGeneratedUnread(CHAT_B, false, { source: "test" });
    expect(store.getChatsStore().chatsById[CHAT_B]).toMatchObject({
      unreadCount: 0,
      unreadFromMessageId: null,
      hasUnreadGeneratedReply: false,
    });
  });

  test("BC-597-01 negatives: the sanitizer normalizes what comes back from disk", () => {
    const cases = [
      // legacy flag only → one unread reply, start unknown
      [{ hasUnreadGeneratedReply: true }, { unreadCount: 1, unreadFromMessageId: null }],
      // explicit false wins over a stale count
      [{ hasUnreadGeneratedReply: false, unreadCount: 7, unreadFromMessageId: "msg-b2" }, { unreadCount: 0, unreadFromMessageId: null }],
      // non-integer / negative / string counts are not counts
      [{ hasUnreadGeneratedReply: undefined, unreadCount: -3 }, { unreadCount: 0 }],
      [{ hasUnreadGeneratedReply: undefined, unreadCount: 1.5 }, { unreadCount: 0 }],
      [{ hasUnreadGeneratedReply: undefined, unreadCount: "4" }, { unreadCount: 0 }],
      // capped
      [{ hasUnreadGeneratedReply: true, unreadCount: 5000 }, { unreadCount: 999 }],
      // a start id that is not a string is dropped
      [{ hasUnreadGeneratedReply: true, unreadCount: 2, unreadFromMessageId: 42 }, { unreadCount: 2, unreadFromMessageId: null }],
    ];
    for (const [metaB, expected] of cases) {
      const { store } = boot(makeBootstrap({ metaB }));
      const chatB = store.getChatsStore().chatsById[CHAT_B];
      expect(chatB).toMatchObject(expected);
      expect(chatB.hasUnreadGeneratedReply).toBe(chatB.unreadCount > 0);
    }
  });

  test("the side menu tree carries the count, and a folder sums its chats", () => {
    const { store } = boot(makeBootstrap());
    const folder = store.createFolder({ label: "F" }, { source: "test" });
    const inFolder = store.createChatInSelectedContext(
      { parentFolderId: folder.folderId, title: "In folder" },
      { source: "test" },
    );
    store.addChatUnreadReply(CHAT_B, { messageId: "msg-b2" }, { source: "test" });
    store.addChatUnreadReply(CHAT_B, { messageId: "msg-b4" }, { source: "test" });
    store.setChatGeneratedUnread(inFolder.chatId, true, { source: "test" });
    store.addChatUnreadReply(inFolder.chatId, {}, { source: "test" });
    const { buildExplorerFromTree } = require("./chat_storage_tree");
    const snapshot = store.getChatsStore();
    const model = buildExplorerFromTree(snapshot.tree, snapshot.chatsById, {});
    expect(model.data[NODE_B].unread_count).toBe(2);
    expect(model.data[NODE_A].unread_count).toBe(0);
    expect(model.data[folder.folderId].unread_descendant_count).toBe(2);
    expect(model.data[folder.folderId].has_unread_generated_descendant).toBe(true);
  });
});

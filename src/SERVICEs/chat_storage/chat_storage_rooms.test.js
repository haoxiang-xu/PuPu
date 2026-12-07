/** @jest-environment jsdom */

// Chat rooms in the chat tree (#556): a room node only records where a room
// sits (top level or a folder); the room lives in Main's rooms.db.

import {
  buildExplorerFromTree,
  sanitizeExplorerReorderPayload,
  sanitizeTree,
  toRoomNodeId,
} from "./chat_storage_tree";

const R1 = "room_aaaaaaaaaaaaaaaaaaaaaaaa";
const R2 = "room_bbbbbbbbbbbbbbbbbbbbbbbb";
const R3 = "room_cccccccccccccccccccccccc";

const chat = (id) => ({ id, kind: "default", title: `Chat ${id}`, createdAt: 1, updatedAt: 2, messages: [] });
const roomNode = (roomId, extra = {}) => ({
  id: toRoomNodeId(roomId), entity: "room", type: "file", roomId, label: "", createdAt: 1, updatedAt: 1, ...extra,
});

describe("room nodes in the chat tree", () => {
  const chatsById = { c1: chat("c1") };
  const input = {
    root: ["f1", toRoomNodeId(R1), "chn-c1", "room:room_bad", "elsewhere"],
    nodesById: {
      f1: { id: "f1", entity: "folder", type: "folder", label: "Work", children: [toRoomNodeId(R2)], createdAt: 1, updatedAt: 1 },
      [toRoomNodeId(R1)]: roomNode(R1),
      [toRoomNodeId(R2)]: roomNode(R2, { label: "Review" }),
      "chn-c1": { id: "chn-c1", entity: "chat", type: "file", chatId: "c1", label: "x", createdAt: 1, updatedAt: 1 },
      // Malformed: not a room id, and a node id that does not match its room.
      "room:room_bad": { id: "room:room_bad", entity: "room", type: "file", roomId: "room_bad" },
      elsewhere: { ...roomNode(R3), id: "elsewhere" },
    },
    selectedNodeId: toRoomNodeId(R1),
    expandedFolderIds: ["f1"],
  };

  test("sanitizeTree keeps a well-formed room where it was placed and drops the rest", () => {
    const tree = sanitizeTree(input, chatsById, "c1", ["c1"]);
    expect(tree.root).toEqual(["f1", toRoomNodeId(R1), "chn-c1"]);
    expect(tree.nodesById.f1.children).toEqual([toRoomNodeId(R2)]);
    expect(Object.keys(tree.nodesById[toRoomNodeId(R2)]).sort()).toEqual(
      ["createdAt", "entity", "id", "label", "roomId", "type", "updatedAt"],
    );
    expect(tree.nodesById[toRoomNodeId(R2)]).toMatchObject({ entity: "room", roomId: R2, label: "Review" });
    expect(tree.nodesById["room:room_bad"]).toBeUndefined();
    expect(tree.nodesById.elsewhere).toBeUndefined();
    // A room never becomes the selected chat node.
    expect(tree.selectedNodeId).toBe("chn-c1");
    // Idempotent: sanitizing its own output changes nothing.
    expect(sanitizeTree(tree, chatsById, "c1", ["c1"])).toEqual(tree);
  });

  test("the tree's explorer leaves room rows to the side menu; a drag into a folder keeps the room", () => {
    const tree = sanitizeTree(input, chatsById, "c1", ["c1"]);
    const explorer = buildExplorerFromTree(tree, chatsById, {});
    expect(explorer.root).toContain(toRoomNodeId(R1));
    expect(explorer.data[toRoomNodeId(R1)]).toBeUndefined();
    expect(explorer.data["chn-c1"]).toBeTruthy();

    const moved = sanitizeExplorerReorderPayload({
      data: { f1: { children: [toRoomNodeId(R1), toRoomNodeId(R2)] } },
      root: ["f1", "chn-c1"],
      currentNodesById: tree.nodesById,
    });
    expect(moved.root).toEqual(["f1", "chn-c1"]);
    expect(moved.nodesById.f1.children).toEqual([toRoomNodeId(R1), toRoomNodeId(R2)]);
    expect(moved.nodesById[toRoomNodeId(R1)]).toMatchObject({ entity: "room", roomId: R1 });
  });
});

describe("syncRoomNodes / placeRoomNode", () => {
  beforeEach(() => {
    jest.resetModules();
    window.localStorage.clear();
    window.chatStorageAPI = { bootstrap: () => null, write: jest.fn(), readMessages: () => [], applyOps: jest.fn() };
  });
  afterEach(() => {
    delete window.chatStorageAPI;
  });

  test("new rooms go to the top, a deleted room's node goes, placement survives, nothing changes means no write", () => {
    const store = require("./chat_storage_store");
    store.createChatInSelectedContext({ title: "A" }, { source: "test" });
    const chatCount = Object.keys(store.getChatsStore().chatsById).length;
    const first = store.syncRoomNodes({ roomIds: [R1, R2, "not-a-room"] });
    expect(first.tree.root.slice(0, 2)).toEqual([toRoomNodeId(R1), toRoomNodeId(R2)]);
    expect(first.tree.nodesById["room:not-a-room"]).toBeUndefined();

    // File R2 into a folder; a later sync leaves it there.
    const { folderId } = store.createFolder({ parentFolderId: null, label: "Work" }, { source: "test" });
    const placed = store.placeRoomNode({ roomId: R2, parentFolderId: folderId });
    expect(placed.tree.nodesById[folderId].children[0]).toBe(toRoomNodeId(R2));
    expect(placed.tree.root).not.toContain(toRoomNodeId(R2));
    expect(placed.tree.expandedFolderIds).toContain(folderId);

    expect(store.syncRoomNodes({ roomIds: [R1, R2] })).toBeNull();

    const listener = jest.fn();
    store.subscribeChatsStore(listener);
    // R2 deleted in Main, R3 made: R2's node leaves its folder, R3 tops the list.
    const next = store.syncRoomNodes({ roomIds: [R1, R3] });
    expect(next.tree.nodesById[toRoomNodeId(R2)]).toBeUndefined();
    expect(next.tree.nodesById[folderId].children).not.toContain(toRoomNodeId(R2));
    expect(next.tree.root[0]).toBe(toRoomNodeId(R3));
    expect(next.tree.root).toContain(toRoomNodeId(R1));
    // The chat is still there and still the active one.
    expect(Object.keys(next.chatsById)).toHaveLength(chatCount);
    expect(next.tree.nodesById[next.tree.selectedNodeId].entity).toBe("chat");
  });

  test("deleting a folder with a room in it removes only the node; the next sync brings the room back to the top", () => {
    const store = require("./chat_storage_store");
    store.createChatInSelectedContext({ title: "A" }, { source: "test" });
    const { folderId } = store.createFolder({ parentFolderId: null, label: "Work" }, { source: "test" });
    store.syncRoomNodes({ roomIds: [R1] });
    store.placeRoomNode({ roomId: R1, parentFolderId: folderId });
    const afterDelete = store.deleteTreeNodeCascade({ nodeId: folderId }, { source: "test" });
    expect(afterDelete.tree.nodesById[toRoomNodeId(R1)]).toBeUndefined();
    const back = store.syncRoomNodes({ roomIds: [R1] });
    expect(back.tree.root[0]).toBe(toRoomNodeId(R1));
  });
});

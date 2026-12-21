import { chatRecency, flatten_chat_list } from "./flatten_chat_list";

const row = (id) => ({ id, type: "file", entity: "chat", label: id });

describe("flatten_chat_list (#484: the side menu lists chats on one level)", () => {
  const tree = {
    root: ["c1", "f1", "c4"],
    nodesById: {
      c1: { id: "c1", entity: "chat", chatId: "a" },
      f1: { id: "f1", entity: "folder", children: ["c2", "f2"] },
      f2: { id: "f2", entity: "folder", children: ["c3"] },
      c2: { id: "c2", entity: "chat", chatId: "b" },
      c3: { id: "c3", entity: "chat", chatId: "c" },
      c4: { id: "c4", entity: "chat", chatId: "d" },
      orphan: { id: "orphan", entity: "chat", chatId: "e" },
    },
  };
  const chatsById = {
    a: { lastMessageAt: 100 },
    b: { updatedAt: 400 },
    c: { lastMessageAt: 300 },
    d: { lastMessageAt: 200 },
    e: { lastMessageAt: 999 },
  };
  const data = {
    c1: row("c1"),
    c2: row("c2"),
    c3: row("c3"),
    c4: row("c4"),
    orphan: row("orphan"),
    f1: { id: "f1", type: "folder", entity: "folder", children: ["c2", "f2"] },
    f2: { id: "f2", type: "folder", entity: "folder", children: ["c3"] },
  };

  test("lists every reachable chat, folder contents included, newest first and no folders", () => {
    const flat = flatten_chat_list(data, tree, chatsById);
    expect(flat.root).toEqual(["c2", "c3", "c4", "c1"]);
    expect(Object.keys(flat.data).sort()).toEqual(["c1", "c2", "c3", "c4"]);
    expect(flat.data.c2).toBe(data.c2);
  });

  test("chats with no time keep the tree's order", () => {
    const flat = flatten_chat_list(data, tree, {});
    expect(flat.root).toEqual(["c1", "c2", "c3", "c4"]);
  });

  test("tolerates an empty or missing tree", () => {
    expect(flatten_chat_list({}, null, null)).toEqual({ data: {}, root: [] });
  });

  test("chatRecency prefers the last message, then the last update", () => {
    expect(chatRecency({ lastMessageAt: 5, updatedAt: 9 }, null)).toBe(5);
    expect(chatRecency({ updatedAt: 9 }, { updatedAt: 3 })).toBe(9);
    expect(chatRecency(null, { updatedAt: 3 })).toBe(3);
    expect(chatRecency(null, null)).toBe(0);
  });
});

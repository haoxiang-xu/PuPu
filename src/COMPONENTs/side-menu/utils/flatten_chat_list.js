/* The side menu lists chats on one level (#484): no folders, no nesting,
   newest first, the way mainstream chat apps do. Folders stay in the store
   untouched (an older build, export and import still see them); this only
   decides what the list shows.

   Every chat reachable from the tree's root is listed, folder contents
   included, ordered by its last message (else its last update, else its
   creation). */

const toTime = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

export const chatRecency = (chat, node) =>
  toTime(chat?.lastMessageAt) ||
  toTime(chat?.updatedAt) ||
  toTime(node?.updatedAt) ||
  toTime(chat?.createdAt) ||
  toTime(node?.createdAt);

/**
 * @param {Record<string, object>} explorerData rows from buildExplorerFromTree
 * @param {{ root?: string[], nodesById?: Record<string, object> }} tree
 * @param {Record<string, object>} chatsById
 * @returns {{ data: Record<string, object>, root: string[] }}
 */
export const flatten_chat_list = (explorerData, tree, chatsById) => {
  const rows = explorerData && typeof explorerData === "object" ? explorerData : {};
  const nodesById =
    tree?.nodesById && typeof tree.nodesById === "object" ? tree.nodesById : {};
  const start = Array.isArray(tree?.root) ? tree.root : [];

  const chatIds = [];
  const seen = new Set();
  const stack = [...start].reverse();
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const node = nodesById[id];
    if (!node) continue;
    if (node.entity === "folder") {
      const children = Array.isArray(node.children) ? node.children : [];
      for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]);
      continue;
    }
    if (node.entity === "chat" && rows[id]) chatIds.push(id);
  }

  /* Stable: equal times keep the tree's order. */
  const order = new Map(chatIds.map((id, index) => [id, index]));
  const recency = new Map(
    chatIds.map((id) => [
      id,
      chatRecency(chatsById?.[nodesById[id]?.chatId], nodesById[id]),
    ]),
  );
  chatIds.sort(
    (a, b) => recency.get(b) - recency.get(a) || order.get(a) - order.get(b),
  );

  const data = {};
  for (const id of chatIds) data[id] = rows[id];
  return { data, root: chatIds };
};

export default flatten_chat_list;

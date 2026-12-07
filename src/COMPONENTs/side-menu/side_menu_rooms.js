import { formatRelativeAgeShort } from "../../SERVICEs/chat_storage/chat_storage_sanitize";
import { RoomIconMark } from "../rooms/room_atoms";

import { ROOM_NODE_PREFIX } from "../../SERVICEs/chat_storage/chat_storage_tree";

/* Chat rooms (#556) in the Chats list: the rows for the rooms' nodes in the
   chat tree. The tree only places a room (top level or a folder, dragged
   and ordered like a chat); the room itself lives in Main's rooms.db, so
   its name, members and handlers come from here. A row's id is the tree
   node's id, `room:` + the room id. */

export { ROOM_NODE_PREFIX };

export const roomNodeId = (roomId) => `${ROOM_NODE_PREFIX}${roomId}`;

export const buildRoomExplorer = ({
  rooms = [],
  memberPreviews = {},
  query = "",
  relativeNow = Date.now(),
  handlers = {},
}) => {
  const q = typeof query === "string" ? query.trim().toLowerCase() : "";
  const data = {};
  const root = [];
  for (const room of rooms) {
    const label = String(room?.name || "");
    if (q && !label.toLowerCase().includes(q)) continue;
    const id = roomNodeId(room.room_id);
    const node = {
      id,
      entity: "room",
      roomId: room.room_id,
      label,
    };
    data[id] = {
      type: "file",
      entity: "room",
      roomId: room.room_id,
      label,
      postfix: formatRelativeAgeShort(room.updated_at, relativeNow) || undefined,
      prefix_icon: "chat_room",
      /* The room's members as its icon; until they are read, or in a room
         with nobody in it, the chat_room icon stands in. */
      ...(memberPreviews[room.room_id]?.length
        ? {
            prefix_render: (size) => (
              <RoomIconMark members={memberPreviews[room.room_id]} size={size} />
            ),
          }
        : {}),
      on_click: () => handlers.onSelect?.(room.room_id),
      on_double_click: () => handlers.onStartRename?.(node),
      on_context_menu: (_node, event) => handlers.onContextMenu?.(node, event),
    };
    root.push(id);
  }
  return { data, root };
};

export const buildRoomContextMenuItems = ({
  node,
  onOpen,
  onRename,
  onDelete,
  t = (k) => k,
}) => [
  {
    icon: "chat_room",
    label: t("rooms.open"),
    onClick: () => onOpen?.(node),
  },
  {
    icon: "rename",
    label: t("context_menu.rename"),
    onClick: () => onRename?.(node),
  },
  { type: "separator" },
  {
    icon: "delete",
    label: t("context_menu.delete"),
    danger: true,
    onClick: () => onDelete?.(node),
  },
];

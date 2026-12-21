import { formatRelativeAgeShort } from "../../SERVICEs/chat_storage/chat_storage_sanitize";
import { RoomIconMark } from "../rooms/room_atoms";

/* Chat rooms (#556) in the Chats list. They sit at the top level above the
   chats, in their own non-draggable Explorer: a room is not a chat-tree node
   (it lives in Main's rooms.db, not chat storage), so it cannot be dragged
   into a folder or reordered among chats. The `room:` prefix keeps its row
   ids apart from tree node ids in the shared context menu. */

export const ROOM_NODE_PREFIX = "room:";

export const roomNodeId = (roomId) => `${ROOM_NODE_PREFIX}${roomId}`;

export const buildRoomExplorer = ({
  rooms = [],
  memberPreviews = {},
  readingRoomId = null,
  markedUnread = {},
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
      /* #606: the owner's unread in a pill (Explorer draws it). */
      unread_count:
        room.room_id === readingRoomId && !markedUnread[room.room_id]
          ? 0
          : Number.isInteger(room.unread_count) && room.unread_count > 0
            ? room.unread_count
            : 0,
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
  hasUnread = false,
  onToggleRead,
  t = (k) => k,
}) => [
  {
    icon: "chat_room",
    label: t("rooms.open"),
    onClick: () => onOpen?.(node),
  },
  /* #606: a room's read state, like a mail client's. */
  {
    icon: hasUnread ? "check" : "email",
    label: t(hasUnread ? "context_menu.mark_as_read" : "context_menu.mark_as_unread"),
    onClick: () => onToggleRead?.(node, hasUnread),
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

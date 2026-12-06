import { useContext, useEffect } from "react";
import { NavigationContext } from "../../CONTAINERs/config/context";
import { getChatsStore, subscribeChatsStore } from "../../SERVICEs/chat_storage";
import { closeRoom, useRoomsState } from "../../SERVICEs/rooms_store";
import RoomView from "./room_view";

/* Shows the open chat room (#556) in the chat's place. The chat stays
   mounted under it (the container hides it), so a stream in flight and a
   draft survive a visit to a room. Picking or creating any chat closes the
   room: rooms and chats share the Chats list, and one of them is open. */
export default function RoomWorkspaceHost() {
  const { appMode } = useContext(NavigationContext) || {};
  const { activeRoomId, rooms } = useRoomsState();
  const room = activeRoomId ? rooms.find((r) => r.room_id === activeRoomId) || null : null;

  useEffect(() => {
    if (!activeRoomId) return undefined;
    const selectionOf = (store) =>
      `${store?.tree?.selectedNodeId || ""}|${store?.activeChatId || ""}`;
    let last = selectionOf(getChatsStore());
    return subscribeChatsStore(
      (store) => {
        const next = selectionOf(store);
        if (next !== last) {
          last = next;
          closeRoom();
        }
      },
      { excludeEventTypes: ["chat_update_draft"] },
    );
  }, [activeRoomId]);

  if (!room) return null;
  const active = appMode !== "agents";
  return (
    <div
      aria-hidden={active ? undefined : true}
      style={{ position: "absolute", inset: 0, visibility: active ? "visible" : "hidden" }}
    >
      <RoomView room={room} active={active} />
    </div>
  );
}

/* The chat's box in the shell, hidden (not unmounted) while the Agents
   workspace or a room is showing. Its own component, so opening a room
   re-renders this box and not the whole shell. */
export function ChatSurface({ appMode, children }) {
  const { activeRoomId, rooms } = useRoomsState();
  const roomShown = Boolean(activeRoomId && rooms.some((r) => r.room_id === activeRoomId));
  const hidden = appMode === "agents" || roomShown;
  return (
    <div
      aria-hidden={hidden ? true : undefined}
      /* inert: nothing under the hidden chat takes focus or clicks, even a
         descendant that sets its own visibility or pointer-events. */
      inert={hidden ? true : undefined}
      style={{
        position: "absolute",
        inset: 0,
        visibility: hidden ? "hidden" : "visible",
      }}
    >
      {children}
    </div>
  );
}

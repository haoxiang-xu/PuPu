import { useContext } from "react";
import { ConfigContext, NavigationContext } from "../../CONTAINERs/config/context";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { useRoomsState } from "../../SERVICEs/rooms_store";
import RoomView from "./room_view";

/* The Teams workspace (#484): the open chat room, shown only in Teams mode.
   Rooms are not chats and never share the chat list, so picking a chat does
   not close a room: going back to Teams returns to the same room. With no
   room open, Teams shows a short hint instead of the chat. */
export default function RoomWorkspaceHost() {
  const { appMode } = useContext(NavigationContext) || {};
  const { activeRoomId, rooms } = useRoomsState();
  const room = activeRoomId ? rooms.find((r) => r.room_id === activeRoomId) || null : null;
  const active = appMode === "teams";

  if (!room) return active ? <TeamsEmptyState /> : null;
  return (
    <div
      aria-hidden={active ? undefined : true}
      inert={active ? undefined : true}
      style={{ position: "absolute", inset: 0, visibility: active ? "visible" : "hidden" }}
    >
      <RoomView room={room} active={active} />
    </div>
  );
}

function TeamsEmptyState() {
  const { theme, onThemeMode } = useContext(ConfigContext) || {};
  const { t } = useTranslation();
  const isDark = onThemeMode === "dark_mode";
  return (
    <div
      data-testid="teams-empty-state"
      style={{
        position: "absolute",
        inset: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        padding: 24,
        textAlign: "center",
        fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
        color: theme?.color || (isDark ? "#CCC" : "#222"),
        userSelect: "none",
      }}
    >
      <div style={{ fontSize: 15, opacity: 0.7 }}>{t("teams.empty_title")}</div>
      <div style={{ fontSize: 12, opacity: 0.4, maxWidth: 320 }}>{t("teams.empty_hint")}</div>
    </div>
  );
}

/* The chat's box in the shell, hidden (not unmounted) while the Agent
   Builder or Teams is showing, so a stream in flight and a draft survive a
   visit there. */
export function ChatSurface({ appMode, children }) {
  const hidden = appMode === "agents" || appMode === "teams";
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

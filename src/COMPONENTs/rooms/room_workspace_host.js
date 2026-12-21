import { useContext, useEffect } from "react";
import { ConfigContext, NavigationContext } from "../../CONTAINERs/config/context";
import { TOP_BAR_HEIGHT } from "../../BUILTIN_COMPONENTs/electron/title_bar";
import { SIDE_MENU_WIDTH, sideMenuWidthCss } from "../../SERVICEs/side_menu_width";
import { closeRoom, useRoomsState } from "../../SERVICEs/rooms_store";
import { PaneHeading } from "../settings/model_providers/components/pane_heading";
import RoomView from "./room_view";
import { AgentPane } from "./agent_contact_pane";
import useAgentAccounts from "./use_agent_accounts";
import TeamsGuide from "./teams_guide";
import { keptAliveSurfaceStyle } from "../../BUILTIN_COMPONENTs/layer/kept_alive_surface";

/* The Teams workspace (#484): the open chat room, shown only in Teams mode.
   Rooms are not chats and never share the chat list, so picking a chat does
   not close a room: going back to Teams returns to the same room. With no
   room open, Teams shows a short hint instead of the chat. */
export default function RoomWorkspaceHost() {
  const { appMode } = useContext(NavigationContext) || {};
  const { activeRoomId, activeAgentId, rooms } = useRoomsState();
  const room = activeRoomId ? rooms.find((r) => r.room_id === activeRoomId) || null : null;
  const active = appMode === "teams";

  if (!room) {
    if (!active) return null;
    return activeAgentId ? <TeamsAgentPage agentId={activeAgentId} /> : <TeamsEmptyState />;
  }
  return (
    <div
      aria-hidden={active ? undefined : true}
      inert={active ? undefined : true}
      style={{ position: "absolute", inset: 0, ...keptAliveSurfaceStyle(!active) }}
    >
      <RoomView room={room} active={active} />
    </div>
  );
}

/* Teams' own surface: the part of the window right of the side menu, the
   way the room view places itself. */
function TeamsSurface({ testId, className, scrollbarTop, style, children }) {
  const {
    onFragment,
    sideMenuWidth = SIDE_MENU_WIDTH.DEFAULT,
    sideMenuResizing = false,
  } = useContext(ConfigContext) || {};
  return (
    <div
      data-testid={testId}
      className={className}
      data-sb-edge-top={scrollbarTop}
      style={{
        position: "absolute",
        top: 0,
        bottom: 0,
        right: 0,
        left: onFragment === "side_menu" ? sideMenuWidthCss(sideMenuWidth) : 0,
        transition: sideMenuResizing ? "none" : "left 0.3s ease",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/* An agent's contact page (#484): what Models used to show under Contacts,
   now in Teams next to the rooms it sits in. */
function TeamsAgentPage({ agentId }) {
  const accounts = useAgentAccounts(true);
  const agent = accounts.agents.find((a) => a.agent_id === agentId) || null;
  /* Revoked, merged into its twin or gone: back to the hint. */
  const gone = accounts.loaded && !agent;
  useEffect(() => {
    if (gone) closeRoom();
  }, [gone]);
  return (
    <TeamsSurface
      testId="teams-agent-page"
      /* The app's own overlay scrollbar, not the system one; its track
         starts below the title bar, as the content does. */
      className="scrollable"
      scrollbarTop={TOP_BAR_HEIGHT}
      style={{ overflow: "auto", paddingTop: TOP_BAR_HEIGHT }}
    >
      {agent && (
        <div style={{ maxWidth: 640, margin: "0 auto", padding: "8px 32px 32px" }}>
          <div style={{ paddingBottom: 12 }}>
            <PaneHeading title={agent.display_name} />
          </div>
          <AgentPane
            agent={agent}
            agents={accounts.agents}
            twins={accounts.twins}
            skillVersion={accounts.skillVersion}
            onChanged={accounts.reload}
          />
        </div>
      )}
    </TeamsSurface>
  );
}

/* No room open: the picture guide to rooms, scrolling if the window is
   short. */
function TeamsEmptyState() {
  return (
    <TeamsSurface
      testId="teams-empty-state"
      className="scrollable"
      scrollbarTop={TOP_BAR_HEIGHT}
      style={{
        display: "flex",
        overflow: "auto",
        padding: `${TOP_BAR_HEIGHT + 16}px 32px 32px`,
        boxSizing: "border-box",
        userSelect: "none",
      }}
    >
      <TeamsGuide />
    </TeamsSurface>
  );
}

/* The chat's box in the shell, hidden (not unmounted) while the Agent
   Builder, Teams or the Plugins store is showing, so a stream in flight and
   a draft survive a visit there. */
export function ChatSurface({ appMode, children }) {
  const hidden = appMode === "agents" || appMode === "teams" || appMode === "store";
  return (
    <div
      aria-hidden={hidden ? true : undefined}
      /* inert: nothing under the hidden chat takes focus or clicks, even a
         descendant that sets its own visibility or pointer-events. */
      inert={hidden ? true : undefined}
      style={{
        position: "absolute",
        inset: 0,
        ...keptAliveSurfaceStyle(hidden),
      }}
    >
      {children}
    </div>
  );
}

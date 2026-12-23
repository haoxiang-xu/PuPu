import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { ConfigContext, NavigationContext } from "../../CONTAINERs/config/context";
import { TOP_BAR_HEIGHT } from "../../BUILTIN_COMPONENTs/electron/title_bar";
import { SHELL_INSET } from "../../CONTAINERs/config/shell_inset";
import { SIDE_MENU_WIDTH, sideMenuWidthCss } from "../../SERVICEs/side_menu_width";
import {
  closeRoom,
  createRoom,
  isRoomsAvailable,
  openAgent,
  openRoom,
  refreshRooms,
  requestAddAgent,
  useRoomsState,
} from "../../SERVICEs/rooms_store";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import RoomView from "./room_view";
import { AgentPane } from "./agent_contact_pane";
import useAgentAccounts from "./use_agent_accounts";
import TeamsGuide from "./teams_guide";
import TeamsStory from "./teams_story";
import TeamsHome from "./teams_home";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { keptAliveSurfaceStyle } from "../../BUILTIN_COMPONENTs/layer/kept_alive_surface";
import useInitialStatePreview from "../settings/dev/use_initial_state_preview";

/* The Teams workspace (#484): the open chat room, shown only in Teams mode.
   Rooms are not chats and never share the chat list, so picking a chat does
   not close a room: going back to Teams returns to the same room.

   The guide and its story are for a first visit only: Teams shows them
   while there is no room and no agent. With a room or an agent and nothing
   open, Teams shows its home: the rooms and agents as tiles. Settings >
   Developer > Initial state can show the first visit over whatever exists,
   without touching it. */
export default function RoomWorkspaceHost() {
  const { appMode } = useContext(NavigationContext) || {};
  const { activeRoomId, activeAgentId, rooms } = useRoomsState();
  const room = activeRoomId ? rooms.find((r) => r.room_id === activeRoomId) || null : null;
  const active = appMode === "teams";
  const preview = useInitialStatePreview("teams");
  const firstRun = useTeamsFirstRun(active && !room && !preview);

  const emptyState = () => {
    if (!active) return null;
    if (preview) return <TeamsEmptyState />;
    if (activeAgentId) return <TeamsAgentPage agentId={activeAgentId} />;
    if (firstRun.empty) return <TeamsEmptyState />;
    /* Until both lists are read the page stays blank, so neither the
       guide nor a half-filled home flashes. */
    return firstRun.loaded ? <TeamsHomePage agents={firstRun.agents} /> : null;
  };

  if (!room) return emptyState();
  const shown = active && !preview;
  return (
    <>
      <div
        aria-hidden={shown ? undefined : true}
        inert={shown ? undefined : true}
        style={{ position: "absolute", inset: 0, ...keptAliveSurfaceStyle(!shown) }}
      >
        <RoomView room={room} active={shown} />
      </div>
      {active && preview && <TeamsEmptyState />}
    </>
  );
}

/* Whether Teams is on its first visit: rooms are read, the agents are read,
   and there are none of either. Where rooms are not available (the web
   build, an older bridge) none can exist, so it is the first visit at once.
   The agents are only read while `enabled`. */
export function useTeamsFirstRun(enabled) {
  const { loaded: roomsLoaded, rooms } = useRoomsState();
  const accounts = useAgentAccounts(enabled);
  const available = isRoomsAvailable();
  useEffect(() => {
    if (enabled && available && !roomsLoaded) refreshRooms();
  }, [enabled, available, roomsLoaded]);
  if (!available) return { loaded: true, empty: true, agents: [] };
  const loaded = roomsLoaded && accounts.loaded;
  return {
    loaded,
    empty: loaded && rooms.length === 0 && accounts.agents.length === 0,
    agents: accounts.agents,
  };
}

/* Teams' own surface: the part of the window right of the side menu, the
   way the room view places itself. With `bleed` it goes on over the shell's
   margin to the window's edge, and is all picture. */
function TeamsSurface({ testId, className, scrollbarTop, bleed = false, style, children }) {
  const {
    onFragment,
    sideMenuWidth = SIDE_MENU_WIDTH.DEFAULT,
    sideMenuResizing = false,
  } = useContext(ConfigContext) || {};
  const over = bleed ? SHELL_INSET : { top: 0, side: 0 };
  const menu = onFragment === "side_menu" ? sideMenuWidthCss(sideMenuWidth) : "0px";
  return (
    <div
      data-testid={testId}
      className={className}
      data-sb-edge-top={scrollbarTop}
      style={{
        position: "absolute",
        top: -over.top,
        bottom: 0,
        right: -over.side,
        left: `calc(${menu} - ${over.side}px)`,
        transition: sideMenuResizing ? "none" : "left 0.3s ease",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/* An agent's contact page (#484): what Models used to show under Contacts,
   now in Teams next to the rooms it sits in. The page draws its own name
   heading, with the pencil that renames it. */
function TeamsAgentPage({ agentId }) {
  const accounts = useAgentAccounts(true);
  const agent = accounts.agents.find((a) => a.agent_id === agentId) || null;
  /* Revoked, merged into its twin or gone: back to Teams' home. */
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
          <AgentPane
            agent={agent}
            agents={accounts.agents}
            twins={accounts.twins}
            skillVersion={accounts.skillVersion}
            selfUpdateSince={accounts.selfUpdateSince}
            onChanged={accounts.reload}
          />
        </div>
      )}
    </TeamsSurface>
  );
}

/* Rooms or agents exist and nothing is open: Teams' home (#484). A tile
   opens its room or agent; the shelf actions make a room or add an agent
   the way the side menu's + does. */
function TeamsHomePage({ agents }) {
  const { t } = useTranslation();
  const { rooms, memberPreviews, markedUnread } = useRoomsState();
  const onNewRoom = useCallback(async () => {
    try {
      await createRoom({ name: t("rooms.default_name") });
    } catch (error) {
      console.error("[teams] could not create a chat room:", error);
    }
  }, [t]);
  const onAddAgent = useCallback(async () => {
    try {
      await requestAddAgent({ newRoomName: t("rooms.default_name") });
    } catch (error) {
      console.error("[teams] could not open Add agent:", error);
    }
  }, [t]);
  return (
    <TeamsSurface
      testId="teams-home-page"
      className="scrollable"
      scrollbarTop={TOP_BAR_HEIGHT}
      /* The large title sits where the Agent Builder and store homes put
         theirs: they measure from the window's top, this surface from
         inside the shell's margin. */
      style={{ overflow: "auto", paddingTop: TOP_BAR_HEIGHT - SHELL_INSET.top }}
    >
      <TeamsHome
        rooms={rooms}
        memberPreviews={memberPreviews}
        markedUnread={markedUnread}
        agents={agents}
        onOpenRoom={openRoom}
        onOpenAgent={openAgent}
        onNewRoom={onNewRoom}
        onAddAgent={onAddAgent}
      />
    </TeamsSurface>
  );
}

/* No room open: the picture guide to rooms, scrolling if the window is
   short. Every visit first plays the story of an agent coming in, which
   ends as the guide; with reduced motion the guide is simply there. */
function TeamsEmptyState() {
  const parts = useRef({});
  const reduced = useReducedMotion();
  const [told, setTold] = useState(false);
  const onDone = useCallback(() => setTold(true), []);
  const telling = !told && !reduced;
  return (
    <>
      <TeamsSurface
        testId="teams-empty-state"
        className="scrollable"
        scrollbarTop={TOP_BAR_HEIGHT}
        style={{
          display: "flex",
          overflow: telling ? "hidden" : "auto",
          padding: `${TOP_BAR_HEIGHT + 16}px 32px 32px`,
          boxSizing: "border-box",
          userSelect: "none",
        }}
      >
        <TeamsGuide parts={parts} live={!telling} />
      </TeamsSurface>
      {telling && (
        <TeamsSurface bleed>
          <TeamsStory guide={parts} onDone={onDone} />
        </TeamsSurface>
      )}
    </>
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

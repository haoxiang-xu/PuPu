import { useMemo, useState } from "react";
import Button from "../../BUILTIN_COMPONENTs/input/button";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import Explorer from "../../BUILTIN_COMPONENTs/explorer/explorer";
import {
  SIDE_MENU_FONT_SIZE,
  SIDE_MENU_ROW_HEIGHT,
  SIDE_MENU_ROW_RADIUS,
  sideMenuSectionTitleStyle,
} from "./side_menu_metrics";
import { HEADER_ICON_BUTTON } from "../agents/pages/recipes_page/recipe_list";
import { RoomAvatar } from "../rooms/room_atoms";
import { openAgent } from "../../SERVICEs/rooms_store";

/* The Teams pane of the side menu (#484): chat rooms and the agents seated
   in them, kept out of the chat list so the room feature stays one block
   (the part a later OpenBridge split takes). Room rows, renaming, the
   context menu and delete still run through the side menu, which owns those
   shared surfaces; this pane only lays them out. */

export const AGENT_NODE_PREFIX = "agent:";

export const buildAgentExplorer = ({ agents = [], query = "", onOpen } = {}) => {
  const q = typeof query === "string" ? query.trim().toLowerCase() : "";
  const data = {};
  const root = [];
  for (const agent of Array.isArray(agents) ? agents : []) {
    if (!agent || typeof agent.agent_id !== "string") continue;
    const label = String(agent.display_name || "");
    if (q && !label.toLowerCase().includes(q)) continue;
    const id = `${AGENT_NODE_PREFIX}${agent.agent_id}`;
    const rooms = Array.isArray(agent.rooms) ? agent.rooms : [];
    /* The account is reachable when any of its seats is: the same reading
       the contact page makes. */
    const seat =
      rooms.find((r) => r?.presence === "online") ||
      rooms.find((r) => r?.presence === "idle") ||
      rooms[0] ||
      null;
    const face = {
      kind: "agent",
      member_id: agent.agent_id,
      avatar: agent.avatar,
      display_name: label,
      presence: seat?.presence,
      last_seen_at: seat?.last_seen_at ?? null,
    };
    data[id] = {
      type: "file",
      entity: "agent",
      agentId: agent.agent_id,
      label,
      /* The Explorer draws a prefix only for a row with an icon; the face
         replaces it. */
      prefix_icon: "user",
      prefix_render: (size) => <RoomAvatar member={face} size={size} />,
      on_click: () => onOpen?.(agent.agent_id),
    };
    root.push(id);
  }
  return { data, root };
};

/* The Explorer clips at its own edge, and a row's hover wash reaches a few
   pixels past the row: keep its own 4px top and bottom (as the chat list
   does), or the first and last rows lose the wash's edge. */
const LIST_STYLE = { width: "100%", fontSize: SIDE_MENU_FONT_SIZE, minHeight: 0, flexShrink: 0 };

/* A section title that folds its list away (#484): the caption is the
   toggle, its caret points down while the list shows and right once it is
   folded. The action (+) stays clickable either way. */
const SectionTitle = ({ theme, isDark, testId, label, action, open, onToggle }) => (
  <div
    data-testid={testId}
    style={{
      display: "flex",
      alignItems: "center",
      gap: 4,
      padding: "12px 0 4px 9px",
      flexShrink: 0,
    }}
  >
    <button
      type="button"
      data-testid={`${testId}-toggle`}
      aria-expanded={open}
      onClick={onToggle}
      style={{
        flex: 1,
        minWidth: 0,
        display: "flex",
        alignItems: "center",
        gap: 4,
        padding: 0,
        border: "none",
        background: "none",
        cursor: "pointer",
        textAlign: "left",
        ...sideMenuSectionTitleStyle(theme),
        WebkitAppRegion: "no-drag",
      }}
    >
      <span>{label}</span>
      <Icon
        src="arrow_down"
        color="var(--pupu-text-muted)"
        style={{
          width: 10,
          height: 10,
          flexShrink: 0,
          transform: open ? "none" : "rotate(-90deg)",
          transition: "transform 0.15s ease",
        }}
      />
    </button>
    {action}
  </div>
);

const EmptyLine = ({ theme, isDark, children }) => (
  <div
    style={{
      padding: "6px 9px 12px",
      fontSize: 13,
      fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
      color: "var(--pupu-text-muted)",
      userSelect: "none",
    }}
  >
    {children}
  </div>
);

export default function SideMenuTeamsPane({
  theme,
  isDark,
  t,
  query = "",
  roomsAvailable,
  roomData,
  roomRoot,
  activeRoomNodeId,
  activeAgentId,
  agents = [],
  contextMenuNodeId,
  onNewRoom,
  /* Messages that match the search (#592), under rooms and agents. */
  messageResults = null,
}) {
  const agentExplorer = useMemo(
    () =>
      buildAgentExplorer({
        agents,
        query,
        onOpen: openAgent,
      }),
    [agents, query],
  );
  const searching = typeof query === "string" && query.trim() !== "";
  const [roomsOpen, setRoomsOpen] = useState(true);
  const [agentsOpen, setAgentsOpen] = useState(true);
  /* A search looks through both lists, folded or not. */
  const showRooms = roomsOpen || searching;
  const showAgents = agentsOpen || searching;

  return (
    <div
      data-testid="side-menu-teams-pane"
      /* No height or scroll of its own: rooms and agents run on as one
         column, and the side menu's pane scrolls them together. */
      style={{
        display: "flex",
        flexDirection: "column",
        WebkitAppRegion: "no-drag",
      }}
    >
      <SectionTitle
        theme={theme}
        isDark={isDark}
        testId="side-menu-teams-rooms-title"
        label={t("side_menu.teams_rooms")}
        open={showRooms}
        onToggle={() => setRoomsOpen(!showRooms)}
        action={
          roomsAvailable ? (
            <Button
              prefix_icon="add"
              ariaLabel={t("rooms.default_name")}
              style={HEADER_ICON_BUTTON}
              onClick={onNewRoom}
            />
          ) : null
        }
      />
      {!showRooms ? null : roomRoot.length > 0 ? (
        <Explorer
          data={roomData}
          root={roomRoot}
          draggable={false}
          scope_highlight={false}
          row_height={SIDE_MENU_ROW_HEIGHT}
          row_radius={SIDE_MENU_ROW_RADIUS}
          style={{ ...LIST_STYLE, marginBottom: 4 }}
          active_node_id={activeRoomNodeId}
          context_menu_node_id={contextMenuNodeId}
        />
      ) : (
        <EmptyLine theme={theme} isDark={isDark}>
          {searching ? t("side_menu.no_rooms_found") : t("side_menu.teams_no_rooms")}
        </EmptyLine>
      )}

      <SectionTitle
        theme={theme}
        isDark={isDark}
        testId="side-menu-teams-agents-title"
        label={t("side_menu.teams_agents")}
        open={showAgents}
        onToggle={() => setAgentsOpen(!showAgents)}
      />
      {!showAgents ? null : agentExplorer.root.length > 0 ? (
        <Explorer
          data={agentExplorer.data}
          root={agentExplorer.root}
          draggable={false}
          scope_highlight={false}
          row_height={SIDE_MENU_ROW_HEIGHT}
          row_radius={SIDE_MENU_ROW_RADIUS}
          style={LIST_STYLE}
          active_node_id={activeAgentId ? `${AGENT_NODE_PREFIX}${activeAgentId}` : null}
        />
      ) : (
        <EmptyLine theme={theme} isDark={isDark}>
          {searching ? t("side_menu.no_agents_found") : t("side_menu.teams_no_agents")}
        </EmptyLine>
      )}
      {messageResults}
    </div>
  );
}

import { useMemo } from "react";
import Button from "../../BUILTIN_COMPONENTs/input/button";
import Explorer from "../../BUILTIN_COMPONENTs/explorer/explorer";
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
const LIST_STYLE = { width: "100%", fontSize: 13, minHeight: 0 };

const SectionTitle = ({ theme, testId, label, action }) => (
  <div
    data-testid={testId}
    style={{
      display: "flex",
      alignItems: "center",
      gap: 4,
      padding: "4px 0 2px 4px",
      flexShrink: 0,
    }}
  >
    <div
      style={{
        flex: 1,
        fontSize: 11,
        fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
        textTransform: "uppercase",
        letterSpacing: "1.5px",
        color: theme?.color || "rgba(255,255,255,0.9)",
        opacity: 0.35,
        userSelect: "none",
      }}
    >
      {label}
    </div>
    {action}
  </div>
);

const EmptyLine = ({ theme, isDark, children }) => (
  <div
    style={{
      padding: "6px 8px 12px",
      fontSize: 12,
      fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
      color: theme?.color || (isDark ? "#CCC" : "#444"),
      opacity: 0.4,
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

  return (
    <div
      data-testid="side-menu-teams-pane"
      className="scrollable"
      style={{
        flex: 1,
        minHeight: 0,
        overflow: "auto",
        display: "flex",
        flexDirection: "column",
        WebkitAppRegion: "no-drag",
      }}
    >
      <SectionTitle
        theme={theme}
        testId="side-menu-teams-rooms-title"
        label={t("side_menu.teams_rooms")}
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
      {roomRoot.length > 0 ? (
        <Explorer
          data={roomData}
          root={roomRoot}
          draggable={false}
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
        testId="side-menu-teams-agents-title"
        label={t("side_menu.teams_agents")}
      />
      {agentExplorer.root.length > 0 ? (
        <Explorer
          data={agentExplorer.data}
          root={agentExplorer.root}
          draggable={false}
          style={LIST_STYLE}
          active_node_id={activeAgentId ? `${AGENT_NODE_PREFIX}${activeAgentId}` : null}
        />
      ) : (
        <EmptyLine theme={theme} isDark={isDark}>
          {searching ? t("side_menu.no_agents_found") : t("side_menu.teams_no_agents")}
        </EmptyLine>
      )}
    </div>
  );
}

import { useEffect, useMemo, useState } from "react";
import Button from "../../BUILTIN_COMPONENTs/input/button";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import Explorer from "../../BUILTIN_COMPONENTs/explorer/explorer";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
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

export const buildAgentExplorer = ({ agents = [], query = "", onOpen, onContextMenu } = {}) => {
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
      /* The row's own menu (#484): what the side menu offers for it. */
      on_context_menu: (_node, event) =>
        onContextMenu?.(
          {
            id,
            entity: "agent",
            agentId: agent.agent_id,
            label,
            roomIds: rooms.map((r) => r?.room_id).filter(Boolean),
          },
          event,
        ),
    };
    root.push(id);
  }
  return { data, root };
};

/* The Teams menus (#484), one surface like the chat list's. With no row
   (the + by Rooms, or a right-click on the pane's empty space) it offers
   what Teams can make: a room, or an agent. On an agent's row: open its
   page, rename it or change its face there, and seat it in the open room
   when it is not in it yet. Rooms keep their own menu (side_menu_rooms). */
export const buildTeamsContextMenuItems = ({
  node = null,
  roomsAvailable = true,
  activeRoom = null,
  onNewRoom,
  onAddAgent,
  onOpenAgent,
  onEditAgent,
  onAddAgentToRoom,
  t = (k) => k,
} = {}) => {
  if (node?.entity === "agent") {
    const items = [
      {
        icon: "user",
        label: t("rooms.open"),
        onClick: () => onOpenAgent?.(node),
      },
      {
        icon: "rename",
        label: t("context_menu.rename"),
        onClick: () => onEditAgent?.(node, "name"),
      },
      {
        label: t("rooms.members.change_face"),
        onClick: () => onEditAgent?.(node, "face"),
      },
    ];
    const seated = Array.isArray(node.roomIds) && node.roomIds.includes(activeRoom?.room_id);
    if (activeRoom && !seated) {
      items.push({ type: "separator" });
      items.push({
        icon: "add",
        label: t("context_menu.add_to_room", { room: activeRoom.name || "" }),
        onClick: () => onAddAgentToRoom?.(node, activeRoom),
      });
    }
    return items;
  }
  return [
    {
      icon: "chat_room",
      label: t("context_menu.new_chat_room"),
      disabled: !roomsAvailable,
      onClick: () => onNewRoom?.(),
    },
    {
      icon: "user",
      label: t("context_menu.add_agent"),
      disabled: !roomsAvailable,
      onClick: () => onAddAgent?.(),
    },
  ];
};

/* A section's list folds into its title (#484): the height eases to
   nothing and back (grid rows 0fr <-> 1fr, so no measuring), the rows fade
   with it, and the folded list leaves the DOM once it is out of sight. It
   only clips while it moves, so a still list never cuts its rows' hover
   wash. Reduced motion: it just shows or goes. */
const FOLD_MS = 240;
const FOLD_EASE = "cubic-bezier(0.32,1,0.32,1)";

const Fold = ({ open, testId, children }) => {
  const reducedMotion = useReducedMotion();
  const [mounted, setMounted] = useState(open);
  const [expanded, setExpanded] = useState(open);
  const [settled, setSettled] = useState(open);

  useEffect(() => {
    if (open) {
      setMounted(true);
      if (reducedMotion) {
        setExpanded(true);
        setSettled(true);
        return undefined;
      }
      /* Two frames: the folded list paints once at 0fr before it eases open. */
      let second = 0;
      const first = requestAnimationFrame(() => {
        second = requestAnimationFrame(() => setExpanded(true));
      });
      const timer = setTimeout(() => setSettled(true), FOLD_MS + 34);
      return () => {
        cancelAnimationFrame(first);
        cancelAnimationFrame(second);
        clearTimeout(timer);
      };
    }
    setExpanded(false);
    setSettled(false);
    if (reducedMotion) {
      setMounted(false);
      return undefined;
    }
    const timer = setTimeout(() => setMounted(false), FOLD_MS);
    return () => clearTimeout(timer);
  }, [open, reducedMotion]);

  if (!mounted) return null;
  return (
    <div
      data-testid={testId}
      data-open={open ? "true" : "false"}
      aria-hidden={open ? undefined : true}
      inert={open ? undefined : true}
      style={{
        display: "grid",
        gridTemplateRows: expanded ? "1fr" : "0fr",
        opacity: expanded ? 1 : 0,
        transition: reducedMotion
          ? "none"
          : `grid-template-rows ${FOLD_MS}ms ${FOLD_EASE}, opacity ${FOLD_MS}ms ease`,
        flexShrink: 0,
      }}
    >
      <div style={{ minHeight: 0, overflow: expanded && settled ? "visible" : "hidden" }}>
        {children}
      </div>
    </div>
  );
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
    /* A title has no menu of its own, and does not take the pane's. */
    onContextMenu={(event) => {
      event.preventDefault();
      event.stopPropagation();
    }}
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
  /* The + by Rooms: opens the Teams menu (new room, add agent) under it. */
  onNewMenu,
  /* A right-click on an agent's row. */
  onAgentContextMenu,
  /* Messages that match the search (#592), under rooms and agents. */
  messageResults = null,
}) {
  const agentExplorer = useMemo(
    () =>
      buildAgentExplorer({
        agents,
        query,
        onOpen: openAgent,
        onContextMenu: onAgentContextMenu,
      }),
    [agents, query, onAgentContextMenu],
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
              ariaLabel={t("side_menu.new")}
              style={HEADER_ICON_BUTTON}
              onClick={onNewMenu}
            />
          ) : null
        }
      />
      <Fold open={showRooms} testId="side-menu-teams-rooms-list">
      {roomRoot.length > 0 ? (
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
      </Fold>

      <SectionTitle
        theme={theme}
        isDark={isDark}
        testId="side-menu-teams-agents-title"
        label={t("side_menu.teams_agents")}
        open={showAgents}
        onToggle={() => setAgentsOpen(!showAgents)}
      />
      <Fold open={showAgents} testId="side-menu-teams-agents-list">
      {agentExplorer.root.length > 0 ? (
        <Explorer
          data={agentExplorer.data}
          root={agentExplorer.root}
          draggable={false}
          scope_highlight={false}
          row_height={SIDE_MENU_ROW_HEIGHT}
          row_radius={SIDE_MENU_ROW_RADIUS}
          style={LIST_STYLE}
          active_node_id={activeAgentId ? `${AGENT_NODE_PREFIX}${activeAgentId}` : null}
          context_menu_node_id={contextMenuNodeId}
        />
      ) : (
        <EmptyLine theme={theme} isDark={isDark}>
          {searching ? t("side_menu.no_agents_found") : t("side_menu.teams_no_agents")}
        </EmptyLine>
      )}
      </Fold>
      {messageResults}
    </div>
  );
}

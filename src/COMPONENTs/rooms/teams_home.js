import { useContext, useState } from "react";
import { ConfigContext } from "../../CONTAINERs/config/context";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { formatRelativeAgeShort } from "../../SERVICEs/chat_storage/chat_storage_sanitize";
import { storeSecondary } from "../toolkit/components/store_detail_header";
import { storeBlue } from "../toolkit/components/store_pill";
import {
  STORE_PAGE_MAX_WIDTH,
  StoreLargeTitle,
  StoreShelfHeader,
  StoreTextAction,
} from "../toolkit/components/store_layout";
import { DETAIL_RADIUS } from "../agents/pages/recipes_page/canvas_chrome";
import { PILL, RoomAvatar, agentReach, isListening, platformLabel } from "./room_atoms";

/* Teams' home (#484): what Teams shows with rooms or agents and nothing
   open, in the Apple language of the store and the Agent Builder home.

   Laid out the way Apple's Home app lays out a house: a large title, then
   the rooms as tiles and the agents as accessory tiles. A tile that is "on"
   (an agent listening right now) is lit, a solid card that stands off the
   page; one that is not sits back as a quiet translucent tile, so who can
   answer reads at a glance before any word is read. Rooms lead with their
   members' faces and an unread capsule, the way Messages pins a chat.

   Making things stays one click away on each shelf (the App Store's blue
   shelf action), not as big cards: this page is for someone who already
   has a team. A tile only opens; renaming, faces and the rest stay on the
   side menu's menus and the agent's own page. */

const RELATIVE_REFRESH_MS = 60 * 1000;

/* Tile fills. "Lit" is a solid card; "rest" a translucent step off the
   page, as Home draws an accessory that is off. Both stay inside the shared
   DETAIL_RADIUS tier the store and Agent Builder cards use. */
const tileFill = (isDark, lit) =>
  lit
    ? isDark
      ? "rgba(255,255,255,0.16)"
      : "#ffffff"
    : isDark
      ? "rgba(255,255,255,0.045)"
      : "rgba(120,120,128,0.09)";
const tileHover = (isDark, lit) =>
  lit
    ? isDark
      ? "rgba(255,255,255,0.2)"
      : "rgba(255,255,255,0.72)"
    : isDark
      ? "rgba(255,255,255,0.085)"
      : "rgba(120,120,128,0.14)";
const tileShadow = (isDark, lit) =>
  lit && !isDark
    ? "0 0 0 1px rgba(0,0,0,0.05), 0 1px 2px rgba(0,0,0,0.05), 0 6px 18px rgba(0,0,0,0.05)"
    : isDark
      ? "inset 0 0 0 1px rgba(255,255,255,0.06)"
      : "none";

/* An agent account as the face its rows draw: reachable when any of its
   seats is, the reading the side menu and its page make. */
export const agentFace = (agent) => {
  const rooms = Array.isArray(agent?.rooms) ? agent.rooms : [];
  const seat =
    rooms.find((r) => r?.presence === "online") ||
    rooms.find((r) => r?.presence === "idle") ||
    rooms[0] ||
    null;
  return {
    kind: "agent",
    member_id: agent?.agent_id,
    avatar: agent?.avatar,
    display_name: String(agent?.display_name || ""),
    presence: seat?.presence,
    last_seen_at: seat?.last_seen_at ?? null,
  };
};

/* A pressable tile: the whole tile opens, hover lifts its fill a step. */
const Tile = ({ testId, lit = false, isDark, onOpen, style, children }) => {
  const [hover, setHover] = useState(false);
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={testId}
      data-lit={lit ? "true" : "false"}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen?.();
        }
      }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        minWidth: 0,
        boxSizing: "border-box",
        borderRadius: DETAIL_RADIUS,
        background: hover ? tileHover(isDark, lit) : tileFill(isDark, lit),
        boxShadow: tileShadow(isDark, lit),
        cursor: "pointer",
        outline: "none",
        transition: "background 0.15s ease",
        ...style,
      }}
    >
      {children}
    </div>
  );
};

const oneLine = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };

/* Up to three faces, side by side and slightly apart, as Messages draws a
   group: no ring to cut, so it reads on a lit or a resting tile alike. */
const FaceRow = ({ members }) => (
  <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
    {members.slice(0, 3).map((member) => (
      <RoomAvatar key={member.member_id} member={member} size={30} />
    ))}
    {members.length > 3 && (
      <span style={{ fontSize: 12, fontWeight: 600, opacity: 0.55, paddingLeft: 2 }}>
        +{members.length - 3}
      </span>
    )}
  </div>
);

/* The unread count as Mail and Messages show it: a blue capsule; a room
   marked unread by hand with nothing new shows the plain dot. */
const UnreadBadge = ({ count, marked, isDark }) => {
  if (!(count > 0) && !marked) return null;
  const blue = storeBlue(isDark);
  if (!(count > 0)) {
    return (
      <span
        data-testid="teams-home-room-unread"
        aria-hidden="true"
        style={{ width: 10, height: 10, borderRadius: PILL, background: blue, flexShrink: 0 }}
      />
    );
  }
  return (
    <span
      data-testid="teams-home-room-unread"
      style={{
        minWidth: 20,
        height: 20,
        padding: "0 6px",
        boxSizing: "border-box",
        borderRadius: PILL,
        background: blue,
        color: "#fff",
        fontSize: 12,
        fontWeight: 700,
        lineHeight: "20px",
        textAlign: "center",
        flexShrink: 0,
      }}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
};

/* A room with only its owner: the room glyph in a quiet circle, the size
   of a face, so the tile keeps its shape. */
const EmptyRoomMark = ({ isDark }) => (
  <div
    aria-hidden="true"
    style={{
      width: 30,
      height: 30,
      borderRadius: PILL,
      background: isDark ? "rgba(255,255,255,0.08)" : "rgba(120,120,128,0.14)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
    }}
  >
    <Icon src="chat_room" color={storeSecondary(isDark)} style={{ width: 16, height: 16 }} />
  </div>
);

const RoomTile = ({ room, members, marked, now, isDark, t, onOpen }) => {
  /* The members it shows: everyone but the owner. A room with nobody else
     in it yet shows the room's own mark, not the owner's initial. */
  const others = members.filter((m) => m.role !== "owner");
  const names = others.map((m) => m.display_name).filter(Boolean).join(", ");
  const listening = others.some((m) => isListening(agentReach(m)));
  const age = formatRelativeAgeShort(room.updated_at, now);
  return (
    <Tile
      testId={`teams-home-room-${room.room_id}`}
      lit={listening}
      isDark={isDark}
      onOpen={() => onOpen?.(room.room_id)}
      style={{ padding: "16px 16px 14px", display: "flex", flexDirection: "column", gap: 14 }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", gap: 8, minHeight: 32 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          {others.length > 0 ? <FaceRow members={others} /> : <EmptyRoomMark isDark={isDark} />}
        </div>
        <UnreadBadge count={room.unread_count} marked={marked} isDark={isDark} />
      </div>
      <div style={{ minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 600, letterSpacing: -0.1, ...oneLine }}>
            {room.name || t("rooms.default_name")}
          </span>
          {age && <span style={{ fontSize: 12.5, color: storeSecondary(isDark), flexShrink: 0 }}>{age}</span>}
        </div>
        <div style={{ fontSize: 13, color: storeSecondary(isDark), marginTop: 2, ...oneLine }}>
          {names || t("teams.home.only_you")}
        </div>
      </div>
    </Tile>
  );
};

const AgentTile = ({ agent, isDark, t, onOpen }) => {
  const face = agentFace(agent);
  const reach = agentReach(face);
  const lit = isListening(reach);
  const status = [platformLabel(agent.platform), t(`teams.home.status.${reach}`)].filter(Boolean).join(" · ");
  return (
    <Tile
      testId={`teams-home-agent-${agent.agent_id}`}
      lit={lit}
      isDark={isDark}
      onOpen={() => onOpen?.(agent.agent_id)}
      style={{ padding: "12px 14px", display: "flex", alignItems: "center", gap: 12 }}
    >
      <RoomAvatar member={face} size={36} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 14.5, fontWeight: 600, ...oneLine }}>{face.display_name}</div>
        <div style={{ fontSize: 12.5, color: storeSecondary(isDark), marginTop: 1, ...oneLine }}>{status}</div>
      </div>
    </Tile>
  );
};

const Grid = ({ testId, min, gap = 12, children }) => (
  <div
    data-testid={testId}
    style={{
      display: "grid",
      gridTemplateColumns: `repeat(auto-fill, minmax(${min}px, 1fr))`,
      gap,
      marginTop: 10,
    }}
  >
    {children}
  </div>
);

/* A shelf with nothing on it yet: one quiet line, the shelf's action above
   it does the rest. */
const EmptyShelf = ({ isDark, children }) => (
  <div style={{ fontSize: 14, color: storeSecondary(isDark), padding: "6px 0 2px" }}>{children}</div>
);

export default function TeamsHome({
  rooms = [],
  memberPreviews = {},
  markedUnread = {},
  agents = [],
  onOpenRoom,
  onOpenAgent,
  onNewRoom,
  onAddAgent,
}) {
  const { onThemeMode, theme } = useContext(ConfigContext) || {};
  const isDark = onThemeMode === "dark_mode";
  const { t } = useTranslation();
  /* Read once a render; the store re-renders on any room activity, and
     a minute's drift on "3h" is not worth a timer. */
  const now = Math.floor(Date.now() / RELATIVE_REFRESH_MS) * RELATIVE_REFRESH_MS;
  const liveAgents = (Array.isArray(agents) ? agents : []).filter(
    (agent) => agent && typeof agent.agent_id === "string",
  );
  /* Listening agents first, the lit tiles together, then by name. */
  const sortedAgents = [...liveAgents].sort(
    (a, b) =>
      Number(isListening(agentReach(agentFace(b)))) - Number(isListening(agentReach(agentFace(a)))) ||
      String(a.display_name || "").localeCompare(String(b.display_name || "")),
  );

  return (
    <div
      data-testid="teams-home"
      style={{
        maxWidth: STORE_PAGE_MAX_WIDTH,
        margin: "0 auto",
        padding: "40px 44px 56px",
        boxSizing: "border-box",
        fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
        color: "var(--pupu-text)",
        userSelect: "none",
      }}
    >
      {/* The page is named Chat Rooms, so its first shelf needs no header
         of its own: New Chat Room sits at the title's right instead. */}
      <StoreLargeTitle
        isDark={isDark}
        subtitle={t("teams.home.subtitle")}
        trailing={<StoreTextAction label={t("context_menu.new_chat_room")} onAction={onNewRoom} isDark={isDark} style={{ marginBottom: 2 }} />}
      >
        {t("side_menu.teams")}
      </StoreLargeTitle>

      <div data-testid="teams-home-rooms">
        {rooms.length === 0 ? (
          <EmptyShelf isDark={isDark}>{t("teams.home.no_rooms")}</EmptyShelf>
        ) : (
          <Grid min={228} gap={14}>
            {rooms.map((room) => (
              <RoomTile
                key={room.room_id}
                room={room}
                members={memberPreviews[room.room_id] || []}
                marked={Boolean(markedUnread[room.room_id])}
                now={now}
                isDark={isDark}
                t={t}
                onOpen={onOpenRoom}
              />
            ))}
          </Grid>
        )}
      </div>

      <div data-testid="teams-home-agents">
        <StoreShelfHeader
          title={t("side_menu.teams_agents")}
          actionLabel={t("context_menu.add_agent")}
          onAction={onAddAgent}
          isDark={isDark}
        />
        {sortedAgents.length === 0 ? (
          <EmptyShelf isDark={isDark}>{t("teams.home.no_agents")}</EmptyShelf>
        ) : (
          <Grid min={210}>
            {sortedAgents.map((agent) => (
              <AgentTile key={agent.agent_id} agent={agent} isDark={isDark} t={t} onOpen={onOpenAgent} />
            ))}
          </Grid>
        )}
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import Tooltip from "../../BUILTIN_COMPONENTs/tooltip/tooltip";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { CONTROL_RADIUS } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { renderFluentEmoji } from "../emoji/fluent_emoji";
import { NODE_ICON_RADIUS } from "../agents/pages/recipes_page/nodes/node_metrics";
import { PILL, RoomAvatar, useRoomPalette } from "./room_atoms";

/* Reactions and typing in a chat room (#556). Agents react often (👀 on a
   message they saw, 👍/👎 for yes or no), so the chip row stays one line of
   small chips: the emoji, drawn as Fluent like the messages, and a count.
   Who reacted is in the chip's hint. Radii are the shared tiers: chips are
   tags (CONTROL_RADIUS), the typing bubble is a message bubble. */

const HINT_TRIGGER = ["hover", "focus"];

/* "You", then the others by name, in the order they reacted. */
export const reactorNames = ({ memberIds, ownerId, membersById, you }) =>
  memberIds.map((id) =>
    id === ownerId ? you : membersById[id]?.display_name || "?",
  );

export const ReactionChips = ({
  reactions,
  ownerId,
  membersById,
  onToggle,
  align = "start",
  trailing = null,
}) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  if (!reactions?.length) return null;
  return (
    <div
      data-testid="room-reactions"
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 4,
        marginTop: 5,
        /* Under your own (right-hand) message the row is the mirror of an
           agent's: the first emoji at the right edge, later ones to its
           left, and the add action after them, at the left. */
        flexDirection: align === "end" ? "row-reverse" : "row",
      }}
    >
      {reactions.map(({ emoji, memberIds }) => {
        const mine = Boolean(ownerId) && memberIds.includes(ownerId);
        const names = reactorNames({
          memberIds,
          ownerId,
          membersById,
          you: t("rooms.reactions.you"),
        });
        return (
          <Tooltip
            key={emoji}
            label={names.join(", ")}
            position="top"
            trigger={HINT_TRIGGER}
            close_delay={0}
            focus_visible_only
            style={{ whiteSpace: "nowrap" }}
            wrapper_style={{ display: "inline-flex" }}
          >
            <button
              type="button"
              data-testid="room-reaction"
              data-emoji={emoji}
              data-mine={mine ? "true" : "false"}
              aria-pressed={mine}
              aria-label={`${emoji} ${memberIds.length} · ${names.join(", ")}`}
              onClick={() => onToggle?.(emoji, !mine)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                height: 22,
                boxSizing: "border-box",
                padding: "0 7px",
                borderRadius: CONTROL_RADIUS,
                border: `1px solid ${mine ? c.accent : "transparent"}`,
                background: mine ? c.mention : c.bubble,
                color: mine ? c.accent : c.muted,
                fontFamily: c.font,
                fontSize: 12,
                lineHeight: 1,
                cursor: "pointer",
              }}
            >
              <span aria-hidden="true" style={{ fontSize: 14, lineHeight: 1 }}>
                {renderFluentEmoji(emoji, "rx")}
              </span>
              <span aria-hidden="true">{memberIds.length}</span>
            </button>
          </Tooltip>
        );
      })}
      {trailing}
    </div>
  );
};

/* The hover action under a message that opens the picker: a chip the
   size of a reaction, after the chips when there are some. It marks itself
   as the picker's toggle, so pressing it again closes rather than reopens. */
export const ReactionAddButton = ({ visible, open, onOpen }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const shown = visible || open;
  return (
    <button
      type="button"
      data-testid="room-reaction-add"
      data-emoji-toggle="true"
      aria-label={t("rooms.reactions.add")}
      title={t("rooms.reactions.add")}
      aria-expanded={open}
      onClick={(e) => onOpen?.(e.currentTarget.getBoundingClientRect())}
      tabIndex={shown ? 0 : -1}
      style={{
        height: 22,
        flexShrink: 0,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        boxSizing: "border-box",
        padding: "0 7px",
        borderRadius: CONTROL_RADIUS,
        border: `1px solid ${c.border}`,
        background: c.card,
        color: open ? c.text : c.muted,
        cursor: "pointer",
        opacity: shown ? 1 : 0,
        transform: shown ? "none" : "translateY(-2px)",
        pointerEvents: shown ? "auto" : "none",
        transition: "opacity 120ms ease, transform 120ms ease",
      }}
    >
      <Icon
        src="emoji_sticker"
        style={{ width: 14, height: 14 }}
        color={open ? c.text : c.muted}
      />
    </button>
  );
};

/* Hover state for a row, kept while its picker is open. */
export const useRowHover = () => {
  const [hover, setHover] = useState(false);
  return {
    hover,
    rowProps: {
      onMouseEnter: () => setHover(true),
      onMouseLeave: () => setHover(false),
      onFocus: () => setHover(true),
      onBlur: (e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setHover(false);
      },
    },
  };
};

const TYPING_KEYFRAMES = `
@keyframes pupu-room-typing-dot {
  0%, 60%, 100% { transform: translateY(0); opacity: 0.4; }
  30% { transform: translateY(-4px); opacity: 1; }
}
@keyframes pupu-room-typing-in {
  from { opacity: 0; transform: translateY(8px) scale(0.92); }
  to { opacity: 1; transform: none; }
}`;

/* How long the row takes to leave once nobody is writing any more. */
export const TYPING_EXIT_MS = 180;

/* Who is writing a reply right now, at the foot of the transcript, as
   Teams shows it: the writer's avatar and three dots in a wave (no
   bubble behind them), with "… is typing" beside it. It rises in when someone starts and
   fades out when they stop or their reply lands. With several writers,
   their avatars overlap. */
export const TypingIndicator = ({ memberIds = [], ownerId, membersById }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const reducedMotion = useReducedMotion();
  const live = memberIds
    .filter((id) => id !== ownerId)
    .map((id) => membersById[id])
    .filter(Boolean);
  const liveKey = live.map((m) => m.member_id).join(",");
  const liveRef = useRef(live);
  liveRef.current = live;
  /* The last writers stay on screen while the row fades out. */
  const [lingering, setLingering] = useState([]);
  useEffect(() => {
    if (liveKey) {
      setLingering(liveRef.current);
      return undefined;
    }
    const timer = setTimeout(
      () => setLingering([]),
      reducedMotion ? 0 : TYPING_EXIT_MS,
    );
    return () => clearTimeout(timer);
  }, [liveKey, reducedMotion]);
  const leaving = !live.length;
  const writers = leaving ? lingering : live;
  if (!writers.length || (leaving && reducedMotion)) return null;
  const names = writers.map((m) => m.display_name);
  const label =
    writers.length === 1
      ? t("rooms.typing.one", { name: names[0] })
      : t("rooms.typing.many", { names: names.join(", ") });
  const shown = writers.slice(0, 3);
  return (
    <>
      {/* Beside the row, not in it, so its text stays the row's own. */}
      {!reducedMotion && <style>{TYPING_KEYFRAMES}</style>}
      <div
        data-testid="room-typing"
        data-leaving={leaving ? "true" : undefined}
        role="status"
        aria-live="polite"
        aria-label={leaving ? undefined : label}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          maxWidth: "86%",
          transformOrigin: "left bottom",
          animation:
            reducedMotion || leaving
              ? "none"
              : "pupu-room-typing-in 220ms cubic-bezier(0.2, 0.8, 0.2, 1)",
          opacity: leaving ? 0 : 1,
          transform: leaving ? "translateY(4px)" : "none",
          transition: reducedMotion
            ? "none"
            : `opacity ${TYPING_EXIT_MS}ms ease, transform ${TYPING_EXIT_MS}ms ease`,
        }}
      >
        <div
          aria-hidden="true"
          style={{
            width: 30,
            flexShrink: 0,
            display: "flex",
            justifyContent: "center",
          }}
        >
          {shown.length === 1 ? (
            <RoomAvatar member={shown[0]} size={30} dot={false} />
          ) : (
            <span style={{ display: "flex" }}>
              {shown.map((m, i) => (
                <span
                  key={m.member_id}
                  style={{
                    marginLeft: i ? -10 : 0,
                    display: "flex",
                    // Overlapping faces: the left one lies on top, cut out
                    // of the one behind it by a ring.
                    position: "relative",
                    zIndex: shown.length - i,
                    borderRadius: NODE_ICON_RADIUS,
                    boxShadow: i < shown.length - 1 ? `0 0 0 2px ${c.ring}` : "none",
                  }}
                >
                  <RoomAvatar member={m} size={20} dot={false} />
                </span>
              ))}
            </span>
          )}
        </div>
        <div
          aria-hidden="true"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 5,
            height: 30,
          }}
        >
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              data-testid="room-typing-dot"
              style={{
                width: 7,
                height: 7,
                borderRadius: PILL,
                background: c.muted,
                opacity: reducedMotion ? 0.7 : undefined,
                animation: reducedMotion
                  ? "none"
                  : "pupu-room-typing-dot 0.9s ease-in-out infinite",
                animationDelay: `${i * 0.12}s`,
              }}
            />
          ))}
        </div>
        <span
          aria-hidden="true"
          style={{
            fontSize: 12,
            color: c.muted,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {label}
        </span>
      </div>
    </>
  );
};

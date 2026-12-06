import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ConfigContext } from "../../CONTAINERs/config/context";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import Button from "../../BUILTIN_COMPONENTs/input/button";
import ChatInput from "../chat-input/chat_input";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import { TOP_BAR_HEIGHT } from "../../BUILTIN_COMPONENTs/electron/title_bar";
import usePresentationPlatform from "../../BUILTIN_COMPONENTs/mini_react/use_presentation_platform";
import useWindowFullscreen from "../../BUILTIN_COMPONENTs/mini_react/use_window_fullscreen";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { CONTROL_RADIUS, statusColor } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { DETAIL_RADIUS } from "../agents/pages/recipes_page/canvas_chrome";
import { SIDE_MENU_WIDTH, sideMenuWidthCss } from "../../SERVICEs/side_menu_width";
import {
  PILL,
  RoomAvatar,
  agentReach,
  isListening,
  RoomRichText,
  RoomTag,
  platformLabel,
  useRoomPalette,
} from "./room_atoms";
import {
  NO_TAKER_MS,
  buildTranscript,
  isClaimableItem,
  mentionsInText,
} from "./room_transcript";
import { keepEqual, useRoomFeed } from "./use_room_feed";
import { useRoomWindow } from "./use_room_window";
import { newClientMessageId, roomsClient } from "../../SERVICEs/rooms_store";
import RoomMembersPopover from "./room_members_popover";
import ArcSpinner from "../../BUILTIN_COMPONENTs/spinner/arc_spinner";
import { NODE_ICON_RADIUS } from "../agents/pages/recipes_page/nodes/node_metrics";
import { useSendMorph } from "../chat-messages/send_morph/use_send_morph";
import EmojiPickerPanel from "../emoji/emoji_picker";
import { ReactionAddButton, ReactionChips, TypingIndicator, useRowHover } from "./room_reactions";

/* A chat room (#556), layout A "conversation": the owner's messages on the
   right, everyone else's on the left with avatar, name and platform; who is
   here in the app's top bar; a text-only composer that mentions members with
   "@". Version 1 is text only: no files, no edits, no wake-up. */

const COLUMN_WIDTH = 720;
const REACT_ERROR_MS = 4000;
const REACT_ERRORS = {
  too_many_reactions: "rooms.reactions.too_many",
  invalid_emoji: "rooms.reactions.invalid",
};
const TEXT_LIMIT_BYTES = 32 * 1024;

/* One formatter for every row: toLocaleTimeString builds a new one per
   call, which a few hundred rows feel on each draw. */
let timeFormat = null;
const formatTime = (ms) => {
  if (!Number.isFinite(ms)) return "";
  try {
    if (!timeFormat) timeFormat = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" });
    return timeFormat.format(new Date(ms));
  } catch {
    return "";
  }
};

/* Rows the window cannot see skip layout and paint (a resize relays out
   only what shows); a row keeps the height it last had while off screen. */
const ROW_VISIBILITY = { contentVisibility: "auto", containIntrinsicSize: "auto 80px" };

const SystemLine = memo(({ item }) => {
  const c = useRoomPalette();
  return (
    <div
      data-testid="room-system-line"
      data-message-id={item.key}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        fontSize: 12,
        color: item.tone ? statusColor(item.tone, c.isDark) : c.muted,
        padding: "2px 0",
        ...ROW_VISIBILITY,
      }}
    >
      <span style={{ flex: 1, height: 1, background: c.hairline }} />
      <span style={{ textAlign: "center" }}>
        {item.text} · {formatTime(item.createdAt)}
      </span>
      <span style={{ flex: 1, height: 1, background: c.hairline }} />
    </div>
  );
});

const KindTag = ({ kind }) => {
  const { t } = useTranslation();
  if (!kind || kind === "message") return null;
  const tone = kind === "handoff" || kind === "status" ? "busy" : kind === "question" ? "wait" : null;
  return <RoomTag tone={tone}>{t(`rooms.kind.${kind}`)}</RoomTag>;
};

/* What a message row needs for its reactions, all under the message: the
   chips, and the hover action that opens the picker. With chips, the action
   follows them on their row; without, the row places it itself (`loose`).
   A send Main has not logged yet has no seq, so it cannot be reacted to. */
const useReactionSlot = ({ item, reacting, reactions, pickerOpen }) => {
  const { hover, rowProps } = useRowHover();
  const canReact = item.seq != null && Boolean(reacting);
  if (!canReact) return { rowProps, chips: null, loose: null, active: hover };
  const addButton = (
    <ReactionAddButton
      visible={hover}
      open={pickerOpen}
      onOpen={(rect) => reacting.onOpenPicker(item.seq, rect, item.isOwner ? "right" : "left")}
    />
  );
  const hasChips = Boolean(reactions?.length);
  return {
    rowProps,
    chips: hasChips ? (
      <ReactionChips
        reactions={reactions}
        ownerId={reacting.ownerId}
        membersById={reacting.membersById}
        onToggle={(emoji, on) => reacting.onReact(item.seq, emoji, on)}
        align={item.isOwner ? "end" : "start"}
        trailing={addButton}
      />
    ) : null,
    loose: hasChips ? null : addButton,
    active: hover || pickerOpen,
  };
};

/* Under an owner message agents settle by claiming (#556 BC-007): who took
   it on, or, for the latest one, that nobody has yet, with a button per
   agent to hand it over (an @ wakes even an agent that is not live). */
const ClaimLine = ({ claim, noTaker, membersById, onHandTo }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  if (claim && claim.state !== "done") {
    const name = membersById[claim.holderId]?.display_name || t("rooms.unknown_member");
    return (
      <div data-testid="room-claim" data-claim-state={claim.state} style={{ fontSize: 11, color: statusColor(claim.state === "working" ? "busy" : "good", c.isDark), marginTop: 2 }}>
        {t(`rooms.claim.${claim.state}`, { name })}
      </div>
    );
  }
  if (!noTaker) return null;
  return (
    <div
      data-testid="room-no-taker"
      data-reason={noTaker.reason}
      style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 6, fontSize: 11, color: statusColor("wait", c.isDark), marginTop: 2 }}
    >
      <span>
        {t(noTaker.reason === "offline" ? "rooms.claim.none_online" : "rooms.claim.nobody")}
        {noTaker.readers.length ? ` · ${t("rooms.claim.read_by", { names: noTaker.readers.join(t("rooms.claim.name_separator")) })}` : ""}
      </span>
      {noTaker.agents.map((agent) => (
        <Button
          key={agent.member_id}
          label={t("rooms.claim.hand_to", { name: agent.display_name })}
          onClick={() => onHandTo(agent)}
          style={{ fontSize: 11, padding: "1px 8px", borderRadius: CONTROL_RADIUS }}
        />
      ))}
    </div>
  );
};

/* A start report (kind status) is a heads-up, not the answer: smaller, two
   lines at most until opened. */
const STATUS_CLAMP_CHARS = 120;
const StatusText = ({ item }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const long = item.text.length > STATUS_CLAMP_CHARS || item.text.split("\n").length > 2;
  return (
    <div data-testid="room-status-text" style={{ fontSize: 13, lineHeight: 1.5, color: c.muted }}>
      <div
        style={{
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          ...(long && !open
            ? { display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }
            : null),
        }}
      >
        <RoomRichText text={item.text} mentionNames={item.mentionNames} quietNames={item.quietNames} />
      </div>
      {long && (
        <button
          type="button"
          data-testid="room-status-toggle"
          onClick={() => setOpen((v) => !v)}
          style={{ border: "none", background: "none", padding: 0, marginTop: 2, fontSize: 11, color: c.accent, cursor: "pointer", fontFamily: "inherit" }}
        >
          {t(open ? "rooms.status.less" : "rooms.status.more")}
        </button>
      )}
    </div>
  );
};

const OwnerMessage = memo(({ item, membersById, reacting, reactions, pickerOpen, claim, noTaker, onHandTo }) => {
  const c = useRoomPalette();
  const slot = useReactionSlot({ item, reacting, reactions, pickerOpen });
  const reducedMotion = useReducedMotion();
  /* While the send morph flies into this bubble it hides the bubble; the
     time and read line under it waits too, then fades in where the shape
     lands. Written to the node, as the morph does, so no frame shows the
     line under an empty space. */
  const bubbleRef = useRef(null);
  const footerRef = useRef(null);
  useLayoutEffect(() => {
    const bubble = bubbleRef.current;
    const footer = footerRef.current;
    if (!bubble || !footer || typeof MutationObserver === "undefined") return undefined;
    let hidden = false;
    const sync = () => {
      const next = bubble.style.visibility === "hidden";
      if (next === hidden) return;
      hidden = next;
      footer.style.transition = hidden ? "none" : "opacity 180ms ease";
      footer.style.opacity = hidden ? "0" : "";
    };
    const observer = new MutationObserver(sync);
    observer.observe(bubble, { attributes: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, []);
  return (
    <div
      data-testid="room-message-owner"
      data-message-id={item.key}
      data-pending={item.pending ? "true" : undefined}
      {...slot.rowProps}
      /* The whole line is the hover area; the bubble keeps its own width,
         whatever the time and read line under it says. */
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-end",
        marginTop: item.grouped ? -12 : 0,
        ...ROW_VISIBILITY,
      }}
    >
      <div style={{ position: "relative", maxWidth: "78%" }}>
      {/* The composer's box flies into this bubble when it is sent (#561). */}
      <div
        ref={bubbleRef}
        data-send-morph-target="true"
        style={{
          padding: "9px 15px",
          borderRadius: DETAIL_RADIUS,
          background: c.bubble,
          color: c.text,
          fontSize: 14.5,
          lineHeight: 1.55,
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
        }}
      >
        <RoomRichText text={item.text} mentionNames={item.mentionNames} quietNames={item.quietNames} />
      </div>
      </div>
      {slot.chips}
      <div
        ref={footerRef}
        style={{
          display: "flex",
          justifyContent: "flex-end",
          alignItems: "center",
          minHeight: 22,
          fontSize: 11,
          color: c.muted,
          marginTop: 2,
        }}
      >
        {/* Shown only while the line is hovered (or its picker is open):
            your own time need not sit under every bubble. Who has seen it
            is not listed here: an @ed agent reacts to the message, so the
            chips say it (a list per agent grew long with @all).
            Its space stays, so hovering moves nothing. The morph above
            fades the outer line; this inner one is the hover's. */}
        <div
          data-testid="room-owner-meta"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            opacity: slot.active ? 1 : 0,
            transition: reducedMotion ? "none" : "opacity 140ms ease",
          }}
        >
          <span>{formatTime(item.createdAt)}</span>
          {slot.loose}
        </div>
      </div>
      <ClaimLine claim={claim} noTaker={noTaker} membersById={membersById} onHandTo={(agent) => onHandTo(agent, item)} />
    </div>
  );
});

const MemberMessage = memo(({ item, reacting, reactions, pickerOpen }) => {
  const c = useRoomPalette();
  const sender = item.sender;
  const slot = useReactionSlot({ item, reacting, reactions, pickerOpen });
  return (
    <div data-testid="room-message" data-message-id={item.key} {...slot.rowProps} style={{ marginTop: item.grouped ? -12 : 0, ...ROW_VISIBILITY }}>
      <div style={{ display: "flex", gap: 10, maxWidth: "86%" }}>
      <div style={{ width: 30, flexShrink: 0 }}>
        {!item.grouped && <RoomAvatar member={sender} size={30} />}
      </div>
      <div style={{ minWidth: 0, position: "relative" }}>
        {!item.grouped && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 3, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13, fontWeight: 500, color: c.text }}>{item.senderName}</span>
            {sender?.kind === "agent" && platformLabel(sender.platform) && <RoomTag>{platformLabel(sender.platform)}</RoomTag>}
            <KindTag kind={item.kind} />
            <span style={{ fontSize: 11, color: c.muted }}>{formatTime(item.createdAt)}</span>
          </div>
        )}
        {item.kind === "status" ? (
          <StatusText item={item} />
        ) : (
          <div style={{ fontSize: 14.5, lineHeight: 1.55, color: c.text, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            <RoomRichText text={item.text} mentionNames={item.mentionNames} quietNames={item.quietNames} />
          </div>
        )}
        {slot.chips}
        {slot.loose && (
          /* A line of its own under the text, like the one under your own
             bubble: hovering it shows the add action, and its space stays,
             so hovering moves nothing. */
          <div data-testid="room-member-actions" style={{ display: "flex", alignItems: "center", minHeight: 22, marginTop: 2 }}>
            {slot.loose}
          </div>
        )}
      </div>
      </div>
    </div>
  );
});

/* The room's composer is the chat's own ChatInput, with no attach panel and
   no "/" commands: a room takes text only. "@" opens the same palette "/"
   opens in a chat, listing the members other than the owner. */
const RoomComposer = ({ members, onSend, disabled }) => {
  const { t } = useTranslation();
  const [value, setValue] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const pendingIdRef = useRef(null);
  const valueRef = useRef(value);
  valueRef.current = value;

  // "@all" always works; the menu offers it in the user's language too.
  const allWord = t("rooms.mention.all");
  const allTokens = useMemo(() => Array.from(new Set(["@all", `@${allWord}`])), [allWord]);
  const mentionItems = useMemo(() => {
    const others = members.filter((m) => m.status === "active" && m.role !== "owner");
    const everyone = others.length > 1
      ? [{
          name: `@${allWord}`,
          description: t("rooms.mention.all_hint", { count: others.length }),
          renderIcon: (size) => (
            <span
              data-testid="room-mention-all"
              style={{ width: size, height: size, display: "flex", alignItems: "center", justifyContent: "center" }}
            >
              <Icon src="at" style={{ width: size * 0.8, height: size * 0.8 }} />
            </span>
          ),
        }]
      : [];
    return [
      ...everyone,
      ...others.map((m) => ({
          name: `@${m.display_name}`,
          /* An agent says whether it will answer the @ by itself, so the
             owner knows before mentioning it that one has to be fetched.
             The short form: the menu's description column is narrow. */
          description:
            m.kind === "agent"
              ? t(`rooms.reach_short.${agentReach(m)}`)
              : t("rooms.members.kind_person"),
          renderIcon: (size) => <RoomAvatar member={m} size={size} />,
        })),
    ];
  }, [members, t, allWord]);

  const onChange = (nextValue) => {
    setValue(nextValue);
    pendingIdRef.current = null;
    setError("");
  };

  const send = async () => {
    const text = valueRef.current.trim();
    if (!text || sending || disabled) return;
    if (new TextEncoder().encode(text).length > TEXT_LIMIT_BYTES) {
      setError(t("rooms.composer.too_long"));
      return;
    }
    // One id across retries of the same draft, so a send that reached Main
    // but whose answer was lost does not post twice.
    if (!pendingIdRef.current) pendingIdRef.current = newClientMessageId();
    const clientMessageId = pendingIdRef.current;
    const draft = valueRef.current;
    setSending(true);
    setError("");
    // The message shows in the transcript at once (a pending row), so the
    // composer empties in the same frame, as a chat's does.
    setValue("");
    try {
      await onSend({ text, mentions: mentionsInText(text, members, allTokens), clientMessageId });
      if (pendingIdRef.current === clientMessageId) pendingIdRef.current = null;
    } catch (err) {
      // The row is withdrawn; the draft comes back unless a new one was
      // started meanwhile. Its id stays, so sending it again lands once.
      if (!valueRef.current) setValue(draft);
      setError(err?.message || t("rooms.composer.send_failed"));
    } finally {
      setSending(false);
    }
  };

  return (
    <div data-testid="room-composer" style={{ position: "relative" }}>
      <ChatInput
        value={value}
        onChange={onChange}
        onSend={send}
        sendDisabled={disabled || sending || !value.trim()}
        placeholder={t("rooms.composer.placeholder")}
        disclaimer={error || undefined}
        showAttachments={false}
        showCommands={false}
        mentionItems={mentionItems}
        singleLine
        reserveDisclaimerLine
        fluentEmoji
      />
    </div>
  );
};

const EmptyRoom = ({ onInvite }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  return (
    <div style={{ margin: "auto", textAlign: "center", maxWidth: 380, color: c.muted, fontSize: 13, lineHeight: 1.6 }}>
      <div style={{ width: 36, height: 36, margin: "0 auto 12px", opacity: 0.5 }}>
        <Icon src="chat_room" color={c.text} />
      </div>
      <div style={{ fontSize: 16, color: c.text, marginBottom: 6 }}>{t("rooms.empty.title")}</div>
      <div style={{ marginBottom: 14 }}>{t("rooms.empty.body")}</div>
      <Button
        prefix_icon="add"
        label={t("rooms.members.add_agent")}
        onClick={onInvite}
        style={{ margin: "0 auto", fontSize: 13, padding: "5px 12px", borderRadius: CONTROL_RADIUS }}
      />
    </div>
  );
};

/* Where the chip starts when the side menu is closed: clear of the title
   bar's side-menu button, which sits at the left edge, or after the macOS
   traffic lights (the title bar's own 90 / 14 plus its 12px margin). */
const TITLE_BAR_BUTTON_CENTER = (clearsTrafficLights) => (clearsTrafficLights ? 90 : 14) + 12;
const TITLE_BAR_BUTTON_HALF = 15;
const CHIP_GAP = 12;
/* The app's content box starts 4px in from the window (container.js). */
const CONTENT_INSET = 4;

/* The room's members in the app's top bar. A body portal at the title bar's
   own layer, after it in the DOM, so it paints over the bar's fade instead
   of being washed out by it; the side menu (one layer up) still covers it. */
/* Who can answer right now: an agent whose waiter polls (live). The owner
   is the one looking at the chip, so they are not on it. */
const isOnline = (m) => isListening(agentReach(m));
/* The chip shows five faces: the online ones first, as one group in
   colour, then the offline ones greyed, without presence dots. */
const chipOrder = (members) => [...members.filter(isOnline), ...members.filter((m) => !isOnline(m))];

const RoomMembersChip = ({
  members,
  invites = [],
  label,
  title,
  onClick,
  sideMenuOpen,
  sideMenuWidth,
  sideMenuResizing,
}) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const isDarwin = usePresentationPlatform() === "darwin";
  const isFullScreen = useWindowFullscreen();
  if (typeof document === "undefined") return null;
  const others = members.filter((m) => m.role !== "owner");
  const onlineCount = others.filter(isOnline).length;
  const closedLeft =
    TITLE_BAR_BUTTON_CENTER(isDarwin && !isFullScreen) + TITLE_BAR_BUTTON_HALF + CHIP_GAP;
  const left = sideMenuOpen
    ? `calc(${sideMenuWidthCss(sideMenuWidth)} + ${CONTENT_INSET + 16}px)`
    : `${closedLeft}px`;
  return createPortal(
    <button
      type="button"
      data-testid="room-members-button"
      aria-label={others.length ? label : t("rooms.members.add")}
      title={others.length ? title : t("rooms.members.add")}
      onClick={onClick}
      style={{
        position: "fixed",
        top: TOP_BAR_HEIGHT / 2,
        left,
        transform: "translateY(-50%)",
        zIndex: Z.APP_CHROME,
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: others.length ? "3px 8px 3px 3px" : 3,
        border: "none",
        borderRadius: PILL,
        background: "transparent",
        color: c.muted,
        fontFamily: c.font,
        fontSize: 12,
        cursor: "pointer",
        WebkitAppRegion: "no-drag",
        transition: sideMenuResizing ? "none" : "left 0.3s ease",
      }}
    >
      {others.length === 0 ? (
        /* Nobody but the owner yet: no "0 / 0", just a plus to add one. */
        <span
          data-testid="room-chip-add"
          style={{ width: 22, height: 22, display: "flex", alignItems: "center", justifyContent: "center" }}
        >
          <Icon src="add" style={{ width: 16, height: 16 }} color={c.muted} />
        </span>
      ) : (
      <>
      <span style={{ display: "flex" }} aria-hidden="true">
        {chipOrder(others).slice(0, 5).map((m, i, shown) => {
          const online = isOnline(m);
          // A small gap where the online group ends.
          const groupBreak = i > 0 && !online && isOnline(shown[i - 1]);
          /* An agent invited and not in yet: a dashed tile that turns, so
             a join shows here after the members list has closed. */
          const joining =
            agentReach(m) === "unjoined" &&
            invites.some((inv) => inv.state === "pending" && inv.member_id === m.member_id);
          return (
            <span
              key={m.member_id}
              data-testid="room-chip-avatar"
              data-online={online ? "true" : "false"}
              data-joining={joining ? "true" : undefined}
              title={agentReach(m) ? `${m.display_name} · ${t(joining ? "rooms.members.invited" : `rooms.reach.${agentReach(m)}`)}` : m.display_name}
              style={{
                marginLeft: i ? (groupBreak ? 4 : -6) : 0,
                display: "flex",
                // Overlapping faces: the left one lies on top.
                position: "relative",
                zIndex: shown.length - i,
                borderRadius: m.kind === "agent" ? NODE_ICON_RADIUS : PILL,
                boxShadow:
                  i < shown.length - 1 && !(isOnline(m) && shown[i + 1] && !isOnline(shown[i + 1]))
                    ? `0 0 0 1.5px var(--pupu-background, ${c.ring})`
                    : "none",
                filter: online || joining ? "none" : "grayscale(1)",
              }}
            >
              {joining ? (
                <span
                  style={{
                    width: 22,
                    height: 22,
                    boxSizing: "border-box",
                    borderRadius: NODE_ICON_RADIUS,
                    border: `1.5px dashed ${c.muted}`,
                    background: c.ring,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <ArcSpinner size={11} stroke_width={2} color={c.muted} />
                </span>
              ) : (
                <RoomAvatar member={m} size={22} dot={false} />
              )}
            </span>
          );
        })}
      </span>
      <span data-testid="room-chip-counts">
        <span style={{ color: statusColor("good", c.isDark) }}>{onlineCount}</span>
        {" / "}
        {others.length}
      </span>
      </>
      )}
    </button>,
    document.body,
  );
};

/* Two transcript items say the same: every field equal, lists entry by
   entry. The sender is a member object, which the feed keeps while the
   member is unchanged. */
const sameItem = (a, b) => {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => {
    const x = a[k];
    const y = b[k];
    if (x === y) return true;
    return Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((v, i) => v === y[i]);
  });
};

/* The transcript is rebuilt from the whole log when anything lands; an item
   that did not change keeps its object, so its row (memoized) is not drawn
   again. Only the new and changed rows render. */
export const useStableItems = (items) => {
  const prevRef = useRef(new Map());
  return useMemo(() => {
    const prev = prevRef.current;
    const next = items.map((item) => {
      const old = prev.get(item.key);
      return old && sameItem(old, item) ? old : item;
    });
    prevRef.current = new Map(next.map((item) => [item.key, item]));
    return next;
  }, [items]);
};

/* The members as the transcript draws them. An agent's last_seen_at moves
   on every poll it makes, but a row only asks whether it is null (has it
   ever joined); a member whose other fields and that answer are unchanged
   keeps its object, so a poll does not redraw every row it wrote. Whatever
   shows the time itself reads feed.members. */
const sameForRows = (a, b) => {
  if (a === b) return true;
  if ((a.last_seen_at == null) !== (b.last_seen_at == null)) return false;
  const { last_seen_at: _a, ...restA } = a;
  const { last_seen_at: _b, ...restB } = b;
  return JSON.stringify(restA) === JSON.stringify(restB);
};
export const useRowMembers = (members) => {
  const prevRef = useRef([]);
  return useMemo(() => {
    const prev = prevRef.current;
    const before = new Map(prev.map((m) => [m.member_id, m]));
    const merged = members.map((m) => {
      const old = before.get(m.member_id);
      return old && sameForRows(old, m) ? old : m;
    });
    const next = merged.length === prev.length && merged.every((m, i) => m === prev[i]) ? prev : merged;
    prevRef.current = next;
    return next;
  }, [members]);
};

/* { seq: value } rebuilt from the log; an entry that says the same as
   before keeps its value, for the same reason. */
const useStableBySeq = (record) => {
  const prevRef = useRef({});
  return useMemo(() => {
    const prev = prevRef.current;
    const next = {};
    for (const key of Object.keys(record)) next[key] = keepEqual(prev[key], record[key]);
    prevRef.current = next;
    return next;
  }, [record]);
};

const RoomView = ({ room, active }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const {
    onFragment,
    sideMenuWidth = SIDE_MENU_WIDTH.DEFAULT,
    sideMenuResizing = false,
  } = useContext(ConfigContext) || {};
  const feed = useRoomFeed(room?.room_id, active);
  const [membersOpen, setMembersOpen] = useState(false);
  // Kept mounted through the popover's closing animation.
  const [membersMounted, setMembersMounted] = useState(false);
  const [membersIntent, setMembersIntent] = useState(null);
  const scrollRef = useRef(null);
  const columnRef = useRef(null);
  const stickRef = useRef(true);
  /* stickRef as state, for the send morph, which only plays when the reader
     was at the bottom. */
  const [atBottom, setAtBottom] = useState(true);
  /* The composer floats over the transcript; the transcript keeps a bottom
     inset of its live height so the last message scrolls clear of it. */
  const composerRef = useRef(null);
  const [composerHeight, setComposerHeight] = useState(160);
  useEffect(() => {
    const el = composerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const next = Math.ceil(entry.contentRect.height);
        if (next > 0) setComposerHeight(next);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [room?.room_id]);

  const rowMembers = useRowMembers(feed.members);
  const membersById = useMemo(
    () => Object.fromEntries(rowMembers.map((m) => [m.member_id, m])),
    [rowMembers],
  );
  const items = useStableItems(
    useMemo(
      () => buildTranscript({ events: feed.events, pending: feed.pending, members: rowMembers, t }),
      [feed.events, feed.pending, rowMembers, t],
    ),
  );
  const reactionsBySeq = useStableBySeq(feed.reactions);
  const claimsBySeq = useStableBySeq(feed.claims.claims);
  const activeMembers = feed.members.filter((m) => m.status === "active");
  const agents = activeMembers.filter((m) => m.kind === "agent");
  const agentsOnline = agents.filter((m) => m.presence === "online" || m.presence === "idle").length;
  const hasMessages = items.some((i) => i.type === "message");

  /* The latest owner message, if agents settle it by claiming and nobody
     has taken it on or answered it: flagged at once when no agent is live,
     otherwise once NO_TAKER_MS has passed. Older ones are history. */
  const lastOwner = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (items[i].type === "message" && items[i].isOwner) return items[i];
    }
    return null;
  }, [items]);
  const openClaimable =
    lastOwner &&
    lastOwner.seq != null &&
    agents.length > 0 &&
    isClaimableItem(lastOwner, feed.members) &&
    !feed.claims.claims[lastOwner.seq] &&
    !feed.claims.answered[lastOwner.seq]
      ? lastOwner
      : null;
  const [noTakerDue, setNoTakerDue] = useState(null);
  useEffect(() => {
    if (!openClaimable) return undefined;
    const wait = openClaimable.createdAt + NO_TAKER_MS - Date.now();
    if (wait <= 0) {
      setNoTakerDue(openClaimable.seq);
      return undefined;
    }
    const timer = setTimeout(() => setNoTakerDue(openClaimable.seq), wait);
    return () => clearTimeout(timer);
  }, [openClaimable]);
  const noTaker = useMemo(() => {
    if (!openClaimable) return null;
    const live = agents.filter((m) => isListening(agentReach(m)));
    const reason = live.length === 0 ? "offline" : noTakerDue === openClaimable.seq ? "nobody" : null;
    if (!reason) return null;
    return {
      seq: openClaimable.seq,
      reason,
      agents,
      readers: agents
        .filter((m) => (feed.readCursors[m.member_id] || 0) >= openClaimable.seq)
        .map((m) => m.display_name),
    };
  }, [openClaimable, agents, noTakerDue, feed.readCursors]);

  /* Only a window of rows is mounted, as in a chat: a long room is as
     light as a short one. */
  const roomWindow = useRoomWindow({ items, scrollRef, stickRef, resetKey: room?.room_id });
  const shownItems = useMemo(
    () => items.slice(roomWindow.start, roomWindow.end),
    [items, roomWindow.start, roomWindow.end],
  );

  /* Follow new messages while the reader is at the bottom; leave them be
     when they have scrolled up to read. */
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
    // Reactions and the typing row grow the foot of the list too, and the
    // window letting go of rows above the view shrinks its head.
  }, [items.length, feed.events.length, feed.typing.length, composerHeight, roomWindow.start, roomWindow.end]);
  /* A resize rewraps every message: the list grows or shrinks under a
     reader who was at the bottom, and stays there with them. */
  useEffect(() => {
    const el = scrollRef.current;
    const column = columnRef.current;
    if (!el || !column || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(() => {
      if (stickRef.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    ro.observe(column);
    return () => ro.disconnect();
  }, [room?.room_id]);

  /* #561's send morph, as a chat plays it: the composer's box becomes the
     owner's new bubble while the transcript glides up. Called after the
     bottom-follow above, so the morph measures the list where it lands. */
  const morphMessages = useMemo(
    () =>
      items.map((item) => ({
        id: item.key,
        role: item.type === "message" ? (item.isOwner ? "user" : "assistant") : "system",
        content: item.text,
      })),
    [items],
  );
  useSendMorph({
    chatId: room?.room_id,
    messages: morphMessages,
    isAtBottom: atBottom,
    messagesRef: scrollRef,
    columnRef,
    enabled: Boolean(active),
    cloneBubbleContent: true,
  });

  useEffect(() => {
    stickRef.current = true;
    setAtBottom(true);
    setMembersOpen(false);
    setMembersMounted(false);
  }, [room?.room_id]);

  /* Agents reach a room only through the Agent Bridge, so a room that is
     open keeps it running; there is no switch for it. */
  useEffect(() => {
    if (!active || !room?.room_id) return;
    roomsClient.ensureBridge().catch(() => {});
  }, [active, room?.room_id]);

  const viewSizeRef = useRef(null);
  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    /* A scroll that comes with a new view size is the browser keeping its
       place through a resize, not the reader leaving the bottom. */
    const size = `${el.clientWidth}x${el.clientHeight}`;
    const resized = viewSizeRef.current !== null && viewSizeRef.current !== size;
    viewSizeRef.current = size;
    if (resized && stickRef.current) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    // Only the latest rows count as the bottom: the end of a window that
    // stops short of them is history.
    stickRef.current = roomWindow.follows && el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    setAtBottom(stickRef.current);
    roomWindow.update();
    roomWindow.settle();
    // The picker is pinned to where its bubble was; scrolling leaves it.
    setPicker((prev) => (prev?.open ? { ...prev, open: false } : prev));
  }, [roomWindow]);

  const openMembers = (intent = null) => {
    setMembersIntent(intent);
    setMembersMounted(true);
    setMembersOpen(true);
  };
  const closeMembers = useCallback(() => setMembersOpen(false), []);
  const membersExited = useCallback(() => setMembersMounted(false), []);

  const onSend = async (draft) => {
    stickRef.current = true;
    roomWindow.toLatest();
    await feed.send(draft);
  };

  /* Hands an owner message nobody took to one agent: an @ that replies to
     it and quotes it, so even an agent woken only by @s knows the ask. */
  const handToRef = useRef(null);
  handToRef.current = async (agent, item) => {
    stickRef.current = true;
    roomWindow.toLatest();
    const quote = item.text.length > 80 ? `${item.text.slice(0, 80)}…` : item.text;
    try {
      await feed.send({
        text: t("rooms.claim.hand_text", { name: agent.display_name, quote }),
        mentions: [agent.member_id],
        replyTo: item.seq,
      });
    } catch (error) {
      setReactError(error?.message || t("rooms.composer.send_failed"));
    }
  };
  // One function for every row, so a memoized row is not drawn again for it.
  const onHandTo = useCallback((agent, item) => handToRef.current(agent, item), []);

  /* Reactions: one picker for the room, opened from a bubble's hover
     action; a refused reaction says why above the composer for a moment. */
  const ownerId = useMemo(
    () => feed.members.find((m) => m.role === "owner")?.member_id || null,
    [feed.members],
  );
  const [picker, setPicker] = useState(null);
  const [reactError, setReactError] = useState("");
  useEffect(() => {
    if (!reactError) return undefined;
    const timer = setTimeout(() => setReactError(""), REACT_ERROR_MS);
    return () => clearTimeout(timer);
  }, [reactError]);
  useEffect(() => {
    setPicker(null);
    setReactError("");
  }, [room?.room_id]);
  const react = feed.react;
  const onReact = useCallback(
    async (seq, emoji, on) => {
      try {
        await react(seq, emoji, on);
      } catch (error) {
        const key = REACT_ERRORS[error?.code] || "rooms.reactions.failed";
        setReactError(t(key));
      }
    },
    [react, t],
  );
  /* What every row shares for reactions. A row's own chips and whether its
     picker is open come as its own props, so a reaction or the picker
     redraws only the rows it touches. */
  const onOpenPicker = useCallback(
    (seq, rect, align) =>
      setPicker((prev) =>
        prev?.open && prev.seq === seq ? { ...prev, open: false } : { seq, rect, align, open: true },
      ),
    [],
  );
  const reacting = useMemo(
    () => (ownerId ? { ownerId, membersById, onReact, onOpenPicker } : null),
    [ownerId, membersById, onReact, onOpenPicker],
  );
  const pickerSeq = picker?.open ? picker.seq : null;
  const closePicker = useCallback(() => setPicker((prev) => (prev ? { ...prev, open: false } : prev)), []);
  const pickerExited = useCallback(() => setPicker((prev) => (prev && !prev.open ? null : prev)), []);

  if (!room) return null;

  const agentsLabel = t("rooms.header.summary", { members: activeMembers.length, online: agentsOnline });

  return (
    <div
      data-testid="room-view"
      data-room-id={room.room_id}
      style={{
        position: "absolute",
        top: 0,
        left: onFragment === "side_menu" ? sideMenuWidthCss(sideMenuWidth) : 0,
        right: 0,
        bottom: 0,
        overflow: "hidden",
        fontFamily: c.font,
        color: c.text,
        transition: sideMenuResizing ? "none" : "left 0.3s ease",
      }}
    >
      {/* No header bar: like a chat, the transcript runs the full height.
          Who is here sits in the app's top bar, at the left of the room's
          side, above the bar's fade rather than under it. */}
      {active && (
        <RoomMembersChip
          members={activeMembers}
          label={`${t("rooms.header.members")} · ${agentsLabel}`}
          title={agentsLabel}
          invites={feed.invites}
          onClick={() =>
            membersOpen
              ? closeMembers()
              : openMembers(activeMembers.some((m) => m.role !== "owner") ? null : "add")
          }
          sideMenuOpen={onFragment === "side_menu"}
          sideMenuWidth={sideMenuWidth}
          sideMenuResizing={sideMenuResizing}
        />
      )}

      {/* Own stacking context, as the chat's list has: the overlay
          scrollbar must not paint over the composer or the members button. */}
      <div style={{ position: "absolute", inset: 0, isolation: "isolate" }}>
        <div
          ref={scrollRef}
          onScroll={onScroll}
          className="scrollable"
          data-testid="room-transcript"
          data-sb-edge-top="44"
          data-sb-edge-bottom={String(composerHeight + 8)}
          style={{
            height: "100%",
            overflowY: "auto",
            boxSizing: "border-box",
            /* Room under the last message for its reactions and their
               add action, clear of the composer. */
            padding: `48px 24px ${composerHeight + 48}px`,
          }}
        >
          <div
            ref={columnRef}
            style={{
              width: "100%",
              maxWidth: COLUMN_WIDTH,
              minHeight: "100%",
              margin: "0 auto",
              display: "flex",
              flexDirection: "column",
              gap: 18,
            }}
          >
            {!hasMessages && feed.loaded && agents.length === 0 ? (
              <EmptyRoom onInvite={() => openMembers("add")} />
            ) : (
              <div style={{ marginTop: "auto" }} />
            )}
            {shownItems.map((item) => {
              if (item.type === "system") return <SystemLine key={item.key} item={item} />;
              if (item.isOwner) {
                return (
                  <OwnerMessage
                    key={item.key}
                    item={item}
                    membersById={membersById}
                    reacting={reacting}
                    reactions={item.seq != null ? reactionsBySeq[item.seq] : undefined}
                    pickerOpen={item.seq != null && pickerSeq === item.seq}
                    claim={item.seq != null ? claimsBySeq[item.seq] : null}
                    noTaker={noTaker && noTaker.seq === item.seq ? noTaker : null}
                    onHandTo={onHandTo}
                  />
                );
              }
              return (
                <MemberMessage
                  key={item.key}
                  item={item}
                  reacting={reacting}
                  reactions={item.seq != null ? reactionsBySeq[item.seq] : undefined}
                  pickerOpen={item.seq != null && pickerSeq === item.seq}
                />
              );
            })}
            <TypingIndicator memberIds={feed.typing} ownerId={ownerId} membersById={membersById} />
          </div>
        </div>
      </div>

      {/* The chat's floating composer: the transcript scrolls under it and
          fades out across its band. */}
      <div
        ref={composerRef}
        style={{ position: "absolute", left: 0, right: 0, bottom: 0, zIndex: Z.CONTENT_RAISED }}
      >
        <div
          aria-hidden
          style={{
            position: "absolute",
            inset: 0,
            pointerEvents: "none",
            background: `linear-gradient(to top, var(--pupu-background, ${
              c.isDark ? "rgb(18,18,18)" : "rgb(255,255,255)"
            }) 0px, var(--pupu-background, ${c.isDark ? "rgb(18,18,18)" : "rgb(255,255,255)"}) 44px, transparent 100%)`,
          }}
        />
        <div style={{ position: "relative" }}>
          {feed.error && (
            <div style={{ fontSize: 12, color: statusColor("bad", c.isDark), textAlign: "center", padding: "0 24px 6px" }}>
              {t("rooms.error.load")} {feed.error.message || ""}
            </div>
          )}
          {reactError && (
            <div
              data-testid="room-react-error"
              role="alert"
              style={{ fontSize: 12, color: statusColor("bad", c.isDark), textAlign: "center", padding: "0 24px 6px" }}
            >
              {reactError}
            </div>
          )}
          <RoomComposer members={feed.members} onSend={onSend} disabled={!feed.loaded} />
        </div>
      </div>

      {picker && (
        <EmojiPickerPanel
          open={picker.open}
          anchor={{ rect: picker.rect, align: picker.align }}
          onPick={(emoji) => {
            const seq = picker.seq;
            closePicker();
            onReact(seq, emoji, true);
          }}
          onClose={closePicker}
          onExited={pickerExited}
        />
      )}

      {membersMounted && (
      <RoomMembersPopover
        open={membersOpen}
        intent={membersIntent}
        onClose={closeMembers}
        onExited={membersExited}
        room={room}
        members={feed.members}
        invites={feed.invites}
        onboarding={feed.onboarding}
        skillVersion={feed.skillVersion}
        answeredMentions={feed.answeredMentions}
        onChanged={feed.reloadMembers}
      />
      )}
    </div>
  );
};

export default RoomView;

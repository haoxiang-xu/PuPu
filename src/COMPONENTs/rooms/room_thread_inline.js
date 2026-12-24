import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import {
  CONTROL_RADIUS,
  REGION_RADIUS,
  fillStrong,
  statusColor,
} from "../agents/pages/recipes_page/detail_panel/panel_style";
import { PILL, RoomAvatar, RoomRichText, useRoomPalette } from "./room_atoms";
import { laneSummary } from "./room_task";
import { waitOf } from "./room_waiting";
import { pollOf } from "./room_poll";
import { MessageActionButton } from "./room_message_actions";

/* Threads in a chat room (#484). A thread is a side conversation under one
   message: its replies carry thread_root (the root's seq) and take no row in
   the room. The thread opens in place, under its root. Closed, it is one
   line under the root (who, how many, the latest reply), plus a row for
   anything in it that waits on the owner. Open, the replies hang off a
   rail from the root's avatar, the long middle folds away, and a field at
   the end replies in place. Radii are the shared tiers only: CONTROL_RADIUS
   for rows, REGION_RADIUS for the rail's elbow, a pill for bars and faces. */

/* The root's avatar column: 30px avatar + 10px gap. The rail runs down its
   middle; replies start where the root's text starts. */
export const THREAD_INDENT = 40;
const RAIL_X = 15;
const RAIL_W = 1.5;
/* A longer thread shows its first reply (usually the lead's split of the
   work), then a fold, then its last few. Nothing that waits on the owner is
   ever folded away. */
const FOLD_OVER = 5;
/* The one-line composer's height (the chat input's pill). */
const COMPOSER_H = 48;
const TAIL = 3;

/* Whether a reply waits on the owner: an agent stopped in its app, or an
   open poll the owner has not voted on. */
export const waitsOnOwner = (item, { ownerId, pollsBySeq = {} }) => {
  if (!item || item.type !== "message") return false;
  const wait = waitOf(item);
  if (wait) return !wait.answered;
  if (pollOf(item)) {
    const state = pollsBySeq[item.seq];
    if (state?.closedBy) return false;
    return !(state?.votes || []).some((v) => v.memberId === ownerId);
  }
  return false;
};

/* "1 reply", "3 replies". */
export const replyCount = (t, count) =>
  t(count === 1 ? "rooms.thread.count_one" : "rooms.thread.count", { count });

/* The hover action next to "add a reaction": opens the message's thread,
   with its field ready to type in. */
export const ThreadReplyButton = ({ visible, onOpen }) => {
  const { t } = useTranslation();
  return (
    <MessageActionButton
      testId="room-thread-open"
      label={t("rooms.thread.reply")}
      icon="chat_thread"
      shown={visible}
      onClick={onOpen}
    />
  );
};

/* Which replies an open thread folds into "N more replies": with more
   than FOLD_OVER, all but the first and the last TAIL, and never one that
   waits on the owner. The minimap folds the same ones (#484). */
export const foldedReplies = (replies, { all = false, waits = () => false } = {}) => {
  const folded = new Set();
  if (all || replies.length <= FOLD_OVER) return folded;
  for (let i = 1; i < replies.length - TAIL; i += 1) if (!waits(replies[i])) folded.add(replies[i].key);
  return folded;
};

const railColor = (c, hot) => (hot ? c.accent : c.isDark ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.12)");

const TIP_GAP = 8;
/* The "Collapse" hint beside the pointer: left of the rail when the room
   has room for it there, else right of it. A body portal at the tooltip
   layer, so the transcript's edge never clips it. */
const RailTip = ({ tip, label, c }) => {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !tip) return;
    const w = el.offsetWidth;
    const left = tip.railLeft - TIP_GAP - w;
    el.dataset.side = left >= tip.minX ? "left" : "right";
    el.style.left = `${left >= tip.minX ? left : tip.railRight + TIP_GAP}px`;
  });
  if (!tip || typeof document === "undefined") return null;
  return createPortal(
    <span
      ref={ref}
      data-testid="room-thread-inline-rail-tip"
      style={{
        position: "fixed",
        top: tip.y,
        left: -9999,
        transform: "translateY(-50%)",
        zIndex: Z.TOOLTIP,
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        height: 22,
        padding: "0 8px 0 6px",
        borderRadius: CONTROL_RADIUS,
        background: c.card,
        boxShadow: c.shadow,
        border: `1px solid ${c.border}`,
        color: c.text,
        fontFamily: c.font,
        fontSize: 11.5,
        whiteSpace: "nowrap",
        pointerEvents: "none",
      }}
    >
      <Icon src="arrow_up" style={{ width: 11, height: 11 }} color={c.muted} />
      {label}
    </span>,
    document.body,
  );
};

/* From under the root's avatar down to the middle of the last row, then a
   soft elbow into it. While the thread is open the rail is also its
   handle: anywhere along it, hovered, it turns the accent and says
   "Collapse" beside the pointer; pressed, the thread folds back into its
   line. The handle is wider than the line, so it is easy to hit. */
const Rail = ({ c, top = 36, bottom, onCollapse, label }) => {
  const [tip, setTip] = useState(null);
  const hot = Boolean(tip);
  const color = railColor(c, hot);
  const track = (e) => {
    const rail = e.currentTarget.getBoundingClientRect();
    const room = e.currentTarget.closest("[data-testid=room-transcript]")?.getBoundingClientRect();
    setTip({ y: e.clientY, railLeft: rail.left, railRight: rail.right, minX: (room?.left ?? 0) + 8 });
  };
  return (
    <>
      <span
        aria-hidden
        style={{
          position: "absolute",
          left: RAIL_X - RAIL_W / 2,
          top,
          bottom,
          width: THREAD_INDENT - RAIL_X - 6,
          borderLeft: `${hot ? 2 : RAIL_W}px solid ${color}`,
          borderBottom: `${hot ? 2 : RAIL_W}px solid ${color}`,
          borderBottomLeftRadius: REGION_RADIUS,
          pointerEvents: "none",
          transition: "border-color 120ms ease",
        }}
      />
      {onCollapse && (
        <button
          type="button"
          data-testid="room-thread-inline-rail"
          aria-label={label}
          onClick={(e) => {
            setTip(null);
            onCollapse(e.currentTarget);
          }}
          onMouseEnter={track}
          onMouseMove={track}
          onMouseLeave={() => setTip(null)}
          style={{
            position: "absolute",
            left: RAIL_X - 8,
            width: 16,
            top,
            bottom: bottom + REGION_RADIUS,
            padding: 0,
            border: "none",
            background: "transparent",
            cursor: "pointer",
          }}
        />
      )}
      <RailTip tip={tip} label={label} c={c} />
    </>
  );
};

const Faces = ({ ids, membersById, size = 20 }) => (
  <span style={{ display: "inline-flex", flexShrink: 0 }}>
    {ids
      .slice(-4)
      .map((id) => membersById[id])
      .filter(Boolean)
      .map((m, i) => (
        <span key={m.member_id} style={{ marginLeft: i ? -6 : 0, display: "inline-flex" }}>
          <RoomAvatar member={m} size={size} dot={false} />
        </span>
      ))}
  </span>
);

const firstLine = (text) => String(text || "").split("\n")[0].trim();

/* What the fold line says about the latest reply. */
const latestNote = (item, t) => {
  if (!item) return "";
  if (item.kind === "status") {
    const s = laneSummary(item);
    return s.total ? `${t("rooms.thread_inline.updated")} · ${s.note} ${s.done}/${s.total}` : s.note;
  }
  if (item.kind === "poll") return `${t("rooms.thread_inline.poll")} · ${firstLine(item.text)}`;
  if (item.kind === "waiting") return t("rooms.thread_inline.waiting");
  return firstLine(item.text);
};

const MiniBar = ({ done, total, c, width = 56 }) => {
  const ratio = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  const complete = total > 0 && done >= total;
  return (
    <span style={{ width, height: 4, flexShrink: 0, borderRadius: PILL, background: fillStrong(c.isDark), overflow: "hidden", display: "inline-block" }}>
      <span
        style={{
          display: "block",
          width: `${ratio * 100}%`,
          height: "100%",
          borderRadius: PILL,
          background: statusColor(complete ? "good" : "busy", c.isDark),
        }}
      />
    </span>
  );
};

/* One row that waits on the owner, pinned under a collapsed thread. */
const WaitRow = ({ item, c, t, onOpen }) => {
  const wait = waitOf(item);
  const tone = statusColor("wait", c.isDark);
  const label = wait
    ? `${item.senderName} ${t(`rooms.thread_inline.wait.${wait.about}`)}`
    : `${item.senderName} ${t("rooms.thread_inline.wait.poll")}`;
  const detail = wait ? wait.tool || firstLine(item.text) : firstLine(item.text);
  return (
    <button
      type="button"
      data-testid="room-thread-inline-wait"
      onClick={onOpen}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        width: "100%",
        maxWidth: 420,
        minHeight: 30,
        padding: "4px 10px 4px 8px",
        boxSizing: "border-box",
        border: "none",
        borderRadius: CONTROL_RADIUS,
        background: c.isDark ? "rgba(255,159,10,0.12)" : "rgba(255,149,0,0.09)",
        color: c.text,
        fontFamily: c.font,
        fontSize: 12.5,
        textAlign: "left",
        cursor: "pointer",
      }}
    >
      <span style={{ width: 6, height: 6, borderRadius: PILL, background: tone, flexShrink: 0 }} />
      <RoomAvatar member={item.sender} size={18} dot={false} />
      <span style={{ fontWeight: 500, flexShrink: 0 }}>{label}</span>
      <span style={{ flex: 1, minWidth: 0, color: c.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {detail}
      </span>
      <span style={{ color: tone, fontWeight: 500, flexShrink: 0 }}>{t("rooms.thread_inline.go")}</span>
    </button>
  );
};

/* The line that stands for the whole thread while it is closed, and its
   header (same place, same size) while it is open: the toggle never moves
   out from under the pointer. */
const FoldLine = ({ participantIds, replies, membersById, open, onToggle, c, t, sticky }) => {
  const last = replies[replies.length - 1];
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      data-testid="room-thread-inline-fold"
      aria-expanded={open}
      onClick={(e) => onToggle(e.currentTarget)}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        width: "100%",
        /* Open or closed, the same width: the chevron stays put. */
        maxWidth: 420,
        height: 30,
        padding: "0 10px 0 5px",
        boxSizing: "border-box",
        border: "none",
        borderRadius: CONTROL_RADIUS,
        background: hover ? c.bubble : open ? "var(--pupu-background)" : "transparent",
        color: c.muted,
        fontFamily: c.font,
        fontSize: 12.5,
        textAlign: "left",
        cursor: "pointer",
        ...(sticky ? { position: "sticky", top: 44, zIndex: 1 } : {}),
      }}
    >
      <Faces ids={participantIds} membersById={membersById} />
      {/* Open, the root's header carries the count: the line does not
          say it again. */}
      {!open && (
        <span style={{ color: c.accent, fontWeight: 500, flexShrink: 0 }}>{replyCount(t, replies.length)}</span>
      )}
      {open ? (
        <span style={{ flex: 1 }} />
      ) : (
        <span style={{ flex: 1, minWidth: 0, display: "flex", gap: 5, overflow: "hidden", whiteSpace: "nowrap" }}>
          <span style={{ color: c.text, fontWeight: 500, flexShrink: 0 }}>{last?.isOwner ? t("rooms.quote.you") : last?.senderName}</span>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
            <RoomRichText text={latestNote(last, t)} mentionNames={last?.mentionNames || []} quietNames={last?.quietNames || []} />
          </span>
        </span>
      )}
      <span style={{ flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>{open ? t("rooms.thread_inline.collapse") : formatAgo(last?.createdAt, t)}</span>
      <Icon src={open ? "arrow_up" : "arrow_down"} style={{ width: 12, height: 12, flexShrink: 0 }} color={c.muted} />
    </button>
  );
};

const formatAgo = (ms, t) => {
  if (!Number.isFinite(ms)) return "";
  const min = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (min < 1) return t("rooms.thread_inline.now");
  if (min < 60) return t("rooms.thread_inline.min_ago", { count: min });
  try {
    return new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
  } catch {
    return "";
  }
};

/* A helper's progress report in a task's thread is already its lane on the
   card: in the thread it is one quiet line, not a second copy of the bar. */
const StatusLine = ({ item, c, t }) => {
  const s = laneSummary(item);
  return (
    <div data-testid="room-thread-inline-status" data-message-id={item.key} data-seq={item.seq ?? undefined} style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 26, fontSize: 12.5, color: c.muted }}>
      <span style={{ width: 30, display: "inline-flex", justifyContent: "center", flexShrink: 0 }}>
        <RoomAvatar member={item.sender} size={18} dot={false} />
      </span>
      <span style={{ color: c.text, fontWeight: 500 }}>{item.senderName}</span>
      <span>{t("rooms.thread_inline.updated")}</span>
      <span style={{ color: c.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{s.note}</span>
      {s.total ? (
        <>
          <MiniBar done={s.done} total={s.total} c={c} width={48} />
          <span style={{ fontVariantNumeric: "tabular-nums" }}>
            {s.done}/{s.total}
          </span>
        </>
      ) : null}
      <span style={{ fontSize: 11 }}>{formatAgo(item.createdAt, t)}</span>
    </div>
  );
};

/* "4 more replies": the folded middle, as a dashed stretch of the rail. */
const MiddleFold = ({ hidden, membersById, onOpen, c, t }) => (
  <button
    type="button"
    data-testid="room-thread-inline-more"
    onClick={onOpen}
    style={{
      display: "flex",
      alignItems: "center",
      gap: 8,
      height: 28,
      padding: "0 10px 0 5px",
      border: "none",
      borderRadius: CONTROL_RADIUS,
      background: "transparent",
      color: c.accent,
      fontFamily: c.font,
      fontSize: 12.5,
      cursor: "pointer",
      alignSelf: "flex-start",
    }}
    onMouseEnter={(e) => (e.currentTarget.style.background = c.bubble)}
    onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
  >
    <Faces ids={[...new Set(hidden.map((i) => i.senderId))]} membersById={membersById} size={18} />
    {t("rooms.thread_inline.more", { count: hidden.length })}
  </button>
);

/* The thread under its root. `replies` are the thread's rows after the
   root (buildThread(...).slice(1)); `renderReply` draws one with the room's
   own row renderer. A thread with no replies yet (just opened from "Reply
   in thread") is its field alone. `all` shows the folded middle too.
   `onToggle(node)` is told which control was pressed, so the room can keep
   that place under the pointer as the thread folds. `railTop` is where the
   rail starts, below the root's avatar. */
export const InlineThread = ({
  rootSeq,
  replies,
  membersById,
  ownerId,
  pollsBySeq,
  open,
  all = false,
  onToggle,
  onShowAll,
  onOpenAt,
  renderReply,
  composer,
  railTop = 36,
}) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  if (!open && !replies.length) return null;
  const participantIds = [...new Set(replies.map((r) => r.senderId).filter(Boolean))];
  const waits = replies.filter((r) => waitsOnOwner(r, { ownerId, pollsBySeq }));
  const frame = {
    "data-testid": "room-thread-inline",
    "data-thread-root": rootSeq,
    "data-open": open ? "true" : "false",
  };

  if (!open) {
    return (
      <div {...frame} style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 8, paddingLeft: THREAD_INDENT }}>
        <Rail c={c} top={railTop} bottom={15} />
        {waits.map((item) => (
          <WaitRow key={item.key} item={item} c={c} t={t} onOpen={() => onOpenAt(item.seq)} />
        ))}
        <FoldLine participantIds={participantIds} replies={replies} membersById={membersById} open={false} onToggle={onToggle} c={c} t={t} />
      </div>
    );
  }

  /* The long middle folds; whatever waits on the owner stays out. */
  const folded = foldedReplies(replies, { all, waits: (r) => waits.includes(r) });
  const hidden = replies.filter((r) => folded.has(r.key));
  const shown = [];
  for (const r of replies) {
    if (!folded.has(r.key)) shown.push(r);
    else if (r === hidden[0]) shown.push({ fold: true });
  }

  return (
    <div {...frame} style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 8, paddingLeft: THREAD_INDENT }}>
      <Rail c={c} top={railTop} bottom={COMPOSER_H / 2} onCollapse={onToggle} label={t("rooms.thread_inline.collapse")} />
      {replies.length > 0 && (
        <FoldLine participantIds={participantIds} replies={replies} membersById={membersById} open onToggle={onToggle} c={c} t={t} sticky />
      )}
      {shown.map((item) =>
        item.fold ? (
          hidden.length ? <MiddleFold key="fold" hidden={hidden} membersById={membersById} onOpen={onShowAll} c={c} t={t} /> : null
        ) : item.kind === "status" ? (
          <StatusLine key={item.key} item={item} c={c} t={t} />
        ) : (
          <div key={item.key}>{renderReply(item)}</div>
        ),
      )}
      {/* The room's own composer, one line: the same voice input, emoji
          and @ menu as the room's, its own draft per thread. */}
      <div style={{ display: "flex", alignItems: "flex-end", gap: 10 }}>
        <div data-testid="room-thread-inline-reply" style={{ flex: 1, minWidth: 0, maxWidth: 560, minHeight: COMPOSER_H }}>
          {composer}
        </div>
        {/* Done here: the end of the thread folds it too, beside where you
            just read and wrote, without going back up to its line. Text,
            not a round icon: a circle with an up arrow beside the send
            button reads as a second send. The same words and chevron as
            the thread's own line, so the two read as one control. */}
        <button
          type="button"
          data-testid="room-thread-inline-collapse-end"
          onClick={(e) => onToggle(e.currentTarget)}
          style={{
            height: 28,
            marginBottom: (COMPOSER_H - 28) / 2,
            flexShrink: 0,
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            padding: "0 8px",
            border: "none",
            borderRadius: CONTROL_RADIUS,
            background: "transparent",
            color: c.muted,
            fontFamily: c.font,
            fontSize: 12.5,
            cursor: "pointer",
          }}
          onMouseEnter={(e) => (e.currentTarget.style.background = c.bubble)}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
        >
          {t("rooms.thread_inline.collapse")}
          <Icon src="arrow_up" style={{ width: 12, height: 12 }} color={c.muted} />
        </button>
      </div>
    </div>
  );
};

export default InlineThread;

/* The thread's second toggle, in the root's header line itself:
   "· 11 replies ⌃" after the time. Closed, the line under the root already
   says how many, so the header shows it on hover only; open, always, since
   the thread's own line then leaves the count to it. */
export const RootToggle = ({ count, open, hover, onToggle }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const [hot, setHot] = useState(false);
  return (
    <button
      type="button"
      data-testid="room-thread-inline-root-toggle"
      aria-expanded={open}
      aria-label={open ? t("rooms.thread_inline.collapse") : t("rooms.thread_inline.expand")}
      onClick={(e) => onToggle(e.currentTarget)}
      onMouseEnter={() => setHot(true)}
      onMouseLeave={() => setHot(false)}
      onFocus={() => setHot(true)}
      onBlur={() => setHot(false)}
      style={{
        opacity: open || hover || hot ? 1 : 0,
        transition: "opacity 140ms ease",
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        height: 20,
        padding: "0 6px",
        marginLeft: -2,
        border: "none",
        borderRadius: CONTROL_RADIUS,
        background: hot ? c.bubble : "transparent",
        color: c.accent,
        fontFamily: c.font,
        fontSize: 11.5,
        cursor: "pointer",
      }}
    >
      <span style={{ color: c.muted }}>·</span>
      {replyCount(t, count)}
      <Icon src={open ? "arrow_up" : "arrow_down"} style={{ width: 12, height: 12 }} color={hot ? c.text : c.muted} />
    </button>
  );
};

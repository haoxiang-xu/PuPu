import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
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
import { MESSAGE_MENU_HEIGHT, MessageActionButton } from "./room_message_actions";

/* Threads in a chat room (#484). A thread is a side conversation under one
   message: its replies carry thread_root (the root's seq) and take no row in
   the room. The thread opens in place, under its root. Closed, it is one
   line under the root (who, how many, the latest reply), plus a row for
   anything in it that waits on the owner. Open, the replies hang off a
   rail from the root's avatar and a field at the end replies in place.
   Open and longer than the view, the root rides at the top as one line
   once it has gone up, and the field docks at the foot of the view. Radii
   are the shared tiers only: CONTROL_RADIUS for rows, REGION_RADIUS for
   the rail's elbow, a pill for bars and faces. */

/* The root's avatar column: 30px avatar + 10px gap. The rail runs down its
   middle; replies start where the root's text starts. */
export const THREAD_INDENT = 40;
const RAIL_X = 15;
const RAIL_W = 1.5;
/* The one-line composer's height (the chat input's pill). */
const COMPOSER_H = 48;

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
const Rail = ({ c, top = 36, bottom, onCollapse, label, lit = false }) => {
  const [tip, setTip] = useState(null);
  const hot = Boolean(tip) || lit;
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

/* The line that stands for the whole thread while it is closed. Open, the
   thread has no line of its own: its replies follow the root (and, once the
   root has gone up, its sticky head stands for it). */
const FoldLine = ({ participantIds, replies, membersById, onToggle, c, t }) => {
  const last = replies[replies.length - 1];
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      data-testid="room-thread-inline-fold"
      aria-expanded={false}
      onClick={(e) => onToggle(e.currentTarget)}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        width: "100%",
        maxWidth: 420,
        height: 30,
        padding: "0 10px 0 5px",
        boxSizing: "border-box",
        border: "none",
        borderRadius: CONTROL_RADIUS,
        background: hover ? c.bubble : "transparent",
        color: c.muted,
        fontFamily: c.font,
        fontSize: 12.5,
        textAlign: "left",
        cursor: "pointer",
      }}
    >
      <Faces ids={participantIds} membersById={membersById} />
      <span style={{ color: c.accent, fontWeight: 500, flexShrink: 0 }}>{replyCount(t, replies.length)}</span>
      <span style={{ flex: 1, minWidth: 0, display: "flex", gap: 5, overflow: "hidden", whiteSpace: "nowrap" }}>
        <span style={{ color: c.text, fontWeight: 500, flexShrink: 0 }}>{last?.isOwner ? t("rooms.quote.you") : last?.senderName}</span>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
          <RoomRichText text={latestNote(last, t)} mentionNames={last?.mentionNames || []} quietNames={last?.quietNames || []} />
        </span>
      </span>
      <span style={{ flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>{formatAgo(last?.createdAt, t)}</span>
      <Icon src="arrow_down" style={{ width: 12, height: 12, flexShrink: 0 }} color={c.muted} />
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

/* The thread under its root. `replies` are the thread's rows after the
   root (buildThread(...).slice(1)); `renderReply` draws one with the room's
   own row renderer. A thread with no replies yet (just opened from "Reply
   in thread") is its field alone. Open, it shows every reply.
   `onToggle(node)` is told which control was pressed, so the room can keep
   that place under the pointer as the thread folds. `railTop` is where the
   rail starts, below the root's avatar. */
/* A thread opens and folds in motion (#484): its height runs from what it
   was to what it is, clipped, while what it now shows fades in. The room
   reads `data-moving` to keep the view on the field or under the pointer
   while it runs. */
export const THREAD_MOTION_MS = 280;
const useThreadMotion = (open) => {
  const ref = useRef(null);
  const measureRef = useRef(null);
  const reducedMotion = useReducedMotion();
  const shownOpen = useRef(open);
  const from = useRef(null);
  const stop = useRef(null);
  /* Folding, the replies stay in place while the thread closes over them;
     what it folds to is laid out unseen beside it, to know where to stop. */
  const [closing, setClosing] = useState(false);
  /* The height it had, read before the change reaches the page, and held
     there through the commit: a room scrolled to its foot would otherwise
     clamp its scroll to the shorter page before the fold could run. */
  if (shownOpen.current !== open) {
    shownOpen.current = open;
    const moving = Boolean(ref.current) && !reducedMotion;
    from.current = moving ? ref.current.getBoundingClientRect().height : null;
    if (closing !== (moving && !open)) setClosing(moving && !open);
  }
  const pin = from.current != null ? { height: from.current, overflow: "hidden" } : null;
  /* Run by frame, not as a keyframe animation: the height it runs to is
     read live each frame (a field or a reply can settle a frame late),
     and the held height stays until the first frame, so nothing reads the
     page at its new height in between. */
  useLayoutEffect(() => {
    const el = ref.current;
    const start = from.current;
    from.current = null;
    if (!el || start == null) return;
    stop.current?.();
    const body = el.firstElementChild;
    const natural = () => {
      const target = open ? body : measureRef.current;
      return target ? target.getBoundingClientRect().height : 0;
    };
    let raf = 0;
    const finish = () => {
      cancelAnimationFrame(raf);
      el.style.height = "";
      el.style.overflow = "";
      if (body) body.style.opacity = "";
      delete el.dataset.moving;
      if (stop.current === finish) stop.current = null;
      if (!open) setClosing(false);
    };
    stop.current = finish;
    if (Math.abs(natural() - start) < 1) {
      finish();
      return;
    }
    el.style.height = `${start}px`;
    el.style.overflow = "hidden";
    el.dataset.moving = "true";
    const t0 = performance.now();
    const step = () => {
      const p = Math.min(1, (performance.now() - t0) / THREAD_MOTION_MS);
      if (p >= 1) {
        finish();
        return;
      }
      const eased = 1 - (1 - p) ** 3;
      el.style.height = `${start + (natural() - start) * eased}px`;
      // Opening, what comes in fades up; folding, what goes fades down.
      if (body) body.style.opacity = String(open ? 0.3 + 0.7 * eased : 1 - 0.7 * eased);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }, [open]);
  useEffect(() => () => stop.current?.(), []);
  return { ref, measureRef, pin, closing };
};

/* Which open threads have their root above the view (#484), per room.
   The root's menu floats over the root; once the root has gone up, a
   reply's menu carries the thread's Collapse instead. */
export const createThreadRootsOff = () => {
  const off = new Set();
  const subs = new Map();
  return {
    get: (seq) => off.has(seq),
    set: (seq, gone) => {
      if (off.has(seq) === gone) return;
      if (gone) off.add(seq);
      else off.delete(seq);
      for (const fn of subs.get(seq) || []) fn();
    },
    subscribe: (seq, fn) => {
      const list = subs.get(seq) || new Set();
      list.add(fn);
      subs.set(seq, list);
      return () => list.delete(fn);
    },
  };
};
const noop = () => {};
const noSubscribe = () => noop;
export const useThreadRootOff = (store, seq) =>
  useSyncExternalStore(
    store && seq != null ? (fn) => store.subscribe(seq, fn) : noSubscribe,
    () => Boolean(store && seq != null && store.get(seq)),
  );
/* A root with an open thread watches itself leave the view: gone once its
   foot is above the band its menu would take at the top. */
export const useWatchThreadRoot = (store, seq, ref, watching) => {
  useEffect(() => {
    const node = ref.current;
    if (!watching || !store || seq == null || !node || typeof IntersectionObserver === "undefined") return undefined;
    const host = node.closest("[data-testid=room-transcript]");
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        /* rootBounds is the view less that band; below it, out of view
           is under the view, not gone up. */
        const top = entry.rootBounds ? entry.rootBounds.top : MESSAGE_MENU_HEIGHT;
        store.set(seq, !entry.isIntersecting && entry.boundingClientRect.bottom <= top);
      },
      { root: host || null, rootMargin: `-${MESSAGE_MENU_HEIGHT}px 0px 0px 0px` },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      store.set(seq, false);
    };
  }, [store, seq, ref, watching]);
};

/* A long open thread, read from inside (#484): once its root has gone up,
   the root rides at the top as a one-line head, and the thread's own field
   docks at the bottom, where the room's composer is, until the thread's
   end comes up. One page scroll throughout: no scroll box inside the room.
   Which threads have their field docked, per room: the room's composer
   steps aside while any has. */
export const createThreadDock = () => {
  const docked = new Set();
  const subs = new Set();
  let held = false;
  const notify = () => {
    for (const fn of subs) fn();
  };
  return {
    set: (seq, on) => {
      if (docked.has(seq) === on) return;
      if (on) docked.add(seq);
      else docked.delete(seq);
      notify();
    },
    any: () => docked.size > 0,
    /* Held while the room's own composer has the focus: what is being
       typed there stays in front, and no thread docks over it. */
    hold: (on) => {
      if (held === Boolean(on)) return;
      held = Boolean(on);
      notify();
    },
    held: () => held,
    subscribe: (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
};
const noDock = () => false;
export const useThreadInputDocked = (dock) => useSyncExternalStore(dock ? dock.subscribe : noSubscribe, dock ? dock.any : noDock);
const useThreadDockHeld = (dock) => useSyncExternalStore(dock ? dock.subscribe : noSubscribe, dock ? dock.held : noDock);

/* The head sits under the app's top bar; the docked field over the room
   composer's place. Sticky offsets
   count from inside the transcript's padding (48 on top, the composer's
   height + 48 below, given as --room-bottom-pad), so both are corrected. */
const TRANSCRIPT_PAD_TOP = 48;
const HEAD_TOP = 24;
const STICK_TOP = HEAD_TOP - TRANSCRIPT_PAD_TOP;
const DOCK_BOTTOM = 40;
const DOCK_BOTTOM_CSS = `calc(${DOCK_BOTTOM}px - var(--room-bottom-pad, 208px))`;
/* "Message the room" leaves the thread's end this far above the view's
   foot: clear of the room's composer. */
const EXIT_CLEARANCE = 200;

const scrollHostOf = (node) => node?.closest?.("[data-testid=room-transcript]") || null;

const HEAD_H = 44;
const bandColor = (c) => `var(--pupu-background, ${c.isDark ? "rgb(18,18,18)" : "rgb(255,255,255)"})`;

/* The root, one line, at the top of the view while its thread scrolls
   under it, however long the root itself is. Its avatar sits on the rail,
   so the rail reads as coming out of it. Pressing it goes back up to the
   root. The thread's field, coming up at the thread's end, pushes it out
   (written to `pushRef` by the scroll, not rendered). */
const StickyHead = ({ root, shown, pushRef, count, onCollapse, c, t }) => {
  const [hot, setHot] = useState(false);
  const reducedMotion = useReducedMotion();
  if (!root) return null;
  const toRoot = (e) => {
    const host = scrollHostOf(e.currentTarget);
    const row = host?.querySelector(`[data-seq="${root.seq}"]`);
    if (!host || !row) return;
    const delta = row.getBoundingClientRect().top - host.getBoundingClientRect().top - TRANSCRIPT_PAD_TOP;
    host.scrollBy({ top: delta, behavior: reducedMotion ? "auto" : "smooth" });
  };
  const ease = "cubic-bezier(0.2, 0, 0, 1)";
  return (
    <div
      data-testid="room-thread-sticky-head"
      data-shown={shown ? "true" : "false"}
      aria-hidden={!shown}
      inert={shown ? undefined : true}
      /* Height 0 in the thread's flow (the -14 takes back the thread's row
         gap): it only shows once the root has gone up. */
      style={{ position: "sticky", top: STICK_TOP, zIndex: 4, height: 0, marginBottom: -14, marginLeft: -THREAD_INDENT }}
    >
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          opacity: shown ? 1 : 0,
          transform: shown ? "none" : "translateY(-6px)",
          pointerEvents: shown ? "auto" : "none",
          transition: reducedMotion ? "none" : `opacity 160ms ease, transform 200ms ${ease}`,
        }}
      >
        <div ref={pushRef} data-testid="room-thread-sticky-push">
          {/* The band: solid up through the top bar, then a short fade, so
              replies pass under it as they pass under the composer. */}
          <div
            aria-hidden
            style={{
              position: "absolute",
              left: -24,
              right: -24,
              top: -HEAD_TOP - 20,
              height: HEAD_TOP + 20 + HEAD_H + 18,
              background: `linear-gradient(to bottom, ${bandColor(c)} ${HEAD_TOP + 20 + HEAD_H}px, transparent 100%)`,
              pointerEvents: "none",
            }}
          />
          <div style={{ position: "relative", display: "flex", alignItems: "center", gap: 10, height: HEAD_H }}>
            <button
              type="button"
              data-testid="room-thread-sticky-root"
              onClick={toRoot}
              onMouseEnter={() => setHot(true)}
              onMouseLeave={() => setHot(false)}
              style={{
                flex: 1,
                minWidth: 0,
                display: "flex",
                alignItems: "center",
                gap: 10,
                height: 36,
                padding: "0 10px 0 4px",
                border: "none",
                borderRadius: CONTROL_RADIUS,
                background: hot ? c.bubble : "transparent",
                color: c.text,
                fontFamily: c.font,
                fontSize: 13,
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              <span style={{ width: 22, display: "inline-flex", justifyContent: "center", flexShrink: 0 }}>
                <RoomAvatar member={root.sender} size={22} dot={false} />
              </span>
              <span style={{ fontWeight: 600, flexShrink: 0 }}>{root.isOwner ? t("rooms.quote.you") : root.senderName}</span>
              <span style={{ flex: 1, minWidth: 0, color: c.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                <RoomRichText text={firstLine(root.text)} mentionNames={root.mentionNames || []} quietNames={root.quietNames || []} />
              </span>
              <span style={{ color: c.accent, fontSize: 12.5, fontWeight: 500, flexShrink: 0 }}>{replyCount(t, count)}</span>
            </button>
            <button
              type="button"
              data-testid="room-thread-sticky-collapse"
              onClick={(e) => onCollapse(e.currentTarget)}
              onMouseEnter={(e) => (e.currentTarget.style.background = c.bubble)}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
              style={{
                height: 28,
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
            >
              {t("rooms.thread_inline.collapse")}
              <Icon src="arrow_up" style={{ width: 12, height: 12 }} color={c.muted} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

/* While the root is up: whether the thread's field is docked (it may dock,
   and the thread's end, the sentinel after the field, is still below it),
   and how far the field, back in place near the top, pushes the head up.
   Read on scroll, one frame at a time; only `docked` is state. */
export const useThreadDocking = ({ rootSeq, active, canDock = true, dock, rowRef, endRef, pushRef }) => {
  const [docked, setDocked] = useState(false);
  useLayoutEffect(() => {
    const row = rowRef.current;
    const end = endRef.current;
    const pushNode = pushRef?.current || null;
    const host = scrollHostOf(row);
    if (!active || !row || !end || !host) {
      setDocked(false);
      return undefined;
    }
    let raf = 0;
    const check = () => {
      raf = 0;
      const rowRect = row.getBoundingClientRect();
      const on = canDock && end.getBoundingClientRect().top > rowRect.bottom + 16;
      setDocked(on);
      dock?.set(rootSeq, on);
      const headFoot = host.getBoundingClientRect().top + HEAD_TOP + HEAD_H + 10;
      const push = Math.min(0, rowRect.top - headFoot);
      if (pushNode) pushNode.style.transform = push ? `translateY(${push}px)` : "";
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(check);
    };
    check();
    host.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    resize?.observe(host);
    return () => {
      cancelAnimationFrame(raf);
      host.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      resize?.disconnect();
      if (pushNode) pushNode.style.transform = "";
      dock?.set(rootSeq, false);
    };
  }, [rootSeq, active, canDock, dock, rowRef, endRef, pushRef]);
  return docked;
};

export const InlineThread = (props) => {
  const { rootSeq, replies, open } = props;
  const { ref, measureRef, pin, closing } = useThreadMotion(open);
  if (!open && !closing && !replies.length) return null;
  return (
    <div
      ref={ref}
      data-testid="room-thread-inline"
      data-thread-root={rootSeq}
      data-open={open ? "true" : "false"}
      style={{ marginTop: 8, ...pin }}
    >
      <ThreadBody {...props} open={open || closing} />
      {closing && (
        <div ref={measureRef} aria-hidden inert style={{ position: "absolute", left: 0, right: 0, top: 0, visibility: "hidden", pointerEvents: "none" }}>
          {replies.length > 0 && <ThreadBody {...props} open={false} />}
        </div>
      )}
    </div>
  );
};

const ThreadBody = ({
  rootSeq,
  replies,
  membersById,
  ownerId,
  pollsBySeq,
  open,
  onToggle,
  onOpenAt,
  renderReply,
  composer,
  railTop = 36,
  lit = false,
  root = null,
  rootOff = false,
  dock = null,
}) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const reducedMotion = useReducedMotion();
  const rowRef = useRef(null);
  const endRef = useRef(null);
  const pushRef = useRef(null);
  const held = useThreadDockHeld(dock);
  const headShown = Boolean(open && rootOff && root);
  const dockable = Boolean(headShown && dock && !held);
  const docked = useThreadDocking({ rootSeq, active: headShown, canDock: dockable, dock, rowRef, endRef, pushRef });
  const participantIds = [...new Set(replies.map((r) => r.senderId).filter(Boolean))];
  const waits = replies.filter((r) => waitsOnOwner(r, { ownerId, pollsBySeq }));
  if (!open) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingLeft: THREAD_INDENT }}>
        <Rail c={c} top={railTop} bottom={15} />
        {waits.map((item) => (
          <WaitRow key={item.key} item={item} c={c} t={t} onOpen={() => onOpenAt(item.seq)} />
        ))}
        <FoldLine participantIds={participantIds} replies={replies} membersById={membersById} onToggle={onToggle} c={c} t={t} />
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, paddingLeft: THREAD_INDENT }}>
      <Rail c={c} top={railTop} bottom={COMPOSER_H / 2} onCollapse={onToggle} label={t("rooms.thread_inline.collapse")} lit={lit} />
      <StickyHead root={root} shown={headShown} pushRef={pushRef} count={replies.length} onCollapse={onToggle} c={c} t={t} />
      {replies.map((item) =>
        item.kind === "status" ? (
          <StatusLine key={item.key} item={item} c={c} t={t} />
        ) : (
          <div key={item.key}>{renderReply(item)}</div>
        ),
      )}
      {/* The room's own composer, one line: the same voice input, emoji
          and @ menu as the room's, its own draft per thread. */}
      <div
        ref={rowRef}
        data-testid="room-thread-inline-reply-row"
        data-docked={docked ? "true" : "false"}
        style={{
          display: "flex",
          alignItems: "flex-end",
          gap: 10,
          /* With the root up, the field stays at the foot of the view, in
             the room composer's place, until the thread's end comes up. */
          ...(dockable ? { position: "sticky", bottom: DOCK_BOTTOM_CSS, zIndex: 3 } : null),
        }}
      >
        {/* Docked: the room composer's band, under this field instead, and
            a line that says where the field sends and how to get back to
            the room's. */}
        <div
          aria-hidden
          style={{
            position: "absolute",
            left: -THREAD_INDENT - 24,
            right: -24,
            top: -48,
            bottom: -DOCK_BOTTOM - 4,
            background: `linear-gradient(to bottom, transparent 0px, ${bandColor(c)} 30px)`,
            opacity: docked ? 1 : 0,
            transition: reducedMotion ? "none" : "opacity 160ms ease",
            pointerEvents: "none",
            zIndex: -1,
          }}
        />
        {docked && (
          <div
            data-testid="room-thread-docked-label"
            style={{
              position: "absolute",
              left: 4,
              right: 0,
              top: -24,
              display: "flex",
              alignItems: "center",
              gap: 6,
              fontFamily: c.font,
              fontSize: 12,
              color: c.muted,
              whiteSpace: "nowrap",
            }}
          >
            <Icon src="chat_thread" style={{ width: 13, height: 13, flexShrink: 0 }} color={c.accent} />
            <span style={{ color: c.accent, fontWeight: 500, flexShrink: 0 }}>{t("rooms.thread_inline.replying")}</span>
            <span style={{ flexShrink: 0 }}>·</span>
            <span style={{ minWidth: 0, maxWidth: 300, overflow: "hidden", textOverflow: "ellipsis" }}>{firstLine(root.text)}</span>
            <span style={{ flex: 1 }} />
            <button
              type="button"
              data-testid="room-thread-docked-exit"
              onClick={(e) => {
                /* To the thread's end, just above the room's composer,
                   which comes back as the field settles into place. */
                const host = scrollHostOf(e.currentTarget);
                const end = endRef.current;
                if (!host || !end) return;
                const delta = end.getBoundingClientRect().top - (host.getBoundingClientRect().bottom - EXIT_CLEARANCE);
                host.scrollBy({ top: delta, behavior: reducedMotion ? "auto" : "smooth" });
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = c.bubble)}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                height: 22,
                padding: "0 6px",
                border: "none",
                borderRadius: CONTROL_RADIUS,
                background: "transparent",
                color: c.muted,
                fontFamily: c.font,
                fontSize: 12,
                cursor: "pointer",
              }}
            >
              {t("rooms.thread_inline.to_room")}
              <Icon src="arrow_down" style={{ width: 11, height: 11 }} color={c.muted} />
            </button>
          </div>
        )}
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
            visibility: docked ? "hidden" : "visible",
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
      <div ref={endRef} data-testid="room-thread-inline-end" aria-hidden style={{ height: 0, marginTop: -14 }} />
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

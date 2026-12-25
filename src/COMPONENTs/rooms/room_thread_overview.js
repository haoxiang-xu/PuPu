import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { ConfigContext } from "../../CONTAINERs/config/context";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import ScaleHighlight from "../../BUILTIN_COMPONENTs/class/scale_highlight";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import { SURFACE_DITHER_STYLE } from "../../BUILTIN_COMPONENTs/material/surface_dither";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { formatRelativeAgeShort } from "../../SERVICEs/chat_storage/chat_storage_sanitize";
import { threadReadSeq } from "../../SERVICEs/room_thread_reads";
import { COMPOSER_PANEL_RADIUS } from "../emoji/emoji_picker";
import { statusColor } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { PILL, RoomAvatar, useRoomPalette } from "./room_atoms";
import { replyCount, waitsOnOwner } from "./room_thread_inline";

/* Active threads (#484). A room's threads fold under their roots, so a
   reply that looks for the owner, or any new reply, is easy to miss once
   the room has scrolled on. The composer carries one more round action,
   beside the emoji button, whose corner badge counts the room's active
   threads; pressed, the list rises above the composer the way the emoji
   picker does. The list leads with what waits on the owner, then threads
   with new replies, then the rest that moved today; quiet ones fold away.
   Every row reads from the left: what the thread is about and when, then
   what it wants from you, who is in it, and its latest word. */

export const ACTIVE_WINDOW_MS = 24 * 60 * 60 * 1000;

const firstLine = (text) => String(text || "").split("\n")[0].replace(/`/g, "").trim();

/* Every thread of a room, from the room's log. `reads` is the room's
   entry in room_thread_reads (null before its floor is set: nothing is
   new yet). A reply is new when another member sent it after the thread's
   read cursor; it looks for the owner when it @s them or answers one of
   their messages; it waits on the owner when room_thread_inline's
   waitsOnOwner says so. */
export const summarizeThreads = ({ events = [], ownerId = null, membersById = {}, pollsBySeq = {}, reads = null, now = Date.now() }) => {
  const posted = new Map();
  const edits = new Map();
  for (const event of events) {
    if (event?.type === "message.posted" && Number.isInteger(event.seq)) posted.set(event.seq, event);
    else if (event?.type === "message.edited" && Number.isInteger(event.payload?.target_seq)) {
      edits.set(event.payload.target_seq, event);
    }
  }
  const payloadOf = (event) => {
    const edit = edits.get(event.seq);
    return edit && edit.sender_member_id === event.sender_member_id ? { ...event.payload, ...edit.payload } : event.payload || {};
  };
  const ownerSeqs = new Set();
  const byRoot = new Map();
  for (const event of posted.values()) {
    if (event.sender_member_id === ownerId) ownerSeqs.add(event.seq);
    const root = event.payload?.thread_root;
    if (!Number.isInteger(root) || !posted.has(root)) continue;
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(event);
  }
  const nameOf = (id) => membersById[id]?.display_name || "";
  /* The reader is the owner: an @ of them in front of a line says nothing. */
  const ownerTag = ownerId && nameOf(ownerId) ? `@${nameOf(ownerId)}` : null;
  const lineOf = (text) => {
    const line = firstLine(text);
    return ownerTag && line.startsWith(ownerTag) ? line.slice(ownerTag.length).trim() || line : line;
  };
  const threads = [];
  for (const [rootSeq, replies] of byRoot) {
    replies.sort((a, b) => a.seq - b.seq);
    const root = posted.get(rootSeq);
    const last = replies[replies.length - 1];
    const readSeq = threadReadSeq(reads, rootSeq);
    const fresh = replies.filter((r) => r.seq > readSeq && r.sender_member_id !== ownerId);
    const asks = fresh.filter((r) => {
      const p = r.payload || {};
      return (Array.isArray(p.mentions) && p.mentions.includes(ownerId)) || ownerSeqs.has(p.reply_to);
    });
    const waits = replies.filter((r) => {
      const p = payloadOf(r);
      return waitsOnOwner({ type: "message", seq: r.seq, kind: p.kind || "message", blocks: Array.isArray(p.blocks) ? p.blocks : null }, { ownerId, pollsBySeq });
    });
    const ask = asks[asks.length - 1] || null;
    const lastAt = Number(last.created_at) || 0;
    threads.push({
      rootSeq,
      rootSender: membersById[root.sender_member_id] || { member_id: root.sender_member_id, display_name: nameOf(root.sender_member_id) },
      rootText: lineOf(payloadOf(root).text),
      count: replies.length,
      participantIds: [...new Set(replies.map((r) => r.sender_member_id).filter(Boolean))],
      last: { senderId: last.sender_member_id, name: nameOf(last.sender_member_id), isOwner: last.sender_member_id === ownerId, text: lineOf(payloadOf(last).text) },
      lastSeq: last.seq,
      lastAt,
      fresh: fresh.length,
      /* Where pressing the row lands: the first new reply, else the latest. */
      landSeq: (fresh[0] || last).seq,
      ask: ask ? { by: nameOf(ask.sender_member_id), how: (ask.payload?.mentions || []).includes(ownerId) ? "mention" : "reply" } : null,
      waits: waits.length,
      active: fresh.length > 0 || waits.length > 0 || now - lastAt < ACTIVE_WINDOW_MS,
    });
  }
  return threads;
};

/* Waits on you, then new replies, then the rest that moved today, each
   newest first; quiet threads (nothing new, nothing waiting, older than a
   day) apart. */
export const groupThreads = (threads = []) => {
  const byLatest = [...threads].sort((a, b) => b.lastAt - a.lastAt);
  const needsYou = (t) => t.waits > 0 || Boolean(t.ask);
  const active = byLatest.filter((t) => t.active);
  return {
    needs: active.filter(needsYou),
    fresh: active.filter((t) => !needsYou(t) && t.fresh > 0),
    today: active.filter((t) => !needsYou(t) && t.fresh === 0),
    quiet: byLatest.filter((t) => !t.active),
  };
};

/* The badge: every active thread; lit while any of them is new or waits
   on the owner, grey when they only moved today. */
export const threadBadge = (groups) => ({
  count: groups.needs.length + groups.fresh.length + groups.today.length,
  lit: groups.needs.length + groups.fresh.length > 0,
});

const Tag = ({ tone, c, children }) => {
  const color = tone === "wait" ? statusColor("wait", c.isDark) : c.accent;
  const background =
    tone === "wait"
      ? c.isDark ? "rgba(255,159,10,0.16)" : "rgba(255,149,0,0.12)"
      : c.isDark ? "rgba(10,132,255,0.18)" : "rgba(0,122,255,0.1)";
  return (
    <span
      data-testid="room-threads-tag"
      data-tone={tone}
      style={{ display: "inline-flex", alignItems: "center", height: 20, padding: "0 7px", borderRadius: PILL, background, color, fontSize: 11.5, fontWeight: 600, whiteSpace: "nowrap", flexShrink: 0 }}
    >
      {children}
    </span>
  );
};

const Faces = ({ ids, membersById, c }) => (
  <span style={{ display: "inline-flex", flexShrink: 0 }}>
    {ids.slice(0, 3).map((id, k) => (
      <span key={id} style={{ marginLeft: k ? -5 : 0, borderRadius: PILL, boxShadow: `0 0 0 1.5px ${c.card}`, display: "inline-flex" }}>
        <RoomAvatar member={membersById[id] || { member_id: id }} size={16} dot={false} />
      </span>
    ))}
  </span>
);

export const ThreadRow = ({ thread, membersById, now, onOpen }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const [hover, setHover] = useState(false);
  const tag =
    thread.waits > 0 ? (
      <Tag tone="wait" c={c}>{t("rooms.threads.tag.needs")}</Tag>
    ) : thread.ask ? (
      <Tag tone="ask" c={c}>{t(`rooms.threads.tag.${thread.ask.how}`, { name: thread.ask.by })}</Tag>
    ) : thread.fresh > 0 ? (
      <Tag tone="new" c={c}>{t("rooms.threads.tag.new", { count: thread.fresh })}</Tag>
    ) : null;
  const strong = thread.fresh > 0 || thread.waits > 0;
  return (
    <button
      type="button"
      data-testid="room-threads-row"
      data-root={thread.rootSeq}
      onClick={() => onOpen(thread)}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        display: "flex", alignItems: "flex-start", gap: 10, width: "100%", padding: "9px 8px", boxSizing: "border-box",
        border: "none", borderRadius: ROW_RADIUS, background: hover ? c.bubble : "transparent",
        color: c.text, fontFamily: c.font, textAlign: "left", cursor: "pointer", minWidth: 0,
      }}
    >
      <span style={{ marginTop: 1, flexShrink: 0 }}>
        <RoomAvatar member={thread.rootSender} size={26} dot={false} />
      </span>
      <span style={{ flex: 1, minWidth: 0, display: "block" }}>
        <span style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 }}>
          <span style={{ fontSize: 13.5, fontWeight: strong ? 600 : 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {thread.rootText}
          </span>
          <span style={{ flexShrink: 0, fontSize: 12, color: c.muted, fontVariantNumeric: "tabular-nums" }}>
            {formatRelativeAgeShort(thread.lastAt, now)}
          </span>
        </span>
        <span style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4, minWidth: 0, fontSize: 12.5, color: c.muted }}>
          {tag}
          <Faces ids={thread.participantIds} membersById={membersById} c={c} />
          <span style={{ flexShrink: 0, color: c.accent, fontWeight: 500 }}>{replyCount(t, thread.count)}</span>
          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            <span style={{ color: c.text, opacity: 0.85 }}>{thread.last.isOwner ? t("rooms.quote.you") : thread.last.name}</span>
            {`  ${thread.last.text}`}
          </span>
        </span>
      </span>
    </button>
  );
};

const Section = ({ id, title, threads, c, renderRow }) =>
  threads.length ? (
    <div data-testid={`room-threads-section-${id}`} style={{ marginTop: 6 }}>
      <div style={{ padding: "6px 8px 2px", fontSize: 11.5, fontWeight: 600, letterSpacing: 0.3, color: c.muted, textTransform: "uppercase" }}>
        {title} <span style={{ fontWeight: 500, opacity: 0.8 }}>{threads.length}</span>
      </div>
      {threads.map(renderRow)}
    </div>
  ) : null;

const ENTER_MS = 220;
const EXIT_MS = 140;
const PANEL_WIDTH = 460;
/* The rows' corners follow the panel's: inner radius = outer − inset, the
   same 22 / 8 / 14 as the queue pile above this composer. */
const PANEL_PAD = 8;
const ROW_RADIUS = COMPOSER_PANEL_RADIUS - PANEL_PAD;

/* The list over the composer: the emoji picker's surface and motion, so
   the two read as one family. */
export const ThreadsPanel = ({ open, groups, membersById, onOpenThread, onMarkAllRead, onClose, onExited }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const { onThemeMode } = useContext(ConfigContext) || {};
  const isDark = onThemeMode === "dark_mode";
  const reducedMotion = useReducedMotion();
  const [shown, setShown] = useState(false);
  const [showQuiet, setShowQuiet] = useState(false);
  const panelRef = useRef(null);
  useEffect(() => {
    if (open) {
      const frame = requestAnimationFrame(() => setShown(true));
      return () => cancelAnimationFrame(frame);
    }
    setShown(false);
    const timer = setTimeout(() => onExited?.(), reducedMotion ? 0 : EXIT_MS);
    return () => clearTimeout(timer);
  }, [open, reducedMotion, onExited]);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const onDown = (e) => {
      if (panelRef.current && !panelRef.current.contains(e.target) && !e.target.closest?.("[data-threads-toggle]")) onClose();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown, true);
    };
  }, [open, onClose]);
  const now = Date.now();
  const renderRow = (thread) => (
    <ThreadRow key={thread.rootSeq} thread={thread} membersById={membersById} now={now} onOpen={onOpenThread} />
  );
  const { count } = threadBadge(groups);
  return (
    <div
      ref={panelRef}
      data-testid="room-threads-panel"
      data-open={open ? "true" : "false"}
      role="dialog"
      aria-label={t("rooms.threads.title")}
      style={{
        position: "absolute",
        right: 0,
        bottom: "calc(100% + 10px)",
        zIndex: Z.CONTENT_RAISED,
        boxSizing: "border-box",
        width: PANEL_WIDTH,
        maxWidth: "calc(100vw - 40px)",
        maxHeight: "min(60vh, 520px)",
        overflowY: "auto",
        padding: PANEL_PAD,
        backgroundColor: isDark ? "rgba(var(--pupu-surface-rgb),0.85)" : "rgba(var(--pupu-surface-rgb),0.9)",
        border: isDark ? "1px solid rgba(var(--pupu-text-rgb),0.10)" : "1px solid rgba(var(--pupu-text-rgb),0.09)",
        borderRadius: COMPOSER_PANEL_RADIUS,
        ...SURFACE_DITHER_STYLE,
        backdropFilter: "blur(20px) saturate(130%)",
        WebkitBackdropFilter: "blur(20px) saturate(130%)",
        boxShadow: isDark ? "0 10px 34px rgba(0,0,0,0.5)" : "0 10px 34px rgba(0,0,0,0.12)",
        color: c.text,
        fontFamily: c.font,
        transformOrigin: "right bottom",
        opacity: shown ? 1 : 0,
        transform: shown ? "none" : "scale(0.9)",
        pointerEvents: open ? "auto" : "none",
        transition: reducedMotion
          ? "none"
          : shown
            ? `opacity 120ms ease, transform ${ENTER_MS}ms cubic-bezier(0.34, 1.56, 0.64, 1)`
            : `opacity ${EXIT_MS}ms ease, transform ${EXIT_MS}ms cubic-bezier(0.4, 0, 1, 1)`,
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, padding: "4px 8px 0" }}>
        <span style={{ fontSize: 15, fontWeight: 600 }}>{t("rooms.threads.title")}</span>
        {groups.needs.length + groups.fresh.length > 0 && (
          <button
            type="button"
            data-testid="room-threads-mark-read"
            onClick={onMarkAllRead}
            style={{ padding: 0, border: "none", background: "transparent", color: c.accent, fontFamily: c.font, fontSize: 12.5, cursor: "pointer" }}
          >
            {t("rooms.threads.mark_read")}
          </button>
        )}
      </div>
      {count === 0 && (
        <div data-testid="room-threads-empty" style={{ padding: "10px 8px 4px", fontSize: 12.5, color: c.muted }}>
          {t("rooms.threads.empty")}
        </div>
      )}
      <Section id="needs" title={t("rooms.threads.section.needs")} threads={groups.needs} c={c} renderRow={renderRow} />
      <Section id="fresh" title={t("rooms.threads.section.fresh")} threads={groups.fresh} c={c} renderRow={renderRow} />
      <Section id="today" title={t("rooms.threads.section.today")} threads={groups.today} c={c} renderRow={renderRow} />
      {showQuiet && <Section id="quiet" title={t("rooms.threads.section.quiet")} threads={groups.quiet} c={c} renderRow={renderRow} />}
      {groups.quiet.length > 0 && (
        <div style={{ padding: "10px 8px 4px", fontSize: 12.5, color: c.muted }}>
          {showQuiet ? null : `${t("rooms.threads.quiet", { count: groups.quiet.length })} · `}
          <button
            type="button"
            data-testid="room-threads-quiet-toggle"
            onClick={() => setShowQuiet((v) => !v)}
            style={{ padding: 0, border: "none", background: "transparent", color: c.accent, fontFamily: c.font, fontSize: 12.5, cursor: "pointer" }}
          >
            {t(showQuiet ? "rooms.threads.hide_quiet" : "rooms.threads.show_quiet")}
          </button>
        </div>
      )}
    </div>
  );
};

/* The round action beside the emoji button: the emoji toggle's size,
   highlight and colour, with the count of active threads in its corner. */
export const ThreadsToggle = ({ open, onToggle, badge, color }) => {
  const { t } = useTranslation();
  const c = useRoomPalette();
  const [hover, setHover] = useState(false);
  const label = t("rooms.threads.button", { count: badge.count });
  return (
    <button
      type="button"
      data-threads-toggle=""
      data-testid="room-threads-toggle"
      aria-label={label}
      aria-expanded={open}
      title={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onToggle}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        position: "relative", width: 30, height: 30, padding: 0, border: "none", background: "transparent", borderRadius: "50%",
        display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color,
        /* With the emoji button's own 12px, every glyph gap in the row is the same 23px. */
        marginRight: 13,
      }}
    >
      <ScaleHighlight
        visible={open || hover}
        color={c.isDark ? "rgba(var(--pupu-text-rgb),0.10)" : "rgba(var(--pupu-text-rgb),0.06)"}
        borderRadius="50%"
      />
      <span style={{ position: "relative", zIndex: 1, width: 20, height: 20, display: "flex" }}>
        <Icon src="chat_thread" color={color} style={{ width: 20, height: 20 }} />
      </span>
      {badge.count > 0 && (
        <span
          data-testid="room-threads-badge"
          data-lit={badge.lit ? "true" : "false"}
          style={{
            position: "absolute", top: -2, right: -4, zIndex: 2, minWidth: 16, height: 16, padding: "0 4px", boxSizing: "border-box",
            borderRadius: PILL, background: badge.lit ? c.accent : c.isDark ? "#5a5a60" : "#a1a1a8", color: "#fff",
            fontFamily: c.font, fontSize: 10.5, fontWeight: 600, lineHeight: "16px", textAlign: "center",
            boxShadow: "0 0 0 2px var(--pupu-surface)", fontVariantNumeric: "tabular-nums",
          }}
        >
          {badge.count > 99 ? "99+" : badge.count}
        </span>
      )}
    </button>
  );
};

/* The toggle and the panel share one open state; ChatInput places the
   toggle beside the emoji button and the panel where the emoji picker
   opens. Null when the room has no thread yet. */
export const useComposerThreads = ({ threads, membersById, onOpenThread, onMarkAllRead }) => {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const exited = useCallback(() => setMounted(false), []);
  const toggle = useCallback(() => {
    setMounted(true);
    setOpen((v) => !v);
  }, []);
  if (!threads.length) return { action: null, panel: null };
  const groups = groupThreads(threads);
  const badge = threadBadge(groups);
  return {
    action: (color) => <ThreadsToggle open={open} onToggle={toggle} badge={badge} color={color} />,
    panel:
      open || mounted ? (
        <ThreadsPanel
          open={open}
          groups={groups}
          membersById={membersById}
          onOpenThread={(thread) => {
            setOpen(false);
            onOpenThread(thread);
          }}
          onMarkAllRead={onMarkAllRead}
          onClose={close}
          onExited={exited}
        />
      ) : null,
  };
};

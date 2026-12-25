import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { FIELD_RADIUS, statusColor } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { PILL, RoomAvatar, useRoomPalette } from "./room_atoms";
import { waitsOnOwner } from "./room_thread_inline";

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
/* Main's limit on a thread's name (validate.js THREAD_TITLE_CHARS). */
export const THREAD_TITLE_CHARS = 24;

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
  /* A thread's name (#484 BC-T3/T4): the latest, by seq, of a reply's
     thread_title and the owner's thread.renamed. */
  const names = new Map();
  const nameAt = (root, seq, title) => {
    if (!Number.isInteger(root) || typeof title !== "string" || !title.trim()) return;
    const known = names.get(root);
    if (!known || known.seq < seq) names.set(root, { seq, title: title.trim() });
  };
  for (const event of events) {
    if (event?.type === "message.posted") nameAt(event.payload?.thread_root, event.seq, event.payload?.thread_title);
    else if (event?.type === "thread.renamed") nameAt(event.payload?.thread_root, event.seq, event.payload?.title);
  }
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
    /* Whoever looks for the owner most recently: a reply that waits on
       them or one that @s or answers them. */
    const lastWait = waits[waits.length - 1] || null;
    const asking = lastWait && (!ask || lastWait.seq > ask.seq) ? lastWait : ask;
    const lastAt = Number(last.created_at) || 0;
    threads.push({
      rootSeq,
      rootSender: membersById[root.sender_member_id] || { member_id: root.sender_member_id, display_name: nameOf(root.sender_member_id) },
      rootText: lineOf(payloadOf(root).text),
      name: names.get(rootSeq)?.title ?? null,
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
      asker: asking ? { id: asking.sender_member_id, name: nameOf(asking.sender_member_id), text: lineOf(payloadOf(asking).text), wait: asking === lastWait } : null,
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

/* What a row's count says: "!" while the thread waits on the owner, else
   how many replies are new. */
const rowCount = (thread) => (thread.waits > 0 ? { text: "!", tone: "wait" } : thread.fresh > 0 ? { text: thread.fresh > 99 ? "99+" : String(thread.fresh), tone: "new" } : null);

/* The tabs filter one list. All: every thread, the active ones first (what
   waits on the owner, then new, then the rest of today), quiet ones after,
   dimmed. For you: what @s the owner, answers them, or waits on them. New:
   every thread with a new reply. */
export const THREAD_TABS = ["all", "you", "new"];
export const filterThreads = (groups, tab) => {
  const active = [...groups.needs, ...groups.fresh, ...groups.today];
  if (tab === "you") return groups.needs;
  if (tab === "new") return active.filter((t) => t.fresh > 0);
  return [...active, ...groups.quiet];
};

/* The @ menu's entrance (command_palette_panel / command_row): the frame
   grows up out of a pill-high slot, the header drops in, rows cascade. */
const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";
const EASE_IN = "cubic-bezier(0.4, 0, 1, 1)";
const START_H = 44;
const OPEN_HEIGHT_DELAY_MS = 40;
const OPEN_HEIGHT_MS = 210;
const OPEN_HEIGHT_TRANSITION = `height ${OPEN_HEIGHT_MS}ms cubic-bezier(0.3,1,0.35,1) ${OPEN_HEIGHT_DELAY_MS}ms`;
const CLOSE_HEIGHT_TRANSITION = "height 150ms cubic-bezier(0.4,0,0.6,1)";
const EXIT_MS = 190;
const MAX_STAGGER_ROWS = 8;
const entranceStyle = (on, delayMs, reducedMotion, lift = 9) =>
  reducedMotion
    ? {}
    : on
      ? { opacity: 1, transform: "translateY(0)", transition: `transform 160ms ${EASE_OUT} ${delayMs}ms, opacity 160ms linear ${delayMs}ms` }
      : { opacity: 0, transform: `translateY(-${lift}px)`, transition: `transform 110ms ${EASE_IN}, opacity 110ms ${EASE_IN}` };

const PANEL_WIDTH = 460;
/* The rows' corners follow the panel's: inner radius = outer − inset, the
   same 22 / 8 / 14 as the queue pile above this composer. */
const PANEL_PAD = 8;
const ROW_RADIUS = COMPOSER_PANEL_RADIUS - PANEL_PAD;
const NAME_WIDTH = 96;

/* One line a thread, read from the left: who is in it, its name, the line
   that matters (whoever looks for the owner, else the latest), how much is
   new, and when. A thread without a name shows its root's first line,
   muted. */
/* The name, renamed in place (#484 BC-T4): pressing it edits it, Enter or
   leaving the field saves, Escape keeps the old one. The new name shows at
   once and stays until the room's log says the same. */
const ThreadName = ({ thread, strong, onRename }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(null);
  const [hover, setHover] = useState(false);
  useEffect(() => {
    if (pending !== null && thread.name === pending) setPending(null);
  }, [thread.name, pending]);
  const name = pending ?? thread.name;
  const box = {
    width: NAME_WIDTH + 12, height: 26, margin: "0 -6px", padding: "0 6px", boxSizing: "border-box", flexShrink: 0,
    borderRadius: FIELD_RADIUS, fontFamily: c.font, fontSize: 13.5,
  };
  const commit = async () => {
    const next = draft.trim();
    setEditing(false);
    if (!next || next === name) return;
    setPending(next);
    try {
      await onRename(thread.rootSeq, next);
    } catch (_error) {
      setPending(null);
    }
  };
  if (editing) {
    return (
      <input
        data-testid="room-threads-name-input"
        data-thread-name-editor=""
        autoFocus
        value={draft}
        maxLength={THREAD_TITLE_CHARS}
        placeholder={t("rooms.threads.rename_placeholder")}
        onChange={(e) => setDraft(e.target.value)}
        onClick={(e) => e.stopPropagation()}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            setEditing(false);
          }
        }}
        style={{
          ...box, border: "none", outline: "none", color: c.text, fontWeight: 600,
          background: c.isDark ? "rgba(var(--pupu-text-rgb),0.08)" : "rgba(var(--pupu-surface-rgb),1)",
          boxShadow: `inset 0 0 0 1px ${c.accent}`,
        }}
      />
    );
  }
  return (
    <span
      data-testid="room-threads-name"
      title={onRename ? t("rooms.threads.rename") : undefined}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onClick={
        onRename
          ? (e) => {
              e.stopPropagation();
              setDraft(name || "");
              setEditing(true);
            }
          : undefined
      }
      style={{
        ...box, display: "flex", alignItems: "center", cursor: onRename ? "text" : "inherit",
        boxShadow: onRename && hover ? `inset 0 0 0 1px ${c.isDark ? "rgba(var(--pupu-text-rgb),0.18)" : "rgba(var(--pupu-text-rgb),0.16)"}` : "none",
        fontWeight: name ? (strong ? 650 : 500) : 500, color: name ? c.text : c.muted,
      }}
    >
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name || thread.rootText}</span>
    </span>
  );
};

export const ThreadRow = ({ thread, membersById, now, onOpen, onRename, entrance }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const [hover, setHover] = useState(false);
  const count = rowCount(thread);
  const strong = count !== null;
  const quiet = !thread.active;
  const lead = thread.asker || { name: thread.last.isOwner ? t("rooms.quote.you") : thread.last.name, text: thread.last.text };
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid="room-threads-row"
      data-root={thread.rootSeq}
      data-named={thread.name ? "true" : "false"}
      onClick={() => onOpen(thread)}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onOpen(thread);
        }
      }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        display: "flex", alignItems: "center", gap: 10, width: "100%", height: 38, padding: "0 8px", boxSizing: "border-box",
        border: "none", borderRadius: ROW_RADIUS, background: hover ? c.bubble : "transparent",
        color: c.text, fontFamily: c.font, textAlign: "left", cursor: "pointer", minWidth: 0,
        ...entrance,
        ...(quiet ? { opacity: entrance?.opacity === 0 ? 0 : 0.55 } : null),
      }}
    >
      <span style={{ display: "inline-flex", flexShrink: 0, width: 30 }}>
        {thread.participantIds.slice(0, 2).map((id, k) => (
          <span key={id} style={{ marginLeft: k ? -6 : 0, borderRadius: PILL, boxShadow: `0 0 0 1.5px ${c.card}`, display: "inline-flex" }}>
            <RoomAvatar member={membersById[id] || { member_id: id }} size={18} dot={false} />
          </span>
        ))}
      </span>
      <ThreadName thread={thread} strong={strong} onRename={onRename} />
      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12.5, color: c.muted }}>
        <span style={{ color: c.text, opacity: 0.85 }}>{lead.name}</span>
        {`  ${lead.text}`}
      </span>
      {count && (
        <span
          data-testid="room-threads-count"
          data-tone={count.tone}
          style={{
            minWidth: 18, height: 18, padding: "0 5px", boxSizing: "border-box", borderRadius: PILL, flexShrink: 0,
            background: count.tone === "wait" ? statusColor("wait", c.isDark) : c.accent, color: "#fff",
            fontSize: 11, fontWeight: 700, display: "inline-flex", alignItems: "center", justifyContent: "center", fontVariantNumeric: "tabular-nums",
          }}
        >
          {count.text}
        </span>
      )}
      <span style={{ width: 30, flexShrink: 0, textAlign: "right", fontSize: 12, color: c.muted, fontVariantNumeric: "tabular-nums" }}>
        {formatRelativeAgeShort(thread.lastAt, now)}
      </span>
    </div>
  );
};

const Tab = ({ id, label, count, active, onPick, c }) => (
  <button
    type="button"
    data-testid={`room-threads-tab-${id}`}
    data-active={active ? "true" : "false"}
    onClick={() => onPick(id)}
    style={{
      /* 28 high: its pill ends (14) nest in the panel corner, 22 − 8. */
      height: 28, padding: "0 10px", border: "none", borderRadius: PILL, cursor: "pointer",
      background: active ? c.bubble : "transparent", color: active ? c.text : c.muted,
      fontFamily: c.font, fontSize: 12.5, fontWeight: active ? 600 : 500,
    }}
  >
    {label} <span style={{ opacity: 0.7, fontVariantNumeric: "tabular-nums" }}>{count}</span>
  </button>
);

/* The list over the composer, with the @ menu's surface and motion so the
   two read as one family. */
export const ThreadsPanel = ({ open, groups, membersById, onOpenThread, onMarkAllRead, onRename, onClose, onExited }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const { onThemeMode } = useContext(ConfigContext) || {};
  const isDark = onThemeMode === "dark_mode";
  const reducedMotion = useReducedMotion();
  const [on, setOn] = useState(false);
  const [settled, setSettled] = useState(false);
  const [tab, setTab] = useState("all");
  const [contentH, setContentH] = useState(0);
  const panelRef = useRef(null);
  const contentRef = useRef(null);
  /* Double rAF, so mounting while open still animates. */
  useEffect(() => {
    if (!open) {
      setOn(false);
      setSettled(false);
      const timer = setTimeout(() => onExited?.(), reducedMotion ? 0 : EXIT_MS);
      return () => clearTimeout(timer);
    }
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setOn(true));
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [open, reducedMotion, onExited]);
  /* The open morph eases the height; once it has settled the frame follows
     its content (a tab, a thread arriving) frame for frame. */
  useEffect(() => {
    if (!on) return undefined;
    const timer = setTimeout(() => setSettled(true), OPEN_HEIGHT_DELAY_MS + OPEN_HEIGHT_MS);
    return () => clearTimeout(timer);
  }, [on]);
  useLayoutEffect(() => {
    const node = contentRef.current;
    if (!node) return undefined;
    setContentH(node.offsetHeight);
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => setContentH(node.offsetHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      // Escape in a name being edited ends the edit, not the list.
      if (e.key === "Escape" && !e.target?.closest?.("[data-thread-name-editor]")) {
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
  const lists = Object.fromEntries(THREAD_TABS.map((id) => [id, filterThreads(groups, id)]));
  const shown = lists[tab];
  const frameH = on ? contentH + PANEL_PAD * 2 + 2 : START_H;
  const heightTransition = reducedMotion ? null : on ? (settled ? null : OPEN_HEIGHT_TRANSITION) : CLOSE_HEIGHT_TRANSITION;
  const surfaceTransition = on
    ? ["background-color 180ms ease", "border-color 180ms ease", "box-shadow 210ms ease"]
    : ["background-color 130ms ease 40ms", "border-color 130ms ease 40ms", "box-shadow 130ms ease"];
  return (
    <div
      ref={panelRef}
      data-testid="room-threads-panel"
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
        height: frameH,
        display: "flex",
        flexDirection: "column",
        justifyContent: "flex-end",
        overflow: "hidden",
        padding: PANEL_PAD,
        backgroundColor: on ? (isDark ? "rgba(var(--pupu-surface-rgb),0.85)" : "rgba(var(--pupu-surface-rgb),0.9)") : "transparent",
        border: on ? (isDark ? "1px solid rgba(var(--pupu-text-rgb),0.10)" : "1px solid rgba(var(--pupu-text-rgb),0.09)") : "1px solid transparent",
        borderRadius: COMPOSER_PANEL_RADIUS,
        ...(on ? { ...SURFACE_DITHER_STYLE, backdropFilter: "blur(20px) saturate(130%)", WebkitBackdropFilter: "blur(20px) saturate(130%)" } : null),
        boxShadow: on ? (isDark ? "0 10px 34px rgba(0,0,0,0.5)" : "0 10px 34px rgba(0,0,0,0.12)") : "none",
        color: c.text,
        fontFamily: c.font,
        pointerEvents: open ? "auto" : "none",
        transition: reducedMotion ? "none" : [heightTransition, ...surfaceTransition].filter(Boolean).join(", "),
      }}
    >
      <div ref={contentRef} style={{ display: "flex", flexDirection: "column", maxHeight: "min(60vh, 520px)", minHeight: 0, flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 2, padding: "0 0 6px", flexShrink: 0, ...entranceStyle(on, 70, reducedMotion, 11) }}>
          {THREAD_TABS.map((id) => (
            <Tab key={id} id={id} label={t(`rooms.threads.tab.${id}`)} count={lists[id].length} active={tab === id} onPick={setTab} c={c} />
          ))}
          <span style={{ flex: 1 }} />
          {groups.needs.length + groups.fresh.length > 0 && (
            <button
              type="button"
              data-testid="room-threads-mark-read"
              onClick={onMarkAllRead}
              style={{ padding: "0 8px", border: "none", background: "transparent", color: c.accent, fontFamily: c.font, fontSize: 12.5, cursor: "pointer" }}
            >
              {t("rooms.threads.mark_read")}
            </button>
          )}
        </div>
        <div style={{ overflowY: "auto", minHeight: 0, overscrollBehavior: "contain" }}>
          {shown.length === 0 ? (
            <div data-testid="room-threads-empty" style={{ padding: "8px 10px 6px", fontSize: 12.5, color: c.muted }}>
              {t(`rooms.threads.empty_${tab}`)}
            </div>
          ) : (
            shown.map((thread, i) => (
              <ThreadRow
                key={thread.rootSeq}
                thread={thread}
                membersById={membersById}
                now={now}
                onOpen={onOpenThread}
                onRename={onRename}
                entrance={entranceStyle(on, 130 + Math.min(i, MAX_STAGGER_ROWS) * 35, reducedMotion)}
              />
            ))
          )}
        </div>
      </div>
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
        /* Glyph to glyph, the badge not counted: thread to emoji is the
           same gap as emoji to mic and mic to the send circle. */
        marginRight: 5,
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
export const useComposerThreads = ({ threads, membersById, onOpenThread, onMarkAllRead, onRename = null }) => {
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
          onRename={onRename}
          onClose={close}
          onExited={exited}
        />
      ) : null,
  };
};

import { useEffect, useLayoutEffect, useRef } from "react";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import { TOP_BAR_HEIGHT } from "../../BUILTIN_COMPONENTs/electron/title_bar";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { CONTROL_RADIUS } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { RoomAvatar, useRoomPalette } from "./room_atoms";
import { RoomHint } from "./room_hints";

/* Threads in a chat room (#484). A thread is a side conversation under one
   message: its replies carry thread_root (the root's seq) and take no row in
   the room. The root shows how many replies it has; the panel at the room's
   right draws the root and its replies, with a composer of its own. Radii
   are the shared tiers: actions are controls (CONTROL_RADIUS). */

export const THREAD_PANEL_WIDTH = 400;
/* Below this room width the panel covers the room instead of sitting
   beside it: the room's column would get too narrow to read. */
export const THREAD_PANEL_DOCK_MIN = 960;

const formatTime = (ms) => {
  if (!Number.isFinite(ms)) return "";
  try {
    return new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
  } catch {
    return "";
  }
};

/* The hover action next to "add a reaction": opens the message's thread. */
export const ThreadReplyButton = ({ visible, onOpen }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  return (
    <RoomHint label={t("rooms.thread.reply")} hidden={!visible}>
    <button
      type="button"
      data-testid="room-thread-open"
      aria-label={t("rooms.thread.reply")}
      onClick={onOpen}
      tabIndex={visible ? 0 : -1}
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
        color: c.muted,
        cursor: "pointer",
        opacity: visible ? 1 : 0,
        transform: visible ? "none" : "translateY(-2px)",
        pointerEvents: visible ? "auto" : "none",
        transition: "opacity 120ms ease, transform 120ms ease",
      }}
    >
      <Icon src="chat" style={{ width: 14, height: 14 }} color={c.muted} />
    </button>
    </RoomHint>
  );
};

/* Under a root in the room: who replied, how many replies, the last one's
   time. The whole line opens the thread. */
export const ThreadSummary = ({ thread, membersById, align = "start", open = false, onOpen }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  if (!thread?.count) return null;
  const faces = thread.participantIds.slice(-4).map((id) => membersById[id]).filter(Boolean);
  return (
    <button
      type="button"
      data-testid="room-thread-summary"
      aria-expanded={open}
      onClick={onOpen}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        alignSelf: align === "end" ? "flex-end" : "flex-start",
        marginTop: 6,
        height: 28,
        padding: "0 10px 0 4px",
        boxSizing: "border-box",
        borderRadius: CONTROL_RADIUS,
        border: `1px solid ${open ? c.border : "transparent"}`,
        background: open ? c.bubble : "transparent",
        color: c.muted,
        fontFamily: c.font,
        fontSize: 12,
        cursor: "pointer",
      }}
      onMouseEnter={(e) => {
        if (!open) e.currentTarget.style.background = c.bubble;
      }}
      onMouseLeave={(e) => {
        if (!open) e.currentTarget.style.background = "transparent";
      }}
    >
      <span style={{ display: "inline-flex" }}>
        {faces.map((m, i) => (
          <span key={m.member_id} style={{ marginLeft: i ? -5 : 0, display: "inline-flex" }}>
            <RoomAvatar member={m} size={20} />
          </span>
        ))}
      </span>
      <span style={{ color: c.accent, fontWeight: 500 }}>
        {t("rooms.thread.count", { count: thread.count })}
      </span>
      <span>{t("rooms.thread.last", { time: formatTime(thread.lastAt) })}</span>
    </button>
  );
};

/* The panel: header, the root, a rule with the reply count, the replies,
   and a composer that posts into the thread. Rows are drawn by the room's
   own row renderer, so a reply looks the same here as in the room. */
export const RoomThreadPanel = ({ roomName, items, docked, renderItem, composer, typing, onClose }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const reducedMotion = useReducedMotion();
  const scrollRef = useRef(null);
  const contentRef = useRef(null);
  const stickRef = useRef(true);
  const root = items[0];
  const replies = items.slice(1);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [items.length]);
  useEffect(() => {
    stickRef.current = true;
  }, [root?.seq]);
  /* Rows settle after they mount (quote cards, emoji, fonts): a reader at
     the latest reply stays there as the thread grows under them. */
  useEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(() => {
      if (stickRef.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, [root?.seq]);
  useEffect(() => {
    /* Escape closes the panel, unless it was for a field (a composer
       drops its quote or its menu first). */
    const onKey = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const tag = e.target?.tagName;
      if (tag === "TEXTAREA" || tag === "INPUT") return;
      onClose?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (!root) return null;
  return (
    <aside
      data-testid="room-thread-panel"
      data-root-seq={root.seq}
      aria-label={t("rooms.thread.title")}
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        width: docked ? THREAD_PANEL_WIDTH : "100%",
        display: "flex",
        flexDirection: "column",
        background: "var(--pupu-background)",
        borderLeft: docked ? `1px solid ${c.hairline}` : "none",
        animation: reducedMotion ? "none" : "pupu-room-thread-in 180ms ease",
      }}
    >
      <style>{`@keyframes pupu-room-thread-in { from { opacity: 0; transform: translateX(12px); } to { opacity: 1; transform: none; } }`}</style>
      <div
        style={{
          flexShrink: 0,
          /* Under the app's top bar, never in it: the bar is the window's
             drag area, and holds the window controls on Windows and Linux. */
          marginTop: TOP_BAR_HEIGHT,
          height: 40,
          boxSizing: "border-box",
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "0 12px 0 20px",
        }}
      >
        <span style={{ fontSize: 14, fontWeight: 500, color: c.text }}>{t("rooms.thread.title")}</span>
        <span style={{ fontSize: 12, color: c.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {roomName}
        </span>
        <span style={{ flex: 1 }} />
        <RoomHint label={t("rooms.thread.close")} position="bottom">
        <button
          type="button"
          data-testid="room-thread-close"
          aria-label={t("rooms.thread.close")}
          onClick={onClose}
          style={{
            width: 28,
            height: 28,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            border: "none",
            borderRadius: CONTROL_RADIUS,
            background: "transparent",
            cursor: "pointer",
          }}
        >
          <Icon src="close" style={{ width: 16, height: 16 }} color={c.muted} />
        </button>
        </RoomHint>
      </div>
      <div
        ref={scrollRef}
        className="scrollable"
        onScroll={() => {
          const el = scrollRef.current;
          if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "8px 20px 16px" }}
      >
        <div ref={contentRef} style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          {renderItem(root)}
          <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12, color: c.muted }}>
            <span>
              {replies.length
                ? t("rooms.thread.count", { count: replies.length })
                : t("rooms.thread.empty")}
            </span>
            <span style={{ flex: 1, height: 1, background: c.hairline }} />
          </div>
          {replies.map((item) => renderItem(item))}
          {typing}
        </div>
      </div>
      <div style={{ flexShrink: 0 }}>{composer}</div>
    </aside>
  );
};

export default RoomThreadPanel;

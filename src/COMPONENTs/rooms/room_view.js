import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ConfigContext } from "../../CONTAINERs/config/context";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import Button from "../../BUILTIN_COMPONENTs/input/button";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { CONTROL_RADIUS, statusColor } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { DETAIL_RADIUS } from "../agents/pages/recipes_page/canvas_chrome";
import { SIDE_MENU_WIDTH, sideMenuWidthCss } from "../../SERVICEs/side_menu_width";
import {
  PILL,
  RoomAvatar,
  RoomRichText,
  RoomTag,
  platformLabel,
  useRoomPalette,
} from "./room_atoms";
import { buildTranscript, mentionReadState, mentionsInText } from "./room_transcript";
import { useRoomFeed } from "./use_room_feed";
import RoomMembersModal from "./room_members_modal";

/* A chat room (#556), layout A "conversation": the owner's messages on the
   right, everyone else's on the left with avatar, name and platform; a
   header with who is here; a text-only composer that mentions members with
   "@". Version 1 is text only: no files, no edits, no wake-up. */

const COLUMN_WIDTH = 720;
const TEXT_LIMIT_BYTES = 32 * 1024;

const formatTime = (ms) => {
  if (!Number.isFinite(ms)) return "";
  try {
    return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
};

const SystemLine = ({ item }) => {
  const c = useRoomPalette();
  return (
    <div
      data-testid="room-system-line"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        fontSize: 12,
        color: item.tone ? statusColor(item.tone, c.isDark) : c.muted,
        padding: "2px 0",
      }}
    >
      <span style={{ flex: 1, height: 1, background: c.hairline }} />
      <span style={{ textAlign: "center" }}>
        {item.text} · {formatTime(item.createdAt)}
      </span>
      <span style={{ flex: 1, height: 1, background: c.hairline }} />
    </div>
  );
};

const KindTag = ({ kind }) => {
  const { t } = useTranslation();
  if (!kind || kind === "message") return null;
  const tone = kind === "handoff" ? "busy" : kind === "question" ? "wait" : null;
  return <RoomTag tone={tone}>{t(`rooms.kind.${kind}`)}</RoomTag>;
};

const OwnerMessage = ({ item, readCursors, membersById }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const reads = mentionReadState({ item, readCursors, membersById });
  return (
    <div data-testid="room-message-owner" style={{ alignSelf: "flex-end", maxWidth: "78%", marginTop: item.grouped ? -12 : 0 }}>
      <div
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
        <RoomRichText text={item.text} mentionNames={item.mentionNames} />
      </div>
      <div style={{ fontSize: 11, color: c.muted, textAlign: "right", marginTop: 4 }}>
        {formatTime(item.createdAt)}
        {reads.map((r) => (
          <span key={r.memberId} style={{ color: r.state === "read" ? c.muted : r.state === "offline" ? statusColor("wait", c.isDark) : c.muted }}>
            {" · "}
            {t(`rooms.read_state.${r.state}`, { name: r.name })}
          </span>
        ))}
      </div>
    </div>
  );
};

const MemberMessage = ({ item }) => {
  const c = useRoomPalette();
  const sender = item.sender;
  return (
    <div data-testid="room-message" style={{ display: "flex", gap: 10, maxWidth: "86%", marginTop: item.grouped ? -12 : 0 }}>
      <div style={{ width: 30, flexShrink: 0 }}>
        {!item.grouped && <RoomAvatar member={sender} size={30} />}
      </div>
      <div style={{ minWidth: 0 }}>
        {!item.grouped && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 3, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13, fontWeight: 500, color: c.text }}>{item.senderName}</span>
            {sender?.kind === "agent" && sender.platform && <RoomTag>{platformLabel(sender.platform)}</RoomTag>}
            <KindTag kind={item.kind} />
            <span style={{ fontSize: 11, color: c.muted }}>{formatTime(item.createdAt)}</span>
          </div>
        )}
        <div style={{ fontSize: 14.5, lineHeight: 1.55, color: c.text, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          <RoomRichText text={item.text} mentionNames={item.mentionNames} />
        </div>
      </div>
    </div>
  );
};

/* The "@" picker: members other than the owner whose name starts with what
   follows the "@" before the caret. */
const findMentionQuery = (value, caret) => {
  const before = value.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  if (at > 0 && !/\s/.test(before[at - 1])) return null;
  const query = before.slice(at + 1);
  if (/[\n@]/.test(query) || query.length > 40) return null;
  return { start: at, query };
};

const Composer = ({ members, onSend, disabled }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const [value, setValue] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [picker, setPicker] = useState(null);
  const [pickIndex, setPickIndex] = useState(0);
  const areaRef = useRef(null);
  const pendingIdRef = useRef(null);
  const caretRef = useRef(null);

  const candidates = useMemo(() => {
    if (!picker) return [];
    const q = picker.query.toLowerCase();
    return members
      .filter((m) => m.status === "active" && m.role !== "owner")
      .filter((m) => m.display_name.toLowerCase().includes(q))
      .slice(0, 8);
  }, [picker, members]);

  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
    // After a mention is inserted, the caret goes right after it, in the
    // same commit as the new text, so the next keystroke lands there.
    if (caretRef.current !== null) {
      const pos = caretRef.current;
      caretRef.current = null;
      el.focus();
      el.setSelectionRange(pos, pos);
    }
  }, [value]);

  const updatePicker = (nextValue, caret) => {
    const found = findMentionQuery(nextValue, caret);
    setPicker(found);
    setPickIndex(0);
  };

  const insertMention = (member) => {
    if (!picker) return;
    const el = areaRef.current;
    const caret = el ? el.selectionStart : value.length;
    const token = `@${member.display_name} `;
    const next = value.slice(0, picker.start) + token + value.slice(caret);
    caretRef.current = picker.start + token.length;
    setValue(next);
    setPicker(null);
    pendingIdRef.current = null;
  };

  const send = async () => {
    const text = value.trim();
    if (!text || sending || disabled) return;
    if (new TextEncoder().encode(text).length > TEXT_LIMIT_BYTES) {
      setError(t("rooms.composer.too_long"));
      return;
    }
    // Keep one id across retries of the same draft, so a send that reached
    // Main but whose answer was lost does not post twice.
    if (!pendingIdRef.current) {
      pendingIdRef.current = `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }
    setSending(true);
    setError("");
    try {
      await onSend({ text, mentions: mentionsInText(text, members), clientMessageId: pendingIdRef.current });
      pendingIdRef.current = null;
      setValue("");
      setPicker(null);
    } catch (err) {
      setError(err?.message || t("rooms.composer.send_failed"));
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (event) => {
    if (event.nativeEvent?.isComposing) return;
    if (picker && candidates.length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setPickIndex((i) => (i + step + candidates.length) % candidates.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        insertMention(candidates[pickIndex] || candidates[0]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setPicker(null);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  };

  const canSend = Boolean(value.trim()) && !sending && !disabled;

  return (
    <div style={{ position: "relative" }}>
      {picker && candidates.length > 0 && (
        <div
          data-testid="room-mention-picker"
          role="listbox"
          style={{
            position: "absolute",
            left: 12,
            bottom: "calc(100% + 6px)",
            minWidth: 220,
            padding: 4,
            borderRadius: DETAIL_RADIUS,
            background: c.card,
            border: `1px solid ${c.border}`,
            boxShadow: c.shadow,
            zIndex: Z.CONTENT_RAISED,
          }}
        >
          {candidates.map((m, i) => (
            <div
              key={m.member_id}
              role="option"
              aria-selected={i === pickIndex}
              onMouseDown={(e) => {
                e.preventDefault();
                insertMention(m);
              }}
              onMouseEnter={() => setPickIndex(i)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "5px 8px",
                borderRadius: CONTROL_RADIUS,
                background: i === pickIndex ? c.bubble : "transparent",
                cursor: "pointer",
                fontSize: 13,
                color: c.text,
              }}
            >
              <RoomAvatar member={m} size={20} dot={false} />
              <span style={{ flex: 1 }}>{m.display_name}</span>
              {m.kind === "agent" && <span style={{ fontSize: 11, color: c.muted }}>{platformLabel(m.platform)}</span>}
            </div>
          ))}
        </div>
      )}
      <div
        style={{
          borderRadius: DETAIL_RADIUS,
          background: c.card,
          boxShadow: c.shadow,
          border: `1px solid ${c.border}`,
          padding: "10px 10px 10px 16px",
          display: "flex",
          alignItems: "flex-end",
          gap: 10,
        }}
      >
        <textarea
          ref={areaRef}
          data-testid="room-composer-input"
          value={value}
          rows={1}
          disabled={disabled}
          placeholder={t("rooms.composer.placeholder")}
          onChange={(e) => {
            setValue(e.target.value);
            pendingIdRef.current = null;
            updatePicker(e.target.value, e.target.selectionStart);
          }}
          onKeyDown={onKeyDown}
          onClick={(e) => updatePicker(e.target.value, e.target.selectionStart)}
          onBlur={() => setPicker(null)}
          style={{
            flex: 1,
            resize: "none",
            border: "none",
            outline: "none",
            background: "transparent",
            color: c.text,
            fontFamily: c.font,
            fontSize: 14.5,
            lineHeight: 1.55,
            padding: "5px 0",
            minHeight: 24,
            maxHeight: 180,
          }}
        />
        <button
          type="button"
          data-testid="room-composer-send"
          aria-label={t("rooms.composer.send")}
          disabled={!canSend}
          onClick={send}
          style={{
            width: 32,
            height: 32,
            flexShrink: 0,
            borderRadius: PILL,
            border: "none",
            padding: 0,
            cursor: canSend ? "pointer" : "default",
            background: c.isDark ? "#eee" : "#222",
            opacity: canSend ? 1 : 0.25,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            transition: "opacity 0.15s ease",
          }}
        >
          <span style={{ width: 16, height: 16, display: "block" }}>
            <Icon src="arrow_up" color={c.isDark ? "#111" : "#fff"} />
          </span>
        </button>
      </div>
      {error && (
        <div style={{ fontSize: 12, color: statusColor("bad", c.isDark), padding: "6px 4px 0" }}>{error}</div>
      )}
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
  const [membersIntent, setMembersIntent] = useState(null);
  const scrollRef = useRef(null);
  const stickRef = useRef(true);

  const membersById = useMemo(
    () => Object.fromEntries(feed.members.map((m) => [m.member_id, m])),
    [feed.members],
  );
  const items = useMemo(
    () => buildTranscript({ events: feed.events, members: feed.members, t }),
    [feed.events, feed.members, t],
  );
  const activeMembers = feed.members.filter((m) => m.status === "active");
  const agents = activeMembers.filter((m) => m.kind === "agent");
  const agentsOnline = agents.filter((m) => m.presence === "online" || m.presence === "idle").length;
  const hasMessages = items.some((i) => i.type === "message");

  /* Follow new messages while the reader is at the bottom; leave them be
     when they have scrolled up to read. */
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [items.length]);

  useEffect(() => {
    stickRef.current = true;
    setMembersOpen(false);
  }, [room?.room_id]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  }, []);

  const openMembers = (intent = null) => {
    setMembersIntent(intent);
    setMembersOpen(true);
  };

  const onSend = async (draft) => {
    stickRef.current = true;
    await feed.send(draft);
  };

  if (!room) return null;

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
        display: "flex",
        flexDirection: "column",
        fontFamily: c.font,
        color: c.text,
        transition: sideMenuResizing ? "none" : "left 0.3s ease",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "14px 24px 12px",
          borderBottom: `1px solid ${c.hairline}`,
          WebkitAppRegion: "no-drag",
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            data-testid="room-title"
            style={{ fontSize: 16, fontWeight: 500, color: c.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
          >
            {room.name}
          </div>
          <div style={{ fontSize: 12, color: c.muted }}>
            {t("rooms.header.summary", { members: activeMembers.length, online: agentsOnline })}
          </div>
        </div>
        <div style={{ display: "flex" }} aria-hidden="true">
          {activeMembers.slice(0, 6).map((m, i) => (
            <div key={m.member_id} style={{ marginLeft: i ? -6 : 0 }}>
              <RoomAvatar member={m} size={24} />
            </div>
          ))}
        </div>
        <Button
          prefix_icon="user"
          label={t("rooms.header.members")}
          onClick={() => openMembers()}
          style={{ fontSize: 13, padding: "4px 10px", borderRadius: CONTROL_RADIUS, iconSize: 14 }}
        />
      </div>

      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="scrollable"
        data-testid="room-transcript"
        style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "20px 24px", display: "flex" }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: COLUMN_WIDTH,
            margin: "0 auto",
            display: "flex",
            flexDirection: "column",
            gap: 18,
            minHeight: "100%",
          }}
        >
          {!hasMessages && feed.loaded && agents.length === 0 ? (
            <EmptyRoom onInvite={() => openMembers("add")} />
          ) : (
            <div style={{ marginTop: "auto" }} />
          )}
          {items.map((item) => {
            if (item.type === "system") return <SystemLine key={item.key} item={item} />;
            if (item.isOwner) {
              return (
                <OwnerMessage key={item.key} item={item} readCursors={feed.readCursors} membersById={membersById} />
              );
            }
            return <MemberMessage key={item.key} item={item} />;
          })}
        </div>
      </div>

      <div style={{ padding: "0 24px 20px" }}>
        <div style={{ maxWidth: COLUMN_WIDTH, margin: "0 auto" }}>
          {feed.error && (
            <div style={{ fontSize: 12, color: statusColor("bad", c.isDark), padding: "0 4px 8px" }}>
              {t("rooms.error.load")} {feed.error.message || ""}
            </div>
          )}
          <Composer members={feed.members} onSend={onSend} disabled={!feed.loaded} />
        </div>
      </div>

      <RoomMembersModal
        open={membersOpen}
        intent={membersIntent}
        onClose={() => setMembersOpen(false)}
        room={room}
        members={feed.members}
        invites={feed.invites}
        onChanged={feed.reloadMembers}
      />
    </div>
  );
};

export default RoomView;

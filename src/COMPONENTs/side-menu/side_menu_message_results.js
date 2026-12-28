import { useEffect, useMemo, useState } from "react";
import Explorer from "../../BUILTIN_COMPONENTs/explorer/explorer";
import { formatRelativeAgeShort } from "../../SERVICEs/chat_storage/chat_storage_sanitize";
import {
  isSearchableQuery,
  searchChatMessages,
  searchRoomMessages,
  splitExcerpt,
  toSearchTerms,
} from "../../SERVICEs/message_search";

/* Messages that match the side menu's search (#592), under the chats or
   rooms whose titles match. A row names where the message is, how long ago
   it was sent, and the part of it that matched; picking it opens that chat
   or room at the message. */

const SEARCH_DEBOUNCE_MS = 180;
const SEARCHERS = { chat: searchChatMessages, room: searchRoomMessages };

/* { status: "idle" | "searching" | "done" | "error", hits, truncated, query } */
export const useMessageSearch = (query, kind, { enabled = true } = {}) => {
  const trimmed = String(query ?? "").trim();
  const active = enabled && isSearchableQuery(trimmed);
  const [state, setState] = useState({ status: "idle", hits: [], truncated: false, query: "" });
  useEffect(() => {
    if (!active) {
      setState((prev) => (prev.status === "idle" ? prev : { status: "idle", hits: [], truncated: false, query: "" }));
      return undefined;
    }
    let cancelled = false;
    setState((prev) => ({ ...prev, status: "searching" }));
    const timer = window.setTimeout(() => {
      SEARCHERS[kind](trimmed)
        .then((result) => {
          if (!cancelled) setState({ status: "done", hits: result.hits, truncated: result.truncated, query: trimmed });
        })
        .catch((error) => {
          console.warn("[side-menu] message search failed:", error?.code || error);
          if (!cancelled) setState({ status: "error", hits: [], truncated: false, query: trimmed });
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, kind, trimmed]);
  return state;
};

const Excerpt = ({ text, terms, color }) => (
  <div
    data-testid="side-menu-message-hit-excerpt"
    style={{
      fontSize: 12,
      lineHeight: "17px",
      color,
      display: "-webkit-box",
      WebkitLineClamp: 2,
      WebkitBoxOrient: "vertical",
      overflow: "hidden",
      wordBreak: "break-word",
    }}
  >
    {splitExcerpt(text, terms).map((part, i) =>
      part.match ? (
        <span key={i} style={{ fontWeight: 600, opacity: 1 }}>
          {part.text}
        </span>
      ) : (
        <span key={i} style={{ opacity: 0.62 }}>
          {part.text}
        </span>
      ),
    )}
  </div>
);

const HitRow = ({ hit, terms, place, age, onPick, fontFamily, color }) => {
  const pick = (event) => {
    event.stopPropagation();
    onPick(hit);
  };
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid="side-menu-message-hit"
      onClick={pick}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          pick(event);
        }
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      style={{
        padding: "6px 10px 7px",
        cursor: "pointer",
        fontFamily,
        color,
        outline: "none",
        WebkitAppRegion: "no-drag",
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 2 }}>
        <div
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 11,
            opacity: 0.5,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {place}
        </div>
        {age ? <div style={{ fontSize: 11, opacity: 0.35, flexShrink: 0 }}>{age}</div> : null}
      </div>
      <Excerpt text={hit.excerpt} terms={terms} color={color} />
    </div>
  );
};

const hitKey = (kind, hit) =>
  kind === "chat" ? `msg:${hit.chatId}:${hit.messageId}` : `msg:${hit.room_id}:${hit.seq}`;

export default function SideMenuMessageResults({
  theme,
  isDark,
  t,
  query,
  kind,
  describeHit,
  onPick,
  relativeNow,
}) {
  const search = useMessageSearch(query, kind);
  const terms = useMemo(() => toSearchTerms(search.query), [search.query]);
  const fontFamily = theme?.font?.fontFamily || "Jost, sans-serif";
  const color = theme?.color || (isDark ? "rgba(255,255,255,0.9)" : "rgba(0,0,0,0.9)");

  const explorer = useMemo(() => {
    const data = {};
    const root = [];
    for (const hit of search.hits) {
      const place = describeHit(hit);
      if (place === null) continue; // its chat or room is gone
      const id = hitKey(kind, hit);
      const age = formatRelativeAgeShort(kind === "chat" ? hit.createdAt : hit.created_at, relativeNow);
      data[id] = {
        type: "file",
        label: place,
        component: (
          <HitRow
            hit={hit}
            terms={terms}
            place={place}
            age={age}
            onPick={onPick}
            fontFamily={fontFamily}
            color={color}
          />
        ),
      };
      root.push(id);
    }
    return { data, root };
  }, [search.hits, kind, terms, describeHit, onPick, relativeNow, fontFamily, color]);

  if (search.status === "idle") return null;
  const settled = search.status === "done" || search.status === "error";
  return (
    <div data-testid={`side-menu-${kind}-message-results`} style={{ display: "flex", flexDirection: "column", flexShrink: 0 }}>
      <div
        data-testid="side-menu-messages-title"
        style={{
          padding: "10px 0 4px 4px",
          fontSize: 11,
          fontFamily,
          textTransform: "uppercase",
          letterSpacing: "1.5px",
          color,
          opacity: 0.35,
          userSelect: "none",
        }}
      >
        {t("side_menu.messages")}
      </div>
      {explorer.root.length > 0 ? (
        <Explorer
          data={explorer.data}
          root={explorer.root}
          draggable={false}
          style={{ width: "100%", fontSize: 13, flexShrink: 0 }}
        />
      ) : (
        <div
          data-testid="side-menu-messages-empty"
          style={{ padding: "4px 8px 12px", fontSize: 12, fontFamily, color, opacity: 0.4, userSelect: "none" }}
        >
          {!settled
            ? t("side_menu.searching_messages")
            : search.status === "error"
              ? t("side_menu.message_search_failed")
              : t("side_menu.no_messages_found")}
        </div>
      )}
      {settled && search.truncated && explorer.root.length > 0 ? (
        <div style={{ padding: "4px 8px 12px", fontSize: 11, fontFamily, color, opacity: 0.35, userSelect: "none" }}>
          {t("side_menu.messages_truncated")}
        </div>
      ) : null}
    </div>
  );
}

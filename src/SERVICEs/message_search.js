import { getChatsStore } from "./chat_storage";
import { isRoomsAvailable, roomsClient } from "./rooms_store";

/* Message search (#592). The side menu's search field finds individual
   messages, not only chat and room titles.

   Chats: Main searches chats.db (window.chatStorageAPI.searchMessages); a
   chat whose messages the renderer holds in memory (the open chat, or every
   chat in a build without the IPC store) is searched here instead, so a
   message that has not reached the disk yet is found too, and that chat's
   Main hits are dropped. Rooms: Main searches rooms.db
   (window.roomAPI.searchMessages).

   Both Main replies are CLOSED shapes (BC-592-01, BC-592-02): any other key,
   or a field of the wrong type, fails the whole reply rather than drawing a
   half-understood row. */

export const MESSAGE_SEARCH_LIMIT = 50;
const MAX_TERMS = 8;
const MAX_QUERY_CHARS = 200;
const EXCERPT_BEFORE = 40;
const EXCERPT_CHARS = 200;

const CHAT_HIT_KEYS = ["chatId", "createdAt", "excerpt", "messageId", "role"];
const ROOM_HIT_KEYS = [
  "created_at",
  "excerpt",
  "room_id",
  "sender_member_id",
  "sender_name",
  "seq",
  "thread_root",
];
const REPLY_KEYS = ["hits", "truncated"];

/* Terms: the query's words, lower-cased, each once, at most eight. */
export const toSearchTerms = (query) => {
  const seen = new Set();
  const terms = [];
  for (const raw of String(query ?? "").trim().toLowerCase().split(/\s+/)) {
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    terms.push(raw);
    if (terms.length === MAX_TERMS) break;
  }
  return terms;
};

/* One Latin letter would match nearly every message; one CJK character is
   already a word. */
export const isSearchableQuery = (query) => {
  const q = String(query ?? "").trim();
  if (!q || q.length > MAX_QUERY_CHARS) return false;
  return q.length >= 2 || /[^ -~]/.test(q);
};

export const matchesAllTerms = (text, terms) => {
  if (typeof text !== "string" || !terms.length) return false;
  const lower = text.toLowerCase();
  return terms.every((term) => lower.includes(term));
};

/* Same excerpt Main builds: one line, from a little before the first match. */
export const buildExcerpt = (text, terms) => {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  const lower = flat.toLowerCase();
  let first = -1;
  for (const term of terms) {
    const at = lower.indexOf(term);
    if (at >= 0 && (first < 0 || at < first)) first = at;
  }
  const start = first > EXCERPT_BEFORE ? first - EXCERPT_BEFORE : 0;
  const end = Math.min(flat.length, start + EXCERPT_CHARS);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
};

/* The excerpt cut into plain and matched parts, for drawing the matches. */
export const splitExcerpt = (excerpt, terms) => {
  const text = String(excerpt || "");
  const lower = text.toLowerCase();
  const marks = [];
  for (const term of terms) {
    if (!term) continue;
    let at = lower.indexOf(term);
    while (at >= 0) {
      marks.push([at, at + term.length]);
      at = lower.indexOf(term, at + term.length);
    }
  }
  marks.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const parts = [];
  let cursor = 0;
  for (const [from, to] of marks) {
    if (to <= cursor) continue;
    const start = Math.max(from, cursor);
    if (start > cursor) parts.push({ text: text.slice(cursor, start), match: false });
    const last = parts[parts.length - 1];
    if (last?.match && start === cursor) last.text += text.slice(start, to);
    else parts.push({ text: text.slice(start, to), match: true });
    cursor = to;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false });
  return parts;
};

const invalidReply = (what) => {
  const error = new Error(`message search: invalid ${what} reply`);
  error.code = "message_search_invalid_reply";
  return error;
};

const sameKeys = (value, keys) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const own = Object.keys(value).sort();
  return own.length === keys.length && own.every((key, i) => key === keys[i]);
};

const isText = (value) => typeof value === "string";
const isId = (value) => typeof value === "string" && value.length > 0;
const isTime = (value) => typeof value === "number" && Number.isFinite(value);
const isSeq = (value) => Number.isSafeInteger(value) && value > 0;

/* Strict consumers of the two Main replies. */
export const parseChatSearchReply = (reply) => {
  if (!sameKeys(reply, REPLY_KEYS) || !Array.isArray(reply.hits) || typeof reply.truncated !== "boolean") {
    throw invalidReply("chat");
  }
  for (const hit of reply.hits) {
    if (
      !sameKeys(hit, CHAT_HIT_KEYS) ||
      !isId(hit.chatId) ||
      !isId(hit.messageId) ||
      (hit.role !== "user" && hit.role !== "assistant") ||
      !isText(hit.excerpt) ||
      !isTime(hit.createdAt)
    ) {
      throw invalidReply("chat");
    }
  }
  return reply;
};

export const parseRoomSearchReply = (reply) => {
  if (!sameKeys(reply, REPLY_KEYS) || !Array.isArray(reply.hits) || typeof reply.truncated !== "boolean") {
    throw invalidReply("room");
  }
  for (const hit of reply.hits) {
    if (
      !sameKeys(hit, ROOM_HIT_KEYS) ||
      !isId(hit.room_id) ||
      !isSeq(hit.seq) ||
      !(hit.thread_root === null || isSeq(hit.thread_root)) ||
      !(hit.sender_member_id === null || isId(hit.sender_member_id)) ||
      !(hit.sender_name === null || isText(hit.sender_name)) ||
      !isText(hit.excerpt) ||
      !isTime(hit.created_at)
    ) {
      throw invalidReply("room");
    }
  }
  return reply;
};

const chatStorageApi = () =>
  typeof window !== "undefined" &&
  window.chatStorageAPI &&
  typeof window.chatStorageAPI.searchMessages === "function"
    ? window.chatStorageAPI
    : null;

/* Chat hits, newest first: { chatId, messageId, role, excerpt, createdAt }. */
export const searchChatMessages = async (query, { limit = MESSAGE_SEARCH_LIMIT } = {}) => {
  const terms = toSearchTerms(query);
  if (!terms.length) return { hits: [], truncated: false };
  const store = getChatsStore();
  const chatsById = store?.chatsById || {};

  const local = [];
  const inMemory = new Set();
  for (const chat of Object.values(chatsById)) {
    const messages = Array.isArray(chat?.messages) ? chat.messages : [];
    if (!messages.length) continue;
    inMemory.add(chat.id);
    for (const message of messages) {
      if (message?.role !== "user" && message?.role !== "assistant") continue;
      if (typeof message.id !== "string" || !message.id) continue;
      if (!matchesAllTerms(message.content, terms)) continue;
      local.push({
        chatId: chat.id,
        messageId: message.id,
        role: message.role,
        excerpt: buildExcerpt(message.content, terms),
        createdAt: Number.isFinite(message.createdAt) ? message.createdAt : 0,
      });
    }
  }

  let stored = { hits: [], truncated: false };
  const api = chatStorageApi();
  if (api) {
    stored = parseChatSearchReply(await api.searchMessages({ query: String(query).trim(), limit }));
  }
  const hits = [
    ...local,
    ...stored.hits.filter((hit) => !inMemory.has(hit.chatId) && chatsById[hit.chatId]),
  ].sort((a, b) => b.createdAt - a.createdAt);
  return {
    hits: hits.slice(0, limit),
    truncated: stored.truncated || hits.length > limit,
  };
};

/* Room hits, newest first, as Main sends them. */
export const searchRoomMessages = async (query, { limit = MESSAGE_SEARCH_LIMIT } = {}) => {
  if (!toSearchTerms(query).length || !isRoomsAvailable()) return { hits: [], truncated: false };
  return parseRoomSearchReply(await roomsClient.searchMessages(String(query).trim(), { limit }));
};

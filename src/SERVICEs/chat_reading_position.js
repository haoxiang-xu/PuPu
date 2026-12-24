/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
/*  chat_reading_position                                                         */
/*                                                                                */
/*  Where the reader was in each chat, so a chat opens where it was left: at the  */
/*  bottom when they were at the bottom, on the same line of the same message     */
/*  when they were reading further up.                                            */
/*                                                                                */
/*  A position is the message at the top of the view and how far its top sat     */
/*  from the view's top, or "at the bottom". Kept in memory as the reader        */
/*  scrolls and written to localStorage after a short pause (and when the page   */
/*  goes away), so a restart opens the same way.                                  */
/*                                                                                */
/*  Stored shape: { version: 1, positions: { "<chatId>": { messageId, offset,     */
/*  atBottom } } }                                                                */
/*  VERSIONED and fail-closed: another version, a missing one or non-JSON reads   */
/*  as empty; an entry with a bad chat id, message id, offset or atBottom is     */
/*  dropped, and so is any other field. At most POSITION_LIMIT chats are kept,   */
/*  the most recently read. A position that no longer matches its chat (the      */
/*  message is gone) is the reader's to ignore: the chat then opens as if it     */
/*  had none.                                                                     */
/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

export const CHAT_READING_POSITION_STORAGE_KEY = "pupu.chats.reading_position.v1";
const POSITIONS_VERSION = 1;
export const POSITION_LIMIT = 300;
const PERSIST_DELAY_MS = 400;
/* Far more than any view is tall: an offset past it is not a reading position. */
const MAX_OFFSET_PX = 100000;
const ID_RE = /^[^\s]{1,200}$/;
const ENTRY_KEYS = ["messageId", "offset", "atBottom"];

const validId = (value) => typeof value === "string" && ID_RE.test(value);

/* One entry, as it is stored, or null when it is not one. */
export const sanitizeChatReadingPosition = (raw) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length !== ENTRY_KEYS.length) return null;
  if (!ENTRY_KEYS.every((key) => keys.includes(key))) return null;
  if (typeof raw.atBottom !== "boolean") return null;
  if (!validId(raw.messageId)) return null;
  if (!Number.isFinite(raw.offset) || Math.abs(raw.offset) > MAX_OFFSET_PX) {
    return null;
  }
  return {
    messageId: raw.messageId,
    offset: Math.round(raw.offset),
    atBottom: raw.atBottom,
  };
};

export const sanitizeChatReadingPositions = (raw) => {
  const out = new Map();
  if (!raw || typeof raw !== "object" || raw.version !== POSITIONS_VERSION) {
    return out;
  }
  const positions = raw.positions;
  if (!positions || typeof positions !== "object" || Array.isArray(positions)) {
    return out;
  }
  for (const [chatId, entry] of Object.entries(positions)) {
    if (!validId(chatId)) continue;
    const position = sanitizeChatReadingPosition(entry);
    if (position) out.set(chatId, position);
  }
  // Insertion order is age order: keep the newest.
  while (out.size > POSITION_LIMIT) out.delete(out.keys().next().value);
  return out;
};

const hasLocalStorage = () =>
  typeof window !== "undefined" && !!window.localStorage;

/* chatId → position, least recently read first. Read from storage once. */
let positions = null;
let persistTimer = null;

const loadPositions = () => {
  if (positions) return positions;
  positions = new Map();
  if (!hasLocalStorage()) return positions;
  try {
    positions = sanitizeChatReadingPositions(
      JSON.parse(
        window.localStorage.getItem(CHAT_READING_POSITION_STORAGE_KEY) || "null",
      ),
    );
  } catch (_error) {
    positions = new Map();
  }
  return positions;
};

/** Write the positions now: what a pending pause would have written. */
export const flushChatReadingPositions = () => {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (!positions || !hasLocalStorage()) return;
  try {
    window.localStorage.setItem(
      CHAT_READING_POSITION_STORAGE_KEY,
      JSON.stringify({
        version: POSITIONS_VERSION,
        positions: Object.fromEntries(positions),
      }),
    );
  } catch (_error) {
    // storage full or unavailable: the positions still hold for this session
  }
};

const onPageHide = () => flushChatReadingPositions();
let unloadHooked = false;

const schedulePersist = () => {
  if (typeof window === "undefined") return;
  if (!unloadHooked) {
    unloadHooked = true;
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onPageHide);
  }
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(flushChatReadingPositions, PERSIST_DELAY_MS);
};

/** Where the reader was in this chat, or null. */
export const readChatReadingPosition = (chatId) =>
  validId(chatId) ? loadPositions().get(chatId) || null : null;

/** Remember where the reader is in this chat. */
export const writeChatReadingPosition = (chatId, position) => {
  if (!validId(chatId)) return;
  const next = sanitizeChatReadingPosition(position);
  if (!next) return;
  const map = loadPositions();
  const previous = map.get(chatId);
  if (
    previous &&
    previous.messageId === next.messageId &&
    previous.offset === next.offset &&
    previous.atBottom === next.atBottom
  ) {
    return;
  }
  map.delete(chatId);
  map.set(chatId, next);
  while (map.size > POSITION_LIMIT) map.delete(map.keys().next().value);
  schedulePersist();
};

/* Tests only: forget the in-memory state so the next read is from storage. */
export const __resetChatReadingPositionsForTests = () => {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = null;
  positions = null;
};

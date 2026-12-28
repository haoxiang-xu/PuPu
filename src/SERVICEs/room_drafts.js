import {
  detectLikelySecretAssignment,
  hasSecretCaptureSyntax,
} from "../PAGEs/chat/hooks/secret_capture";

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
/*  room_drafts                                                                   */
/*                                                                                */
/*  What is typed in a room's composer, kept per room (#600), the way each chat   */
/*  keeps its own draft: open another room and its own draft comes back; go back  */
/*  and yours is still there. A thread's composer keeps its own, apart from the   */
/*  room's ("<room_id>#t<seq>").                                                  */
/*                                                                                */
/*  Text is kept in memory and written to localStorage after a short pause, so a  */
/*  restart brings it back. The quotes waiting to be sent are kept in memory      */
/*  only: they name messages by seq, and the text is what matters after a         */
/*  restart. Files never wait here: they are uploaded to Main on drop, and the    */
/*  composer takes them back when another room opens.                             */
/*                                                                                */
/*  Text that looks like a secret ({{secret:...}} or a credential) stays in       */
/*  memory but is never written to disk, the same rule the chats' drafts follow.  */
/*                                                                                */
/*  Stored shape: { version: 1, drafts: { "<key>": "<text>", ... } }              */
/*  CLOSED: another version, a missing one or non-JSON reads as empty; a key      */
/*  that is not a room draft key or a value that is not a non-empty string is    */
/*  dropped; at most DRAFT_LIMIT drafts, the most recently written kept.          */
/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

export const ROOM_DRAFTS_STORAGE_KEY = "pupu.rooms.drafts.v1";
const DRAFTS_VERSION = 1;
export const DRAFT_LIMIT = 100;
/* Longer than a room message may be (TEXT_LIMIT_BYTES), so a draft is never
   cut; anything past this is not a draft anyone is writing by hand. */
export const DRAFT_TEXT_MAX_CHARS = 64 * 1024;
const PERSIST_DELAY_MS = 250;

const KEY_RE = /^[A-Za-z0-9_.:-]{1,160}(?:#t\d{1,12})?$/;

/** The draft key of a room, or of one of its threads. "" when there is no room. */
export const roomDraftKey = (roomId, threadRoot = null) => {
  if (typeof roomId !== "string" || !roomId) return "";
  const key = Number.isInteger(threadRoot) ? `${roomId}#t${threadRoot}` : roomId;
  return KEY_RE.test(key) ? key : "";
};

const roomOfKey = (key) => key.replace(/#t\d+$/, "");

export const draftTextIsSecret = (text) =>
  hasSecretCaptureSyntax(text) || detectLikelySecretAssignment(text);

export const sanitizeRoomDrafts = (raw) => {
  const out = new Map();
  if (!raw || typeof raw !== "object" || raw.version !== DRAFTS_VERSION) return out;
  const drafts = raw.drafts;
  if (!drafts || typeof drafts !== "object" || Array.isArray(drafts)) return out;
  for (const [key, text] of Object.entries(drafts)) {
    if (!KEY_RE.test(key)) continue;
    if (typeof text !== "string" || !text || text.length > DRAFT_TEXT_MAX_CHARS) continue;
    if (draftTextIsSecret(text)) continue;
    out.set(key, text);
  }
  // Insertion order is age order: keep the newest.
  while (out.size > DRAFT_LIMIT) out.delete(out.keys().next().value);
  return out;
};

const hasLocalStorage = () => typeof window !== "undefined" && !!window.localStorage;

/* key → text, oldest written first. Read from storage once, on first use. */
let texts = null;
/* key → quotes, in memory only. */
const quotes = new Map();
let persistTimer = null;

const loadTexts = () => {
  if (texts) return texts;
  texts = new Map();
  if (!hasLocalStorage()) return texts;
  try {
    texts = sanitizeRoomDrafts(
      JSON.parse(window.localStorage.getItem(ROOM_DRAFTS_STORAGE_KEY) || "null"),
    );
  } catch (_error) {
    texts = new Map();
  }
  return texts;
};

/** Write the drafts now: what a pending pause would have written. */
export const flushRoomDrafts = () => {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (!texts || !hasLocalStorage()) return;
  const drafts = {};
  for (const [key, text] of texts) {
    if (!draftTextIsSecret(text)) drafts[key] = text;
  }
  try {
    if (Object.keys(drafts).length) {
      window.localStorage.setItem(
        ROOM_DRAFTS_STORAGE_KEY,
        JSON.stringify({ version: DRAFTS_VERSION, drafts }),
      );
    } else {
      window.localStorage.removeItem(ROOM_DRAFTS_STORAGE_KEY);
    }
  } catch (_error) {
    // storage full or unavailable: the drafts still hold for this session
  }
};

const onPageHide = () => flushRoomDrafts();
let unloadHooked = false;

const schedulePersist = () => {
  if (typeof window === "undefined") return;
  if (!unloadHooked) {
    unloadHooked = true;
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onPageHide);
  }
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(flushRoomDrafts, PERSIST_DELAY_MS);
};

export const readRoomDraftText = (key) => (key ? loadTexts().get(key) || "" : "");

export const writeRoomDraftText = (key, text) => {
  if (!key) return;
  const map = loadTexts();
  const next = typeof text === "string" ? text.slice(0, DRAFT_TEXT_MAX_CHARS) : "";
  if ((map.get(key) || "") === next) return;
  map.delete(key);
  if (next) {
    map.set(key, next);
    while (map.size > DRAFT_LIMIT) map.delete(map.keys().next().value);
  }
  schedulePersist();
};

const EMPTY_QUOTES = Object.freeze([]);

export const readRoomDraftQuotes = (key) => (key && quotes.get(key)) || EMPTY_QUOTES;

export const writeRoomDraftQuotes = (key, list) => {
  if (!key) return;
  if (Array.isArray(list) && list.length) quotes.set(key, list);
  else quotes.delete(key);
};

/** Drop every draft of rooms not in `roomIds` (deleted, or left). */
export const pruneRoomDrafts = (roomIds) => {
  const keep = new Set(Array.isArray(roomIds) ? roomIds : []);
  let changed = false;
  for (const key of [...loadTexts().keys()]) {
    if (!keep.has(roomOfKey(key))) {
      texts.delete(key);
      changed = true;
    }
  }
  for (const key of [...quotes.keys()]) {
    if (!keep.has(roomOfKey(key))) quotes.delete(key);
  }
  if (changed) schedulePersist();
};

/* Tests only: forget the in-memory state so the next read is from storage. */
export const __resetRoomDraftsForTests = () => {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = null;
  texts = null;
  quotes.clear();
};

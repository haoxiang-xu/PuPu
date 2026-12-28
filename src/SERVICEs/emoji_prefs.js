import { useSyncExternalStore } from "react";

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
/*  emoji_prefs                                                                   */
/*                                                                                */
/*  The emoji picker's Recent and Favorites (#598). Recent is what was picked     */
/*  lately, newest first; Favorites are the emoji you starred, in the order you   */
/*  starred them. Both are Fluent emoji keys (code points in hex joined by "-",   */
/*  see fluent_emoji.emojiKey), never glyphs, so a pick from the composer and a   */
/*  reaction pick count as the same emoji.                                        */
/*                                                                                */
/*  Shape: { version: 1, recent: ["1f600", ...], favorites: ["2764", ...] }        */
/*  Anything unusable reads as empty; keys that are not hex code points are       */
/*  dropped, duplicates keep their first place, and both lists are capped.        */
/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

export const EMOJI_PREFS_STORAGE_KEY = "emoji_prefs";
const PREFS_VERSION = 1;
export const RECENT_LIMIT = 32;
export const FAVORITES_LIMIT = 48;

const KEY_RE = /^[0-9a-f]{1,6}(?:-[0-9a-f]{1,6}){0,9}$/;

const EMPTY = Object.freeze({ recent: Object.freeze([]), favorites: Object.freeze([]) });

const hasLocalStorage = () => typeof window !== "undefined" && !!window.localStorage;

const cleanList = (list, limit) => {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const key of list) {
    if (typeof key !== "string" || !KEY_RE.test(key) || out.includes(key)) continue;
    out.push(key);
    if (out.length >= limit) break;
  }
  return out;
};

export const sanitizeEmojiPrefs = (raw) => {
  if (!raw || typeof raw !== "object" || raw.version !== PREFS_VERSION) return EMPTY;
  return {
    recent: cleanList(raw.recent, RECENT_LIMIT),
    favorites: cleanList(raw.favorites, FAVORITES_LIMIT),
  };
};

const read = () => {
  if (!hasLocalStorage()) return EMPTY;
  try {
    return sanitizeEmojiPrefs(JSON.parse(window.localStorage.getItem(EMOJI_PREFS_STORAGE_KEY) || "null"));
  } catch (_error) {
    return EMPTY;
  }
};

/* One parsed snapshot, shared by every picker until something changes, so
   useSyncExternalStore sees a stable value. */
let snapshot = null;
const listeners = new Set();

export const getEmojiPrefs = () => {
  if (snapshot === null) snapshot = read();
  return snapshot;
};

const emit = () => listeners.forEach((listener) => listener());

const write = (next) => {
  snapshot = next;
  if (hasLocalStorage()) {
    try {
      window.localStorage.setItem(
        EMOJI_PREFS_STORAGE_KEY,
        JSON.stringify({ version: PREFS_VERSION, recent: next.recent, favorites: next.favorites }),
      );
    } catch (_error) {
      // storage full or unavailable: the lists still hold for this session
    }
  }
  emit();
};

/* Another window wrote the lists: read them again. */
const onStorage = (event) => {
  if (event.key !== null && event.key !== EMOJI_PREFS_STORAGE_KEY) return;
  snapshot = null;
  emit();
};

export const subscribeEmojiPrefs = (listener) => {
  if (listeners.size === 0 && typeof window !== "undefined") window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
};

/* A pick: the emoji moves to the front of Recent. */
export const recordRecentEmoji = (key) => {
  if (typeof key !== "string" || !KEY_RE.test(key)) return;
  const prev = getEmojiPrefs();
  if (prev.recent[0] === key) return;
  write({ ...prev, recent: [key, ...prev.recent.filter((k) => k !== key)].slice(0, RECENT_LIMIT) });
};

/* Star or unstar. A new favorite goes to the end, so the ones you set up
   first keep their place. Past the cap a new star is refused. */
export const toggleFavoriteEmoji = (key) => {
  if (typeof key !== "string" || !KEY_RE.test(key)) return false;
  const prev = getEmojiPrefs();
  if (prev.favorites.includes(key)) {
    write({ ...prev, favorites: prev.favorites.filter((k) => k !== key) });
    return false;
  }
  if (prev.favorites.length >= FAVORITES_LIMIT) return false;
  write({ ...prev, favorites: [...prev.favorites, key] });
  return true;
};

export const useEmojiPrefs = () => useSyncExternalStore(subscribeEmojiPrefs, getEmojiPrefs, () => EMPTY);

/* Tests only: forget the cached snapshot after poking localStorage. */
export const __resetEmojiPrefsCacheForTests = () => {
  snapshot = null;
};

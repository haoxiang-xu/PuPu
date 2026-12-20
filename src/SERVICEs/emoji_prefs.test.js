import { act, renderHook } from "@testing-library/react";
import {
  EMOJI_PREFS_STORAGE_KEY,
  FAVORITES_LIMIT,
  RECENT_LIMIT,
  __resetEmojiPrefsCacheForTests,
  getEmojiPrefs,
  recordRecentEmoji,
  sanitizeEmojiPrefs,
  toggleFavoriteEmoji,
  useEmojiPrefs,
} from "./emoji_prefs";

const stored = () => JSON.parse(window.localStorage.getItem(EMOJI_PREFS_STORAGE_KEY));
const restart = () => __resetEmojiPrefsCacheForTests();

beforeEach(() => {
  window.localStorage.clear();
  restart();
});

describe("emoji prefs (#598)", () => {
  test("a pick goes to the front of Recent, once, and survives a restart", () => {
    recordRecentEmoji("1f600");
    recordRecentEmoji("2764");
    recordRecentEmoji("1f600");
    expect(getEmojiPrefs().recent).toEqual(["1f600", "2764"]);
    expect(stored()).toEqual({ version: 1, recent: ["1f600", "2764"], favorites: [] });
    restart();
    expect(getEmojiPrefs().recent).toEqual(["1f600", "2764"]);
  });

  test("Recent is capped, oldest dropped", () => {
    for (let i = 0; i < RECENT_LIMIT + 5; i += 1) recordRecentEmoji((0x1f600 + i).toString(16));
    const { recent } = getEmojiPrefs();
    expect(recent).toHaveLength(RECENT_LIMIT);
    expect(recent[0]).toBe((0x1f600 + RECENT_LIMIT + 4).toString(16));
    expect(recent).not.toContain("1f600");
  });

  test("star then unstar; new favorites go last; the cap refuses more", () => {
    expect(toggleFavoriteEmoji("2764")).toBe(true);
    expect(toggleFavoriteEmoji("1f44d")).toBe(true);
    expect(getEmojiPrefs().favorites).toEqual(["2764", "1f44d"]);
    expect(toggleFavoriteEmoji("2764")).toBe(false);
    expect(getEmojiPrefs().favorites).toEqual(["1f44d"]);
    restart();
    expect(getEmojiPrefs().favorites).toEqual(["1f44d"]);
    for (let i = 0; i < FAVORITES_LIMIT + 3; i += 1) toggleFavoriteEmoji((0x1f300 + i).toString(16));
    expect(getEmojiPrefs().favorites).toHaveLength(FAVORITES_LIMIT);
    expect(getEmojiPrefs().favorites[0]).toBe("1f44d");
  });

  test("glyphs, junk and bad payloads are refused or read as empty", () => {
    recordRecentEmoji("😀");
    recordRecentEmoji("");
    recordRecentEmoji(null);
    expect(toggleFavoriteEmoji("<img>")).toBe(false);
    expect(getEmojiPrefs()).toEqual({ recent: [], favorites: [] });
    expect(window.localStorage.getItem(EMOJI_PREFS_STORAGE_KEY)).toBeNull();

    expect(sanitizeEmojiPrefs(null)).toEqual({ recent: [], favorites: [] });
    expect(sanitizeEmojiPrefs({ version: 2, recent: ["1f600"], favorites: [] })).toEqual({ recent: [], favorites: [] });
    expect(sanitizeEmojiPrefs({ recent: ["1f600"], favorites: [] })).toEqual({ recent: [], favorites: [] });
    expect(
      sanitizeEmojiPrefs({
        version: 1,
        recent: ["1f600", 42, "1F600", "😀", "1f600", "1f468-200d-1f4bb", "x".repeat(10)],
        favorites: "2764",
        extra: true,
      }),
    ).toEqual({ recent: ["1f600", "1f468-200d-1f4bb"], favorites: [] });

    window.localStorage.setItem(EMOJI_PREFS_STORAGE_KEY, "{not json");
    restart();
    expect(getEmojiPrefs()).toEqual({ recent: [], favorites: [] });
    recordRecentEmoji("1f600");
    expect(stored()).toEqual({ version: 1, recent: ["1f600"], favorites: [] });
  });

  test("every open picker sees a star at once, and another window's write", () => {
    const { result } = renderHook(() => useEmojiPrefs());
    expect(result.current.favorites).toEqual([]);
    act(() => {
      toggleFavoriteEmoji("2764");
    });
    expect(result.current.favorites).toEqual(["2764"]);
    act(() => {
      window.localStorage.setItem(
        EMOJI_PREFS_STORAGE_KEY,
        JSON.stringify({ version: 1, recent: ["1f44d"], favorites: ["2764", "1f600"] }),
      );
      window.dispatchEvent(new StorageEvent("storage", { key: EMOJI_PREFS_STORAGE_KEY }));
    });
    expect(result.current).toEqual({ recent: ["1f44d"], favorites: ["2764", "1f600"] });
  });
});

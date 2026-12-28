import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import fs from "fs";
import path from "path";
import { LocaleContext } from "../../CONTAINERs/config/context";
import ChatInput from "../chat-input/chat_input";
import { __resetEmojiPrefsCacheForTests, getEmojiPrefs } from "../../SERVICEs/emoji_prefs";
import {
  FLUENT_EMOJI,
  FLUENT_EMOJI_GROUPS,
  emojiKey,
  findFluentEmoji,
  fluentEmojiSrc,
  splitFluentEmoji,
} from "./fluent_emoji";

const ASSET_DIR = path.join(__dirname, "..", "..", "..", "public", "emoji", "fluent3d");

describe("Fluent emoji set", () => {
  test("every indexed emoji has its picture, and nothing else ships", () => {
    const files = new Set(fs.readdirSync(ASSET_DIR).filter((f) => f.endsWith(".webp")));
    expect(FLUENT_EMOJI.length).toBe(1595);
    expect(files.size).toBe(FLUENT_EMOJI.length);
    FLUENT_EMOJI.forEach((e) => expect(files.has(`${e.key}.webp`)).toBe(true));
    expect(fs.readFileSync(path.join(ASSET_DIR, "LICENSE.txt"), "utf8")).toMatch(/MIT License/);
  });

  test("keys and lookups ignore the emoji variation selector", () => {
    expect(emojiKey("❤️")).toBe("2764");
    expect(findFluentEmoji("❤️")).toBe(findFluentEmoji("❤"));
    expect(findFluentEmoji("😀").name).toBe("grinning face");
    expect(FLUENT_EMOJI_GROUPS[findFluentEmoji("😀").group]).toBe("Smileys & Emotion");
    expect(fluentEmojiSrc("1f600")).toMatch(/emoji\/fluent3d\/1f600\.webp$/);
  });

  test("the picker lists Unicode's order: grinning face first", () => {
    expect(FLUENT_EMOJI[0].glyph).toBe("😀");
  });

  test("splits text into prose and the emoji Fluent draws", () => {
    const parts = splitFluentEmoji("hi 😀 ©2024 ❤️ 🏳️‍🌈 done");
    const drawn = parts.filter((p) => typeof p !== "string").map((p) => p.emoji.name);
    expect(drawn).toEqual(["grinning face", "red heart", "rainbow flag"]);
    expect(parts.filter((p) => typeof p === "string").join("|")).toBe("hi | ©2024 | | done");
  });

  test("an emoji it has no picture for stays text", () => {
    expect(splitFluentEmoji("ok 🇺🇸 👍🏽")).toEqual(["ok 🇺🇸 👍🏽"]);
  });
});

const Room = ({ onValue }) => {
  const [value, setValue] = useState("ab");
  return (
    <LocaleContext.Provider value={{ locale: "en", setLocale: () => {} }}>
      <ChatInput
        value={value}
        onChange={(v) => {
          setValue(v);
          onValue?.(v);
        }}
        onSend={() => {}}
        showAttachments={false}
        showCommands={false}
        singleLine
        fluentEmoji
      />
    </LocaleContext.Provider>
  );
};

describe("composer emoji picker", () => {
  beforeEach(() => {
    window.localStorage.clear();
    __resetEmojiPrefsCacheForTests();
  });

  test("inserts at the caret and stays open for the next pick", () => {
    const seen = [];
    render(<Room onValue={(v) => seen.push(v)} />);
    const textarea = screen.getByLabelText(/message/i, { selector: "textarea" });
    textarea.setSelectionRange(1, 1);
    fireEvent.click(screen.getByTestId("emoji-toggle"));
    fireEvent.click(screen.getByRole("button", { name: "grinning face" }));
    expect(seen[seen.length - 1]).toBe("a😀b");
    expect(screen.getByTestId("emoji-picker")).toBeTruthy();
  });

  test("search narrows by name and keyword; Escape closes", async () => {
    render(<Room />);
    fireEvent.click(screen.getByTestId("emoji-toggle"));
    fireEvent.change(screen.getByPlaceholderText("Search emoji"), { target: { value: "pizza" } });
    const names = screen.getAllByTestId("emoji-cell").map((b) => b.getAttribute("aria-label"));
    expect(names).toContain("pizza");
    expect(names.length).toBeLessThan(5);
    fireEvent.keyDown(document, { key: "Escape" });
    /* it animates out first, then unmounts */
    expect(screen.getByTestId("emoji-picker").getAttribute("data-open")).toBe("false");
    expect(screen.getByTestId("emoji-picker").style.opacity).toBe("0");
    await waitFor(() => expect(screen.queryByTestId("emoji-picker")).toBeNull());
  });

  test("the panel grows in from the button's corner, as the palette does", async () => {
    render(<Room />);
    fireEvent.click(screen.getByTestId("emoji-toggle"));
    const panel = screen.getByTestId("emoji-picker");
    expect(panel.style.transformOrigin).toBe("right bottom");
    await waitFor(() => expect(panel.style.opacity).toBe("1"));
    expect(panel.style.transform).toBe("none");
    expect(panel.style.transition).toMatch(/cubic-bezier\(0\.34, 1\.56, 0\.64, 1\)/);
  });

  test("the field draws typed emoji as Fluent over the kept character", () => {
    const { container } = render(<Room />);
    fireEvent.change(screen.getByLabelText(/message/i, { selector: "textarea" }), { target: { value: "hey 🍕" } });
    const glyph = container.querySelector('[data-fluent-emoji="1f355"]');
    expect(glyph).toBeTruthy();
    expect(glyph.textContent).toBe("🍕");
    expect(glyph.style.color).toBe("transparent");
  });

  test("the chat's own composer has no emoji button", () => {
    render(
      <LocaleContext.Provider value={{ locale: "en", setLocale: () => {} }}>
        <ChatInput value="" onChange={() => {}} onSend={() => {}} showAttachments={false} />
      </LocaleContext.Provider>,
    );
    expect(screen.queryByTestId("emoji-toggle")).toBeNull();
  });
});

describe("emoji picker Favorites and Recent (#598)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    __resetEmojiPrefsCacheForTests();
  });

  const keysIn = (id) =>
    Array.from(screen.getByTestId(`emoji-section-${id}`).querySelectorAll('[data-testid="emoji-cell"]')).map((b) =>
      b.getAttribute("data-emoji-key"),
    );

  test("empty at first: opens on smileys; the Favorites & recent entry explains itself", () => {
    render(<Room />);
    fireEvent.click(screen.getByTestId("emoji-toggle"));
    expect(screen.getByRole("button", { name: "Smileys & emotion" }).getAttribute("aria-pressed")).toBe("true");
    const rail = screen.getByTestId("emoji-rail");
    expect(rail.firstChild.getAttribute("aria-label")).toBe("Favorites & recent");
    fireEvent.click(rail.firstChild);
    expect(screen.getByTestId("emoji-frequent-empty")).toBeTruthy();
  });

  test("a pick is recorded; the open grid keeps its order; the next opening starts on Recent", async () => {
    render(<Room />);
    fireEvent.click(screen.getByTestId("emoji-toggle"));
    fireEvent.click(screen.getByRole("button", { name: "grinning face" }));
    fireEvent.change(screen.getByPlaceholderText("Search emoji"), { target: { value: "pizza" } });
    fireEvent.click(screen.getByRole("button", { name: "pizza" }));
    expect(getEmojiPrefs().recent).toEqual(["1f355", "1f600"]);

    /* still open: the rail entry shows this opening's Recent, read when it opened */
    fireEvent.click(screen.getByTestId("emoji-rail").firstChild);
    expect(screen.getByTestId("emoji-frequent-empty")).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("emoji-picker")).toBeNull());
    fireEvent.click(screen.getByTestId("emoji-toggle"));
    expect(screen.getByTestId("emoji-rail").firstChild.getAttribute("aria-pressed")).toBe("true");
    expect(keysIn("recent")).toEqual(["1f355", "1f600"]);
    expect(screen.queryByTestId("emoji-section-favorites")).toBeNull();

    /* picking from Recent does not move the cells under the pointer */
    fireEvent.click(screen.getByRole("button", { name: "grinning face" }));
    expect(getEmojiPrefs().recent).toEqual(["1f600", "1f355"]);
    expect(keysIn("recent")).toEqual(["1f355", "1f600"]);
  });

  test("the star and right-click favorite an emoji without picking it; Favorites lead, not repeated in Recent", () => {
    window.localStorage.setItem("emoji_prefs", JSON.stringify({ version: 1, recent: ["1f603", "1f600"], favorites: [] }));
    const seen = [];
    render(<Room onValue={(v) => seen.push(v)} />);
    fireEvent.click(screen.getByTestId("emoji-toggle"));
    fireEvent.click(screen.getByRole("button", { name: "Smileys & emotion" }));

    const wrap = screen.getByRole("button", { name: "grinning face" }).parentElement;
    fireEvent.mouseEnter(wrap);
    const star = wrap.querySelector('[data-testid="emoji-favorite"]');
    expect(star.getAttribute("aria-label")).toBe("Add to favorites");
    expect(star.style.opacity).toBe("1");
    fireEvent.click(star);
    fireEvent.contextMenu(screen.getByRole("button", { name: "red heart" }));
    expect(getEmojiPrefs().favorites).toEqual(["1f600", "2764"]);
    expect(star.getAttribute("aria-label")).toBe("Remove from favorites");
    expect(seen).toEqual([]);
    expect(getEmojiPrefs().recent).toEqual(["1f603", "1f600"]);

    fireEvent.click(screen.getByTestId("emoji-rail").firstChild);
    expect(keysIn("favorites")).toEqual(["1f600", "2764"]);
    expect(keysIn("recent")).toEqual(["1f603"]);

    /* unstar from the Favorites section */
    fireEvent.contextMenu(screen.getByTestId("emoji-section-favorites").querySelector('[data-emoji-key="2764"]'));
    expect(getEmojiPrefs().favorites).toEqual(["1f600"]);
    expect(keysIn("favorites")).toEqual(["1f600"]);
  });
});

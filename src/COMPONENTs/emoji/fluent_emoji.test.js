import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import fs from "fs";
import path from "path";
import { LocaleContext } from "../../CONTAINERs/config/context";
import ChatInput from "../chat-input/chat_input";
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

  test("search narrows by name and keyword; Escape closes", () => {
    render(<Room />);
    fireEvent.click(screen.getByTestId("emoji-toggle"));
    fireEvent.change(screen.getByPlaceholderText("Search emoji"), { target: { value: "pizza" } });
    const names = screen.getAllByTestId("emoji-cell").map((b) => b.getAttribute("aria-label"));
    expect(names).toContain("pizza");
    expect(names.length).toBeLessThan(5);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("emoji-picker")).toBeNull();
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

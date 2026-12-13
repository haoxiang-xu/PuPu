import React from "react";
import { render, fireEvent } from "@testing-library/react";
import TextField, { FloatingTextField } from "./textfield";
import { ConfigContext } from "../../CONTAINERs/config/context";

/* Long drafts: the dyed mirror must follow the textarea, and an emptied
   field must not ease its height down under its text (#484). */
const wrap = (node) => <ConfigContext.Provider value={{ theme: {}, onThemeMode: "light_mode" }}>{node}</ConfigContext.Provider>;
const box = (container) => container.querySelector("textarea").parentElement;
const mirror = (container) => container.querySelector("[data-textfield-overlay]");
const floating = (value, extra = {}) => wrap(
  <FloatingTextField value={value} set_value={() => {}} min_rows={1} max_display_rows={3} overlay_render={(v) => v} {...extra} />,
);

test("the mirror takes the textarea's scroll when it remounts after an IME composition", () => {
  const { container, rerender } = render(floating("a\nb\nc\nd\ne\nf"));
  const ta = container.querySelector("textarea");
  Object.defineProperty(ta, "scrollTop", { configurable: true, get: () => 84, set: () => {} });
  fireEvent.compositionStart(ta);
  expect(mirror(container)).toBeNull();
  fireEvent.compositionEnd(ta);
  rerender(floating("a\nb\nc\nd\ne\nf中文"));
  expect(mirror(container).scrollTop).toBe(84);
});

test("the mirror keeps a draft's trailing empty line, as the textarea does", () => {
  const { container } = render(floating("a\n"));
  expect(mirror(container).textContent).toBe("a\n\n");
});

test("emptying a field snaps its height; typing eases it again", () => {
  const { container, rerender } = render(floating("a\nb\nc"));
  expect(box(container).style.transition).toContain("height");
  rerender(floating(""));
  expect(box(container).style.transition).not.toContain("height");
  rerender(floating("x"));
  expect(box(container).style.transition).toContain("height");
});

test("the plain TextField snaps when emptied too", () => {
  const field = (value) => wrap(<TextField value={value} set_value={() => {}} min_rows={1} max_display_rows={3} />);
  const { container, rerender } = render(field("a\nb"));
  const main = () => container.querySelector("textarea").closest("div[style*='overflow: hidden']");
  expect(main().style.transition).toContain("height");
  rerender(field(""));
  expect(main().style.transition).not.toContain("height");
});

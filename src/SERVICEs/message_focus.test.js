import {
  clearMessageFocus,
  getMessageFocusRequest,
  cancelMessageMark,
  markMessageNode,
  MESSAGE_MARK_MS,
  requestMessageFocus,
  subscribeMessageFocus,
} from "./message_focus";

describe("message focus request (#592)", () => {
  test("each request gets a new nonce; clear only takes the request it names", () => {
    const listener = jest.fn();
    const unsubscribe = subscribeMessageFocus(listener);
    const first = requestMessageFocus({ scope: "chat", chatId: "c", messageId: "m" });
    const second = requestMessageFocus({ scope: "chat", chatId: "c", messageId: "m" });
    expect(second).toBe(first + 1);
    expect(getMessageFocusRequest()).toEqual({ scope: "chat", chatId: "c", messageId: "m", nonce: second });
    clearMessageFocus(first);
    expect(getMessageFocusRequest()?.nonce).toBe(second);
    clearMessageFocus(second);
    expect(getMessageFocusRequest()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(3);
    unsubscribe();
  });

  test("a jump lands with the minimap's side line, not a background wash", () => {
    jest.useFakeTimers();
    try {
      const row = document.createElement("div");
      row.animate = jest.fn();
      document.body.appendChild(row);
      expect(markMessageNode(row, { color: "rgba(0,122,255,0.85)" })).toBe(row);
      expect(row.classList.contains("pupu-mm-flash")).toBe(true);
      expect(row.style.getPropertyValue("--pupu-mm-flash")).toBe("rgba(0,122,255,0.85)");
      expect(row.animate).not.toHaveBeenCalled();
      expect(row.style.backgroundColor).toBe("");
      expect(document.querySelector("style[data-pupu-message-mark]")?.textContent).toContain(
        ".pupu-mm-flash::before",
      );
      jest.advanceTimersByTime(MESSAGE_MARK_MS);
      expect(row.classList.contains("pupu-mm-flash")).toBe(false);
      row.remove();
    } finally {
      jest.useRealTimers();
    }
  });

  test("a row's named side wins, a user message is marked on its bubble, one line at a time", () => {
    const member = document.createElement("div");
    const gutter = document.createElement("div");
    gutter.setAttribute("data-mm-flash-side", "gutter");
    member.appendChild(gutter);
    expect(markMessageNode(member, { color: "red" })).toBe(gutter);
    expect(member.classList.contains("pupu-mm-flash")).toBe(false);

    const user = document.createElement("div");
    const bubble = document.createElement("div");
    bubble.style.borderRadius = "12px";
    user.appendChild(bubble);
    expect(markMessageNode(user, { color: "red", role: "user" })).toBe(bubble);
    expect(bubble.getAttribute("data-mm-flash-side")).toBe("right");
    // The second jump took the line off the first message.
    expect(gutter.classList.contains("pupu-mm-flash")).toBe(false);
    cancelMessageMark();
    expect(bubble.classList.contains("pupu-mm-flash")).toBe(false);
    expect(markMessageNode(null, { color: "red" })).toBeNull();
  });
});

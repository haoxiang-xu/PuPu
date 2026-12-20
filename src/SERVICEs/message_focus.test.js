import {
  clearMessageFocus,
  getMessageFocusRequest,
  messageFlashColor,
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

  test("the flash is the rooms' quote-jump wash", () => {
    expect(messageFlashColor(true)).toBe("rgba(122,162,255,0.16)");
    expect(messageFlashColor(false)).toBe("rgba(59,99,216,0.09)");
  });
});

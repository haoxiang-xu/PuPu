import {
  getChatOpenLanding,
  recordChatOpenLanding,
  resolveChatOpenLanding,
} from "./chat_open_landing";

const msg = (id, role) => ({ id, role });
const LIST = [
  msg("u1", "user"),
  msg("a1", "assistant"),
  msg("u2", "user"),
  msg("a2", "assistant"),
  msg("u3", "user"),
  msg("a3", "assistant"),
];

describe("chat_open_landing (#597)", () => {
  test("nothing unread lands on the last message, with no unread part", () => {
    expect(resolveChatOpenLanding(LIST, { unreadCount: 0 })).toEqual({
      landIndex: 5,
      unreadStartIndex: -1,
    });
    expect(resolveChatOpenLanding(LIST, null)).toEqual({
      landIndex: 5,
      unreadStartIndex: -1,
    });
  });

  test("the stored start message wins while it is still there", () => {
    expect(
      resolveChatOpenLanding(LIST, { unreadCount: 1, unreadFromMessageId: "a1" }),
    ).toEqual({ landIndex: 1, unreadStartIndex: 1 });
  });

  test("without a start (or a gone one) it counts replies back from the end", () => {
    expect(resolveChatOpenLanding(LIST, { unreadCount: 1 })).toEqual({
      landIndex: 5,
      unreadStartIndex: 5,
    });
    expect(
      resolveChatOpenLanding(LIST, { unreadCount: 2, unreadFromMessageId: "gone" }),
    ).toEqual({ landIndex: 3, unreadStartIndex: 3 });
    // more unread than replies: the first reply
    expect(resolveChatOpenLanding(LIST, { unreadCount: 9 })).toEqual({
      landIndex: 1,
      unreadStartIndex: 1,
    });
  });

  test("no reply to count falls back to the last message; empty lands nowhere", () => {
    expect(
      resolveChatOpenLanding([msg("u1", "user")], { unreadCount: 1 }),
    ).toEqual({ landIndex: 0, unreadStartIndex: 0 });
    expect(resolveChatOpenLanding([], { unreadCount: 3 })).toEqual({
      landIndex: -1,
      unreadStartIndex: -1,
    });
  });

  test("each opening is a new landing; bad input is normalized", () => {
    const first = recordChatOpenLanding("chat-1", { unreadCount: 2, unreadFromMessageId: "a1" });
    const second = recordChatOpenLanding("chat-1", { unreadCount: -1, unreadFromMessageId: 5 });
    expect(second.nonce).toBeGreaterThan(first.nonce);
    expect(second).toMatchObject({ chatId: "chat-1", unreadCount: 0, unreadFromMessageId: null });
    expect(getChatOpenLanding()).toBe(second);
    expect(recordChatOpenLanding("", {})).toBeNull();
  });
});

import {
  getChatOpenLanding,
  recordChatOpenLanding,
  resolveChatOpenLanding,
  resolveChatOpenTarget,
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

describe("where a chat opens (#655)", () => {
  const unread = { unreadCount: 2, unreadFromMessageId: "a2" };

  test("nothing saved and nothing unread: the bottom", () => {
    expect(resolveChatOpenTarget(LIST, null, null)).toEqual({ target: null, unreadStartIndex: -1 });
  });

  test("left at the bottom: the bottom, or the first unread message when replies came since", () => {
    const atBottom = { messageId: "a3", offset: -40, atBottom: true };
    expect(resolveChatOpenTarget(LIST, { unreadCount: 0 }, atBottom).target).toBeNull();
    expect(resolveChatOpenTarget(LIST, unread, atBottom)).toEqual({
      target: { index: 3, within: 0, align: "top" },
      unreadStartIndex: 3,
    });
  });

  test("left further up: the same message on the same line, unread or not", () => {
    const saved = { messageId: "a1", offset: -30, atBottom: false };
    expect(resolveChatOpenTarget(LIST, null, saved)).toEqual({
      target: { index: 1, within: 42, align: "top" },
      unreadStartIndex: -1,
    });
    // what came since stays marked below it
    expect(resolveChatOpenTarget(LIST, unread, saved)).toEqual({
      target: { index: 1, within: 42, align: "top" },
      unreadStartIndex: 3,
    });
  });

  test("a saved message that is gone opens as if nothing was saved", () => {
    const gone = { messageId: "deleted", offset: 0, atBottom: false };
    expect(resolveChatOpenTarget(LIST, null, gone).target).toBeNull();
    expect(resolveChatOpenTarget(LIST, unread, gone).target).toEqual({ index: 3, within: 0, align: "top" });
  });

  test("an empty chat opens nowhere", () => {
    expect(resolveChatOpenTarget([], unread, { messageId: "a1", offset: 0, atBottom: false })).toEqual({
      target: null,
      unreadStartIndex: -1,
    });
  });
});

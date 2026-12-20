import { useSyncExternalStore } from "react";

/* #597: where a chat lands when it opens.

   Opening a chat clears its unread count in the store; just before that,
   the store leaves the count and the message the unread part starts at
   here. The chat's message list takes it once per opening (by nonce) to
   bring the first unread message to the top of the view, or the start of
   the last message when nothing was unread, and keeps marking the unread
   part on the minimap while the chat stays open. Session-only: one
   landing, for the chat that opened last. */
let landing = null;
let nonce = 0;
const listeners = new Set();

const emit = () => listeners.forEach((listener) => listener());

export const recordChatOpenLanding = (chatId, unread = {}) => {
  if (typeof chatId !== "string" || !chatId) return null;
  const count = Number(unread?.unreadCount);
  nonce += 1;
  landing = {
    chatId,
    unreadCount: Number.isInteger(count) && count > 0 ? count : 0,
    unreadFromMessageId:
      typeof unread?.unreadFromMessageId === "string" &&
      unread.unreadFromMessageId
        ? unread.unreadFromMessageId
        : null,
    nonce,
    at: Date.now(),
  };
  emit();
  return landing;
};

export const getChatOpenLanding = () => landing;

export const subscribeChatOpenLanding = (listener) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/* The landing for this chat, or null when the last chat opened is another. */
export const useChatOpenLanding = (chatId) => {
  const read = () => (landing && landing.chatId === chatId ? landing : null);
  return useSyncExternalStore(subscribeChatOpenLanding, read, read);
};

/* Which message the opening lands on, and where the unread part starts.

   The unread part starts at the stored start message when it is still in
   the chat. Without it (marked unread by hand, or the message is gone) it
   starts at the Nth reply from the end, N being the count; with no reply
   to count, the last message. Nothing unread lands on the last message.
   { landIndex: -1 } when there is nothing to land on. */
export const resolveChatOpenLanding = (messages, unread) => {
  const list = Array.isArray(messages) ? messages : [];
  const lastIndex = list.length - 1;
  if (lastIndex < 0) return { landIndex: -1, unreadStartIndex: -1 };
  const count = Number(unread?.unreadCount);
  if (!Number.isInteger(count) || count <= 0) {
    return { landIndex: lastIndex, unreadStartIndex: -1 };
  }
  let start = -1;
  const fromId = unread?.unreadFromMessageId;
  if (typeof fromId === "string" && fromId) {
    start = list.findIndex((message) => message?.id === fromId);
  }
  if (start < 0) {
    let seen = 0;
    for (let i = lastIndex; i >= 0; i -= 1) {
      if (list[i]?.role !== "assistant") continue;
      seen += 1;
      start = i;
      if (seen >= count) break;
    }
  }
  if (start < 0) start = lastIndex;
  return { landIndex: start, unreadStartIndex: start };
};

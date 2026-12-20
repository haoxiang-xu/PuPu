import { useSyncExternalStore } from "react";

/* A search result asks the transcript that holds its message to bring it
   into view and flash it once (#592). The side menu opens the chat or room
   and leaves the request here; the chat's message list or the room view
   takes it when that message is drawn, and clears it.

   { scope: "chat", chatId, messageId } or
   { scope: "room", roomId, seq, threadRoot }, plus a nonce so the same
   result picked twice is two requests. Session-only. */
let request = null;
let nonce = 0;
const listeners = new Set();

const emit = () => listeners.forEach((listener) => listener());

export const requestMessageFocus = (target) => {
  nonce += 1;
  request = { ...target, nonce };
  emit();
  return nonce;
};

export const getMessageFocusRequest = () => request;

/* Clears the request only if it is still the one taken. */
export const clearMessageFocus = (taken) => {
  if (!request || (taken && request.nonce !== taken)) return;
  request = null;
  emit();
};

export const subscribeMessageFocus = (listener) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useMessageFocusRequest = () =>
  useSyncExternalStore(subscribeMessageFocus, getMessageFocusRequest, getMessageFocusRequest);

/* The wash a landed message gets: the rooms' quote-jump flash (#590), so a
   jump reads the same in a chat and in a room. */
export const MESSAGE_FLASH_MS = 1400;
export const messageFlashColor = (isDark) =>
  isDark ? "rgba(122,162,255,0.16)" : "rgba(59,99,216,0.09)";

export const flashMessageNode = (node, { isDark, radius }) =>
  node?.animate?.(
    [
      { backgroundColor: messageFlashColor(isDark), borderRadius: `${radius}px` },
      { backgroundColor: "transparent", borderRadius: `${radius}px` },
    ],
    { duration: MESSAGE_FLASH_MS, easing: "ease-out" },
  );

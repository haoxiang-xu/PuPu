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

/* The mark a landed message gets: the minimap's landing line (a short
   3px bar beside the message that grows, holds, then fades), so a jump
   reads the same whether it came from the minimap, a quote, or a search
   result, in a chat or in a room. Not a background wash.

   A row may name its own target and side with data-mm-flash-side:
   "right" (the user's bubble) or "gutter" (between a room member's avatar
   and their words). Otherwise a user message is marked on its bubble's
   right side and any other message at the start of its row. */
export const MESSAGE_MARK_CLASS = "pupu-mm-flash";
export const MESSAGE_MARK_MS = 1900;
export const MESSAGE_MARK_VAR = "--pupu-mm-flash";

let markStyleInjected = false;
export const ensureMessageMarkStyle = () => {
  if (markStyleInjected || typeof document === "undefined") return;
  const el = document.createElement("style");
  el.setAttribute("data-pupu-message-mark", "");
  el.textContent =
    ".pupu-mm-flash{position:relative;}" +
    ".pupu-mm-flash::before{content:'';position:absolute;left:4px;top:4px;width:3px;height:20px;border-radius:100px;background:var(--pupu-mm-flash);animation:pupuMmFlashBar 1.8s cubic-bezier(0.22,1,0.36,1) 1;pointer-events:none;}" +
    '.pupu-mm-flash[data-mm-flash-side="right"]::before{left:auto;right:-12px;top:8%;height:84%;}' +
    '.pupu-mm-flash[data-mm-flash-side="gutter"]::before{left:-7px;top:2px;}' +
    "@keyframes pupuMmFlashBar{0%{transform:scaleY(0);opacity:0;}12%{transform:scaleY(1);opacity:1;}70%{transform:scaleY(1);opacity:1;}100%{transform:scaleY(1);opacity:0;}}" +
    "@media (prefers-reduced-motion: reduce){.pupu-mm-flash::before{animation:none !important;content:none;}}";
  document.head.appendChild(el);
  markStyleInjected = true;
};

export const messageMarkTarget = (node, role) => {
  if (!node) return null;
  const named = node.querySelector?.("[data-mm-flash-side]");
  if (named) return named;
  if (role === "user") {
    const target = node.querySelector?.('div[style*="border-radius"]') || node;
    target.setAttribute("data-mm-flash-side", "right");
    return target;
  }
  node.removeAttribute?.("data-mm-flash-side");
  return node;
};

/* Draws the line on target (restarting it if it is already there). */
export const startMessageMark = (target, color) => {
  ensureMessageMarkStyle();
  target.style.setProperty(MESSAGE_MARK_VAR, color);
  target.classList.remove(MESSAGE_MARK_CLASS);
  void target.offsetWidth; // restart the animation
  target.classList.add(MESSAGE_MARK_CLASS);
};

export const stopMessageMark = (target) => {
  target?.classList?.remove(MESSAGE_MARK_CLASS);
};

/* A jump's landing: one line at a time, so a second jump takes the line
   off the first message. Returns the marked element. */
let activeMark = { target: null, timer: null };
export const cancelMessageMark = () => {
  if (activeMark.timer != null) clearTimeout(activeMark.timer);
  stopMessageMark(activeMark.target);
  activeMark = { target: null, timer: null };
};

export const markMessageNode = (node, { color, role } = {}) => {
  const target = messageMarkTarget(node, role);
  if (!target) return null;
  cancelMessageMark();
  startMessageMark(target, color);
  const timer = setTimeout(() => {
    if (activeMark.target !== target) return;
    stopMessageMark(target);
    activeMark = { target: null, timer: null };
  }, MESSAGE_MARK_MS);
  activeMark = { target, timer };
  return target;
};

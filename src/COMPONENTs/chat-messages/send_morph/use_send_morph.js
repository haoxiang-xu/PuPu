import { useEffect, useLayoutEffect, useRef } from "react";
import useReducedMotion from "../../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { Z } from "../../../BUILTIN_COMPONENTs/layer/z_layers";
import { consumeSendOrigin } from "./send_morph_origin";
import {
  SEND_MORPH_MAX_MS,
  SEND_MORPH_SPRINGS,
  createSpring,
  isSpringAtRest,
  listGlideOffset,
  morphAppearance,
  sizeProgress,
  stepSpring,
} from "./send_morph_motion";

/* Composer → user-bubble send morph (#561).
 *
 * When a user message is appended right after the composer recorded a send
 * origin, the real bubble is hidden and a transient shape, the size and
 * position of the composer box, shrinks and travels onto it while the message
 * column glides up. The scroll state machine (use_message_window_scroll) is
 * never touched: the list keeps its instant bottom-follow and the glide is a
 * transform on the column that cancels the jump and eases it out.
 *
 * Any doubt means no morph: no origin, mismatched text, an attachment or
 * command body, the reader scrolled away from the bottom, reduced motion, or
 * a bubble that is not laid out. Those sends look exactly as they did before.
 */

export const SEND_MORPH_TARGET_ATTR = "data-send-morph-target";
/* The real bubble is hidden with visibility, which React never writes on
   these nodes, so a re-render during the flight cannot reveal it early. */

const px = (value) => {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
};

const mixColor = (color, amount, fallback) =>
  amount >= 1
    ? color
    : `color-mix(in srgb, ${color} ${(Math.max(0, amount) * 100).toFixed(1)}%, ${fallback})`;

const findRow = (host, messageId) => {
  if (!host || !messageId) return null;
  const rows = host.querySelectorAll("[data-message-id]");
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i].getAttribute("data-message-id") === messageId) return rows[i];
  }
  return null;
};

const measureLastRow = (host) => {
  if (!host) return null;
  const rows = host.querySelectorAll("[data-message-id]");
  const row = rows[rows.length - 1];
  if (!row) return null;
  return {
    id: row.getAttribute("data-message-id"),
    top: row.getBoundingClientRect().top,
  };
};

const makeTextLayer = (text, { width, font, color, whiteSpace = "pre-wrap" }) => {
  const layer = document.createElement("div");
  layer.textContent = text;
  Object.assign(layer.style, {
    position: "absolute",
    left: "0px",
    top: "0px",
    width: `${Math.max(0, width)}px`,
    margin: "0",
    whiteSpace,
    wordBreak: "break-word",
    fontFamily: font.fontFamily,
    fontSize: font.fontSize,
    lineHeight: font.lineHeight,
    color: color || "inherit",
  });
  return layer;
};

/* Sets up one morph and paints its first frame (the composer box itself).
   Returns `start`, which begins the frame loop, `sync`, which redraws without
   advancing time, and `finish`, which ends the morph at once and restores
   every node it touched; the loop also calls it when the shape comes to
   rest.

   The loop is started from a passive effect on purpose: the list's
   bottom-follow schedules its animation frame from the scroll hook's passive
   effect, which runs first, so in every frame the scroll lands before this
   loop measures it and the glide compensation is never one frame late. */
export const runSendMorph = ({
  origin,
  bubble,
  anchorRow,
  anchorStartTop: anchorStartTopIn,
  hiddenRows,
  host,
  column,
  text,
  cloneContent = false,
}) => {
  const doc = bubble.ownerDocument;
  const win = doc.defaultView;
  const bubbleStyle = win.getComputedStyle(bubble);
  const finalRect = bubble.getBoundingClientRect();
  const target = {
    radius: px(bubbleStyle.borderTopLeftRadius),
    insetLeft: px(bubbleStyle.paddingLeft),
    insetTop: px(bubbleStyle.paddingTop),
  };
  const contentWidth =
    finalRect.width - target.insetLeft - px(bubbleStyle.paddingRight);
  const bubbleFont = {
    fontFamily: bubbleStyle.fontFamily,
    fontSize: bubbleStyle.fontSize,
    lineHeight: bubbleStyle.lineHeight,
  };
  const lineHeightPx = px(bubbleStyle.lineHeight) || px(bubbleStyle.fontSize);
  const multiLine =
    text.includes("\n") ||
    finalRect.height - target.insetTop - px(bubbleStyle.paddingBottom) >
      lineHeightPx * 1.5;

  const ghost = doc.createElement("div");
  ghost.setAttribute("aria-hidden", "true");
  ghost.setAttribute("data-send-morph-ghost", "true");
  Object.assign(ghost.style, {
    position: "fixed",
    boxSizing: "border-box",
    overflow: "hidden",
    pointerEvents: "none",
    margin: "0",
    /* Above the floating composer, below every app-chrome and overlay
       layer: the shape lives only over the chat column. */
    zIndex: String(Z.SCROLL_OVERLAY),
  });
  const targetText = makeTextLayer(text, {
    width: contentWidth,
    font: bubbleFont,
    // Plain user bubbles collapse soft newlines and repeated spaces. The
    // landing text must use that layout, while the draft layer stays pre-wrap.
    whiteSpace: bubbleStyle.whiteSpace || "normal",
  });
  /* A rich bubble (a room's mention pills and Fluent emoji) lands as a copy
     of its own content, so the shape never swaps glyphs when it is revealed.
     The copy follows the bubble while it flies: the bubble is measured in
     the commit that mounts it, and its content can still change before the
     first paint. A room's Markdown gets the attribute its shared stylesheet
     matches (font, size, paragraph margins) only in a re-render of its own;
     a copy taken before that drew the text in the page's default font with
     a browser paragraph margin, below and wider than where it lands, until
     the shape was removed. The bubble's own style is ours (it hides it), so
     that write is not a change of content. */
  let contentObserver = null;
  if (cloneContent) {
    const copyBubble = () =>
      targetText.replaceChildren(
        ...Array.from(bubble.cloneNode(true).childNodes),
      );
    copyBubble();
    const MutationObserverImpl = win.MutationObserver;
    if (typeof MutationObserverImpl === "function") {
      contentObserver = new MutationObserverImpl((records) => {
        if (
          records.some(
            (r) => !(r.target === bubble && r.attributeName === "style"),
          )
        ) {
          copyBubble();
        }
      });
      contentObserver.observe(bubble, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
    }
  }
  ghost.appendChild(targetText);
  const originText = multiLine
    ? makeTextLayer(text, {
        width: origin.textWidth,
        font: origin.font,
      })
    : null;
  if (originText) ghost.appendChild(originText);
  doc.body.appendChild(ghost);

  bubble.style.visibility = "hidden";
  /* A new assistant row can already contain an approval. Conceal it from
     pointer, keyboard and accessibility interaction while the shape flies;
     opacity alone would leave invisible controls active. */
  const hiddenRowStates = hiddenRows.map((row) => ({
    row,
    visibility: row.style.visibility,
    inert: row.inert,
  }));
  hiddenRowStates.forEach(({ row }) => {
    row.inert = true;
    row.style.visibility = "hidden";
  });

  const start = {
    left: origin.box.left,
    right: origin.box.left + origin.box.width,
    top: origin.box.top,
    height: origin.box.height,
  };
  const anchorStartTop = Number.isFinite(anchorStartTopIn)
    ? anchorStartTopIn
    : anchorRow
      ? anchorRow.getBoundingClientRect().top
      : 0;
  let glide = 0;

  const remainingScroll = () =>
    host ? host.scrollHeight - host.clientHeight - host.scrollTop : 0;

  /* The bubble's resting place once the bottom-follow has landed, in screen
     coordinates and without our own column transform. */
  const restingRect = () => {
    const r = bubble.getBoundingClientRect();
    const lift = Math.max(0, remainingScroll());
    return {
      left: r.left,
      right: r.right,
      top: r.top - glide - lift,
      height: r.height,
    };
  };

  const firstRest = restingRect();
  const springs = {
    left: createSpring(start.left, firstRest.left, SEND_MORPH_SPRINGS.horizontal),
    right: createSpring(start.right, firstRest.right, SEND_MORPH_SPRINGS.horizontal),
    top: createSpring(start.top, firstRest.top, SEND_MORPH_SPRINGS.vertical),
    height: createSpring(start.height, firstRest.height, SEND_MORPH_SPRINGS.height),
  };

  let frameId = null;
  let finished = false;
  const startedAt = win.performance.now();
  let previousAt = startedAt;

  const finish = () => {
    if (finished) return;
    finished = true;
    if (frameId != null) win.cancelAnimationFrame(frameId);
    contentObserver?.disconnect();
    ghost.remove();
    bubble.style.visibility = "";
    if (column) column.style.transform = "";
    /* Reveal immediately before restoring interaction: an opacity fade
       would create another interval of invisible, actionable controls. */
    hiddenRowStates.forEach(({ row, visibility, inert }) => {
      row.style.visibility = visibility;
      row.inert = inert;
    });
  };

  /* Draws the current state. `advance` steps the springs; a sync redraw
     (after a same-frame scroll write) only re-applies positions. Returns
     true once the shape is at rest or out of time. */
  const render = (now, advance) => {
    const elapsed = now - startedAt;
    const dt = advance ? (now - previousAt) / 1000 : 0;
    if (advance) previousAt = now;

    if (column && anchorRow) {
      const anchorLayoutTop = anchorRow.getBoundingClientRect().top - glide;
      glide = listGlideOffset({
        anchorStartTop,
        anchorLayoutTop,
        remainingScroll: remainingScroll(),
        elapsedMs: elapsed,
      });
      column.style.transform =
        Math.abs(glide) < 0.25 ? "" : `translateY(${glide.toFixed(2)}px)`;
    }

    const rest = restingRect();
    const left = stepSpring(springs.left, rest.left, dt);
    const right = stepSpring(springs.right, rest.right, dt);
    const top = stepSpring(springs.top, rest.top, dt);
    const height = stepSpring(springs.height, rest.height, dt);

    const k = sizeProgress(start.height, rest.height, height);
    const look = morphAppearance(k, { origin, target, multiLine });
    Object.assign(ghost.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${Math.max(0, right - left)}px`,
      height: `${Math.max(0, height)}px`,
      borderRadius: `${look.radius}px`,
      backgroundColor: mixColor(
        bubbleStyle.backgroundColor,
        look.fillAmount,
        "transparent",
      ),
      boxShadow:
        look.borderAmount > 0.01
          ? `inset 0 0 0 1px ${mixColor(origin.borderColor, look.borderAmount, "transparent")}`
          : "none",
      color: mixColor(bubbleStyle.color, look.inkAmount, origin.color),
    });
    targetText.style.transform = `translate(${look.insetLeft}px, ${look.insetTop}px)`;
    targetText.style.opacity = String(look.targetTextOpacity);
    if (originText) {
      originText.style.transform = `translate(${look.insetLeft}px, ${look.insetTop}px)`;
      originText.style.opacity = String(look.originTextOpacity);
    }

    const atRest =
      elapsed > 250 &&
      isSpringAtRest(springs.top, rest.top) &&
      isSpringAtRest(springs.left, rest.left) &&
      isSpringAtRest(springs.right, rest.right) &&
      isSpringAtRest(springs.height, rest.height);
    return atRest || elapsed >= SEND_MORPH_MAX_MS;
  };

  let running = false;
  const paint = (now) => {
    frameId = null;
    if (finished) return;
    /* The bubble left the list mid-flight (a failed send withdrawn, a
       deleted message): there is nothing to land on. */
    if (!bubble.isConnected || render(now, true)) {
      finish();
      return;
    }
    if (running) frameId = win.requestAnimationFrame(paint);
  };
  render(startedAt, false);
  const begin = () => {
    if (finished || running) return;
    running = true;
    frameId = win.requestAnimationFrame(paint);
  };
  /* Re-applies the glide and the shape without advancing time. The list can
     shift its mounted window and pin itself to the bottom in a layout effect
     of a follow-up commit, before the browser paints; redrawing right after
     that keeps the first painted frame free of a jump. */
  const sync = () => {
    if (!finished) render(win.performance.now(), false);
  };
  return { start: begin, finish, sync };
};

/* Watches the message list for a freshly appended user turn and runs the
   morph when the composer left an origin for it. */
export const useSendMorph = ({
  chatId,
  messages,
  isAtBottom,
  messagesRef,
  columnRef,
  enabled = true,
  cloneBubbleContent = false,
}) => {
  const reducedMotion = useReducedMotion();
  const previousRef = useRef({ chatId, lastId: null, atBottom: isAtBottom });
  const finishRef = useRef(null);
  const pendingStartRef = useRef(null);
  const syncRef = useRef(null);
  /* Where the last message row was on screen as of the end of the previous
     commit (or the last scroll since). By the time this hook's layout effect
     sees an append, the list may already have shifted its mounted window
     during render and pinned itself to the bottom in an earlier layout
     effect, so the old rows have moved; this remembers where they were. */
  const lastRowMemoRef = useRef(null);

  useLayoutEffect(() => {
    const previous = previousRef.current;
    const lastMessage = messages[messages.length - 1];
    previousRef.current = {
      chatId,
      lastId: lastMessage?.id ?? null,
      atBottom: isAtBottom,
    };

    if (
      !enabled ||
      reducedMotion ||
      typeof window === "undefined" ||
      typeof window.requestAnimationFrame !== "function" ||
      previous.chatId !== chatId ||
      !previous.lastId ||
      !previous.atBottom
    ) {
      return;
    }

    const anchorIndex = messages.findIndex((m) => m?.id === previous.lastId);
    if (anchorIndex < 0 || anchorIndex === messages.length - 1) return;
    const appended = messages.slice(anchorIndex + 1);
    const userIndex = appended.findIndex((m) => m?.role === "user");
    if (userIndex < 0) return;
    const userMessage = appended[userIndex];

    /* Consumed even when we bail below, so it cannot attach to a later
       append. */
    const origin = consumeSendOrigin(userMessage.content);
    if (!origin) return;
    if (
      Array.isArray(userMessage.attachments) &&
      userMessage.attachments.length > 0
    ) {
      return;
    }

    const host = messagesRef.current;
    const row = findRow(host, userMessage.id);
    const bubble = row?.querySelector(`[${SEND_MORPH_TARGET_ATTR}]`);
    if (!bubble) return;
    const rect = bubble.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return;
    /* A command expansion or any other rich body renders something other
       than the plain text the composer held; only morph plain bubbles. */
    if ((bubble.textContent || "").trim() !== userMessage.content.trim()) {
      return;
    }

    finishRef.current?.();
    const anchorRow = findRow(host, previous.lastId);
    const memo = lastRowMemoRef.current;
    const morph = runSendMorph({
      origin,
      bubble,
      anchorRow,
      anchorStartTop:
        memo && memo.id === previous.lastId ? memo.top : undefined,
      hiddenRows: appended
        .slice(userIndex + 1)
        .map((m) => findRow(host, m?.id))
        .filter(Boolean),
      host,
      column: columnRef.current,
      text: userMessage.content.trim(),
      cloneContent: cloneBubbleContent,
    });
    finishRef.current = () => {
      syncRef.current = null;
      morph.finish();
    };
    syncRef.current = morph.sync;
    pendingStartRef.current = morph.start;
  }, [chatId, cloneBubbleContent, columnRef, enabled, isAtBottom, messages, messagesRef, reducedMotion]);

  /* Every commit: the scroll hook's layout effects (declared earlier in
     ChatMessages) may have just moved the list; redraw on top of that. */
  useLayoutEffect(() => {
    syncRef.current?.();
    lastRowMemoRef.current = measureLastRow(messagesRef.current);
  });

  useEffect(() => {
    const host = messagesRef.current;
    if (!host) return undefined;
    const remember = () => {
      lastRowMemoRef.current = measureLastRow(host);
    };
    host.addEventListener("scroll", remember, { passive: true });
    return () => host.removeEventListener("scroll", remember);
  }, [messagesRef]);

  /* Declared after the scroll hook in ChatMessages, so this runs after the
     effect that schedules the bottom-follow frame. See runSendMorph. */
  useEffect(() => {
    const start = pendingStartRef.current;
    pendingStartRef.current = null;
    start?.();
  }, [messages]);

  /* A chat switch or unmount ends any flight at once. */
  useEffect(() => {
    return () => {
      finishRef.current?.();
      finishRef.current = null;
    };
  }, [chatId]);
};

export default useSendMorph;

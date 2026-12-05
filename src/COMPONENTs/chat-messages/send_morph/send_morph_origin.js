/* Hand-off between the composer and the message list for the send morph
 * (#561).
 *
 * The composer records where its text box is at the moment the user presses
 * Send. The message list consumes that record when the matching user message
 * is appended. Sending is asynchronous (secret gate, model checks, attachment
 * hydration) and can be refused or rerouted to interject/queue, so the record
 * is only honoured when the appended message's text matches and it arrives
 * within SEND_MORPH_ORIGIN_TTL_MS. Anything else falls back to the instant
 * append, which is today's behaviour.
 *
 * One pending record per renderer: there is one focused composer at a time.
 */

export const SEND_MORPH_ORIGIN_TTL_MS = 1200;
const MAX_SURFACE_DEPTH = 8;

let pendingOrigin = null;

const px = (value) => {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
};

/* The visible composer box is the nearest ancestor of the textarea that draws
   rounded, bordered chrome. Found by walking up so FloatingTextField needs no
   new ref or prop. */
export const findComposerSurface = (textarea) => {
  if (typeof window === "undefined" || !textarea) return null;
  let node = textarea.parentElement;
  for (let depth = 0; node && depth < MAX_SURFACE_DEPTH; depth += 1) {
    const cs = window.getComputedStyle(node);
    if (px(cs.borderTopLeftRadius) > 0 && px(cs.borderTopWidth) > 0) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
};

const isTransparent = (color) =>
  !color ||
  color === "transparent" ||
  /rgba\([^)]*,\s*0(\.0+)?\s*\)$/.test(color);

const visibleInk = (style) => {
  const caret = style.caretColor;
  if (caret && caret !== "auto" && !isTransparent(caret)) return caret;
  return style.color;
};

export const clearSendOrigin = () => {
  pendingOrigin = null;
};

/* Called by the composer right before it hands the draft to onSend. Returns
   the stored record, or null when this send must not morph. */
export const captureSendOrigin = ({
  textarea,
  text,
  skip = false,
  now = Date.now(),
}) => {
  pendingOrigin = null;
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (skip || !trimmed || !textarea || typeof window === "undefined") {
    return null;
  }
  /* A draft taller than the visible rows is scrolled inside the textarea; the
     morph would start from text the user cannot see. */
  if (textarea.scrollHeight > textarea.clientHeight + 1) return null;

  const surface = findComposerSurface(textarea);
  if (!surface) return null;
  const box = surface.getBoundingClientRect();
  const field = textarea.getBoundingClientRect();
  if (!(box.width > 0 && box.height > 0)) return null;

  const surfaceStyle = window.getComputedStyle(surface);
  const fieldStyle = window.getComputedStyle(textarea);
  const padLeft = px(fieldStyle.paddingLeft);
  const padRight = px(fieldStyle.paddingRight);
  const padTop = px(fieldStyle.paddingTop);

  pendingOrigin = {
    text: trimmed,
    at: now,
    box: { left: box.left, top: box.top, width: box.width, height: box.height },
    radius: px(surfaceStyle.borderTopLeftRadius),
    borderColor: surfaceStyle.borderTopColor,
    insetLeft: field.left - box.left + padLeft,
    insetTop: field.top - box.top + padTop - (textarea.scrollTop || 0),
    textWidth: Math.max(0, textarea.clientWidth - padLeft - padRight),
    /* With an overlay renderer (token pills) the textarea's own text is
       transparent and a mirror paints it; the caret keeps the visible ink. */
    color: visibleInk(fieldStyle),
    font: {
      fontFamily: fieldStyle.fontFamily,
      fontSize: fieldStyle.fontSize,
      lineHeight: fieldStyle.lineHeight,
    },
  };
  return pendingOrigin;
};

/* Called by the message list when a user message is appended. Always clears
   the record, so a stale one can never attach to a later, unrelated append. */
export const consumeSendOrigin = (content, now = Date.now()) => {
  const origin = pendingOrigin;
  pendingOrigin = null;
  if (!origin) return null;
  if (now - origin.at > SEND_MORPH_ORIGIN_TTL_MS) return null;
  const text = typeof content === "string" ? content.trim() : "";
  if (text !== origin.text) return null;
  return origin;
};

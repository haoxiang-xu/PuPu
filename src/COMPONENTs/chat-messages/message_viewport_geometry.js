export const TOP_LANDING_MARGIN = 12;

const finiteNumber = (value, fallback = 0) =>
  Number.isFinite(value) ? value : fallback;

export function computeEffectiveViewportHeight(clientHeight = 0, bottomInset = 0) {
  const safeClientHeight = Math.max(0, finiteNumber(clientHeight));
  const safeBottomInset = Math.max(0, finiteNumber(bottomInset));
  return Math.max(0, safeClientHeight - safeBottomInset);
}

export function computeLandingTop({
  offsetTop,
  within = 0,
  align = "top",
  viewportHeight = 0,
  bottomInset = 0,
}) {
  const effectiveViewportHeight = computeEffectiveViewportHeight(
    viewportHeight,
    bottomInset,
  );
  const margin =
    align === "center" ? effectiveViewportHeight / 2 : TOP_LANDING_MARGIN;
  return Math.max(0, offsetTop + within - margin);
}

/* How far a message's top may sit off the landing line and still count as
   on it: a landed jump settles a pixel or two away. */
export const STEP_LANDING_EPSILON = 6;

/* The message one step from where the reader is, for the minimap's PREV and
   NEXT. A jump lands a message's top on the landing line (TOP_LANDING_MARGIN
   under the viewport top), so the line, not whatever sliver of a message
   shows above it, says where the reader is:
   - current: the last message whose top is at or above the line; with every
     top below it (the list's top padding), the first one.
   - PREV: the start of the current message when the line is inside it,
     otherwise the one before.
   - NEXT: the one after the current message.
   entries are [index, offsetTop] of the drawn messages. Returns -1 when the
   step leaves the list. */
export function stepTargetIndex({
  entries,
  scrollTop,
  direction,
  count,
  epsilon = STEP_LANDING_EPSILON,
}) {
  if (!Array.isArray(entries) || !entries.length || !count) return -1;
  const sorted = [...entries].sort((a, b) => a[0] - b[0]);
  const line = finiteNumber(scrollTop) + TOP_LANDING_MARGIN;
  let current = sorted[0];
  for (const entry of sorted) {
    if (entry[1] <= line + epsilon) current = entry;
    else break;
  }
  let target;
  if (direction < 0) {
    target = current[1] < line - epsilon ? current[0] : current[0] - 1;
  } else {
    target = current[0] + 1;
  }
  return target >= 0 && target < count ? target : -1;
}

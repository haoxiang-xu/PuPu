/* Pure motion math for the composer → user-bubble send morph (#561).
 *
 * The spring constants were fitted frame-by-frame to the reference
 * recording the morph is modelled on:
 *   - vertical travel: ω ≈ 11.5 rad/s, ζ ≈ 0.68, starting with velocity
 *     already toward the target (≈ 6% overshoot, settles in ~575 ms);
 *   - horizontal edges: stiffer, nearly critically damped;
 *   - height: stiffest of all, because the composer is ~4× taller than a
 *     one-line bubble and an empty lower half must not trail the flight.
 * The list glide is a plain ease-in-out over LIST_GLIDE_MS, no overshoot.
 */

export const SEND_MORPH_SPRINGS = Object.freeze({
  vertical: Object.freeze({ omega: 11.5, zeta: 0.68, initialVelocity: 1 }),
  horizontal: Object.freeze({ omega: 22, zeta: 0.85, initialVelocity: 0 }),
  height: Object.freeze({ omega: 28, zeta: 0.9, initialVelocity: 0 }),
});

export const LIST_GLIDE_MS = 170;
/* Hard stop: whatever happens (a stalled frame loop, a target that keeps
   moving), the real bubble is revealed by then. */
export const SEND_MORPH_MAX_MS = 900;
/* Frames longer than this are integrated as this long, so a dropped frame
   cannot fling the spring. */
export const MAX_SPRING_STEP_S = 0.032;

/* `initialVelocity` is in units of (target - start) per second, so the same
   constant works for any travel distance. */
export const createSpring = (start, target, params) => ({
  x: start,
  v: (target - start) * (params.initialVelocity || 0),
  omega: params.omega,
  zeta: params.zeta,
});

/* Semi-implicit Euler step of a damped spring toward `target`. Mutates and
   returns the new position. */
export const stepSpring = (spring, target, dtSeconds) => {
  const dt = Math.max(0, Math.min(MAX_SPRING_STEP_S, dtSeconds));
  const { omega, zeta } = spring;
  const accel =
    -omega * omega * (spring.x - target) - 2 * zeta * omega * spring.v;
  spring.v += accel * dt;
  spring.x += spring.v * dt;
  return spring.x;
};

export const isSpringAtRest = (spring, target, epsilon = 0.5) =>
  Math.abs(spring.x - target) < epsilon && Math.abs(spring.v) < 8;

export const easeInOutCubic = (t) => {
  const p = Math.max(0, Math.min(1, t));
  return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
};

export const smoothstep = (edge0, edge1, x) => {
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  const u = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return u * u * (3 - 2 * u);
};

export const lerp = (a, b, t) => a + (b - a) * t;

/* How far the shape has travelled from composer size to bubble size, 0..1.
   Fill, border, radius and padding follow this rather than elapsed time, so
   a radius can never exceed the shape's current half-height. */
export const sizeProgress = (startHeight, endHeight, currentHeight) => {
  const span = startHeight - endHeight;
  if (!Number.isFinite(span) || Math.abs(span) < 0.5) return 1;
  return Math.max(0, Math.min(1, (startHeight - currentHeight) / span));
};

/* Per-frame visual state of the morphing shape, derived from size progress
   `k`. Endpoints come from the live composer and bubble (their computed
   radius, inset, colours), so no radius or padding is hard-coded here. */
export const morphAppearance = (k, { origin, target, multiLine }) => {
  const fill = smoothstep(0, 0.6, k);
  return {
    fillAmount: fill,
    borderAmount: 1 - smoothstep(0.2, 0.8, k),
    inkAmount: fill,
    radius: lerp(origin.radius, target.radius, smoothstep(0, 1, k)),
    insetLeft: lerp(origin.insetLeft, target.insetLeft, k),
    insetTop: lerp(origin.insetTop, target.insetTop, k),
    /* Multi-line text wraps differently in the composer and the bubble.
       Fade the composer layout out completely before the bubble layout fades
       in: overlapping the two reads as a doubled, blurred paragraph. */
    originTextOpacity: multiLine ? 1 - smoothstep(0, 0.25, k) : 0,
    targetTextOpacity: multiLine ? smoothstep(0.35, 0.7, k) : 1,
  };
};

/* Where the list content should be drawn this frame, as a translateY on the
   message column. `anchorStartTop` is the anchor row's on-screen top when the
   new turn was appended; `anchorLayoutTop` its current top without our
   transform; `remainingScroll` how far the host still has to scroll to reach
   the bottom (the bottom-follow may land a frame after the append). */
export const listGlideOffset = ({
  anchorStartTop,
  anchorLayoutTop,
  remainingScroll,
  elapsedMs,
}) => {
  const anchorFinalTop = anchorLayoutTop - Math.max(0, remainingScroll);
  const progress = easeInOutCubic(elapsedMs / LIST_GLIDE_MS);
  const desired = lerp(anchorStartTop, anchorFinalTop, progress);
  return desired - anchorLayoutTop;
};

import {
  LIST_GLIDE_MS,
  SEND_MORPH_SPRINGS,
  createSpring,
  easeInOutCubic,
  isSpringAtRest,
  listGlideOffset,
  morphAppearance,
  sizeProgress,
  stepSpring,
} from "./send_morph_motion";

const simulate = (params, start, target, ms) => {
  const spring = createSpring(start, target, params);
  const samples = [];
  for (let t = 0; t < ms; t += 16) {
    samples.push(stepSpring(spring, target, 0.016));
  }
  return { spring, samples };
};

describe("send morph springs", () => {
  test("vertical travel overshoots slightly and settles, like the reference", () => {
    const { spring, samples } = simulate(SEND_MORPH_SPRINGS.vertical, 0, 100, 900);
    const peak = Math.max(...samples);
    expect(peak).toBeGreaterThan(102);
    expect(peak).toBeLessThan(110);
    expect(isSpringAtRest(spring, 100)).toBe(true);
  });

  test("vertical travel starts moving on the first frame", () => {
    const { samples } = simulate(SEND_MORPH_SPRINGS.vertical, 0, 100, 32);
    expect(samples[0]).toBeGreaterThan(1);
  });

  test("horizontal and height springs barely overshoot", () => {
    for (const params of [SEND_MORPH_SPRINGS.horizontal, SEND_MORPH_SPRINGS.height]) {
      const { samples } = simulate(params, 0, 100, 900);
      expect(Math.max(...samples)).toBeLessThan(101.5);
    }
  });

  test("a dropped frame cannot fling the spring", () => {
    const spring = createSpring(0, 100, SEND_MORPH_SPRINGS.vertical);
    stepSpring(spring, 100, 5);
    expect(spring.x).toBeLessThan(100);
  });
});

describe("size progress and appearance", () => {
  test("size progress runs from composer height to bubble height", () => {
    expect(sizeProgress(170, 41, 170)).toBe(0);
    expect(sizeProgress(170, 41, 41)).toBe(1);
    expect(sizeProgress(170, 41, 105.5)).toBeCloseTo(0.5, 2);
    expect(sizeProgress(170, 41, 30)).toBe(1);
    expect(sizeProgress(41, 41, 41)).toBe(1);
  });

  const ends = {
    origin: { radius: 22, insetLeft: 18, insetTop: 14 },
    target: { radius: 16, insetLeft: 16, insetTop: 10 },
  };

  test("at the start the shape is the composer: outline only, composer radius", () => {
    const look = morphAppearance(0, { ...ends, multiLine: false });
    expect(look.fillAmount).toBe(0);
    expect(look.borderAmount).toBe(1);
    expect(look.radius).toBe(22);
    expect(look.insetLeft).toBe(18);
    expect(look.insetTop).toBe(14);
    expect(look.targetTextOpacity).toBe(1);
  });

  test("at the end the shape is the bubble: filled, no outline, bubble radius", () => {
    const look = morphAppearance(1, { ...ends, multiLine: false });
    expect(look.fillAmount).toBe(1);
    expect(look.borderAmount).toBe(0);
    expect(look.radius).toBe(16);
    expect(look.insetLeft).toBe(16);
    expect(look.insetTop).toBe(10);
  });

  test("multi-line layouts never show at the same time", () => {
    for (let k = 0; k <= 1.0001; k += 0.01) {
      const look = morphAppearance(k, { ...ends, multiLine: true });
      expect(Math.min(look.originTextOpacity, look.targetTextOpacity)).toBe(0);
    }
    expect(morphAppearance(0, { ...ends, multiLine: true }).originTextOpacity).toBe(1);
    expect(morphAppearance(1, { ...ends, multiLine: true }).targetTextOpacity).toBe(1);
  });
});

describe("list glide", () => {
  test("eases from the appended position to the bottom whenever the scroll lands", () => {
    const anchorStartTop = 400;
    // Before the bottom-follow lands: the host still has 90px to scroll.
    const early = listGlideOffset({
      anchorStartTop,
      anchorLayoutTop: 400,
      remainingScroll: 90,
      elapsedMs: 0,
    });
    expect(early).toBe(0);
    // After it landed, half way through the glide.
    const mid = listGlideOffset({
      anchorStartTop,
      anchorLayoutTop: 310,
      remainingScroll: 0,
      elapsedMs: LIST_GLIDE_MS / 2,
    });
    expect(310 + mid).toBeCloseTo(400 - 90 * easeInOutCubic(0.5), 5);
    // Done: no offset left.
    expect(
      listGlideOffset({
        anchorStartTop,
        anchorLayoutTop: 310,
        remainingScroll: 0,
        elapsedMs: LIST_GLIDE_MS,
      }),
    ).toBeCloseTo(0, 5);
  });
});

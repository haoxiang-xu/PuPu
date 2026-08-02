// src/BUILTIN_COMPONENTs/theme/contrast_guard.test.js
//
// Two jobs, and the second one is the unusual half:
//
//  1. Presets must not regress below the thresholds the editor's guardrail
//     enforces.
//  2. A threshold must never be set ABOVE what the shipped presets actually
//     achieve. This is the G7 discipline from the design spec, learned the
//     hard way: the first draft put textMuted/background at 4.5:1 while the
//     DEFAULT theme measures 3.36 — the guardrail would have opened by
//     warning about our own factory palette, and the derived-value clamp
//     would have rewritten #8c8c8c into something visibly darker.
//
// So every threshold below carries its measured floor, and the meta-test
// fails loudly (printing the real floor and its worst sample) if anyone
// raises a threshold past what the presets can deliver.
import { SEMANTIC_PRESETS, CONTRAST_CHECKS } from "./semantic_tokens";
import { contrastRatio } from "./color_derive";

const MODES = ["light_mode", "dark_mode"];
const PRESETS = Object.keys(SEMANTIC_PRESETS);

// Measured factory floors as of 2026-08-01, keyed by the pair the shipped
// CONTRAST_CHECKS table declares. The thresholds themselves are NOT restated
// here — they come from the same table the editor warns with, so the gate
// cannot drift away from the thing it guards.
const MEASURED_FLOORS = {
  "text/background": 10.84,
  "text/surface": 7.49,
  "text/sidebar": 8.73,
  "textMuted/background": 3.36,
};

const CHECKS = CONTRAST_CHECKS.map((c) => [
  c.fg,
  c.bg,
  c.min,
  MEASURED_FLOORS[`${c.fg}/${c.bg}`],
]);

const measure = (fg, bg) => {
  let floor = Infinity;
  let worst = null;
  for (const preset of PRESETS) {
    for (const mode of MODES) {
      const palette = SEMANTIC_PRESETS[preset][mode];
      const ratio = contrastRatio(palette[fg], palette[bg]);
      if (ratio < floor) {
        floor = ratio;
        worst = `${preset}/${mode}`;
      }
    }
  }
  return { floor, worst };
};

describe("factory contrast floors", () => {
  test("every shipped check has a recorded factory floor", () => {
    // A new pair added to CONTRAST_CHECKS without measuring it would otherwise
    // slip through with an undefined floor and assert nothing.
    expect(CHECKS.every((c) => typeof c[3] === "number")).toBe(true);
    expect(CHECKS).toHaveLength(Object.keys(MEASURED_FLOORS).length);
  });

  test.each(CHECKS)(
    "%s over %s clears %s:1 in every preset and mode",
    (fg, bg, threshold) => {
      const failures = [];
      for (const preset of PRESETS) {
        for (const mode of MODES) {
          const palette = SEMANTIC_PRESETS[preset][mode];
          const ratio = contrastRatio(palette[fg], palette[bg]);
          if (ratio < threshold) {
            failures.push(`${preset}/${mode}: ${ratio.toFixed(2)}`);
          }
        }
      }
      expect(failures).toEqual([]);
    },
  );

  test.each(CHECKS)(
    "the %s/%s threshold stays at or below the measured factory floor (G7)",
    (fg, bg, threshold, recordedFloor) => {
      const { floor, worst } = measure(fg, bg);
      // Asserted as a shape so a failure prints the real floor and the preset
      // that produced it — the two numbers whoever broke this needs.
      // If it fails, do NOT raise the presets to meet the threshold without a
      // ruling: repainting factory palettes is an app-wide visible change.
      // Lower the threshold, or get the repaint approved as its own phase.
      expect({
        pair: `${fg}/${bg}`,
        threshold,
        measuredFloor: Number(floor.toFixed(2)),
        worstSample: worst,
        thresholdFitsUnderFloor: floor >= threshold,
      }).toMatchObject({ thresholdFitsUnderFloor: true });
      // The recorded floor is a tripwire on drift: a preset edit that moves it
      // should be a deliberate act, visible in this diff.
      expect(Number(floor.toFixed(2))).toBeCloseTo(recordedFloor, 1);
    },
  );
});

describe("accent/background is deliberately NOT threshold-guarded", () => {
  // The design spec's guardrail table listed accent/background at 3:1 citing
  // "the existing new-preset gate". That gate (semantic_tokens.test.js) only
  // covers NEW_PRESETS — graphite/violet/rose/nord/midnight. default, ocean,
  // warm and high_contrast were never in it, and default/light measures 2.18
  // (#65c466 on #ffffff). Putting accent into the editor's warning at 3:1
  // would make the DEFAULT theme warn out of the box — exactly the self-
  // inflicted alarm G7 exists to prevent.
  //
  // This test pins the reason rather than the rule: if the default accent is
  // ever repainted above 3:1, it goes red and someone re-decides whether the
  // guardrail should now cover this pair.
  test("the factory floor is still below 3:1, so the exclusion still applies", () => {
    const { floor, worst } = measure("accent", "background");
    expect(worst).toBe("default/light_mode");
    expect(floor).toBeLessThan(3);
    expect(floor).toBeCloseTo(2.18, 1);
  });
});

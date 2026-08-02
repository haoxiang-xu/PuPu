import { hexToHsl, hslToHex, deriveTier, ensureContrast, contrastRatio } from "./color_derive";

describe("color_derive", () => {
  test("hex<->hsl round trips opaque grays", () => {
    expect(hslToHex(hexToHsl("#121212").h, hexToHsl("#121212").s, hexToHsl("#121212").l))
      .toBe("#121212");
  });

  test("deriveTier reproduces default dark surface from default dark base", () => {
    // base == refBase, so result == refTier exactly for neutral grays
    expect(deriveTier("#121212", "#121212", "#1e1e1e")).toBe("#1e1e1e");
  });

  test("deriveTier preserves base hue (tint), steps lightness by ref offset", () => {
    // warm base; ref offset is +lightness (dark elevation)
    const out = deriveTier("#241910", "#1a120b", "#241910");
    const baseHue = hexToHsl("#241910").h;
    expect(Math.abs(hexToHsl(out).h - baseHue)).toBeLessThan(2);
    expect(hexToHsl(out).l).toBeGreaterThan(hexToHsl("#241910").l - 0.001);
  });

  test("deriveTier enforces a minimum visible step when offset is tiny", () => {
    const out = deriveTier("#808080", "#000000", "#010101", { minStep: 0.05 });
    expect(Math.abs(hexToHsl(out).l - hexToHsl("#808080").l)).toBeGreaterThanOrEqual(0.049);
  });

  test("deriveTier clamps at white without throwing", () => {
    const out = deriveTier("#ffffff", "#ffffff", "#f5f5f5"); // negative offset
    expect(hexToHsl(out).l).toBeLessThan(hexToHsl("#ffffff").l);
  });
});

describe("deriveTier matchSaturation (spec §2.1)", () => {
  test("default opts stay byte-identical to legacy behavior (regression lock)", () => {
    // Omitting opts, passing {}, and passing matchSaturation:false must all
    // reproduce the legacy formula exactly: base hue + base saturation,
    // lightness stepped by the ref offset. Reconstructed here rather than
    // asserted on a hardcoded hex so the lock states the rule, not a sample.
    const base = hexToHsl("#38bdf8");
    const offset = hexToHsl("#8a8a8a").l - hexToHsl("#ffffff").l;
    const legacy = hslToHex(base.h, base.s, base.l + offset);
    expect(deriveTier("#38bdf8", "#ffffff", "#8a8a8a")).toBe(legacy);
    expect(deriveTier("#38bdf8", "#ffffff", "#8a8a8a", {})).toBe(legacy);
    expect(
      deriveTier("#38bdf8", "#ffffff", "#8a8a8a", { matchSaturation: false }),
    ).toBe(legacy);
    // opt-in actually changes the result (proves the flag is load-bearing)
    expect(
      deriveTier("#38bdf8", "#ffffff", "#8a8a8a", { matchSaturation: true }),
    ).not.toBe(legacy);
  });

  test("chromatic identity: base === refBase reproduces refTier's s and l", () => {
    // ocean dark background -> surface: |offset| = .045 clears the .04
    // minStep floor, so the identity is not masked by the minimum-step rule.
    const out = hexToHsl(
      deriveTier("#0b1620", "#0b1620", "#13232f", { matchSaturation: true }),
    );
    const refTier = hexToHsl("#13232f");
    expect(Math.abs(out.s - refTier.s)).toBeLessThan(0.01);
    expect(Math.abs(out.l - refTier.l)).toBeLessThan(0.01);
    // 2° matches the hue tolerance the shipped tier tests already use — 8-bit
    // hex round-tripping quantizes hue coarsely at low lightness.
    expect(Math.abs(out.h - hexToHsl("#0b1620").h)).toBeLessThan(2);
  });

  test("identity holds under the minStep floor too, for saturation", () => {
    // #0f1d28 sits only .0235 above the base — minStep overrides lightness by
    // design (pre-existing rule), but saturation identity must still hold.
    const out = hexToHsl(
      deriveTier("#0b1620", "#0b1620", "#0f1d28", { matchSaturation: true }),
    );
    expect(Math.abs(out.s - hexToHsl("#0f1d28").s)).toBeLessThan(0.02);
  });

  test("achromatic identity: gray ref pair + gray base reproduces refTier exactly", () => {
    expect(
      deriveTier("#ffffff", "#ffffff", "#8a8a8a", { matchSaturation: true }),
    ).toBe("#8a8a8a");
  });

  test("achromatic fallback caps a chromatic base at S_NEUTRAL_CAP", () => {
    const out = hexToHsl(
      deriveTier("#38bdf8", "#ffffff", "#8a8a8a", { matchSaturation: true }),
    );
    expect(Math.abs(out.s - 0.2)).toBeLessThan(0.01);
  });

  test("achromatic fallback keeps a low-sat base below the cap untouched", () => {
    const base = hslToHex(210, 0.15, 0.6);
    const out = hexToHsl(
      deriveTier(base, "#ffffff", "#8a8a8a", { matchSaturation: true }),
    );
    expect(Math.abs(out.s - 0.15)).toBeLessThan(0.02);
  });

  test("saturation ratio is clamped to [0.25, 1.15]", () => {
    const base = hslToHex(30, 0.4, 0.5);
    const hi = hexToHsl(
      deriveTier(base, hslToHex(200, 0.1, 0.5), hslToHex(200, 0.5, 0.6), {
        matchSaturation: true,
      }),
    );
    expect(Math.abs(hi.s - 0.4 * 1.15)).toBeLessThan(0.02);
    const lo = hexToHsl(
      deriveTier(base, hslToHex(200, 0.6, 0.5), hslToHex(200, 0.06, 0.6), {
        matchSaturation: true,
      }),
    );
    expect(Math.abs(lo.s - 0.4 * 0.25)).toBeLessThan(0.02);
  });
});

describe("contrastRatio", () => {
  test("white on black is the 21:1 maximum, and the ratio is symmetric", () => {
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 1);
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 1);
  });

  test("a color against itself is 1:1", () => {
    expect(contrastRatio("#65c466", "#65c466")).toBeCloseTo(1, 4);
  });

  test("matches the shipped factory measurement for default light muted text", () => {
    // #8c8c8c on #ffffff — the factory floor this phase's 3:1 threshold is set under
    expect(contrastRatio("#8c8c8c", "#ffffff")).toBeCloseTo(3.36, 1);
  });
});

describe("ensureContrast", () => {
  test("identity: a color already meeting the target comes back untouched", () => {
    // The whole point of setting the muted threshold at 3.0 rather than 4.5 —
    // the factory value must survive its own guardrail byte-for-byte.
    expect(ensureContrast("#8c8c8c", "#ffffff", 3.0)).toBe("#8c8c8c");
  });

  test("on a light background it darkens until the target is met", () => {
    const out = ensureContrast("#8c8c8c", "#ffffff", 4.5);
    expect(out).not.toBe("#8c8c8c");
    expect(hexToHsl(out).l).toBeLessThan(hexToHsl("#8c8c8c").l);
    expect(contrastRatio(out, "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  test("on a dark background it lightens until the target is met", () => {
    const out = ensureContrast("#555555", "#000000", 4.5);
    expect(hexToHsl(out).l).toBeGreaterThan(hexToHsl("#555555").l);
    expect(contrastRatio(out, "#000000")).toBeGreaterThanOrEqual(4.5);
  });

  test("preserves hue and does not invent saturation", () => {
    const out = ensureContrast("#7aa2c8", "#ffffff", 4.5);
    expect(Math.abs(hexToHsl(out).h - hexToHsl("#7aa2c8").h)).toBeLessThan(2);
    expect(hexToHsl(out).s).toBeCloseTo(hexToHsl("#7aa2c8").s, 1);
  });


  test("reaches the target over a mid-tone background, where the naive direction rule fails", () => {
    // #939393 has luminance .29 — under the "is the background light" rule it
    // reads as dark and the foreground gets pushed toward white, which tops
    // out at 3.07:1. Black reaches 6.84:1. The scan must find that side.
    const out = ensureContrast("#939393", "#939393", 4.5);
    expect(contrastRatio(out, "#939393")).toBeGreaterThanOrEqual(4.5);
  });

  test("returns the NEAREST legible lightness, not an extreme", () => {
    const out = ensureContrast("#8c8c8c", "#ffffff", 4.5);
    // 4.5:1 on white is reached around #767676; a lazy implementation that
    // jumps to the extreme would return black.
    expect(hexToHsl(out).l).toBeGreaterThan(0.3);
    expect(contrastRatio(out, "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  test("crosses the background when the near side cannot reach the target", () => {
    // Foreground slightly lighter than a mid-tone background. The light side
    // tops out at 3.07:1 (pure white), so 6:1 only exists past the background
    // on the dark side — a monotonic search from one end never finds it.
    const out = ensureContrast("#a0a0a0", "#939393", 6);
    expect(contrastRatio(out, "#939393")).toBeGreaterThanOrEqual(6);
    expect(hexToHsl(out).l).toBeLessThan(hexToHsl("#939393").l);
  });

  test("an unreachable-by-a-hair target settles on the most legible extreme", () => {
    // 7:1 does not exist against #939393 at any lightness — black is 6.84.
    const out = ensureContrast("#a0a0a0", "#939393", 7);
    expect(out).toBe("#000000");
  });

  test("a missing or nonsensical target leaves the color alone", () => {
    // Guards a family declaring contrastAgainst without contrastTarget: the
    // comparison would be false everywhere and the scan would run to an
    // extreme, silently painting text black.
    expect(ensureContrast("#8c8c8c", "#ffffff", undefined)).toBe("#8c8c8c");
    expect(ensureContrast("#8c8c8c", "#ffffff", 1)).toBe("#8c8c8c");
    expect(ensureContrast("#8c8c8c", "#ffffff", 0)).toBe("#8c8c8c");
  });

  test("an unreachable target returns a valid hex at the extreme instead of throwing", () => {
    const out = ensureContrast("#ffffff", "#ffffff", 21);
    expect(out).toMatch(/^#[0-9a-f]{6}$/);
  });

  test("stops at the extreme rather than wrapping past it", () => {
    // black text on white already exceeds any reachable target; must stay put
    expect(ensureContrast("#000000", "#ffffff", 21)).toBe("#000000");
  });
});

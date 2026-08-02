const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const parseHex = (hex) => {
  const s = String(hex || "").trim();
  const short = /^#([0-9a-f]{3})$/i.exec(s);
  if (short) {
    const v = short[1];
    return [
      parseInt(v[0] + v[0], 16),
      parseInt(v[1] + v[1], 16),
      parseInt(v[2] + v[2], 16),
    ];
  }
  const full = /^#([0-9a-f]{6})$/i.exec(s);
  if (full) {
    const v = full[1];
    return [
      parseInt(v.slice(0, 2), 16),
      parseInt(v.slice(2, 4), 16),
      parseInt(v.slice(4, 6), 16),
    ];
  }
  return [0, 0, 0];
};

export const hexToHsl = (hex) => {
  const [r8, g8, b8] = parseHex(hex);
  const r = r8 / 255;
  const g = g8 / 255;
  const b = b8 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  const d = max - min;
  if (d !== 0) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  return { h, s, l };
};

export const hslToHex = (h, s, l) => {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (v) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
};

/* WCAG 2.1 relative luminance + contrast ratio. The theme editor's guardrail
   and the factory-floor machine gate both measure with this, so there is one
   definition rather than a copy per call site. */
const relativeLuminance = (hex) => {
  const [r, g, b] = parseHex(hex).map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export const contrastRatio = (aHex, bHex) => {
  const la = relativeLuminance(aHex);
  const lb = relativeLuminance(bHex);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

/* Push a foreground color along lightness — away from the background — until
   it clears `target`, keeping hue and saturation. Returns the INPUT UNCHANGED
   when it already clears, which is load-bearing: the guardrail must never
   rewrite a factory value (spec §4, and the reason the muted threshold is 3.0
   rather than 4.5). An unreachable target settles at the extreme instead of
   throwing — a theme with no legal answer still has to render.

   Only auto-DERIVED values get clamped by this. A color the user picked by
   hand is warned about, never silently changed. */
const CONTRAST_STEP = 1 / 255; // one 8-bit level; finer than the output can express

export const ensureContrast = (fgHex, bgHex, target) => {
  /* No meaningful requirement (missing or nonsensical target) means no
     adjustment. Without this, an undefined target makes every comparison
     false and the search runs to an extreme — a config typo would silently
     paint text black. */
  if (!(target > 1)) return fgHex;
  if (contrastRatio(fgHex, bgHex) >= target) return fgHex;

  const fg = hexToHsl(fgHex);
  /* Walk outward from the author's lightness in both directions at once and
     take the first level that clears — the nearest legible color to what they
     asked for.

     Deliberately not a binary search toward one chosen extreme. Contrast is
     not monotonic along lightness: it falls to 1 at the background's own
     level and rises on either side, so a search that assumes monotonicity
     breaks whenever the foreground starts on the far side of the background.
     Nor can the direction be read off "is the background light": the point
     where black and white give equal contrast sits at luminance ≈0.179, not
     0.5, so every mid-tone backdrop in between would be sent the wrong way —
     toward an extreme that cannot reach the target even though the other one
     can. Scanning both sides sidesteps the question entirely, and 255 steps
     is nothing for an operation that runs on a theme edit. */
  for (let delta = CONTRAST_STEP; delta <= 1; delta += CONTRAST_STEP) {
    for (const direction of [-1, 1]) {
      const l = fg.l + direction * delta;
      if (l < 0 || l > 1) continue;
      const candidate = hslToHex(fg.h, fg.s, l);
      if (contrastRatio(candidate, bgHex) >= target) return candidate;
    }
  }
  /* Unreachable at any lightness for this hue and saturation — settle on
     whichever extreme is most legible rather than throwing. A theme with no
     legal answer still has to render. */
  const black = hslToHex(fg.h, fg.s, 0);
  const white = hslToHex(fg.h, fg.s, 1);
  return contrastRatio(black, bgHex) >= contrastRatio(white, bgHex)
    ? black
    : white;
};

/* Saturation-matching constants (spec §2.1, frozen values). A ref pair whose
   base saturation is below S_ACHROMATIC cannot express a meaningful S ratio
   (0/0) — fall back to capping the output at S_NEUTRAL_CAP, the centroid of
   the chromatic presets' muted saturations. Identity holds on both branches:
   base === refBase reproduces refTier exactly. */
const S_ACHROMATIC = 0.06;
const S_NEUTRAL_CAP = 0.2;
const S_RATIO_MIN = 0.25;
const S_RATIO_MAX = 1.15;

export const deriveTier = (baseHex, refBaseHex, refTierHex, opts = {}) => {
  const minStep = opts.minStep == null ? 0.04 : opts.minStep;
  const base = hexToHsl(baseHex);
  const refBase = hexToHsl(refBaseHex);
  const refTier = hexToHsl(refTierHex);
  const offset = refTier.l - refBase.l;
  let l = clamp(base.l + offset, 0, 1);
  if (offset !== 0 && Math.abs(l - base.l) < minStep) {
    const dir = offset > 0 ? 1 : -1;
    l = clamp(base.l + dir * minStep, 0, 1);
  }
  let s = base.s;
  if (opts.matchSaturation) {
    s =
      refBase.s >= S_ACHROMATIC
        ? base.s * clamp(refTier.s / refBase.s, S_RATIO_MIN, S_RATIO_MAX)
        : Math.min(base.s, S_NEUTRAL_CAP);
    s = clamp(s, 0, 1);
  }
  return hslToHex(base.h, s, l);
};

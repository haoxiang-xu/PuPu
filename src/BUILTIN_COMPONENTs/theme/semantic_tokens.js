export const SEMANTIC_TOKEN_KEYS = [
  "accent",
  "background",
  "sidebar",
  "surface",
  "text",
  "textMuted",
  "border",
  "success",
  "danger",
];

/* Single source of truth for token families (spec §3, P0). A family = a root
   token whose child tiers auto-derive from it (deriveTier) when the root is
   customized. The resolver, storage, editor state, and editor UI must all
   read this table — never re-declare the child list locally. Children order
   is meaningful (it is the editor's row order). */
export const SEMANTIC_FAMILIES = {
  background: { children: ["sidebar", "surface"] },
  /* Muted text follows the text color. `matchSaturation` matters here in a way
     it does not for backgrounds: every chromatic preset ships a muted that is
     markedly LESS saturated than its text (ratios .33–.58), so a
     lightness-only derivation would hand back a vivid tint as secondary text.
     `contrastAgainst`/`contrastTarget` clamp the derived value so a custom
     text color cannot quietly push muted text below legibility — the target
     is 3.0 because the shipped default measures 3.36, and a guardrail that
     rewrites the factory palette is a guardrail set wrong. */
  text: {
    children: ["textMuted"],
    matchSaturation: true,
    contrastAgainst: "background",
    contrastTarget: 3.0,
  },
};

/* Legibility pairs the editor warns about, and that contrast_guard.test.js
   holds the presets to. One table, because a warning threshold that has
   drifted from the gate protecting it is worse than no gate: the app would
   warn about palettes the suite calls fine, or stay silent about ones it
   would reject.

   accent/background is deliberately absent. Its factory floor is 2.18
   (default light's #65c466 on white), so a 3:1 rule would have the default
   theme warning about itself the moment the editor opens. Whether to repaint
   the brand accent is a product decision, not one a guardrail gets to force;
   contrast_guard.test.js pins the reason so the exclusion is revisited if the
   default ever changes. Thresholds must stay at or under the measured floors
   — that gate is the whole point. */
export const CONTRAST_CHECKS = [
  { fg: "text", bg: "background", min: 4.5 },
  { fg: "text", bg: "surface", min: 4.5 },
  { fg: "text", bg: "sidebar", min: 4.5 },
  { fg: "textMuted", bg: "background", min: 3.0 },
];

/* Strength steps (spec §2.0 "强度档"): same color, different alpha. Unlike a
   family tier these are NOT separate tokens — they are deterministic
   derivations, so they never enter SEMANTIC_FAMILIES, never reach the color
   picker, and never take a slot in the custom bag. A user tunes them, if at
   all, through the JSON details channel.

   `source` names the palette token whose ink they are cut from. `overlay` has
   no root of its own: neutral ink overlays are what the app already does
   everywhere, and giving them a root would cost a tenth token plus a concept
   almost nobody needs. If tinted hover is ever wanted, adding an `overlay`
   root that falls back to text stays purely additive.

   `detailsKey` names are a published contract — append only, never rename.
   The three border keys predate this table and are carried verbatim. */
export const LADDER = {
  text: {
    source: "text",
    steps: {
      strong: { cssVar: "text-strong", detailsKey: "textStrongAlpha", light: 0.88, dark: 0.92 },
      secondary: { cssVar: "text-secondary", detailsKey: "textSecondaryAlpha", light: 0.68, dark: 0.72 },
      faint: { cssVar: "text-faint", detailsKey: "textFaintAlpha", light: 0.35, dark: 0.38 },
      disabled: { cssVar: "text-disabled", detailsKey: "textDisabledAlpha", light: 0.2, dark: 0.22 },
    },
  },
  overlay: {
    source: "text",
    steps: {
      hover: { cssVar: "overlay-hover", detailsKey: "overlayHoverAlpha", light: 0.07, dark: 0.08 },
      active: { cssVar: "overlay-active", detailsKey: "overlayActiveAlpha", light: 0.1, dark: 0.12 },
      selected: { cssVar: "overlay-selected", detailsKey: "overlaySelectedAlpha", light: 0.06, dark: 0.1 },
      ghost: { cssVar: "overlay-ghost", detailsKey: "overlayGhostAlpha", light: 0.04, dark: 0.05 },
    },
  },
  /* Shipped before this table existed; same alpha in both modes, so folding it
     in here is a mechanism change with no value change. */
  border: {
    source: "border",
    steps: {
      strong: { cssVar: "border-strong", detailsKey: "borderAlphaStrong", light: 0.9, dark: 0.9 },
      mid: { cssVar: "border-mid", detailsKey: "borderAlphaMid", light: 0.55, dark: 0.55 },
      subtle: { cssVar: "border-subtle", detailsKey: "borderAlphaSubtle", light: 0.3, dark: 0.3 },
    },
  },
};

export const SEMANTIC_DEFAULTS = {
  light_mode: {
    accent: "#65c466",
    background: "#ffffff",
    sidebar: "#f5f5f5",
    surface: "#ffffff",
    text: "#222222",
    textMuted: "#8c8c8c",
    border: "#e6e6e6",
    success: "#22c55e",
    danger: "#dc3545",
  },
  dark_mode: {
    accent: "#65c466",
    background: "#121212",
    sidebar: "#151515",
    surface: "#1e1e1e",
    text: "#ffffff",
    textMuted: "#8a8a8a",
    border: "#2e2e2e",
    success: "#4ade80",
    danger: "#f87171",
  },
};

export const SEMANTIC_PRESETS = {
  default: SEMANTIC_DEFAULTS,
  ocean: {
    light_mode: {
      accent: "#0ea5e9",
      background: "#f7fbfd",
      sidebar: "#eef5f9",
      surface: "#ffffff",
      text: "#0f2330",
      textMuted: "#5b7585",
      border: "#d8e6ee",
      success: "#22c55e",
      danger: "#dc3545",
    },
    dark_mode: {
      accent: "#38bdf8",
      background: "#0b1620",
      sidebar: "#0f1d28",
      surface: "#13232f",
      text: "#e6f2f8",
      textMuted: "#7d97a6",
      border: "#233a48",
      success: "#4ade80",
      danger: "#f87171",
    },
  },
  warm: {
    light_mode: {
      accent: "#f97316",
      background: "#fffaf5",
      sidebar: "#f6efe7",
      surface: "#ffffff",
      text: "#2b1d12",
      textMuted: "#9c7a60",
      border: "#f0e2d4",
      success: "#22c55e",
      danger: "#dc3545",
    },
    dark_mode: {
      accent: "#fb923c",
      background: "#1a120b",
      sidebar: "#1f160d",
      surface: "#241910",
      text: "#f7ece1",
      textMuted: "#b08e72",
      border: "#3a2a1c",
      success: "#4ade80",
      danger: "#f87171",
    },
  },
  high_contrast: {
    light_mode: {
      accent: "#0040ff",
      background: "#ffffff",
      sidebar: "#f0f0f0",
      surface: "#ffffff",
      text: "#000000",
      textMuted: "#595959",
      border: "#6b6b6b",
      success: "#008a00",
      danger: "#c40000",
    },
    dark_mode: {
      accent: "#5b8cff",
      background: "#000000",
      sidebar: "#050505",
      surface: "#0a0a0a",
      text: "#ffffff",
      textMuted: "#b3b3b3",
      border: "#8a8a8a",
      success: "#46e046",
      danger: "#ff5a5a",
    },
    details: {
      light_mode: {
        chipBorder: "rgba(107,107,107,0.25)",
        menuBorder: "rgba(107,107,107,0.32)",
        cardBorder: "rgba(107,107,107,0.28)",
      },
      dark_mode: {
        chipBorder: "rgba(138,138,138,0.25)",
        menuBorder: "rgba(138,138,138,0.32)",
        cardBorder: "rgba(138,138,138,0.28)",
      },
    },
  },
  graphite: {
    light_mode: {
      accent: "#4a4a4a",
      background: "#ffffff",
      sidebar: "#f4f4f4",
      surface: "#ffffff",
      text: "#1f1f1f",
      textMuted: "#737373",
      border: "#e2e2e2",
      success: "#22c55e",
      danger: "#dc3545",
    },
    dark_mode: {
      accent: "#d4d4d4",
      background: "#111111",
      sidebar: "#161616",
      surface: "#1d1d1d",
      text: "#f5f5f5",
      textMuted: "#8f8f8f",
      border: "#2c2c2c",
      success: "#4ade80",
      danger: "#f87171",
    },
  },
  violet: {
    light_mode: {
      accent: "#7c3aed",
      background: "#fdfcff",
      sidebar: "#f5f2fb",
      surface: "#ffffff",
      text: "#241b35",
      textMuted: "#7a7090",
      border: "#e6e0f0",
      success: "#22c55e",
      danger: "#dc3545",
    },
    dark_mode: {
      accent: "#a78bfa",
      background: "#131020",
      sidebar: "#171327",
      surface: "#1d1830",
      text: "#efeaf8",
      textMuted: "#948aac",
      border: "#322a48",
      success: "#4ade80",
      danger: "#f87171",
    },
  },
  rose: {
    light_mode: {
      accent: "#db2777",
      background: "#fffafc",
      sidebar: "#faf0f5",
      surface: "#ffffff",
      text: "#341421",
      textMuted: "#9c7288",
      border: "#f2dde7",
      success: "#22c55e",
      danger: "#b91c1c",
    },
    dark_mode: {
      accent: "#f472b6",
      background: "#1c1016",
      sidebar: "#21141b",
      surface: "#281a21",
      text: "#f8ecf1",
      textMuted: "#b08ea0",
      border: "#3e2a34",
      success: "#4ade80",
      danger: "#fca5a5",
    },
  },
  nord: {
    light_mode: {
      accent: "#5e81ac",
      background: "#eceff4",
      sidebar: "#e5e9f0",
      surface: "#f5f7fa",
      text: "#2e3440",
      textMuted: "#4c566a",
      border: "#d8dee9",
      success: "#4c7a44",
      danger: "#a54049",
    },
    dark_mode: {
      accent: "#88c0d0",
      background: "#2e3440",
      sidebar: "#3b4252",
      surface: "#434c5e",
      text: "#eceff4",
      textMuted: "#d8dee9",
      border: "#4c566a",
      success: "#a3be8c",
      danger: "#bf616a",
    },
  },
  midnight: {
    light_mode: {
      accent: "#1f6feb",
      background: "#fbfcfe",
      sidebar: "#eef2f7",
      surface: "#ffffff",
      text: "#1f2733",
      textMuted: "#6b7687",
      border: "#d8dfe9",
      success: "#1a7f37",
      danger: "#cf222e",
    },
    dark_mode: {
      accent: "#3b82f6",
      background: "#161c28",
      sidebar: "#131824",
      surface: "#1e2635",
      text: "#d7dee8",
      textMuted: "#8a94a6",
      border: "#2c3648",
      success: "#3fb950",
      danger: "#f85149",
    },
  },
};

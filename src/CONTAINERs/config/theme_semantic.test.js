import {
  hexToRgbTriplet,
  resolveSemanticPalette,
  semanticCssVars,
  applySemanticCssVars,
  applySemanticPaletteToTheme,
  BORDER_TIER_ALPHA,
  DETAIL_DEFAULTS,
  resolveThemeDetails,
  persistBootPalette,
  BOOT_PALETTE_STORAGE_KEY,
} from "./theme_semantic";
import {
  SEMANTIC_TOKEN_KEYS,
  SEMANTIC_DEFAULTS,
  SEMANTIC_FAMILIES,
  SEMANTIC_PRESETS,
  LADDER,
} from "../../BUILTIN_COMPONENTs/theme/semantic_tokens";
import { contrastRatio, hexToHsl } from "../../BUILTIN_COMPONENTs/theme/color_derive";

describe("hexToRgbTriplet", () => {
  test("converts 6-digit hex to 'r,g,b'", () => {
    expect(hexToRgbTriplet("#65c466")).toBe("101,196,102");
  });
  test("converts 3-digit hex", () => {
    expect(hexToRgbTriplet("#fff")).toBe("255,255,255");
  });
  test("returns null for invalid input", () => {
    expect(hexToRgbTriplet("nope")).toBeNull();
  });
});

describe("resolveSemanticPalette", () => {
  test("returns defaults when no preset/custom", () => {
    const p = resolveSemanticPalette("light_mode", {});
    expect(p).toEqual(SEMANTIC_DEFAULTS.light_mode);
  });
  test("preset overrides defaults", () => {
    const p = resolveSemanticPalette("dark_mode", { preset: "ocean" });
    expect(p.accent).toBe("#38bdf8");
  });
  test("custom overrides preset, only for provided keys", () => {
    const p = resolveSemanticPalette("light_mode", {
      preset: "ocean",
      custom: { light_mode: { accent: "#123456" } },
    });
    expect(p.accent).toBe("#123456");
    expect(p.background).toBe("#f7fbfd"); // from ocean
  });
  test("unknown preset falls back to defaults", () => {
    const p = resolveSemanticPalette("light_mode", { preset: "nope" });
    expect(p.accent).toBe("#65c466");
  });
});

describe("semanticCssVars", () => {
  test("maps each token to hex var + rgb var", () => {
    const vars = semanticCssVars({ accent: "#65c466" });
    expect(vars["--pupu-accent"]).toBe("#65c466");
    expect(vars["--pupu-accent-rgb"]).toBe("101,196,102");
  });
  test("uses kebab var name for textMuted", () => {
    const vars = semanticCssVars({ textMuted: "#8c8c8c" });
    expect(vars["--pupu-text-muted"]).toBe("#8c8c8c");
  });
});

describe("semanticCssVars border strength tiers", () => {
  test("border key emits three additional strength vars as exact rgba strings", () => {
    const vars = semanticCssVars({ border: "#2e2e2e" });
    expect(vars["--pupu-border"]).toBe("#2e2e2e");
    expect(vars["--pupu-border-rgb"]).toBe("46,46,46");
    expect(vars["--pupu-border-strong"]).toBe(
      `rgba(46,46,46, ${BORDER_TIER_ALPHA.strong})`,
    );
    expect(vars["--pupu-border-mid"]).toBe(
      `rgba(46,46,46, ${BORDER_TIER_ALPHA.mid})`,
    );
    expect(vars["--pupu-border-subtle"]).toBe(
      `rgba(46,46,46, ${BORDER_TIER_ALPHA.subtle})`,
    );
  });

  test("BORDER_TIER_ALPHA holds the CEO-approved tier values", () => {
    expect(BORDER_TIER_ALPHA).toEqual({ strong: 0.9, mid: 0.55, subtle: 0.3 });
  });

  test("does not emit strength vars for other palette keys", () => {
    const vars = semanticCssVars({ accent: "#65c466" });
    expect(vars["--pupu-accent-strong"]).toBeUndefined();
    expect(vars["--pupu-accent-mid"]).toBeUndefined();
    expect(vars["--pupu-accent-subtle"]).toBeUndefined();
  });
});

describe("applySemanticPaletteToTheme modal border uses BORDER_TIER_ALPHA.strong", () => {
  test("modal border alpha matches the strong tier constant (single source of truth)", () => {
    const themed = applySemanticPaletteToTheme(
      { modal: {} },
      {
        accent: "#112233",
        background: "#abcdef",
        surface: "#fedcba",
        text: "#010203",
        textMuted: "#445566",
        border: "#2e2e2e",
        success: "#00aa00",
        danger: "#aa0000",
      },
    );
    expect(themed.modal.border).toBe(
      `1px solid rgba(46,46,46, ${BORDER_TIER_ALPHA.strong})`,
    );
  });
});

describe("DETAIL_DEFAULTS", () => {
  test("holds the fallback details values (chipBorder transparent + tier alphas), per mode", () => {
    const published = {
      chipBorder: "transparent",
      menuBorder: "transparent",
      cardBorder: "transparent",
      borderAlphaStrong: BORDER_TIER_ALPHA.strong,
      borderAlphaMid: BORDER_TIER_ALPHA.mid,
      borderAlphaSubtle: BORDER_TIER_ALPHA.subtle,
    };
    // Bucketed by mode (spec §5). The six published keys carry the same value
    // in both buckets — the split exists for the strength-step alphas, which
    // do differ light vs dark.
    expect(DETAIL_DEFAULTS.light_mode).toMatchObject(published);
    expect(DETAIL_DEFAULTS.dark_mode).toMatchObject(published);
  });

  /* Exhaustive, not a subset check. Every key here is a permanent contract:
     it ships in exported theme JSON, so a file written today must keep
     resolving tomorrow. A key added by accident is as much a problem as one
     removed, and only an exact-shape assertion catches the first kind. */
  test("both buckets hold exactly the published key set, with the right values", () => {
    expect(DETAIL_DEFAULTS.light_mode).toEqual({
      chipBorder: "transparent",
      menuBorder: "transparent",
      cardBorder: "transparent",
      borderAlphaStrong: 0.9,
      borderAlphaMid: 0.55,
      borderAlphaSubtle: 0.3,
      textStrongAlpha: 0.88,
      textSecondaryAlpha: 0.68,
      textFaintAlpha: 0.35,
      textDisabledAlpha: 0.2,
      overlayHoverAlpha: 0.07,
      overlayActiveAlpha: 0.1,
      overlaySelectedAlpha: 0.06,
      overlayGhostAlpha: 0.04,
    });
    expect(DETAIL_DEFAULTS.dark_mode).toEqual({
      chipBorder: "transparent",
      menuBorder: "transparent",
      cardBorder: "transparent",
      borderAlphaStrong: 0.9,
      borderAlphaMid: 0.55,
      borderAlphaSubtle: 0.3,
      textStrongAlpha: 0.92,
      textSecondaryAlpha: 0.72,
      textFaintAlpha: 0.38,
      textDisabledAlpha: 0.22,
      overlayHoverAlpha: 0.08,
      overlayActiveAlpha: 0.12,
      overlaySelectedAlpha: 0.1,
      overlayGhostAlpha: 0.05,
    });
  });
});

describe("resolveThemeDetails", () => {
  test("returns defaults when no preset/details given", () => {
    expect(resolveThemeDetails("light_mode", {})).toEqual(DETAIL_DEFAULTS.light_mode);
    expect(resolveThemeDetails("dark_mode", {})).toEqual(DETAIL_DEFAULTS.dark_mode);
  });

  test("an unknown mode falls back to the light bucket rather than emptying details", () => {
    expect(resolveThemeDetails("solar_mode", {})).toEqual(DETAIL_DEFAULTS.light_mode);
  });

  test("preset details override defaults (high_contrast chipBorder)", () => {
    const resolved = resolveThemeDetails("light_mode", { preset: "high_contrast" });
    expect(resolved.chipBorder).toBe("rgba(107,107,107,0.25)");
    expect(resolved.borderAlphaStrong).toBe(BORDER_TIER_ALPHA.strong);

    const darkResolved = resolveThemeDetails("dark_mode", { preset: "high_contrast" });
    expect(darkResolved.chipBorder).toBe("rgba(138,138,138,0.25)");
  });

  test("presets without details fall back to global defaults", () => {
    const resolved = resolveThemeDetails("light_mode", { preset: "ocean" });
    expect(resolved.chipBorder).toBe("transparent");
  });

  test("user details override preset details, only for provided keys", () => {
    const resolved = resolveThemeDetails("light_mode", {
      preset: "high_contrast",
      details: { light_mode: { chipBorder: "#ff0000" } },
    });
    expect(resolved.chipBorder).toBe("#ff0000");
    expect(resolved.borderAlphaMid).toBe(BORDER_TIER_ALPHA.mid);
  });

  test("unknown keys in user details pass through untouched (forward compat)", () => {
    const resolved = resolveThemeDetails("light_mode", {
      details: { light_mode: { futureKnob: 42 } },
    });
    expect(resolved.futureKnob).toBe(42);
    expect(resolved.chipBorder).toBe("transparent");
  });
});

describe("semanticCssVars with details (chipBorder + border tier alpha overrides)", () => {
  test("without a details arg, the border tier strings are unchanged (value lock)", () => {
    const legacy = semanticCssVars({ border: "#2e2e2e", accent: "#65c466" });
    expect(legacy["--pupu-chip-border"]).toBeUndefined();
    expect(legacy["--pupu-border-strong"]).toBe(
      `rgba(46,46,46, ${BORDER_TIER_ALPHA.strong})`,
    );
    expect(legacy["--pupu-border-mid"]).toBe(
      `rgba(46,46,46, ${BORDER_TIER_ALPHA.mid})`,
    );
    expect(legacy["--pupu-border-subtle"]).toBe(
      `rgba(46,46,46, ${BORDER_TIER_ALPHA.subtle})`,
    );
  });

  /* Every CSS variable this function can emit, listed once. Adding a variable
     is a permanent public contract (themes exported today must keep rendering
     tomorrow), so it may not happen as a silent side effect of an unrelated
     edit — it has to show up as a line in this list, in the diff, on purpose.

     This replaces an older "output is byte-identical to the legacy call" lock.
     That one asserted the RIGHT thing for a phase that added nothing, but it
     could only ever be satisfied by never emitting another variable; a phase
     whose whole job is birthing variables would have had to delete it. The
     whitelist keeps the protection and survives growth. */
  const EXPECTED_VARS = [
    "--pupu-accent",
    "--pupu-accent-rgb",
    "--pupu-background",
    "--pupu-background-rgb",
    "--pupu-sidebar",
    "--pupu-sidebar-rgb",
    "--pupu-surface",
    "--pupu-surface-rgb",
    "--pupu-text",
    "--pupu-text-rgb",
    "--pupu-text-muted",
    "--pupu-text-muted-rgb",
    "--pupu-border",
    "--pupu-border-rgb",
    "--pupu-border-strong",
    "--pupu-border-mid",
    "--pupu-border-subtle",
    // text strength steps (P1)
    "--pupu-text-strong",
    "--pupu-text-secondary",
    "--pupu-text-faint",
    "--pupu-text-disabled",
    // neutral overlay steps, cut from text ink (P1)
    "--pupu-overlay-hover",
    "--pupu-overlay-active",
    "--pupu-overlay-selected",
    "--pupu-overlay-ghost",
    "--pupu-success",
    "--pupu-success-rgb",
    "--pupu-danger",
    "--pupu-danger-rgb",
  ];
  const DETAIL_ONLY_VARS = [
    "--pupu-chip-border",
    "--pupu-menu-border",
    "--pupu-card-border",
  ];

  test("emits exactly the whitelisted variables for a full palette", () => {
    const full = resolveSemanticPalette("dark_mode", {});
    const emitted = Object.keys(semanticCssVars(full)).sort();
    expect(emitted).toEqual([...EXPECTED_VARS].sort());
  });

  test("with details, emits exactly the whitelist plus the detail-only vars", () => {
    const full = resolveSemanticPalette("dark_mode", {});
    const emitted = Object.keys(
      semanticCssVars(full, resolveThemeDetails("dark_mode", {})),
    ).sort();
    expect(emitted).toEqual([...EXPECTED_VARS, ...DETAIL_ONLY_VARS].sort());
  });

  test("with a details arg, emits --pupu-chip-border", () => {
    const vars = semanticCssVars(
      { border: "#2e2e2e" },
      { ...DETAIL_DEFAULTS.light_mode, chipBorder: "#ff0000" },
    );
    expect(vars["--pupu-chip-border"]).toBe("#ff0000");
  });

  test("with a details arg, emits --pupu-card-border", () => {
    const vars = semanticCssVars(
      { border: "#2e2e2e" },
      { ...DETAIL_DEFAULTS.light_mode, cardBorder: "#00ffee" },
    );
    expect(vars["--pupu-card-border"]).toBe("#00ffee");
  });

  test("with a details arg, uses the alpha overrides for the three border tier vars", () => {
    const vars = semanticCssVars(
      { border: "#2e2e2e" },
      {
        ...DETAIL_DEFAULTS.light_mode,
        borderAlphaStrong: 0.99,
        borderAlphaMid: 0.5,
        borderAlphaSubtle: 0.1,
      },
    );
    expect(vars["--pupu-border-strong"]).toBe("rgba(46,46,46, 0.99)");
    expect(vars["--pupu-border-mid"]).toBe("rgba(46,46,46, 0.5)");
    expect(vars["--pupu-border-subtle"]).toBe("rgba(46,46,46, 0.1)");
  });
});

describe("applySemanticCssVars", () => {
  test("writes variables onto the given element", () => {
    const el = document.createElement("div");
    applySemanticCssVars({ accent: "#65c466" }, el);
    expect(el.style.getPropertyValue("--pupu-accent")).toBe("#65c466");
    expect(el.style.getPropertyValue("--pupu-accent-rgb")).toBe("101,196,102");
  });

  test("threads a details arg through to write --pupu-chip-border", () => {
    const el = document.createElement("div");
    applySemanticCssVars(
      { border: "#2e2e2e" },
      el,
      { ...DETAIL_DEFAULTS.light_mode, chipBorder: "#00ff00" },
    );
    expect(el.style.getPropertyValue("--pupu-chip-border")).toBe("#00ff00");
  });
});

describe("applySemanticPaletteToTheme", () => {
  test("projects semantic colors onto legacy theme fields", () => {
    const themed = applySemanticPaletteToTheme(
      {
        color: "#000000",
        backgroundColor: "#ffffff",
        modal: { backgroundColor: "#ffffff" },
        input: { outline: { onBlur: "2px solid transparent" } },
        select: {
          option: {
            hoverBackgroundColor: "rgba(0, 0, 0, 0.06)",
            selectedBackgroundColor: "rgba(0, 0, 0, 0.09)",
            disabledColor: "rgba(0, 0, 0, 0.35)",
          },
        },
        slider: { activeColor: "#111111" },
        tooltip: { backgroundColor: "#222222" },
        flow_editor: { canvasBackground: "#333333" },
      },
      {
        accent: "#112233",
        background: "#abcdef",
        surface: "#fedcba",
        text: "#010203",
        textMuted: "#445566",
        border: "#778899",
        success: "#00aa00",
        danger: "#aa0000",
      },
    );

    expect(themed.backgroundColor).toBe("#abcdef");
    expect(themed.color).toBe("#010203");
    expect(themed.highlightColor).toBe("#112233");
    expect(themed.modal.backgroundColor).toBe("#abcdef");
    expect(themed.input.outline.onBlur).toBe("2px solid transparent");
    expect(themed.input.outline.onFocus).toBe("2px solid #112233");
    expect(themed.select.option.hoverBackgroundColor).toBe(
      "rgba(0, 0, 0, 0.06)",
    );
    expect(themed.select.option.selectedBackgroundColor).toBe(
      "rgba(0, 0, 0, 0.09)",
    );
    expect(themed.select.option.disabledColor).toBe("rgba(0, 0, 0, 0.35)");
    expect(themed.modal.errorAccent).toBe("#aa0000");
    expect(themed.modal.successAccent).toBe("#00aa00");
    expect(themed.slider.activeColor).toBe("#111111");
    expect(themed.tooltip.backgroundColor).toBe("#222222");
    expect(themed.flow_editor.canvasBackground).toBe("#333333");
  });
});

describe("resolveSemanticPalette auto-derivation", () => {
  test("auto sidebar/surface derive from a custom background", () => {
    const p = resolveSemanticPalette("dark_mode", {
      preset: "default",
      custom: { dark_mode: { background: "#202028" } },
    });
    // derived, not the static defaults
    expect(p.surface).not.toBe("#1e1e1e");
    expect(p.sidebar).not.toBe("#151515");
    // surface sits above (lighter than) base in dark mode
    expect(p.surface).not.toBe(p.background);
  });

  test("default base reproduces default tiers (zero regression)", () => {
    const p = resolveSemanticPalette("dark_mode", { preset: "default", custom: {} });
    expect(p.background).toBe("#121212");
    expect(p.surface).toBe("#1e1e1e");
    expect(p.sidebar).toBe("#151515");
  });

  test("explicit override wins over derivation", () => {
    const p = resolveSemanticPalette("dark_mode", {
      preset: "default",
      custom: { dark_mode: { background: "#202028", surface: "#333333" } },
    });
    expect(p.surface).toBe("#333333");
  });

  test("derives every SEMANTIC_FAMILIES child when its root is customized (table-driven gate)", () => {
    for (const [root, fam] of Object.entries(SEMANTIC_FAMILIES)) {
      const palette = resolveSemanticPalette("dark_mode", {
        custom: { dark_mode: { [root]: "#0b1620" } },
      });
      for (const child of fam.children) {
        expect(palette[child]).not.toBe(SEMANTIC_DEFAULTS.dark_mode[child]);
      }
    }
  });


  test("a root stored as an empty string does not count as customized", () => {
    // The value resolution uses `||`, so "" falls through to the preset. The
    // gate has to agree, or tiers derive from a color nobody is looking at.
    const p = resolveSemanticPalette("dark_mode", {
      preset: "default",
      custom: { dark_mode: { background: "" } },
    });
    expect(p.sidebar).toBe(SEMANTIC_DEFAULTS.dark_mode.sidebar);
    expect(p.surface).toBe(SEMANTIC_DEFAULTS.dark_mode.surface);
  });

  test("customizing a non-family token derives nothing", () => {
    const palette = resolveSemanticPalette("dark_mode", {
      custom: { dark_mode: { text: "#aabbcc" } },
    });
    expect(palette.sidebar).toBe(SEMANTIC_DEFAULTS.dark_mode.sidebar);
    expect(palette.surface).toBe(SEMANTIC_DEFAULTS.dark_mode.surface);
  });
});

describe("applySemanticPaletteToTheme deep background family (phase 3)", () => {
  const BASE = {
    code: { backgroundColor: "#1E1E1E", fontSize: 12 },
    textfield: { backgroundColor: "rgba(30, 30, 30, 0.95)" },
    markdown: {
      color: "#EAEAEA",
      pre: { backgroundColor: "#1E1E1E", padding: 10 },
      table: { headerBackground: "#222222", borderColor: "#333333" },
    },
  };

  test("dark mode maps deep sinks to surface tier", () => {
    const palette = resolveSemanticPalette("dark_mode", {});
    const out = applySemanticPaletteToTheme(BASE, palette, "dark_mode");
    expect(out.code.backgroundColor).toBe("#1e1e1e");
    expect(out.markdown.pre.backgroundColor).toBe("#1e1e1e");
    expect(out.markdown.table.headerBackground).toBe("#1e1e1e");
    expect(out.textfield.backgroundColor).toBe("rgba(30,30,30, 0.95)");
    // non-color keys preserved
    expect(out.code.fontSize).toBe(12);
    expect(out.markdown.pre.padding).toBe(10);
    expect(out.markdown.table.borderColor).toBe("#333333");
  });

  test("light mode maps deep sinks to sidebar tier", () => {
    const palette = resolveSemanticPalette("light_mode", {});
    const out = applySemanticPaletteToTheme(BASE, palette, "light_mode");
    expect(out.code.backgroundColor).toBe("#f5f5f5");
    expect(out.markdown.pre.backgroundColor).toBe("#f5f5f5");
    expect(out.markdown.table.headerBackground).toBe("#f5f5f5");
    expect(out.textfield.backgroundColor).toBe("rgba(255,255,255, 0.95)");
  });

  test("custom palette follows through deep sinks", () => {
    const palette = resolveSemanticPalette("dark_mode", {
      preset: "ocean",
    });
    const out = applySemanticPaletteToTheme(BASE, palette, "dark_mode");
    expect(out.code.backgroundColor).toBe("#13232f");
    expect(out.textfield.backgroundColor).toBe("rgba(19,35,47, 0.95)");
  });

  test("omitting mode keeps legacy behavior (no deep mapping)", () => {
    const palette = resolveSemanticPalette("dark_mode", {});
    const out = applySemanticPaletteToTheme(BASE, palette);
    expect(out.code).toBe(BASE.code);
    expect(out.textfield).toBe(BASE.textfield);
  });

  test("switch on-state follows accent", () => {
    const base = { switch: { backgroundColor: "#CCCCCC", backgroundColor_on: "#65C467", color: "#FFFFFF" } };
    const palette = resolveSemanticPalette("dark_mode", { preset: "ocean" });
    const out = applySemanticPaletteToTheme(base, palette, "dark_mode");
    expect(out.switch.backgroundColor_on).toBe(palette.accent);
    /* off track follows the theme: 20% text (was a base pass-through gray
       that could vanish against custom palettes) */
    const [tr, tg, tb] = [1, 3, 5].map((i) =>
      parseInt(palette.text.slice(i, i + 2), 16),
    );
    expect(out.switch.backgroundColor).toBe(`rgba(${tr},${tg},${tb}, 0.2)`);
    // thumb is a control chip → surface tier (light exact, dark #222222→#1e1e1e ≤4/255)
    expect(out.switch.color).toBe(palette.surface);
  });
});

describe("persistBootPalette", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test("writes background/text/textMuted/accent as plain JSON under the boot palette key", () => {
    persistBootPalette({
      accent: "#65c466",
      background: "#101010",
      text: "#ffffff",
      textMuted: "#a0a0a0",
      surface: "#1a1a1a",
    });

    const raw = window.localStorage.getItem(BOOT_PALETTE_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw)).toEqual({
      background: "#101010",
      text: "#ffffff",
      textMuted: "#a0a0a0",
      accent: "#65c466",
    });
  });

  test("falls back textMuted to text when textMuted is absent", () => {
    persistBootPalette({ accent: "#65c466", background: "#101010", text: "#ffffff" });
    const parsed = JSON.parse(window.localStorage.getItem(BOOT_PALETTE_STORAGE_KEY));
    expect(parsed.textMuted).toBe("#ffffff");
  });

  test("does not write when required fields are missing", () => {
    persistBootPalette({ accent: "#65c466" });
    expect(window.localStorage.getItem(BOOT_PALETTE_STORAGE_KEY)).toBeNull();
  });

  test("is a no-op for null/undefined palettes", () => {
    expect(() => persistBootPalette(null)).not.toThrow();
    expect(() => persistBootPalette(undefined)).not.toThrow();
    expect(window.localStorage.getItem(BOOT_PALETTE_STORAGE_KEY)).toBeNull();
  });

  test("real resolved palette from resolveSemanticPalette round-trips cleanly", () => {
    const palette = resolveSemanticPalette("dark_mode", { preset: "ocean" });
    persistBootPalette(palette);
    const parsed = JSON.parse(window.localStorage.getItem(BOOT_PALETTE_STORAGE_KEY));
    expect(parsed.accent).toBe(palette.accent);
    expect(parsed.background).toBe(palette.background);
  });
});

describe("LADDER strength steps (P1)", () => {
  test("the table's details keys and css vars are each unique, and sources are real tokens", () => {
    const keys = [];
    const vars = [];
    for (const [name, family] of Object.entries(LADDER)) {
      expect(SEMANTIC_TOKEN_KEYS).toContain(family.source);
      for (const step of Object.values(family.steps)) {
        keys.push(step.detailsKey);
        vars.push(step.cssVar);
        expect(step.light).toBeGreaterThan(0);
        expect(step.light).toBeLessThanOrEqual(1);
        expect(step.dark).toBeGreaterThan(0);
        expect(step.dark).toBeLessThanOrEqual(1);
      }
      expect(name.length).toBeGreaterThan(0);
    }
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(vars).size).toBe(vars.length);
  });

  test("the three border steps keep their published details key names (one-way door)", () => {
    expect(LADDER.border.steps.strong.detailsKey).toBe("borderAlphaStrong");
    expect(LADDER.border.steps.mid.detailsKey).toBe("borderAlphaMid");
    expect(LADDER.border.steps.subtle.detailsKey).toBe("borderAlphaSubtle");
    // and the same alpha in both modes, which is why folding them in changed nothing
    for (const step of Object.values(LADDER.border.steps)) {
      expect(step.light).toBe(step.dark);
    }
  });

  test("text steps are cut from the text token's ink", () => {
    const vars = semanticCssVars({ text: "#ffffff" });
    expect(vars["--pupu-text-strong"]).toBe("rgba(255,255,255, 0.88)");
    expect(vars["--pupu-text-faint"]).toBe("rgba(255,255,255, 0.35)");
  });

  test("overlay steps have no root of their own and are cut from text ink too", () => {
    const vars = semanticCssVars({ text: "#222222" });
    expect(vars["--pupu-overlay-hover"]).toBe("rgba(34,34,34, 0.07)");
    expect(vars["--pupu-overlay-selected"]).toBe("rgba(34,34,34, 0.06)");
    // no --pupu-overlay token color exists; overlay is steps-only
    expect(vars["--pupu-overlay"]).toBeUndefined();
  });

  test("dark mode gets the dark alphas through the resolved details bag", () => {
    const palette = resolveSemanticPalette("dark_mode", {});
    const light = semanticCssVars(palette, resolveThemeDetails("light_mode", {}));
    const dark = semanticCssVars(palette, resolveThemeDetails("dark_mode", {}));
    expect(light["--pupu-text-strong"]).toContain("0.88");
    expect(dark["--pupu-text-strong"]).toContain("0.92");
    expect(light["--pupu-overlay-selected"]).toContain("0.06");
    expect(dark["--pupu-overlay-selected"]).toContain("0.1");
  });


  test("every step emits the exact alpha its table row declares, in both modes", () => {
    // The whitelist lock guards variable NAMES. This guards their VALUES —
    // without it a wrong alpha ships silently inside a contract that is
    // append-only once published.
    const palette = { text: "#ffffff", border: "#2e2e2e" };
    for (const mode of ["light_mode", "dark_mode"]) {
      const vars = semanticCssVars(palette, resolveThemeDetails(mode, {}));
      const key = mode === "dark_mode" ? "dark" : "light";
      for (const family of Object.values(LADDER)) {
        const rgb = family.source === "border" ? "46,46,46" : "255,255,255";
        for (const step of Object.values(family.steps)) {
          expect(vars[`--pupu-${step.cssVar}`]).toBe(
            `rgba(${rgb}, ${step[key]})`,
          );
        }
      }
    }
  });

  test("a details override wins over the table default", () => {
    const palette = resolveSemanticPalette("dark_mode", {});
    const vars = semanticCssVars(palette, {
      ...resolveThemeDetails("dark_mode", {}),
      textFaintAlpha: 0.5,
    });
    expect(vars["--pupu-text-faint"]).toContain("0.5");
  });

  test("steps are skipped when their source token is absent from the palette", () => {
    const vars = semanticCssVars({ border: "#2e2e2e" });
    expect(vars["--pupu-border-strong"]).toBeDefined();
    expect(vars["--pupu-text-strong"]).toBeUndefined();
    expect(vars["--pupu-overlay-hover"]).toBeUndefined();
  });
});

describe("textMuted as an auto tier of text (P1)", () => {
  const PRESETS = Object.keys(SEMANTIC_PRESETS);
  const MODES = ["light_mode", "dark_mode"];

  test("with text untouched, every preset's muted is byte-identical to what it shipped", () => {
    // The zero-visual-change promise for this phase, asserted over the whole
    // factory matrix rather than a sample: derivation must not fire at all
    // until the user customizes the root.
    const drifted = [];
    for (const preset of PRESETS) {
      for (const mode of MODES) {
        const shipped = SEMANTIC_PRESETS[preset][mode].textMuted;
        const resolved = resolveSemanticPalette(mode, { preset, custom: {} }).textMuted;
        if (resolved !== shipped) {
          drifted.push(`${preset}/${mode}: ${shipped} -> ${resolved}`);
        }
      }
    }
    expect(drifted).toEqual([]);
  });

  test("customizing text derives muted, and the derived value stays legible", () => {
    const p = resolveSemanticPalette("dark_mode", {
      preset: "default",
      custom: { dark_mode: { text: "#38bdf8" } },
    });
    expect(p.textMuted).not.toBe(SEMANTIC_DEFAULTS.dark_mode.textMuted);
    expect(contrastRatio(p.textMuted, p.background)).toBeGreaterThanOrEqual(3.0);
  });

  test("the derived muted is desaturated relative to a vivid custom text", () => {
    // Without matchSaturation this would hand back a vivid tint as secondary
    // text; the achromatic default ref pair caps it at S_NEUTRAL_CAP.
    const p = resolveSemanticPalette("dark_mode", {
      preset: "default",
      custom: { dark_mode: { text: "#38bdf8" } },
    });
    expect(hexToHsl(p.textMuted).s).toBeLessThan(hexToHsl("#38bdf8").s);
  });

  test("a clamp only fires when the derived value would be illegible", () => {
    // Custom text very close to the background: the raw derivation would sit
    // under 3:1, so the clamp pushes it back over.
    const p = resolveSemanticPalette("light_mode", {
      preset: "default",
      custom: { light_mode: { text: "#eeeeee" } },
    });
    expect(contrastRatio(p.textMuted, p.background)).toBeGreaterThanOrEqual(3.0);
  });

  test("an explicit muted override still wins over derivation and is never clamped", () => {
    // The user's own pick is warned about in the editor, never rewritten.
    const p = resolveSemanticPalette("light_mode", {
      preset: "default",
      custom: { light_mode: { text: "#111111", textMuted: "#fafafa" } },
    });
    expect(p.textMuted).toBe("#fafafa");
  });

  test("customizing background does not disturb muted, and vice versa", () => {
    const bg = resolveSemanticPalette("dark_mode", {
      preset: "default",
      custom: { dark_mode: { background: "#202028" } },
    });
    expect(bg.textMuted).toBe(SEMANTIC_DEFAULTS.dark_mode.textMuted);

    const txt = resolveSemanticPalette("dark_mode", {
      preset: "default",
      custom: { dark_mode: { text: "#eeeeee" } },
    });
    expect(txt.sidebar).toBe(SEMANTIC_DEFAULTS.dark_mode.sidebar);
    expect(txt.surface).toBe(SEMANTIC_DEFAULTS.dark_mode.surface);
  });
});

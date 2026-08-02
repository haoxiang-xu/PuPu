import {
  readThemeSettings,
  writeThemePreset,
  writeThemeCustomColor,
  writeThemeCustom,
  writeThemeDetails,
  resetThemeSettings,
  clearThemeCustomColor,
} from "./storage";
import { getSettingsPersistenceStatus } from "../../../SERVICEs/settings_repository";

describe("appearance theme storage", () => {
  beforeEach(() => window.localStorage.clear());

  test("returns default shape when empty", () => {
    expect(readThemeSettings()).toEqual({
      preset: "default",
      custom: { light_mode: {}, dark_mode: {} },
    });
  });

  test("writeThemePreset persists preset and preserves custom", () => {
    writeThemeCustomColor("light_mode", "accent", "#111111");
    writeThemePreset("ocean");
    const t = readThemeSettings();
    expect(t.preset).toBe("ocean");
    expect(t.custom.light_mode.accent).toBe("#111111");
  });

  test("writeThemeCustomColor stores under the right mode", () => {
    writeThemeCustomColor("dark_mode", "background", "#000000");
    expect(readThemeSettings().custom.dark_mode.background).toBe("#000000");
  });

  test("does not clobber other settings sections", () => {
    window.localStorage.setItem(
      "settings",
      JSON.stringify({ ui: { side_menu_open: true } }),
    );
    writeThemePreset("warm");
    const root = JSON.parse(window.localStorage.getItem("settings"));
    expect(root.ui.side_menu_open).toBe(true);
    expect(root.appearance.theme.preset).toBe("warm");
  });

  test("writeThemeCustom replaces both modes and preserves preset", () => {
    writeThemePreset("ocean");
    writeThemeCustomColor("light_mode", "accent", "#111111");
    writeThemeCustom({
      light_mode: { background: "#222222" },
      dark_mode: { text: "#eeeeee" },
    });
    const t = readThemeSettings();
    expect(t.preset).toBe("ocean");
    expect(t.custom.light_mode).toEqual({ background: "#222222" });
    expect(t.custom.dark_mode).toEqual({ text: "#eeeeee" });
  });

  test("writeThemeCustom does not clobber other settings sections", () => {
    window.localStorage.setItem(
      "settings",
      JSON.stringify({ ui: { side_menu_open: true } }),
    );
    writeThemeCustom({ light_mode: { accent: "#abcdef" }, dark_mode: {} });
    const root = JSON.parse(window.localStorage.getItem("settings"));
    expect(root.ui.side_menu_open).toBe(true);
    expect(root.appearance.theme.custom.light_mode.accent).toBe("#abcdef");
  });

  test("resetThemeSettings clears to default", () => {
    writeThemeCustomColor("light_mode", "accent", "#111111");
    writeThemePreset("ocean");
    resetThemeSettings();
    expect(readThemeSettings()).toEqual({
      preset: "default",
      custom: { light_mode: {}, dark_mode: {} },
    });
  });

  test("clearThemeCustomColor removes the key (back to auto)", () => {
    writeThemeCustomColor("dark_mode", "surface", "#333333");
    const after = clearThemeCustomColor("dark_mode", "surface");
    expect(after.custom.dark_mode.surface).toBeUndefined();
  });

  test("readThemeSettings strips a tier equal to its preset default (auto normalize)", () => {
    resetThemeSettings(); // preset default
    writeThemeCustomColor("dark_mode", "surface", "#1e1e1e"); // == default dark surface
    const read = readThemeSettings();
    expect(read.custom.dark_mode.surface).toBeUndefined();
  });

  test("readThemeSettings keeps a genuinely overridden tier", () => {
    resetThemeSettings();
    writeThemeCustomColor("dark_mode", "surface", "#334455");
    const read = readThemeSettings();
    expect(read.custom.dark_mode.surface).toBe("#334455");
  });
});

describe("theme details channel (chipBorder + border tier alpha overrides)", () => {
  beforeEach(() => window.localStorage.clear());

  test("writeThemeDetails persists a details bag", () => {
    writeThemeDetails({ dark_mode: { chipBorder: "#ff0000" } });
    const t = readThemeSettings();
    expect(t.details).toEqual({
      light_mode: {},
      dark_mode: { chipBorder: "#ff0000" },
    });
  });

  test("writeThemeCustomColor preserves an existing details bag", () => {
    writeThemeDetails({ dark_mode: { chipBorder: "#ff0000" } });
    writeThemeCustomColor("light_mode", "accent", "#111111");
    const t = readThemeSettings();
    expect(t.details.dark_mode.chipBorder).toBe("#ff0000");
    expect(t.custom.light_mode.accent).toBe("#111111");
  });

  test("writeThemePreset preserves an existing details bag", () => {
    writeThemeDetails({ light_mode: { chipBorder: "#00ff00" } });
    writeThemePreset("ocean");
    const t = readThemeSettings();
    expect(t.preset).toBe("ocean");
    expect(t.details.light_mode.chipBorder).toBe("#00ff00");
  });

  test("resetThemeSettings clears the details bag (full reset)", () => {
    writeThemeDetails({ dark_mode: { chipBorder: "#ff0000" } });
    resetThemeSettings();
    expect(readThemeSettings().details).toBeUndefined();
  });

  test("readThemeSettings preserves unknown detail keys (forward compat)", () => {
    window.localStorage.setItem(
      "settings",
      JSON.stringify({
        appearance: {
          theme: {
            preset: "default",
            custom: { light_mode: {}, dark_mode: {} },
            details: { light_mode: { futureKnob: 42 }, dark_mode: {} },
          },
        },
      }),
    );
    expect(readThemeSettings().details.light_mode.futureKnob).toBe(42);
  });

  test("import round-trip: a details bag written via writeThemeDetails survives a read (export uses the same object)", () => {
    writeThemeDetails({
      light_mode: { chipBorder: "#123456", borderAlphaMid: 0.4 },
      dark_mode: { chipBorder: "#654321" },
    });
    const exported = readThemeSettings();
    expect(exported.details.light_mode.chipBorder).toBe("#123456");
    expect(exported.details.light_mode.borderAlphaMid).toBe(0.4);
    expect(exported.details.dark_mode.chipBorder).toBe("#654321");
  });
});

describe("write failures (legacy bare-setItem contract)", () => {
  beforeEach(() => window.localStorage.clear());

  /* The pre-repository writeRoot called localStorage.setItem without
     try/catch: a quota error propagated synchronously out of every
     writeTheme* helper. The repository conversion must keep that contract in
     fallback mode. */
  test("writeThemePreset throws synchronously on a storage write failure", () => {
    const spy = jest
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
    try {
      expect(() => writeThemePreset("ocean")).toThrow(
        /localstorage_write_failed/,
      );
    } finally {
      spy.mockRestore();
    }
    expect(getSettingsPersistenceStatus().lastErrorCode).toBe(
      "localstorage_write_failed",
    );
    // the write really was dropped — readback still sees the default
    expect(readThemeSettings().preset).toBe("default");
  });
});

/* When Muted text became an auto-derived tier of Text, anyone who had already
   customized Text — the only people who had bothered to theme the app at all —
   would have opened PuPu one day to find their secondary text a different
   color, with nobody having asked them. The migration pins the value they can
   currently see, so nothing moves; the editor then shows that tier as an
   override with an "Auto" button, turning a silent change into an offer. */
describe("one-time pin migration for newly-derived tiers", () => {
  beforeEach(() => window.localStorage.clear());

  const seedTheme = (theme) =>
    window.localStorage.setItem(
      "settings",
      JSON.stringify({ appearance: { theme } }),
    );

  test("pins muted for a user who had customized text but never muted", () => {
    seedTheme({
      preset: "default",
      custom: { light_mode: { text: "#111111" }, dark_mode: {} },
    });
    // default/light ships #8c8c8c — that is what this user sees today
    expect(readThemeSettings().custom.light_mode.textMuted).toBe("#8c8c8c");
  });

  test("the pinned value survives the auto-tier stripper", () => {
    // The pin equals the preset default, which is exactly the shape
    // stripAutoTiers removes. It must not remove it here: with the root
    // customized, "same as the preset" is a deliberate choice, not the
    // auto outcome.
    seedTheme({
      preset: "default",
      custom: { light_mode: { text: "#111111" }, dark_mode: {} },
    });
    readThemeSettings();
    expect(readThemeSettings().custom.light_mode.textMuted).toBe("#8c8c8c");
  });

  test("writes nothing for a user who never customized text", () => {
    seedTheme({ preset: "default", custom: { light_mode: {}, dark_mode: {} } });
    expect(readThemeSettings().custom.light_mode.textMuted).toBeUndefined();
    expect(readThemeSettings().custom.dark_mode.textMuted).toBeUndefined();
  });

  test("never overwrites a muted the user had already chosen", () => {
    seedTheme({
      preset: "default",
      custom: { light_mode: { text: "#111111", textMuted: "#abcdef" }, dark_mode: {} },
    });
    expect(readThemeSettings().custom.light_mode.textMuted).toBe("#abcdef");
  });

  test("is idempotent — repeated reads converge on the same bag", () => {
    seedTheme({
      preset: "default",
      custom: { light_mode: { text: "#111111" }, dark_mode: {} },
    });
    const first = readThemeSettings();
    const second = readThemeSettings();
    const third = readThemeSettings();
    expect(second).toEqual(first);
    expect(third).toEqual(first);
  });

  test("does not fire for someone who customizes text AFTER the migration ran", () => {
    // This is the whole reason the migration records that it happened: a user
    // who picks a new text color today is opting into derivation, and pinning
    // them would silently opt them back out.
    seedTheme({ preset: "default", custom: { light_mode: {}, dark_mode: {} } });
    readThemeSettings(); // migration runs, finds nothing to do, records itself
    writeThemeCustomColor("light_mode", "text", "#111111");
    expect(readThemeSettings().custom.light_mode.textMuted).toBeUndefined();
  });



  /* The stripper's guard is not scoped to the newly-derived tier — it applies
     to the background family too, and that IS a rendering change on upgrade
     for one reachable state. Keeping it is deliberate: reaching that state
     requires the user to have explicitly picked a Surface/Sidebar color while
     the Background was already customized, and the old behavior threw that
     pick away on the next read (it applied in-session, then reverted on
     restart, with an "Auto" badge the user never asked for). Perpetuating a
     silent data-loss bug to keep a "nothing changed" label is the wrong
     trade. Pinned here so the change is a decision on the record, not a
     side effect nobody noticed. */
  test("an explicit tier pick survives once its family root is customized", () => {
    seedTheme({
      preset: "default",
      custom: { light_mode: { background: "#f0e8e0", surface: "#ffffff" } },
      dark_mode: {},
    });
    // #ffffff happens to equal what the preset ships for light surface, which
    // is exactly the shape the stripper used to erase.
    expect(readThemeSettings().custom.light_mode.surface).toBe("#ffffff");
  });

  test("but a tier equal to the preset is still stripped when the root is untouched", () => {
    // With no custom background, auto lands on the preset value anyway, so
    // storing it is noise and normalizing it away keeps the editor honest
    // about which tiers are auto.
    seedTheme({
      preset: "default",
      custom: { light_mode: { surface: "#ffffff" }, dark_mode: {} },
    });
    expect(readThemeSettings().custom.light_mode.surface).toBeUndefined();
  });

  test("does not destroy the details bag while pinning", () => {
    // The migration writes the theme mid-build. Anything attached to the
    // result after that write — details is — would be dropped from storage,
    // silently and permanently, for exactly the users the migration exists
    // to protect.
    seedTheme({
      preset: "default",
      custom: { light_mode: { text: "#111111" }, dark_mode: {} },
      details: {
        light_mode: { chipBorder: "rgba(107,107,107,0.25)", borderAlphaMid: 0.4 },
        dark_mode: {},
      },
    });
    readThemeSettings();
    const after = readThemeSettings();
    expect(after.details.light_mode.chipBorder).toBe("rgba(107,107,107,0.25)");
    expect(after.details.light_mode.borderAlphaMid).toBe(0.4);
    expect(after.custom.light_mode.textMuted).toBe("#8c8c8c");
  });

  test("a failing write does not throw out of a read", () => {
    // readThemeSettings runs during React render (container.js, theme_editor).
    // A read that can throw on a full disk takes the app down on boot.
    seedTheme({
      preset: "default",
      custom: { light_mode: { text: "#111111" }, dark_mode: {} },
    });
    const setItem = window.localStorage.setItem;
    window.localStorage.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    try {
      expect(() => readThemeSettings()).not.toThrow();
    } finally {
      window.localStorage.setItem = setItem;
    }
  });

  test("leaves preset, other keys and the exported shape untouched", () => {
    seedTheme({
      preset: "ocean",
      custom: { light_mode: { text: "#111111", accent: "#222222" }, dark_mode: {} },
    });
    const t = readThemeSettings();
    expect(t.preset).toBe("ocean");
    expect(t.custom.light_mode.accent).toBe("#222222");
    expect(Object.keys(t).sort()).toEqual(["custom", "preset"]);
  });

  test("pins per mode independently", () => {
    seedTheme({
      preset: "default",
      custom: { light_mode: { text: "#111111" }, dark_mode: {} },
    });
    const t = readThemeSettings();
    expect(t.custom.light_mode.textMuted).toBe("#8c8c8c");
    expect(t.custom.dark_mode.textMuted).toBeUndefined();
  });
});

// src/COMPONENTs/settings/appearance/theme_editor.test.js
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { ConfigContext } from "../../../CONTAINERs/config/context";
import ThemeEditor from "./theme_editor";
import { readThemeSettings, writeThemeDetails } from "./storage";

jest.mock("../../../SERVICEs/toast", () => ({
  toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

const renderWithCtx = (overrides = {}) => {
  const setTheme = jest.fn();
  const ctx = {
    onThemeMode: "light_mode",
    theme: { semantic: {}, font: {} },
    setTheme,
    ...overrides,
  };
  const result = render(
    <ConfigContext.Provider value={ctx}>
      <ThemeEditor />
    </ConfigContext.Provider>,
  );
  return { ...result, setTheme };
};

describe("ThemeEditor", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute("style");
  });

  test("renders the 6 top-level swatches; each family's tiers live under its expander", () => {
    renderWithCtx();
    // A family root's picker is labelled "<Token> color" so it can be told
    // apart from the Explorer row's plain "<Token>" label text. Text became a
    // family root when Muted text was made an auto-derived tier of it, so it
    // now carries the same "… color" suffix Background always had.
    for (const label of [
      "Accent",
      "Background color",
      "Text color",
      "Border",
      "Success",
      "Danger",
    ]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }
    // Every family's tiers stay hidden until its own row expands.
    for (const tier of ["Surface", "Sidebar", "Muted text"]) {
      expect(screen.queryByRole("button", { name: tier })).not.toBeInTheDocument();
    }

    // The Explorer row itself (not a role="button" element) is the expand
    // toggle — click its label text, same as the explorer test suite does.
    fireEvent.click(screen.getByText("Background"));
    expect(screen.getByRole("button", { name: "Sidebar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Surface" })).toBeInTheDocument();
    // Expanding Background must not reveal another family's tier.
    expect(
      screen.queryByRole("button", { name: "Muted text" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Text"));
    expect(
      screen.getByRole("button", { name: "Muted text" }),
    ).toBeInTheDocument();
  });

  test("editing a color previews without persisting until commit", () => {
    const { setTheme } = renderWithCtx({
      theme: {
        semantic: {},
        font: {},
        modal: {},
        input: { outline: {} },
        select: { outline: {} },
      },
    });
    // Open the color picker for Accent, then move off the default by typing
    // into the rectangular panel's hex field. Typing emits a live preview only.
    fireEvent.click(screen.getByRole("button", { name: "Accent" }));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "#112233" },
    });

    const previewed = document.documentElement.style.getPropertyValue(
      "--pupu-accent",
    );
    // Live preview landed on the CSS var and it is genuinely off the default.
    expect(previewed).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(previewed.toLowerCase()).not.toBe("#65c466");
    // ...but nothing is persisted and the app theme is untouched until commit.
    expect(readThemeSettings().custom.light_mode.accent).toBeUndefined();
    expect(setTheme).not.toHaveBeenCalled();

    // Dismissing the popover commits the previewed colour.
    fireEvent.click(screen.getByTestId("color-picker-event-blocker"));

    expect(readThemeSettings().custom.light_mode.accent).toBe(previewed);
    expect(setTheme).toHaveBeenLastCalledWith(
      expect.objectContaining({
        highlightColor: previewed,
        semantic: expect.objectContaining({ accent: previewed }),
      }),
    );
  });

  test("commit persists the boot-loading-gate palette cache; live preview alone does not", () => {
    renderWithCtx({
      theme: {
        semantic: {},
        font: {},
        modal: {},
        input: { outline: {} },
        select: { outline: {} },
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Accent" }));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "#112233" },
    });

    // Preview only — the boot palette cache must not move yet.
    expect(window.localStorage.getItem("pupu_boot_palette")).toBeNull();

    fireEvent.click(screen.getByTestId("color-picker-event-blocker"));

    const cached = JSON.parse(window.localStorage.getItem("pupu_boot_palette"));
    expect(cached.accent).toBe("#112233");
  });

  test("live preview maps edited background onto legacy theme fields", () => {
    const { setTheme } = renderWithCtx({
      theme: {
        semantic: {},
        font: {},
        modal: {},
        input: { outline: {} },
        select: { outline: {} },
      },
    });

    // "Background" is now the row's expand toggle; its ColorPicker trigger
    // carries the disambiguated "Background color" accessible name.
    fireEvent.click(screen.getByRole("button", { name: "Background color" }));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "#112233" },
    });

    const previewed = document.documentElement.style.getPropertyValue(
      "--pupu-background",
    );
    // The edit previews live but must not reach the app theme yet.
    expect(previewed).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(setTheme).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("color-picker-event-blocker"));

    // On commit the edited background is mapped onto the legacy theme fields.
    expect(setTheme).toHaveBeenLastCalledWith(
      expect.objectContaining({
        backgroundColor: previewed,
        semantic: expect.objectContaining({ background: previewed }),
      }),
    );
  });

  test("renders preset selector with MiniUI Select instead of native select", () => {
    const { container } = renderWithCtx();

    expect(container.querySelector("select")).toBeNull();
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });

  test("selecting a preset persists and previews semantic colors", () => {
    renderWithCtx();

    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByText("Ocean"));

    expect(readThemeSettings().preset).toBe("ocean");
    expect(
      document.documentElement.style.getPropertyValue("--pupu-accent"),
    ).toBe("#0ea5e9");
  });

  test("preset dropdown rides the palette variant: rows keep their preset dots and the panel search filters presets", () => {
    renderWithCtx();
    fireEvent.click(screen.getByRole("combobox"));

    const listbox = screen.getByRole("listbox", { hidden: true });
    // PresetDots survive the variant switch: each option row still renders
    // its 4 swatch dots (accent/background/surface/text) via option.icon.
    const oceanRow = within(listbox)
      .getByText("Ocean")
      .closest('[role="option"]');
    expect(
      oceanRow.querySelectorAll('span[style*="border-radius: 50%"]'),
    ).toHaveLength(4);

    // The palette panel's search bar (bottom header, same as the attach
    // panel's menus) filters the preset list.
    const search = screen.getByPlaceholderText("Search...");
    fireEvent.change(search, { target: { value: "oce" } });
    expect(within(listbox).getByText("Ocean")).toBeInTheDocument();
    expect(within(listbox).queryByText("High Contrast")).toBeNull();

    // Selecting from the filtered list still applies the preset.
    fireEvent.click(within(listbox).getByText("Ocean"));
    expect(readThemeSettings().preset).toBe("ocean");
  });

  test("preset dropdown shows human-readable labels", () => {
    renderWithCtx();
    // trigger shows the selected preset's pretty label
    expect(screen.getByText("Default")).toBeInTheDocument();
    expect(screen.queryByText("high_contrast")).toBeNull();
  });

  test("edit mode follows the active app theme mode", () => {
    const ctx = (mode) => ({
      onThemeMode: mode,
      theme: { semantic: {}, font: {} },
      setTheme: jest.fn(),
    });
    const { rerender } = render(
      <ConfigContext.Provider value={ctx("light_mode")}>
        <ThemeEditor />
      </ConfigContext.Provider>,
    );
    // Light mode → Background swatch shows the light default.
    expect(
      screen.getByRole("button", { name: "Background color" }),
    ).toHaveTextContent("#ffffff");

    rerender(
      <ConfigContext.Provider value={ctx("dark_mode")}>
        <ThemeEditor />
      </ConfigContext.Provider>,
    );
    // Switching the active mode re-syncs editMode → Background shows dark default.
    expect(
      screen.getByRole("button", { name: "Background color" }),
    ).toHaveTextContent("#121212");
  });

  test("reset clears custom colors", () => {
    renderWithCtx();
    // Edit + commit a custom Accent so there is something to clear.
    fireEvent.click(screen.getByRole("button", { name: "Accent" }));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "#112233" },
    });
    fireEvent.click(screen.getByTestId("color-picker-event-blocker"));
    expect(readThemeSettings().custom.light_mode.accent).toBeDefined();

    // First click only arms the two-step confirm; second click resets.
    fireEvent.click(screen.getByRole("button", { name: /Reset/i }));
    fireEvent.click(screen.getByRole("button", { name: /Reset/i }));
    expect(readThemeSettings().custom.light_mode.accent).toBeUndefined();
  });

  test("token color pickers open the rectangular panel with hex input", () => {
    renderWithCtx();
    fireEvent.click(screen.getByRole("button", { name: "Accent" }));
    expect(screen.getByTestId("color-picker-panel")).toBeInTheDocument();
    expect(screen.getByTestId("color-picker-value-hex")).toBeInTheDocument();
    expect(screen.queryByTestId("color-picker-alpha")).toBeNull();
  });

  test("preview card follows the edited (non-active) mode", () => {
    renderWithCtx(); // active = light_mode
    // SegmentedButton options render as div cells, not <button> elements —
    // query by their visible label text instead of role.
    fireEvent.click(screen.getByText("Dark"));
    expect(screen.getByTestId("theme-preview-card")).toHaveStyle({
      backgroundColor: "#121212",
    });
  });

  test("reset requires a second confirming click", () => {
    renderWithCtx();
    // seed a custom color. "color-picker-value-hex" is the wrapper div; the
    // actual input lives inside it (see color_picker.js renderValueField).
    fireEvent.click(screen.getByRole("button", { name: "Accent" }));
    const hexInput = screen
      .getByTestId("color-picker-value-hex")
      .querySelector("input");
    fireEvent.change(hexInput, {
      target: { value: "#ff0000" },
    });
    fireEvent.keyDown(hexInput, { key: "Enter" });
    fireEvent.click(screen.getByTestId("color-picker-event-blocker"));
    expect(readThemeSettings().custom.light_mode.accent).toBe("#FF0000");

    fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
    // first click arms, does NOT reset
    expect(readThemeSettings().custom.light_mode.accent).toBe("#FF0000");
    fireEvent.click(screen.getByRole("button", { name: "Confirm reset" }));
    expect(readThemeSettings().custom?.light_mode?.accent).toBeUndefined();
  });

  test("import toasts on success and on malformed file", async () => {
    const { toast } = require("../../../SERVICEs/toast");
    renderWithCtx();
    const input = document.querySelector('input[type="file"]');

    const good = new File(
      [JSON.stringify({ preset: "ocean", custom: {} })],
      "theme.json",
      { type: "application/json" },
    );
    fireEvent.change(input, { target: { files: [good] } });
    await screen.findByTestId("theme-preview-card"); // flush
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(readThemeSettings().preset).toBe("ocean");

    const beforeBad = readThemeSettings();
    const bad = new File(["{not json"], "broken.json", { type: "application/json" });
    fireEvent.change(input, { target: { files: [bad] } });
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(readThemeSettings()).toEqual(beforeBad);
  });

  test("reset confirm falls off after timeout without changing settings", () => {
    jest.useFakeTimers();
    try {
      renderWithCtx();

      fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
      expect(
        screen.getByRole("button", { name: "Confirm reset" }),
      ).toBeInTheDocument();

      act(() => {
        jest.advanceTimersByTime(3100);
      });

      expect(
        screen.getByRole("button", { name: "Reset to default" }),
      ).toBeInTheDocument();
      expect(readThemeSettings().custom?.light_mode?.accent).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  test("dismissing the panel without editing does not pin a custom color (F1 regression)", () => {
    renderWithCtx();
    fireEvent.click(screen.getByRole("button", { name: "Accent" }));
    expect(screen.getByTestId("color-picker-panel")).toBeInTheDocument();

    // Dismiss without typing anything into the hex field.
    fireEvent.click(screen.getByTestId("color-picker-event-blocker"));

    expect(readThemeSettings().custom?.light_mode?.accent).toBeUndefined();
  });

  // Sanity for F1/F4 together: an actual edit (type hex + Enter + dismiss)
  // still persists exactly once. Already covered end-to-end by
  // "reset requires a second confirming click" above, which performs this
  // exact sequence and asserts the single committed value.

  test("stored JSON details channel survives edits (chipBorder stays applied after a commit)", () => {
    writeThemeDetails({ dark_mode: { chipBorder: "#ff0000" } });
    renderWithCtx({ onThemeMode: "dark_mode" });

    // Commit an unrelated color edit — details must not be dropped.
    fireEvent.click(screen.getByRole("button", { name: "Accent" }));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "#112233" },
    });
    fireEvent.click(screen.getByTestId("color-picker-event-blocker"));

    expect(
      document.documentElement.style.getPropertyValue("--pupu-chip-border"),
    ).toBe("#ff0000");
    expect(readThemeSettings().details.dark_mode.chipBorder).toBe("#ff0000");
  });


  test("no contrast warning for a factory palette", () => {
    renderWithCtx();
    expect(screen.queryByTestId("contrast-warning-bar")).not.toBeInTheDocument();
  });

  test("warns when a hand-picked color falls below its threshold, and never rewrites it", () => {
    renderWithCtx();
    fireEvent.click(screen.getByText("Text"));
    // Commit a muted so pale it cannot be read on the light background.
    fireEvent.click(screen.getByRole("button", { name: "Muted text" }));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "#fafafa" },
    });
    fireEvent.click(screen.getByTestId("color-picker-event-blocker"));

    const bar = screen.getByTestId("contrast-warning-bar");
    expect(bar).toHaveTextContent(/Muted text on Background/);
    expect(bar).toHaveTextContent(/below 3:1/);
    // The user's pick stands — the guardrail informs, it does not correct.
    expect(readThemeSettings().custom.light_mode.textMuted).toBe("#fafafa");
  });

  test("Dismiss silences that warning without touching the color", () => {
    renderWithCtx();
    fireEvent.click(screen.getByText("Text"));
    fireEvent.click(screen.getByRole("button", { name: "Muted text" }));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "#fafafa" },
    });
    fireEvent.click(screen.getByTestId("color-picker-event-blocker"));

    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss textMuted/background warning" }),
    );
    expect(screen.queryByTestId("contrast-warning-bar")).not.toBeInTheDocument();
    expect(readThemeSettings().custom.light_mode.textMuted).toBe("#fafafa");
  });

  test("Reset to Auto in the warning clears the offending override", () => {
    renderWithCtx();
    fireEvent.click(screen.getByText("Text"));
    fireEvent.click(screen.getByRole("button", { name: "Muted text" }));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "#fafafa" },
    });
    fireEvent.click(screen.getByTestId("color-picker-event-blocker"));

    fireEvent.click(
      screen.getByRole("button", { name: "Reset Muted text to Auto" }),
    );
    expect(readThemeSettings().custom.light_mode.textMuted).toBeUndefined();
    expect(screen.queryByTestId("contrast-warning-bar")).not.toBeInTheDocument();
  });

  test("a pinned family root gets its own Reset, and it clears only that key", () => {
    renderWithCtx();
    // No pin yet: no Reset on the root.
    expect(
      screen.queryByRole("button", { name: "Reset Text to preset" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Text color" }));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "#333333" },
    });
    fireEvent.click(screen.getByTestId("color-picker-event-blocker"));
    expect(readThemeSettings().custom.light_mode.text).toBe("#333333");

    fireEvent.click(screen.getByRole("button", { name: "Reset Text to preset" }));
    expect(readThemeSettings().custom.light_mode.text).toBeUndefined();
  });

  test("each family's auto ×N badge counts only its own tiers", () => {
    renderWithCtx();
    fireEvent.click(screen.getByText("Background"));
    // Both background-family tiers (sidebar, surface) start auto-derived.
    expect(screen.getByText("auto ×2")).toBeInTheDocument();
    // The text family's single tier is counted separately, not folded in —
    // a global count would have shown ×3 here.
    expect(screen.getByText("auto ×1")).toBeInTheDocument();

    // Commit a custom Surface color — one background tier is no longer auto.
    fireEvent.click(screen.getByRole("button", { name: "Surface" }));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "#112233" },
    });
    fireEvent.click(screen.getByTestId("color-picker-event-blocker"));

    // Background drops to ×1; Text is untouched and still shows its own ×1.
    expect(screen.queryByText("auto ×2")).not.toBeInTheDocument();
    expect(screen.getAllByText("auto ×1")).toHaveLength(2);
  });
});

// Variant-A icon toolbar: the reset button is icon-only and, once armed by
// the first click of the two-step confirm, must carry a visible danger
// affordance (icon/background tinted with --pupu-danger). jsdom's CSSOM
// drops var()-based colors from computed style, so this is asserted via a
// source scan rather than getComputedStyle (see select.palette_dropdown_theme
// .test.js for the established precedent in this repo).
describe("theme_editor.js armed reset carries a --pupu-danger affordance", () => {
  const src = require("fs").readFileSync(
    require("path").join(__dirname, "theme_editor.js"),
    "utf8",
  );

  test("armed (danger) icon color resolves to var(--pupu-danger)", () => {
    expect(src).toMatch(/color: danger\s*\n\s*\?\s*"var\(--pupu-danger\)"/);
  });

  test("armed (danger) background resolves to a tinted --pupu-danger-rgb fill", () => {
    expect(src).toMatch(
      /backgroundColor: danger \? "rgba\(var\(--pupu-danger-rgb\),0\.12\)" : undefined/,
    );
  });
});

// The custom region-highlight styling this suite used to source-scan for was
// deleted along with the ac20f98 custom expandable group — the Background
// row's expanded-folder region tint now comes from the BUILTIN Explorer
// itself (src/BUILTIN_COMPONENTs/explorer/explorer.js's BackgroundIndicator /
// ExplorerRow hoverBg), which carries its own coverage in explorer.test.js.

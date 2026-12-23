import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  useSystemTheme,
  useWindowSize,
  useWebBrowser,
  useDeviceType,
  detectWebBrowser,
  detectDeviceType,
} from "../../BUILTIN_COMPONENTs/mini_react/mini_use";

/* { Components } ------------------------------------------------------------------------------------------------------------ */
import Scrollable from "../../BUILTIN_COMPONENTs/class/scrollable";
import ArcSpinner from "../../BUILTIN_COMPONENTs/spinner/arc_spinner";
import TitleBar from "../../BUILTIN_COMPONENTs/electron/title_bar";
import SideMenu from "../../COMPONENTs/side-menu/side_menu";
import InitSetupModal from "../../COMPONENTs/init-setup/init_setup_modal";
import AgentsWorkspaceHost from "../../COMPONENTs/agents/agents_workspace_host";
import AgentsDetailHost from "../../COMPONENTs/agents/agents_detail_host";
import StoreWorkspaceHost from "../../COMPONENTs/toolkit/store_workspace_host";
import RoomWorkspaceHost, {
  ChatSurface,
} from "../../COMPONENTs/rooms/room_workspace_host";
import {
  readSideMenuWidth,
  writeSideMenuWidthVar,
} from "../../SERVICEs/side_menu_width";
/* { Components } ------------------------------------------------------------------------------------------------------------ */

/* { Contexts } -------------------------------------------------------------------------------------------------------------- */
import {
  ConfigContext,
  ThemeContext,
  EnvironmentContext,
  NavigationContext,
  LocaleContext,
} from "./context";
/* { Contexts } -------------------------------------------------------------------------------------------------------------- */

/* { Init Setup } ------------------------------------------------------------------------------------------------------------ */
import { isSetupComplete } from "../../COMPONENTs/init-setup/init_setup_storage";
import {
  INITIAL_STATE_PREVIEW_EVENT,
  readInitialStatePreview,
} from "../../COMPONENTs/settings/dev/storage";
/* { Init Setup } ------------------------------------------------------------------------------------------------------------ */

/* { Data } ------------------------------------------------------------------------------------------------------------------ */
import available_themes from "../../BUILTIN_COMPONENTs/theme/theme_manifest";
/* { Data } ------------------------------------------------------------------------------------------------------------------ */
import { themeBridge } from "../../SERVICEs/bridges/theme_bridge";
import { windowStateBridge } from "../../SERVICEs/bridges/window_state_bridge";
import { readAppliedPlatformOverride } from "../../SERVICEs/platform_presentation";
import usePresentationPlatform from "../../BUILTIN_COMPONENTs/mini_react/use_presentation_platform";
import {
  isDevSettingsAvailable,
  readDevSettings,
} from "../../COMPONENTs/settings/dev/storage";
import { runtimeBridge } from "../../SERVICEs/bridges/unchain_bridge";
import {
  resolveSemanticPalette,
  applySemanticCssVars,
  applySemanticPaletteToTheme,
  resolveThemeDetails,
  persistBootPalette,
} from "./theme_semantic";
import { readThemeSettings } from "../../COMPONENTs/settings/appearance/storage";
import {
  readSettingsRoot,
  readNamespace,
  updateNamespace,
} from "../../SERVICEs/settings_repository";
import * as bootProgress from "../../SERVICEs/boot_progress";
import { normalizeAppFont, resolveAppFont } from "./app_fonts";
import { SHELL_INSET } from "./shell_inset";

/* { Helpers } ----------------------------------------------------------------------------------------------------------- */
const loadSettingsStorage = () => {
  try {
    return readSettingsRoot();
  } catch {}
  return null;
};

const saveSettingsStorage = (updatesByPath) => {
  try {
    /* Per-namespace writes (settings-sqlite-migration-plan §4.4): each changed
       top-level key is committed through its own updateNamespace — never a
       whole-root overwrite. Unchanged sections are skipped entirely so idle
       re-renders don't cause redundant persistence. */
    Object.entries(updatesByPath).forEach(([namespace, data]) => {
      const section = readNamespace(namespace, undefined) || {};
      const sectionChanged = Object.entries(data).some(
        ([key, value]) => section[key] !== value,
      );
      if (!sectionChanged) return;
      updateNamespace(namespace, (current) => ({
        ...(current || {}),
        ...data,
      })).catch(() => {});
    });
  } catch {}
};

const loadInitialFragment = (persistedSettings) => {
  try {
    return persistedSettings?.ui?.side_menu_open === true
      ? "side_menu"
      : "main";
  } catch {}
  return "main";
};

const resolveInitialThemeMode = (persistedThemeMode, systemTheme) => {
  if (persistedThemeMode && persistedThemeMode !== "sync_with_browser") {
    return persistedThemeMode;
  }

  return systemTheme === "dark_mode" ? "dark_mode" : "light_mode";
};

const THEME_NAMES = Object.keys(available_themes);
const DEFAULT_THEME_NAME = THEME_NAMES[0] || null;

/* The default is the OS font (SF Pro + PingFang on a Mac); the fonts
   PuPu used to ship are choices in Appearance (see app_fonts.js). */

const resolveThemeDefinition = (themeName, themeMode) => {
  if (!themeName || !themeMode) {
    return null;
  }

  return available_themes?.[themeName]?.[themeMode] || null;
};

const applyContainerThemeConfig = (
  base,
  locale,
  themeMode,
  appFont,
) => {
  if (!base) return base;

  const localeFont = resolveAppFont(appFont, locale);
  const themeSettings = readThemeSettings();
  const semantic = resolveSemanticPalette(themeMode, {
    preset: themeSettings.preset,
    custom: themeSettings.custom,
  });

  const themedBase = applySemanticPaletteToTheme(base, semantic, themeMode);

  return {
    ...themedBase,
    font: {
      ...themedBase.font,
      fontFamily: localeFont.body,
      titleFontFamily: localeFont.title,
      paragraphFontFamily: localeFont.paragraph,
    },
  };
};

const ThemeBootScreen = ({ isDark }) => {
  /* This screen sits under the static #boot-overlay (public/index.html) —
     the overlay owns the visible loading UI for S0-S2. By the time this
     component can render at all, applyInitialSemanticVars() has already
     set --pupu-background/--pupu-text synchronously, so preferring the
     CSS var keeps this in visual lockstep with the overlay above it; the
     literal fallback only matters if that var somehow never got set. */
  const backgroundColor = `var(--pupu-background, ${isDark ? "#1c1c1e" : "#f5f5f7"})`;
  const foregroundColor = `var(--pupu-text, ${
    isDark ? "rgba(255,255,255,0.75)" : "rgba(0,0,0,0.65)"
  })`;

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 18,
        backgroundColor,
      }}
    >
      <div
        style={{
          fontFamily: "Jost, Segoe UI, system-ui, sans-serif",
          fontSize: 24,
          fontWeight: 300,
          letterSpacing: 6,
          textTransform: "uppercase",
          color: foregroundColor,
        }}
      >
        PuPu
      </div>
      <ArcSpinner
        size={22}
        stroke_width={2}
        color={isDark ? "rgba(255,255,255,0.4)" : "rgba(0,0,0,0.35)"}
        track_opacity={isDark ? 0.18 : 0.1}
      />
    </div>
  );
};

/* remove legacy top-level keys that were migrated into "settings" */
const migrateSettingsStorage = () => {
  try {
    localStorage.removeItem("appearance");
  } catch {}
};
migrateSettingsStorage();
const initialSettingsStorage = loadSettingsStorage();

const writeFontVars = (localeFont) => {
  if (typeof document === "undefined") return;
  const style = document.documentElement.style;
  style.setProperty("--pupu-font-family", localeFont.body);
  style.setProperty("--pupu-title-font-family", localeFont.title);
  style.setProperty("--pupu-paragraph-font-family", localeFont.paragraph);
};

/* apply persisted locale font as CSS vars synchronously to avoid initial font flash */
const applyInitialLocaleFont = () => {
  try {
    const persisted = initialSettingsStorage;
    writeFontVars(
      resolveAppFont(
        persisted?.appearance?.font_family,
        persisted?.appearance?.locale || "en",
      ),
    );
  } catch {}
};
applyInitialLocaleFont();

const applyInitialSemanticVars = () => {
  if (typeof document === "undefined") return;
  try {
    const persisted = initialSettingsStorage;
    const mode = resolveInitialThemeMode(
      persisted?.appearance?.theme_mode,
      "light_mode",
    );
    const themeSettings = persisted?.appearance?.theme || {};
    const bootPalette = resolveSemanticPalette(mode, {
      preset: themeSettings.preset,
      custom: themeSettings.custom,
    });
    applySemanticCssVars(
      bootPalette,
      undefined,
      resolveThemeDetails(mode, {
        preset: themeSettings.preset,
        details: themeSettings.details,
      }),
    );
    persistBootPalette(bootPalette);
  } catch {}
};
applyInitialSemanticVars();
/* { Helpers } ----------------------------------------------------------------------------------------------------------- */

const readLegacyEnvironmentSnapshot = () => {
  return Object.freeze({
    window_size: Object.freeze({
      width: typeof window !== "undefined" ? window.innerWidth || 0 : 0,
      height: typeof window !== "undefined" ? window.innerHeight || 0 : 0,
    }),
    env_browser: detectWebBrowser(),
    device_type: detectDeviceType(),
  });
};

const EnvironmentProvider = ({ children }) => {
  const window_size = useWindowSize();
  const env_browser = useWebBrowser();
  const device_type = useDeviceType();
  const environmentValue = useMemo(
    () => ({ window_size, env_browser, device_type }),
    [window_size, env_browser, device_type],
  );

  /* #256: the native chrome follows the presented platform. Main holds no
     record of its own, so the override is sent once on mount (a restart with
     an override kept) and again on every change; null means "the host". */
  const presentation = usePresentationPlatform();
  useEffect(() => {
    windowStateBridge.setPlatformPresentation(readAppliedPlatformOverride());
  }, [presentation]);

  return (
    <EnvironmentContext.Provider value={environmentValue}>
      {children}
    </EnvironmentContext.Provider>
  );
};

const ConfigContainer = ({ children }) => {
  /* { STYLE } =========================================================================================================== */
  /* { global theme } ---------------------------------------------------------------------------------------------------- */
  const system_theme = useSystemTheme();

  /* load persisted appearance on first render */
  const [_persisted] = useState(() => loadSettingsStorage());
  const _persistedThemeMode = _persisted?.appearance?.theme_mode;
  const _persistedLocale = _persisted?.appearance?.locale;
  const _persistedAppFont = normalizeAppFont(_persisted?.appearance?.font_family);
  const [legacyEnvironmentSnapshot] = useState(readLegacyEnvironmentSnapshot);
  const initialThemeMode = resolveInitialThemeMode(
    _persistedThemeMode,
    system_theme,
  );

  const [syncWithSystemTheme, setSyncWithSystemTheme] = useState(
    _persistedThemeMode === "sync_with_browser" || _persistedThemeMode == null,
  );
  const [theme, setTheme] = useState(() =>
    applyContainerThemeConfig(
      resolveThemeDefinition(DEFAULT_THEME_NAME, initialThemeMode),
      _persistedLocale || "en",
      initialThemeMode,
      _persistedAppFont,
    ),
  );
  const [onThemeMode, setOnThemeMode] = useState(initialThemeMode);
  const [locale, setLocale] = useState(_persistedLocale || "en");
  const [appFont, setAppFontState] = useState(_persistedAppFont);
  const setAppFont = useCallback(
    (value) => setAppFontState(normalizeAppFont(value)),
    [],
  );
  const [isThemeBooting, setIsThemeBooting] = useState(true);
  const availableThemes = THEME_NAMES;
  const selectedTheme = DEFAULT_THEME_NAME;

  useEffect(() => {
    /* Theme settings writes still live in Appearance/ThemeEditor. Direct color
       commits call setTheme there; this effect handles mode, locale and
       font changes that require re-resolving the base theme. */
    const base = resolveThemeDefinition(selectedTheme, onThemeMode);
    if (base) {
      const nextTheme = applyContainerThemeConfig(
        base,
        locale,
        onThemeMode,
        appFont,
      );
      setTheme(nextTheme);
      const themeSettings = readThemeSettings();
      applySemanticCssVars(
        nextTheme.semantic,
        undefined,
        resolveThemeDetails(onThemeMode, {
          preset: themeSettings.preset,
          details: themeSettings.details,
        }),
      );
      persistBootPalette(nextTheme.semantic);
      writeFontVars(resolveAppFont(appFont, locale));
    } else {
      setTheme(base);
    }
  }, [onThemeMode, selectedTheme, locale, appFont]);
  useEffect(() => {
    if (theme?.backgroundColor) {
      themeBridge.setBackgroundColor({
        backgroundColor: theme.backgroundColor,
        accent: theme.semantic?.accent,
      });
    }
  }, [theme]);
  useEffect(() => {
    if (!theme || !selectedTheme) {
      return;
    }

    setIsThemeBooting(false);
    bootProgress.set(55);
  }, [theme, selectedTheme]);
  useEffect(() => {
    if (!themeBridge.isThemeModeAvailable()) {
      return;
    }

    const themeModeForNativePicker = syncWithSystemTheme
      ? "sync_with_browser"
      : onThemeMode;
    themeBridge.setThemeMode(themeModeForNativePicker);
  }, [onThemeMode, syncWithSystemTheme]);
  useEffect(() => {
    if (syncWithSystemTheme && system_theme) {
      setOnThemeMode(system_theme);
    }
  }, [syncWithSystemTheme, system_theme]);
  useEffect(() => {
    if (!isDevSettingsAvailable()) {
      return;
    }

    if (!runtimeBridge.isChromeTerminalControlAvailable()) {
      return;
    }

    const devSettings = readDevSettings();
    if (!devSettings.chrome_terminal_enabled) {
      return;
    }

    runtimeBridge.setChromeTerminalOpen(true).catch(() => {});
  }, []);
  /* { global theme } ---------------------------------------------------------------------------------------------------- */
  /* { STYLE } =========================================================================================================== */

  const [onFragment, setOnFragment] = useState(() =>
    loadInitialFragment(_persisted),
  );
  const settingsPersistenceReadyRef = useRef(false);

  /* Which surface fills the window: the chat, or the Agents workspace the
     side menu drills into. Session-only on purpose — the app always opens on
     the chat. `agentsSidebarSlot` is the element the side menu's Agents pane
     hands over, so the workspace can render its agent list there. */
  const [appMode, setAppMode] = useState("chat");
  const [agentsSidebarSlot, setAgentsSidebarSlot] = useState(null);
  /* The right-hand side menu of the Agents workspace (the node detail
     panel) renders into this element, so it can run the full window height
     like the left one instead of floating inside the canvas. */
  const [agentsDetailSlot, setAgentsDetailSlot] = useState(null);
  const [sideMenuWidth, setSideMenuWidth] = useState(() =>
    readSideMenuWidth(_persisted),
  );
  /* While the side menu's edge is being dragged, whatever follows its width
     drops its slide transition so it tracks the pointer. */
  const [sideMenuResizing, setSideMenuResizing] = useState(false);
  /* Everything that follows the side menu's width reads it from a CSS
     variable, so a drag can move it without a render. */
  useLayoutEffect(() => {
    writeSideMenuWidthVar(sideMenuWidth);
  }, [sideMenuWidth]);

  useEffect(() => {
    if (!settingsPersistenceReadyRef.current) {
      settingsPersistenceReadyRef.current = true;
      return;
    }
    /* One write when the drag ends, not one per pointer move. */
    if (sideMenuResizing) return;
    saveSettingsStorage({
      appearance: {
        theme_mode: syncWithSystemTheme ? "sync_with_browser" : onThemeMode,
        locale,
        font_family: appFont,
      },
      ui: {
        side_menu_open: onFragment === "side_menu",
        side_menu_width: sideMenuWidth,
      },
    });
  }, [
    locale,
    appFont,
    onFragment,
    onThemeMode,
    syncWithSystemTheme,
    sideMenuWidth,
    sideMenuResizing,
  ]);

  /* { Init Setup } ============================================ */
  const [showInitSetup, setShowInitSetup] = useState(
    () => !isSetupComplete() || readInitialStatePreview("setup"),
  );
  /* Settings > Developer > Initial state (#484): while its Setup switch is
     on, the first-launch setup shows at every launch, and at once when the
     switch is turned on. Nothing set up before is undone. */
  useEffect(() => {
    const onPreview = (event) => {
      if (event?.detail?.changed?.includes("setup") && readInitialStatePreview("setup")) {
        setShowInitSetup(true);
      }
    };
    window.addEventListener(INITIAL_STATE_PREVIEW_EVENT, onPreview);
    return () => window.removeEventListener(INITIAL_STATE_PREVIEW_EVENT, onPreview);
  }, []);
  /* { Init Setup } ============================================ */

  /* Memoized sub-context values — components subscribing to a granular
     context only re-render when that specific slice changes. */
  const themeValue = useMemo(
    () => ({
      syncWithSystemTheme,
      setSyncWithSystemTheme,
      availableThemes,
      theme,
      setTheme,
      onThemeMode,
      setOnThemeMode,
    }),
    [syncWithSystemTheme, availableThemes, theme, onThemeMode],
  );

  const localeValue = useMemo(
    () => ({ locale, setLocale, appFont, setAppFont }),
    [locale, appFont, setAppFont],
  );

  const navigationValue = useMemo(
    () => ({
      onFragment,
      setOnFragment,
      appMode,
      setAppMode,
      agentsSidebarSlot,
      setAgentsSidebarSlot,
      agentsDetailSlot,
      setAgentsDetailSlot,
      sideMenuWidth,
      setSideMenuWidth,
      sideMenuResizing,
      setSideMenuResizing,
    }),
    [
      onFragment,
      appMode,
      agentsSidebarSlot,
      agentsDetailSlot,
      sideMenuWidth,
      sideMenuResizing,
    ],
  );

  /* Legacy combined value — kept for backward compatibility.
     Environment fields are an immutable startup snapshot so resize does not
     invalidate every ConfigContext consumer. Reactive environment users must
     subscribe to EnvironmentContext. */
  const configValue = useMemo(
    () => ({
      ...themeValue,
      ...localeValue,
      ...legacyEnvironmentSnapshot,
      ...navigationValue,
    }),
    [themeValue, localeValue, legacyEnvironmentSnapshot, navigationValue],
  );

  useEffect(() => {
    if (process.env.NODE_ENV === "production" || !window.__pupuTestBridge) return;
    let current = true;
    import("../../SERVICEs/test_bridge").then(({ setConfigContextRef }) => {
      if (current) {
        setConfigContextRef({ isDark: onThemeMode === "dark_mode", locale });
      }
    });
    return () => {
      current = false;
    };
  }, [onThemeMode, locale]);

  return (
    <ThemeContext.Provider value={themeValue}>
    <LocaleContext.Provider value={localeValue}>
    <EnvironmentProvider>
    <NavigationContext.Provider value={navigationValue}>
    <ConfigContext.Provider value={configValue}>
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          /* ONE declaration, fallback inside the var — same shape as
             ThemeBootScreen above. A separate literal `backgroundColor`
             alongside a `background: var(...)` shorthand does not degrade
             gracefully: the two write the same CSSOM slot, the literal wins,
             and the shell then paints the JS theme instead of the variable.
             That is invisible at rest (both carry the same value) and shows
             up only while the theme editor is previewing — CSS vars update
             live on every drag, `theme` only on commit, so the shell behind
             the message list used to lag until the picker closed. */
          background: `var(--pupu-background, ${
            theme?.backgroundColor ||
            (onThemeMode === "dark_mode" ? "#1c1c1e" : "#f5f5f7")
          })`,
        }}
      >
        {isThemeBooting ? (
          <ThemeBootScreen isDark={onThemeMode === "dark_mode"} />
        ) : (
          <>
            <TitleBar />
            <div
              style={{
                position: "absolute",
                top: SHELL_INSET.top,
                left: SHELL_INSET.side,
                right: SHELL_INSET.side,
                bottom: 0,
              }}
            >
              {/* The chat stays mounted under the Agents workspace, so a
                  stream in flight and the draft in the input survive a trip
                  to the builder and back. */}
              <ChatSurface appMode={appMode}>{children}</ChatSurface>
              {/* A chat room (#556) shows in the chat's place. */}
              <RoomWorkspaceHost />
              {/* The Plugins store (#207) shows in the chat's place too. */}
              <StoreWorkspaceHost />
              <AgentsWorkspaceHost />
            </div>
            <SideMenu />
            <AgentsDetailHost />
            <InitSetupModal
              open={showInitSetup}
              onClose={() => setShowInitSetup(false)}
            />
          </>
        )}
      </div>
      {!isThemeBooting && <Scrollable />}
    </ConfigContext.Provider>
    </NavigationContext.Provider>
    </EnvironmentProvider>
    </LocaleContext.Provider>
    </ThemeContext.Provider>
  );
};

export default ConfigContainer;

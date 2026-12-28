import { useCallback, useContext, useEffect, useState } from "react";
import { ConfigContext } from "../../../CONTAINERs/config/context";
import { SemiSwitch } from "../../../BUILTIN_COMPONENTs/input/switch";
import Button from "../../../BUILTIN_COMPONENTs/input/button";
import Select from "../../../BUILTIN_COMPONENTs/select/select";
import usePresentationPlatform from "../../../BUILTIN_COMPONENTs/mini_react/use_presentation_platform";
import {
  readPlatformOverride,
  writePlatformOverride,
} from "../../../SERVICEs/platform_presentation";
import { runtimeBridge } from "../../../SERVICEs/bridges/unchain_bridge";
import {
  FEATURE_FLAG_DEFINITIONS,
  readFeatureFlags,
  subscribeFeatureFlags,
  writeFeatureFlags,
} from "../../../SERVICEs/feature_flags";
import { SettingsRow, SettingsSection } from "../appearance";
import {
  INITIAL_STATE_PAGES,
  INITIAL_STATE_PREVIEW_EVENT,
  readDevSettings,
  readInitialStatePreviews,
  writeDevSettings,
  writeInitialStatePreviews,
} from "./storage";
import { useTranslation } from "../../../BUILTIN_COMPONENTs/mini_react/use_translation";
import UITestingModal from "../../ui-testing/ui_testing_modal";
import McpRegistriesModal from "./components/mcp_registries_modal";

export const DevSettings = () => {
  const { theme, onThemeMode } = useContext(ConfigContext);
  const { t } = useTranslation();
  const isDark = onThemeMode === "dark_mode";

  const [chromeTerminalEnabled, setChromeTerminalEnabled] = useState(
    () => readDevSettings().chrome_terminal_enabled,
  );
  const [initialState, setInitialState] = useState(() =>
    readInitialStatePreviews(),
  );
  const [featureFlags, setFeatureFlags] = useState(() => readFeatureFlags());
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [isUpdating, setIsUpdating] = useState(false);
  const [featureFlagsSyncError, setFeatureFlagsSyncError] = useState("");
  const [showUITesting, setShowUITesting] = useState(false);
  const [showMcpRegistries, setShowMcpRegistries] = useState(false);
  /* #256: the override the UI presents as; the hook re-renders this row when
     the record changes from anywhere, "system" stands for no override */
  usePresentationPlatform();
  const platformOverride = readPlatformOverride() || "system";
  const platformOptions = [
    { value: "system", label: t("dev.platform_system") },
    { value: "darwin", label: t("dev.platform_macos") },
    { value: "win32", label: t("dev.platform_windows") },
    { value: "linux", label: t("dev.platform_linux") },
  ];
  const platformSelectStyle = {
    minWidth: 140,
    fontSize: 13,
    paddingVertical: 4,
    paddingHorizontal: 10,
    backgroundColor: isDark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.05)",
  };

  const errorColor = isDark ? "#ff7f7f" : "#c62828";
  const successColor = isDark ? "#86efac" : "#2e7d32";
  const mutedColor = isDark ? "rgba(255,255,255,0.35)" : "rgba(0,0,0,0.35)";

  useEffect(() => {
    const sync = () => setInitialState(readInitialStatePreviews());
    window.addEventListener(INITIAL_STATE_PREVIEW_EVENT, sync);
    return () => window.removeEventListener(INITIAL_STATE_PREVIEW_EVENT, sync);
  }, []);

  useEffect(() => {
    setFeatureFlags(readFeatureFlags());
    return subscribeFeatureFlags(setFeatureFlags);
  }, []);

  useEffect(() => {
    let isUnmounted = false;

    const syncSnapshot = async () => {
      if (!runtimeBridge.isBuildFeatureFlagsSyncAvailable()) {
        return;
      }

      try {
        const response = await runtimeBridge.syncBuildFeatureFlagsSnapshot(
          featureFlags,
        );
        if (!response.ok) {
          throw new Error(
            response.error || "Failed to sync build feature flag snapshot.",
          );
        }
        if (!isUnmounted) {
          setFeatureFlagsSyncError("");
        }
      } catch (syncError) {
        if (!isUnmounted) {
          setFeatureFlagsSyncError(
            syncError?.message ||
              "Failed to sync build feature flag snapshot.",
          );
        }
      }
    };

    syncSnapshot();

    return () => {
      isUnmounted = true;
    };
  }, [featureFlags]);

  const handleToggle = useCallback(
    async (nextOpen) => {
      if (isUpdating) {
        return;
      }

      const previousOpen = chromeTerminalEnabled;
      setIsUpdating(true);
      setError("");
      setInfo("");

      setChromeTerminalEnabled(nextOpen);
      writeDevSettings({ chrome_terminal_enabled: nextOpen });

      try {
        const response = await runtimeBridge.setChromeTerminalOpen(nextOpen);
        if (!response.ok) {
          throw new Error(
            response.error || t("dev.chrome_toggle_failed"),
          );
        }
        setInfo(
          nextOpen ? t("dev.chrome_opened") : t("dev.chrome_closed"),
        );
      } catch (toggleError) {
        setChromeTerminalEnabled(previousOpen);
        writeDevSettings({ chrome_terminal_enabled: previousOpen });
        setError(toggleError?.message || t("dev.chrome_toggle_failed"));
      } finally {
        setIsUpdating(false);
      }
    },
    [chromeTerminalEnabled, isUpdating, t],
  );

  const handleFeatureFlagToggle = useCallback((flagKey, nextOpen) => {
    writeFeatureFlags({ [flagKey]: nextOpen });
  }, []);

  return (
    <div>
      <SettingsSection title="Developer" icon="terminal">
        <SettingsRow
          label={t("dev.chrome_terminal")}
          description={t("dev.chrome_terminal_desc")}
        >
          <SemiSwitch
            on={chromeTerminalEnabled}
            set_on={handleToggle}
            style={{
              width: 56,
              height: 28,
              opacity: isUpdating ? 0.6 : 1,
            }}
          />
        </SettingsRow>

        {error && (
          <div
            style={{
              fontSize: 12,
              fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
              color: errorColor,
              paddingBottom: 10,
            }}
          >
            {error}
          </div>
        )}

        {!error && info && (
          <div
            style={{
              fontSize: 12,
              fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
              color: successColor,
              paddingBottom: 10,
            }}
          >
            {info}
          </div>
        )}

        <div
          style={{
            fontSize: 11,
            fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
            color: mutedColor,
            lineHeight: 1.5,
            paddingBottom: 6,
          }}
        >
          {t("dev.electron_only")}
        </div>

        <SettingsRow
          label={t("dev.platform_presentation")}
          description={t("dev.platform_presentation_desc")}
        >
          <Select
            options={platformOptions}
            value={platformOverride}
            set_value={(value) =>
              writePlatformOverride(value === "system" ? null : value)
            }
            variant="palette"
            filterable={false}
            style={platformSelectStyle}
            dropdown_style={{ width: 200, maxHeight: 220 }}
            option_style={{ height: 24, borderRadius: 14 }}
          />
        </SettingsRow>

        <SettingsRow
          label={t("dev.ui_testing")}
          description={t("dev.ui_testing_desc")}
        >
          <Button
            label={t("dev.open")}
            onClick={() => setShowUITesting(true)}
            style={{
              fontSize: 12,
              paddingVertical: 5,
              paddingHorizontal: 14,
              borderRadius: 6,
              hoverBackgroundColor: isDark
                ? "rgba(255,255,255,0.14)"
                : "rgba(0,0,0,0.10)",
              background: {
                hoverBackgroundColor: isDark
                  ? "rgba(255,255,255,0.14)"
                  : "rgba(0,0,0,0.10)",
              },
              root: {
                backgroundColor: isDark
                  ? "rgba(255,255,255,0.08)"
                  : "rgba(0,0,0,0.05)",
              },
            }}
          />
        </SettingsRow>

        <SettingsRow
          label={t("dev.mcp_registries")}
          description={t("dev.mcp_registry_desc")}
        >
          <Button
            label={t("dev.open")}
            onClick={() => setShowMcpRegistries(true)}
            style={{
              fontSize: 12,
              paddingVertical: 5,
              paddingHorizontal: 14,
              borderRadius: 6,
              hoverBackgroundColor: isDark
                ? "rgba(255,255,255,0.14)"
                : "rgba(0,0,0,0.10)",
              background: {
                hoverBackgroundColor: isDark
                  ? "rgba(255,255,255,0.14)"
                  : "rgba(0,0,0,0.10)",
              },
              root: {
                backgroundColor: isDark
                  ? "rgba(255,255,255,0.08)"
                  : "rgba(0,0,0,0.05)",
              },
            }}
          />
        </SettingsRow>
      </SettingsSection>

      <UITestingModal
        open={showUITesting}
        onClose={() => setShowUITesting(false)}
      />

      <McpRegistriesModal
        open={showMcpRegistries}
        onClose={() => setShowMcpRegistries(false)}
        isDark={isDark}
      />

      {/* Initial state (#484): every page a new user sees in a first-run
          state of its own, one switch each, and one for all of them. */}
      <SettingsSection title={t("dev.initial_state")} icon="screenshot">
        <SettingsRow
          label={t("dev.initial_state_all")}
          description={t("dev.initial_state_all_desc")}
        >
          <SemiSwitch
            on={INITIAL_STATE_PAGES.every((page) => initialState[page])}
            set_on={(next) =>
              setInitialState(
                writeInitialStatePreviews(
                  Object.fromEntries(INITIAL_STATE_PAGES.map((page) => [page, next])),
                ),
              )
            }
            style={{ width: 56, height: 28 }}
          />
        </SettingsRow>
        {INITIAL_STATE_PAGES.map((page) => (
          <SettingsRow
            key={page}
            label={t(`dev.initial_state_${page}`)}
            description={t(`dev.initial_state_${page}_desc`)}
          >
            <SemiSwitch
              on={initialState[page] === true}
              set_on={(next) =>
                setInitialState(writeInitialStatePreviews({ [page]: next }))
              }
              style={{ width: 56, height: 28 }}
            />
          </SettingsRow>
        ))}
        <div
          style={{
            fontSize: 11,
            fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
            color: mutedColor,
            lineHeight: 1.5,
            paddingBottom: 10,
          }}
        >
          {t("dev.initial_state_note")}
        </div>
      </SettingsSection>

      <SettingsSection title="Feature Flags" icon="flag">
        {Object.entries(FEATURE_FLAG_DEFINITIONS).map(([flagKey, definition]) => (
          <SettingsRow
            key={flagKey}
            label={flagKey}
            description={definition.description}
          >
            <SemiSwitch
              on={featureFlags[flagKey] === true}
              set_on={(nextOpen) =>
                handleFeatureFlagToggle(flagKey, nextOpen)
              }
              style={{ width: 56, height: 28 }}
            />
          </SettingsRow>
        ))}

        <div
          style={{
            fontSize: 11,
            fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
            color: mutedColor,
            lineHeight: 1.5,
            paddingBottom: featureFlagsSyncError ? 6 : 10,
          }}
        >
          Builds use the latest feature-flag snapshot synced from this page.
        </div>

        {featureFlagsSyncError && (
          <div
            style={{
              fontSize: 12,
              fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
              color: errorColor,
              paddingBottom: 10,
            }}
          >
            {featureFlagsSyncError}
          </div>
        )}
      </SettingsSection>
    </div>
  );
};

export default DevSettings;

import { useContext, useEffect, useState } from "react";
import { ConfigContext } from "../../CONTAINERs/config/context";
import Select from "../../BUILTIN_COMPONENTs/select/select";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import ThemeEditor from "./appearance/theme_editor";
import { SemiSwitch } from "../../BUILTIN_COMPONENTs/input/switch";
import {
  readReplyPacingSettings,
  subscribeReplyPacingSettings,
  writeReplyPacingEnabled,
} from "../../SERVICEs/reply_pacing";
import { appFontOptionsFor, effectiveAppFont } from "../../CONTAINERs/config/app_fonts";

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
/*  SettingsRow — label + description + children                                                                               */
/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

export const SettingsRow = ({ label, description, children }) => {
  const { theme } = useContext(ConfigContext);

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "10px 0",
        gap: 24,
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: 14,
            fontFamily: theme?.font?.fontFamily || "inherit",
            color: "var(--pupu-text)",
            marginBottom: description ? 2 : 0,
          }}
        >
          {label}
        </div>
        {description && (
          <div
            style={{
              fontSize: 12,
              fontFamily: theme?.font?.fontFamily || "inherit",
              color: "var(--pupu-text)",
              opacity: 0.45,
              marginTop: 2,
            }}
          >
            {description}
          </div>
        )}
      </div>
      <div style={{ flexShrink: 0 }}>{children}</div>
    </div>
  );
};

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
/*  SettingsSection — title + grouped rows                                                                                     */
/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

/* `action`: an optional control that sits at the right end of the title row —
   a text button like the theme editor's Import/Export. The row is otherwise
   caption-only, so an absent action costs nothing. */
export const SettingsSection = ({ title, icon, action = null, children }) => {
  const { theme, onThemeMode } = useContext(ConfigContext);
  const isDark = onThemeMode === "dark_mode";

  return (
    <div style={{ marginBottom: 8 }}>
      {(title || action) && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "16px 4px 8px",
          }}
        >
          {icon && (
            <Icon
              src={icon}
              style={{
                width: 20,
                height: 20,
                opacity: 0.75,
              }}
            />
          )}
          <span
            style={{
              fontSize: 13,
              fontWeight: 600,
              fontFamily: theme?.font?.fontFamily || "inherit",
              color: "var(--pupu-text-muted)",
            }}
          >
            {title}
          </span>
          {action ? (
            <span style={{ marginLeft: "auto", display: "inline-flex" }}>
              {action}
            </span>
          ) : null}
        </div>
      )}
      <div
        data-apple-group="true"
        style={{
          backgroundColor: "var(--pupu-surface)",
          borderRadius: 12,
          /* rows carry their own 10px; content that isn't a row (a note, a
             button) still needs room before the card's edge */
          padding: "12px 16px",
          boxShadow: isDark ? "none" : "0 1px 2px rgba(0,0,0,0.04)",
          border: isDark ? "1px solid var(--pupu-border)" : "none",
        }}
      >
        {children}
      </div>
    </div>
  );
};

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
/*  Appearance settings page                                                                                                   */
/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

export const AppearanceSettings = () => {
  const {
    onThemeMode,
    setOnThemeMode,
    syncWithSystemTheme,
    setSyncWithSystemTheme,
    locale,
    setLocale,
    appFont,
    setAppFont,
  } = useContext(ConfigContext);

  const { t } = useTranslation();
  const isDark = onThemeMode === "dark_mode";
  const themeValue = syncWithSystemTheme ? "sync_with_browser" : onThemeMode;

  const selectStyle = {
    minWidth: 140,
    fontSize: 13,
    paddingVertical: 4,
    paddingHorizontal: 10,
    backgroundColor: isDark
      ? "rgba(255,255,255,0.08)"
      : "rgba(0,0,0,0.05)",
  };
  /* palette variant: maxHeight bounds the listbox only — the panel's frosted
     look (radius 22, blur, hairline) is owned by the variant itself so these
     menus stay pixel-identical to the attach panel's dropdowns. */
  const selectDropdownStyle = { width: 224, maxHeight: 220 };
  const selectOptionStyle = { height: 24, borderRadius: 14 };
  const [replyPacingOn, setReplyPacingOn] = useState(
    () => readReplyPacingSettings().enabled,
  );
  useEffect(
    () =>
      subscribeReplyPacingSettings((settings) =>
        setReplyPacingOn(settings.enabled),
      ),
    [],
  );

  return (
    <div>
      <SettingsSection title={t("appearance.title")}>
        <SettingsRow
          label={t("appearance.theme_mode")}
          description={t("appearance.theme_mode_desc")}
        >
          <Select
            options={[
              { value: "light_mode", label: t("appearance.theme_light") },
              { value: "dark_mode", label: t("appearance.theme_dark") },
              { value: "sync_with_browser", label: t("appearance.theme_system") },
            ]}
            value={themeValue}
            set_value={(val) => {
              if (val === "sync_with_browser") {
                setSyncWithSystemTheme(true);
              } else {
                setSyncWithSystemTheme(false);
                setOnThemeMode(val);
              }
            }}
            variant="palette"
            filterable={false}
            style={selectStyle}
            dropdown_style={selectDropdownStyle}
            option_style={selectOptionStyle}
          />
        </SettingsRow>

        <SettingsRow
          label={t("appearance.language")}
          description={t("appearance.language_desc")}
        >
          <Select
            options={[
              { value: "en", label: "English" },
              { value: "zh-CN", label: "简体中文" },
              { value: "zh-TW", label: "繁體中文" },
              { value: "ja", label: "日本語" },
              { value: "ko", label: "한국어" },
              { value: "es", label: "Español" },
              { value: "fr", label: "Français" },
              { value: "de", label: "Deutsch" },
              { value: "it", label: "Italiano" },
              { value: "pt-BR", label: "Português (BR)" },
              { value: "ru", label: "Русский" },
            ]}
            value={locale}
            set_value={setLocale}
            variant="palette"
            filterable={true}
            filter_mode="panel"
            search_placeholder={t("common.search")}
            style={selectStyle}
            dropdown_style={selectDropdownStyle}
            option_style={selectOptionStyle}
          />
        </SettingsRow>

        <SettingsRow
          label={t("appearance.font")}
          description={t("appearance.font_desc")}
        >
          <Select
            options={appFontOptionsFor(locale).map((option) => ({
              value: option.value,
              label: option.labelKey ? t(option.labelKey) : option.label,
            }))}
            value={effectiveAppFont(appFont, locale)}
            set_value={setAppFont}
            variant="palette"
            filterable={false}
            style={selectStyle}
            dropdown_style={selectDropdownStyle}
            option_style={selectOptionStyle}
          />
        </SettingsRow>
      </SettingsSection>

      {/* #642: conversational replies (agent pacing + split rendering). */}
      <SettingsSection title={t("appearance.chat_section")}>
        <SettingsRow
          label={t("appearance.reply_pacing")}
          description={t("appearance.reply_pacing_desc")}
        >
          <SemiSwitch
            on={replyPacingOn}
            set_on={(value) => {
              const next = value === true;
              setReplyPacingOn(next);
              writeReplyPacingEnabled(next).catch(() => {
                setReplyPacingOn(readReplyPacingSettings().enabled);
              });
            }}
            style={{ width: 56, height: 28 }}
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Theme colors">
        <ThemeEditor />
      </SettingsSection>
    </div>
  );
};

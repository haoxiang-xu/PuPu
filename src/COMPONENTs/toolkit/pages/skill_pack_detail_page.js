import { useContext } from "react";
import { ConfigContext } from "../../../CONTAINERs/config/context";
import { useTranslation } from "../../../BUILTIN_COMPONENTs/mini_react/use_translation";
import Button from "../../../BUILTIN_COMPONENTs/input/button";
import { ToolkitIconFrame } from "../components/toolkit_icon";
import { SettingsSection, SettingsRow } from "../../settings/appearance";
import { dispatchComposerPrefill } from "../../../SERVICEs/composer_prefill";
import SkillPackInstallPill from "../components/skill_pack_install_pill";

/* SkillPackDetailPage — the store detail surface for a curated skill pack
 * (S6b). Follows the unified detail-page pattern (fixed header: back + 48px
 * icon + name/source + Get/Open action, over a scrollable body of the same
 * SettingsSection/SettingsRow the MCP plugin_detail_page uses) but is a
 * separate page because a skill pack is a different shape than an MCP catalog
 * toolkit (a pinned repo + manifest + review record, no OAuth/secrets/tools).
 * The Commands section reuses the exact SettingsSection/SettingsRow + "Try in
 * chat" rendering from plugin_detail_page. */
const SkillPackDetailPage = ({
  presentation,
  pack,
  isDark,
  installed = false,
  installing = false,
  installError = null,
  onInstall,
  onBack,
  onCloseModal,
}) => {
  const { theme } = useContext(ConfigContext) || {};
  const { t } = useTranslation();
  const fontFamily = theme?.font?.fontFamily || "Jost, sans-serif";

  const pres = presentation || {};
  const commands = Array.isArray(pres.commands) ? pres.commands : [];
  const gradient = Array.isArray(pres.gradient) ? pres.gradient : [];

  const textColor = isDark ? "rgba(var(--pupu-text-rgb),0.90)" : "rgba(var(--pupu-text-rgb),0.85)";
  const mutedColor = isDark ? "rgba(var(--pupu-text-rgb),0.45)" : "rgba(var(--pupu-text-rgb),0.50)";
  const chipColor = isDark ? "#9aa8ff" : "#2563eb";
  const warningColor = isDark ? "#fdba74" : "#c2410c";

  const handleTryCommand = (command) => {
    dispatchComposerPrefill(`${command.name} `);
    onCloseModal?.();
  };

  const miniButtonStyle = {
    fontSize: 11,
    fontFamily,
    fontWeight: 500,
    paddingVertical: 3,
    paddingHorizontal: 12,
    borderRadius: 999,
    color: chipColor,
    root: { background: isDark ? "rgba(124,140,248,0.12)" : "rgba(37,99,235,0.08)" },
  };

  const subtitle = [pres.repo && t("toolkit.skillpack_by", { repo: pres.repo }), pres.license]
    .filter(Boolean)
    .join(" · ");

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", paddingRight: 24 }}>
      {/* ── Fixed header — back link, 48px icon, name + source, blurb,
           right-aligned Get/Open action. ── */}
      <div style={{ flexShrink: 0 }}>
        <div style={{ marginBottom: 14 }}>
          <Button
            prefix_icon="arrow_left"
            onClick={onBack}
            style={{
              fontSize: 12,
              fontWeight: 500,
              color: isDark ? "rgba(var(--pupu-text-rgb),0.72)" : "rgba(var(--pupu-text-rgb),0.68)",
              paddingVertical: 5,
              paddingHorizontal: 5,
              borderRadius: 8,
              root: { background: isDark ? "rgba(var(--pupu-text-rgb),0.05)" : "rgba(var(--pupu-text-rgb),0.04)" },
              hoverBackgroundColor: isDark ? "rgba(var(--pupu-text-rgb),0.08)" : "rgba(var(--pupu-text-rgb),0.07)",
              activeBackgroundColor: isDark ? "rgba(var(--pupu-text-rgb),0.12)" : "rgba(var(--pupu-text-rgb),0.1)",
              content: {
                prefixIconWrap: { display: "flex", alignItems: "center", justifyContent: "center", lineHeight: 0 },
                icon: { width: 14, height: 14 },
              },
            }}
          />
        </div>

        <div style={{ display: "flex", alignItems: "flex-start", gap: 14 }}>
          <ToolkitIconFrame
            icon={pack?.toolkitIcon}
            isDark={isDark}
            size={48}
            iconSize={24}
            borderRadius={13}
            fallbackColor={gradient[0]}
          />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 18, fontWeight: 600, fontFamily, color: textColor }}>
                {pres.name}
              </span>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 500,
                  fontFamily,
                  color: chipColor,
                  background: isDark ? "rgba(124,140,248,0.12)" : "rgba(37,99,235,0.08)",
                  borderRadius: 5,
                  padding: "1px 7px",
                }}
              >
                {t("toolkit.nav_skills")}
              </span>
            </div>
            {subtitle && (
              <div style={{ fontSize: 11.5, fontFamily, color: mutedColor, marginTop: 3 }}>
                {subtitle}
              </div>
            )}
          </div>
          <div style={{ flexShrink: 0 }}>
            <SkillPackInstallPill
              isDark={isDark}
              installable={pres.installable !== false}
              installed={installed}
              installing={installing}
              onInstall={() => onInstall?.(pack)}
              onOpenDetail={undefined}
              t={t}
            />
          </div>
        </div>

        {pres.blurb && (
          <div
            style={{
              fontSize: 12.5,
              fontFamily,
              color: mutedColor,
              lineHeight: 1.6,
              marginTop: 14,
            }}
          >
            {pres.blurb}
          </div>
        )}

        {installError && (
          <div style={{ fontSize: 11, fontFamily, color: warningColor, marginTop: 10 }}>
            {installError.message || t("toolkit.skillpack_error_generic")}
          </div>
        )}
      </div>

      {/* ── Scrollable body — Commands (reused SettingsSection/SettingsRow
           rendering) → Source. ── */}
      <div className="scrollable" style={{ flex: 1, overflowY: "auto", paddingTop: 12, paddingBottom: 24 }}>
        {commands.length > 0 && (
          <SettingsSection title={t("toolkit.section_commands")}>
            {commands.map((command) => (
              <SettingsRow
                key={command.name}
                label={
                  <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span
                      style={{
                        fontFamily: "ui-monospace, Menlo, monospace",
                        fontSize: 12.5,
                        fontWeight: 500,
                        color: chipColor,
                      }}
                    >
                      {command.name}
                    </span>
                    {command.title && (
                      <span style={{ fontSize: 12, color: textColor, fontFamily }}>{command.title}</span>
                    )}
                  </span>
                }
                description={command.description}
              >
                {installed && (
                  <Button
                    label={t("toolkit.try_in_chat")}
                    onClick={() => handleTryCommand(command)}
                    style={miniButtonStyle}
                  />
                )}
              </SettingsRow>
            ))}
          </SettingsSection>
        )}

        <SettingsSection title={t("toolkit.skillpack_section_source")}>
          {pres.repo && (
            <SettingsRow label={t("toolkit.skillpack_source_repo")} description={pres.repo} />
          )}
          {pres.license && (
            <SettingsRow label={t("toolkit.skillpack_source_license")} description={pres.license} />
          )}
          {pack?.review?.reviewedAt && (
            <SettingsRow
              label={t("toolkit.skillpack_source_reviewed")}
              description={pack.review.reviewedAt}
            />
          )}
        </SettingsSection>
      </div>
    </div>
  );
};

export default SkillPackDetailPage;

import Button from "../../../BUILTIN_COMPONENTs/input/button";
import ArcSpinner from "../../../BUILTIN_COMPONENTs/spinner/arc_spinner";

/* SkillPackInstallPill — the Get/Installing/Open pill for a curated store skill
 * pack, used as a plugin_list_row / brand_orb_card right slot on Store's Skills
 * segment and Discover (S6b). Visually mirrors PluginInstallPill (same chip/
 * open palettes and ArcSpinner) but runs a plain three-state machine (a skill
 * pack has no OAuth / secrets / needs-review path) instead of the MCP
 * usePluginInstallState.
 *
 * `installable:false` (architect ruling 1 — no review record or empty manifest)
 * renders NOTHING: fail-closed to not-installable, no button. */
const SkillPackInstallPill = ({
  isDark,
  installable = true,
  installed = false,
  installing = false,
  onInstall,
  onOpenDetail,
  t,
}) => {
  if (!installable) return null;

  const translate = (key, fallback) => (typeof t === "function" ? t(key) : fallback);
  const label = installing
    ? translate("toolkit.store_installing", "Installing…")
    : installed
      ? translate("toolkit.pill_open", "OPEN")
      : translate("toolkit.pill_get", "GET");

  const chipColor = isDark ? "#9aa8ff" : "#2563eb";
  const pillBg = isDark ? "rgba(124,140,248,0.12)" : "rgba(37,99,235,0.08)";
  const pillOpenColor = isDark ? "rgba(var(--pupu-text-rgb),0.55)" : "rgba(var(--pupu-text-rgb),0.50)";
  const pillOpenBg = isDark ? "rgba(var(--pupu-text-rgb),0.08)" : "rgba(var(--pupu-text-rgb),0.06)";

  const handleClick = (event) => {
    event.stopPropagation();
    if (installing) return;
    if (installed) {
      onOpenDetail?.();
      return;
    }
    onInstall?.();
  };

  return (
    <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
      {installing && (
        <ArcSpinner
          size={12}
          stroke_width={2}
          color={isDark ? "rgba(255,255,255,0.6)" : "rgba(0,0,0,0.55)"}
        />
      )}
      <Button
        label={label}
        disabled={installing}
        onClick={handleClick}
        style={{
          fontSize: 11,
          fontWeight: 500,
          paddingVertical: 3,
          paddingHorizontal: 13,
          borderRadius: 999,
          color: installed ? pillOpenColor : chipColor,
          root: { background: installed ? pillOpenBg : pillBg },
          state: {
            disabled: { root: { opacity: 0.6, cursor: "not-allowed" }, background: {} },
          },
        }}
      />
    </span>
  );
};

export default SkillPackInstallPill;

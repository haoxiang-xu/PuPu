import { useContext } from "react";
import { ConfigContext } from "../../../CONTAINERs/config/context";
import StoreAppIcon from "./store_app_icon";

/* A plugin's page header in the store (#207, #484), the App Store's product
   header: the app icon large, the name as the page title, one line on what
   it does, and the action under them. */
export const storeSecondary = (isDark) => (isDark ? "rgba(235,235,245,0.6)" : "rgba(60,60,67,0.6)");
export const storeTertiary = (isDark) => (isDark ? "rgba(235,235,245,0.3)" : "rgba(60,60,67,0.3)");
export const storeHairline = (isDark) => (isDark ? "rgba(255,255,255,0.09)" : "rgba(0,0,0,0.08)");

export function StoreDetailHeader({ iconItem, name, nameAccessory, subtitle, badge, action, isDark }) {
  const { theme } = useContext(ConfigContext) || {};
  const fontFamily = theme?.font?.fontFamily || "Jost, sans-serif";
  return (
    <div data-testid="store-detail-header" style={{ display: "flex", alignItems: "center", gap: 26, padding: "4px 0 26px", fontFamily }}>
      <StoreAppIcon size={112} {...iconItem} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
          <span
            style={{
              fontSize: 30,
              fontWeight: 700,
              letterSpacing: -0.6,
              lineHeight: 1.15,
              color: "var(--pupu-text)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {name}
          </span>
          {nameAccessory}
        </div>
        {subtitle && (
          <div
            style={{
              fontSize: 15,
              lineHeight: 1.4,
              color: storeSecondary(isDark),
              marginTop: 4,
              display: "-webkit-box",
              WebkitLineClamp: 2,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }}
          >
            {subtitle}
          </div>
        )}
        {badge && <div style={{ marginTop: 8 }}>{badge}</div>}
        {action && <div style={{ marginTop: 16, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>{action}</div>}
      </div>
    </div>
  );
}

/* The facts strip under the header: a few short facts, each a caption, a
   value and a note, parted by hairlines. Cells without a value drop out. */
export function StoreInfoStrip({ cells, isDark }) {
  const shown = (cells || []).filter((cell) => String(cell?.value || "").trim());
  if (shown.length === 0) return null;
  return (
    <div
      data-testid="store-info-strip"
      style={{
        display: "flex",
        margin: "0 0 10px",
        padding: "14px 0",
        borderTop: `1px solid ${storeHairline(isDark)}`,
        borderBottom: `1px solid ${storeHairline(isDark)}`,
      }}
    >
      {shown.map((cell, index) => (
        <div
          key={cell.key}
          style={{
            flex: 1,
            minWidth: 0,
            textAlign: "center",
            padding: "2px 8px",
            borderLeft: index === 0 ? "none" : `1px solid ${storeHairline(isDark)}`,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.4, textTransform: "uppercase", color: storeTertiary(isDark) }}>
            {cell.label}
          </div>
          <div
            style={{
              fontSize: 19,
              fontWeight: 700,
              margin: "6px 0 2px",
              color: storeSecondary(isDark),
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {cell.value}
          </div>
          {cell.note && (
            <div style={{ fontSize: 12, color: storeTertiary(isDark), overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {cell.note}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

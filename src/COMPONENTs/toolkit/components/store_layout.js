import { useContext } from "react";
import { ConfigContext } from "../../../CONTAINERs/config/context";
import StoreAppIcon from "./store_app_icon";
import { storeHairline, storeSecondary } from "./store_detail_header";
import { storeBlue } from "./store_pill";

/* The store's page furniture (#207, #484), in the App Store's terms: a
   page column, a large title, shelf headers, and rows of apps laid in
   columns with a hairline under the text, never under the icon. */

export const STORE_PAGE_MAX_WIDTH = 1000;

/* One scrolling page, centred in the main area. */
export function StorePage({ children, testId }) {
  const { theme } = useContext(ConfigContext) || {};
  return (
    <div className="scrollable" data-testid={testId} style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
      <div
        style={{
          maxWidth: STORE_PAGE_MAX_WIDTH,
          margin: "0 auto",
          padding: "52px 44px 56px",
          boxSizing: "border-box",
          fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
          color: "var(--pupu-text)",
        }}
      >
        {children}
      </div>
    </div>
  );
}

export function StoreLargeTitle({ children, subtitle, isDark, trailing }) {
  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 12, marginBottom: 22 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 30, fontWeight: 700, letterSpacing: -0.6, lineHeight: 1.15 }}>{children}</div>
        {subtitle && <div style={{ fontSize: 14, color: `var(--pupu-text-muted, ${storeSecondary(isDark)})`, marginTop: 4 }}>{subtitle}</div>}
      </div>
      {trailing}
    </div>
  );
}

/* A shelf's blue text action ("See All", "New Chat Room"); also a large
   title's `trailing`, when the title already names the shelf below it. */
export function StoreTextAction({ label, onAction, isDark, style }) {
  return (
    <button
      type="button"
      onClick={onAction}
      style={{
        border: "none",
        background: "none",
        padding: 0,
        fontSize: 14,
        fontFamily: "inherit",
        color: `var(--pupu-accent, ${storeBlue(isDark)})`,
        cursor: "pointer",
        ...style,
      }}
    >
      {label}
    </button>
  );
}

export function StoreShelfHeader({ title, actionLabel, onAction, isDark }) {
  return (
    <div style={{ display: "flex", alignItems: "baseline", margin: "34px 0 6px" }}>
      <div style={{ fontSize: 20, fontWeight: 700, letterSpacing: -0.3 }}>{title}</div>
      {actionLabel && onAction && (
        <StoreTextAction label={actionLabel} onAction={onAction} isDark={isDark} style={{ marginLeft: "auto" }} />
      )}
    </div>
  );
}

/* One App Store row. `iconItem` is what StoreAppIcon resolves. */
export function StoreAppRow({ iconItem, name, accessory, subtitle, action, onOpen, last, iconSize = 60, testId, isDark }) {
  return (
    <div
      data-testid={testId}
      onClick={onOpen}
      role={onOpen ? "button" : undefined}
      style={{ display: "flex", alignItems: "center", gap: 14, minWidth: 0, cursor: onOpen ? "pointer" : "default" }}
    >
      <div style={{ padding: "10px 0", flexShrink: 0, lineHeight: 0 }}>
        <StoreAppIcon size={iconSize} {...iconItem} />
      </div>
      <div
        style={{
          flex: 1,
          minWidth: 0,
          alignSelf: "stretch",
          display: "flex",
          alignItems: "center",
          gap: 12,
          borderBottom: last ? "none" : `1px solid ${storeHairline(isDark)}`,
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span style={{ fontSize: 14.5, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {name}
            </span>
            {accessory}
          </div>
          {subtitle && (
            <div
              style={{
                fontSize: 13,
                color: storeSecondary(isDark),
                marginTop: 2,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {subtitle}
            </div>
          )}
        </div>
        {action && (
          <div onClick={(event) => event.stopPropagation()} style={{ flexShrink: 0, display: "flex", alignItems: "center", gap: 8 }}>
            {action}
          </div>
        )}
      </div>
    </div>
  );
}

/* Rows laid down the columns, so each column reads top to bottom and the
   last row of each has no hairline. */
export function StoreAppGrid({ items, columns = 2, renderRow, testId }) {
  const list = Array.isArray(items) ? items : [];
  const cols = Math.max(1, Math.min(columns, list.length || 1));
  const rows = Math.ceil(list.length / cols) || 1;
  return (
    <div
      data-testid={testId}
      style={{
        display: "grid",
        gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${rows}, auto)`,
        gridAutoFlow: "column",
        columnGap: 36,
      }}
    >
      {list.map((item, index) => renderRow(item, { last: (index + 1) % rows === 0 || index === list.length - 1 }))}
    </div>
  );
}

/* A command chip after a skill's name. */
export function StoreCommandChip({ command, isDark }) {
  if (!command) return null;
  return (
    <span
      style={{
        fontFamily: "ui-monospace, Menlo, monospace",
        fontSize: 11,
        color: `var(--pupu-accent, ${storeBlue(isDark)})`,
        flexShrink: 0,
        whiteSpace: "nowrap",
      }}
    >
      {command}
    </span>
  );
}

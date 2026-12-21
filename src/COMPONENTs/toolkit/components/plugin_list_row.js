import { useContext } from "react";
import { ConfigContext } from "../../../CONTAINERs/config/context";
import StoreAppIcon from "./store_app_icon";
import { storeSecondary } from "./store_detail_header";
import { storeBlue } from "./store_pill";

/* PluginListRow — the list row the store's Installed page uses (#207,
   Apple-style redesign). A 44px squircle app icon (StoreAppIcon), the name
   with an optional command in the store's blue, one secondary line of
   description, and a caller-supplied right slot (auto-enable switch,
   update pill, Get/Open pill) passed as `children`. Clicks inside the
   right slot never open the detail.

   `commandFirst` puts the command before the name, for rows where the
   command is what the person is picking. Off by default. */
const PluginListRow = ({
  icon,
  isDark = false,
  name,
  command,
  description,
  onOpenDetail,
  fallbackColor,
  testId,
  commandFirst = false,
  toolkitId,
  firstParty = false,
  children,
}) => {
  const { theme } = useContext(ConfigContext) || {};
  const fontFamily = theme?.font?.fontFamily || "Jost, sans-serif";

  const nameColor = "var(--pupu-text)";
  const descColor = storeSecondary(isDark);
  const chipColor = storeBlue(isDark);

  const commandChip = command && (
    <span
      style={{
        fontFamily: "ui-monospace, Menlo, monospace",
        fontSize: 11,
        color: chipColor,
        flexShrink: 0,
      }}
    >
      {command}
    </span>
  );

  return (
    <div
      data-testid={testId}
      onClick={onOpenDetail}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 14,
        padding: "9px 0",
        cursor: onOpenDetail ? "pointer" : "default",
      }}
    >
      <StoreAppIcon
        size={44}
        toolkitId={toolkitId}
        firstParty={firstParty}
        icon={icon}
        name={name}
        accent={fallbackColor}
      />

      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {commandFirst && commandChip}
          <span
            style={{
              fontSize: 14.5,
              fontWeight: 600,
              fontFamily,
              color: nameColor,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {name}
          </span>
          {!commandFirst && commandChip}
        </div>
        {description && (
          <div
            style={{
              fontSize: 13,
              fontFamily,
              color: descColor,
              marginTop: 2,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {description}
          </div>
        )}
      </div>

      {children && (
        <div
          onClick={(event) => event.stopPropagation()}
          style={{ flexShrink: 0, display: "flex", alignItems: "center", gap: 8 }}
        >
          {children}
        </div>
      )}
    </div>
  );
};

export default PluginListRow;

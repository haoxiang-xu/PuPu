import { useContext } from "react";
import { ConfigContext } from "../../../../CONTAINERs/config/context";
import Icon from "../../../../BUILTIN_COMPONENTs/icon/icon";

/**
 * PaneHeading — the title block of a Model Providers pane (#204, design A1):
 * brand icon + 22 px title, one hairline under it, optional right-side action.
 * Same language as the Settings modal's page title, so a pane reads as a
 * settings page with room rather than a card. `titleAction` sits right
 * after the title (an edit pencil, say); `editor`, when given, takes the
 * title's place, so a name is edited where it is read.
 */
export const PaneHeading = ({
  title,
  icon,
  action = null,
  caption = null,
  titleAction = null,
  editor = null,
}) => {
  const { theme } = useContext(ConfigContext);

  return (
    <div style={{ marginBottom: 4 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          minHeight: 32,
          /* keep clear of the modal's close button in the top-right corner */
          paddingRight: 28,
        }}
      >
        {icon && (
          <Icon src={icon} style={{ width: 22, height: 22, opacity: 0.85 }} />
        )}
        {editor ? (
          <div style={{ flex: 1, minWidth: 0 }}>{editor}</div>
        ) : (
          <span
            style={{
              fontSize: 22,
              fontWeight: 600,
              fontFamily:
                theme?.font?.titleFontFamily || "NunitoSans, sans-serif",
              color: "var(--pupu-text)",
              lineHeight: 1.2,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {title}
          </span>
        )}
        {!editor && titleAction}
        {!editor && caption && (
          <span
            style={{
              fontSize: 10,
              fontFamily: theme?.font?.fontFamily || "inherit",
              textTransform: "uppercase",
              letterSpacing: "1.5px",
              color: "var(--pupu-text-faint)",
              marginLeft: 4,
              whiteSpace: "nowrap",
            }}
          >
            {caption}
          </span>
        )}
        {action && <span style={{ marginLeft: "auto" }}>{action}</span>}
      </div>
      <div
        style={{
          borderTop: "1px solid var(--pupu-border)",
          margin: "12px 0 4px",
        }}
      />
    </div>
  );
};

export default PaneHeading;

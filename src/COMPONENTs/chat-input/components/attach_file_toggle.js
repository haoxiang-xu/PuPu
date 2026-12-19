import { memo, useContext, useState } from "react";
import { ConfigContext } from "../../../CONTAINERs/config/context";
import ScaleHighlight from "../../../BUILTIN_COMPONENTs/class/scale_highlight";
import Icon from "../../../BUILTIN_COMPONENTs/icon/icon";

/* The paperclip at the end of a single-line composer (a Teams room, #588):
   the same 30px round control as the emoji button beside it, so the two
   read as one pair. It only asks for files; the composer decides what to
   do with them. */
const AttachFileToggle = ({ onClick, label, color, disabled = false, style }) => {
  const [hover, setHover] = useState(false);
  const { onThemeMode } = useContext(ConfigContext) || {};
  const isDark = onThemeMode === "dark_mode";
  return (
    <button
      type="button"
      data-testid="attach-file-toggle"
      aria-label={label}
      title={label}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        position: "relative",
        width: 30,
        height: 30,
        padding: 0,
        border: "none",
        background: "transparent",
        borderRadius: "50%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: disabled ? "default" : "pointer",
        opacity: disabled ? 0.4 : 1,
        color,
        ...style,
      }}
    >
      <ScaleHighlight
        visible={hover && !disabled}
        color={isDark ? "rgba(var(--pupu-text-rgb),0.10)" : "rgba(var(--pupu-text-rgb),0.06)"}
        borderRadius="50%"
      />
      <span style={{ position: "relative", zIndex: 1, width: 20, height: 20, display: "flex" }}>
        <Icon src="attachment" color={color} style={{ width: 20, height: 20 }} />
      </span>
    </button>
  );
};

export default memo(AttachFileToggle);

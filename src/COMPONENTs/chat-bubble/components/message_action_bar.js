import Button from "../../../BUILTIN_COMPONENTs/input/button";
import { CHROME_BUTTON_RADIUS } from "../../agents/pages/recipes_page/canvas_chrome";
import {
  ACTION_BUTTON_SIZE,
  ACTION_ICON_SIZE,
} from "../../rooms/room_message_actions";

/* #484: the bar read as two faint specks (14px icons at half opacity). It
   now takes the room's message actions' size (28px buttons, 18px icons,
   the chrome's button corner) in the secondary label colour, so a chat
   message and a room message offer their actions at one scale. */
const ACTION_COLOR = "var(--pupu-text-secondary)";
const ACTION_PAD = (ACTION_BUTTON_SIZE - ACTION_ICON_SIZE) / 2;
const ACTION_STYLE = {
  color: ACTION_COLOR,
  fontSize: ACTION_ICON_SIZE,
  iconSize: ACTION_ICON_SIZE,
  paddingVertical: ACTION_PAD,
  paddingHorizontal: ACTION_PAD,
  borderRadius: CHROME_BUTTON_RADIUS,
};

const MessageActionBar = ({
  showActionBar,
  hovered,
  isUser,
  showAssistantRenderToggle,
  isRawTextMode,
  disableActionButtons,
  setAssistantRenderMode,
  canEditMessage,
  handleStartEdit,
  canResendMessage,
  onResendMessage,
  message,
  canDeleteMessage,
  onDeleteMessage,
  resendPresentation = null,
}) => {
  if (!showActionBar) {
    return null;
  }

  return (
    <div
      style={{
        display: "flex",
        alignItems: isUser ? "flex-end" : "flex-start",
        gap: 2,
        paddingTop: 4,
        opacity: hovered ? 1 : 0,
        transform: hovered ? "translateY(0)" : "translateY(-4px)",
        transition:
          "opacity 0.18s ease, transform 0.18s cubic-bezier(0.25, 1, 0.5, 1)",
        pointerEvents: hovered ? "auto" : "none",
      }}
    >
      {showAssistantRenderToggle && (
        <Button
          prefix_icon={isRawTextMode ? "markdown" : "text"}
          disabled={disableActionButtons}
          onClick={() =>
            setAssistantRenderMode((previousMode) =>
              previousMode === "markdown" ? "raw_text" : "markdown",
            )
          }
          style={ACTION_STYLE}
        />
      )}
      {canEditMessage && (
        <Button
          prefix_icon="edit_pen"
          disabled={disableActionButtons}
          onClick={handleStartEdit}
          style={ACTION_STYLE}
        />
      )}
      {canResendMessage && (
        <Button
          prefix_icon="update"
          disabled={disableActionButtons || Boolean(resendPresentation)}
          onClick={() => onResendMessage(message)}
          title={resendPresentation?.phase || "Resend"}
          style={ACTION_STYLE}
        />
      )}
      {canDeleteMessage && (
        <Button
          prefix_icon="delete"
          disabled={disableActionButtons}
          onClick={() => onDeleteMessage(message)}
          style={ACTION_STYLE}
        />
      )}
    </div>
  );
};

export default MessageActionBar;

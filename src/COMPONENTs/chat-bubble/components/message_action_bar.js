import { useTranslation } from "../../../BUILTIN_COMPONENTs/mini_react/use_translation";
import {
  MessageActionButton,
  MessageActionMenu,
} from "../../rooms/room_message_actions";

/* A chat message's actions (#484) work as a room message's do: one small
   card that floats over the message on hover, instead of a row of its own
   under it. The card is the room's own (MessageActionMenu, its buttons
   MessageActionButton), so both read and behave the same.

   `side` says where the card floats, as in a room: "end" at the top right
   of an assistant reply, "start" just left of the user's own bubble. The
   caller places this inside the box the card is measured against. */
const MessageActionBar = ({
  showActionBar,
  hovered,
  side = "end",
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
  const { t } = useTranslation();
  if (!showActionBar) {
    return null;
  }
  const shown = Boolean(hovered);

  return (
    <MessageActionMenu shown={shown} side={side}>
      {showAssistantRenderToggle && (
        <MessageActionButton
          testId="chat-message-action-render"
          label={
            isRawTextMode
              ? t("chat.message_actions.show_formatted")
              : t("chat.message_actions.show_raw")
          }
          icon={isRawTextMode ? "markdown" : "text"}
          shown={shown}
          disabled={disableActionButtons}
          onClick={() =>
            setAssistantRenderMode((previousMode) =>
              previousMode === "markdown" ? "raw_text" : "markdown",
            )
          }
        />
      )}
      {canEditMessage && (
        <MessageActionButton
          testId="chat-message-action-edit"
          label={t("chat.message_actions.edit")}
          icon="edit_pen"
          shown={shown}
          disabled={disableActionButtons}
          onClick={handleStartEdit}
        />
      )}
      {canResendMessage && (
        <MessageActionButton
          testId="chat-message-action-resend"
          label={resendPresentation?.phase || t("chat.message_actions.resend")}
          icon="update"
          shown={shown}
          disabled={disableActionButtons || Boolean(resendPresentation)}
          onClick={() => onResendMessage(message)}
        />
      )}
      {canDeleteMessage && (
        <MessageActionButton
          testId="chat-message-action-delete"
          label={t("chat.message_actions.delete")}
          icon="delete"
          shown={shown}
          disabled={disableActionButtons}
          onClick={() => onDeleteMessage(message)}
        />
      )}
    </MessageActionMenu>
  );
};

export default MessageActionBar;

import { memo, useState, useContext } from "react";
import { ConfigContext } from "../../CONTAINERs/config/context";
import TraceChain from "./trace_chain";
import UserMessageBody from "./components/user_message_body";
import AssistantMessageBody from "./components/assistant_message_body";
import MessageActionBar from "./components/message_action_bar";
import { useEditableMessage } from "./hooks/use_editable_message";
import { useReplySegmentMessages } from "./hooks/use_reply_segments";
import { mergePendingConfirmationTraceState } from "./pending_confirmation_trace_frames";
import ArtifactSummarySections from "./artifact-summary/artifact_summary_sections";
import { isMemoryV2TraceBundle } from "../../SERVICEs/runtime_events/memory_v2_trace_presenter";
import { selectRunBundleUsage } from "../../SERVICEs/run_bundle_v1";

const resolveAvatarSrc = (avatar) => {
  const rawUrl = typeof avatar?.url === "string" ? avatar.url.trim() : "";
  if (rawUrl) return rawUrl;
  const rawPath =
    typeof avatar?.absolute_path === "string"
      ? avatar.absolute_path.trim()
      : "";
  if (!rawPath) return "";
  if (/^(https?:|data:|file:)/i.test(rawPath)) return rawPath;
  const normalized = rawPath.replace(/\\/g, "/");
  return normalized.startsWith("/")
    ? encodeURI(`file://${normalized}`)
    : encodeURI(`file:///${normalized}`);
};

const formatTimestamp = (ms) => {
  if (!Number.isFinite(ms)) return "";
  const date = new Date(ms);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
};

const AVAILABILITY_DOT_COLOR = {
  available: "#92c353",
  limited: "#ffaa44",
  busy: "#d74654",
  offline: "#93999e",
};

const CharacterChatBubble = ({
  message,
  characterName = "",
  characterAvatar = null,
  characterAvailability = "",
  onDeleteMessage,
  onResendMessage,
  onEditMessage,
  onToolConfirmationDecision,
  toolConfirmationUiStateById = {},
  onClarifyResolve,
  pendingToolConfirmationRequests = {},
  disableActionButtons = false,
  traceFrames = [],
  pendingContinuationRequest,
  onContinuationDecision,
  resendPresentation = null,
}) => {
  const { theme, onThemeMode } = useContext(ConfigContext);
  const isDark = onThemeMode === "dark_mode";
  const [hovered, setHovered] = useState(false);
  const [assistantRenderMode, setAssistantRenderMode] = useState("markdown");
  const [imageBroken, setImageBroken] = useState(false);

  const isUser = message.role === "user";
  const isAssistant = message.role === "assistant";
  const isRawTextMode = assistantRenderMode === "raw_text";
  const replySegmentMessages = useReplySegmentMessages(message, isRawTextMode);
  const hasAssistantText =
    isAssistant &&
    typeof message.content === "string" &&
    message.content.length > 0;
  const showAssistantRenderToggle = !isUser && hasAssistantText;
  const canResendMessage =
    isUser &&
    typeof onResendMessage === "function" &&
    typeof message?.content === "string" &&
    message.content.trim().length > 0;
  const canDeleteMessage =
    typeof onDeleteMessage === "function" &&
    typeof message?.id === "string" &&
    message.id.length > 0;
  const canEditMessage =
    isUser &&
    typeof onEditMessage === "function" &&
    typeof message?.id === "string" &&
    message.id.length > 0 &&
    typeof message?.content === "string";

  const {
    isEditing,
    editDraft,
    setEditDraft,
    editTextareaRef,
    isSubmitDisabled,
    handleStartEdit,
    handleCancelEdit,
    handleSubmitEdit,
    handleEditKeyDown,
  } = useEditableMessage({
    message,
    can_edit_message: canEditMessage,
    disable_action_buttons: disableActionButtons,
    on_edit_message: onEditMessage,
  });

  const showActionBar =
    !isEditing &&
    (showAssistantRenderToggle ||
      canEditMessage ||
      canResendMessage ||
      canDeleteMessage);
  const userAttachments =
    isUser && Array.isArray(message?.attachments) ? message.attachments : [];
  const color = theme?.color || "#222";

  const confirmationTraceState = mergePendingConfirmationTraceState({
    frames: traceFrames,
    subagentFrames: message.subagentFrames,
    requests: pendingToolConfirmationRequests,
  });
  const traceChainFrames = confirmationTraceState.frames;
  const hasToolActivity = traceChainFrames.some(
    (f) =>
      f.type === "tool_call" ||
      f.type === "tool_result" ||
      f.type === "reasoning" ||
      f.type === "observation" ||
      f.type === "fyi_injected" ||
      f.type === "side_answer" ||
      f.type === "clarify_request",
  );
  const hasVisibleTraceActivity = hasToolActivity;
  const tokenUsage =
    isAssistant && message.status === "done"
      ? selectRunBundleUsage(message.meta?.bundle)
      : null;
  const hasTokenSummary =
    tokenUsage?.canonical === true ||
    (typeof tokenUsage?.total === "number" && tokenUsage.total > 0);
  const completionDiagnostics = message.meta?.completion_diagnostics;
  const memoryV2Diagnostics =
    completionDiagnostics?.memory_v2 || message.meta?.bundle?.memory_v2;
  const hasMemoryV2Audit =
    isAssistant && isMemoryV2TraceBundle(memoryV2Diagnostics);
  const shouldRenderTraceChain =
    hasVisibleTraceActivity || hasTokenSummary || hasMemoryV2Audit;
  const avatarSrc = resolveAvatarSrc(characterAvatar);
  const showImage = Boolean(avatarSrc) && !imageBroken;
  const fallbackInitial = (characterName || "C").charAt(0).toUpperCase();
  const timestamp = formatTimestamp(message.createdAt);

  const bubbleStyle = (borderRadius) => ({
    position: "relative",
    padding: isUser ? (isEditing ? 0 : "10px 16px") : "10px 14px",
    borderRadius,
    ...(isUser && !isEditing
      ? {
          backgroundColor: isDark
            ? "rgba(255,255,255,0.08)"
            : "rgba(0,0,0,0.05)",
        }
      : {}),
    ...(isAssistant
      ? {
          backgroundColor: isDark
            ? "rgba(255,255,255,0.04)"
            : "rgba(0,0,0,0.02)",
        }
      : {}),
    fontSize: 14,
    fontFamily: theme?.font?.paragraphFontFamily || "inherit",
    color: theme?.color || "#222",
    lineHeight: 1.6,
    wordBreak: "break-word",
    minWidth: 0,
  });
  const artifactSummary =
    message?.runArtifactSummary || message?.artifactSummariesByTurnId ? (
      <ArtifactSummarySections
        runArtifactSummary={message.runArtifactSummary}
        artifactSummariesByTurnId={message.artifactSummariesByTurnId}
        isDark={isDark}
      />
    ) : null;

  /* The message's actions float over it on hover, as in a room (#484). */
  const actionBar = (side) => (
    <MessageActionBar
      side={side}
      showActionBar={showActionBar}
      hovered={hovered}
      showAssistantRenderToggle={showAssistantRenderToggle}
      isRawTextMode={isRawTextMode}
      disableActionButtons={disableActionButtons}
      setAssistantRenderMode={setAssistantRenderMode}
      canEditMessage={canEditMessage}
      handleStartEdit={handleStartEdit}
      canResendMessage={canResendMessage}
      onResendMessage={onResendMessage}
      message={message}
      canDeleteMessage={canDeleteMessage}
      onDeleteMessage={onDeleteMessage}
      resendPresentation={resendPresentation}
    />
  );
  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: isUser ? "flex-end" : "flex-start",
        gap: 0,
        position: "relative",
      }}
    >
      {isAssistant && shouldRenderTraceChain && (
        <TraceChain
          frames={traceChainFrames}
          status={message.status}
          messageId={message.id}
          onToolConfirmationDecision={onToolConfirmationDecision}
          toolConfirmationUiStateById={toolConfirmationUiStateById}
          onClarifyResolve={onClarifyResolve}
          streamingContent={
            message.status === "streaming" ? message.content : ""
          }
          streamingChunks={
            message.status === "streaming" ? message.streamingChunks : undefined
          }
          pendingContinuationRequest={pendingContinuationRequest}
          onContinuationDecision={onContinuationDecision}
          bundle={message.meta?.bundle}
          completionDiagnostics={completionDiagnostics}
          subagentFrames={confirmationTraceState.subagentFrames}
          subagentMetaByRunId={message.subagentMetaByRunId}
        />
      )}
      {isAssistant &&
        !hasVisibleTraceActivity &&
        message.status === "streaming" && (
        <TraceChain
          frames={[]}
          status={message.status}
          messageId={message.id}
          bubbleOwnsLiveText={true}
          onToolConfirmationDecision={onToolConfirmationDecision}
          toolConfirmationUiStateById={toolConfirmationUiStateById}
          onClarifyResolve={onClarifyResolve}
          pendingContinuationRequest={pendingContinuationRequest}
          onContinuationDecision={onContinuationDecision}
        />
      )}

      {!(isAssistant && hasVisibleTraceActivity && message.status === "streaming") && (
        <div
          style={{
            display: "flex",
            flexDirection: isUser ? "row-reverse" : "row",
            alignItems: "flex-end",
            gap: 8,
            maxWidth: "85%",
          }}
        >
          {isAssistant && (
            <div
              style={{
                position: "relative",
                width: 28,
                height: 28,
                flexShrink: 0,
                alignSelf: "flex-end",
              }}
            >
              <div
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: "50%",
                  overflow: "hidden",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  background: isDark
                    ? "rgba(255,255,255,0.06)"
                    : "rgba(0,0,0,0.04)",
                  border: isDark
                    ? "1px solid rgba(255,255,255,0.10)"
                    : "1px solid rgba(0,0,0,0.08)",
                  color: isDark
                    ? "rgba(255,255,255,0.86)"
                    : "rgba(0,0,0,0.72)",
                  fontSize: 12,
                  fontWeight: 700,
                  fontFamily: theme?.font?.titleFontFamily || "NunitoSans, sans-serif",
                }}
              >
                {showImage ? (
                  <img
                    src={avatarSrc}
                    alt={`${characterName || "character"} avatar`}
                    onError={() => setImageBroken(true)}
                    style={{
                      width: "100%",
                      height: "100%",
                      objectFit: "cover",
                    }}
                  />
                ) : (
                  fallbackInitial
                )}
              </div>
              {AVAILABILITY_DOT_COLOR[characterAvailability] && (
                <div
                  style={{
                    position: "absolute",
                    bottom: -4,
                    right: -4,
                    width: 10,
                    height: 10,
                    borderRadius: "50%",
                    backgroundColor:
                      AVAILABILITY_DOT_COLOR[characterAvailability],
                    border: `2px solid ${isDark ? "rgb(30,30,30)" : "rgb(255,255,255)"}`,
                    boxSizing: "content-box",
                  }}
                />
              )}
            </div>
          )}

          {isAssistant && replySegmentMessages ? (
            /* #642: a burst reply arrives as a stack of short bubbles; only
               the last keeps the tail corner, as in a texting thread. */
            <div
              data-reply-segments={replySegmentMessages.length}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                gap: 4,
                minWidth: 0,
              }}
            >
              {replySegmentMessages.map((segmentMessage, index) => {
                const isLast = index === replySegmentMessages.length - 1;
                return (
                  <div
                    key={segmentMessage.id}
                    style={bubbleStyle(isLast ? "16px 16px 16px 4px" : 16)}
                  >
                    <AssistantMessageBody
                      message={segmentMessage}
                      isRawTextMode={false}
                      theme={theme}
                      hasTraceFrames={hasToolActivity}
                    />
                    {isLast && artifactSummary}
                  </div>
                );
              })}
            </div>
          ) : (
            <div
              style={bubbleStyle(
                isUser ? "16px 16px 4px 16px" : "16px 16px 16px 4px",
              )}
            >
              {isUser ? (
                <UserMessageBody
                  message={message}
                  isDark={isDark}
                  isEditing={isEditing}
                  userAttachments={userAttachments}
                  editTextareaRef={editTextareaRef}
                  editDraft={editDraft}
                  setEditDraft={setEditDraft}
                  handleEditKeyDown={handleEditKeyDown}
                  handleCancelEdit={handleCancelEdit}
                  handleSubmitEdit={handleSubmitEdit}
                  isSubmitDisabled={isSubmitDisabled}
                  disableActionButtons={disableActionButtons}
                  color={color}
                />
              ) : (
                <AssistantMessageBody
                  message={message}
                  isRawTextMode={isRawTextMode}
                  theme={theme}
                  hasTraceFrames={hasToolActivity}
                />
              )}
              {isAssistant && artifactSummary}
              {isUser && actionBar("start")}
            </div>
          )}

          {timestamp && (
            <span
              style={{
                fontSize: 10.5,
                flexShrink: 0,
                alignSelf: "flex-end",
                color: isDark
                  ? "rgba(255,255,255,0.30)"
                  : "rgba(0,0,0,0.28)",
                fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
                lineHeight: 1,
                paddingBottom: 2,
              }}
            >
              {timestamp}
            </span>
          )}
        </div>
      )}

      {isUser && resendPresentation?.phase && (
        <span
          role="status"
          aria-live="polite"
          style={{
            marginTop: 4,
            fontSize: 11,
            color: isDark ? "rgba(255,255,255,0.62)" : "rgba(0,0,0,0.56)",
          }}
        >
          {resendPresentation.phase}
        </span>
      )}

      {!isUser && actionBar("end")}
    </div>
  );
};

const areCharacterChatBubblePropsEqual = (previousProps, nextProps) =>
  previousProps.message === nextProps.message &&
  previousProps.characterName === nextProps.characterName &&
  previousProps.characterAvatar === nextProps.characterAvatar &&
  previousProps.characterAvailability === nextProps.characterAvailability &&
  previousProps.onDeleteMessage === nextProps.onDeleteMessage &&
  previousProps.onResendMessage === nextProps.onResendMessage &&
  previousProps.onEditMessage === nextProps.onEditMessage &&
  previousProps.onToolConfirmationDecision ===
    nextProps.onToolConfirmationDecision &&
  previousProps.toolConfirmationUiStateById ===
    nextProps.toolConfirmationUiStateById &&
  previousProps.onClarifyResolve === nextProps.onClarifyResolve &&
  previousProps.pendingToolConfirmationRequests ===
    nextProps.pendingToolConfirmationRequests &&
  previousProps.disableActionButtons === nextProps.disableActionButtons &&
  previousProps.traceFrames === nextProps.traceFrames &&
  previousProps.pendingContinuationRequest ===
    nextProps.pendingContinuationRequest &&
  previousProps.onContinuationDecision === nextProps.onContinuationDecision &&
  previousProps.resendPresentation === nextProps.resendPresentation;

export default memo(CharacterChatBubble, areCharacterChatBubblePropsEqual);

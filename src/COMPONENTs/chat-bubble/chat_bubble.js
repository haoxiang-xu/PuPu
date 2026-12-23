import { memo, useState, useContext } from "react";
import { ConfigContext } from "../../CONTAINERs/config/context";
import TraceChain from "./lazy_trace_chain";
import UserMessageBody from "./components/user_message_body";
import AssistantMessageBody from "./components/assistant_message_body";
import MessageActionBar from "./components/message_action_bar";
import { useEditableMessage } from "./hooks/use_editable_message";
import { useReplySegmentMessages } from "./hooks/use_reply_segments";
import { mergePendingConfirmationTraceState } from "./pending_confirmation_trace_frames";
import { userBubbleSurface } from "./user_bubble_style";
import ArtifactSummarySections from "./artifact-summary/artifact_summary_sections";
import { isMemoryV2TraceBundle } from "../../SERVICEs/runtime_events/memory_v2_trace_presenter";
import { selectRunBundleUsage } from "../../SERVICEs/run_bundle_v1";

const ChatBubble = ({
  message,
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
  onStopStream,
  resendPresentation = null,
  allowSessionApprovals = true,
}) => {
  const { theme, onThemeMode } = useContext(ConfigContext);
  const isDark = onThemeMode === "dark_mode";
  const [hovered, setHovered] = useState(false);
  const [assistantRenderMode, setAssistantRenderMode] = useState("markdown");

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

  // Only consider tool / reasoning activity as worthy of the full trace
  // chain UI.  Infrastructure frames like stream_started, final_message,
  // done etc. should NOT cause the trace chain to take over the bubble.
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
      f.type === "clarify_request" ||
      f.type === "provider_retry",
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
  /* The message's actions float over it on hover, as in a room (#484): at
     the top right of a reply, just left of the user's own bubble. */
  const actionBar = (side) => (
    <MessageActionBar
      showActionBar={showActionBar}
      hovered={hovered}
      side={side}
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
          onStopStream={onStopStream}
          allowSessionApprovals={allowSessionApprovals}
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
          onStopStream={onStopStream}
        />
      )}

      {/* Hide the assistant bubble body entirely when streaming with
          an active trace timeline (intermediate + streaming content shows
          in the timeline; the bubble only shows the final result). */}
      {!(isAssistant && hasVisibleTraceActivity && message.status === "streaming") && (
        <div
          /* #561: the send morph lands on this node; only a plain user
             bubble is a target. */
          data-send-morph-target={isUser && !isEditing ? "true" : undefined}
          style={{
            position: "relative",
            maxWidth: isUser ? "75%" : "100%",
            width: isUser && isEditing ? "100%" : undefined,
            padding: isUser ? (isEditing ? 0 : "10px 16px") : "0 2px",
            borderRadius: isUser ? (isEditing ? 0 : 16) : 0,
            ...(isUser && !isEditing ? userBubbleSurface(isDark) : {}),
            fontSize: 15,
            fontFamily: theme?.font?.paragraphFontFamily || "inherit",
            color: theme?.color || "#222",
            lineHeight: 1.55,
            letterSpacing: "-0.01em",
            wordBreak: "break-word",
          }}
        >
          {isUser ? (
            <UserMessageBody
              message={message}
              theme={theme}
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
          ) : replySegmentMessages ? (
            /* #642: a burst reply reads as separate short messages. */
            <div
              data-reply-segments={replySegmentMessages.length}
              style={{ display: "flex", flexDirection: "column", gap: 12 }}
            >
              {replySegmentMessages.map((segmentMessage) => (
                <AssistantMessageBody
                  key={segmentMessage.id}
                  message={segmentMessage}
                  isRawTextMode={false}
                  theme={theme}
                  hasTraceFrames={hasToolActivity}
                />
              ))}
            </div>
          ) : (
            <AssistantMessageBody
              message={message}
              isRawTextMode={isRawTextMode}
              theme={theme}
              hasTraceFrames={hasToolActivity}
            />
          )}
          {isUser && actionBar("start")}
        </div>
      )}
      {isAssistant &&
        !(isAssistant && hasVisibleTraceActivity && message.status === "streaming") &&
        (message?.runArtifactSummary || message?.artifactSummariesByTurnId) && (
        <ArtifactSummarySections
          runArtifactSummary={message.runArtifactSummary}
          artifactSummariesByTurnId={message.artifactSummariesByTurnId}
          isDark={isDark}
        />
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

const areChatBubblePropsEqual = (previousProps, nextProps) =>
  previousProps.message === nextProps.message &&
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
  previousProps.onStopStream === nextProps.onStopStream &&
  previousProps.resendPresentation === nextProps.resendPresentation &&
  previousProps.allowSessionApprovals === nextProps.allowSessionApprovals;

export default memo(ChatBubble, areChatBubblePropsEqual);

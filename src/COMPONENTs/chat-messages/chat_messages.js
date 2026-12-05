import { memo, useContext, useId, useMemo, useRef } from "react";
import ChatBubble from "../chat-bubble/chat_bubble";
import CharacterChatBubble from "../chat-bubble/character_chat_bubble";
import { ConfigContext } from "../../CONTAINERs/config/context";
import MessageMinimap, { MINIMAP_STACK_WIDTH } from "./components/message_minimap";
import { useMessageWindowScroll } from "./hooks/use_message_window_scroll";
import { StreamingMessageStoreContext } from "../chat-bubble/components/streaming_message_store_context";
import { useSendMorph } from "./send_morph/use_send_morph";

const EMPTY_CONFIRMATION_STATE = Object.freeze({});

const MESSAGE_COLUMN_WIDTH = 680;
/* 20px, or what keeps the column off the minimap when the host is too
   narrow for the centred column to clear it (percent: the host's width). */
const COLUMN_RIGHT_PADDING = `max(20px, calc(${MINIMAP_STACK_WIDTH + 8}px - max(0px, (100% - ${MESSAGE_COLUMN_WIDTH}px) / 2)))`;

const ChatMessages = ({
  chatId,
  messages = [],
  isStreaming = false,
  disableActionButtons = false,
  isCharacterChat = false,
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
  pendingContinuationRequest,
  onContinuationDecision,
  onStopStream,
  turnMutationPresentationByMessageId = {},
  streamingMessageStore,
  initialVisibleCount = 12,
  loadBatchSize = 6,
  topLoadThreshold = 80,
  bootVisibleCount = 3,
  bottomViewportInset = 0,
  maxMountedCount = 40,
  /* A host that cannot remember "Always allow" (the Builder's Test panel). */
  allowSessionApprovals = true,
}) => {
  const { onThemeMode } = useContext(ConfigContext);
  const isDark = onThemeMode === "dark_mode";
  const scrollHostId = useId();
  const safeBottomViewportInset =
    Number.isFinite(bottomViewportInset) && bottomViewportInset > 0
      ? bottomViewportInset
      : 0;

  const {
    messagesRef,
    bottomSentinelRef,
    messageNodeRefs,
    safeVisibleStart,
    visibleMessages,
    handleScroll,
    handlePointerInteraction,
    handleUserScrollIntent,
    handleWheel,
    notifyStreamingContentCommitted,
    handleBackToBottom,
    scrollToMessageIndex,
    scrollViewportByPage,
    isAtBottom,
  } = useMessageWindowScroll({
    chat_id: chatId,
    messages,
    is_streaming: isStreaming,
    initial_visible_count: initialVisibleCount,
    load_batch_size: loadBatchSize,
    top_load_threshold: topLoadThreshold,
    boot_visible_count: bootVisibleCount,
    bottom_viewport_inset: safeBottomViewportInset,
    max_mounted_count: maxMountedCount,
  });

  /* #561: the composer → bubble send morph glides this column with a
     transform; it never touches the scroll state above. */
  const columnRef = useRef(null);
  useSendMorph({
    chatId,
    messages,
    isAtBottom,
    messagesRef,
    columnRef,
  });

  // Provider value memo(2026-07 C 批性能):此前每次重渲染新建对象,所有订阅
  // StreamingMessageStoreContext 的 bubble 都被迫重渲染。依赖不变则引用稳定。
  const streamingStoreContextValue = useMemo(
    () => ({
      chatId,
      store: streamingMessageStore,
      notifyStreamingContentCommitted,
    }),
    [chatId, streamingMessageStore, notifyStreamingContentCommitted],
  );

  const confirmationStateByMessageId = useMemo(() => {
    const assistantMessageIds = new Set();
    const ownerMessageIdByConfirmationId = new Map();
    let fallbackOwnerMessageId = "";

    const rememberFrameOwners = (messageId, frames) => {
      if (!Array.isArray(frames)) {
        return;
      }
      frames.forEach((frame) => {
        const confirmationId =
          typeof frame?.payload?.confirmation_id === "string"
            ? frame.payload.confirmation_id.trim()
            : "";
        if (confirmationId && !ownerMessageIdByConfirmationId.has(confirmationId)) {
          ownerMessageIdByConfirmationId.set(confirmationId, messageId);
        }
      });
    };

    messages.forEach((message) => {
      const messageId =
        typeof message?.id === "string" ? message.id.trim() : "";
      if (!messageId || message?.role !== "assistant") {
        return;
      }
      assistantMessageIds.add(messageId);
      fallbackOwnerMessageId = messageId;
      rememberFrameOwners(messageId, message.traceFrames);
      const subagentFrames =
        message?.subagentFrames && typeof message.subagentFrames === "object"
          ? message.subagentFrames
          : {};
      Object.values(subagentFrames).forEach((frames) => {
        rememberFrameOwners(messageId, frames);
      });
    });

    const pendingByMessageId = {};
    Object.entries(pendingToolConfirmationRequests || {}).forEach(
      ([confirmationKey, request]) => {
        if (!request || typeof request !== "object") {
          return;
        }
        const confirmationId =
          typeof request.confirmationId === "string" &&
          request.confirmationId.trim()
            ? request.confirmationId.trim()
            : confirmationKey;
        const explicitOwnerMessageId =
          typeof request.ownerMessageId === "string" &&
          assistantMessageIds.has(request.ownerMessageId.trim())
            ? request.ownerMessageId.trim()
            : "";
        const ownerMessageId =
          explicitOwnerMessageId ||
          ownerMessageIdByConfirmationId.get(confirmationId) ||
          fallbackOwnerMessageId;
        if (!ownerMessageId) {
          return;
        }
        ownerMessageIdByConfirmationId.set(confirmationId, ownerMessageId);
        pendingByMessageId[ownerMessageId] = {
          ...(pendingByMessageId[ownerMessageId] || {}),
          [confirmationKey]: request,
        };
      },
    );

    const uiStateByMessageId = {};
    Object.entries(toolConfirmationUiStateById || {}).forEach(
      ([confirmationId, uiState]) => {
        const ownerMessageId =
          ownerMessageIdByConfirmationId.get(confirmationId) ||
          fallbackOwnerMessageId;
        if (!ownerMessageId) {
          return;
        }
        uiStateByMessageId[ownerMessageId] = {
          ...(uiStateByMessageId[ownerMessageId] || {}),
          [confirmationId]: uiState,
        };
      },
    );

    return { pendingByMessageId, uiStateByMessageId };
  }, [messages, pendingToolConfirmationRequests, toolConfirmationUiStateById]);

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        position: "relative",
        /* own stacking context: content z-indexes (e.g. the custom
           scrollbar overlay at 9999) must not escape and paint over
           the floating input, which sits at zIndex 5 beside us */
        isolation: "isolate",
      }}
    >
      <div
        id={scrollHostId}
        ref={messagesRef}
        className="chat-scroll-host"
        onScroll={handleScroll}
        onWheel={handleWheel}
        onTouchMove={handleUserScrollIntent}
        onPointerDown={handlePointerInteraction}
        style={{
          height: "100%",
          overflowY: "auto",
          padding:
            messages.length === 0
              ? "0"
              : `28px 0 ${64 + safeBottomViewportInset}px`,
          position: "relative",
          boxSizing: "border-box",
          scrollBehavior: "auto",
        }}
      >
        <div
          ref={columnRef}
          style={{
            width: "100%",
            minHeight: "100%",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 20,
          }}
        >
          <StreamingMessageStoreContext.Provider
            value={streamingStoreContextValue}
          >
            {visibleMessages.map((msg, index) => {
              const messageIndex = safeVisibleStart + index;
              const messagePendingToolConfirmationRequests =
                confirmationStateByMessageId.pendingByMessageId[msg.id] ||
                EMPTY_CONFIRMATION_STATE;
              const messageToolConfirmationUiStateById =
                confirmationStateByMessageId.uiStateByMessageId[msg.id] ||
                EMPTY_CONFIRMATION_STATE;
              return (
                <div
                  key={msg.id}
                  data-message-id={msg.id}
                  ref={(node) => {
                    if (node) {
                      messageNodeRefs.current.set(messageIndex, node);
                    } else {
                      messageNodeRefs.current.delete(messageIndex);
                    }
                  }}
                  style={{
                    width: "100%",
                    maxWidth: MESSAGE_COLUMN_WIDTH,
                    margin: "0 auto",
                    /* Wide hosts centre the column well clear of the minimap;
                       a narrow one (a side panel, a small window) would run
                       its right edge, timestamps included, under it. */
                    padding: `0 ${COLUMN_RIGHT_PADDING} 0 20px`,
                    boxSizing: "border-box",
                  }}
                >
                  {isCharacterChat ? (
                    <CharacterChatBubble
                      message={msg}
                      characterName={characterName}
                      characterAvatar={characterAvatar}
                      characterAvailability={characterAvailability}
                      onDeleteMessage={onDeleteMessage}
                      onResendMessage={onResendMessage}
                      onEditMessage={onEditMessage}
                      onToolConfirmationDecision={onToolConfirmationDecision}
                      toolConfirmationUiStateById={
                        messageToolConfirmationUiStateById
                      }
                      onClarifyResolve={onClarifyResolve}
                      pendingToolConfirmationRequests={
                        messagePendingToolConfirmationRequests
                      }
                      disableActionButtons={
                        isStreaming || disableActionButtons
                      }
                      traceFrames={msg.traceFrames}
                      pendingContinuationRequest={
                        messageIndex === messages.length - 1
                          ? pendingContinuationRequest
                          : undefined
                      }
                      onContinuationDecision={
                        messageIndex === messages.length - 1
                          ? onContinuationDecision
                          : undefined
                      }
                      resendPresentation={
                        turnMutationPresentationByMessageId[msg.id]
                      }
                    />
                  ) : (
                    <ChatBubble
                      message={msg}
                      allowSessionApprovals={allowSessionApprovals}
                      onStopStream={
                        messageIndex === messages.length - 1 &&
                        msg.status === "streaming"
                          ? onStopStream
                          : undefined
                      }
                      onDeleteMessage={onDeleteMessage}
                      onResendMessage={onResendMessage}
                      onEditMessage={onEditMessage}
                      onToolConfirmationDecision={onToolConfirmationDecision}
                      toolConfirmationUiStateById={
                        messageToolConfirmationUiStateById
                      }
                      onClarifyResolve={onClarifyResolve}
                      pendingToolConfirmationRequests={
                        messagePendingToolConfirmationRequests
                      }
                      disableActionButtons={
                        isStreaming || disableActionButtons
                      }
                      traceFrames={msg.traceFrames}
                      pendingContinuationRequest={
                        messageIndex === messages.length - 1
                          ? pendingContinuationRequest
                          : undefined
                      }
                      onContinuationDecision={
                        messageIndex === messages.length - 1
                          ? onContinuationDecision
                          : undefined
                      }
                      resendPresentation={
                        turnMutationPresentationByMessageId[msg.id]
                      }
                    />
                  )}
                </div>
              );
            })}
          </StreamingMessageStoreContext.Provider>
          <div ref={bottomSentinelRef} aria-hidden="true" style={{ height: 1 }} />
        </div>
      </div>

      <MessageMinimap
        scrollHostId={scrollHostId}
        messagesRef={messagesRef}
        messageNodeRefs={messageNodeRefs}
        messages={messages}
        safeVisibleStart={safeVisibleStart}
        scrollToMessageIndex={scrollToMessageIndex}
        scrollViewportByPage={scrollViewportByPage}
        onBackToBottom={handleBackToBottom}
        bottomViewportInset={safeBottomViewportInset}
        isDark={isDark}
        isStreaming={isStreaming}
      />
    </div>
  );
};

export default memo(ChatMessages);

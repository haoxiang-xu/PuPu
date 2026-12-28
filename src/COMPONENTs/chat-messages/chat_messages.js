import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import ChatBubble from "../chat-bubble/chat_bubble";
import CharacterChatBubble from "../chat-bubble/character_chat_bubble";
import { ConfigContext } from "../../CONTAINERs/config/context";
import { messageMarkColor } from "../../CONTAINERs/config/theme_highlight";
import MessageMinimap, { MINIMAP_STACK_WIDTH } from "./components/message_minimap";
import { useMessageWindowScroll } from "./hooks/use_message_window_scroll";
import { StreamingMessageStoreContext } from "../chat-bubble/components/streaming_message_store_context";
import { useSendMorph } from "./send_morph/use_send_morph";
import {
  clearMessageFocus,
  getMessageFocusRequest,
  markMessageNode,
  useMessageFocusRequest,
} from "../../SERVICEs/message_focus";
import {
  getChatOpenLanding,
  resolveChatOpenLanding,
  resolveChatOpenTarget,
  useChatOpenLanding,
} from "../../SERVICEs/chat_open_landing";
import {
  readChatReadingPosition,
  writeChatReadingPosition,
} from "../../SERVICEs/chat_reading_position";
import { TOP_LANDING_MARGIN } from "./message_viewport_geometry";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";

const EMPTY_CONFIRMATION_STATE = Object.freeze({});

const MESSAGE_COLUMN_WIDTH = 680;
/* A chat opened from a search result first settles where it opens (its
   last messages, then the idle expansion of the window); the landing waits
   that long so it is not undone. */
const FOCUS_SETTLE_MS = 320;
/* #597: an opening whose messages have not arrived by then is not landed
   later — a list that fills afterwards is a new message, not the opening. */
const OPEN_LANDING_STALE_MS = 2000;
const FOCUS_FLASH_FRAMES = 90;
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
  const { onThemeMode, theme } = useContext(ConfigContext);
  const isDark = onThemeMode === "dark_mode";
  const scrollHostId = useId();
  /* An opening lands where the reader left this chat, or on its first
     unread message, or at the bottom (resolveChatOpenTarget). A search
     result opening this chat lands on its own, below. */
  const resolveOpenTarget = useCallback((openChatId, list) => {
    const focus = getMessageFocusRequest();
    if (focus?.scope === "chat" && focus.chatId === openChatId) return null;
    const landing = getChatOpenLanding();
    const unread =
      landing &&
      landing.chatId === openChatId &&
      Date.now() - landing.at <= OPEN_LANDING_STALE_MS
        ? landing
        : null;
    return resolveChatOpenTarget(list, unread, readChatReadingPosition(openChatId), {
      topMargin: TOP_LANDING_MARGIN,
    }).target;
  }, []);
  const rememberReadingPosition = useCallback(
    ({ chatId: readChatId, messageId, offset, atBottom }) => {
      writeChatReadingPosition(readChatId, { messageId, offset, atBottom });
    },
    [],
  );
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
    resolve_open_target: resolveOpenTarget,
    on_reading_position: rememberReadingPosition,
  });

  /* #592: a search result opened this chat at one message. Once that
     message is in the list, bring it to the middle of the view and flash it
     once. */
  const focusRequest = useMessageFocusRequest();
  const reducedMotion = useReducedMotion();
  const chatOpenedAtRef = useRef({ chatId, at: Date.now() });
  if (chatOpenedAtRef.current.chatId !== chatId) {
    chatOpenedAtRef.current = { chatId, at: Date.now() };
  }
  /* The landing runs on timers of its own: a list that changes meanwhile
     (the chat loading, a stream) must not cancel it. */
  const focusLatestRef = useRef(null);
  focusLatestRef.current = { messages, scrollToMessageIndex, isDark, theme, reducedMotion };
  const focusHandledRef = useRef(0);
  const focusTimersRef = useRef({ timer: 0, frame: 0 });
  useEffect(() => {
    const timers = focusTimersRef.current;
    return () => {
      clearTimeout(timers.timer);
      cancelAnimationFrame(timers.frame);
    };
  }, []);
  useEffect(() => {
    const request = focusRequest;
    if (request?.scope !== "chat" || request.chatId !== chatId) return;
    if (request.nonce === focusHandledRef.current) return;
    const findIndex = (list) => list.findIndex((message) => message?.id === request.messageId);
    if (findIndex(messages) < 0) return; // not loaded yet: wait for the list
    focusHandledRef.current = request.nonce;
    const timers = focusTimersRef.current;
    clearTimeout(timers.timer);
    cancelAnimationFrame(timers.frame);
    const wait = Math.max(0, FOCUS_SETTLE_MS - (Date.now() - chatOpenedAtRef.current.at));
    timers.timer = setTimeout(() => {
      clearMessageFocus(request.nonce);
      const latest = focusLatestRef.current;
      const index = findIndex(latest.messages);
      if (index < 0) return;
      latest.scrollToMessageIndex(index, "auto", { align: "center" });
      if (latest.reducedMotion) return;
      let frames = 0;
      const flash = () => {
        const host = messagesRef.current;
        const node = host
          ? Array.from(host.querySelectorAll("[data-message-id]")).find(
              (el) => el.getAttribute("data-message-id") === request.messageId,
            )
          : null;
        if (node) {
          /* The minimap's landing line, not a wash (one jump look). */
          const role = latest.messages.find((m) => m?.id === request.messageId)?.role;
          markMessageNode(node, { color: messageMarkColor(latest.theme, latest.isDark), role });
        } else if ((frames += 1) < FOCUS_FLASH_FRAMES) {
          timers.frame = requestAnimationFrame(flash);
        }
      };
      timers.frame = requestAnimationFrame(flash);
    }, wait);
  }, [focusRequest, chatId, messages, messagesRef]);

  /* #597: what was unread when this chat opened stays marked on the
     minimap (its "Last read" line) until the reader scrolls below it. The
     opening itself lands in useMessageWindowScroll (resolveOpenTarget
     above): where the reader left the chat, or its first unread message,
     or the bottom. */
  const openLanding = useChatOpenLanding(chatId);
  const [unreadMark, setUnreadMark] = useState(null);
  const landingHandledRef = useRef(0);
  useEffect(() => {
    const landing = openLanding;
    if (!landing || landing.chatId !== chatId) return;
    if (landing.nonce === landingHandledRef.current) return;
    if (messages.length === 0) {
      if (Date.now() - landing.at > OPEN_LANDING_STALE_MS) {
        landingHandledRef.current = landing.nonce;
      }
      return; // not loaded yet: wait for the list
    }
    landingHandledRef.current = landing.nonce;
    if (Date.now() - landing.at > OPEN_LANDING_STALE_MS) return;
    const { unreadStartIndex } = resolveChatOpenLanding(messages, landing);
    setUnreadMark(
      unreadStartIndex >= 0
        ? {
            chatId,
            startId: messages[unreadStartIndex]?.id,
            endId: messages[messages.length - 1]?.id,
          }
        : null,
    );
  }, [openLanding, chatId, messages]);
  const unreadRange = useMemo(() => {
    if (!unreadMark || unreadMark.chatId !== chatId) return null;
    const start = messages.findIndex((message) => message?.id === unreadMark.startId);
    if (start < 0) return null;
    const end = messages.findIndex((message) => message?.id === unreadMark.endId);
    return { start, end: end >= start ? end : messages.length - 1 };
  }, [unreadMark, chatId, messages]);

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
        unreadStartIndex={unreadRange ? unreadRange.start : -1}
        unreadEndIndex={unreadRange ? unreadRange.end : -1}
      />
    </div>
  );
};

export default memo(ChatMessages);

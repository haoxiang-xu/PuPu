import { isPupuCliToolkit } from "../../COMPONENTs/chat-input/components/pupu_tool_capabilities";
import { legacy_chat_agent_id, legacy_chat_options } from '../../SERVICEs/legacy_chat_options';
import {
  SIDE_MENU_WIDTH,
  sideMenuWidthCss,
} from "../../SERVICEs/side_menu_width";
import ShadowSurface from "../../BUILTIN_COMPONENTs/material/shadow_surface";
import {
  cloneElement,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  NavigationContext,
  ThemeContext,
} from "../../CONTAINERs/config/context";
import ChatMessages from "../../COMPONENTs/chat-messages/chat_messages";
import ChatInput from "../../COMPONENTs/chat-input/chat_input";
import ConnectModelGuide, { ComposerGlow, shouldShowConnectGuide } from "./connect_model_guide";
import AppIcon from "../../COMPONENTs/app-icon/app_icon";
import {
  CONNECT_GUIDE_PREVIEW_EVENT,
  readConnectGuidePreview,
} from "../../COMPONENTs/settings/dev/storage";
import { CONTEXT_WINDOW_PRESETS } from "../../COMPONENTs/chat-input/constants";
import SecretCaptureModal from "./secret_capture_modal";
import ModelChipRow from "./model_chip_row";
import { buildCliModelChips, selectedModelChipId } from "./cli_model_chips";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import {
  readPinnedModelChips,
  togglePinnedModelChip,
} from "../../SERVICEs/model_chip_pins";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import {
  bootstrapChatsStore,
  claimChatDraft,
  getChatMessages,
  markChatStarted,
  refreshCharacterChatMetadata,
  releaseAllChatDraftClaims,
  releaseChatDraftClaim,
  replaceClaimedChatDraft,
  setChatAgentOrchestration,
  setChatGeneratedUnread,
  addChatUnreadReply,
  setChatMessages,
  setChatModel,
  setChatThreadId,
  updateChatDraft,
} from "../../SERVICEs/chat_storage";
import { api, EMPTY_MODEL_CATALOG, FrontendApiError } from "../../SERVICEs/api";
import {
  skeleton_agent_options,
  skeleton_selection_payload,
} from "../../SERVICEs/skeleton_chat_selection";
import { subscribeModelCatalogRefresh } from "../../SERVICEs/model_catalog_refresh";
import { subscribeSkeletonLibraryRefresh } from "../../SERVICEs/skeleton_library_refresh";
import {
  start as progressStart,
  stop as progressStop,
} from "../../SERVICEs/progress_bus";
import { resolveCustomModelCapabilities } from "../../SERVICEs/custom_provider_store";
import { providerSecretConfigured } from "../../SERVICEs/provider_secret_status";
import { LogoSVGs, UISVGs } from "../../BUILTIN_COMPONENTs/icon/icon_manifest.js";
import { useChatAttachments } from "./hooks/use_chat_attachments";
import { useChatSessionState } from "./hooks/use_chat_session_state";
import { useChatStream } from "./hooks/use_chat_stream";
import { useOpenboxOffline } from "./hooks/use_openbox_offline";
import { projectCliActivityMessages } from "./utils/cli_activity_projection";
import { dispatchOpenModelProviders } from "../../SERVICEs/open_model_providers";
import { CONTEXT_V2_SETTLEMENT_MESSAGES } from "./hooks/context_v2_settlement_messages";
import { consumeStreamFinalizedPersist } from "./hooks/stream_persist_dedupe";
import useSmoothResizeFrame from "./hooks/use_smooth_resize_frame";
import { usePluginSkillSync } from "./hooks/use_plugin_skill_sync";
import { createStreamingMessageStore } from "../../SERVICEs/streaming_message_store";
import { PUPU_PREFILL_COMPOSER } from "../../SERVICEs/composer_prefill";
import { selectLatestContextCompositionBundle } from "../../SERVICEs/context_composition_v1";
import {
  buildContextUsageView,
  selectActiveContextWindowTokens,
  selectContextWindowTokens,
  selectLatestContextUsage,
} from "../../SERVICEs/context_usage_v1";
import * as bootProgress from "../../SERVICEs/boot_progress";

const DEFAULT_DISCLAIMER =
  "AI can make mistakes, please double-check critical information.";
/* fallback viewport inset before the floating input is first measured */
const CHAT_BOTTOM_VIEWPORT_INSET = 160;
const MAX_ATTACHMENT_COUNT = 5;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const UNCHAIN_STATUS_POLL_INTERVAL_STARTING_MS = 1500;
const UNCHAIN_STATUS_POLL_INTERVAL_READY_MS = 15000;

const _OllamaSVG = LogoSVGs.ollama;
const _OpenAISVG = LogoSVGs.open_ai;
const _AnthropicSVG = LogoSVGs.Anthropic;
/* generic fallback glyph for custom / unknown providers */
const _CustomProviderSVG = UISVGs.server;

const PROVIDER_ICON = {
  ollama: _OllamaSVG,
  openai: _OpenAISVG,
  anthropic: _AnthropicSVG,
  gemini: LogoSVGs.gemini,
};

/**
 * Resolve the icon component for a provider chip. Built-in providers use their
 * brand logo; custom.* (and any unrecognized) provider falls back to a generic
 * glyph so the chip still renders (design §6.3).
 */
/* Providers whose chip badge is their official mark on a flat app icon. */
const CHIP_APP_ICON = {
  ollama: "ollama",
  openai: "openai",
  anthropic: "claude",
  gemini: "gemini",
};

const resolveProviderIcon = (provider) =>
  PROVIDER_ICON[provider] || _CustomProviderSVG;

/* The manifest's logo components ignore their props (some draw at 1em, some
   at the full container size), so a `style` passed to them is lost. Render
   the bare <svg> they return and size that element directly. */
const renderSizedProviderIcon = (IconComp, size) => {
  const svg = IconComp({});
  const sizing = { width: size, height: size, display: "block", flexShrink: 0 };
  return isValidElement(svg) ? (
    cloneElement(svg, { width: size, height: size, style: { ...svg.props.style, ...sizing } })
  ) : (
    <IconComp style={sizing} />
  );
};

const isSameUnchainStatus = (current, next) =>
  current?.status === next?.status &&
  current?.ready === next?.ready &&
  current?.url === next?.url &&
  current?.reason === next?.reason;

const readConfiguredBuiltInProviders = () => ({
  hasOpenAI: providerSecretConfigured("openai"),
  hasAnthropic: providerSecretConfigured("anthropic"),
  hasGemini: providerSecretConfigured("gemini"),
});

/* Rise-in wrapper that DROPS its animation once finished. The lingering
   transform of `fill: both` turns a static wrapper into a stacking context,
   and a stacking context on a NON-positioned element paints in the in-flow
   background stage — underneath later inline text. With the animation left
   on, the whole input subtree (incl. the floating attach panel, its z-index
   notwithstanding) painted BELOW the greeting's glyphs, so the panel could
   neither cover nor backdrop-blur them. Clearing the animation at its
   resting frame restores normal paint order. */
const RiseIn = ({ delay, style, children }) => {
  const [settled, setSettled] = useState(false);
  return (
    <div
      onAnimationEnd={(e) => {
        /* animationend bubbles — only settle on our own rise */
        if (e.target === e.currentTarget) setSettled(true);
      }}
      style={{
        ...(settled
          ? {}
          : {
              animation: "heroRise 0.5s cubic-bezier(0.22,1,0.36,1) both",
              animationDelay: delay,
            }),
        ...style,
      }}
    >
      {children}
    </div>
  );
};

/* The New Chat headline (#625): one still line in the Rooms guide's
   gradient, in the manner of the Apple-style guides (#621, #622). It
   replaced a typewriter that cycled through phrases. */
const HERO_GRADIENT = {
  light: "linear-gradient(90deg, #007aff, #8e4bd6 55%, #e8743b)",
  dark: "linear-gradient(90deg, #5eb0ff, #b98cff 55%, #ff9f6b)",
};

const HeroHeadline = ({ isDark }) => {
  const { t } = useTranslation();
  /* Once the rise animation ends we DROP it. A lingering animation/transform
     keeps this element on its own compositing layer, and a composited sibling
     is invisible to the attach panel's backdrop-filter — so the frosted panel
     can't blur the greeting while it's still "animating". Removing the
     animation (already at its resting frame) lets the greeting rejoin the
     normal backdrop, and the blur works. */
  const [heroSettled, setHeroSettled] = useState(false);

  useEffect(() => {
    const styleId = "pupu-hero-keyframes";
    if (!document.getElementById(styleId)) {
      const el = document.createElement("style");
      el.id = styleId;
      el.textContent =
        "@keyframes heroRise{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:translateY(0)}}";
      document.head.appendChild(el);
    }
  }, []);

  return (
    <div
      data-testid="new-chat-headline"
      onAnimationEnd={() => setHeroSettled(true)}
      style={{
        animation: heroSettled
          ? "none"
          : "heroRise 0.5s cubic-bezier(0.22,1,0.36,1) both",
        animationDelay: heroSettled ? undefined : "55ms",
        position: "relative",
        fontSize: 32,
        fontWeight: 700,
        letterSpacing: "-0.022em",
        lineHeight: 1.2,
        marginBottom: 28,
        textAlign: "center",
        fontFamily: "var(--pupu-title-font-family)",
        backgroundImage: HERO_GRADIENT[isDark ? "dark" : "light"],
        WebkitBackgroundClip: "text",
        backgroundClip: "text",
        color: "transparent",
      }}
    >
      {t("chat.hero_title")}
    </div>
  );
};

const ChatInterface = () => {
  const { t } = useTranslation();
  const [pinnedModelChips, setPinnedModelChips] = useState(readPinnedModelChips);
  const onTogglePinnedModelChip = useCallback((modelId) => {
    setPinnedModelChips(togglePinnedModelChip(modelId));
  }, []);
  const { theme, onThemeMode } = useContext(ThemeContext) || {};
  const {
    onFragment,
    sideMenuWidth = SIDE_MENU_WIDTH.DEFAULT,
    sideMenuResizing = false,
  } = useContext(NavigationContext) || {};

  const [bootstrapped] = useState(() => {
    const result = bootstrapChatsStore();
    /* Chat store hydration completing is the boot gate's second milestone
       (S2, 55% -> 80%); this runs synchronously in the initializer, right
       as hydration finishes. */
    bootProgress.set(80);
    return result;
  });
  const initialChat = bootstrapped.activeChat;
  const [draftAttachments, setDraftAttachments] = useState(
    () => initialChat.draft?.attachments || [],
  );
  const [streamError, setStreamError] = useState("");
  const [unchainStatus, setUnchainStatus] = useState({
    status: "starting",
    ready: false,
    url: null,
    reason: "",
  });
  const [modelCatalog, setModelCatalog] = useState(() => EMPTY_MODEL_CATALOG);
  /* A catalog that was never read is not an empty one: the no-model guide
     waits for the first answer (#622). */
  const [modelCatalogRead, setModelCatalogRead] = useState(false);
  /* Settings > Developer can show the connect guide without disconnecting
     anything (#622); development builds only. */
  const [connectGuidePreview, setConnectGuidePreview] = useState(readConnectGuidePreview);
  useEffect(() => {
    const onPreview = () => setConnectGuidePreview(readConnectGuidePreview());
    window.addEventListener(CONNECT_GUIDE_PREVIEW_EVENT, onPreview);
    return () => window.removeEventListener(CONNECT_GUIDE_PREVIEW_EVENT, onPreview);
  }, []);
  const [recipeOptions, setRecipeOptions] = useState([]);
  /* The stored Skeleton Agents this chat may run, as [{id, name}]. Read from
     the store, so what the list offers is what is SAVED — a draft open in the
     Builder is not an Agent anyone can run until it is saved. */
  const [skeletonAgentOptions, setSkeletonAgentOptions] = useState([]);
  const [configuredProviders, setConfiguredProviders] = useState(
    readConfiguredBuiltInProviders,
  );

  const activeStreamsRef = useRef(new Map());
  const messagePersistTimerRef = useRef(null);
  const streamingMessageStoreRef = useRef(null);
  if (!streamingMessageStoreRef.current) {
    streamingMessageStoreRef.current = createStreamingMessageStore();
  }
  const commitUnchainStatus = useCallback((nextStatus) => {
    setUnchainStatus((currentStatus) =>
      isSameUnchainStatus(currentStatus, nextStatus)
        ? currentStatus
        : nextStatus,
    );
  }, []);

  const storageApi = useMemo(
    () => ({
      getChatMessages,
      claimChatDraft,
      markChatStarted,
      releaseAllChatDraftClaims,
      setChatAgentOrchestration,
      setChatGeneratedUnread,
      addChatUnreadReply,
      setChatMessages,
      setChatModel,
      setChatThreadId,
      releaseChatDraftClaim,
      replaceClaimedChatDraft,
      updateChatDraft,
    }),
    [],
  );

  const session = useChatSessionState({
    bootstrapped,
    draftAttachments,
    setDraftAttachments,
    activeStreamsRef,
    setStreamError,
  });
  const activeChatIdRef = session.activeChatIdRef;
  const modelIdRef = session.modelIdRef;
  const setInputValue = session.setComposerInputValue;
  const setSelectedModelId = session.setSelectedModelId;
  const setSelectedToolkits = session.setSelectedToolkits;
  const setSelectedWorkspaceIds = session.setSelectedWorkspaceIds;

  /* Boot gate S3: chat page's first effect firing is "chat first-screen
     rendered" — the readiness threshold the hero-boot-overlay design pins
     the Enter gate to. One-time and idempotent (bootProgress.signalReady()
     no-ops on repeat calls). It satisfies ONE of the boot gates and dismisses
     nothing: the overlay stays up until the local backend is ready too, and
     then the user drives the actual transition into chat. */
  useEffect(() => {
    bootProgress.signalReady();
  }, []);

  /* "Try in chat" from the Plugins app-store modal (plugin_detail_page.js):
     the modal has no shared component tree with this page, so it prefills
     the composer over a plain window event (src/SERVICEs/composer_prefill.js)
     rather than a new context provider. Mounted once — session.setInputValue
     is a stable useState setter and always targets whichever chat is
     currently active. */
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const handlePrefill = (event) => {
      const text = typeof event?.detail?.text === "string" ? event.detail.text : "";
      if (!text) return;
      setInputValue(text);
    };
    window.addEventListener(PUPU_PREFILL_COMPOSER, handlePrefill);
    return () => window.removeEventListener(PUPU_PREFILL_COMPOSER, handlePrefill);
  }, [setInputValue]);

  const hasSelectedModel = useMemo(() => {
    if (session.isCharacterChat) {
      return true;
    }

    const selectedModelId =
      typeof session.selectedModelId === "string"
        ? session.selectedModelId.trim()
        : "";
    return Boolean(selectedModelId && selectedModelId !== "unchain-unset");
  }, [session.isCharacterChat, session.selectedModelId]);

  /* A chat that runs a stored Agent brings its own model.
     The resource's Kernel profile decides provider, model and context window
     on the server (`skeleton_production_chat` reads them out of the saved
     document), and the composer's pill cannot override it — so requiring a
     pill model before this chat may send asks the user to choose something
     that will not be used, and blocks a correctly configured Agent outright.
     Built from `skeleton_selection_payload`, the same function that builds
     the wire object, so the requirement is lifted exactly when a selection
     actually goes out — the door and the request cannot disagree.
     Nothing else is relaxed: readiness, the durable-interaction and
     turn-mutation holds, the secret gate and the attachment rules all still
     apply, and an Agent that cannot run is refused by the server's own
     admission rather than waved through here. */
  const runsStoredSkeletonAgent = useMemo(
    () =>
      !session.isCharacterChat &&
      Boolean(skeleton_selection_payload(legacy_chat_agent_id(skeletonAgentOptions,
        session.selectedRecipeName, session.selectedSkeletonAgentId))),
    [session.isCharacterChat, session.selectedSkeletonAgentId, session.selectedRecipeName, skeletonAgentOptions],
  );

  const activeModelCapabilities = useMemo(() => {
    const fallbackCapabilities =
      modelCatalog?.activeCapabilities || EMPTY_MODEL_CATALOG.activeCapabilities;
    const selectedModel =
      typeof session.selectedModelId === "string" && session.selectedModelId.trim()
        ? session.selectedModelId.trim()
        : null;

    // 1) Catalog hit (built-in models AND custom.* models merged into the
    //    catalog via mergeCustomProvidersIntoCatalog).
    if (
      selectedModel &&
      modelCatalog?.modelCapabilities &&
      typeof modelCatalog.modelCapabilities === "object" &&
      modelCatalog.modelCapabilities[selectedModel]
    ) {
      return modelCatalog.modelCapabilities[selectedModel];
    }

    // 2) Custom-capabilities hit — resolve directly from the definition store
    //    so tool/attachment gating is correct even before the catalog has
    //    refreshed after a custom provider change (design §6.4).
    if (selectedModel) {
      const customCapabilities = resolveCustomModelCapabilities(selectedModel);
      if (customCapabilities) {
        return customCapabilities;
      }
    }

    // 3) Default.
    return fallbackCapabilities;
  }, [modelCatalog, session.selectedModelId]);

  const activeInputModalities = useMemo(() => {
    const rawModalities = Array.isArray(activeModelCapabilities?.input_modalities)
      ? activeModelCapabilities.input_modalities
      : [];
    return new Set(
      rawModalities
        .map((item) =>
          typeof item === "string" ? item.trim().toLowerCase() : "",
        )
        .filter(Boolean),
    );
  }, [activeModelCapabilities]);

  const supportsImageAttachments = activeInputModalities.has("image");
  const supportsPdfAttachments = activeInputModalities.has("pdf");
  const modelSupportsAttachments =
    supportsImageAttachments || supportsPdfAttachments;
  const modelSupportsTools = activeModelCapabilities?.supports_tools !== false;
  const cliAttachmentCandidate = /^openbox:(codex|claude)$/.test(session.selectedModelId || "");
  const attachmentsEnabled = hasSelectedModel && (modelSupportsAttachments || cliAttachmentCandidate);
  const attachmentsDisabledReason = !hasSelectedModel
    ? "Select a model to enable attachments."
    : modelSupportsAttachments || cliAttachmentCandidate
      ? ""
      : "Current model does not support image or file inputs.";

  usePluginSkillSync(unchainStatus.ready);

  const effectiveSelectedToolkits = useMemo(
    () => (modelSupportsTools ? session.selectedToolkits : []),
    [modelSupportsTools, session.selectedToolkits],
  );
  const effectiveSelectedWorkspaceIds = useMemo(
    () => (modelSupportsTools ? session.selectedWorkspaceIds : []),
    [modelSupportsTools, session.selectedWorkspaceIds],
  );
  const handleToolkitsChange = useCallback(
    (nextToolkits) => {
      if (modelSupportsTools) {
        setSelectedToolkits(nextToolkits);
      }
    },
    [modelSupportsTools, setSelectedToolkits],
  );
  const handleWorkspaceIdsChange = useCallback(
    (nextWorkspaceIds) => {
      if (modelSupportsTools) {
        setSelectedWorkspaceIds(nextWorkspaceIds);
      }
    },
    [modelSupportsTools, setSelectedWorkspaceIds],
  );

  const attachments = useChatAttachments({
    chatId: session.activeChatId,
    initialDraftAttachments: initialChat.draft?.attachments || [],
    draftAttachments,
    setDraftAttachments: session.setComposerDraftAttachments,
    attachmentsEnabled,
    attachmentsDisabledReason,
    supportsImageAttachments,
    supportsPdfAttachments,
    allowCliAttachments: cliAttachmentCandidate,
    setStreamError,
    maxAttachmentBytes: MAX_ATTACHMENT_BYTES,
    maxAttachmentCount: MAX_ATTACHMENT_COUNT,
  });

  const stream = useChatStream({
    chatId: session.activeChatId,
    messages: session.messages,
    setMessages: session.setMessages,
    inputValue: session.inputValue,
    setInputValue: session.setInputValue,
    composerRevisionByChatIdRef: session.composerRevisionByChatIdRef,
    draftAttachments,
    setDraftAttachments,
    selectedModelId: session.selectedModelId,
    selectedReasoningEffort: session.selectedReasoningEffort,
    selectedContextWindow: session.selectedContextWindow,
    agentOrchestration: session.agentOrchestration,
    selectedToolkits: effectiveSelectedToolkits,
    selectedWorkspaceIds: effectiveSelectedWorkspaceIds,
    selectedRecipeName: session.selectedRecipeName,
    // Per-send projection only: library refresh does not rewrite the stored
    // chat choice. The outgoing request carries the canonical resource id;
    // resumed execution is admitted from its retained launch.
    selectedSkeletonAgentId: legacy_chat_agent_id(skeletonAgentOptions,
      session.selectedRecipeName, session.selectedSkeletonAgentId),
    chatKind: session.activeChatKind,
    characterId: session.activeCharacterId,
    threadIdRef: session.threadIdRef,
    systemPromptOverrides: session.systemPromptOverridesRef.current,
    attachmentApi: attachments,
    storageApi,
    streamError,
    setStreamError,
    attachmentsEnabled,
    attachmentsDisabledReason,
    activeChatIdRef: session.activeChatIdRef,
    messagesRef: session.messagesRef,
    modelIdRef: session.modelIdRef,
    setSelectedModelId: session.setSelectedModelId,
    setAgentOrchestration: session.setAgentOrchestration,
    activeStreamsRef,
    streamingMessageStore: streamingMessageStoreRef.current,
    t,
  });
  const offline = useOpenboxOffline({
    chatId: session.activeChatId, input: session.inputValue,
    setInput: session.setComposerInputValue, setMessages: session.setMessages,
    setChatMessages, markChatStarted, ready: unchainStatus.ready, selectedModelId: session.selectedModelId, selectedToolkits: session.selectedToolkits, selectedWorkspaceIds: session.selectedWorkspaceIds,
    draftAttachments, setDraftAttachments: session.setComposerDraftAttachments, attachmentApi: attachments,
    gateOutgoingText: stream.gateOutgoingText,
  });
  const {
    cancelRunForTest: streamCancelRunForTest,
    getRunForTest: streamGetRunForTest,
    sendForTest: streamSendForTest,
    isStreaming: streamIsStreaming,
  } = stream;

  useEffect(() => {
    const currentChatId = session.activeChatId;
    if (!currentChatId) {
      return;
    }

    if (messagePersistTimerRef.current) {
      clearTimeout(messagePersistTimerRef.current);
      messagePersistTimerRef.current = null;
    }

    // T4(B 批性能):流式 lull-persist 节奏 250ms → 2000ms(对齐 background
    // persister)。每次落盘是整库写(实测 48–68ms 长任务),250ms 会在每个 token
    // 间歇反复触发;2s 窗口内的崩溃丢失量与后台会话一致,done 边沿仍由
    // finalizeStreamPersist 同步兜底(见 use_chat_stream onDone)。
    const delay = streamIsStreaming ? 2000 : 0;
    messagePersistTimerRef.current = setTimeout(() => {
      messagePersistTimerRef.current = null;
      const messagesToPersist = streamIsStreaming
        ? streamingMessageStoreRef.current.materializeMessages({
            chatId: currentChatId,
            messages: session.messages,
          })
        : session.messages;
      const activeStreamMessages =
        activeStreamsRef.current.get(currentChatId)?.messages;
      if (
        !streamIsStreaming &&
        Array.isArray(activeStreamMessages) &&
        activeStreamMessages !== session.messages
      ) {
        return;
      }
      // T3(B 批性能):done 边沿 finalizeStreamPersist 已同步写过同一数组引用
      // (flushSync → setMessages 传递的就是 finalize 那份),这里跳过重复的整库写
      // (实测 ~47ms 长任务)。引用不匹配(subagent 链路/后续真实变更)照常落盘。
      if (consumeStreamFinalizedPersist(currentChatId, messagesToPersist)) {
        return;
      }
      storageApi.setChatMessages(currentChatId, messagesToPersist, {
        source: "chat-page",
      });
    }, delay);

    return () => {
      if (messagePersistTimerRef.current) {
        clearTimeout(messagePersistTimerRef.current);
        messagePersistTimerRef.current = null;
      }
    };
  }, [session.activeChatId, session.messages, storageApi, streamIsStreaming]);

  useEffect(() => {
    if (typeof window === "undefined" || !window.__pupuTestBridge) {
      return undefined;
    }
    const offSendMessage = window.__pupuTestBridge.register(
      "sendMessage",
      (payload = {}) =>
        streamSendForTest({ ...payload, wait_for_completion: true }),
    );
    const offStartRun = window.__pupuTestBridge.register(
      "startChatRun",
      (payload = {}) =>
        streamSendForTest({ ...payload, wait_for_completion: false }),
    );
    const offGetRun = window.__pupuTestBridge.register(
      "getChatRun",
      streamGetRunForTest,
    );
    const offCancelRun = window.__pupuTestBridge.register(
      "cancelChatRun",
      streamCancelRunForTest,
    );
    const offCancelMessage = window.__pupuTestBridge.register(
      "cancelMessage",
      async (payload = {}) => {
        try {
          const result = await streamCancelRunForTest(payload);
          return { ...result, was_streaming: true };
        } catch (error) {
          if (!payload?.attempt_id && error?.code === "run_not_active") {
            return { ok: true, was_streaming: false };
          }
          throw error;
        }
      },
    );
    return () => {
      offSendMessage && offSendMessage();
      offStartRun && offStartRun();
      offGetRun && offGetRun();
      offCancelRun && offCancelRun();
      offCancelMessage && offCancelMessage();
    };
  }, [streamCancelRunForTest, streamGetRunForTest, streamSendForTest]);

  const refreshUnchainStatus = useCallback(async () => {
    try {
      const status = await api.unchain.getStatus();
      commitUnchainStatus({
        status: status?.status || "unknown",
        ready: Boolean(status?.ready),
        url: status?.url || null,
        reason: status?.reason || "",
      });
    } catch (error) {
      if (
        error instanceof FrontendApiError &&
        error.code === "bridge_unavailable"
      ) {
        const hasElectronUserAgent =
          typeof navigator !== "undefined" &&
          typeof navigator.userAgent === "string" &&
          navigator.userAgent.includes("Electron");
        const runtimeHint = hasElectronUserAgent
          ? "Electron detected, but preload failed to expose unchainAPI. Check Electron main/preload console logs."
          : "Web mode detected. Run the app with Electron (`npm start` or `npm run start:electron`).";
        commitUnchainStatus({
          status: "unavailable",
          ready: false,
          url: null,
          reason: runtimeHint,
        });
        return;
      }

      commitUnchainStatus({
        status: "error",
        ready: false,
        url: null,
        reason: "Failed to query Unchain status",
      });
    }
  }, [commitUnchainStatus]);

  const unchainStatusPollInterval = unchainStatus.ready
    ? UNCHAIN_STATUS_POLL_INTERVAL_READY_MS
    : UNCHAIN_STATUS_POLL_INTERVAL_STARTING_MS;

  const refreshModelCatalog = useCallback(async () => {
    const progressId = `model_catalog_refresh_${Date.now()}`;
    progressStart(progressId, "model_catalog_refresh");
    try {
      const normalized = await api.unchain.getModelCatalog();
      setModelCatalog(normalized);
      setModelCatalogRead(true);

      if (
        !session.isCharacterChat &&
        (modelIdRef.current === "unchain-unset" || !modelIdRef.current) &&
        normalized.activeModel
      ) {
        const currentChatId = activeChatIdRef.current;
        modelIdRef.current = normalized.activeModel;
        setSelectedModelId(normalized.activeModel);
        if (currentChatId) {
          storageApi.setChatModel(
            currentChatId,
            { id: normalized.activeModel },
            { source: "chat-page" },
          );
        }
      }
    } catch (_error) {
      // ignore transient catalog fetch failures
    } finally {
      progressStop(progressId);
    }
  }, [
    activeChatIdRef,
    modelIdRef,
    session.isCharacterChat,
    setSelectedModelId,
    storageApi,
  ]);

  /* Re-reading the saved Skeleton library.
     Called when the runtime becomes ready, and again whenever something says
     the library may have changed — a save in the Builder, or this chat's own
     Agent selector being opened. Two rules it has to keep:
     - a late answer must not win. Two reads can be in flight (a save and an
       opening selector a moment apart), and the older one may answer second;
       applying it would put the library from before the save back on screen.
     - a read that did not happen is not an empty library. A failed read
       leaves the row offering what it already had: "no Agents exist" is a
       statement about the store, and it must not be how an unread answer
       looks. (`api.unchain.listSkeletonResources` already turns an answer
       that is not a listing into an empty one, so that one case arrives here
       indistinguishable from an empty store; the array check below is this
       consumer's own, not a trust in that transport.)
     Either way the chat keeps the id it holds: a selection is never dropped
     because a listing could not be read, and the row says "not available any
     more" on its own. */
  const skeletonLibraryRequestRef = useRef(0);
  const skeletonLibraryAppliedRef = useRef(0);
  const refreshSkeletonAgentOptions = useCallback(async () => {
    const requestId = skeletonLibraryRequestRef.current + 1;
    skeletonLibraryRequestRef.current = requestId;
    let resources = null;
    try {
      /* Archived records are not asked for at all; `skeleton_agent_options`
         then keeps only what declares itself an Agent, so a Workflow is never
         offered as one. */
      const answer = await api.unchain.listSkeletonResources(false);
      resources = answer ? answer.resources : null;
      // Both catalogs belong to this request. Never publish a partial cutover.
      if (typeof api.unchain.getLegacyChatCatalog === "function") {
        const [catalog, legacy] = await Promise.all([
          api.unchain.getLegacyChatCatalog(), api.unchain.listRecipes(),
        ]);
        const options = legacy_chat_options(resources, legacy.recipes, catalog);
        if (requestId !== skeletonLibraryRequestRef.current) return;
        skeletonLibraryAppliedRef.current = requestId;
        setSkeletonAgentOptions(options.agents);
        setRecipeOptions(options.recipes);
        return;
      }
    } catch (_exc) {
      return;
    }
    if (!Array.isArray(resources)) {
      return;
    }
    if (requestId !== skeletonLibraryRequestRef.current) {
      return;
    }
    skeletonLibraryAppliedRef.current = requestId;
    setSkeletonAgentOptions(skeleton_agent_options(resources));
  }, []);

  useEffect(
    () =>
      subscribeSkeletonLibraryRefresh(() => {
        void refreshSkeletonAgentOptions();
      }),
    [refreshSkeletonAgentOptions],
  );

  useEffect(() => {
    refreshUnchainStatus();

    const timer = setInterval(() => {
      refreshUnchainStatus();
    }, unchainStatusPollInterval);

    return () => {
      clearInterval(timer);
    };
  }, [refreshUnchainStatus, unchainStatusPollInterval]);

  useEffect(() => {
    if (!unchainStatus.ready) {
      return undefined;
    }

    refreshModelCatalog();
    let cancelled = false;
    const refreshPersistedCharacterAvatars = async () => {
      try {
        const response = await api.unchain.listCharacters();
        if (cancelled) {
          return;
        }
        refreshCharacterChatMetadata(response?.characters || [], {
          source: "character-avatar-refresh",
        });
      } catch (_error) {
        // ignore transient character catalog failures
      }
    };

    refreshPersistedCharacterAvatars();

    const refreshRecipeOptions = async () => {
      try {
        const { recipes } = await api.unchain.listRecipes();
        if (cancelled) return;
        const options = (recipes || []).map((r) => ({
          label: r.name,
          value: r.name,
        }));
        if (typeof api.unchain.getLegacyChatCatalog !== "function") setRecipeOptions(options);
      } catch (_exc) {
        // ignore; recipes are optional
      }
    };
    refreshRecipeOptions();

    void refreshSkeletonAgentOptions();

    const unsubscribeModelCatalogRefresh = subscribeModelCatalogRefresh(() => {
      refreshModelCatalog();
      setConfiguredProviders(readConfiguredBuiltInProviders());
    });

    return () => {
      cancelled = true;
      unsubscribeModelCatalogRefresh();
    };
  }, [unchainStatus.ready, refreshModelCatalog, refreshSkeletonAgentOptions]);

  /* Memory V2 P0 secret gate: while the user is deciding what to do with a
     detected credential, the whole composer surface is frozen. Changing the
     model, the toolkits or the attachments mid-decision would change what the
     approved message is actually sent with. */
  const isModelSelectionDisabled =
    offline.running ||
    offline.uncertain ||
    stream.isStreaming ||
    session.isCharacterChat ||
    stream.isSecretCapturePending ||
    stream.isDurableInteractionBlocked ||
    stream.isTurnMutationBlocked;

  const onSelectModel = useCallback(
    (modelId) => {
      if (
        stream.isDurableInteractionBlocked ||
        stream.isTurnMutationBlocked
      ) {
        return;
      }
      if (modelId.startsWith("cli-setup:")) {
        const engine = modelId.slice("cli-setup:".length);
        if (['codex','claude'].includes(engine)) dispatchOpenModelProviders('builder-cli:' + engine);
        return;
      }
      if (modelId.startsWith("openbox-model:")) {
        const match = /^openbox-model:(codex|claude):(.+)$/.exec(modelId);
        if (!match) return;
        const engineId = `openbox:${match[1]}`;
        if (session.messages.length && session.selectedModelId !== engineId) return;
        offline.selectNativeModel(match[1], decodeURIComponent(match[2]));
        if (session.selectedModelId !== engineId) session.handleSelectModel(engineId, stream.isStreaming);
        return;
      }
      if (session.messages.length && (session.selectedModelId?.startsWith("openbox:") || modelId.startsWith("openbox:")) && modelId !== session.selectedModelId) return;
      if (modelId.startsWith("openbox:")) offline.setNativeModel("");
      session.handleSelectModel(modelId, stream.isStreaming);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      session.handleSelectModel,
      stream.isDurableInteractionBlocked,
      stream.isTurnMutationBlocked,
      stream.isStreaming, session.messages.length, session.selectedModelId, offline.setNativeModel, offline.selectNativeModel,
    ],
  );

  /* Effort levels the selected model actually declares — absent list hides
     the selector entirely (provider default applies). */
  const reasoningEffortOptions = useMemo(() => {
    const efforts = activeModelCapabilities?.reasoning_efforts;
    return Array.isArray(efforts) ? efforts : [];
  }, [activeModelCapabilities]);

  /* The level the model runs at when the request carries no effort field.
     Preferred source is the capability declaration; where a model declares
     levels but no default, "medium" is the provider convention and otherwise
     the middle of the declared ladder is the honest guess. This value is
     DISPLAYED ONLY — it never enters the payload (see EffortPillRow). */
  const defaultReasoningEffort = useMemo(() => {
    const declared = activeModelCapabilities?.default_reasoning_effort;
    if (
      typeof declared === "string" &&
      reasoningEffortOptions.includes(declared)
    ) {
      return declared;
    }
    if (reasoningEffortOptions.length === 0) return null;
    if (reasoningEffortOptions.includes("medium")) return "medium";
    return reasoningEffortOptions[
      Math.floor((reasoningEffortOptions.length - 1) / 2)
    ];
  }, [activeModelCapabilities, reasoningEffortOptions]);

  const { selectedReasoningEffort, handleSelectReasoningEffort } = session;
  useEffect(() => {
    const selected = selectedReasoningEffort;
    if (
      !offline.enabled && selected &&
      reasoningEffortOptions.length > 0 &&
      !reasoningEffortOptions.includes(selected)
    ) {
      handleSelectReasoningEffort(defaultReasoningEffort);
    }
  }, [
    selectedReasoningEffort,
    handleSelectReasoningEffort,
    offline.enabled,
    reasoningEffortOptions,
    defaultReasoningEffort,
  ]);

  const onSelectReasoningEffort = useCallback(
    (level) => {
      if (
        stream.isDurableInteractionBlocked ||
        stream.isTurnMutationBlocked ||
        (offline.enabled && (offline.running || offline.effortLoading))
      ) {
        return;
      }
      if (offline.enabled) offline.selectReasoningEffort(level);
      else session.handleSelectReasoningEffort(level);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      session.handleSelectReasoningEffort,
      offline.enabled, offline.selectReasoningEffort, offline.running, offline.effortLoading,
      stream.isDurableInteractionBlocked,
      stream.isTurnMutationBlocked,
    ],
  );

  /* Context window (#227): the picker renders only for a model that declares
     a default window (built-in Ollama), mirroring how effort renders only for
     a model that declares levels. The declared maximum, when the catalog has
     one, makes the notches past it unreachable. */
  const defaultContextWindow = useMemo(() => {
    const declared = activeModelCapabilities?.default_context_window_tokens;
    return Number.isInteger(declared) && declared > 0 ? declared : null;
  }, [activeModelCapabilities]);

  const maxContextWindow = useMemo(() => {
    const declared = activeModelCapabilities?.max_context_window_tokens;
    return Number.isInteger(declared) && declared > 0 ? declared : null;
  }, [activeModelCapabilities]);

  const onSelectContextWindow = useCallback(
    (tokens) => {
      if (
        stream.isDurableInteractionBlocked ||
        stream.isTurnMutationBlocked
      ) {
        return;
      }
      session.handleSelectContextWindow(tokens);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      session.handleSelectContextWindow,
      stream.isDurableInteractionBlocked,
      stream.isTurnMutationBlocked,
    ],
  );

  const effectiveDisclaimer = useMemo(() => {
    if (stream.isWaitingForSettlement) {
      return t("chat.settlement.waiting");
    }
    const streamErrorMessage =
      stream.streamError === CONTEXT_V2_SETTLEMENT_MESSAGES.CANCELLED
        ? t("chat.settlement.cancelled")
        : stream.streamError === CONTEXT_V2_SETTLEMENT_MESSAGES.TIMEOUT
          ? t("chat.settlement.timeout")
          : stream.streamError;
    if (
      stream.durableInteractionStatus === "awaiting" ||
      stream.durableInteractionStatus === "awaiting_response"
    ) {
      return "This run is waiting for your confirmation.";
    }
    if (stream.durableInteractionStatus === "checking") {
      return "Checking for an interrupted Unchain run...";
    }
    if (
      stream.durableInteractionStatus === "resuming" ||
      stream.durableInteractionStatus === "receipt_recorded"
    ) {
      return "Restoring an interrupted Unchain run...";
    }
    if (stream.durableInteractionStatus === "retry_wait") {
      return "Waiting to retry restoring the interrupted run...";
    }
    if (stream.durableInteractionStatus === "resume_failed") {
      return stream.streamError
        ? `Unchain could not restore the interrupted run: ${streamErrorMessage}`
        : "Unchain could not restore the interrupted run.";
    }
    if (stream.streamError) {
      return `Unchain error: ${streamErrorMessage}`;
    }
    if (stream.isStreaming) {
      return "Unchain is streaming a response...";
    }
    if (!unchainStatus.ready) {
      return unchainStatus.reason
        ? `Unchain ${unchainStatus.status}: ${unchainStatus.reason}`
        : `Connecting to Unchain (${unchainStatus.status})...`;
    }
    if (!hasSelectedModel) {
      /* With no pill model the attachment line below is the honest one for
         attachments, and the Agent decides the model for the message. Saying
         "select a model" here would be false: this chat can send. */
      if (runsStoredSkeletonAgent) {
        return "This Agent runs with the model saved inside it.";
      }
      return "Select a model to send a message.";
    }
    if (attachmentsDisabledReason) {
      return attachmentsDisabledReason;
    }
    return DEFAULT_DISCLAIMER;
  }, [
    hasSelectedModel,
    runsStoredSkeletonAgent,
    attachmentsDisabledReason,
    unchainStatus,
    stream.durableInteractionStatus,
    stream.isStreaming,
    stream.isWaitingForSettlement,
    stream.streamError,
    t,
  ]);

  const isSendDisabled = offline.checking || (offline.enabled ? (!offline.available || !unchainStatus.ready || !offline.historyReady || !offline.officialReady || offline.requiresNewChat || offline.skillBusy || offline.uncertain || offline.running || stream.isSecretCapturePending) :
    (stream.isDurableInteractionBlocked &&
      !["awaiting_response", "receipt_recorded"].includes(
        stream.durableInteractionStatus,
      )) ||
    stream.isTurnMutationBlocked ||
    stream.isSecretCapturePending ||
    (!unchainStatus.ready && !stream.isStreaming) ||
    (!hasSelectedModel && !runsStoredSkeletonAgent));

  const [characterAvailability, setCharacterAvailability] = useState("");

  useEffect(() => {
    if (!session.isCharacterChat || !session.activeCharacterId || !unchainStatus.ready) {
      setCharacterAvailability("");
      return;
    }

    let cancelled = false;
    const fetchAvailability = async () => {
      try {
        const result = await api.unchain.previewCharacterDecision({
          characterId: session.activeCharacterId,
        });
        if (!cancelled) {
          const availability =
            typeof result?.evaluation?.availability === "string"
              ? result.evaluation.availability
              : "";
          setCharacterAvailability(availability);
        }
      } catch (_error) {
        if (!cancelled) setCharacterAvailability("");
      }
    };

    fetchAvailability();
    const timer = setInterval(fetchAvailability, 60000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [session.isCharacterChat, session.activeCharacterId, unchainStatus.ready]);

  const displayMessages = useMemo(() => projectCliActivityMessages(session.messages,
    offline.enabled ? offline.activity : null, session.activeChatId),
  [session.messages, offline.enabled, offline.activity, session.activeChatId]);
  const isEmpty = displayMessages.length === 0;
  /* Nothing can answer yet: the empty page shows the connect guide in place
     of a composer (#622). */
  const showConnectGuide =
    isEmpty &&
    ((connectGuidePreview && !session.isCharacterChat) ||
      shouldShowConnectGuide({
        ready: unchainStatus.ready,
        catalogRead: modelCatalogRead,
        isCharacterChat: session.isCharacterChat,
        catalog: modelCatalog,
        configured: configuredProviders,
        offline,
        selectedModelId: session.selectedModelId,
        savedAgentCount: Array.isArray(skeletonAgentOptions) ? skeletonAgentOptions.length : 0,
      }));
  const isDark = onThemeMode === "dark_mode";
  const contextCompositionBundle = useMemo(
    () => selectLatestContextCompositionBundle(session.messages),
    [session.messages],
  );
  // Accounting pressure works before any composition source is instrumented.
  // Recorded call windows win. Catalog/composer windows are fallbacks only for
  // receipts from the same model, so switching models cannot invent pressure.
  const contextUsageView = useMemo(() => {
    const usage = selectLatestContextUsage(session.messages);
    if (!usage) return null;
    const windowTokens = session.isCharacterChat
      ? selectContextWindowTokens(activeModelCapabilities)
      : selectActiveContextWindowTokens(activeModelCapabilities, {
          modelId: session.selectedModelId,
          selectedContextWindow: session.selectedContextWindow,
        });
    return buildContextUsageView(usage, windowTokens, {
      modelId: session.selectedModelId,
    });
  }, [
    session.messages,
    activeModelCapabilities,
    session.isCharacterChat,
    session.selectedModelId,
    session.selectedContextWindow,
  ]);
  const {
    containerRef: smoothResizeContainerRef,
    frameStyle: smoothResizeFrameStyle,
    refreshFrame: refreshSmoothResizeFrame,
  } = useSmoothResizeFrame({
    instantResizeKey: onFragment,
    live: sideMenuResizing,
  });

  useEffect(() => {
    refreshSmoothResizeFrame();
    const timer = setTimeout(() => {
      refreshSmoothResizeFrame();
    }, 340);

    return () => clearTimeout(timer);
  }, [onFragment, refreshSmoothResizeFrame]);

  /* the input floats over the message list, so the list needs a live
     bottom inset matching the input's current height to scroll clear */
  const inputOverlayRef = useRef(null);
  const [inputOverlayHeight, setInputOverlayHeight] = useState(
    CHAT_BOTTOM_VIEWPORT_INSET,
  );
  useEffect(() => {
    const el = inputOverlayRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const next = Math.ceil(entry.contentRect.height);
        if (next > 0) setInputOverlayHeight(next);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [isEmpty]);

  const sharedChatInputProps = useMemo(
    () => ({
      value: session.inputValue,
      onChange: session.setComposerInputValue,
      onSend: offline.enabled ? offline.send : stream.sendNewTurn,
      onStop: offline.enabled ? offline.stop : stream.stopStream,
      isStreaming: offline.enabled ? offline.canStop : stream.canStop,
      sendDisabled: isSendDisabled,
      placeholder: unchainStatus.ready
        ? t("chat.placeholder")
        : `Unchain unavailable (${unchainStatus.status})${unchainStatus.reason ? `: ${unchainStatus.reason}` : ""}`,
      disclaimer: effectiveDisclaimer,
      showAttachments: !offline.enabled || offline.managed,
      onAttachFile: attachments.handleAttachFile,
      onAttachScreenshot: attachments.handleScreenshot,
      onDropFiles: attachments.processFiles,
      attachments: draftAttachments,
      onRemoveAttachment: attachments.removeDraftAttachment,
      attachmentsEnabled: attachmentsEnabled && !stream.isSecretCapturePending,
      attachmentsDisabledReason,
      modelCatalog: offline.managed ? { ...modelCatalog, cliEngines: offline.engines, cliModelsByEngine: offline.modelsByEngine } : modelCatalog,
      selectedModelId: offline.enabled && offline.nativeModel ? `openbox-model:${offline.engine}:${encodeURIComponent(offline.nativeModel)}` : session.selectedModelId,
      onSelectModel,
      reasoningEffortOptions: offline.enabled ? (offline.nativeModel ? (offline.reasoningOption?.options || []) : []) : reasoningEffortOptions,
      selectedReasoningEffort: offline.enabled ? offline.reasoningEffort : session.selectedReasoningEffort,
    selectedContextWindow: session.selectedContextWindow,
      defaultReasoningEffort: offline.enabled ? (offline.reasoningOption?.current_value || null) : defaultReasoningEffort,
      onSelectReasoningEffort,
      contextWindowPresets: CONTEXT_WINDOW_PRESETS,
      defaultContextWindow: offline.enabled ? null : defaultContextWindow,
      maxContextWindow: offline.enabled ? null : maxContextWindow,
      onSelectContextWindow,
      modelSelectDisabled: isModelSelectionDisabled,
      toolSelectDisabled: offline.enabled ? Boolean(offline.toolBinding || offline.running || !offline.historyReady || stream.isSecretCapturePending) : stream.isSecretCapturePending,
      toolkitOptionsOverride: offline.enabled && !offline.pupuTools ? offline.toolOptions : null,
      pupuToolsOnly: offline.enabled && offline.pupuTools,
      pupuToolCapabilities: offline.toolCapabilities,
      pupuToolEffects: offline.pupuToolEffects,
      showModelSelector: (!offline.enabled || offline.managed) && !session.isCharacterChat,
      offlineSkill: offline.enabled && offline.skillEnabled ? { skills: offline.skills, value: offline.skillSelection?.key || "", onChange: offline.chooseSkill, refresh: offline.refreshSkills, disabled: offline.running || offline.skillBusy || offline.skillBound || !offline.historyReady, busy: offline.running || offline.skillBusy, error: offline.skillError } : null,
      showToolSelector: offline.enabled ? (offline.pupuTools || offline.toolOptions.length > 0 || offline.skillEnabled) : !session.isCharacterChat && modelSupportsTools,
      showWorkspaceSelector: offline.enabled ? offline.pupuTools : !session.isCharacterChat && modelSupportsTools,
      selectedToolkits: offline.enabled && offline.pupuTools ? (offline.toolBinding?.toolkitIds || session.selectedToolkits.filter(id => isPupuCliToolkit(id, offline.pupuToolEffects))) : offline.enabled ? (offline.toolBinding ? (offline.toolBinding.toolId ? [offline.toolBinding.toolId] : []) : session.selectedToolkits.filter(id => id === "sha256_bytes")) : effectiveSelectedToolkits,
      onToolkitsChange: offline.enabled && offline.pupuTools ? next => { if (!offline.toolBinding && !offline.running && offline.historyReady && !stream.isSecretCapturePending) setSelectedToolkits([...session.selectedToolkits.filter(id => !isPupuCliToolkit(id, offline.pupuToolEffects)), ...next.filter(id => isPupuCliToolkit(id, offline.pupuToolEffects))]); } : offline.enabled ? next => { if (!offline.toolBinding && !offline.running && offline.historyReady) setSelectedToolkits(next.filter(id => id === "sha256_bytes")); } : handleToolkitsChange,
      selectedWorkspaceIds: offline.enabled && offline.pupuTools ? (offline.toolBinding?.workspaceIds || session.selectedWorkspaceIds) : effectiveSelectedWorkspaceIds,
      onWorkspaceIdsChange: offline.enabled && offline.pupuTools ? next => { if (!offline.toolBinding && !offline.running && offline.historyReady) setSelectedWorkspaceIds(next); } : handleWorkspaceIdsChange,
      selectedRecipeName: session.selectedRecipeName,
      onSelectRecipe: session.setSelectedRecipeName,
      recipeOptions,
      skeletonAgentOptions,
      selectedSkeletonAgentId: session.selectedSkeletonAgentId,
      onSelectSkeletonAgent: session.setSelectedSkeletonAgentId,
      interjectState: stream.interjectState,
      onQueueUndo: stream.onQueueUndo,
      contextCompositionBundle,
      contextUsageView,
      turnMutationHold: stream.turnMutationHold,
      onTurnMutationRetry: stream.retryTurnMutation,
      onTurnMutationDiscard: stream.discardTurnMutation,
    }),
    [
      offline.enabled, offline.stop, offline.canStop, offline.reasoningOption, offline.reasoningEffort, offline.pupuTools, offline.pupuToolEffects, offline.managed, offline.engines, offline.engine, offline.modelsByEngine, offline.nativeModel, offline.skillEnabled, offline.skills, offline.skillSelection, offline.skillBound, offline.chooseSkill, offline.refreshSkills, offline.skillBusy, offline.skillError, offline.send, offline.toolOptions, offline.toolCapabilities, offline.toolBinding, offline.running, offline.historyReady, session.selectedToolkits, setSelectedToolkits, session.selectedWorkspaceIds, setSelectedWorkspaceIds, session.inputValue, session.setComposerInputValue, session.selectedModelId,
      session.isCharacterChat, effectiveSelectedToolkits, handleToolkitsChange,
      effectiveSelectedWorkspaceIds, handleWorkspaceIdsChange,
      session.selectedRecipeName, session.setSelectedRecipeName, recipeOptions,
      skeletonAgentOptions, session.selectedSkeletonAgentId,
      session.setSelectedSkeletonAgentId,
      stream.sendNewTurn, stream.stopStream, stream.canStop,
      stream.interjectState, stream.onQueueUndo,
      contextCompositionBundle, contextUsageView,
      stream.turnMutationHold, stream.retryTurnMutation, stream.discardTurnMutation,
      isModelSelectionDisabled,
      isSendDisabled, unchainStatus.ready, unchainStatus.status, unchainStatus.reason,
      effectiveDisclaimer, attachments.handleAttachFile, attachments.handleScreenshot,
      attachments.processFiles, draftAttachments, attachments.removeDraftAttachment,
      attachmentsEnabled, attachmentsDisabledReason, modelCatalog, onSelectModel,
      reasoningEffortOptions, session.selectedReasoningEffort, onSelectReasoningEffort,
      defaultReasoningEffort,
      session.selectedContextWindow, defaultContextWindow, maxContextWindow,
      onSelectContextWindow,
      modelSupportsTools,
      stream.isSecretCapturePending,
      t,
    ],
  );


  return (
    <div
      data-chat-id={session.activeChatId}
      ref={smoothResizeContainerRef}
      style={{
        position: "absolute",
        top: 0,
        left: onFragment === "side_menu" ? sideMenuWidthCss(sideMenuWidth) : 0,
        right: 0,
        bottom: 0,
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        fontFamily: theme?.font?.fontFamily || "inherit",
        transition: sideMenuResizing ? "none" : "left 0.3s ease",
      }}
    >
      <input
        ref={attachments.attachmentFileInputRef}
        type="file"
        accept={cliAttachmentCandidate ? "image/*,.pdf,application/pdf,.txt,text/plain" : "image/*,.pdf,application/pdf"}
        multiple
        style={{ display: "none" }}
        onChange={attachments.handleFileInputChange}
      />
      <div
        data-testid="chat-smooth-resize-frame"
        style={{
          ...smoothResizeFrameStyle,
          display: "flex",
          flexDirection: "column",
        }}
      >
        {(offline.enabled || offline.checking) && offline.error && (
          <div role="alert" style={{ flex: "0 0 auto", margin: "36px 12px 8px", color: "var(--pupu-error, red)" }}>
            {offline.error}
          </div>
        )}
        {isEmpty ? (
          <div
            key={session.activeChatId}
            style={{
              flex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "0 0 80px",
            }}
          >
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                width: "100%",
                maxWidth: 780,
                padding: "0 24px",
                boxSizing: "border-box",
                gap: 0,
                position: "relative",
              }}
            >
              {showConnectGuide ? (
                <ConnectModelGuide isDark={isDark} font={theme?.font?.fontFamily} />
              ) : (
                <>
                  <ComposerGlow isDark={isDark} />
                  <HeroHeadline isDark={isDark} />

                  <RiseIn delay="100ms" style={{ position: "relative", width: "100%", marginBottom: 14 }}>
                    <ChatInput {...sharedChatInputProps} />
                  </RiseIn>
                </>
              )}

            {(() => {
              const providers = modelCatalog?.providers || {};
              const chips = [
                ...(offline.managed ? buildCliModelChips(offline.engines, offline.modelsByEngine) : []),
                ...(configuredProviders.hasGemini ? providers.gemini || [] : []).map((model) => ({
                  id: `gemini:${model}`, label: model, provider: "gemini",
                })),
                ...(providers.ollama || []).map((model) => ({
                  id: `ollama:${model}`,
                  label: model,
                  provider: "ollama",
                })),
                ...(configuredProviders.hasOpenAI ? providers.openai || [] : []).map((model) => ({
                  id: `openai:${model}`,
                  label: model,
                  provider: "openai",
                })),
                ...(configuredProviders.hasAnthropic ? providers.anthropic || [] : []).map((model) => ({
                  id: `anthropic:${model}`,
                  label: model,
                  provider: "anthropic",
                })),
              ];
              if (chips.length === 0) return null;
              const selectedChipId = selectedModelChipId(offline, session.selectedModelId);
              return (
                <RiseIn delay="145ms" style={{ position: "relative", width: "100%", maxWidth: 720 }}>
                  <ModelChipRow
                    chips={chips}
                    selectedModelId={selectedChipId}
                    pinnedIds={pinnedModelChips}
                    onTogglePin={onTogglePinnedModelChip}
                    renderChip={(chip, { pinned, hovered, onTogglePin }) => {
                    /* Badge pill: provider logo in a round badge, no borders.
                       Selected = solid inverted pill. Pinned = the badge fills
                       with the theme highlight (accent) colour; a selected,
                       unpinned chip's badge melts into the pill (same colour inside
                       and out). */
                    const active = selectedChipId === chip.id;
                    const hover = hovered && !active && !isModelSelectionDisabled;
                    const IconComp = resolveProviderIcon(chip.provider);
                    const fg = isDark ? "255,255,255" : "0,0,0";
                    const pinLabel = t(pinned ? "chat.unpin_model" : "chat.pin_model");
                    return (
                      <ShadowSurface as="button"
                        key={chip.id}
                        disabled={isModelSelectionDisabled}
                        onClick={() => onSelectModel(chip.id)}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 7,
                          height: 30,
                          boxSizing: "border-box",
                          padding: "0 10px 0 4px",
                          borderRadius: 999,
                          border: "none",
                          fontSize: 12.5,
                          fontWeight: active ? 500 : 450,
                          fontFamily: theme?.font?.fontFamily || "inherit",
                          cursor: isModelSelectionDisabled
                            ? "not-allowed"
                            : "pointer",
                          outline: "none",
                          whiteSpace: "nowrap",
                          transition: "background 0.18s, color 0.18s",
                          color: active
                            ? "var(--pupu-background)"
                            : `rgba(${fg}, ${hover || pinned ? 0.85 : 0.55})`,
                          background: active
                            ? `rgba(${fg}, 0.88)`
                            : `rgba(${fg}, ${hover ? 0.08 : 0.045})`,
                          opacity: isModelSelectionDisabled ? 0.45 : 1,
                        }}
                      >
                        {CHIP_APP_ICON[chip.provider] ? (
                          /* The provider's official mark on a small flat app
                             icon, as on the connect guide (#625). */
                          <AppIcon
                            app={CHIP_APP_ICON[chip.provider]}
                            size={22}
                            isDark={isDark}
                            cutout={false}
                            shape="circle"
                            markScale={0.54}
                            style={{ flexShrink: 0 }}
                          />
                        ) : (
                          <span
                            style={{
                              width: 22,
                              height: 22,
                              borderRadius: 11,
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              flexShrink: 0,
                              transition: "background 0.18s, color 0.18s, box-shadow 0.18s",
                              background: pinned
                                ? "var(--pupu-accent)"
                                : active
                                  ? "transparent"
                                  : isDark
                                  ? "color-mix(in srgb, var(--pupu-surface, rgb(30, 30, 30)) 90%, white)"
                                  : "var(--pupu-surface, rgb(255, 255, 255))",
                              color: pinned
                                ? "rgb(255, 255, 255)"
                                : active
                                  ? "var(--pupu-background)"
                                  : `rgba(${fg}, 0.7)`,
                              boxShadow: pinned
                                ? "0 2px 6px rgba(var(--pupu-accent-rgb), 0.45)"
                                : active
                                  ? `0 1px 4px rgba(0, 0, 0, ${isDark ? 0.3 : 0.85})`
                                  : "0 1px 3px rgba(0, 0, 0, 0.14)",
                            }}
                          >
                            {IconComp && (
                                                          <span
                                style={{
                                  width: 12,
                                  height: 12,
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                }}
                              >
                                {renderSizedProviderIcon(IconComp, 12)}
                              </span>
                            )}
                          </span>
                        )}
                        {chip.label}
                        {/* pin toggle: always takes its space (so revealing it
                            on hover never re-lays out the row), shown on hover.
                            Not a <button> — it sits inside one. */}
                        <span
                          role="button"
                          tabIndex={0}
                          aria-pressed={pinned}
                          aria-label={pinLabel}
                          title={pinLabel}
                          onClick={(event) => {
                            event.stopPropagation();
                            onTogglePin();
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== "Enter" && event.key !== " ") return;
                            event.preventDefault();
                            event.stopPropagation();
                            onTogglePin();
                          }}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            width: 16,
                            height: 16,
                            marginLeft: -2,
                            flexShrink: 0,
                            cursor: "pointer",
                            color: pinned ? "var(--pupu-accent)" : "inherit",
                            /* A pinned chip keeps its pin in view: its badge is
                               the provider's own icon, not an accent fill (#625). */
                            opacity: pinned ? 0.9 : hovered ? 0.45 : 0,
                            transition: "opacity 0.18s",
                          }}
                        >
                          <Icon
                            src={pinned ? "pin_fill" : "pin"}
                            color="currentColor"
                            style={{ width: 14, height: 14 }}
                          />
                        </span>
                      </ShadowSurface>
                    );
                    }}
                  />
                </RiseIn>
              );
            })()}
          </div>
        </div>
      ) : (
        <>
          <ChatMessages
            chatId={session.activeChatId}
            messages={displayMessages}
            isStreaming={offline.enabled ? offline.running : stream.isStreaming}
            disableActionButtons={
              offline.enabled || stream.isDurableInteractionBlocked ||
              stream.isTurnMutationBlocked
            }
            turnMutationPresentationByMessageId={
              stream.turnMutationPresentationByMessageId
            }
            isCharacterChat={session.isCharacterChat}
            characterName={session.activeCharacterName}
            characterAvatar={session.activeCharacterAvatar}
            characterAvailability={characterAvailability}
            onDeleteMessage={stream.deleteTurn}
            onResendMessage={stream.resendTurn}
            onEditMessage={stream.editTurn}
            onToolConfirmationDecision={offline.enabled ? offline.decide : stream.handleToolConfirmationDecision}
            toolConfirmationUiStateById={offline.enabled
              ? Object.fromEntries(Object.keys(offline.pending).map(id => [id, { status: "idle", resolved: false }]))
              : stream.toolConfirmationUiStateById}
            onClarifyResolve={stream.onClarifyResolve}
            pendingToolConfirmationRequests={
              offline.enabled ? offline.pending : stream.pendingToolConfirmationRequests
            }
            pendingContinuationRequest={stream.pendingContinuationRequest}
            onContinuationDecision={stream.handleContinuationDecision}
            onStopStream={offline.enabled ? (offline.canStop ? offline.stop : undefined) : stream.stopStream}
            streamingMessageStore={streamingMessageStoreRef.current}
            initialVisibleCount={12}
            loadBatchSize={6}
            topLoadThreshold={80}
            bottomViewportInset={inputOverlayHeight}
          />
          {/* floating frosted input — the message list scrolls underneath */}
          <div
            ref={inputOverlayRef}
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: 5,
            }}
          >
            {/* below the input card everything is covered; across the input's
               own band the cover fades out, so wider list content (narrow
               windows) dissolves instead of hitting a hard edge */}
            <div
              aria-hidden
              style={{
                position: "absolute",
                inset: 0,
                pointerEvents: "none",
                background: `linear-gradient(to top, var(--pupu-background, ${
                  isDark ? "rgb(18,18,18)" : "rgb(255,255,255)"
                }) 0px, var(--pupu-background, ${
                  isDark ? "rgb(18,18,18)" : "rgb(255,255,255)"
                }) 44px, transparent 100%)`,
              }}
            />
            <div style={{ position: "relative" }}>
                <ChatInput {...sharedChatInputProps} />
            </div>
          </div>
        </>
      )}
      </div>

      {/* Memory V2 P0 secret gate. Portalled by Modal, so it sits outside the
          chat layout; it receives only the six-field public gate object and
          never any message text. Close / ESC / backdrop all map to onCancel,
          which stores nothing, sends nothing and keeps the composer intact. */}
      <SecretCaptureModal
        gate={stream.secretCaptureGate}
        onConfirmStore={stream.confirmSecretCaptureStore}
        onConfirmPlain={stream.confirmSecretCapturePlain}
        onCancel={stream.cancelSecretCapture}
        onScopeChange={stream.setSecretCaptureScope}
      />
    </div>
  );
};

export default ChatInterface;

import { useSurfaceComposite } from "../../BUILTIN_COMPONENTs/material/surface_composite";
import { SURFACE_DITHER_STYLE } from "../../BUILTIN_COMPONENTs/material/surface_dither";
import { SIDEBAR_GLASS_FILTER } from "../../CONTAINERs/config/theme_semantic";
import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ConfigContext } from "../../CONTAINERs/config/context";

import Button from "../../BUILTIN_COMPONENTs/input/button";
import { Input } from "../../BUILTIN_COMPONENTs/input/input";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import Explorer from "../../BUILTIN_COMPONENTs/explorer/explorer";
import { titleBarTrail } from "../../BUILTIN_COMPONENTs/electron/title_bar_trail";
import { TOP_BAR_HEIGHT } from "../../BUILTIN_COMPONENTs/electron/title_bar";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import { buildExplorerFromTree } from "../../SERVICEs/chat_storage";
import {
  ConfirmDeleteModal,
  ContextMenu,
  RenameRow,
} from "./side_menu_components";
import { sideMenuChatTreeAPI } from "./side_menu_api";
import usePresentationPlatform from "../../BUILTIN_COMPONENTs/mini_react/use_presentation_platform";
import useWindowFullscreen from "../../BUILTIN_COMPONENTs/mini_react/use_window_fullscreen";
import { buildSideMenuContextMenuItems } from "./side_menu_context_menu_items";
import { useChatTreeStore } from "./hooks/use_chat_tree_store";
import { useSideMenuActions } from "./hooks/use_side_menu_actions";
import { useCharacterAvailability } from "./hooks/use_character_availability";
import { filter_explorer_data } from "./utils/filter_explorer_data";
import {
  SIDE_MENU_FONT_SIZE,
  SIDE_MENU_ROW_HEIGHT,
  SIDE_MENU_ROW_RADIUS,
  sideMenuNavButtonStyle,
  sideMenuSectionTitleStyle,
} from "./side_menu_metrics";
import {
  exportChat,
  exportFolder,
  importFromFile,
  importFromDroppedFile,
} from "../../SERVICEs/chat_export";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import SuspenseFallback from "../../BUILTIN_COMPONENTs/suspense/suspense_fallback";
import { SettingsModal } from "../settings/settings_modal";
import { WorkspaceModal } from "../workspace/workspace_modal";
import PanelResizeHandle, {
  RESIZE_HANDLE_WIDTH as PANEL_RESIZE_HANDLE_WIDTH,
  PILL_WIDTH as PANEL_RESIZE_PILL_WIDTH,
} from "../agents/pages/recipes_page/panel_resize_handle";
import SideMenuBreadcrumb from "./side_menu_breadcrumb";
import { SCROLLBAR_THICKNESS } from "../../BUILTIN_COMPONENTs/class/scrollable";
import SideMenuDrillButton from "./side_menu_drill_button";
import SideMenuTeamsPane, { buildTeamsContextMenuItems } from "./side_menu_teams_pane";
import SideMenuStorePane, { storeBreadcrumbCrumbs } from "./side_menu_store_pane";
import { setStoreQuery, useStoreNavigation } from "../../SERVICEs/store_navigation";
import useAgentAccounts from "../rooms/use_agent_accounts";
import { useAgentsSidebarSearch } from "../../SERVICEs/agents_sidebar_search";
import { drillTrailCrumbs, useAgentsDrillTrail } from "../../SERVICEs/agents_drill_trail";
import { requestAgentsHome } from "../../SERVICEs/agents_home";
import { HEADER_ICON_BUTTON } from "../agents/pages/recipes_page/recipe_list";
import {
  AGENTS_SIDEBAR_DRAG_WIDTH,
  SIDE_MENU_WIDTH,
  agentsSidebarWidthCss,
  clampSideMenuWidth,
  sideMenuWidthCss,
  writeSideMenuWidthVar,
} from "../../SERVICEs/side_menu_width";
import { createLiveResizeWidth } from "../../SERVICEs/live_resize_width";
import { PUPU_OPEN_MODEL_PROVIDERS } from "../../SERVICEs/open_model_providers";
import {
  closeRoom,
  createRoom,
  deleteRoom,
  openAgent,
  openRoom,
  refreshRooms,
  renameRoom,
  requestAddAgent,
  roomsClient,
  setRoomRead,
  useRoomsState,
} from "../../SERVICEs/rooms_store";
import {
  buildRoomContextMenuItems,
  buildRoomExplorer,
  roomNodeId,
} from "./side_menu_rooms";
import SideMenuMessageResults from "./side_menu_message_results";
import { requestMessageFocus } from "../../SERVICEs/message_focus";

/* eslint-disable import/first -- dynamic import() inside lazy() is not a static import */
const MemoryInspectModal = lazy(() =>
  import("../memory-inspect/memory_inspect_modal").then((m) => ({
    default: m.MemoryInspectModal,
  })),
);
const ModelProvidersModal = lazy(() =>
  import("../model-providers/model_providers_modal").then((m) => ({
    default: m.ModelProvidersModal,
  })),
);
/* eslint-enable import/first */

export { sideMenuChatTreeAPI };

const resolveCharacterAvatarSrc = (avatar) => {
  const rawUrl = typeof avatar?.url === "string" ? avatar.url.trim() : "";
  if (rawUrl) {
    return rawUrl;
  }

  const rawPath =
    typeof avatar?.absolute_path === "string"
      ? avatar.absolute_path.trim()
      : "";
  if (!rawPath) {
    return "";
  }
  if (/^(https?:|data:|file:)/i.test(rawPath)) {
    return rawPath;
  }
  const normalized = rawPath.replace(/\\/g, "/");
  return normalized.startsWith("/")
    ? encodeURI(`file://${normalized}`)
    : encodeURI(`file:///${normalized}`);
};

const characterFallbackInitial = (name) => {
  const normalized =
    typeof name === "string" && name.trim() ? name.trim().charAt(0) : "C";
  return normalized.toUpperCase();
};

const AVAILABILITY_DOT_COLOR = {
  available: "#92c353",
  limited: "#ffaa44",
  busy: "#d74654",
  offline: "#93999e",
};

const CharacterChatRow = ({ node, depth, isDark, theme, characterAvailability }) => {
  const [imageBroken, setImageBroken] = useState(false);
  const avatarSrc = resolveCharacterAvatarSrc(node.characterAvatar);
  const showImage = Boolean(avatarSrc) && !imageBroken;

  return (
    <div
      onClick={(event) => node.on_click && node.on_click(node, event)}
      onContextMenu={(event) =>
        node.on_context_menu && node.on_context_menu(node, event)
      }
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        height: 42,
        margin: "1px 3px",
        paddingLeft: depth * 16 + 9,
        paddingRight: 10,
        borderRadius: SIDE_MENU_ROW_RADIUS,
        cursor: "pointer",
        userSelect: "none",
        WebkitUserSelect: "none",
      }}
    >
      <div
        style={{
          position: "relative",
          width: 24,
          height: 24,
          flexShrink: 0,
        }}
      >
        <div
          style={{
            width: 24,
            height: 24,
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
            color: "var(--pupu-explorer-row-ink, var(--pupu-text-secondary))",
            fontSize: 11,
            fontWeight: 700,
            fontFamily: theme?.font?.titleFontFamily || "NunitoSans, sans-serif",
          }}
        >
          {showImage ? (
            <img
              src={avatarSrc}
              alt={`${node.characterName || node.label || "character"} avatar`}
              onError={() => setImageBroken(true)}
              style={{ width: "100%", height: "100%", objectFit: "cover" }}
            />
          ) : (
            characterFallbackInitial(node.characterName || node.label)
          )}
        </div>
        {AVAILABILITY_DOT_COLOR[characterAvailability] && (
          <div
            style={{
              position: "absolute",
              bottom: -2,
              right: -2,
              width: 8,
              height: 8,
              borderRadius: "50%",
              backgroundColor: AVAILABILITY_DOT_COLOR[characterAvailability],
              border: "1.5px solid var(--pupu-sidebar)",
              boxSizing: "content-box",
            }}
          />
        )}
      </div>

      <div
        style={{
          minWidth: 0,
          flex: 1,
          fontSize: SIDE_MENU_FONT_SIZE,
          fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
          color: "var(--pupu-explorer-row-ink, var(--pupu-text))",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {node.label}
      </div>

      {node.postfix ? (
        <div
          style={{
            flexShrink: 0,
            fontSize: 12,
            fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
            color: "var(--pupu-explorer-row-ink, var(--pupu-text-muted))",
          }}
        >
          {node.postfix}
        </div>
      ) : null}
    </div>
  );
};

/* Each pane is one long strip that scrolls as a whole: its nav rows,
   section titles and lists move together, and nothing in it holds a height
   of its own with the rest clipped. The column fills at least the pane, so
   the last list can grow into the space under it. */
/* The side menu's resize handle owns its right-hand 12px strip, its pill
   centred in it. A pane's overlay thumb runs between the rows and that
   pill, with the same gap on both sides (#484): pill to thumb, and thumb
   to the rows' highlight (an Explorer row's wash stops 3px short of its
   box). The search bar and nav rows share the panes' content edges. */
const PANE_SCROLLBAR_GAP = 6;
const EXPLORER_ROW_WASH_INSET = 3;
const PILL_LEFT_FROM_EDGE = (PANEL_RESIZE_HANDLE_WIDTH + PANEL_RESIZE_PILL_WIDTH) / 2;
const PANE_SCROLLBAR_WALL = PILL_LEFT_FROM_EDGE + PANE_SCROLLBAR_GAP;
const PANE_PADDING_X = 12;
const PANE_PADDING_RIGHT =
  PANE_SCROLLBAR_WALL +
  SCROLLBAR_THICKNESS +
  PANE_SCROLLBAR_GAP -
  EXPLORER_ROW_WASH_INSET;
/* Four panes side by side, slid as one: chats, the Agent Builder, Teams
   and the Plugins store. */
const PANE_COUNT = 4;
const paneOffset = (index) => `translateX(-${(index * 100) / PANE_COUNT}%)`;
const PANE_STYLE = {
  width: `${100 / PANE_COUNT}%`,
  height: "100%",
  flexShrink: 0,
  boxSizing: "border-box",
  paddingLeft: PANE_PADDING_X,
  paddingRight: PANE_PADDING_RIGHT,
  overflowX: "hidden",
  overflowY: "auto",
  transition: "visibility 0.32s",
};
const PANE_COLUMN_STYLE = {
  display: "flex",
  flexDirection: "column",
  minHeight: "100%",
};

const SideMenu = () => {
  const {
    theme,
    onFragment,
    setOnFragment,
    onThemeMode,
    appMode = "chat",
    setAppMode,
    setAgentsSidebarSlot,
    sideMenuWidth = SIDE_MENU_WIDTH.DEFAULT,
    setSideMenuWidth,
    sideMenuResizing = false,
    setSideMenuResizing,
  } = useContext(ConfigContext);
  const resizeStartWidthRef = useRef(sideMenuWidth);
  const resizeWidthRef = useRef(sideMenuWidth);
  const resizeFrameRef = useRef(0);
  const agentsResize = useRef(null);
  useEffect(() => () => {
    agentsResize.current?.dispose();
    if (resizeFrameRef.current) cancelAnimationFrame(resizeFrameRef.current);
  }, []);
  const inAgents = appMode === "agents";
  /* Teams (#484): chat rooms and their agents, in a mode of their own like
     the Agent Builder, never mixed into the chat list. */
  const inTeams = appMode === "teams";
  /* The Plugins store (#207): a mode of its own too; its sections take the
     side menu and its pages the main area. */
  const inStore = appMode === "store";
  const storeNav = useStoreNavigation();
  const switchMode = useCallback(
    (mode) => {
      if (typeof setAppMode === "function") setAppMode(mode);
    },
    [setAppMode],
  );
  const isFullScreen = useWindowFullscreen();
  const { t } = useTranslation();
  const isDark = onThemeMode === "dark_mode";
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
  const [modelProvidersOpen, setModelProvidersOpen] = useState(false);
  const [modelProvidersInitialEntry, setModelProvidersInitialEntry] = useState(null);

  /* Track which lazy modals have been opened at least once.
     Once mounted, they stay in the tree so Modal's exit animation can play. */
  const lazyMountedRef = useRef({});
  if (settingsOpen) lazyMountedRef.current.settings = true;
  if (workspaceModalOpen) lazyMountedRef.current.workspace = true;
  if (modelProvidersOpen) lazyMountedRef.current.modelProviders = true;

  /* Another surface (a room's members popover, #556) asks for the Model
     Providers page at an entry: the agent's contact page. */
  useEffect(() => {
    const onOpen = (event) => {
      setModelProvidersInitialEntry(event?.detail?.entryId || null);
      setModelProvidersOpen(true);
    };
    window.addEventListener(PUPU_OPEN_MODEL_PROVIDERS, onOpen);
    return () => window.removeEventListener(PUPU_OPEN_MODEL_PROVIDERS, onOpen);
  }, []);
  const [relativeNow, setRelativeNow] = useState(() => Date.now());
  const [contextMenu, setContextMenu] = useState({
    visible: false,
    x: 0,
    y: 0,
    node: null,
    /* Whose menu it is with no row under it: "chats" or "teams" (#484). */
    scope: "chats",
  });
  const [clipboard, setClipboard] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState({
    open: false,
    node: null,
  });
  const [renaming, setRenaming] = useState({ nodeId: null, value: "" });
  const [searchQuery, setSearchQuery] = useState("");
  /* One search field for both panes: the chat list's query, or the agent
     list's (which the docked list reads). */
  const [agentsQuery, setAgentsQuery] = useAgentsSidebarSearch();
  /* What the Agents editor has open, and the drill path to it: it takes the
     place of the Agents crumb, each graph its icon and its name, and a click
     on a graph left behind goes back to it. */
  const agentsDrillTrail = useAgentsDrillTrail();
  const [teamsQuery, setTeamsQuery] = useState("");
  const activeQuery = inAgents
    ? agentsQuery
    : inTeams
      ? teamsQuery
      : inStore
        ? storeNav.query
        : searchQuery;
  const setActiveQuery = inAgents
    ? setAgentsQuery
    : inTeams
      ? setTeamsQuery
      : inStore
        ? setStoreQuery
        : setSearchQuery;
  const [memoryInspect, setMemoryInspect] = useState({
    open: false,
    sessionId: null,
    chatTitle: "",
    ownerChatId: null,
  });
  if (memoryInspect.open) lazyMountedRef.current.memory = true;

  const { chatStore, setChatStore, selectedNodeId } = useChatTreeStore();
  /* Chat rooms (#556): listed above the chats; while one is open the chat
     list shows no selection. */
  const roomsState = useRoomsState();
  const activeRoomId = roomsState.activeRoomId;
  const activeRoom = activeRoomId
    ? roomsState.rooms.find((room) => room.room_id === activeRoomId) || null
    : null;
  /* Paired agents, listed in Teams; read only while Teams shows. */
  const teamsAccounts = useAgentAccounts(inTeams && roomsState.available);
  const reloadTeamsAccounts = teamsAccounts.reload;
  const teamsAgent = roomsState.activeAgentId
    ? teamsAccounts.agents.find((agent) => agent.agent_id === roomsState.activeAgentId) || null
    : null;
  const [roomRenaming, setRoomRenaming] = useState({ nodeId: null, value: "" });
  useEffect(() => {
    refreshRooms();
    /* Agents post while PuPu is open; the list's order and ages follow
       without a push channel. */
    const timer = window.setInterval(() => refreshRooms(), 10 * 1000);
    return () => window.clearInterval(timer);
  }, []);
  const characterAvailabilityMap = useCharacterAvailability(
    chatStore?.chatsById,
  );

  const platform = usePresentationPlatform();
  const isDarwin = platform === "darwin";
  const reserveDarwinTrafficLights = isDarwin && !isFullScreen;
  /* Slightly see-through, yet over the shell background it lands on exactly
     the theme's sidebar colour: --pupu-sidebar-glass is solved for that
     (theme_semantic.calibratedGlass). */
  const resizingAgentsSidebar = inAgents && sideMenuResizing;
  const sidebarFallback = isDark ? "#050505" : "#e5e6ea";
  const sideMenuBackgroundColor = resizingAgentsSidebar
    ? `var(--pupu-sidebar, ${sidebarFallback})`
    : `var(--pupu-sidebar-glass, ${sidebarFallback})`;
  const sidebarFilter = resizingAgentsSidebar ? "none" : SIDEBAR_GLASS_FILTER;
  const surface = useSurfaceComposite({
    backgroundColor: sideMenuBackgroundColor,
    backdropFilter: sidebarFilter,
    enabled: !resizingAgentsSidebar,
  });

  useEffect(() => {
    const timer = window.setInterval(() => {
      setRelativeNow(Date.now());
    }, 60 * 1000);

    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return () => {};
    }

    window.pupuChatTreeAPI = sideMenuChatTreeAPI;
    return () => {
      if (window.pupuChatTreeAPI === sideMenuChatTreeAPI) {
        delete window.pupuChatTreeAPI;
      }
    };
  }, []);

  const closeContextMenu = useCallback(
    () => setContextMenu((c) => ({ ...c, visible: false })),
    [],
  );

  /*
   * Mount interface for the memory inspector. Object parameter, never
   * positional: `sessionId` and `ownerChatId` are both legal chat-id-shaped
   * strings, so a positional swap would be silent in JS and would send the
   * inspector at the wrong owner while every layer below reports success.
   *
   *   sessionId   — V1 vector view key. Character chats: the derived
   *                 character memory session id. Plain chats: the chat id.
   *   chatTitle   — display title for the modal header.
   *   ownerChatId — V2 context_v2 owner key. ALWAYS the UI chat id
   *                 (`node.chatId`) for both branches. Never derived from
   *                 `sessionId` — that mapping is lossy and non-invertible.
   *
   * Snapshot semantics: values are captured from the right-clicked node at
   * open time and do not follow the active chat afterwards.
   */
  const handleInspectMemory = useCallback((params) => {
    if (!params || typeof params !== "object") {
      // Guards the exact failure this interface exists to prevent: a legacy
      // positional call destructures to all-undefined without throwing.
      console.error(
        "[side-menu] onInspectMemory expects an object " +
          "({ sessionId, chatTitle, ownerChatId }), received:",
        params,
      );
      return;
    }
    const { sessionId, chatTitle, ownerChatId } = params;
    setMemoryInspect({
      open: true,
      sessionId,
      chatTitle: chatTitle || "",
      ownerChatId: ownerChatId || null,
    });
    setContextMenu((c) => ({ ...c, visible: false }));
  }, []);

  const handleExport = useCallback(async (node) => {
    setContextMenu((c) => ({ ...c, visible: false }));
    if (!node) return;
    if (node.entity === "chat" && node.chatId) {
      await exportChat(node.chatId);
    } else if (node.entity === "folder") {
      await exportFolder(node.id);
    }
  }, []);

  const handleImport = useCallback(
    async (parentFolderId) => {
      setContextMenu((c) => ({ ...c, visible: false }));
      const result = await importFromFile({ parentFolderId });
      if (result?.store) {
        setChatStore(result.store);
      }
    },
    [setChatStore],
  );

  const handleDrop = useCallback(
    async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const files = Array.from(e.dataTransfer?.files || []);
      const jsonFile = files.find((f) => f.name.endsWith(".json"));
      if (!jsonFile) return;
      const result = await importFromDroppedFile(jsonFile, {
        parentFolderId: null,
      });
      if (result?.store) {
        setChatStore(result.store);
      }
    },
    [setChatStore],
  );

  const handleDragOver = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleContextMenu = useCallback((storeNode, event) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({
      visible: true,
      x: event.clientX,
      y: event.clientY,
      node: storeNode,
    });
  }, []);

  const handleBackgroundContextMenu = useCallback((event) => {
    event.preventDefault();
    setContextMenu({
      visible: true,
      x: event.clientX,
      y: event.clientY,
      node: null,
      scope: "chats",
    });
  }, []);

  const handleNewMenu = useCallback((event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setContextMenu({
      visible: true,
      x: rect.left,
      y: rect.bottom + 4,
      node: null,
      scope: "chats",
    });
  }, []);

  /* Teams (#484): a right-click on the pane's empty space, or its +, opens
     the menu of what Teams can make, the way the chat list does. */
  const handleTeamsBackgroundContextMenu = useCallback((event) => {
    event.preventDefault();
    setContextMenu({
      visible: true,
      x: event.clientX,
      y: event.clientY,
      node: null,
      scope: "teams",
    });
  }, []);

  const handleTeamsNewMenu = useCallback((event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setContextMenu({
      visible: true,
      x: rect.left,
      y: rect.bottom + 4,
      node: null,
      scope: "teams",
    });
  }, []);

  const {
    handleSelectNode,
    handleReorder,
    handleStartRename,
    handleConfirmRename,
    handleCancelRename,
    handleDelete,
  } = useSideMenuActions({
    chatStore,
    setChatStore,
    closeContextMenu,
    renaming,
    setRenaming,
    setConfirmDelete,
  });

  /* Switch-chain incrementalization Task 3: the handlers object passed to
     buildExplorerFromTree must keep a CONSTANT reference across renders — it
     is part of the row cache key (row closures capture it). Stable dispatcher
     via the latest-ref pattern: the methods never change identity and read
     the freshest callbacks through a ref. The data fields riding on the
     object (selectedNodeId / relativeNow) are refreshed in place before each
     build; their row-level effects are value-checked by the cache itself. */
  const explorerHandlerCallbacksRef = useRef({});
  explorerHandlerCallbacksRef.current.onSelect = handleSelectNode;
  explorerHandlerCallbacksRef.current.onContextMenu = handleContextMenu;
  explorerHandlerCallbacksRef.current.onStartRename = handleStartRename;

  const explorerHandlersRef = useRef(null);
  if (explorerHandlersRef.current === null) {
    explorerHandlersRef.current = {
      onSelect: (nodeId) =>
        explorerHandlerCallbacksRef.current.onSelect?.(nodeId),
      onContextMenu: (node, event) =>
        explorerHandlerCallbacksRef.current.onContextMenu?.(node, event),
      onStartRename: (node) =>
        explorerHandlerCallbacksRef.current.onStartRename?.(node),
    };
  }

  /* Caller-owned generation row cache (see buildExplorerFromTree): untouched
     rows keep reference identity across store writes, so the memo'd explorer
     rows skip re-rendering — the recompute below is mostly cache hits. */
  const explorerRowCacheRef = useRef({ rowsByNodeId: new Map() });

  const explorerModel = useMemo(() => {
    const handlers = explorerHandlersRef.current;
    handlers.selectedNodeId = selectedNodeId;
    handlers.relativeNow = relativeNow;
    return buildExplorerFromTree(
      chatStore?.tree || {},
      chatStore?.chatsById || {},
      handlers,
      explorerRowCacheRef.current,
    );
  }, [chatStore, selectedNodeId, relativeNow]);

  const handleNewRoom = useCallback(async () => {
    closeContextMenu();
    try {
      const created = await createRoom({ name: t("rooms.default_name") });
      const roomId = created?.room?.room_id;
      if (roomId) {
        setRoomRenaming({ nodeId: roomNodeId(roomId), value: created.room.name });
      }
    } catch (error) {
      console.error("[side-menu] could not create a chat room:", error);
    }
  }, [closeContextMenu, t]);

  const handleAddAgent = useCallback(async () => {
    closeContextMenu();
    try {
      await requestAddAgent({ newRoomName: t("rooms.default_name") });
    } catch (error) {
      console.error("[side-menu] could not open Add agent:", error);
    }
  }, [closeContextMenu, t]);

  const handleStartRoomRename = useCallback(
    (node) => {
      closeContextMenu();
      if (node?.id) setRoomRenaming({ nodeId: node.id, value: node.label || "" });
    },
    [closeContextMenu],
  );

  const roomExplorer = useMemo(
    () =>
      buildRoomExplorer({
        rooms: roomsState.rooms,
        memberPreviews: roomsState.memberPreviews,
        /* #606: the room on screen counts nothing new (it is being read),
           unless it was marked unread by hand. */
        readingRoomId: inTeams ? roomsState.activeRoomId : null,
        markedUnread: roomsState.markedUnread,
        query: teamsQuery,
        relativeNow,
        handlers: {
          onSelect: openRoom,
          onContextMenu: handleContextMenu,
          onStartRename: handleStartRoomRename,
        },
      }),
    [
      roomsState.rooms,
      roomsState.memberPreviews,
      roomsState.activeRoomId,
      roomsState.markedUnread,
      inTeams,
      teamsQuery,
      relativeNow,
      handleContextMenu,
      handleStartRoomRename,
    ],
  );

  const roomExplorerData = useMemo(() => {
    if (!roomRenaming.nodeId || !roomExplorer.data[roomRenaming.nodeId]) {
      return roomExplorer.data;
    }
    const target = roomExplorer.data[roomRenaming.nodeId];
    const finish = async (value) => {
      setRoomRenaming({ nodeId: null, value: "" });
      const name = String(value ?? "").trim();
      if (name && name !== target.label) {
        try {
          await renameRoom(target.roomId, name);
        } catch (error) {
          console.error("[side-menu] could not rename the chat room:", error);
        }
      }
    };
    return {
      ...roomExplorer.data,
      [roomRenaming.nodeId]: {
        ...target,
        component: ({ node }) => (
          <RenameRow
            node={node}
            initialValue={roomRenaming.value}
            onConfirm={finish}
            onCancel={() => setRoomRenaming({ nodeId: null, value: "" })}
            isDark={isDark}
          />
        ),
      },
    };
  }, [roomExplorer.data, roomRenaming, isDark]);

  const activeTeamsRoom = activeRoomId
    ? roomsState.rooms.find((room) => room.room_id === activeRoomId) || null
    : null;

  const contextMenuItems = useMemo(
    () =>
      contextMenu.node?.entity === "agent" ||
      (!contextMenu.node && contextMenu.scope === "teams")
        ? buildTeamsContextMenuItems({
            node: contextMenu.node,
            roomsAvailable: roomsState.available,
            activeRoom: activeTeamsRoom,
            onNewRoom: handleNewRoom,
            onAddAgent: handleAddAgent,
            onOpenAgent: (node) => {
              closeContextMenu();
              openAgent(node.agentId);
            },
            onEditAgent: (node, field) => {
              closeContextMenu();
              openAgent(node.agentId, { edit: field });
            },
            onAddAgentToRoom: (node, room) => {
              closeContextMenu();
              roomsClient
                .addAgentToRoom(room.room_id, node.agentId)
                .then(() => reloadTeamsAccounts())
                .catch((error) =>
                  console.error("[side-menu] could not add the agent to the room:", error),
                );
            },
            t,
          })
        : contextMenu.node?.entity === "room"
        ? buildRoomContextMenuItems({
            node: contextMenu.node,
            onOpen: (node) => {
              closeContextMenu();
              openRoom(node.roomId);
            },
            onRename: handleStartRoomRename,
            /* #606: has unread → Mark as Read; otherwise Mark as Unread. */
            hasUnread:
              (roomsState.rooms.find((room) => room.room_id === contextMenu.node.roomId)
                ?.unread_count || 0) > 0,
            onToggleRead: (node, read) => {
              closeContextMenu();
              setRoomRead(node.roomId, read).catch((error) =>
                console.error("[side-menu] could not change the room's read state:", error),
              );
            },
            onDelete: (node) => {
              closeContextMenu();
              setConfirmDelete({ open: true, node });
            },
            t,
          })
        : buildSideMenuContextMenuItems({
        node: contextMenu.node,
        clipboard,
        chatStore,
        setChatStore,
        handleStartRename,
        setClipboard,
        setConfirmDelete,
        onInspectMemory: handleInspectMemory,
        onExport: handleExport,
        onImport: handleImport,
        t,
      }),
    [
      contextMenu.node,
      contextMenu.scope,
      closeContextMenu,
      handleStartRoomRename,
      roomsState.available,
      roomsState.rooms,
      activeTeamsRoom,
      handleNewRoom,
      handleAddAgent,
      reloadTeamsAccounts,
      clipboard,
      chatStore,
      handleStartRename,
      setChatStore,
      handleInspectMemory,
      handleExport,
      handleImport,
      t,
    ],
  );

  const explorerData = useMemo(() => {
    const nextData = { ...explorerModel.data };

    Object.entries(nextData).forEach(([nodeId, node]) => {
      if (node?.entity !== "chat" || node?.chatKind !== "character") {
        return;
      }

      nextData[nodeId] = {
        ...node,
        component: ({ node: componentNode, depth, isExpanded }) => (
          <CharacterChatRow
            node={componentNode}
            depth={depth}
            isExpanded={isExpanded}
            isDark={isDark}
            theme={theme}
            characterAvailability={
              characterAvailabilityMap[componentNode.characterId] || ""
            }
          />
        ),
      };
    });

    if (renaming.nodeId && nextData[renaming.nodeId]) {
      nextData[renaming.nodeId] = {
        ...nextData[renaming.nodeId],
        component: ({ node }) => (
          <RenameRow
            node={node}
            initialValue={renaming.value}
            onConfirm={handleConfirmRename}
            onCancel={handleCancelRename}
            isDark={isDark}
          />
        ),
      };
    }

    return nextData;
  }, [
    explorerModel.data,
    renaming.nodeId,
    renaming.value,
    handleConfirmRename,
    handleCancelRename,
    isDark,
    theme,
    characterAvailabilityMap,
  ]);

  const { filteredData, filteredRoot } = useMemo(
    () => filter_explorer_data(explorerData, searchQuery),
    [explorerData, searchQuery],
  );

  /* Message search (#592): what a hit says about where it is, and picking
     it opens that chat or room at the message. A hit whose chat or room is
     gone says null and is left out. */
  const chatsByIdRef = useRef(null);
  chatsByIdRef.current = chatStore?.chatsById || {};
  const chatNodesByIdRef = useRef(null);
  chatNodesByIdRef.current = chatStore?.tree?.nodesById || {};
  const describeChatHit = useCallback((hit) => {
    const chat = chatsByIdRef.current[hit.chatId];
    return chat ? String(chat.title || "") : null;
  }, []);
  const handlePickChatHit = useCallback(
    (hit) => {
      const node = Object.values(chatNodesByIdRef.current).find(
        (entry) => entry?.entity === "chat" && entry.chatId === hit.chatId,
      );
      if (!node) return;
      requestMessageFocus({ scope: "chat", chatId: hit.chatId, messageId: hit.messageId });
      handleSelectNode(node.id);
    },
    [handleSelectNode],
  );
  const roomsByIdRef = useRef(null);
  roomsByIdRef.current = new Map(roomsState.rooms.map((room) => [room.room_id, room]));
  const describeRoomHit = useCallback(
    (hit) => {
      const room = roomsByIdRef.current.get(hit.room_id);
      if (!room) return null;
      const sender =
        hit.sender_member_id && hit.sender_member_id === room.owner_member_id
          ? t("rooms.quote.you")
          : hit.sender_name;
      return sender ? `${room.name} · ${sender}` : room.name;
    },
    [t],
  );
  const handlePickRoomHit = useCallback((hit) => {
    requestMessageFocus({
      scope: "room",
      roomId: hit.room_id,
      seq: hit.seq,
      threadRoot: hit.thread_root,
    });
    openRoom(hit.room_id);
  }, []);

  const trail = titleBarTrail(reserveDarwinTrafficLights, inTeams && !!activeRoom);
  const breadcrumb = (
    <SideMenuBreadcrumb
      isDark={isDark}
      crumbs={
        inAgents
          ? [
              { key: "home", icon: "home_door", label: t("side_menu.home"), onClick: () => switchMode("chat") },
              /* Three levels, like Teams: Home › Agent Builder › the open
                 Agent or Workflow (and any graph drilled into after it). */
              {
                key: "agents",
                icon: "bot",
                label: t("side_menu.agents"),
                /* Back to the Agent Builder's home page (#484). */
                onClick: agentsDrillTrail ? requestAgentsHome : undefined,
              },
              ...(agentsDrillTrail ? drillTrailCrumbs(agentsDrillTrail) : []),
            ]
          : inStore
            ? [
                { key: "home", icon: "home_door", label: t("side_menu.home"), onClick: () => switchMode("chat") },
                ...storeBreadcrumbCrumbs({ nav: storeNav, t }),
              ]
          : inTeams
            ? [
                { key: "home", icon: "home_door", label: t("side_menu.home"), onClick: () => switchMode("chat") },
                /* Teams, then the open room by name, the way the Agent
                   Builder names the agent it has open; Teams goes back
                   to Teams' home. */
                {
                  key: "teams",
                  icon: "chat_room",
                  label: t("side_menu.teams"),
                  onClick: activeRoom || teamsAgent ? closeRoom : undefined,
                },
                ...(activeRoom
                  ? [
                      {
                        key: "room",
                        icon: "chat_room",
                        label: activeRoom.name || t("rooms.default_name"),
                        showLabel: true,
                      },
                    ]
                  : teamsAgent
                    ? [
                        {
                          key: "agent",
                          icon: "user",
                          label: teamsAgent.display_name || "",
                          showLabel: true,
                        },
                      ]
                    : []),
              ]
            : [{ key: "home", icon: "home_door", label: t("side_menu.home") }]
      }
    />
  );

  return (
    <div style={{ position: "absolute", inset: 0, zIndex: Z.APP_CHROME_TOP, pointerEvents: "none" }}>
      <Button
        prefix_icon={onFragment === "main" ? "side_menu_left" : "side_menu_close"}
        ariaLabel={onFragment === "main" ? "Open sidebar" : "Close sidebar"}
        style={{
          position: "absolute",
          top: 25,
          transform: "translate(-50%, -50%)",
          left: trail.toggleLeft,
          fontSize: 14,
          marginLeft: 12,
          color: onFragment === "main" ? `var(--pupu-text, ${theme?.color || "rgba(255, 255, 255, 0.92)"})` : undefined,
          WebkitAppRegion: "no-drag",
          pointerEvents: "auto",
          zIndex: Z.CONTENT_RAISED,
        }}
        onClick={() => setOnFragment(onFragment === "main" ? "side_menu" : "main")}
      />
      {/* Keep just one navigation landmark. Its buttons take clicks, leaving
          the unused title-bar space draggable and the member chip clear. */}
      {onFragment === "main" && (
        <div
          data-placement="title-bar"
          style={{
            position: "absolute",
            top: TOP_BAR_HEIGHT / 2,
            transform: "translateY(-50%)",
            left: trail.left,
            width: trail.width,
            maxWidth: `calc(100% - ${trail.left + 180}px)`,
            zIndex: Z.CONTENT_RAISED,
          }}
        >
          {breadcrumb}
        </div>
      )}
    <div
      style={{
        transition: sideMenuResizing ? "none" : "width 0.3s ease",
        position: "absolute",
        top: 0,
        left: 0,
        bottom: 0,
        width: onFragment === "side_menu"
          ? (inAgents ? agentsSidebarWidthCss(sideMenuWidth) : sideMenuWidthCss(sideMenuWidth))
          : 0,
        backgroundColor: sideMenuBackgroundColor,
        "--pupu-explorer-selection": "var(--pupu-sidebar-selection, var(--pupu-accent-tint))",
        "--pupu-explorer-selection-text": "var(--pupu-sidebar-selection-text, var(--pupu-text))",
        backdropFilter: sidebarFilter,
        WebkitBackdropFilter: sidebarFilter,
        ...(!resizingAgentsSidebar && SURFACE_DITHER_STYLE),
        ...surface.style,
        display: "flex",
        pointerEvents: "auto",
        flexDirection: "column",
        overflow: "hidden",
        /* The outer shell owns APP_CHROME_TOP; this clipped pane stays below
           the persistent toggle within that same stacking context. */
      }}
    >
      {surface.definition}


      {onFragment === "side_menu" && (
        <div data-placement="sidebar" style={{ position: "absolute", top: 47, left: PANE_PADDING_X, right: PANE_PADDING_X }}>
          {breadcrumb}
        </div>
      )}

      {/* The search field stays put like the breadcrumb above it; only what
          is under it slides. It searches whichever pane is showing, and
          each pane keeps its own query. */}
      <label
        data-testid="side-menu-search"
        /* Same edges as the pane's rows below it (#484): its right edge
           stops where theirs do, clear of the scrollbar's column. */
        style={{
          position: "absolute",
          top: 86,
          left: PANE_PADDING_X,
          right: PANE_PADDING_RIGHT,
          display: "block",
          "--pupu-overlay-hover": "var(--pupu-sidebar-search, var(--pupu-surface))",
          "--pupu-overlay-active": "color-mix(in srgb, var(--pupu-overlay-hover), var(--pupu-accent) 12%)",
          "--pupu-text-faint": "var(--pupu-text-muted)",
        }}
      >
        <Input
          prefix_icon="search"
          always_filled
          no_separator
          value={activeQuery}
          set_value={setActiveQuery}
          placeholder={t("side_menu.search")}
          postfix_component={
            activeQuery ? (
              <div
                style={{
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveQuery("");
                }}
              >
                <Icon
                  src="delete_input"
                  style={{ width: 18, height: 18 }}
                  color={theme?.color || (isDark ? "#CCC" : "#444")}
                />
              </div>
            ) : undefined
          }
          style={{
            fontSize: 13.5,
            height: 36,
            width: "100%",
            boxSizing: "border-box",
            borderRadius: SIDE_MENU_ROW_RADIUS,
            WebkitAppRegion: "no-drag",
            color: "var(--pupu-text)",
            boxShadow: "none",
          }}
        />
      </label>

      <div
        style={{
          position: "absolute",
          top: 130,
          left: 0,
          right: 0,
          bottom: 58,
          overflow: "hidden",
        }}
      >
        <div
          data-testid="side-menu-panes"
          style={{
            display: "flex",
            width: `${PANE_COUNT * 100}%`,
            height: "100%",
            transform: inAgents
              ? paneOffset(1)
              : inTeams
                ? paneOffset(2)
                : inStore
                  ? paneOffset(3)
                  : "translateX(0)",
            transition: "transform 0.32s cubic-bezier(0.32,1,0.32,1)",
          }}
        >
          <div
            aria-hidden={inAgents || inTeams || inStore ? true : undefined}
            data-testid="side-menu-chat-pane"
            className="scrollable"
            data-sb-wall={PANE_SCROLLBAR_WALL}
            style={{
              ...PANE_STYLE,
              visibility: inAgents || inTeams || inStore ? "hidden" : "visible",
            }}
          >
            <div style={PANE_COLUMN_STYLE}>
            <Button
              prefix_icon="pentagon"
              label={t("side_menu.models")}
              onClick={() => {
                setModelProvidersInitialEntry(null);
                setModelProvidersOpen(true);
              }}
              style={sideMenuNavButtonStyle}
            />
            <SideMenuDrillButton
              icon="tool"
              label={t("side_menu.tools")}
              onClick={() => switchMode("store")}
              isDark={isDark}
              testId="side-menu-store-entry"
            />
            <Button
              prefix_icon="folder_2"
              label={t("side_menu.workspaces")}
              onClick={() => setWorkspaceModalOpen(true)}
              style={sideMenuNavButtonStyle}
            />
            <SideMenuDrillButton
              icon="bot"
              label={t("side_menu.agents")}
              onClick={() => switchMode("agents")}
              isDark={isDark}
              testId="side-menu-agents-entry"
            />
            <SideMenuDrillButton
              icon="chat_room"
              label={t("side_menu.teams")}
              onClick={() => switchMode("teams")}
              isDark={isDark}
              testId="side-menu-teams-entry"
            />
            {/* The section title with its action, like the Agents list's:
                New chat lives here, not in the window's top bar. */}
            <div
              data-testid="side-menu-chats-title"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 4,
                padding: "12px 0 4px 9px",
                flexShrink: 0,
              }}
              onContextMenu={handleBackgroundContextMenu}
            >
              <div style={{ flex: 1, ...sideMenuSectionTitleStyle(theme) }}>
                {t("side_menu.chats")}
              </div>
              {/* One + for everything this list can make: it opens the
                  same menu as a right-click on the list's background. */}
              <Button
                prefix_icon="add"
                ariaLabel={t("side_menu.new")}
                style={HEADER_ICON_BUTTON}
                onClick={handleNewMenu}
              />
            </div>
            {/* No scroll of its own: the pane scrolls, buttons and list
                together. It grows into the space left under a short list,
                so a right-click or a drop there still lands on it. */}
            <div
              data-testid="side-menu-chat-list"
              style={{
                flex: "1 0 auto",
                WebkitAppRegion: "no-drag",
              }}
              onContextMenu={handleBackgroundContextMenu}
              onDrop={handleDrop}
              onDragOver={handleDragOver}
            >
              {filteredRoot && filteredRoot.length === 0 ? (
                <div
                  style={{
                    padding: "12px 9px",
                    fontSize: 13,
                    fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
                    color: "var(--pupu-text-muted)",
                    userSelect: "none",
                  }}
                >
                  {t("side_menu.no_chats_found")}
                </div>
              ) : (
                <Explorer
                  data={filteredRoot ? filteredData : explorerData}
                  root={filteredRoot ?? explorerModel.root}
                  default_expanded={
                    filteredRoot ? true : explorerModel.defaultExpanded
                  }
                  draggable={!filteredRoot}
                  on_reorder={handleReorder}
                  row_height={SIDE_MENU_ROW_HEIGHT}
                  row_radius={SIDE_MENU_ROW_RADIUS}
                  style={{ width: "100%", fontSize: SIDE_MENU_FONT_SIZE }}
                  active_node_id={selectedNodeId}
                  context_menu_node_id={
                    contextMenu.visible ? contextMenu.node?.id : undefined
                  }
                />
              )}
              <SideMenuMessageResults
                theme={theme}
                isDark={isDark}
                t={t}
                kind="chat"
                query={inAgents || inTeams || inStore ? "" : searchQuery}
                describeHit={describeChatHit}
                onPick={handlePickChatHit}
                relativeNow={relativeNow}
              />
            </div>
            </div>
          </div>

          <div
            aria-hidden={inAgents ? undefined : true}
            data-testid="side-menu-agents-pane"
            className="scrollable"
            data-sb-wall={PANE_SCROLLBAR_WALL}
            style={{
              ...PANE_STYLE,
              visibility: inAgents ? "visible" : "hidden",
            }}
          >
            {/* The agent list renders here (search, "‹ Chats", actions,
                list), handed over by the Agents workspace. */}
            <div
              ref={setAgentsSidebarSlot}
              data-testid="side-menu-agents-slot"
              style={{ ...PANE_COLUMN_STYLE, WebkitAppRegion: "no-drag" }}
            />
          </div>

          <div
            aria-hidden={inTeams ? undefined : true}
            data-testid="side-menu-teams-scroll"
            className="scrollable"
            data-sb-wall={PANE_SCROLLBAR_WALL}
            style={{
              ...PANE_STYLE,
              visibility: inTeams ? "visible" : "hidden",
            }}
            onContextMenu={handleTeamsBackgroundContextMenu}
          >
            <SideMenuTeamsPane
              theme={theme}
              isDark={isDark}
              t={t}
              query={teamsQuery}
              roomsAvailable={roomsState.available}
              roomData={roomExplorerData}
              roomRoot={roomExplorer.root}
              activeRoomNodeId={activeRoomId ? roomNodeId(activeRoomId) : null}
              activeAgentId={roomsState.activeAgentId}
              agents={teamsAccounts.agents}
              contextMenuNodeId={contextMenu.visible ? contextMenu.node?.id : undefined}
              onNewMenu={handleTeamsNewMenu}
              onAgentContextMenu={handleContextMenu}
              messageResults={
                roomsState.available ? (
                  <SideMenuMessageResults
                    theme={theme}
                    isDark={isDark}
                    t={t}
                    kind="room"
                    query={inTeams ? teamsQuery : ""}
                    describeHit={describeRoomHit}
                    onPick={handlePickRoomHit}
                    relativeNow={relativeNow}
                  />
                ) : null
              }
            />
          </div>

          <div
            aria-hidden={inStore ? undefined : true}
            data-testid="side-menu-store-scroll"
            className="scrollable"
            data-sb-wall={PANE_SCROLLBAR_WALL}
            style={{
              ...PANE_STYLE,
              visibility: inStore ? "visible" : "hidden",
            }}
          >
            <SideMenuStorePane theme={theme} isDark={isDark} t={t} />
          </div>
        </div>
      </div>

      {typeof setSideMenuWidth === "function" && (
        <PanelResizeHandle
          testId="side-menu-resize-handle"
          pillTestId="side-menu-resize-pill"
          isDark={isDark}
          visible={onFragment === "side_menu"}
          style={{ top: 0, bottom: 0, right: 0 }}
          onDragStart={() => {
            resizeStartWidthRef.current = sideMenuWidth;
            resizeWidthRef.current = sideMenuWidth;
            agentsResize.current?.dispose();
            agentsResize.current = inAgents
              ? createLiveResizeWidth(AGENTS_SIDEBAR_DRAG_WIDTH, sideMenuWidth)
              : null;
            if (typeof setSideMenuResizing === "function") {
              setSideMenuResizing(true);
            }
          }}
          onDrag={(dx) => {
            /* No render per move: the CSS variable carries the width, at
               most once a frame. */
            resizeWidthRef.current = clampSideMenuWidth(
              resizeStartWidthRef.current + dx,
            );
            if (agentsResize.current) {
              agentsResize.current.update(resizeWidthRef.current);
              return;
            }
            if (resizeFrameRef.current) return;
            resizeFrameRef.current = requestAnimationFrame(() => {
              resizeFrameRef.current = 0;
              writeSideMenuWidthVar(resizeWidthRef.current);
            });
          }}
          onDragEnd={() => {
            if (resizeFrameRef.current) {
              cancelAnimationFrame(resizeFrameRef.current);
              resizeFrameRef.current = 0;
            }
            writeSideMenuWidthVar(resizeWidthRef.current);
            agentsResize.current?.dispose();
            agentsResize.current = null;
            if (typeof setSideMenuWidth === "function") {
              setSideMenuWidth(resizeWidthRef.current);
            }
            if (typeof setSideMenuResizing === "function") {
              setSideMenuResizing(false);
            }
          }}
        />
      )}

      <Button
        prefix_icon="settings"
        label={t("side_menu.settings")}
        style={{
          ...sideMenuNavButtonStyle,
          width: undefined,
          position: "absolute",
          bottom: 12,
          left: 12,
          marginBottom: 0,
        }}
        onClick={() => setSettingsOpen(true)}
      />

      {/* Lazy modals: loaded on first open, kept mounted for exit animation */}
      <Suspense fallback={<SuspenseFallback fullscreen />}>
        {lazyMountedRef.current.settings && (
          <SettingsModal
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            onOpenModelProviders={(entryId) => {
              setSettingsOpen(false);
              setModelProvidersInitialEntry(
                typeof entryId === "string" ? entryId : null,
              );
              setModelProvidersOpen(true);
            }}
          />
        )}

        {lazyMountedRef.current.workspace && (
          <WorkspaceModal
            open={workspaceModalOpen}
            onClose={() => setWorkspaceModalOpen(false)}
          />
        )}

        {lazyMountedRef.current.modelProviders && (
          <ModelProvidersModal
            open={modelProvidersOpen}
            onClose={() => setModelProvidersOpen(false)}
            initialEntryId={modelProvidersInitialEntry}
          />
        )}

        {lazyMountedRef.current.memory && (
          <MemoryInspectModal
            open={memoryInspect.open}
            sessionId={memoryInspect.sessionId}
            chatTitle={memoryInspect.chatTitle}
            ownerChatId={memoryInspect.ownerChatId}
            onClose={() =>
              setMemoryInspect({
                open: false,
                sessionId: null,
                chatTitle: "",
                ownerChatId: null,
              })
            }
          />
        )}
      </Suspense>

      <ContextMenu
        visible={contextMenu.visible}
        x={contextMenu.x}
        y={contextMenu.y}
        items={contextMenuItems}
        onClose={closeContextMenu}
        isDark={isDark}
      />

      <ConfirmDeleteModal
        open={confirmDelete.open}
        onClose={() => setConfirmDelete({ open: false, node: null })}
        onConfirm={() => {
          const node = confirmDelete.node;
          if (node?.entity === "room") {
            setConfirmDelete({ open: false, node: null });
            deleteRoom(node.roomId).catch((error) =>
              console.error("[side-menu] could not delete the chat room:", error),
            );
            return;
          }
          handleDelete(node);
        }}
        label={confirmDelete.node?.label || ""}
        isDark={isDark}
      />
    </div>
    </div>
  );
};

export default SideMenu;

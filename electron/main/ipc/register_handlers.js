const path = require("path");
const { CHANNELS } = require("../../shared/channels");
const { createSkeletonResourceReply } = require("../../shared/skeleton_resource_transport");
const {
  registerChatStorageHandlers,
  CHAT_STORAGE_SYNC_CHANNELS,
  CHAT_STORAGE_INVOKE_CHANNELS,
  CHAT_STORAGE_ON_CHANNELS,
} = require("../services/chat_storage/register_handlers");
const {
  registerSettingsStorageHandlers,
  SETTINGS_STORAGE_SYNC_CHANNELS,
  SETTINGS_STORAGE_INVOKE_CHANNELS,
} = require("../services/settings_storage/register_handlers");
const {
  registerMemoryVaultHandlers,
  MEMORY_VAULT_INVOKE_CHANNELS,
} = require("../services/memory_vault/register_handlers");
const {
  registerGooseDevHandlers,
  GOOSE_DEV_INVOKE_CHANNELS,
} = require("../services/goose_dev/register_handlers");

// Context / Memory V2 (P0) — invoke/handle ONLY, in its own namespace. Kept
// off the unchain bridge on purpose: this is a small, explicitly enumerated
// capability set, and each entry maps 1:1 to one named unchainService method
// with a fixed Flask route. No generic proxy channel exists.
const CONTEXT_V2_INVOKE_CHANNELS = Object.freeze([
  CHANNELS.CONTEXT_V2.GET_STATUS,
  CHANNELS.CONTEXT_V2.LIST_EVENTS,
  CHANNELS.CONTEXT_V2.READ_CONTENT,
  CHANNELS.CONTEXT_V2.GET_SESSION_HEAD,
  CHANNELS.CONTEXT_V2.REBASE_SESSION,
  CHANNELS.CONTEXT_V2.LIST_SPACES,
  CHANNELS.CONTEXT_V2.GET_TREE,
  CHANNELS.CONTEXT_V2.LIST_ENTRIES,
  CHANNELS.CONTEXT_V2.SEARCH_ENTRIES,
  CHANNELS.CONTEXT_V2.LIST_CANDIDATES,
  CHANNELS.CONTEXT_V2.LIST_JOBS,
  CHANNELS.CONTEXT_V2.LIST_PROMOTIONS,
  CHANNELS.CONTEXT_V2.DECIDE_CANDIDATE,
  CHANNELS.CONTEXT_V2.CREATE_PROMOTION,
  CHANNELS.CONTEXT_V2.DECIDE_PROMOTION,
  CHANNELS.CONTEXT_V2.LIST_CANDIDATE_REVIEWS,
  CHANNELS.CONTEXT_V2.GET_CANDIDATE_REVIEW,
  CHANNELS.CONTEXT_V2.DECIDE_CANDIDATE_REVIEW,
]);

const IPC_HANDLE_CHANNELS = Object.freeze([
  CHANNELS.APP.GET_VERSION,
  // Boot readiness gate — read-only status + one argument-less control verb.
  CHANNELS.BOOT.GET_READINESS,
  CHANNELS.BOOT.RETRY,
  CHANNELS.UPDATE.GET_STATE,
  CHANNELS.UPDATE.CHECK_AND_DOWNLOAD,
  CHANNELS.UPDATE.INSTALL_NOW,
  CHANNELS.UPDATE.GET_AUTO_UPDATE,
  CHANNELS.UPDATE.SET_AUTO_UPDATE,
  CHANNELS.OLLAMA.GET_STATUS,
  CHANNELS.OLLAMA.LIST_INSTALLED_MODELS,
  CHANNELS.OLLAMA.INSTALL,
  CHANNELS.OLLAMA.RESTART,
  CHANNELS.OLLAMA.LIBRARY_SEARCH,
  CHANNELS.OLLAMA.LIBRARY_TAGS,
  CHANNELS.UNCHAIN.GET_STATUS,
  CHANNELS.UNCHAIN.GET_COMPUTER_USE_STATUS,
  CHANNELS.UNCHAIN.SET_COMPUTER_USE_ENABLED,
  CHANNELS.UNCHAIN.SET_COMPUTER_USE_LOCAL_BETA_ENABLED,
  CHANNELS.UNCHAIN.PROBE_COMPUTER_USE_MODEL,
  CHANNELS.UNCHAIN.OPEN_COMPUTER_USE_PRIVACY_SETTINGS,
  CHANNELS.UNCHAIN.GET_MODEL_CATALOG,
  CHANNELS.UNCHAIN.GET_TOOLKIT_CATALOG,
  CHANNELS.UNCHAIN.LIST_TOOL_MODAL_CATALOG,
  CHANNELS.UNCHAIN.GET_SKILL_INVENTORY,
  CHANNELS.UNCHAIN.GET_TOOLKIT_DETAIL,
  CHANNELS.UNCHAIN.LIST_MCP_TOOLKITS,
  CHANNELS.UNCHAIN.INSTALL_MCP_TOOLKIT,
  CHANNELS.UNCHAIN.TEST_CUSTOM_PROVIDER,
  CHANNELS.UNCHAIN.DELETE_MCP_TOOLKIT,
  CHANNELS.UNCHAIN.RELOAD_MCP_TOOLKITS,
  CHANNELS.UNCHAIN.CHECK_MCP_TOOLKIT_HEALTH,
  CHANNELS.UNCHAIN.CONFIGURE_MCP_TOOLKIT,
  CHANNELS.UNCHAIN.START_MCP_OAUTH,
  CHANNELS.UNCHAIN.CANCEL_MCP_OAUTH,
  CHANNELS.UNCHAIN.GET_MCP_OAUTH_STATUS,
  CHANNELS.UNCHAIN.DISCONNECT_MCP_OAUTH,
  CHANNELS.UNCHAIN.LIST_MCP_OAUTH_APPS,
  CHANNELS.UNCHAIN.CONFIGURE_MCP_OAUTH_APP,
  CHANNELS.UNCHAIN.DELETE_MCP_OAUTH_APP,
  CHANNELS.UNCHAIN.LIST_MCP_STORE_METADATA,
  CHANNELS.UNCHAIN.RELOAD_MCP_STORE_METADATA,
  CHANNELS.UNCHAIN.TOOL_CONFIRMATION,
  CHANNELS.UNCHAIN.PENDING_INTERACTION,
  CHANNELS.UNCHAIN.INTERJECT,
  CHANNELS.UNCHAIN.CANCEL_EXECUTION,
  CHANNELS.UNCHAIN.STREAM_ATTACH_V4,
  CHANNELS.UNCHAIN.SET_CHROME_TERMINAL_OPEN,
  CHANNELS.UNCHAIN.SYNC_BUILD_FEATURE_FLAGS_SNAPSHOT,
  CHANNELS.UNCHAIN.PICK_WORKSPACE_ROOT,
  CHANNELS.UNCHAIN.VALIDATE_WORKSPACE_ROOT,
  CHANNELS.UNCHAIN.OPEN_RUNTIME_FOLDER,
  CHANNELS.UNCHAIN.OPEN_LOCAL_FILE,
  CHANNELS.UNCHAIN.SHOW_LOCAL_FILE_IN_FOLDER,
  CHANNELS.UNCHAIN.GET_RUNTIME_DIR_SIZE,
  CHANNELS.UNCHAIN.DELETE_RUNTIME_ENTRY,
  CHANNELS.UNCHAIN.CLEAR_RUNTIME_DIR,
  CHANNELS.UNCHAIN.GET_MEMORY_SIZE,
  CHANNELS.UNCHAIN.GET_CHARACTER_STORAGE_SIZE,
  CHANNELS.UNCHAIN.DELETE_CHARACTER_STORAGE_ENTRY,
  CHANNELS.UNCHAIN.GET_MEMORY_PROJECTION,
  CHANNELS.UNCHAIN.GET_LONG_TERM_MEMORY_PROJECTION,
  CHANNELS.UNCHAIN.REPLACE_SESSION_MEMORY,
  CHANNELS.UNCHAIN.GET_SESSION_MEMORY_EXPORT,
  CHANNELS.UNCHAIN.LIST_SEED_CHARACTERS,
  CHANNELS.UNCHAIN.LIST_CHARACTERS,
  CHANNELS.UNCHAIN.GET_CHARACTER,
  CHANNELS.UNCHAIN.SAVE_CHARACTER,
  CHANNELS.UNCHAIN.DELETE_CHARACTER,
  CHANNELS.UNCHAIN.LIST_RECIPES,
  CHANNELS.UNCHAIN.GET_RECIPE,
  CHANNELS.UNCHAIN.SAVE_RECIPE,
  CHANNELS.UNCHAIN.DELETE_RECIPE,
  CHANNELS.UNCHAIN.LIST_SUBAGENT_REFS,
  CHANNELS.UNCHAIN.SKELETON_RESOURCE_COMMAND,
  CHANNELS.UNCHAIN.PREVIEW_CHARACTER_DECISION,
  CHANNELS.UNCHAIN.BUILD_CHARACTER_AGENT_CONFIG,
  CHANNELS.UNCHAIN.EXPORT_CHARACTER,
  CHANNELS.UNCHAIN.IMPORT_CHARACTER,
  CHANNELS.UNCHAIN.SHOW_SAVE_DIALOG,
  CHANNELS.UNCHAIN.SHOW_OPEN_DIALOG,
  CHANNELS.UNCHAIN.WRITE_FILE,
  CHANNELS.UNCHAIN.READ_FILE,
  CHANNELS.UNCHAIN.SCAN_SKILL_DIR,
  CHANNELS.UNCHAIN.DOWNLOAD_SKILL_REPO,
  CHANNELS.UNCHAIN.INSTALL_SKILL_PACK,
  CHANNELS.UNCHAIN.DELETE_SKILL_PACK,
  CHANNELS.SCREENSHOT.CAPTURE,
  CHANNELS.SCREENSHOT.CHECK_AVAILABILITY,
  ...CONTEXT_V2_INVOKE_CHANNELS,
  ...CHAT_STORAGE_INVOKE_CHANNELS,
  ...SETTINGS_STORAGE_INVOKE_CHANNELS,
  ...MEMORY_VAULT_INVOKE_CHANNELS,
  ...GOOSE_DEV_INVOKE_CHANNELS,
]);

const IPC_ON_CHANNELS = Object.freeze([
  CHANNELS.THEME.SET_BACKGROUND_COLOR,
  CHANNELS.THEME.SET_MODE,
  CHANNELS.WINDOW_STATE.HANDLE_ACTION,
  CHANNELS.WINDOW_STATE.SET_PRESENTATION,
  CHANNELS.UNCHAIN.STREAM_START,
  CHANNELS.UNCHAIN.STREAM_START_V2,
  CHANNELS.UNCHAIN.STREAM_START_V4,
  CHANNELS.UNCHAIN.STREAM_DETACH,
  CHANNELS.UNCHAIN.STREAM_CANCEL,
  CHANNELS.SETTINGS_STORAGE.QUIT_DRAIN_RESULT,
  ...CHAT_STORAGE_ON_CHANNELS,
]);

const IPC_ON_SYNC_CHANNELS = Object.freeze([
  ...CHAT_STORAGE_SYNC_CHANNELS,
  ...SETTINGS_STORAGE_SYNC_CHANNELS,
]);

const MAIN_EVENT_CHANNELS = Object.freeze([
  CHANNELS.BOOT.READINESS_CHANGED,
  CHANNELS.UNCHAIN.STREAM_EVENT,
  CHANNELS.UNCHAIN.RUNTIME_LOG,
  CHANNELS.OLLAMA.INSTALL_PROGRESS,
  CHANNELS.UPDATE.STATE_CHANGED,
  CHANNELS.WINDOW_STATE.LISTENER_EVENT,
  CHANNELS.SETTINGS_STORAGE.QUIT_DRAIN_REQUEST,
  CHANNELS.SETTINGS_STORAGE.QUIT_DRAIN_ABORT,
]);

const registerIpcHandlers = ({ ipcMain, app, services }) => {
  const {
    windowService,
    updateService,
    ollamaService,
    unchainService,
    runtimeService,
    screenshotService,
    chatStorageService,
    settingsStorageService,
    memoryVaultService,
    bootReadinessService,
    gooseDevService,
  } = services;

  registerChatStorageHandlers({ ipcMain, chatStorageService });
  registerSettingsStorageHandlers({ ipcMain, settingsStorageService });
  registerMemoryVaultHandlers({ ipcMain, memoryVaultService });
  // Goose dev mode (PuPu#522 S4): handlers always exist; the service refuses
  // every command while the dev switch is off.
  if (gooseDevService) {
    registerGooseDevHandlers({
      ipcMain,
      gooseDevService,
      readRuntimeToolCatalog: () => unchainService.getMisoToolModalCatalogPayload(),
      // Only PuPu's main window, main frame (as the openbox-offline channels).
      isTrustedSender: (event) => {
        const window = windowService.getMainWindow();
        return Boolean(window && event && event.sender === window.webContents &&
          event.senderFrame === window.webContents.mainFrame);
      },
    });
  }

  ipcMain.on(CHANNELS.THEME.SET_BACKGROUND_COLOR, (_event, color) => {
    windowService.handleThemeSetBackgroundColor(color);
  });

  ipcMain.on(CHANNELS.THEME.SET_MODE, (_event, mode) => {
    windowService.handleThemeSetMode(mode);
  });

  ipcMain.on(CHANNELS.WINDOW_STATE.HANDLE_ACTION, (_event, action) => {
    windowService.handleWindowStateEvent(action);
  });
  ipcMain.on(CHANNELS.WINDOW_STATE.SET_PRESENTATION, (_event, platform) => {
    windowService.handlePlatformPresentation(platform);
  });

  ipcMain.handle(CHANNELS.APP.GET_VERSION, () => app.getVersion());

  /* Boot readiness gate. GET_READINESS is the initial sync the renderer needs
     because READINESS_CHANGED can (and during boot usually does) fire before
     the renderer has subscribed. RETRY takes no arguments by design — it can
     only re-run main's own sidecar start sequence. Both return the same
     fixed-shape projection; neither ever carries a path, port or token. */
  ipcMain.handle(CHANNELS.BOOT.GET_READINESS, () =>
    bootReadinessService.getReadiness(),
  );
  ipcMain.handle(CHANNELS.BOOT.RETRY, async () => bootReadinessService.retry());

  ipcMain.handle(CHANNELS.UPDATE.GET_STATE, () =>
    updateService.getAppUpdateStatePayload(),
  );
  ipcMain.handle(CHANNELS.UPDATE.CHECK_AND_DOWNLOAD, async () =>
    updateService.checkAndDownloadAppUpdate(),
  );
  ipcMain.handle(CHANNELS.UPDATE.INSTALL_NOW, async () =>
    updateService.installDownloadedAppUpdate(),
  );
  ipcMain.handle(CHANNELS.UPDATE.GET_AUTO_UPDATE, () =>
    updateService.getAutoUpdateEnabled(),
  );
  ipcMain.handle(CHANNELS.UPDATE.SET_AUTO_UPDATE, (_event, payload = {}) =>
    updateService.setAutoUpdateEnabled(payload.enabled),
  );

  ipcMain.handle(CHANNELS.OLLAMA.GET_STATUS, () => ollamaService.getStatus());
  ipcMain.handle(CHANNELS.OLLAMA.LIST_INSTALLED_MODELS, async () =>
    ollamaService.listInstalledModels(),
  );
  ipcMain.handle(CHANNELS.OLLAMA.INSTALL, async (event) =>
    ollamaService.installOllama(event),
  );
  ipcMain.handle(CHANNELS.OLLAMA.RESTART, async () =>
    ollamaService.restartOllama(),
  );
  ipcMain.handle(CHANNELS.OLLAMA.LIBRARY_SEARCH, async (_event, payload = {}) =>
    ollamaService.searchLibrary(payload),
  );
  ipcMain.handle(CHANNELS.OLLAMA.LIBRARY_TAGS, async (_event, payload = {}) =>
    ollamaService.fetchLibraryTags(payload),
  );

  ipcMain.handle(CHANNELS.UNCHAIN.GET_STATUS, () =>
    unchainService.getMisoStatusPayload(),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.GET_COMPUTER_USE_STATUS, async () =>
    unchainService.getComputerUseStatusPayload(),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.SET_COMPUTER_USE_ENABLED,
    async (_event, payload = {}) => {
      const enabled = payload?.enabled;
      // Trust boundary: this channel is a privileged runtime override. Require a
      // strict boolean and reject anything else outright — no truthy coercion,
      // so a compromised renderer cannot smuggle enable via "true"/1/{}/etc.
      if (typeof enabled !== "boolean") {
        const error = new Error(
          "set-computer-use-enabled requires a strict boolean `enabled`",
        );
        error.code = "invalid_argument";
        throw error;
      }
      return unchainService.setComputerUseEnabled(enabled);
    },
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.SET_COMPUTER_USE_LOCAL_BETA_ENABLED,
    async (_event, payload = {}) => {
      if (typeof payload?.enabled !== "boolean") {
        const error = new Error(
          "set-computer-use-local-beta-enabled requires a strict boolean `enabled`",
        );
        error.code = "invalid_argument";
        throw error;
      }
      return unchainService.setComputerUseLocalBetaEnabled(payload.enabled);
    },
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.PROBE_COMPUTER_USE_MODEL,
    async (_event, payload = {}) => {
      if (
        typeof payload?.model !== "string" ||
        !payload.model.trim() ||
        typeof payload?.force !== "boolean"
      ) {
        const error = new Error(
          "probe-computer-use-model requires `model` and boolean `force`",
        );
        error.code = "invalid_argument";
        throw error;
      }
      return unchainService.probeComputerUseModel(
        payload.model.trim(),
        payload.force,
      );
    },
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.OPEN_COMPUTER_USE_PRIVACY_SETTINGS,
    async (_event, payload = {}) =>
      unchainService.openComputerUsePrivacySettings(payload?.target),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.GET_MODEL_CATALOG, async () =>
    unchainService.getMisoModelCatalogPayload(),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.GET_TOOLKIT_CATALOG, async () =>
    unchainService.getMisoToolkitCatalogPayload(),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.LIST_TOOL_MODAL_CATALOG, async () =>
    unchainService.getMisoToolModalCatalogPayload(),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.GET_SKILL_INVENTORY,
    async (_event, payload = {}) =>
      unchainService.getMisoSkillInventoryPayload(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.GET_TOOLKIT_DETAIL,
    async (_event, payload = {}) =>
      unchainService.getMisoToolkitDetailPayload(
        payload.toolkitId,
        payload.toolName,
      ),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.LIST_MCP_TOOLKITS, async () =>
    unchainService.listMisoMcpToolkits(),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.INSTALL_MCP_TOOLKIT,
    async (_event, payload = {}) =>
      unchainService.installMisoMcpToolkit(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.TEST_CUSTOM_PROVIDER,
    async (_event, payload = {}) =>
      unchainService.testMisoCustomProvider(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.DELETE_MCP_TOOLKIT,
    async (_event, payload = {}) =>
      unchainService.deleteMisoMcpToolkit(payload.toolkitId),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.RELOAD_MCP_TOOLKITS,
    async (_event, payload = {}) =>
      unchainService.reloadMisoMcpToolkits(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.CHECK_MCP_TOOLKIT_HEALTH,
    async (_event, payload = {}) =>
      unchainService.checkMisoMcpToolkitHealth(payload.toolkitId, payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.CONFIGURE_MCP_TOOLKIT,
    async (_event, payload = {}) =>
      unchainService.configureMisoMcpToolkit(payload.toolkitId, payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.START_MCP_OAUTH,
    async (_event, payload = {}) =>
      unchainService.startMisoMcpOAuth(payload.entryId),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.CANCEL_MCP_OAUTH,
    async (_event, payload = {}) =>
      unchainService.cancelMisoMcpOAuth(payload.state),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.GET_MCP_OAUTH_STATUS,
    async (_event, payload = {}) =>
      unchainService.getMisoMcpOAuthStatus(payload.state),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.DISCONNECT_MCP_OAUTH,
    async (_event, payload = {}) =>
      unchainService.disconnectMisoMcpOAuth(payload.toolkitId),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.LIST_MCP_OAUTH_APPS,
    async () => unchainService.listMisoMcpOAuthApps(),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.CONFIGURE_MCP_OAUTH_APP,
    async (_event, payload = {}) =>
      unchainService.configureMisoMcpOAuthApp(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.DELETE_MCP_OAUTH_APP,
    async (_event, payload = {}) =>
      unchainService.deleteMisoMcpOAuthApp(payload.toolkitId),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.LIST_MCP_STORE_METADATA,
    async () => unchainService.listMisoMcpStoreMetadata(),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.RELOAD_MCP_STORE_METADATA,
    async (_event, payload = {}) =>
      unchainService.reloadMisoMcpStoreMetadata(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.LIST_MCP_STORE_ENTRIES,
    async () => unchainService.listMisoMcpStoreEntries(),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.LIST_MCP_STORE_REGISTRIES,
    async () => unchainService.listMisoMcpStoreRegistries(),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.IMPORT_MCP_STORE_REGISTRY,
    async (_event, payload = {}) =>
      unchainService.importMisoMcpStoreRegistry(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.VALIDATE_MCP_STORE_REGISTRY,
    async (_event, payload = {}) =>
      unchainService.validateMisoMcpStoreRegistry(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.REFRESH_MCP_STORE_REGISTRY,
    async (_event, payload = {}) =>
      unchainService.refreshMisoMcpStoreRegistry(payload.registryId),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.DELETE_MCP_STORE_REGISTRY,
    async (_event, payload = {}) =>
      unchainService.deleteMisoMcpStoreRegistry(payload.registryId),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.APPROVE_MCP_STORE_ENTRY,
    async (_event, payload = {}) =>
      unchainService.approveMisoMcpStoreEntry(payload.entryId, payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.REVOKE_MCP_STORE_ENTRY_APPROVAL,
    async (_event, payload = {}) =>
      unchainService.revokeMisoMcpStoreEntryApproval(payload.entryId, payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.TOOL_CONFIRMATION,
    async (_event, payload = {}) =>
      unchainService.submitMisoToolConfirmation(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.PENDING_INTERACTION,
    async (_event, payload = {}) =>
      unchainService.getMisoPendingInteraction(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.INTERJECT,
    async (_event, payload = {}) => unchainService.submitMisoInterject(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.CANCEL_EXECUTION,
    async (_event, payload = {}) => unchainService.cancelMisoExecution(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.STREAM_ATTACH_V4,
    async (event, payload = {}) =>
      unchainService.attachMisoStreamV4(event, payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.SET_CHROME_TERMINAL_OPEN,
    (_event, payload = {}) => runtimeService.setChromeTerminalOpen(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.SYNC_BUILD_FEATURE_FLAGS_SNAPSHOT,
    (_event, payload = {}) =>
      runtimeService.syncBuildFeatureFlagsSnapshot(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.PICK_WORKSPACE_ROOT,
    async (_event, payload = {}) => runtimeService.pickWorkspaceRoot(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.VALIDATE_WORKSPACE_ROOT,
    (_event, payload = {}) => runtimeService.validateWorkspaceRoot(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.OPEN_RUNTIME_FOLDER,
    async (_event, payload = {}) => runtimeService.openRuntimeFolder(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.OPEN_LOCAL_FILE,
    async (_event, payload = {}) => runtimeService.openLocalFile(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.SHOW_LOCAL_FILE_IN_FOLDER,
    async (_event, payload = {}) => runtimeService.showLocalFileInFolder(payload),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.GET_RUNTIME_DIR_SIZE, (_event, payload = {}) =>
    runtimeService.getRuntimeDirSize(payload),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.DELETE_RUNTIME_ENTRY, (_event, payload = {}) =>
    runtimeService.deleteRuntimeEntry(payload),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.CLEAR_RUNTIME_DIR, (_event, payload = {}) =>
    runtimeService.clearRuntimeDir(payload),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.GET_MEMORY_SIZE, () => {
    const baseMemoryDir = path.join(app.getPath("userData"), "memory");
    const vectorDir = path.join(baseMemoryDir, "qdrant");
    const profileDir = path.join(baseMemoryDir, "long_term_profiles");
    const vectorResult = runtimeService.getRuntimeDirSize({
      dirPath: vectorDir,
    });
    const profileResult = runtimeService.getRuntimeDirSize({
      dirPath: profileDir,
    });
    const vectorTotal = Number(vectorResult.total) || 0;
    const profileTotal = Number(profileResult.total) || 0;
    const error =
      vectorResult.error && profileResult.error
        ? [vectorResult.error, profileResult.error].filter(Boolean).join(",")
        : vectorResult.error || profileResult.error || "";

    return {
      total: vectorTotal + profileTotal,
      vectorTotal,
      profileTotal,
      error,
    };
  });
  ipcMain.handle(CHANNELS.UNCHAIN.GET_CHARACTER_STORAGE_SIZE, () =>
    runtimeService.getCharacterStorageSize(),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.DELETE_CHARACTER_STORAGE_ENTRY,
    (_event, payload = {}) =>
      runtimeService.deleteCharacterStorageEntry(payload),
  );

  ipcMain.handle(
    CHANNELS.UNCHAIN.GET_MEMORY_PROJECTION,
    async (_event, payload = {}) =>
      unchainService.getMisoMemoryProjection(payload.sessionId),
  );

  ipcMain.handle(CHANNELS.UNCHAIN.GET_LONG_TERM_MEMORY_PROJECTION, async () =>
    unchainService.getMisoLongTermMemoryProjection(),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.REPLACE_SESSION_MEMORY,
    async (_event, payload = {}) =>
      unchainService.replaceMisoSessionMemory(payload),
  );

  ipcMain.handle(
    CHANNELS.UNCHAIN.GET_SESSION_MEMORY_EXPORT,
    async (_event, payload = {}) =>
      unchainService.getMisoSessionMemoryExport(payload.sessionId),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.LIST_SEED_CHARACTERS, async () =>
    unchainService.listMisoSeedCharacters(),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.LIST_CHARACTERS, async () =>
    unchainService.listMisoCharacters(),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.GET_CHARACTER, async (_event, payload = {}) =>
    unchainService.getMisoCharacter(payload.characterId),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.SAVE_CHARACTER, async (_event, payload = {}) =>
    unchainService.saveMisoCharacter(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.DELETE_CHARACTER,
    async (_event, payload = {}) =>
      unchainService.deleteMisoCharacter(payload.characterId),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.LIST_RECIPES, async () =>
    unchainService.listMisoRecipes(),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.GET_RECIPE,
    async (_event, payload = {}) =>
      unchainService.getMisoRecipe(payload.recipeName),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.SAVE_RECIPE, async (_event, payload = {}) =>
    unchainService.saveMisoRecipe(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.DELETE_RECIPE,
    async (_event, payload = {}) =>
      unchainService.deleteMisoRecipe(payload.recipeName),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.LIST_SUBAGENT_REFS, async () =>
    unchainService.listMisoSubagentRefs(),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.SKELETON_RESOURCE_COMMAND,
    async (event, command = {}) => createSkeletonResourceReply(() => {
      if (command.action === 'builder_cli_test' || command.action === 'builder_cli_manage') {
        const sender = windowService?.getMainWindow?.()?.webContents;
        if (!sender?.mainFrame || event?.sender !== sender || event.senderFrame !== sender.mainFrame) {
          throw Object.assign(new Error('Open this Agent in the main PuPu window.'), {
            code: 'builder_test_command_refused', status: 403,
          });
        }
      }
      return unchainService.runMisoSkeletonResourceCommand(command.action, command.payload);
    }),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.PREVIEW_CHARACTER_DECISION,
    async (_event, payload = {}) =>
      unchainService.previewMisoCharacterDecision(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.BUILD_CHARACTER_AGENT_CONFIG,
    async (_event, payload = {}) =>
      unchainService.buildMisoCharacterAgentConfig(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.EXPORT_CHARACTER,
    async (_event, payload = {}) =>
      unchainService.exportMisoCharacter(payload.characterId, payload.filePath),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.IMPORT_CHARACTER,
    async (_event, payload = {}) =>
      unchainService.importMisoCharacter(payload.filePath),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.SHOW_SAVE_DIALOG, async (_event, payload = {}) =>
    runtimeService.showSaveDialog(payload),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.SHOW_OPEN_DIALOG, async (_event, payload = {}) =>
    runtimeService.showOpenDialog(payload),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.WRITE_FILE, (_event, payload = {}) =>
    runtimeService.writeFile(payload),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.READ_FILE, (_event, payload = {}) =>
    runtimeService.readFile(payload),
  );
  ipcMain.handle(CHANNELS.UNCHAIN.SCAN_SKILL_DIR, (_event, payload = {}) =>
    runtimeService.scanSkillDir(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.DOWNLOAD_SKILL_REPO,
    (_event, payload = {}) => runtimeService.downloadSkillRepo(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.INSTALL_SKILL_PACK,
    async (_event, payload = {}) =>
      unchainService.installMisoSkillPack(payload),
  );
  ipcMain.handle(
    CHANNELS.UNCHAIN.DELETE_SKILL_PACK,
    async (_event, payload = {}) =>
      unchainService.deleteMisoSkillPack(payload.toolkitId),
  );

  // Context / Memory V2 (P0). Every channel is a fixed 1:1 binding to one
  // explicit unchainService capability — the channel carries no method, path,
  // url or endpoint selector, so a compromised renderer cannot steer the
  // request anywhere the table below does not already allow. Validation of the
  // payload itself (identifiers, pagination, refs, operationId,
  // expectedRevision, allowlisted snake_case bodies) happens inside the
  // service, at the same boundary.
  //
  // Logging policy matches the vault handlers: operation name + stable error
  // CODE only. The payload and error.message are never logged (a Context V2
  // payload can carry user content, and an upstream message can carry a
  // stack).
  const CONTEXT_V2_HANDLERS = Object.freeze([
    [CHANNELS.CONTEXT_V2.GET_STATUS, "getContextV2Status"],
    [CHANNELS.CONTEXT_V2.LIST_EVENTS, "listContextV2Events"],
    [CHANNELS.CONTEXT_V2.READ_CONTENT, "readContextV2Content"],
    [CHANNELS.CONTEXT_V2.GET_SESSION_HEAD, "getContextV2SessionHead"],
    // NOTE: unchainService.deleteContextV2Chat exists and is still used — but
    // ONLY by the main-process chat deletion outbox. It is deliberately not
    // registered as an IPC handler, so no renderer can reach it.
    [CHANNELS.CONTEXT_V2.REBASE_SESSION, "rebaseContextV2Session"],
    [CHANNELS.CONTEXT_V2.LIST_SPACES, "listContextV2Spaces"],
    [CHANNELS.CONTEXT_V2.GET_TREE, "getContextV2Tree"],
    [CHANNELS.CONTEXT_V2.LIST_ENTRIES, "listContextV2Entries"],
    [CHANNELS.CONTEXT_V2.SEARCH_ENTRIES, "searchContextV2Entries"],
    [CHANNELS.CONTEXT_V2.LIST_CANDIDATES, "listContextV2Candidates"],
    [CHANNELS.CONTEXT_V2.LIST_JOBS, "listContextV2Jobs"],
    [CHANNELS.CONTEXT_V2.LIST_PROMOTIONS, "listContextV2Promotions"],
    [CHANNELS.CONTEXT_V2.DECIDE_CANDIDATE, "decideContextV2Candidate"],
    [CHANNELS.CONTEXT_V2.CREATE_PROMOTION, "createContextV2Promotion"],
    [CHANNELS.CONTEXT_V2.DECIDE_PROMOTION, "decideContextV2Promotion"],
    // schema-v4 candidate reviews: read the queue, read one, decide it. There
    // is deliberately no propose/create binding — reviews are produced by a
    // curator job under a lease that never reaches the renderer.
    [
      CHANNELS.CONTEXT_V2.LIST_CANDIDATE_REVIEWS,
      "listContextV2CandidateReviews",
    ],
    [CHANNELS.CONTEXT_V2.GET_CANDIDATE_REVIEW, "getContextV2CandidateReview"],
    [
      CHANNELS.CONTEXT_V2.DECIDE_CANDIDATE_REVIEW,
      "decideContextV2CandidateReview",
    ],
  ]);

  CONTEXT_V2_HANDLERS.forEach(([channel, method]) => {
    ipcMain.handle(channel, async (_event, payload = {}) => {
      try {
        return await unchainService[method](payload);
      } catch (error) {
        console.warn(
          `[context-v2] ${method} failed:`,
          (error && error.code) || "uncoded_error",
        );
        throw error;
      }
    });
  });

  ipcMain.handle(CHANNELS.SCREENSHOT.CAPTURE, () =>
    screenshotService.capture(),
  );
  ipcMain.handle(CHANNELS.SCREENSHOT.CHECK_AVAILABILITY, () =>
    screenshotService.checkAvailability(),
  );

  ipcMain.on(CHANNELS.UNCHAIN.STREAM_START, (event, payload) => {
    unchainService.handleStreamStart(event, payload);
  });

  ipcMain.on(CHANNELS.UNCHAIN.STREAM_START_V2, (event, payload) => {
    unchainService.handleStreamStartV2(event, payload);
  });

  ipcMain.on(CHANNELS.UNCHAIN.STREAM_START_V4, (event, payload) => {
    unchainService.handleStreamStartV4(event, payload);
  });

  ipcMain.on(CHANNELS.UNCHAIN.STREAM_DETACH, (event, payload) => {
    unchainService.handleStreamDetach(event, payload);
  });

  ipcMain.on(CHANNELS.UNCHAIN.STREAM_CANCEL, (event, payload) => {
    unchainService.handleStreamCancel(event, payload);
  });
};

module.exports = {
  registerIpcHandlers,
  CONTEXT_V2_INVOKE_CHANNELS,
  IPC_HANDLE_CHANNELS,
  IPC_ON_CHANNELS,
  IPC_ON_SYNC_CHANNELS,
  MAIN_EVENT_CHANNELS,
};

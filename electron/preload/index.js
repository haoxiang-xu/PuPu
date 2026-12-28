const { contextBridge, ipcRenderer } = require("electron");
const { CHANNELS } = require("../shared/channels");
const { createMisoStreamClient } = require("./stream/unchain_stream_client");
const { createAppInfoBridge } = require("./bridges/app_info_bridge");
const { createAppUpdateBridge } = require("./bridges/app_update_bridge");
const {
  createBootReadinessBridge,
} = require("./bridges/boot_readiness_bridge");
const { createGooseDevBridge } = require("./bridges/goose_dev_bridge");
const { createOllamaBridge } = require("./bridges/ollama_bridge");
const {
  createOllamaLibraryBridge,
} = require("./bridges/ollama_library_bridge");
const { createMisoBridge } = require("./bridges/unchain_bridge");
const { createThemeBridge } = require("./bridges/theme_bridge");
const { createWindowStateBridge } = require("./bridges/window_state_bridge");
const { createScreenshotBridge } = require("./bridges/screenshot_bridge");
const {
  createChatStorageBridge,
} = require("./bridges/chat_storage_bridge");
const {
  createSettingsStorageBridge,
} = require("./bridges/settings_storage_bridge");
const {
  createMemoryVaultBridge,
} = require("./bridges/memory_vault_bridge");
const {
  createContextV2Bridge,
} = require("./bridges/context_v2_bridge");
const {
  createRunBundleStorageBridge,
} = require("./bridges/run_bundle_storage_bridge");
const { createRoomBridge } = require("./bridges/room_bridge");
const { createVoiceBridge } = require("./bridges/voice_bridge");

const runtimeInfo = {
  isElectron: true,
  platform: process.platform,
};

const streamClient = createMisoStreamClient(ipcRenderer);
const UNCHAIN_HTTP_ACCESS_LOG_PATTERN =
  /^\S+ - - \[[^\]]+\] "[A-Z]+ .* HTTP\/\d\.\d" \d{3} -$/;

const isMisoHttpAccessLog = (text) =>
  typeof text === "string" && UNCHAIN_HTTP_ACCESS_LOG_PATTERN.test(text.trim());

ipcRenderer.on(CHANNELS.UNCHAIN.RUNTIME_LOG, (_event, payload = {}) => {
  const level = payload?.level === "stderr" ? "stderr" : "stdout";
  const text = typeof payload?.text === "string" ? payload.text.trim() : "";
  if (!text || isMisoHttpAccessLog(text)) {
    return;
  }

  if (level === "stderr") {
    console.error(`[unchain:error] ${text}`);
    return;
  }

  console.log(`[unchain] ${text}`);
});

contextBridge.exposeInMainWorld("openboxOfflineAPI", {
  status: () => ipcRenderer.invoke("openbox-offline:status"),
  request: (action, payload, engine) => ipcRenderer.invoke("openbox-offline:request", action, payload, engine),
  install: (engine) => ipcRenderer.invoke("openbox-offline:install", engine),
  uninstall: (engine) => ipcRenderer.invoke("openbox-offline:uninstall", engine),
  connect: (engine) => ipcRenderer.invoke("openbox-offline:connect", engine),
  inspect: (engine, modelId) => ipcRenderer.invoke("openbox-offline:inspect", engine, modelId),
  readMedia: (payload) => ipcRenderer.invoke("openbox-offline:media-read", payload),
  prepareMedia: (payload) => ipcRenderer.invoke("openbox-offline:media-prepare", payload),
  skillInventory: (payload) => ipcRenderer.invoke("openbox-offline:skill-inventory", payload),
  skillPreview: (payload) => ipcRenderer.invoke("openbox-offline:skill-preview", payload),
  history: (payload) => ipcRenderer.invoke("openbox-offline:history", payload),
  provenance: () => ipcRenderer.invoke("openbox-offline:provenance"),
  features: () => ipcRenderer.invoke("openbox-offline:features"),
  featuresProvenance: () => ipcRenderer.invoke("openbox-offline:features-provenance"),
  toolsProvenance: () => ipcRenderer.invoke("openbox-offline:tools-provenance"),
});
contextBridge.exposeInMainWorld("runtime", runtimeInfo);
contextBridge.exposeInMainWorld("appInfoAPI", createAppInfoBridge(ipcRenderer));
contextBridge.exposeInMainWorld("appUpdateAPI", createAppUpdateBridge(ipcRenderer));
contextBridge.exposeInMainWorld(
  "bootReadinessAPI",
  createBootReadinessBridge(ipcRenderer),
);
contextBridge.exposeInMainWorld("gooseDevAPI", createGooseDevBridge(ipcRenderer));
contextBridge.exposeInMainWorld("osInfo", {
  platform: process.platform,
});
contextBridge.exposeInMainWorld("ollamaAPI", createOllamaBridge(ipcRenderer));
contextBridge.exposeInMainWorld(
  "ollamaLibraryAPI",
  createOllamaLibraryBridge(ipcRenderer),
);
contextBridge.exposeInMainWorld(
  "unchainAPI",
  createMisoBridge(ipcRenderer, streamClient),
);
contextBridge.exposeInMainWorld("themeAPI", createThemeBridge(ipcRenderer));
contextBridge.exposeInMainWorld(
  "windowStateAPI",
  createWindowStateBridge(ipcRenderer),
);
contextBridge.exposeInMainWorld(
  "screenshotAPI",
  createScreenshotBridge(ipcRenderer),
);
contextBridge.exposeInMainWorld(
  "chatStorageAPI",
  createChatStorageBridge(ipcRenderer),
);
contextBridge.exposeInMainWorld(
  "settingsStorageAPI",
  createSettingsStorageBridge(ipcRenderer),
);
contextBridge.exposeInMainWorld(
  "memoryVaultAPI",
  createMemoryVaultBridge(ipcRenderer),
);
contextBridge.exposeInMainWorld(
  "contextV2API",
  createContextV2Bridge(ipcRenderer),
);
contextBridge.exposeInMainWorld(
  "runBundleStorageAPI",
  createRunBundleStorageBridge(ipcRenderer),
);
contextBridge.exposeInMainWorld("roomAPI", createRoomBridge(ipcRenderer));
contextBridge.exposeInMainWorld("voiceAPI", createVoiceBridge(ipcRenderer));

const { install: installTestBridge } = require("./test_bridge_preload");
installTestBridge();

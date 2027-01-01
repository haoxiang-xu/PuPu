const {
  app,
  BrowserWindow,
  dialog,
  shell,
  ipcMain,
  webContents,
  nativeTheme,
  powerMonitor,
  net: electronNet,
  systemPreferences,
  utilityProcess,
} = require("electron");
const path = require("path");
const fs = require("fs");
const { spawn, spawnSync } = require("child_process");
const crypto = require("crypto");
const http = require("http");
const https = require("https");
const net = require("net");

const { createMainWindowService } = require("./window/main_window");
const { createRuntimeService } = require("./services/runtime/service");
const { createOllamaService } = require("./services/ollama/service");
const { createUnchainService } = require("./services/unchain/service");
const { createUpdateService } = require("./services/update/service");
const { createScreenshotService } = require("./services/screenshot/service");
const { createChatStorageService } = require("./services/chat_storage/service");
const {
  createSettingsStorageService,
} = require("./services/settings_storage/service");
const {
  createSettingsQuitCoordinator,
} = require("./services/settings_storage/quit_coordinator");
const {
  createRunBundleStorageService,
} = require("./services/run_bundle_storage/service");
const {
  registerRunBundleStorageHandlers,
} = require("./services/run_bundle_storage/register_handlers");
const { createMemoryVaultService } = require("./services/memory_vault/service");
const { createRoomService } = require("./services/room/service");
const { registerRoomHandlers } = require("./services/room/register_handlers");
const { createVoiceService } = require("./services/voice/service");
const { CHANNELS } = require("../shared/channels");
const { registerVoiceHandlers } = require("./services/voice/register_handlers");
const {
  createVaultSinkExecutors,
} = require("./services/memory_vault/vault_sink_executor");
const {
  probeWindowsVaultSupervisor,
} = require("./services/unchain/windows_vault_supervisor_probe");
const {
  WINDOWS_VAULT_CAPABILITY_CONTAINMENT,
  WINDOWS_VAULT_CAPABILITY_PROTOCOL,
  createWindowsVaultCapabilityReceipt,
} = require("./services/unchain/windows_vault_capability");
const {
  resolveWindowsVaultRuntimeProvenance,
} = require("./services/unchain/windows_vault_provenance");
const {
  createBootReadinessService,
} = require("./services/boot_readiness/service");
const { createTestApiService } = require("./services/test-api");
const { createGooseDevService } = require("./services/goose_dev/service");
const { registerIpcHandlers } = require("./ipc/register_handlers");
const { createOfflineHost } = require("./services/openbox/offline");
const sqlite = require("node:sqlite");

let autoUpdater = null;
try {
  ({ autoUpdater } = require("electron-updater"));
} catch (error) {
  console.warn(
    "[updater] electron-updater is not installed; in-app updates are disabled.",
    error?.message || error,
  );
}

let appIsQuitting = false;

// dev 模式禁用 HTTP 缓存:Electron 会跨 reload 缓存 dev server 的 bundle.js,
// 表现为"代码已重编译、app 刷新后仍跑旧逻辑"(本项目已三次踩坑)。仅影响未打包运行。
if (!app.isPackaged) {
  app.commandLine.appendSwitch("disable-http-cache");
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  appIsQuitting = true;
  app.quit();
} else {
  const windowService = createMainWindowService({
    app,
    BrowserWindow,
    shell,
    fs,
    path,
    nativeTheme,
  });

  const runtimeService = createRuntimeService({
    app,
    dialog,
    shell,
    fs,
    path,
    getMainWindow: windowService.getMainWindow,
  });

  const chatStorageService = createChatStorageService({
    app,
    fs,
    path,
    sqlite,
  });

  const settingsStorageService = createSettingsStorageService({
    app,
    fs,
    path,
    sqlite,
    // Phase 4 (S1): encrypted provider-credential storage. init() runs inside
    // app.whenReady(), so safeStorage's "usable only after ready" precondition
    // is already satisfied by the existing service ordering.
    safeStorage: require("electron").safeStorage,
  });

  // RunBundle v1 accounting owns its tables through a separate connection to
  // settings.db, mirroring Memory Vault's table ownership. It never mutates or
  // migrates the legacy token_usage_records store.
  const runBundleStorageService = createRunBundleStorageService({
    app,
    path,
    sqlite,
  });
  registerRunBundleStorageHandlers({
    ipcMain,
    runBundleStorageService,
  });

  // Multi-participant rooms (#556): a separate rooms.db authority plus the
  // optional loopback Agent Bridge (off until the owner enables it).
  const roomService = createRoomService({ app, fs, path, sqlite, http });
  registerRoomHandlers({ ipcMain, roomService });

  // Memory V2 P0 vault control plane. Shares the settings.db FILE through its
  // own connection but owns only the vault_* tables; init() runs inside
  // app.whenReady() so safeStorage's "usable only after ready" precondition
  // holds here exactly as it does for settingsStorageService.
  const memoryVaultService = createMemoryVaultService({
    app,
    path,
    sqlite,
    safeStorage: require("electron").safeStorage,
    dialog,
    getMainWindow: windowService.getMainWindow,
    http,
  });

  const ollamaService = createOllamaService({
    app,
    shell,
    spawn,
    http,
    https,
    fs,
    path,
    net,
  });

  let vaultSinkExecutorRegistry = null;
  const drainVaultSinkExecutorRegistry = () => {
    const registry = vaultSinkExecutorRegistry;
    vaultSinkExecutorRegistry = null;
    try {
      registry?.abortActive?.();
      registry?.close?.();
    } catch (_error) {
      // A process-exit race cannot reopen a terminal capability latch.
    }
  };

  const productCli = require("./services/openbox/product_cli").createProductCliSource({ app });

  const unchainService = createUnchainService({
    builderComposition: options => require("./services/openbox/builder_composition").createBuilderComposition({
      ...options, isEngineBusy: engine => productCli.inUse(engine),
    }),
    app,
    fs,
    path,
    spawn,
    spawnSync,
    crypto,
    net,
    // Localhost SSE transport is owned by the service's Node adapter.
    shell,
    webContents,
    runtimeService,
    // Phase 4 (S4): main-internal provider-secret reader used by the stream
    // strip+inject seam. Created above (before unchainService), so it is
    // available to inject here just like runtimeService.
    settingsStorageService,
    // Main-internal Vault broker provider + native confirmation state machine.
    // Neither object is exposed over renderer IPC.
    memoryVaultService,
    onWindowsVaultCapabilityLost: () => {
      try {
        void memoryVaultService?.stopSinkBroker?.();
      } catch (_error) {
        // Registry closure remains the synchronous containment action.
      }
      try {
        drainVaultSinkExecutorRegistry();
      } catch (_error) {
        // The service latch remains terminal even if a process exits in-race.
      }
    },
    getAppIsQuitting: () => appIsQuitting,
  });

  // Main-internal only: renderer chat deletion commits a durable outbox row;
  // these targets are invoked later by the background runner. Neither service
  // object nor the runner controls are exposed through chat-storage IPC.
  chatStorageService.configureDeletionTargets({
    unchainService,
    memoryVaultService,
  });

  const updateService = createUpdateService({
    app,
    webContents,
    autoUpdater,
    fs,
    path,
  });

  const screenshotService = createScreenshotService({
    fs,
    path,
    os: require("os"),
    child_process: require("child_process"),
    getMainWindow: windowService.getMainWindow,
  });

  // Boot readiness gate. Observes the sidecar + MCP environment and publishes
  // the projection the renderer's boot overlay holds its gate on. Created here
  // (before registerIpcHandlers) so GET_READINESS always has an authority to
  // answer from, even if start() has not been called yet.
  const bootReadinessService = createBootReadinessService({
    unchainService,
    webContents,
  });

  const testApiService = createTestApiService({
    env: process.env,
    ipcMain,
    portFilePath: path.join(app.getPath("userData"), "test-api-port"),
    getMainWindow: windowService.getMainWindow,
    electron: require("electron"),
  });

  const managedOffline = process.env.PUPU_OPENBOX_MANAGED_OFFLINE === "1" || productCli.enabled;
  const offlineHost = managedOffline
    ? require("./services/openbox/managed_offline").createManagedOfflineHost({ app, openPath: (target) => shell.openPath(target), backendFeatures: unchainService.openboxFeatures,
      ...(process.env.PUPU_OPENBOX_MANAGED_OFFLINE === "1" ? {} : { production:productCli }) })
    : createOfflineHost({ app });
  const cancelCoordinator = require('./services/openbox/cancel_coordinator').createCancelCoordinator();
  const runtimeEvidence = require('./services/openbox/runtime_evidence').createRuntimeEvidence({profileDir:app.getPath('userData')});
  const guarded = (next, final = false) => (action, payload, engine) => action === 'start' && ['codex','claude'].includes(engine) && payload?.chat_id && payload?.run_id
    ? (final ? cancelCoordinator.dispatch(payload, engine, () => next(action,payload,engine)) : cancelCoordinator.guard(payload, engine, () => next(action,payload,engine)))
    : next(action,payload,engine);
  const offlineTools = require("./services/openbox/tools").createPupuTools({
    host: offlineHost, unchain: unchainService, delegate: guarded(offlineHost.request, true),
    settings: settingsStorageService, runtime: runtimeService, memoryVaultService, isCancelled: cancelCoordinator.isCancelled,
    ...(process.env.PUPU_OPENBOX_EFFECTS_QA === '1' ? {recordEffectProvenance:runtimeEvidence.recordEffects} : {}),
  });
  const offlineSkills = require("./services/openbox/skills").createOfflineSkills({ host: offlineHost, unchain: unchainService,
    delegate: guarded(offlineTools.request), resolveRoots: offlineTools.resolveRoots });
  const inspectMediaHelper = () => {
    if (!app.isPackaged || !managedOffline || !offlineHost.enabled) throw new Error("OPENBOX_MEDIA_UNAVAILABLE");
    const root = path.join(process.resourcesPath, "openbox-acp");
    const hashes = require("./services/openbox/offline").verifyBundle(root, true);
    return { binary:path.join(root, "openbox-pdf-pages"), sha256:hashes["openbox-pdf-pages"] };
  };
  const pdfRenderer = async data => {
    return require("./services/openbox/pdf").renderPdfPages({ ...inspectMediaHelper(), data });
  };
  const imageValidator = (data, mime) => require("./services/openbox/pdf").validateImage({ ...inspectMediaHelper(), data }, mime);
  const offlineMedia = require("./services/openbox/media").createOfflineMedia({ delegate: guarded(offlineSkills.request), unchain: unchainService, pdfRenderer, imageValidator, getCapabilities: id => offlineHost.getMediaCapabilities(id) });
  const assertOfflineSender = (event) => {
    const window = windowService.getMainWindow();
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error("Invalid offline OpenBox sender");
    }
  };
  ipcMain.handle("openbox-offline:status", (event) => { assertOfflineSender(event); return managedOffline ? offlineHost.status() : { enabled: offlineHost.enabled, engine: offlineHost.enabled ? offlineHost.engine : null }; });
  ipcMain.handle("openbox-offline:request", async (event, action, payload, engine) => {
    assertOfflineSender(event);
    if (action === 'cancel') return cancelCoordinator.cancel(payload,engine,() => offlineTools.request(action,payload,engine));
    if (action === 'start' && (payload?.tool_choice?.toolkit_ids?.length || payload?.skill_choice)) return cancelCoordinator.start(payload,engine,() => offlineMedia.request(action,payload,engine));
    const result = await offlineMedia.request(action,payload,engine);
    if (action === 'poll' && ['codex','claude'].includes(engine) && payload?.chat_id && payload?.run_id && ['completed','failed','unknown'].includes(result?.state)) cancelCoordinator.retire(payload,engine);
    return result;
  });
  ipcMain.handle("openbox-offline:media-read", (event, payload) => { assertOfflineSender(event); if (!managedOffline || !offlineHost.enabled) throw new Error("Offline media is disabled"); return offlineMedia.read(payload); });
  ipcMain.handle("openbox-offline:media-prepare", (event, payload) => { assertOfflineSender(event); if (!managedOffline || !offlineHost.enabled) throw new Error("Offline media is disabled"); return offlineMedia.prepare(payload); });
  ipcMain.handle("openbox-offline:skill-inventory", (event, payload) => { assertOfflineSender(event); return offlineSkills.inventory(payload); });
  ipcMain.handle("openbox-offline:skill-preview", (event, payload) => { assertOfflineSender(event); return offlineSkills.preview(payload); });
  ipcMain.handle("openbox-offline:install", (event, engine) => { assertOfflineSender(event); if (!managedOffline) throw new Error("Offline install is disabled"); return offlineHost.install(engine); });
  ipcMain.handle("openbox-offline:uninstall", (event, engine) => { assertOfflineSender(event); if (!managedOffline) throw new Error("Offline uninstall is disabled"); return offlineHost.uninstall(engine); });
  ipcMain.handle("openbox-offline:connect", (event, engine) => { assertOfflineSender(event); if (!managedOffline) throw new Error("CLI preview is disabled"); return offlineHost.connect(engine); });
  ipcMain.handle("openbox-offline:inspect", (event, engine, modelId) => { assertOfflineSender(event); if (!managedOffline) throw new Error("CLI preview is disabled"); return offlineHost.inspect(engine, modelId); });
  ipcMain.handle("openbox-offline:history", (event, payload) => { assertOfflineSender(event); return unchainService.openboxOfflineHistory(payload); });
  ipcMain.handle("openbox-offline:provenance", (event) => { assertOfflineSender(event); return unchainService.openboxOfflineProvenance(); });
  ipcMain.handle("openbox-offline:features", (event) => { assertOfflineSender(event); return unchainService.openboxFeatures(); });
  ipcMain.handle("openbox-offline:features-provenance", (event) => { assertOfflineSender(event); return unchainService.openboxFeaturesProvenance(); });
  ipcMain.handle("openbox-offline:tools-provenance", (event) => {
    assertOfflineSender(event);
    if (!offlineHost.pupuTools) throw new Error("CLI tools preview is disabled");
    return unchainService.openboxTools("provenance");
  });

  // Goose dev mode (PuPu#522 S4). Off unless PuPu was launched with
  // PUPU_GOOSE_DEV=1 and ~/.pupu/goose-dev/dev.json is valid; while off it
  // starts nothing and refuses every dev command.
  const gooseDevService = createGooseDevService({
    readSkeletonResource: (resourceId) =>
      unchainService.runMisoSkeletonResourceCommand("get", { resource_id: resourceId }),
  });

  registerIpcHandlers({
    ipcMain,
    app,
    services: {
      gooseDevService,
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
    },
  });

  // Local voice input: SenseVoice in a utilityProcess, model downloaded on
  // first use. Only the main window's top frame may call it.
  const voiceService = createVoiceService({
    app,
    utilityProcess,
    // Chromium's network stack, so the system proxy applies to the download.
    fetchImpl: (url) => electronNet.fetch(url),
    systemPreferences,
    emitInstallProgress: (progress) => {
      const window = windowService.getMainWindow();
      if (window && !window.isDestroyed()) {
        window.webContents.send(CHANNELS.VOICE.INSTALL_PROGRESS, progress);
      }
    },
  });
  registerVoiceHandlers({
    ipcMain,
    voiceService,
    isTrustedSender: (event) => {
      const window = windowService.getMainWindow();
      return Boolean(
        window &&
          event.sender === window.webContents &&
          event.senderFrame === window.webContents.mainFrame,
      );
    },
  });

  // Owned by the startup assembly below so `will-quit` can drain it even if
  // configureSinkExecutors never ran (created-then-failed is still a registry
  // that may hold live worker process groups).
  const settingsQuitCoordinator = createSettingsQuitCoordinator({
    app,
    ipcMain,
    getMainWindow: windowService.getMainWindow,
    getWindowCount: () => BrowserWindow.getAllWindows().length,
  });
  settingsQuitCoordinator.start();

  const stopBackgroundServices = () => {
    appIsQuitting = true;
    // Before stopMiso(), so the readiness poll cannot observe the deliberate
    // shutdown and broadcast a spurious "backend died" to a renderer that is
    // itself on the way out.
    bootReadinessService.stop();
    chatStorageService.stopDeletionOutboxRunner();
    ollamaService.stopOllama();
    unchainService.stopMiso();
    voiceService.stop();
  };

  const stopActiveExecutionsForLifecycle = (reason) => {
    // Suspend is not quit: abort only the active one-shot leases, leaving the
    // permanently-closed registry path reserved for will-quit. The Job's
    // parent watch / kill-on-close remains the Windows containment authority.
    try {
      vaultSinkExecutorRegistry?.abortActive?.();
    } catch (_error) {
      // Lifecycle shutdown continues even if the direct-child signal races.
    }
    void unchainService.stopActiveMisoExecutionsForLifecycle({ reason });
  };

  // before-quit is cancelable by renderer beforeunload. Defer shutdown until
  // will-quit so a failed chat drain cannot leave a still-running app with its
  // sidecars stopped and appIsQuitting stuck true.
  app.on("will-quit", () => {
    void unchainService.closeBuilder();
    offlineMedia.close();
    offlineTools.close();
    offlineHost.close();
    settingsQuitCoordinator.dispose({ abortRenderer: false });
    stopBackgroundServices();
    void testApiService.stop();
    chatStorageService.close();
    runBundleStorageService.close();
    roomService.close();
    settingsStorageService.close();
    // Stops the broker, then SYNCHRONOUSLY SIGKILLs every live Vault worker
    // process group, then closes the DB. will-quit does not await promises, so
    // an async drain would let a worker holding plaintext outlive the app.
    memoryVaultService.close();
    // Goose dev mode: SIGTERM the OpenBox Host (it stops Goose and its
    // workers itself). No-op when dev mode is off or was never used.
    gooseDevService.shutdownNow();
    // Belt-and-braces: covers the case where the registry was created but
    // configureSinkExecutors failed, so the vault never learned about it.
    // close() is idempotent.
    try {
      vaultSinkExecutorRegistry?.close();
    } catch (_error) {
      // Never surface kill details; quit must proceed.
    }
  });

  app.on("second-instance", () => {
    const existingMainWindow = windowService.getMainWindow();
    if (existingMainWindow && !existingMainWindow.isDestroyed()) {
      windowService.focusMainWindow();
      return;
    }
    windowService.createMainWindow();
  });

  app.whenReady().then(async () => {
    if (powerMonitor && typeof powerMonitor.on === "function") {
      powerMonitor.on("suspend", () => {
        stopActiveExecutionsForLifecycle("system_suspend");
      });
    }

    await chatStorageService.init();
    // Must complete before the renderer window exists: the renderer's
    // synchronous bootstrap read depends on it. init() never throws — a broken
    // settings.db puts the service in degraded mode (file left in place).
    await settingsStorageService.init();
    // Independent and degradation-safe: a failed accounting store does not
    // prevent the chat UI from opening, but its writes will fail explicitly.
    await runBundleStorageService.init();
    // Degradation-safe like run bundles: a broken rooms.db disables rooms
    // only. Starts the Agent Bridge if the owner previously enabled it.
    await roomService.init();
    // After settings storage: both open the same file, and vault init() never
    // throws — a broken settings.db degrades the vault (file left in place).
    await memoryVaultService.init();

    // ---- Vault sink worker assembly (order is a security requirement) -----
    //
    //   settings init  →  vault init
    //     →  resolve the worker entrypoint ONCE and freeze it
    //     →  resolve runtime provenance and probe containment
    //     →  build the reviewed executor registry
    //     →  configureSinkExecutors (one-shot, main-only)
    //     →  startSinkBroker (refuses an empty registry)
    //     →  only THEN start the sidecar
    //
    // The sidecar must start last: it is the only broker client, so a sidecar
    // that comes up before the broker is configured would be able to reach a
    // listener that cannot serve it. Every failure below is fail-closed —
    // the broker simply never listens and every vault use dies at
    // vault_sink_unavailable. Logs are static codes only: never a path, a
    // broker URL/key, a payload, or an error message.
    let vaultSinkWorkerEntrypoint = null;
    let windowsVaultProbe = null;
    let windowsVaultProvenance = null;
    let windowsSidecarIdentityInvalid = false;
    try {
      vaultSinkWorkerEntrypoint =
        unchainService.resolveVaultSinkWorkerEntrypoint();
    } catch (error) {
      console.error(
        "[memory-vault] sink worker entrypoint unavailable:",
        error?.code || "vault_worker_unavailable",
      );
    }

    if (vaultSinkWorkerEntrypoint && process.platform === "win32") {
      try {
        windowsVaultProvenance = resolveWindowsVaultRuntimeProvenance({
          app,
          entrypoint: vaultSinkWorkerEntrypoint,
          fs,
          path,
        });
      } catch (error) {
        windowsSidecarIdentityInvalid = app.isPackaged === true;
        unchainService.markWindowsVaultCapabilityLost(
          app.isPackaged === true
            ? "vault_worker_runtime_identity_invalid"
            : "vault_worker_capability_unconfigured",
        );
        console.error(
          "[memory-vault] Windows sidecar identity unavailable:",
          error?.code || "vault_worker_runtime_identity_invalid",
        );
      }
      if (windowsVaultProvenance !== null) {
        try {
        windowsVaultProbe = await probeWindowsVaultSupervisor({
          entrypoint: vaultSinkWorkerEntrypoint,
        });
      } catch (error) {
        windowsVaultProbe = null;
        unchainService.markWindowsVaultCapabilityLost(
          error?.code || "vault_worker_probe_failed",
        );
        console.error(
          "[memory-vault] Windows capability unavailable:",
          error?.code || "vault_worker_capability_unavailable",
        );
      }
      }
    }

    if (
      vaultSinkWorkerEntrypoint &&
      (process.platform !== "win32" ||
        (windowsVaultProbe !== null && windowsVaultProvenance !== null))
    ) {
      try {
        vaultSinkExecutorRegistry = createVaultSinkExecutors({
          command: vaultSinkWorkerEntrypoint.command,
          args: vaultSinkWorkerEntrypoint.args,
          cwd: vaultSinkWorkerEntrypoint.cwd,
          dataDir: vaultSinkWorkerEntrypoint.dataDir,
          mcpRuntimeDir: vaultSinkWorkerEntrypoint.mcpRuntimeDir,
          getOpenboxProvenance: () => unchainService.openboxVaultProvenance(),
          onOpenboxProvenance: runtimeEvidence.record,
          ...(process.platform === "win32"
            ? {
                windowsSinkCapability: {
                  containment: WINDOWS_VAULT_CAPABILITY_CONTAINMENT,
                  enabled_sink_kinds: [
                    "shell_secret_env",
                    "shell_secret_stdin",
                    "mcp_schema_secret",
                  ],
                  protocol: WINDOWS_VAULT_CAPABILITY_PROTOCOL,
                },
                onStructuralFailure: (reason) =>
                  unchainService.markWindowsVaultCapabilityLost(reason),
              }
            : {}),
        });
      } catch (error) {
        vaultSinkExecutorRegistry = null;
        console.error(
          "[memory-vault] sink executors unavailable:",
          error?.code || "vault_worker_unavailable",
        );
      }
    }

    if (vaultSinkExecutorRegistry) {
      try {
        memoryVaultService.configureSinkExecutors(vaultSinkExecutorRegistry);
        await memoryVaultService.startSinkBroker();
        if (process.platform === "win32") {
          unchainService.configureWindowsVaultCapability(
            createWindowsVaultCapabilityReceipt({
              isPackaged: app.isPackaged,
              broker: {
                protocol: WINDOWS_VAULT_CAPABILITY_PROTOCOL,
                sink_kinds: Object.keys(vaultSinkExecutorRegistry.providers),
              },
              capability: {
                containment: WINDOWS_VAULT_CAPABILITY_CONTAINMENT,
                enabled_sink_kinds: [
                  "shell_secret_env",
                  "shell_secret_stdin",
                  "mcp_schema_secret",
                ],
                protocol: WINDOWS_VAULT_CAPABILITY_PROTOCOL,
              },
              probe: windowsVaultProbe,
              provenance: windowsVaultProvenance,
            }),
          );
        }
      } catch (error) {
        try {
          await memoryVaultService.stopSinkBroker?.();
        } catch (_stopError) {
          // Continue with the synchronous worker drain below.
        }
        drainVaultSinkExecutorRegistry();
        // Static code only: never log URL/key, request data or an error message.
        console.error(
          "[memory-vault] sink broker unavailable:",
          error?.code || "vault_broker_unavailable",
        );
      }
    } else {
      console.error(
        "[memory-vault] sink broker unavailable:",
        "vault_sink_unavailable",
      );
    }

    // S6a: clear any leftover skill-pack temp dirs from a prior crashed install.
    runtimeService.sweepLeftoverSkillpackDirs();

    updateService.applyUnsupportedRuntimeMessage();

    ollamaService.startOllama();
    if (windowsSidecarIdentityInvalid) {
      // An untrusted packaged executable must not receive even a Shadow
      // launch. Privacy deletion stays in its durable outbox until a repaired
      // package can be started.
      console.error(
        "[memory-vault] Windows sidecar unavailable:",
        "vault_worker_runtime_identity_invalid",
      );
    } else {
      unchainService.startMiso();
    }
    // Start observing immediately after the sidecar is kicked off and BEFORE
    // the window exists: the boot overlay's whole job is to cover the window
    // that has not been created yet, so the clock must already be running.
    bootReadinessService.start();
    chatStorageService.startDeletionOutboxRunner();

    if (process.platform === "darwin" && app.dock) {
      const dockIconPath = windowService.getPublicAssetPath("logo512.png");
      try {
        const { nativeImage } = require("electron");
        const icon = nativeImage.createFromPath(dockIconPath);
        if (!icon.isEmpty()) {
          app.dock.setIcon(icon);
        }
      } catch {
        // Silently ignore if icon cannot be loaded.
      }
    }

    windowService.createMainWindow();
    updateService.scheduleStartupAutoUpdateCheck();

    const mainWin = windowService.getMainWindow();
    if (mainWin && mainWin.webContents) {
      await testApiService.start({ webContents: mainWin.webContents });
    }

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        windowService.createMainWindow();
      } else {
        windowService.focusMainWindow();
      }
    });
  });

  app.on("window-all-closed", () => {
    stopActiveExecutionsForLifecycle("app_windows_closed");
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
}

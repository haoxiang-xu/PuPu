# IPC Boundary

> Electron Inter-Process Communication architecture in PuPu.

---

## Boundary Model

React renderer code **never** accesses `ipcRenderer` directly. All system access goes through a three-layer bridge architecture:

```
┌──────────────────────────────────────────────────────┐
│ RENDERER (React)                                      │
│   src/SERVICEs/bridges/*_bridge.js                   │
│   Wraps window.*API with timeouts and error handling │
├──────────────────────────────────────────────────────┤
│ PRELOAD (contextBridge)                               │
│   electron/preload/bridges/*_bridge.js               │
│   Factory functions → contextBridge.exposeInMainWorld │
├──────────────────────────────────────────────────────┤
│ MAIN PROCESS                                          │
│   electron/main/ipc/register_handlers.js             │
│   ipcMain.handle / ipcMain.on → service methods      │
│   electron/main/services/*/service.js                │
└──────────────────────────────────────────────────────┘
```

---

## IPC Patterns

### invoke / handle (Request-Response)

Used for operations that return data.

```
Renderer:  ipcRenderer.invoke(channel, payload)  →  Promise<result>
Main:      ipcMain.handle(channel, (event, payload) => result)
```

### send / on (Fire-and-Forget or Events)

Used for one-way messages or continuous events.

```
Renderer → Main:  ipcRenderer.send(channel, payload)
Main → Renderer:  webContents.send(channel, data)
Renderer listens: ipcRenderer.on(channel, callback)
```

---

## Exposed Window APIs

Twelve production global objects are exposed via `contextBridge.exposeInMainWorld`
(plus `window.__pupuTestBridge`, which is exposed only outside production):

| Global | Source Bridge | Purpose |
|--------|-------------|---------|
| `window.runtime` | inline | `{ isElectron: true, platform: string }` |
| `window.osInfo` | inline | `{ platform: string }` |
| `window.appInfoAPI` | `app_info_bridge.js` | App version |
| `window.appUpdateAPI` | `app_update_bridge.js` | Auto-update lifecycle |
| `window.ollamaAPI` | `ollama_bridge.js` | Ollama status, install, restart |
| `window.ollamaLibraryAPI` | `ollama_library_bridge.js` | Model library search |
| `window.unchainAPI` | `unchain_bridge.js` + stream client | Chat, tools, MCP, characters, memory, workspace, files |
| `window.themeAPI` | `theme_bridge.js` | System theme detection |
| `window.windowStateAPI` | `window_state_bridge.js` | Minimize, maximize, close |
| `window.screenshotAPI` | `screenshot_bridge.js` | Capture window screenshot, check availability |
| `window.chatStorageAPI` | `chat_storage_bridge.js` | Bootstrap-read and write chat storage |
| `window.settingsStorageAPI` | `settings_storage_bridge.js` | Bootstrap-read (sendSync) and write App Settings to `settings.db` |

> **Secret-read never crosses IPC.** The main-process decrypted-secret reader
> (`readDecryptedProviderSecret`) is an internal method and is deliberately
> **not** exposed on any channel or bridge. The renderer sends secret
> *descriptors*, never receives raw key values (see Request Flow & Streaming).

---

## Channel Registry

All IPC channels are defined in `electron/shared/channels.js`.

### APP Channels
| Channel | Pattern |
|---------|---------|
| `app:get-version` | invoke/handle |

### CHAT_STORAGE Channels
| Channel | Pattern |
|---------|---------|
| `chat-storage:bootstrap-read` | invoke/handle |
| `chat-storage:write` | invoke/handle |

### SETTINGS_STORAGE Channels

Back the `settings.db` App-Settings store. `bootstrap-read` is the only
synchronous channel (renderer repository needs a snapshot at module-init);
everything else is `invoke/handle` so persistence is acknowledged.

| Channel | Pattern |
|---------|---------|
| `settings-storage:bootstrap-read` | sendSync (synchronous) |
| `settings-storage:migrate-legacy` | invoke/handle |
| `settings-storage:set-namespace` | invoke/handle |
| `settings-storage:delete-namespace` | invoke/handle |
| `settings-storage:token-usage-append` | invoke/handle |
| `settings-storage:token-usage-query` | invoke/handle |
| `settings-storage:token-usage-clear` | invoke/handle |
| `settings-storage:default-toolkits-*` (get/set) | invoke/handle |
| `settings-storage:toolkit-auto-approve-*` | invoke/handle |
| `settings-storage:computer-use-*` (get/set per key) | invoke/handle |
| `settings-storage:mcp-icon-*` (get/set/delete) | invoke/handle |
| `settings-storage:migrate-provider-credentials` | invoke/handle |
| `settings-storage:reset-settings` | invoke/handle |

> The authoritative, exact channel names live in `electron/shared/channels.js`
> under `SETTINGS_STORAGE`; the list above is grouped by store. Secret ciphertext
> is written via the inbound `migrate-provider-credentials` channel (renderer
> hands its own legacy plaintext to main for encryption and only gets a status
> back) — there is **no** channel that reads a stored secret value back out.

### UPDATE Channels
| Channel | Pattern |
|---------|---------|
| `update:get-state` | invoke/handle |
| `update:check-and-download` | invoke/handle |
| `update:install-now` | invoke/handle |
| `update:state-changed` | main→renderer event |
| `update:get-auto-update` | invoke/handle |
| `update:set-auto-update` | invoke/handle |

### OLLAMA Channels
| Channel | Pattern |
|---------|---------|
| `ollama-get-status` | invoke/handle |
| `ollama:list-installed-models` | invoke/handle |
| `ollama-restart` | invoke/handle |
| `ollama:install` | invoke/handle |
| `ollama:install-progress` | main→renderer event |
| `ollama:library-search` | invoke/handle |

### UNCHAIN Channels

**Status & Config:**
| Channel | Pattern |
|---------|---------|
| `unchain:get-status` | invoke/handle |
| `unchain:get-model-catalog` | invoke/handle |
| `unchain:get-toolkit-catalog` | invoke/handle |
| `unchain:list-tool-modal-catalog` | invoke/handle |
| `unchain:get-toolkit-detail` | invoke/handle |
| `unchain:set-chrome-terminal-open` | invoke/handle |
| `unchain:sync-build-feature-flags-snapshot` | invoke/handle |

**Tool:**
| Channel | Pattern |
|---------|---------|
| `unchain:tool-confirmation` | invoke/handle |

**Workspace:**
| Channel | Pattern |
|---------|---------|
| `unchain:pick-workspace-root` | invoke/handle |
| `unchain:validate-workspace-root` | invoke/handle |

**Storage:**
| Channel | Pattern |
|---------|---------|
| `unchain:open-runtime-folder` | invoke/handle |
| `unchain:open-local-file` | invoke/handle |
| `unchain:show-local-file-in-folder` | invoke/handle |
| `unchain:get-runtime-dir-size` | invoke/handle |
| `unchain:delete-runtime-entry` | invoke/handle |
| `unchain:clear-runtime-dir` | invoke/handle |
| `unchain:get-memory-size` | invoke/handle |
| `unchain:get-character-storage-size` | invoke/handle |
| `unchain:delete-character-storage-entry` | invoke/handle |

**Memory:**
| Channel | Pattern |
|---------|---------|
| `unchain:get-memory-projection` | invoke/handle |
| `unchain:get-long-term-memory-projection` | invoke/handle |
| `unchain:replace-session-memory` | invoke/handle |
| `unchain:get-session-memory-export` | invoke/handle |

**Characters:**
| Channel | Pattern |
|---------|---------|
| `unchain:list-seed-characters` | invoke/handle |
| `unchain:list-characters` | invoke/handle |
| `unchain:get-character` | invoke/handle |
| `unchain:save-character` | invoke/handle |
| `unchain:delete-character` | invoke/handle |
| `unchain:preview-character-decision` | invoke/handle |
| `unchain:build-character-agent-config` | invoke/handle |
| `unchain:export-character` | invoke/handle |
| `unchain:import-character` | invoke/handle |

**File I/O:**
| Channel | Pattern |
|---------|---------|
| `unchain:show-save-dialog` | invoke/handle |
| `unchain:show-open-dialog` | invoke/handle |
| `unchain:write-file` | invoke/handle |
| `unchain:read-file` | invoke/handle |

**Streaming:**
| Channel | Pattern |
|---------|---------|
| `unchain:stream:start` | renderer→main (send/on) |
| `unchain:stream:start-v2` | renderer→main (send/on) |
| `unchain:stream:start-v4` | renderer→main (send/on) |
| `unchain:stream:cancel` | renderer→main (send/on) |
| `unchain:stream:event` | main→renderer event |

**Logging:**
| Channel | Pattern |
|---------|---------|
| `unchain:runtime-log` | main→renderer event |

### THEME Channels
| Channel | Pattern |
|---------|---------|
| `theme-set-background-color` | renderer→main (send/on) |
| `theme-set-mode` | renderer→main (send/on) |

### WINDOW STATE Channels
| Channel | Pattern |
|---------|---------|
| `window-state-event-handler` | renderer→main (send/on) |
| `window-state-event-listener` | main→renderer event |

### SCREENSHOT Channels
| Channel | Pattern |
|---------|---------|
| `screenshot:capture` | invoke/handle |
| `screenshot:check-availability` | invoke/handle |

### TEST_BRIDGE Channels

Registered only outside production (dev/test). Backs `window.__pupuTestBridge`
and the dev Test API.

| Channel | Pattern |
|---------|---------|
| `test-bridge:invoke` | renderer→main (send/on) |
| `test-bridge:result` | main→renderer event |
| `test-bridge:log` | main→renderer event |
| `test-bridge:event` | main→renderer event |
| `test-bridge:ready` | renderer→main (send/on) |

> The full, authoritative channel registry (including the MCP toolkit/OAuth/store,
> recipe, and character-storage channels) lives in
> [../api-reference/ipc-channels.md](../api-reference/ipc-channels.md). The UNCHAIN
> list above is an abbreviated overview.

---

## Main Process Services

Services are initialized in `electron/main/index.js`:

| Service | Factory | Responsibilities |
|---------|---------|-----------------|
| `windowService` | `createMainWindowService` | Main window lifecycle, single-instance lock |
| `runtimeService` | `createRuntimeService` | File system, workspace, dialogs |
| `chatStorageService` | `createChatStorageService` | Chat-storage bootstrap-read and write |
| `settingsStorageService` | `createSettingsStorageService` | `settings.db` schema/migration, namespace + structured-store read/write, `safeStorage` secret encryption, MCP-icon assets; `init()` runs before the renderer window is created |
| `ollamaService` | `createOllamaService` | Ollama server lifecycle, model install |
| `unchainService` | `createUnchainService` | Flask sidecar lifecycle, HTTP proxy, SSE relay |
| `updateService` | `createUpdateService` | electron-updater auto-update |
| `screenshotService` | `createScreenshotService` | Window screenshot capture + availability |
| `testApiService` | `createTestApiService` | Dev-only local Test API (non-production) |

### Service Lifecycle

```
app.whenReady()
  → ollamaService.startOllama()
  → unchainService.startMiso()       # Legacy method name; starts the Unchain Flask sidecar on port 5879-5895
  → registerIpcHandlers(services)
  → windowService.createMainWindow()
  → updateService (if supported)

app.before-quit / will-quit
  → ollamaService.stopOllama()
  → unchainService.stopMiso()        # Legacy method name; stops the Unchain Flask sidecar
```

---

## Adding a New IPC Capability

1. **Define channel** in `electron/shared/channels.js`
2. **Create preload bridge** in `electron/preload/bridges/<name>_bridge.js`
3. **Register in preload** in `electron/preload/index.js` via `contextBridge.exposeInMainWorld`
4. **Add IPC handler** in `electron/main/ipc/register_handlers.js`
5. **Implement service** (if needed) in `electron/main/services/<name>/service.js`
6. **Create renderer bridge** in `src/SERVICEs/bridges/<name>_bridge.js`
7. **Add tests** for both preload and main process

---

## Key Rules

- React code **never** imports from `electron`
- All bridge availability must be checked before use (graceful fallback for web mode)
- Timeouts must be set on all bridge calls (3-30s depending on operation)
- Stream channels use `send/on` pattern, not `invoke/handle`
- Auth token for Flask sidecar is a 256-bit hex string, generated per session

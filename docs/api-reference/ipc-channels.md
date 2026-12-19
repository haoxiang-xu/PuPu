# IPC Channels

> Complete registry of all Electron IPC channels.

See [IPC Boundary](../architecture/ipc-boundary.md) for the architecture overview.

---

## Channel Patterns

| Pattern | Direction | Use Case |
|---------|-----------|----------|
| `invoke/handle` | Renderer ↔ Main | Request-response (returns Promise) |
| `send/on` | Renderer → Main | Fire-and-forget commands |
| `webContents.send` | Main → Renderer | Event broadcasts |

---

## All Channels

### APP (1 channel)

| Channel | Pattern | Handler |
|---------|---------|---------|
| `app:get-version` | invoke/handle | Returns app version string |

### CHAT_STORAGE (2 channels)

| Channel | Pattern | Handler |
|---------|---------|---------|
| `chat-storage:bootstrap-read` | invoke/handle | Reads chat storage during startup |
| `chat-storage:write` | invoke/handle | Persists chat storage updates |

### UPDATE (6 channels)

| Channel | Pattern | Handler |
|---------|---------|---------|
| `update:get-state` | invoke/handle | Returns `{ stage, version, progress, error }` |
| `update:check-and-download` | invoke/handle | Triggers update check + download |
| `update:install-now` | invoke/handle | Installs downloaded update + restart |
| `update:state-changed` | main→renderer | Broadcasts update state changes |
| `update:get-auto-update` | invoke/handle | Returns whether auto-update is enabled |
| `update:set-auto-update` | invoke/handle | Sets the auto-update enabled preference |

### OLLAMA (6 channels)

| Channel | Pattern | Handler |
|---------|---------|---------|
| `ollama-get-status` | invoke/handle | Returns Ollama server status |
| `ollama:list-installed-models` | invoke/handle | Lists locally installed models |
| `ollama-restart` | invoke/handle | Restarts Ollama server |
| `ollama:install` | invoke/handle | Downloads + installs Ollama |
| `ollama:install-progress` | main→renderer | Broadcasts install progress |
| `ollama:library-search` | invoke/handle | Searches ollama.com model library |

### UNCHAIN (67 channels)

> `unchain:validate-api-key` is defined as a constant in `channels.js` but has no
> registered handler and is not exposed through any preload bridge. It is a dead
> channel and is intentionally omitted from this registry.

**Status & Config (8):**

| Channel | Pattern |
|---------|---------|
| `unchain:get-status` | invoke/handle |
| `unchain:get-model-catalog` | invoke/handle |
| `unchain:get-toolkit-catalog` | invoke/handle |
| `unchain:list-tool-modal-catalog` | invoke/handle |
| `unchain:get-toolkit-detail` | invoke/handle |
| `unchain:test-custom-provider` | invoke/handle |
| `unchain:set-chrome-terminal-open` | invoke/handle |
| `unchain:sync-build-feature-flags-snapshot` | invoke/handle |

**MCP Toolkits (6):**

| Channel | Pattern |
|---------|---------|
| `unchain:list-mcp-toolkits` | invoke/handle |
| `unchain:install-mcp-toolkit` | invoke/handle |
| `unchain:delete-mcp-toolkit` | invoke/handle |
| `unchain:reload-mcp-toolkits` | invoke/handle |
| `unchain:check-mcp-toolkit-health` | invoke/handle |
| `unchain:configure-mcp-toolkit` | invoke/handle |

**MCP OAuth (6):**

| Channel | Pattern |
|---------|---------|
| `unchain:start-mcp-oauth` | invoke/handle |
| `unchain:get-mcp-oauth-status` | invoke/handle |
| `unchain:disconnect-mcp-oauth` | invoke/handle |
| `unchain:list-mcp-oauth-apps` | invoke/handle |
| `unchain:configure-mcp-oauth-app` | invoke/handle |
| `unchain:delete-mcp-oauth-app` | invoke/handle |

**MCP Store (10):**

| Channel | Pattern |
|---------|---------|
| `unchain:list-mcp-store-metadata` | invoke/handle |
| `unchain:reload-mcp-store-metadata` | invoke/handle |
| `unchain:list-mcp-store-entries` | invoke/handle |
| `unchain:list-mcp-store-registries` | invoke/handle |
| `unchain:import-mcp-store-registry` | invoke/handle |
| `unchain:validate-mcp-store-registry` | invoke/handle |
| `unchain:refresh-mcp-store-registry` | invoke/handle |
| `unchain:delete-mcp-store-registry` | invoke/handle |
| `unchain:approve-mcp-store-entry` | invoke/handle |
| `unchain:revoke-mcp-store-entry-approval` | invoke/handle |

**Tool (1):**

| Channel | Pattern |
|---------|---------|
| `unchain:tool-confirmation` | invoke/handle |

**Workspace (2):**

| Channel | Pattern |
|---------|---------|
| `unchain:pick-workspace-root` | invoke/handle |
| `unchain:validate-workspace-root` | invoke/handle |

**Storage (5):**

| Channel | Pattern |
|---------|---------|
| `unchain:open-runtime-folder` | invoke/handle |
| `unchain:open-local-file` | invoke/handle |
| `unchain:show-local-file-in-folder` | invoke/handle |
| `unchain:get-runtime-dir-size` | invoke/handle |
| `unchain:delete-runtime-entry` | invoke/handle |
| `unchain:clear-runtime-dir` | invoke/handle |
| `unchain:get-memory-size` | invoke/handle |

**Character Storage (2):**

| Channel | Pattern |
|---------|---------|
| `unchain:get-character-storage-size` | invoke/handle |
| `unchain:delete-character-storage-entry` | invoke/handle |

**Memory (4):**

| Channel | Pattern |
|---------|---------|
| `unchain:get-memory-projection` | invoke/handle |
| `unchain:get-long-term-memory-projection` | invoke/handle |
| `unchain:replace-session-memory` | invoke/handle |
| `unchain:get-session-memory-export` | invoke/handle |

**Characters (9):**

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

**Recipes & Sub-Agent References (5):**

| Channel | Pattern |
|---------|---------|
| `unchain:list-recipes` | invoke/handle |
| `unchain:get-recipe` | invoke/handle |
| `unchain:save-recipe` | invoke/handle |
| `unchain:delete-recipe` | invoke/handle |
| `unchain:list-subagent-refs` | invoke/handle |

**File I/O (4):**

| Channel | Pattern |
|---------|---------|
| `unchain:show-save-dialog` | invoke/handle |
| `unchain:show-open-dialog` | invoke/handle |
| `unchain:write-file` | invoke/handle |
| `unchain:read-file` | invoke/handle |

**Streaming (5):**

| Channel | Pattern |
|---------|---------|
| `unchain:stream:start` | renderer→main (send) |
| `unchain:stream:start-v2` | renderer→main (send) |
| `unchain:stream:start-v4` | renderer→main (send) |
| `unchain:stream:cancel` | renderer→main (send) |
| `unchain:stream:event` | main→renderer (event) |

**Logging (1):**

| Channel | Pattern |
|---------|---------|
| `unchain:runtime-log` | main→renderer (event) |

### ROOM (16 channels)

Multi-participant rooms (#556). Separate authority (`userData/rooms.db`) from CHAT_STORAGE. Every payload is a closed `{ schema: "pupu.room.v1", ... }` envelope; every response is `{ ok: true, value }` or `{ ok: false, error: { code, message } }`. The renderer always acts as the room owner and never receives a connector credential. External agents use the [Agent Bridge v1](agent-bridge-v1.md) HTTP API instead.

| Channel | Pattern | Handler |
|---------|---------|---------|
| `room:list-rooms` | invoke/handle | List rooms |
| `room:create-room` | invoke/handle | Create a room and its owner member |
| `room:rename-room` | invoke/handle | Rename a room |
| `room:delete-room` | invoke/handle | Purge a room, its events and credentials |
| `room:list-members` | invoke/handle | Members with role, platform, presence, plus `read_cursors` (member id → acked seq) |
| `room:add-member` | invoke/handle | Add a human or agent member |
| `room:update-member` | invoke/handle | Change display name / avatar |
| `room:remove-member` | invoke/handle | Remove a member, revoking its access |
| `room:revoke-member-access` | invoke/handle | Revoke an agent's credential, keep the member |
| `room:issue-invite` | invoke/handle | One-time pairing code + instruction text |
| `room:list-invites` | invoke/handle | Invites with pending/redeemed/revoked/expired state |
| `room:revoke-invite` | invoke/handle | Revoke a pending invite |
| `room:post-message` | invoke/handle | Post as the owner (idempotent by `client_message_id`) |
| `room:read-events` | invoke/handle | Page the room event log by `seq` |
| `room:get-bridge-status` | invoke/handle | Agent Bridge enabled/running/endpoint |
| `room:set-bridge-enabled` | invoke/handle | Start/stop the loopback Agent Bridge |

### THEME (2 channels)

| Channel | Pattern |
|---------|---------|
| `theme-set-background-color` | renderer→main (send) |
| `theme-set-mode` | renderer→main (send) |

### WINDOW STATE (2 channels)

| Channel | Pattern |
|---------|---------|
| `window-state-event-handler` | renderer→main (send) |
| `window-state-event-listener` | main→renderer (event) |

### SCREENSHOT (2 channels)

| Channel | Pattern |
|---------|---------|
| `screenshot:capture` | invoke/handle |
| `screenshot:check-availability` | invoke/handle |

### TEST_BRIDGE (5 channels)

| Channel | Pattern |
|---------|---------|
| `test-bridge:invoke` | renderer→main (send) |
| `test-bridge:result` | main→renderer (event) |
| `test-bridge:log` | main→renderer (event) |
| `test-bridge:event` | main→renderer (event) |
| `test-bridge:ready` | renderer→main (send) |

---

## Total: 93 channels

Counts reflect documented channels enumerated against `electron/shared/channels.js`.
The `unchain:validate-api-key` constant is a dead channel (no handler, not exposed
in preload) and is excluded from the UNCHAIN count.

| Group | Count |
|-------|-------|
| APP | 1 |
| CHAT_STORAGE | 2 |
| UPDATE | 6 |
| OLLAMA | 6 |
| UNCHAIN | 67 |
| THEME | 2 |
| WINDOW STATE | 2 |
| SCREENSHOT | 2 |
| TEST_BRIDGE | 5 |

---

## Key Files

| File | Role |
|------|------|
| `electron/shared/channels.js` | Channel constant definitions |
| `electron/main/ipc/register_handlers.js` | Handler registration |

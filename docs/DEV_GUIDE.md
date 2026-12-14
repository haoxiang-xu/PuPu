# PuPu Developer Guide

> Unified developer reference for the PuPu desktop AI client.
> Last verified against codebase: 2026-06-19

---

## What is PuPu?

PuPu is a cross-platform desktop AI client built with **React 19 + Electron 40** (frontend) and a **Python Flask sidecar** (`unchain_runtime`) for chat orchestration, memory, workspace context, and character management.

It supports multiple model providers (OpenAI, Anthropic, Gemini via the native Unchain driver, Ollama) and provides features like multi-conversation management, file attachments, tool orchestration, sub-agent delegation, and AI character personas.

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend UI | React 19.1.0, JavaScript (no TypeScript) |
| Desktop Shell | Electron 40.6.0, electron-builder 26.8.1 |
| Backend Sidecar | Python 3.12, Flask |
| Agent Framework | Unchain SDK (Agent, Modules) |
| Vector Memory | Qdrant (optional) |
| Styling | Inline styles (no CSS modules) |
| Routing | Custom mini router (not react-router-dom) |
| Animations | react-spring 10.0.3 |
| 3D | Three.js 0.183.0 |
| Drag & Drop | @dnd-kit |
| Code Highlight | highlight.js 11.9.0 |
| Markdown | react-showdown 2.3.1 |

---

## Project Structure

```
PuPu/
├── src/                          # React application
│   ├── PAGEs/                    # Route-level pages
│   │   ├── chat/                 # Main chat interface
│   │   │   └── hooks/            # Core hooks (use_chat_stream.js)
│   │   └── demo/                 # Demo / mini route
│   ├── COMPONENTs/               # Domain feature components (13 dirs)
│   │   ├── agents/               # Agent orchestration UI
│   │   ├── chat-bubble/          # Message rendering
│   │   ├── chat-header/          # Chat controls
│   │   ├── chat-input/           # Message input + attachments
│   │   ├── chat-messages/        # Message list container
│   │   ├── diff/                 # Diff views
│   │   ├── init-setup/           # First-run wizard
│   │   ├── memory-inspect/       # Memory debug inspector
│   │   ├── settings/             # Global settings UI
│   │   ├── side-menu/            # Conversation tree sidebar
│   │   ├── toolkit/              # Toolkit selection modal
│   │   ├── ui-testing/           # UI testing surface
│   │   └── workspace/            # Workspace folder selection
│   ├── BUILTIN_COMPONENTs/       # Reusable UI primitives (32 dirs)
│   │   ├── mini_react/           # Custom router, storage, hooks
│   │   ├── icon/                 # SVG icon system
│   │   ├── input/                # Input fields
│   │   ├── modal/                # Modal container
│   │   ├── card/                 # Card layout
│   │   ├── code/                 # Code block renderer
│   │   ├── markdown/             # Markdown renderer
│   │   ├── flow_editor/          # Node-based flow editor
│   │   ├── explorer/             # File explorer UI
│   │   └── ...                   # spinner, tag, select, switch, etc.
│   ├── SERVICEs/                 # API facades, storage, bridges
│   │   ├── api.unchain.js        # Unchain API facade
│   │   ├── api.ollama.js         # Ollama API facade
│   │   ├── api.shared.js         # Shared utilities, error class
│   │   ├── api.system.js         # System info APIs
│   │   ├── chat_storage.js       # Chat persistence
│   │   ├── chat_storage/         # Storage internals (5 files)
│   │   ├── settings_repository.js # App Settings repository (settings.db + fallback)
│   │   ├── settings_secret_adapter.js # Provider-secret read/merge (safeStorage-backed)
│   │   ├── bridges/              # Electron IPC bridge wrappers
│   │   ├── system_prompt_sections.js
│   │   ├── feature_flags.js
│   │   └── ...
│   ├── CONTAINERs/               # Context providers
│   │   └── config/               # ThemeContext/LocaleContext/EnvironmentContext/
│   │                             #   NavigationContext + merged ConfigContext
│   └── App.js                    # Root + route definitions
├── electron/                     # Electron desktop layer
│   ├── main/                     # Main process
│   │   ├── index.js              # Service initialization
│   │   ├── ipc/                  # IPC handler registration
│   │   ├── window/               # Main window management
│   │   └── services/             # Runtime, Unchain, Ollama, Update,
│   │                             #   chat_storage, settings_storage
│   ├── preload/                  # Renderer bridge
│   │   ├── index.js              # contextBridge.exposeInMainWorld
│   │   ├── bridges/              # bridge factories (app_info, app_update,
│   │   │                         #   chat_storage, settings_storage, ollama,
│   │   │                         #   ollama_library, screenshot, theme, unchain,
│   │   │                         #   window_state)
│   │   └── stream/               # SSE stream client
│   └── shared/                   # IPC channel constants
├── unchain_runtime/              # Python Flask backend
│   ├── server/                   # Flask application (25 Python files)
│   │   ├── app.py                # Flask factory
│   │   ├── routes.py             # API endpoints (~55KB)
│   │   ├── unchain_adapter.py    # Agent orchestration (~99KB)
│   │   ├── memory_*.py           # Memory subsystem (4 files)
│   │   ├── character_*.py        # Character subsystem (7 files)
│   │   └── route_*.py            # Route modules (6 files)
│   ├── build/                    # Build-time backend artifacts
│   ├── dist/                     # Packaged backend artifacts
│   └── scripts/                  # Build scripts per platform
├── scripts/                      # Build & dev scripts
├── assets/                       # Static assets
├── public/                       # Static web assets
└── docs/                         # This documentation
```

---

## Quick Start

Use Node.js 24.22.1 or a newer 24.x release to install dependencies, run tests,
and build PuPu. The
Electron/extractor toolchain and release CI use this supported baseline.

```bash
# Install dependencies
npm install

# Full development (React + Electron)
npm start

# React-only dev server (port 2907)
npm run start:web

# Python backend standalone
cd unchain_runtime/server && python main.py

# Run tests
npm test                                    # Frontend (Jest)
npm test -- --testPathPattern="chat_storage" # Filtered
cd unchain_runtime/server && python -m pytest tests/ -q --tb=short  # Backend
```

### Build

```bash
npm run build:electron:mac         # macOS ARM64
npm run build:electron:mac:intel   # macOS Intel
npm run build:electron:win         # Windows
npm run build:electron:linux       # Linux
```

> Always run `npm run version:prepare-build` before `react-scripts build`.

---

## Documentation Map

| Document | Covers |
|----------|--------|
| **[Architecture](architecture/)** | |
| [PuPu / Unchain Protocol Atlas](architecture/pupu-unchain-protocols.md) | Current registry for PuPu-internal, PuPu↔Unchain, and Unchain-internal contracts, versions, compatibility paths, and known drift, including skill inventory/activation (CROSS-018) |
| [Request Flow & Streaming](architecture/request-flow-and-streaming.md) | End-to-end chat streaming, V2/V3 stream paths, and the skill-options payload injection (`injectSkillsOptionsIntoPayload`) |
| [Runtime Events V3](architecture/runtime-events-v3.md) | Typed runtime event store, ActivityTree reducer, TraceChain adapter |
| [IPC Boundary](architecture/ipc-boundary.md) | Electron IPC patterns, bridge layers, channel registry |
| [System Prompt V2](architecture/system-prompt-v2.md) | 3-layer prompt override architecture |
| [Context V2 & Memory V2](architecture/context-v2-and-memory-v2.md) | Canonical durable context, Memory V2 admission, execution recovery, and legacy-memory boundary |
| [Context V2 Boundary Contracts](architecture/context-v2-boundary-contracts.md) | CTX-B01…B09 producer/consumer boundary profiles, including the Unchain skill activation block → canonical journal / provider wire (CTX-B09) |
| [Memory System](architecture/memory-system.md) | Embedding resolution, Qdrant integration, session vs long-term memory |
| [Storage Model](architecture/storage-model.md) | Chat persistence, and App Settings authoritative in `settings.db` (SQLite) with a `localStorage` fallback |
| [App Settings → SQLite Migration](architecture/settings-sqlite-migration-plan.md) | Settings SQLite architecture, migration state machine, secret storage boundary |
| [Outbound TLS Trust](architecture/outbound-tls-trust.md) | Trust resolution order (a compatibility contract), `PUPU_TLS_TRUST_SOURCE`, the AST guard, and why the fix does not cover Node |
| **[Data Models](data-models/)** | |
| [Chat Session & Messages](data-models/chat-session-and-messages.md) | Session shape, message shape, attachments, trace frames, subagent meta |
| [Model & Toolkit Catalog](data-models/model-and-toolkit-catalog.md) | Model catalog, toolkit catalog V2, provider structure |
| [Character Spec](data-models/character-spec.md) | Character identity, avatar, schedule, memory profiles |
| [Tree & Explorer](data-models/tree-and-explorer.md) | Folder/chat nodes, tree store, explorer projection |
| **[API Reference](api-reference/)** | |
| [Flask Endpoints](api-reference/flask-endpoints.md) | All HTTP routes on the Python sidecar |
| [IPC Channels](api-reference/ipc-channels.md) | All Electron IPC channels and patterns |
| [Window APIs](api-reference/window-apis.md) | All `window.*API` bridges exposed to React |
| [Agent Bridge v1](api-reference/agent-bridge-v1.md) | Local HTTP API for external agents in multi-participant rooms |
| [Frontend API Facades](api-reference/frontend-api-facades.md) | `api.unchain.js`, `api.ollama.js`, `api.system.js` |
| **[Features](features/)** | |
| [Character System](features/character-system.md) | Personas, schedules, avatars, seeding, import/export |
| [Toolkit & Tool Catalog](features/toolkit-and-tool-catalog.md) | Toolkit discovery, TOML format, tool metadata, auto-approval, and skills (inventory, sources, activation) |
| [Workspace System](features/workspace-system.md) | Named workspaces, per-chat selection, path resolution |
| [Agent Orchestration](features/agent-orchestration.md) | Sub-agent delegation, child-run routing, prompt sections |
| [Attach Panel Layout](features/attach-panel-layout.md) | Movable composer widgets, the "…" overflow menu, arrange mode, persisted order |
| [Platform Presentation](features/platform-presentation.md) | Dev-only switch that presents the UI as macOS / Windows / Linux |
| **[Conventions](conventions/)** | |
| [Project Conventions](conventions/project-conventions.md) | Naming, styling, file org, component patterns, pitfalls |
| [Build & Testing](conventions/build-and-testing.md) | Build pipeline, test commands, CI setup |

---

## Key Architectural Decisions

1. **JavaScript only** - no TypeScript, no PropTypes
2. **Inline styles** - no CSS modules, no styled-components; dark mode via `isDark` from ConfigContext
3. **Custom router** - `BUILTIN_COMPONENTs/mini_react/mini_router.js`, not react-router-dom
4. **Function components only** - no class components
5. **Bridge-isolated IPC** - React never touches `ipcRenderer`; all access through `window.*API`
6. **Layered persistence** - chat storage with size management; App Settings are authoritative in `userData/settings.db` (SQLite, main process) accessed via a renderer settings repository, with `localStorage` as a browser/degraded fallback and read-only dual-keep of legacy keys. Provider secrets are `safeStorage`-encrypted in `settings.db` and injected in the main process
7. **SSE streaming** - Flask sidecar streams V2 frames or V3 runtime events via SSE, relayed through Electron IPC
8. **Unchain SDK** - agent orchestration via Unchain framework with modular prompt composition

---

## High-Risk Pitfalls

- **No TypeScript** - do not introduce `.ts` or `.tsx` files
- **No CSS modules** - inline styles only, using `isDark` from ConfigContext
- **No direct ipcRenderer** - use bridges; renderer code must never import electron
- **No new context providers** - check if ConfigContext covers it first
- **Build order** - run `version:prepare-build` before `react-scripts build`
- **Test sync** - Electron tests have `.js` and `.cjs` variants; keep them in sync
- **Storage writes** - always go through SERVICEs helpers, never direct localStorage from components; App Settings go through the settings repository (SQLite-authoritative), secrets only through the secret adapter, and reset uses a SQL transaction (never `localStorage.clear()`)
- **Toolkit IDs** - use canonical `toolkitId` values (e.g. `core`), not legacy aliases such as `workspace_toolkit`
- **Workspace paths** - never store raw paths in chat sessions; use IDs resolved at stream time
- **Unchain runtime tests** - set `UNCHAIN_SOURCE_PATH` to the pinned wheel's site-packages (e.g. `.venv/lib/python3.12/site-packages`) before running any sidecar test that needs the real Unchain runtime; otherwise `_ensure_unchain_on_path` falls back to the sibling `../unchain/src` checkout, which is never release evidence

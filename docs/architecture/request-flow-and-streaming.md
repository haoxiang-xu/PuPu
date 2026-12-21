# Request Flow & Streaming

> How a user message travels from the React UI to a model provider and back.

---

## End-to-End Request Flow

```
┌─────────────────────────────────────────────────────────────────────┐
│ REACT RENDERER                                                      │
│                                                                     │
│  ChatInterface (src/PAGEs/chat/chat.js)                            │
│    └─ use_chat_stream.js hook                                       │
│         └─ api.unchain.startStreamV2/startStreamV3(payload, handlers) │
│              └─ normalizeUnchainV2Payload(payload)                 │
│                   ├─ injectWorkspaceRootIntoPayload                │
│                   ├─ injectSystemPromptV2IntoPayload               │
│                   ├─ injectMemoryIntoPayload                       │
│                   └─ (secret descriptors, not raw keys — see below)│
│              └─ unchainBridge.startStreamV2/startStreamV3(...)     │
├─────────────────────────────────────────────────────────────────────┤
│ ELECTRON PRELOAD                                                    │
│                                                                     │
│  unchain_stream_client.js                                          │
│    └─ ipcRenderer.send(STREAM_START_V2 or STREAM_START_V3, payload)│
│    └─ ipcRenderer.on(CHANNELS.UNCHAIN.STREAM_EVENT, callback)      │
├─────────────────────────────────────────────────────────────────────┤
│ ELECTRON MAIN                                                       │
│                                                                     │
│  register_handlers.js → unchainService.handleStreamStartV2/V3()    │
│    └─ startMisoStream: decrypt + inject provider secrets from      │
│         settings.db, strip the secret descriptors                  │
│    └─ HTTP POST to Flask /chat/stream/v2 or /chat/stream/v3        │
│    └─ SSE relay: read Flask SSE → webContents.send(STREAM_EVENT)   │
├─────────────────────────────────────────────────────────────────────┤
│ PYTHON FLASK SIDECAR                                                │
│                                                                     │
│  route_chat.py: chat_stream_v2() / chat_stream_v3()                │
│    └─ unchain_adapter.py: stream_chat_events()                     │
│         └─ _UnchainAgent.run() in worker thread                    │
│              └─ Provider SDK (OpenAI / Anthropic / Gemini / Ollama) │
└─────────────────────────────────────────────────────────────────────┘
```

Events flow back through the same path: **Flask SSE → Electron main → IPC → preload stream client → React handlers**.

---

## Payload Injection Chain

Before the payload leaves the renderer, `normalizeUnchainV2Payload()` applies its
injections in order. Non-secret injections read from the **settings repository
memory snapshot** (authoritative in `settings.db`, with a `localStorage` fallback
in browser/degraded mode). Provider secrets are the exception — the renderer no
longer injects raw keys; it emits descriptors and the main process injects the
decrypted values (see step 4).

### 1. Workspace Root Injection (`injectWorkspaceRootIntoPayload`)

Resolves `selectedWorkspaceIds` to absolute paths from the settings repository's
`runtime.workspaces` (authoritative in `settings.db`). Injects:
- `workspaceRoot`: primary workspace path
- `workspace_root`: alias
- `workspace_roots`: array of all selected workspace paths

### 2. System Prompt V2 Injection (`injectSystemPromptV2IntoPayload`)

Applies the 3-layer system prompt architecture (see [System Prompt V2](system-prompt-v2.md)):
- Build defaults -> runtime config -> per-chat overrides
- Injects `system_prompt_v2_sections` into the payload

### 3. Memory Injection (`injectMemoryIntoPayload`)

Reads memory settings from the settings repository's `memory` namespace
(authoritative in `settings.db`) and injects:
- `memory_enabled`: boolean
- `memory_session_id`: string
- `memory_embedding_provider`: `"auto"` | `"openai"` | `"ollama"`
- `memory_embedding_model`: string (optional)
- `memory_long_term_enabled`: boolean
- `memory_long_term_namespace`: string (default: `"pupu:default"`)

### 4. Provider Secret Injection (main process)

Provider API keys are **not** injected in the renderer. Since the secret →
`safeStorage` migration, the flow is split across the process boundary:

- **Renderer (steady state)** attaches a descriptor list
  `options.__pupu_secret_injection = [{ kind, id, channel }]` — no key values,
  no ciphertext. `kind` is `"provider"` for a built-in provider or
  `"custom_provider"` for a user-defined one; the provider name itself is carried
  in `id` (`"openai"` / `"anthropic"` / `"gemini"` for the built-ins, the credential id for a
  custom provider) — so a built-in openai and anthropic descriptor share
  `kind: "provider"` and differ only by `id`. `channel` distinguishes e.g. the
  chat model key (`channel: "model"`) from an OpenAI embedding key
  (`channel: "embedding"`), because one payload can need two different secrets
  (an Anthropic chat model plus an OpenAI embedding key).
- **Main process** — in `startMisoStream` (the single V1/V2/V4 outbound choke
  point) and `replaceMisoSessionMemory`, `readDecryptedProviderSecret` decrypts
  each `(id, channel)` from `settings.db`'s `provider_credentials`, injects the
  key into a fixed field set, and then **strips the descriptor list** before the
  POST. Decryption failure is fail-closed (emit an error, never send keyless).

The steady-state renderer never reads a raw key. Authority is gated:
`authoritative = secretStorageStatus === "available" AND configuredCredentials
includes the id`. During the first-launch transition (or when `safeStorage` is
unavailable / degraded) the renderer falls back to reading the dual-keep legacy
`localStorage` secret so the request payload stays byte-equivalent to the
pre-migration behavior.

Supported remote providers: `openai`, `anthropic`, `gemini`, plus custom providers
(descriptor `kind: "custom_provider"`).

> Legacy plaintext `localStorage` secrets are kept read-only (dual-keep) for
> cross-version rollback; deleting them is a separate N+1 change and is **not**
> done in this phase.

### 5. Skill Options Injection (`injectSkillsOptionsIntoPayload`)

> **Since ticket #291** the composer no longer expands a `/name` skill token
> into a template before the message leaves the renderer: `message === stored
> content === accepted rawText` (`buildComposerSend` in
> `src/PAGEs/chat/hooks/use_chat_stream.js`). The composer sidecar's
> `templateLength` is always `0`, and no `context_composition_hint` is minted
> for skills — `buildContextCompositionHintV2` mints nothing when
> `templateLength <= 0`. Unchain itself resolves `/name` tokens and renders the
> skill catalog; see [Toolkit & Tool Catalog → Skills](../features/toolkit-and-tool-catalog.md#skills).

`injectSkillsOptionsIntoPayload` reads the renderer's cached skill inventory
(`src/SERVICEs/skill_inventory_store.js`) and the `skills` runtime setting,
and injects two option keys into every V4 send:
- `options.skills.include_user_dirs`: boolean, forwarded to the sidecar's
  `build_skills_config` so it can decide whether to scan
  `~/.unchain/skills` / `~/.agents/skills`.
- `options.skill_inventory_revision`: the last inventory revision the
  renderer fetched, unless the caller already set one explicitly. `route_chat`
  compares it against a freshly resolved inventory for the same
  workspace/settings and refuses the send with `409 skill_inventory_stale`
  when they differ — fresh sends only; a send with no revision (a
  programmatic send) skips the check.

---

## Stream Protocols

PuPu currently has two active stream protocols:

| Protocol | Endpoint | Renderer entry | Payload type | Frontend state path |
|----------|----------|----------------|--------------|---------------------|
| V2 | `/chat/stream/v2` | `startStreamV2` | `event: frame` TraceFrame payloads | direct `onFrame` handling in `use_chat_stream.js` |
| V3 | `/chat/stream/v3` | `startStreamV3` | `event: runtime_event` typed runtime events | `RuntimeEventStore -> ActivityTree -> TraceChain adapter` |

The chat hook chooses V3 by default when the bridge exposes `startStreamV3`.
Otherwise it falls back to V2.

See [Runtime Events V3](runtime-events-v3.md) for the service-layer state model.

### Secret redaction at the sidecar egress (#250)

Every chat SSE frame leaves the sidecar through `route_chat._sse_event`. It
scrubs display content using the process-local secret registry and the current
request's credentials. Electron's relay, its V4 replay buffer, the renderer,
and the persisted chat consume the resulting frames.

- **Exact values on frame content.** Registered values and their supported
  encodings in display strings or open tool-data keys become `[REDACTED]`.
  Closed envelope keys, protocol identities, event order, and frame count are
  preserved. A request with an empty redaction view produces byte-identical
  output.
- **Split deltas.** `StreamDeltaHoldback` keeps back the tail of a streamed
  `step.delta` (V4) or `token_delta` (V2) that could still begin a registered
  value. The matcher retains the original undecided suffix so shorter matches
  cannot hide a pending longer one. An interruption from a different stream
  or a non-delta frame flushes the held delta. Consecutive deltas of one
  stream concatenate to the redacted source text.
- **Error terminals.** `_normalize_stream_error` also scrubs credential
  *shapes*: `Bearer …`, `api_key=…` and URL query credentials such as `?key=`.
  That shape scrubbing is never applied to ordinary frame content.
- **Request scope.** V2 and V4 validate UTF-8 credential options and cap their
  combined size at 8 KiB. These values are visible to the current request's
  redactor from its first frame, including cold resume. Credentials resolved
  by the provider or MCP runtime continue to use the shared registry, and the
  pending interaction lookup uses that registry for display data.

Residual: the registry is memory-only. A pending-interaction lookup made after
a sidecar restart, before any new run, has nothing registered yet.
The #250 boundary record applies to this implementation. BC-001 and BC-002
preserve the closed stream and terminal metadata, BC-003 applies to contiguous
deltas, and BC-005 reports pending interaction display content. Under BC-004
and SEQ-001, a request's validated options are used before its first frame and
discarded at the end of that request. The process registry remains available
to later requests for credentials resolved by the runtime. The sidecar tests
exercise these transitions against the pinned Unchain wheel and check closed
envelope parity, cold resume, and request isolation.

---

## SSE Stream Protocol (V3)

V3 uses the same SSE transport but sends typed runtime events.

### Event Types

| Event | Description |
|-------|-------------|
| `runtime_event` | Carries a `schema_version: "v3"` RuntimeEvent |
| `error` | Top-level stream error |
| `done` | Stream termination signal plus diagnostics |

### RuntimeEvent Shape

```javascript
{
  schema_version: "v3",
  event_id: string,
  type: string,
  timestamp: string,
  session_id: string,
  run_id: string,
  agent_id: string,
  turn_id?: string | null,
  links: {
    parent_run_id?: string,
    tool_call_id?: string,
    input_request_id?: string,
  },
  visibility: "user" | "debug",
  payload: {},
  metadata: {},
}
```

The accepted event types are listed in
[Runtime Events V3](runtime-events-v3.md#event-types).

---

## SSE Stream Protocol (V2)

The Flask sidecar streams events using Server-Sent Events (SSE). V2 uses a frame-based protocol.

### Frame Structure

Each SSE line follows `event: <type>\ndata: <json>\n\n`.

### Event Types

| Event | Description |
|-------|------------|
| `frame` | Primary event type carrying typed payload |
| `error` | Top-level stream error |
| `done` | Stream termination signal |

### Frame Types (within `event: frame`)

| `type` field | Stage | Description |
|-------------|-------|-------------|
| `stream_started` | lifecycle | Stream initialized; carries `thread_id`, `model` |
| `token_delta` | stream | Token text fragment; carries `delta` |
| `request_messages` | model | Model request/messages were prepared |
| `response_received` | model | Model response received |
| `tool_call` | tool | Tool invocation begins; carries `tool_name`, `toolkit_id`, arguments |
| `tool_result` | tool | Tool invocation ends; carries `tool_name`, `toolkit_id`, result |
| `tool_call` with `confirmation_id` | tool/input | Requires user confirmation or human input |
| `memory_save` | memory | Memory write event |
| `memory_recall` | memory | Memory retrieval event |
| `subagent_started` | subagent | Child run started; carries `child_run_id`, `subagent_id`, `mode`, `template` |
| `subagent_completed` | subagent | Child run completed; carries `child_run_id`, `status` |
| `subagent_failed` | subagent | Child run failed |
| `reasoning` | stream | Model reasoning/thinking content |
| `observation` | stream | Agent observation content |
| `done` | lifecycle | Stream completed normally |
| `error` | lifecycle | Stream error; carries `code`, `message` |

### Tool Confirmation Flow

When a tool requires confirmation, or when `ask_user_question` needs human input:

1. Backend sends a `tool_call` frame with `confirmation_id`
2. Backend blocks on `threading.Event.wait()` until confirmation received
3. Frontend displays confirmation UI via `toolConfirmationUiStateById`
4. User approves/denies → `api.unchain.respondToolConfirmation({ confirmation_id, approved })`
5. Backend unblocks and continues or cancels

### Continuation Flow

When the agent wants to continue after a tool result:

1. Backend sends a continuation request frame
2. Frontend sets `pendingContinuationRequest` state
3. User can approve continuation or cancel
4. Response sent back via similar mechanism

---

## V1 Stream Protocol (Legacy)

The V1 protocol uses simple event types:

| Event | Data |
|-------|------|
| `meta` | `{ model, thread_id, ... }` |
| `token` | `{ delta: "text" }` |
| `done` | `{ result, ... }` |
| `error` | `{ code, message }` |

> V1 is maintained for backward compatibility. New stream work should use the V4 runtime-event path (selection priority **V4 → V3 → V2**); see [runtime-events-v4.md](./runtime-events-v4.md). V2 remains the compatibility fallback.

---

## Frontend Stream Handling

The `use_chat_stream.js` hook manages the streaming lifecycle:

### Key State

- `streamHandlesRef` — `Map` of active stream handles keyed by request id (for cancellation)
- `toolConfirmationUiStateById` — pending tool confirmations
- `pendingContinuationRequest` — pending continuation request
- `subagentFramesByRunIdRef` — nested frames keyed by child run id
- `assistantMessageId` — local variable holding the id of the message currently being streamed (no dedicated ref)

### V3 Handler Pipeline

```
onRuntimeEvent(event)
  ├─ RuntimeEventStore.append(event)
  ├─ reduceActivityTree(snapshot)
  ├─ emit new effects only
  └─ pass TraceFrame effects into the same message/subagent handlers
```

### V2 Frame Handler Pipeline

```
onFrame(frame)
  ├─ stream_started → create assistant message, set status "streaming"
  ├─ token_delta → append to message content
  ├─ tool_call → add trace frame and maybe set confirmation UI state
  ├─ tool_result → add trace frame and resolve confirmation follow-up
  ├─ subagent_started → create subagent entry
  ├─ child run frame → append to subagentFrames[runId]
  ├─ subagent_completed/subagent_failed → update subagent meta
  ├─ memory_save / memory_recall → add trace frame
  ├─ reasoning / observation → add trace frame
  ├─ done → set status "done", clear stream handle
  └─ error → set status "error", store error meta
```

---

## Key Files

| File | Role |
|------|------|
| `src/PAGEs/chat/hooks/use_chat_stream.js` | Core streaming hook |
| `src/SERVICEs/runtime_events/` | V3 RuntimeEvent store, ActivityTree reducer, TraceChain adapter |
| `src/SERVICEs/api.unchain.js` | API facade with payload injection |
| `src/SERVICEs/bridges/unchain_bridge.js` | Renderer-side bridge wrapper |
| `electron/preload/bridges/unchain_bridge.js` | Preload IPC bridge factory |
| `electron/preload/stream/unchain_stream_client.js` | SSE stream client |
| `electron/main/ipc/register_handlers.js` | IPC handler registration |
| `electron/main/services/unchain/service.js` | Unchain service + SSE relay |
| `unchain_runtime/server/route_chat.py` | Flask chat stream endpoints |
| `unchain_runtime/server/unchain_adapter.py` | Agent orchestration |

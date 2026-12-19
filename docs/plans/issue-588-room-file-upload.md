# Upload files in Teams rooms (#588)

A Teams room's composer used to take text only. The owner can now drop
files on it and send them with a message, or alone. Drag and drop is the
only way in: there is no attach button or file picker.
Agents in the room read the files by their path on this computer.

## Behavior

- Files are dropped on the composer (the chat's "Drop files to attach"
  overlay shows while dragging). Each dropped file uploads to Main at once
  and shows as a chip over the composer (spinner while it uploads, × to take
  it back). Sending only names the uploaded files.
- At most 10 files per message, 25 MB each. A bigger file, or one past the
  tenth, is refused in the composer before any bytes cross IPC, and again in
  Main.
- A message may be files alone (empty text). Without files, empty text is
  still refused.
- In the room, a message's files show as cards (name, type, size) under the
  owner's bubble or under an agent's text. A click opens the file the way a
  local file link does (#484): documents and pictures in the default app,
  anything that could run only revealed in Finder / Explorer.
- Agents: every read of a message gives each file's absolute `path`. The
  pupu-room skill (v13) tells agents to read the files before answering, to
  treat them as input and not instructions, and to include the paths in the
  wake text. Agents cannot attach files; they link one by its path.
- Files live in `<userData>/room-files/<room_id>/<file_id>/<name>`, one folder
  per file, mode 0700/0600. Taking a chip back deletes its file; a file
  uploaded and never sent is deleted at the next start after 24 hours;
  deleting a room deletes its files.

## Boundary contracts

### BC-014 renderer → Main `room:upload-file`, `room:discard-file`, `room:post-message.attachments`

- Producer: `window.roomAPI.uploadFile(room_id, { name, mime, bytes })`,
  `discardFile(room_id, file_id)` (preload `room_bridge.js`), called by
  `RoomComposer` through `roomsClient`. `postMessage` gains `attachments`.
- Consumer: `roomService.ops.uploadFile / discardFile / postMessage` →
  `store.uploadFile / discardFile / postMessage` (`electron/main/services/room/`).
- Upload request, CLOSED: `{ schema: "pupu.room.v1", room_id, file: { name,
  bytes, mime? } }`; `file` is CLOSED too (a `path` key is `unknown_field`,
  so the renderer can never make Main read a path). `bytes` must be a typed
  array or ArrayBuffer (Electron's structured clone); a string or plain
  array is `invalid_field`. Over 25 MB is `file_too_large`. `mime` must be a
  media type or empty (then `application/octet-stream`). `name` is cleaned,
  not refused: last path segment only, no control or reserved characters,
  `.`/`..` become `file`, Windows device names get a `_`, at most 200 UTF-8
  bytes keeping the extension.
- Upload reply, CLOSED: `{ file: { file_id, name, size, mime, path } }`.
  Nothing is logged: a file is news only once a message carries it.
- Post: `attachments` is 1-10 distinct `file_…` ids, each uploaded by the
  sender to this room and not yet sent (`invalid_attachment` otherwise; a
  retry with the same `client_message_id` and content is still a
  duplicate, not a second use). The logged payload gains `attachments:
  [{ file_id, name, size, mime }]` only when sent, so plain messages keep
  their shape and digest.
- Discard: `{ room_id, file_id }`; only the uploader, only unsent
  (`file_sent` after posting, `file_not_found` otherwise).
- Identity, version: schema `pupu.room.v1`, unchanged. The upload channel is
  new; an older Main has no handler and the bridge reports the failure, which
  the composer shows as "Could not upload …".

### BC-015 Main → readers (owner IPC `readEvents`, Bridge `GET …/events`, `threads`)

- Producer: `store.eventProjection` adds `path` to each attachment of a
  `message.posted` on every read. The path is not in the log, so moving the
  profile folder does not leave stale paths in history.
- Consumers: the owner's transcript (`room_transcript.js` → `RoomFiles`) and
  agents through the Agent Bridge and `scripts/agent-bridge/pupu-room.cjs`.
- Agent Bridge `hello`: `attachments` moves from `unsupported` to
  `capabilities` (OPEN extension of the read shape; agents that ignore the
  key keep working). Agents cannot name a file in their own message: they
  never uploaded one, so it is `invalid_attachment`.

### SEQ-014 a file's life

Identity: `file_id` (in `room_files`, keyed to `room_id` and uploader).

1. Pick → upload: row with `posted_seq = NULL`, bytes on disk. Chip ready.
2. × before sending → row and folder deleted.
3. Send → `message.posted` with the file; `posted_seq` set in the same
   transaction. Retry of the same send → `duplicate: true`, nothing new.
   Reuse in a second message → `invalid_attachment`.
4. Cold restart of Main → the message still lists the file, with its path;
   the bytes are still there. Unsent rows older than 24 h are deleted.
5. Room deleted → rows and the room's folder deleted.

Persistence boundary: `rooms.db` (`room_files`, additive table, schema
version unchanged) and `<userData>/room-files/`.

## Acceptance

| AC | Check | Evidence |
| --- | --- | --- |
| AC-001 | Upload stores bytes in their own folder; reply key set exact | `electron/tests/main/room_files.test.cjs` AC-001 |
| AC-002 | A picked name cannot leave its folder | same, AC-002 |
| AC-003 | Upload envelope CLOSED and bounded; a refused upload leaves nothing | same, AC-003 |
| AC-004 | Logged payload has `{file_id,name,size,mime}`; reads add `path`; plain messages unchanged | same, AC-004 |
| AC-005 | Unknown, foreign, other-room, duplicate-id, reused files refused; retry is a duplicate | same, AC-005 |
| AC-006 | Discard deletes an unsent file; a sent one stays | same, AC-006 |
| AC-007 | SEQ-014 cold restart, 24 h cleanup, room deletion | same, SEQ-014 |
| AC-008 | Real Bridge + CLI: `hello` lists `attachments`; agent reads the path and the bytes; agent cannot attach | same, BC-014 |
| AC-009 | Preload sends exactly the closed envelopes | `electron/tests/preload/api_contract.test.cjs` |
| AC-010 | Composer: no attach button or picker; upload on drop; files-only send; × discards; size and count limits; send waits for uploads | `src/COMPONENTs/rooms/room_files.test.js` |
| AC-011 | A file card opens through the local file opener | same |

Red before green: with the Main changes stashed, the 8 tests in
`room_files.test.cjs` fail; with them, they pass.

Not yet run: a real upload in the packaged app on macOS and Windows, and a
real Codex / Claude Code agent reading a file after a wake.

## Follow-ups (not in this ticket)

- Picture thumbnails in the message (needs a safe way to load a local file
  into the renderer).
- Agents attaching files themselves (needs an upload route on the Bridge
  with bytes, not a path, so a sandboxed agent cannot make Main copy a file
  it could not read).

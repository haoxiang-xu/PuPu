# Active threads in the room composer (#484)

Threads in a Chat Room fold under their roots. Once the room has scrolled
on, the owner could not tell which thread had someone looking for them, or
which had new replies. The room's own read cursor does not help: it moves
to the end as soon as the room opens.

## Behavior

- The room's composer has one more round action, before the emoji button.
  Glyph to glyph, the badge not counted, the gaps in that row are the same
  (about 18px): thread to emoji, emoji to mic, mic to the send circle. It
  shows only when the room has at least one thread.
- Its corner badge counts the room's **active** threads. A thread is active
  when it has a new reply, has a reply waiting on the owner (an agent
  stopped in its app, or a poll the owner has not voted on), or had a reply
  in the last 24 hours. The badge is the accent colour while any thread is
  new or waits on the owner, and grey when they only moved today.
- Pressed, the list grows up out of a pill-high slot with the @ menu's
  motion: the frame's height eases in (210ms after 40ms), the tabs drop in,
  rows cascade 35ms apart. Corners: panel 22, inset 8, rows 14, tabs 28 high.
- Tabs filter one list: **All** (what waits on or looks for the owner, then
  new, then the rest of today; quiet threads last, dimmed), **For you**,
  **New**. One line a thread: who is in it, its short name (else the root's
  first line, muted), the line that matters (whoever looks for the owner,
  else the latest), a count ("!" while it waits on the owner, else how many
  replies are new), and the age.
- Pressing a row opens that thread in place and lands on its first new
  reply (or its latest). "Mark all read" reads every thread. Escape or a
  press outside closes the list.

## Boundary contracts

### BC-484-T1 renderer → localStorage `pupu.rooms.thread_reads.v1` (VERSIONED, CLOSED body)

- Producer: `src/SERVICEs/room_thread_reads.js` (`ensureRoomThreadFloor`,
  `markRoomThreadsRead`, `flushRoomThreadReads`), called from `RoomView`.
- Consumer: the same module on the next launch (`sanitizeRoomThreadReads`),
  read by `summarizeThreads` through `roomThreadReadsSnapshot`.
- Shape: `{ version: 1, rooms: { "<room_id>": { floor, seen } } }`.
  `floor` is a whole number ≥ 0; `seen` maps a positive root seq to a seq
  ≥ 1. Any other version, a missing one or non-JSON reads as empty. A room
  id that is not `[A-Za-z0-9_.:-]{1,160}`, a floor or seq that is not a
  whole number, or a thread key that is not a positive seq is dropped. At
  most 200 rooms (the most recently written) and 500 threads a room (the
  newest roots).
- Identity: `room_id` and the room's gapless event `seq`, both from Main's
  room store. Nothing here crosses to Main, the Bridge or agents; it is one
  device's view.
- Failure: storage full or unavailable keeps the cursors for the session.
  A corrupt value reads as empty, which only means nothing is marked new
  until the next floor.

### BC-484-T2 room log → `summarizeThreads` (OPEN, read-only)

- Producer: Main's room events as `useRoomFeed` holds them
  (`message.posted`, `message.edited`); the poll states from the feed.
- Consumer: `summarizeThreads` in `room_thread_overview.js`. It only reads
  `thread_root`, `mentions`, `reply_to`, `kind`, `blocks`, `text`,
  `sender_member_id`, `seq` and `created_at`, and ignores other keys
  (OPEN). A reply whose root is not in the log is not listed. No wire
  shape changes.

### BC-484-T3 agent → Agent Bridge → Main store: `thread_title` (CLOSED, additive)

- Producer: the reference client `scripts/agent-bridge/pupu-room.cjs`
  (`send --title NAME`, only with `--thread` or `--reply-to`), told to use it
  by skill v26 (`agent_skill.js`, sections THREADS and 9, and WAKE_RULES).
- Transport: `POST /agent-bridge/v1/rooms/{id}/messages`, body passed as is.
  `hello` advertises the capability `thread_titles` and the limit
  `thread_title_chars: 24`.
- Consumer: `store.postMessage`, whose closed message envelope now admits
  `thread_title`. It must be a string, one line (no CR, LF or tab), not
  blank, at most 24 characters after the usual control-character check;
  it is stored trimmed. It is only admitted when the message is in a thread
  (`thread_root` given or inherited through `reply_to`); on a room message
  it is `invalid_field`. A message without it keeps its exact shape and
  digest (no key).
- Projection: the payload travels unchanged to the renderer and to agents
  (`read`, `thread --root`). `summarizeThreads` takes the latest non-blank
  `thread_title` among a thread's replies (edits applied) as its name; a
  thread without one shows its root's first line, muted.
- Version: agents on skill v25 or older never send it and keep working; their threads
  show the fallback. An older PuPu rejects the key as `invalid_field`,
  which the capability lets a client see first.

### BC-484-T4 renderer → IPC `room:rename-thread` → Main store: `thread.renamed` (CLOSED)

- Producer: the list's name field (`ThreadName` in `room_thread_overview.js`)
  through `useRoomFeed.renameThread` → `roomsClient.renameThread` →
  `window.roomAPI.renameThread(room_id, { seq, title })`.
- Consumer: `service.ops.renameThread` (envelope `room_id`, `thread`, both
  required) → `store.renameThread`, always as the room's owner; any other
  member is `not_room_owner`. `thread` is closed: `seq` (a room message,
  not one in a thread) and `title` (thread_title's rules: one line, not
  blank, ≤ 24 characters, stored trimmed).
- Event: `thread.renamed` `{ thread_root, title }` (exact keys). A name equal
  to the current one appends nothing (`changed: false`).
- Projection: a thread's name is the latest, by seq, of a reply's
  `thread_title` and a `thread.renamed`. Main: `readThread(...).title`
  (null when none), what an agent's `thread --root` prints. Renderer:
  `summarizeThreads`. Agents' reads skip `thread.renamed` (like edits), so a
  rename wakes nobody. The transcript and unread counts ignore it.

## Sequences

### SEQ-484-T2 thread name (key: room_id + root seq)

1. An agent starts a thread with `--thread N --title "导出分工"`: the reply
   carries `thread_title`, the list shows the name.
2. Later replies without `--title`: the name stays.
3. A reply with another `--title` (directly in the thread or through
   `reply_to`): the thread is renamed.
4. A thread no reply named (old skill, or the owner opened it): the root's
   first line, muted.
5. Restart / replay: the name is read again from the log; nothing else
   stores it.



### SEQ-484-T1 per-thread read state (key: room_id + root seq)

1. First sight on this device: the floor is the room's latest seq once the
   feed has caught up. Every thread reads as read; the badge is grey.
2. A reply from another member arrives after the floor: its thread is new
   (and Needs you when it @s the owner or answers them). Badge lit.
3. The owner opens the thread (from the list or its fold line): its cursor
   moves to the latest reply while it stays open. Cursors only move forward.
4. "Mark all read": every thread's cursor moves to its latest reply.
5. Restart: the cursors come back from localStorage; the floor is not reset.
6. The owner's own replies never count as new.

### SEQ-484-T3 the owner renames (key: room_id + root seq)

1. Pressing a row's name edits it in place; the row does not open.
2. Enter or leaving the field saves: the new name shows at once and stays
   when the `thread.renamed` event comes back. A blank or unchanged name
   sends nothing.
3. Escape ends the edit and keeps the list open.
4. A later reply with `--title` renames it again (latest wins).
5. Restart: the name is read again from the log.

## Acceptance

- AC-484-T1 (BC-484-T1): a well-formed store round-trips exactly; other
  versions, bad ids, bad floors and bad entries are dropped; limits hold.
  `room_thread_reads.test.js`.
- AC-484-T2 (SEQ-484-T1 steps 1, 3, 4, 5): first sight sets the floor once;
  cursors only move forward; a restart keeps them. `room_thread_reads.test.js`
  and `room_thread_overview.test.js` (RoomView).
- AC-484-T3 (BC-484-T2, SEQ step 2, 6): new, @ you, replied to you, waits
  on you and quiet are told apart; the badge counts active threads and is
  lit only for new or waiting ones. `room_thread_overview.test.js`.
- AC-484-T4: pressing a listed thread opens it and reads it; Mark all read
  greys the badge; a room with no thread has no action.
  `room_thread_overview.test.js` (RoomView).

- AC-484-T5 (BC-484-T3): Main admits `thread_title` only in a thread,
  trimmed, one line, ≤ 24 characters; rejects it on a room message, blank,
  too long, multi-line or not a string; a reply without it keeps its shape.
  `electron/tests/main/room_store.test.cjs` (BC-T3). Red before the change
  (3 failing), green after.
- AC-484-T6 (BC-484-T3, real producer → strict consumer): the real client's
  `send --thread N --title` lands the name; `--title` without a thread fails
  in the client (usage) and through a room reply at Main (`invalid_field`);
  `hello` lists `thread_titles` and `thread_title_chars`.
  `electron/tests/main/room_bridge_contract.test.cjs`.
- AC-484-T7 (SEQ-484-T2): the latest non-blank name wins; no name falls
  back to the root. `room_thread_overview.test.js`.

- AC-484-T8 (BC-484-T4): only the owner renames; one exact `thread.renamed`
  event; the same name writes nothing; the latest of reply titles and
  renames wins; a root with no reply yet may be named; not a room message,
  blank, too long, multi-line, missing or extra keys fail.
  `room_store.test.cjs` (BC-T4). Red before (2 failing), green after.
- AC-484-T9 (BC-484-T4, real client): `thread --root` returns `title`, the
  owner's rename is what the agent reads next, and an agent's `read` never
  carries `thread.renamed`. `room_bridge_contract.test.cjs`; channel,
  handler and preload parity in `room_ipc.test.cjs`.
- AC-484-T10 (SEQ-484-T3): name editing in the list against a strict fake
  of Main's `renameThread` (exact `{ seq, title }`).
  `room_thread_overview.test.js`.

State matrix: first message N/A (no thread yet); second message in the same
room covered by step 2; interaction/retry/resume N/A (no agent turn state);
sidecar cold restart N/A (renderer-only state); app restart covered by
step 5; normal/graph/subagent paths N/A (Chat Rooms only).

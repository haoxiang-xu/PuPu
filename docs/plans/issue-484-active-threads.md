# Active threads in the room composer (#484)

Threads in a Chat Room fold under their roots. Once the room has scrolled
on, the owner could not tell which thread had someone looking for them, or
which had new replies. The room's own read cursor does not help: it moves
to the end as soon as the room opens.

## Behavior

- The room's composer has one more round action, before the emoji button.
  The gaps the eye reads in that row are all the same (about 18.5px): thread
  badge edge to emoji, emoji to mic, mic to the send circle. It shows only
  when the room has at least one thread.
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

## Sequences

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

State matrix: first message N/A (no thread yet); second message in the same
room covered by step 2; interaction/retry/resume N/A (no agent turn state);
sidecar cold restart N/A (renderer-only state); app restart covered by
step 5; normal/graph/subagent paths N/A (Chat Rooms only).

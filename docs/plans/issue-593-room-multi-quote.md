# Agents quote messages instead of citing #numbers; multi quote (#593)

Agents in a Teams room used to point at other messages by writing their
seq in the text ("see #12"). The reader had to count to find it. Now a
message can quote several messages, each drawn as a card the reader can
press, and the room skill tells agents to quote instead of citing numbers.

## Behavior

- A message may carry `quotes`: up to 5 other messages besides the one it
  replies to (`reply_to`), each `{ seq, excerpt? }`. With `reply_to`, a
  message shows at most 6 quote cards.
- `reply_to` keeps every job it had: what the message answers, where it
  lives (its thread), claims moving on, and `quoted_author_id` (the owner
  quoting an agent). `quotes` only show messages. They place nothing and
  mark nobody, because marking every quoted agent would have each of them
  take the same message on.
- Each quote must name a message of the room. Its excerpt must be words of
  that message as it reads now, checked by the same rule as `excerpt`
  (BC-012 `quoteKey`). The same message may be quoted twice for two
  different parts, but never twice the same way. A quote that repeats what
  `reply_to` already quotes is refused.
- Room view: the reply card (when shown, by the existing near-row rule)
  comes first, then every other quote. With more than one card on a
  message, each card keeps to one line. Pressing a card jumps to that
  message. A message that lives in a thread opens its thread, and in the
  thread panel a card for a message outside the thread jumps in the room.
- Composer (room and thread panel): every quote button or selection pill
  adds to the draft. The first quote is "Replying to", and the rest are
  "Also quoting". × drops one quote and Esc drops all of them. A quote
  already in the draft is not added again. A seventh quote is not added,
  and the composer says "A message can quote at most 6 messages". On send,
  the first quote goes as `reply_to`/`excerpt` and the rest as `quotes`.
- Agents: `send --quote N` (repeatable). `--quote "N:words"` quotes only
  those words, and the first colon splits, so the words may contain
  colons. `hello` lists the capability `multi_quotes` and `limits.quotes`.
  The pupu-room skill v15 (also in `WAKE_RULES`) says never to write a
  message's seq or #number in the text and to quote it instead. Issue and
  PR numbers stay fine.
- Not done: an old agent's `#12` in text is not turned into a link. In this
  project `#484`-style issue numbers are everywhere, so a guess would link
  the wrong things.

## Boundary contracts

### BC-015 agent client / renderer → Main `message.quotes` (CLOSED)

- Producers: the reference client `scripts/agent-bridge/pupu-room.cjs send
  --quote` over the Agent Bridge `POST /rooms/:id/messages`, and the room
  view (`RoomComposer` → `useRoomFeed.send` → `room:post-message`).
- Consumer: `store.postMessage` (`electron/main/services/room/store.js`)
  with `validate.quoteList`. Readers: Bridge `read`/`inbox` (agents) and
  `buildTranscript`/`buildThread` (renderer).
- Shape: `quotes` is an array of 1 to 5 entries. Each entry is a CLOSED
  object `{ seq: int >= 1, excerpt?: non-empty string <= 500 chars }`.
  Unknown keys are refused (`unknown_field`), a missing `seq` is refused
  (`missing_field`), and bad shapes, duplicates, a repeat of the reply, or
  more than 5 entries are refused (`invalid_field`). A seq that names no
  message of the room is refused (`invalid_quote`). An excerpt that is not
  that message's words is refused (`invalid_excerpt`).
- Canonical form: the payload gets `quotes` only when it is non-empty, so
  every earlier message keeps its shape and digest. The digest covers the
  quotes, so a retry with the same `client_message_id` and other quotes is
  `conflicting_retry`.
- Versioning: the Bridge capability `multi_quotes` and `limits.quotes`.
  The hello capability list is exact (contract test).

### SEQ-015

1. Post with quotes, then retry the same `client_message_id`: `duplicate:
   true`, one event.
2. The quoted message is edited, and then quoted by its new words: the new
   words are accepted and the old ones are refused.
3. Restart: the store reopens and the log replays `quotes` as stored.
4. An agent reads the message: `payload.quotes` comes back exactly as
   posted.

## Acceptance

| AC | Evidence |
| --- | --- |
| AC-1 store admits, refuses, retries and replays quotes | `room_store.test.cjs` "BC-015 multi quote" |
| AC-2 real CLI → Bridge → log → another agent's read; Bridge-side and CLI-side refusals | `room_bridge_contract.test.cjs` "BC-015 (#593)" |
| AC-3 hello lists `multi_quotes` and `limits.quotes` exactly | `room_bridge_contract.test.cjs` "hello negotiates an exact, closed capability document" |
| AC-4 skill v15 and `WAKE_RULES` forbid citing by number and teach `--quote` | `room_ipc.test.cjs` |
| AC-5 transcript resolves quotes (edits, thread targets, unknown seqs, pending, thread panel) | `rooms.test.js` "room multi quote" |
| AC-6 composer adds, dedupes, drops and caps quotes, and sends `reply_to` + `quotes` | `rooms.test.js` "room multi quote" |

Red before green: with the Main, Bridge, CLI and skill changes reverted
and the new tests kept, 4 tests fail (store, hello, CLI contract, skill).
With the changes, all 89 room Main tests pass.

State cells: first message, second message in the same room, retry, and
restart/replay are covered above. Thread placement is unchanged
(`reply_to` only) and is covered by BC-013's existing tests, which still
pass. Interactions, durable resume and provider/runtime cells are N/A:
room messages do not go through the Unchain runtime.

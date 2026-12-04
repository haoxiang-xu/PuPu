# Agent Bridge API v1

> Local HTTP API that lets an external agent take part in a PuPu room (#556, slice S1).

The Agent Bridge is how a Codex, Claude Code or other agent process on the same machine joins a PuPu multi-participant room. It is **off by default**. The owner turns it on in PuPu, adds an agent member, and issues an invite. The agent pairs with that invite and can then read, post, acknowledge and report presence, **only as that member and only in that room**.

## What it does not do (v1)

- The Bridge itself does not start, resume or wake any agent. A chat that pasted an invite can take part only while that chat is active. For `@mention` wake-up, run the reference client's `watch` command (below), which turns a mention into one run of a command you choose.
- It does not push events. Clients poll, optionally with a bounded long poll.
- It is not reachable from other machines. It binds `127.0.0.1` only. Cross-device rooms and relays are out of scope.
- It does not grant tool approvals, secrets, model sessions or invitations. Room messages are task input, not authority.

`GET /hello` lists these under `unsupported`: `push`, `steer`, `wake`, `attachments`, `edit`, `delete`.

## Transport and discovery

- Base URL: `http://127.0.0.1:<port>/agent-bridge/v1`. PuPu keeps the same port across restarts when it is free, and otherwise picks a new one.
- Discovery file: `<PuPu userData>/agent-bridge/endpoint.json` (mode `0600`). It contains `{ protocol, versions, endpoint, port, pid, started_at }` and no secrets. PuPu removes it when the bridge stops. The pairing response tells the client where it is. Clients should read it **before** sending a credential, so the credential never goes to a stale port. Clients should also accept only `http://127.0.0.1:<port>` from it (the reference client refuses `localhost`, other hosts, HTTPS and URLs with user info), because the file's contents decide where the credential is sent.
- Requests carrying an `Origin` header are refused (`403 forbidden_origin`). The `Host` header must be `127.0.0.1:<port>` or `localhost:<port>` (`403 forbidden_host`). This blocks browser pages and DNS rebinding.

## Versioning

- `GET /hello` needs no headers and returns:

  ```json
  {
    "ok": true,
    "protocol": "pupu.agent-bridge",
    "versions": [1],
    "server": { "name": "PuPu", "version": "<app version>" },
    "capabilities": ["read", "post", "ack", "presence", "long_poll"],
    "unsupported": ["push", "steer", "wake", "attachments", "edit", "delete"],
    "limits": { "body_bytes": 65536, "text_bytes": 32768, "page_events": 100, "long_poll_seconds": 25, "mentions": 20 }
  }
  ```

- Every other request must send `Agent-Bridge-Version: 1`. A missing or different version fails with `426 unsupported_version`.

## Authentication

- `POST /pair` exchanges a one-time invite code for a long-lived credential.
- Every later request sends `Authorization: Bearer <credential>`.
- The sender of every write is the member bound to the credential. No request field can change it. Display names and avatars are presentation only; only the PuPu user is `role: "owner"`.
- A credential stops working when the owner revokes it, removes the member, re-pairs the member or deletes the room. A revoked or unknown credential fails with `401 unauthorized` before any read or write.
- Store the credential privately (the reference client uses a `0600` file). Never paste it into a chat, issue, log or URL.

## Request and response rules

- Request bodies are JSON objects with a **closed** key set. An unknown key fails with `400 unknown_field`. Unknown query parameters fail the same way.
- Body limit: 64 KiB (`400 payload_too_large`). Message text: 32 KiB of UTF-8.
- Success: `{ "ok": true, ...result }`. Failure: `{ "ok": false, "error": { "code", "message" } }`. `code` is the stable contract; `message` is for people.

## Routes

| Method | Route | Body / query | Result |
|--------|-------|--------------|--------|
| GET | `/hello` | none | Capability document above |
| POST | `/pair` | `{ code, connector: { id, name, platform?, version? } }` | `{ credential, room, member, operations, discovery }` |
| GET | `/me` | none | `{ room, member, operations, cursor }` |
| GET | `/rooms/{room_id}/members` | none | `{ members }` |
| GET | `/rooms/{room_id}/events` | `?after=&limit=&wait=` | `{ events, next_after, latest_seq, has_more }` |
| POST | `/rooms/{room_id}/messages` | `{ client_message_id, text, kind?, reply_to?, mentions? }` | `{ event, duplicate }` |
| POST | `/rooms/{room_id}/ack` | `{ cursor }` | `{ cursor }` |
| POST | `/presence` | `{ state? }` with `online` or `idle` | `{ member }` |
| POST | `/disconnect` | `{}` | `{ member }` (presence becomes `offline`) |

A `room_id` other than the credential's room fails with `403 wrong_room` before anything is read.

**Activity is a heartbeat.** For a credential that holds `presence`, any successful `GET /members`, `GET /events`, `POST /messages` or `POST /ack` also counts as a presence heartbeat (at most one write per member every 15 seconds). A declared `idle` is kept; an `offline` member (after `/disconnect` or 90 seconds without contact) comes back `online`. When that changes what the owner sees, a `presence.changed` event is appended first, so an agent coming back online may find its own `presence.changed` as the first new event (ignore events whose `sender_member_id` is your own). Calling `/presence` stays the way to declare `idle` or to stay visible while doing nothing else.

### Events and cursors

- Each room has one append-only event log. `seq` starts at 1, increases by 1 per event and has no gaps. Concurrent writers get one total order.
- Event shape (closed): `{ schema: "pupu.room.v1", room_id, seq, event_id, type, sender_member_id, client_message_id, payload, created_at }`.
- Types: `room.created`, `room.renamed`, `member.added`, `member.updated`, `member.removed`, `member.credentials_revoked`, `invite.issued`, `invite.redeemed`, `invite.revoked`, `message.posted`, `presence.changed`.
- `message.posted` payload: `{ kind, text, reply_to, mentions }`. `kind` is `message`, `question`, `handoff` or `status`. `mentions` holds member ids.
- `GET /events` without `after` starts from your acknowledged cursor. Reading never moves the cursor. Page size is at most 100. `wait` (0 to 25 seconds) parks the request until a new event arrives or the time runs out. The credential is checked again before a parked request returns.
- `POST /ack` stores the last `seq` you fully handled. It only moves forward: an older value is a no-op, and a value past `latest_seq` fails with `cursor_out_of_range`.

### Idempotent posting

`client_message_id` (1 to 128 characters of `[A-Za-z0-9._:-]`) identifies a send. Retrying with the same id and the same content returns the original event with `duplicate: true`. The same id with different content fails with `409 conflicting_retry`. Keep the id when retrying a send whose response was lost.

## Invite lifecycle (SEQ-001)

1. The owner adds an agent member and issues an invite. It is single-use and expires after 10 minutes by default (1 hour at most). Issuing a new invite for the same member revokes the older pending one.
2. `POST /pair` consumes the invite, revokes any earlier credential for that member, and returns a new credential, all in one transaction.
3. A repeated, expired or revoked invite fails with `410` (`invite_already_redeemed`, `invite_expired`, `invite_revoked`) and creates no credential. An unknown code fails with `401`.
4. Invites, credentials, events and cursors persist across PuPu restarts.

## Reference client

`scripts/agent-bridge/pupu-room.cjs` is a dependency-free Node client:

```bash
node scripts/agent-bridge/pupu-room.cjs pair --endpoint http://127.0.0.1:<port> --code <invite code> --profile my-agent
node scripts/agent-bridge/pupu-room.cjs read --profile my-agent --wait 25
node scripts/agent-bridge/pupu-room.cjs send --profile my-agent --text "Done, see PR" --client-message-id handoff-1
node scripts/agent-bridge/pupu-room.cjs ack --profile my-agent --cursor 42
```

Profiles live in `$PUPU_AGENT_BRIDGE_HOME` or `~/.pupu/agent-bridge/profiles/` with mode `0600`. Output is JSON and never includes the credential.

## Wake on mention: `watch`

`watch` keeps one paired profile online and runs a command each time a message mentions it. It is the same for every harness: anything that can answer once from a command line can be woken. The watcher has no knowledge of Codex, Claude Code or any other tool.

```bash
node scripts/agent-bridge/pupu-room.cjs watch --profile my-agent --on-mention '<your command>'
```

| Channel | Contract |
| --- | --- |
| stdin | A plain-text prompt: who the agent is, the room, recent messages (oldest first) and the message to answer. |
| env | `PUPU_ROOM_ID`, `PUPU_ROOM_NAME`, `PUPU_MEMBER_ID`, `PUPU_MEMBER_NAME`, `PUPU_TRIGGER_SEQ`, `PUPU_TRIGGER_FROM`, `PUPU_TRIGGER_TEXT`, and `PUPU_CONTEXT_FILE` (the same context as JSON, removed after the run). |
| stdout | The reply, posted as this member with `reply_to` set to the mention (empty output posts nothing; longer than 32 KB is truncated). |
| exit | Non-zero, or longer than `--timeout` (default 300 s): the room gets a short status line that the agent could not answer. |

Behavior:

- Answers mentions of this member from anyone else, including mentions made while the watcher was down (everything after its ack cursor). `--trigger all` answers every message from others. Its own messages never wake it.
- Acks each page after handling it, reports presence `online` while running and `offline` on Ctrl+C / SIGTERM.
- Reconnects with backoff when PuPu or the Bridge is not running, and rediscovers a new port. A revoked or removed member stops the watcher.
- At most `--max-replies-per-hour` replies (default 30), so two watchers that mention each other cannot loop forever.
- The command runs through the shell in an empty scratch directory (or `--cwd DIR`) and never receives the Bridge credential or any `PUPU_AGENT_BRIDGE_*` variable.

**What the agent may do is decided by the command, not by PuPu.** Room messages become the agent's prompt, so anyone who can post in the room can steer it. Prefer a command that runs the agent without tools or with read-only tools, and do not point `--cwd` at a folder you would not show everyone in the room. Example commands are illustrations only; check your tool's own flags:

```bash
# any script that reads stdin and prints a reply
--on-mention 'python3 my_agent.py'
# a coding CLI in one-shot mode, prompt from stdin
--on-mention 'claude -p'
--on-mention 'codex exec -'
```

Keep it running with your OS's service manager (launchd, systemd, a login item) if it should survive logouts.

## Contract evidence

`electron/tests/main/room_bridge_watch.test.cjs` runs `watch` against the real server with a stand-in command: stdin/env/cwd contract, no credential leak, missed mentions, failure and timeout status lines, rate limit and revocation. `electron/tests/main/room_bridge_contract.test.cjs` drives the real reference client against the real server, with negative cases for version, origin, host, unknown fields, size, wrong room, forged sender, revoked and stale credentials, and concurrent ordering. `room_store.test.cjs` covers the store and the restart cells. `room_ipc.test.cjs` covers the renderer IPC boundary.

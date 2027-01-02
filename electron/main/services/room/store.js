// Multi-participant room authority (#556, slice S1).
//
// rooms.db is a NEW SQLite file owned by Electron Main. It never shares
// tables or a connection with chats.db: chat storage V3 keeps its frozen
// replace-messages protocol, and a room is not a reinterpreted 1:1 chat.
//
// Every state change appends to `room_events` with a per-room, gapless,
// monotonic `seq` assigned inside the same transaction that changes the
// projection tables (rooms / members / invites / credentials). Events are
// never updated or deleted except by an explicit owner room deletion, which
// purges the whole room.
//
// Secrets (invite codes, connector credentials) are stored only as SHA-256
// hashes. A plaintext credential is returned exactly once, to the connector
// that redeemed the invite.

const crypto = require("crypto");
const nodeFs = require("fs");
const nodePath = require("path");
const { createChatDb } = require("../chat_storage/db");
const {
  RoomError,
  invalid,
  unauthorized,
  forbidden,
  notFound,
  conflict,
  gone,
} = require("./errors");
const v = require("./validate");
const {
  normalizeSearchRequest,
  matchesAllTerms,
  likeContains,
  buildExcerpt,
} = require("../message_search/message_search");

const SCHEMA_VERSION = 1;
const ROOM_EVENT_SCHEMA = "pupu.room.v1";
const DEFAULT_INVITE_TTL_MS = 10 * 60 * 1000;
const MAX_INVITE_TTL_MS = 60 * 60 * 1000;
const PRESENCE_STALE_MS = 90 * 1000;
const AGENT_OPERATIONS = Object.freeze(["read", "post", "ack", "presence"]);
const MESSAGE_KINDS = Object.freeze(["message", "question", "handoff", "status", "waiting", "task", "poll"]);

/* A "waiting" message (#644, BC-03) is an agent saying it stopped in its
   own app: it carries exactly one wait block, and only it may carry one.
   The same rule holds for its edits, so the card never loses its state. */
const checkWaitBlocks = (kind, blocks) => {
  const waits = Array.isArray(blocks) ? blocks.filter((b) => b.type === "wait").length : 0;
  if (kind === "waiting") {
    if (!Array.isArray(blocks) || blocks.length !== 1 || waits !== 1) {
      throw invalid("invalid_field", 'a "waiting" message needs blocks: exactly one wait block');
    }
  } else if (waits) {
    throw invalid("invalid_field", 'only a "waiting" message may carry a wait block');
  }
};

/* A "task" message (#645, BC-01) is the lead agent's tracker for a piece
   of team work: the overall progress bar, kept by the lead, and the root
   of the thread the team talks in. It carries exactly one progress block
   (the overall bar), and its edits keep one, so the card never loses its
   bar; a plan checklist may sit beside it. */
const checkTaskBlocks = (kind, blocks) => {
  if (kind !== "task") return;
  const bars = Array.isArray(blocks) ? blocks.filter((b) => b.type === "progress").length : 0;
  if (bars !== 1) {
    throw invalid("invalid_field", 'a "task" message needs blocks with exactly one progress block');
  }
};
/* A "poll" message (#647, BC-P1) carries exactly one poll block, and only
   it may carry one. A poll is not edited: votes name its options by index,
   so its question and options stay as posted. */
const checkPollBlocks = (kind, blocks) => {
  const polls = Array.isArray(blocks) ? blocks.filter((b) => b.type === "poll").length : 0;
  if (kind === "poll") {
    if (!Array.isArray(blocks) || blocks.length !== 1 || polls !== 1) {
      throw invalid("invalid_field", 'a "poll" message needs blocks: exactly one poll block');
    }
  } else if (polls) {
    throw invalid("invalid_field", 'only a "poll" message may carry a poll block');
  }
};
const MEMBER_KINDS = Object.freeze(["human", "agent"]);
const AGENT_MANAGEMENT = Object.freeze(["external", "managed"]);
/* Agent clients a member's platform tag can name. At pairing the agent says
   which one it is (connector.platform); only these replace the tag, so an
   operating-system name or free text never shows up as the agent's kind. */
const AGENT_PLATFORMS = Object.freeze([
  "codex",
  "claude-code",
  "claude",
  "goose",
  "cursor",
  "gemini",
  "gemini-cli",
  "aider",
  "opencode",
]);
const reportedPlatform = (connector) => {
  const value = String(connector?.platform || "").trim().toLowerCase();
  return AGENT_PLATFORMS.includes(value) ? value : null;
};
const PRESENCE_STATES = Object.freeze(["online", "idle", "offline"]);
// Typing is ephemeral: never stored, gone after this long without a renewal.
const TYPING_TTL_MS = 8 * 1000;
// Distinct emoji one member may leave on one message.
const MAX_REACTIONS_PER_MEMBER = 12;
/* Claims (#556, BC-007): a held claim with no reply and no start report
   lapses after this long. */
const CLAIM_TTL_MS = 10 * 60 * 1000;
/* Onboarding (#556, BC-008): the steps an agent reports itself, and the one
   the Bridge records when it sees an agent's waiter long-poll. Pairing and
   answering an @ are read from the log, so they are not stored here. */
const ONBOARDING_AGENT_STEPS = Object.freeze(["skill_saved", "login_item"]);
const ONBOARDING_LOGIN_CHOICES = Object.freeze(["installed", "declined"]);
// One emoji: exactly one grapheme that is a pictograph, a flag or a keycap,
// with no letters, digits or spaces outside a keycap.
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const isSingleEmoji = (value) => {
  if (typeof value !== "string" || value.length === 0 || value.length > 32) return false;
  if ([...graphemes.segment(value)].length !== 1) return false;
  if (!/[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u.test(value)) return false;
  return !/[\s\p{L}\p{N}]/u.test(value.replace(/^[#*0-9]\uFE0F?\u20E3$/u, ""));
};
const INVITE_CODE_PREFIX = "pupu-inv-";
const CREDENTIAL_PREFIX = "pupu-agt-";

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rooms (
  room_id         TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  owner_member_id TEXT NOT NULL,
  last_seq        INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS members (
  member_id    TEXT PRIMARY KEY,
  room_id      TEXT NOT NULL,
  kind         TEXT NOT NULL,
  role         TEXT NOT NULL,
  display_name TEXT NOT NULL,
  name_key     TEXT NOT NULL,
  avatar       TEXT,
  platform     TEXT,
  management   TEXT,
  status       TEXT NOT NULL,
  presence     TEXT NOT NULL,
  last_seen_at INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_members_room ON members(room_id);

CREATE TABLE IF NOT EXISTS room_events (
  room_id           TEXT NOT NULL,
  seq               INTEGER NOT NULL,
  event_id          TEXT NOT NULL UNIQUE,
  type              TEXT NOT NULL,
  sender_member_id  TEXT,
  client_message_id TEXT,
  digest            TEXT,
  payload           TEXT NOT NULL,
  created_at        INTEGER NOT NULL,
  PRIMARY KEY (room_id, seq)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_room_events_idempotency
  ON room_events(room_id, sender_member_id, client_message_id)
  WHERE client_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS invites (
  invite_id   TEXT PRIMARY KEY,
  code_hash   TEXT NOT NULL UNIQUE,
  room_id     TEXT NOT NULL,
  member_id   TEXT NOT NULL,
  operations  TEXT NOT NULL,
  issued_at   INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  redeemed_at INTEGER,
  revoked_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_invites_room ON invites(room_id);

CREATE TABLE IF NOT EXISTS credentials (
  token_hash TEXT PRIMARY KEY,
  room_id    TEXT NOT NULL,
  member_id  TEXT NOT NULL,
  invite_id  TEXT NOT NULL,
  connector  TEXT NOT NULL,
  operations TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_credentials_member ON credentials(member_id);

-- Current reactions; every change is also a reaction.changed event (#556).
CREATE TABLE IF NOT EXISTS reactions (
  room_id    TEXT NOT NULL,
  target_seq INTEGER NOT NULL,
  member_id  TEXT NOT NULL,
  emoji      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, target_seq, member_id, emoji)
);

-- Who took on an owner message (#556, BC-007): one row per message. state is
-- held (claimed), working (a start report was posted) or done (replied).
-- Released and expired claims are deleted; every change is a claim.changed.
CREATE TABLE IF NOT EXISTS claims (
  room_id          TEXT NOT NULL,
  target_seq       INTEGER NOT NULL,
  holder_member_id TEXT NOT NULL,
  state            TEXT NOT NULL,
  claimed_at       INTEGER NOT NULL,
  PRIMARY KEY (room_id, target_seq)
);

-- Onboarding steps (#556, BC-008): one row per member and step, value as
-- reported (skill version "v1", login item choice) or "yes" for listening.
-- by_whom is "agent" for what the agent says and "pupu" for what the Bridge
-- saw. Read by the owner's UI with the member list; never logged.
CREATE TABLE IF NOT EXISTS onboarding (
  room_id    TEXT NOT NULL,
  member_id  TEXT NOT NULL,
  step       TEXT NOT NULL,
  value      TEXT NOT NULL,
  by_whom    TEXT NOT NULL,
  at         INTEGER NOT NULL,
  PRIMARY KEY (room_id, member_id, step)
);

-- Agent accounts (#556): one per paired agent, across rooms. A room seat is
-- a members row with agent_id; the credential belongs to the account.
CREATE TABLE IF NOT EXISTS agents (
  agent_id     TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  name_key     TEXT NOT NULL,
  avatar       TEXT,
  platform     TEXT,
  status       TEXT NOT NULL,
  merged_into  TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

-- Files sent in messages (#588, BC-014). The bytes live on disk under
-- <files dir>/<room_id>/<file_id>/<name>; this row says whose they are and
-- whether a message carries them yet (posted_seq). A file is uploaded before
-- its message is sent, and travels in at most one message.
CREATE TABLE IF NOT EXISTS room_files (
  file_id            TEXT PRIMARY KEY,
  room_id            TEXT NOT NULL,
  uploader_member_id TEXT NOT NULL,
  name               TEXT NOT NULL,
  size               INTEGER NOT NULL,
  mime               TEXT NOT NULL,
  sha256             TEXT NOT NULL,
  posted_seq         INTEGER,
  created_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_room_files_room ON room_files(room_id);

-- How far the owner has read each room (#606): the last seq the owner has
-- seen. Owner UI only (unread count, landing, mark as unread); agents never
-- see it. Unlike an agent's cursor it may move back ("mark as unread").
-- Additive like the agent tables, so schema 1 stays.
CREATE TABLE IF NOT EXISTS owner_reads (
  room_id    TEXT PRIMARY KEY,
  read_seq   INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cursors (
  room_id    TEXT NOT NULL,
  member_id  TEXT NOT NULL,
  acked_seq  INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, member_id)
);

-- How PuPu may wake an agent whose own waiter is not listening (#601,
-- BC-03): the agent's tool, its session there and that session's folder.
-- One per account; additive like the agent columns, so schema 1 stays.
CREATE TABLE IF NOT EXISTS agent_wake (
  agent_id      TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,
  session_id    TEXT NOT NULL,
  cwd           TEXT NOT NULL,
  registered_at INTEGER NOT NULL,
  last_attempt  TEXT
);

-- Each member's current vote on a poll (#647, BC-P2): choices is a JSON
-- array of option indexes, never empty (taking a vote back deletes the row).
-- Every change is also a vote.changed event; additive.
CREATE TABLE IF NOT EXISTS poll_votes (
  room_id    TEXT NOT NULL,
  target_seq INTEGER NOT NULL,
  member_id  TEXT NOT NULL,
  choices    TEXT NOT NULL,
  voted_at   INTEGER NOT NULL,
  PRIMARY KEY (room_id, target_seq, member_id)
);

-- The script that brings an agent's own window forward (#644, BC-01),
-- registered by the agent. PuPu runs it only while approved_sha256, set by
-- the owner after reading it, equals sha256. One per account; additive.
CREATE TABLE IF NOT EXISTS agent_focus (
  agent_id        TEXT PRIMARY KEY,
  host            TEXT NOT NULL,
  label           TEXT NOT NULL,
  script          TEXT NOT NULL,
  sha256          TEXT NOT NULL,
  registered_at   INTEGER NOT NULL,
  approved_sha256 TEXT,
  last_run        TEXT
);
`;

const sha256 = (value) =>
  crypto.createHash("sha256").update(value, "utf8").digest("hex");
const randomHex = (bytes) => crypto.randomBytes(bytes).toString("hex");
const newId = (prefix) => `${prefix}_${randomHex(12)}`;
const newSecret = (prefix) =>
  `${prefix}${crypto.randomBytes(32).toString("base64url")}`;
const nameKey = (name) => name.normalize("NFKC").trim().toLowerCase();

const canonicalJson = (value) => {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
};

const parseOperations = (raw) => {
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [];
};

/* A file uploaded but never sent is removed after this long (#588). */
const STAGED_FILE_TTL_MS = 24 * 60 * 60 * 1000;

/* Wake recipes (#601, BC-01): what an agent may register, closed. Claude
   Code session ids and Codex thread ids (#630) are both UUIDs. */
const WAKE_KINDS = Object.freeze(["claude-code", "codex"]);
const WAKE_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const WAKE_CWD_MAX_BYTES = 1024;

const createRoomStore = ({
  dbPath,
  sqlite,
  now = () => Date.now(),
  filesDir = null,
  fs = nodeFs,
} = {}) => {
  if (!dbPath || !sqlite) {
    throw new Error("createRoomStore: missing dependencies");
  }
  /* Where the files sent in rooms live (#588): next to rooms.db unless the
     caller says otherwise. */
  const filesRoot = filesDir || nodePath.join(nodePath.dirname(dbPath), "room-files");

  const db = createChatDb({ dbPath, sqlite });
  db.exec(SCHEMA_SQL);
  const versionRow = db
    .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
    .get();
  if (!versionRow) {
    db.prepare(
      "INSERT INTO meta(key, value) VALUES ('schema_version', ?)",
    ).run(String(SCHEMA_VERSION));
  } else if (Number(versionRow.value) !== SCHEMA_VERSION) {
    // Fail closed: a newer (or corrupt) store must not be silently rewritten
    // by an older build.
    db.close();
    const error = new Error(
      `rooms.db schema_version ${versionRow.value} is not supported (expected ${SCHEMA_VERSION})`,
    );
    error.code = "room_schema_unsupported";
    throw error;
  }

  /* #606: a room from before the owner's read position was kept reads as
     read up to where it is now, so an update does not light every room up.
     A room created since has its row from the start. Idempotent. */
  db.prepare(
    `INSERT OR IGNORE INTO owner_reads(room_id, read_seq, updated_at)
       SELECT room_id, last_seq, ? FROM rooms`,
  ).run(now());

  /* Agent accounts (#556), added to schema 1 without a version bump: the
     columns are additive and an older build ignores them. Every agent seat
     that has no account yet gets its own (1:1), and its credentials follow,
     so nothing paired before stops working. Idempotent. */
  const hasColumn = (table, column) =>
    db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  /* Rooms an agent opened itself (#556, BC-011): who opened it, and for an
     agent's direct room with the owner, that agent. Additive like the rest. */
  for (const [table, column] of [
    ["members", "agent_id"],
    ["credentials", "agent_id"],
    ["rooms", "opened_by"],
    ["rooms", "direct_agent_id"],
    /* The owner's auto-update switch (#484): "1" on, anything else off. */
    ["agents", "auto_update"],
    /* The skill version it was last told about, so it is told once. */
    ["agents", "skill_offered"],
    /* The owner's "act on my @" switch (#655): "1" lets a run PuPu starts
       for the owner's own @ act within the session's saved permissions. */
    ["agents", "act_on_owner"],
  ]) {
    if (!hasColumn(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_members_agent ON members(agent_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_credentials_agent ON credentials(agent_id)");
  db.tx(() => {
    const seats = db
      .prepare("SELECT * FROM members WHERE kind = 'agent' AND agent_id IS NULL ORDER BY created_at")
      .all();
    for (const seat of seats) {
      const agentId = newId("agt");
      db.prepare(
        `INSERT INTO agents(agent_id, display_name, name_key, avatar, platform, status,
           merged_into, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', NULL, ?, ?)`,
      ).run(agentId, seat.display_name, seat.name_key, seat.avatar, seat.platform, seat.created_at, seat.updated_at);
      db.prepare("UPDATE members SET agent_id = ? WHERE member_id = ?").run(agentId, seat.member_id);
      db.prepare("UPDATE credentials SET agent_id = ? WHERE member_id = ? AND agent_id IS NULL").run(
        agentId,
        seat.member_id,
      );
    }
  });

  const listeners = new Set();
  let closed = false;
  // room_id -> Map(member_id -> expires_at). Ephemeral by design (#556).
  const typingByRoom = new Map();

  const notify = (roomId, seq) => {
    for (const listener of [...listeners]) {
      try {
        listener({ room_id: roomId, seq });
      } catch (_error) {
        // A listener failure must not undo a committed append.
      }
    }
  };

  /* ---------- projections ---------- */

  const memberProjection = (row, at = now()) => {
    if (!row) return null;
    const live =
      row.status === "active" &&
      row.presence !== "offline" &&
      Number.isFinite(row.last_seen_at) &&
      at - row.last_seen_at <= PRESENCE_STALE_MS;
    return {
      member_id: row.member_id,
      kind: row.kind,
      role: row.role,
      display_name: row.display_name,
      avatar: row.avatar ?? null,
      platform: row.platform ?? null,
      management: row.management ?? null,
      status: row.status,
      agent_id: row.agent_id ?? null,
      presence: row.kind === "agent" ? (live ? row.presence : "offline") : null,
      last_seen_at: row.last_seen_at ?? null,
      created_at: row.created_at,
    };
  };

  const roomProjection = (row) =>
    row
      ? {
          room_id: row.room_id,
          name: row.name,
          owner_member_id: row.owner_member_id,
          last_seq: row.last_seq,
          created_at: row.created_at,
          updated_at: row.updated_at,
          opened_by: row.opened_by || null,
          direct: Boolean(row.direct_agent_id),
        }
      : null;

  /* ---------- files (#588, BC-014) ---------- */

  // Ids are checked against their patterns before they reach a path.
  const roomFilesDir = (roomId) => nodePath.join(filesRoot, v.id(roomId, "room"));
  const fileDir = (roomId, fileId) => nodePath.join(roomFilesDir(roomId), v.id(fileId, "file"));
  const filePathOf = (roomId, fileId, name) => nodePath.join(fileDir(roomId, fileId), name);
  const removeDir = (dir) => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_error) {
      // A file left on disk is garbage, not a failure of what was asked.
    }
  };
  const fileRow = (roomId, fileId) =>
    db.prepare("SELECT * FROM room_files WHERE room_id = ? AND file_id = ?").get(roomId, fileId);
  const fileProjection = (row) => ({
    file_id: row.file_id,
    name: row.name,
    size: row.size,
    mime: row.mime,
    path: filePathOf(row.room_id, row.file_id, row.name),
  });

  /* A message's files, as a reader gets them: what was sent, plus where the
     file is on this computer. The path is not in the log (it would tie the
     log to one folder); it is added on every read. */
  const withFilePaths = (roomId, payload) =>
    Array.isArray(payload.attachments)
      ? {
          ...payload,
          attachments: payload.attachments.map((a) => ({
            ...a,
            path: filePathOf(roomId, a.file_id, a.name),
          })),
        }
      : payload;

  const eventProjection = (row) => {
    const payload = JSON.parse(row.payload);
    return {
      schema: ROOM_EVENT_SCHEMA,
      room_id: row.room_id,
      seq: row.seq,
      event_id: row.event_id,
      type: row.type,
      sender_member_id: row.sender_member_id ?? null,
      client_message_id: row.client_message_id ?? null,
      payload: row.type === "message.posted" ? withFilePaths(row.room_id, payload) : payload,
      created_at: row.created_at,
    };
  };

  const inviteProjection = (row, at = now()) => {
    let state = "pending";
    if (row.revoked_at) state = "revoked";
    else if (row.redeemed_at) state = "redeemed";
    else if (at >= row.expires_at) state = "expired";
    return {
      invite_id: row.invite_id,
      member_id: row.member_id,
      operations: parseOperations(row.operations),
      issued_at: row.issued_at,
      expires_at: row.expires_at,
      redeemed_at: row.redeemed_at ?? null,
      revoked_at: row.revoked_at ?? null,
      state,
    };
  };

  /* ---------- internal reads ---------- */

  const roomRow = (roomId) =>
    db.prepare("SELECT * FROM rooms WHERE room_id = ?").get(roomId);
  const requireRoom = (roomId) => {
    const row = roomRow(v.id(roomId, "room"));
    if (!row) throw notFound("room_not_found", "Room does not exist");
    return row;
  };
  const memberRow = (roomId, memberId) =>
    db
      .prepare("SELECT * FROM members WHERE room_id = ? AND member_id = ?")
      .get(roomId, memberId);
  const requireActiveMember = (roomId, memberId) => {
    const row = memberRow(roomId, v.id(memberId, "member"));
    if (!row) throw notFound("member_not_found", "Member is not in this room");
    if (row.status !== "active") {
      throw forbidden("member_removed", "Member has been removed");
    }
    return row;
  };

  const assertUniqueName = (roomId, key, exceptMemberId = null) => {
    const clash = db
      .prepare(
        `SELECT member_id FROM members
          WHERE room_id = ? AND name_key = ? AND status = 'active'
            AND member_id IS NOT ?`,
      )
      .get(roomId, key, exceptMemberId);
    if (clash) {
      throw conflict(
        "display_name_taken",
        "Another active member already uses this display name",
      );
    }
  };

  /* ---------- the only write path for events ---------- */

  const appendEvent = (
    roomId,
    { type, sender = null, payload, clientMessageId = null, digest = null },
  ) => {
    const room = roomRow(roomId);
    const seq = room.last_seq + 1;
    const at = now();
    const eventId = newId("evt");
    db.prepare(
      `INSERT INTO room_events
         (room_id, seq, event_id, type, sender_member_id, client_message_id,
          digest, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      roomId,
      seq,
      eventId,
      type,
      sender,
      clientMessageId,
      digest,
      JSON.stringify(payload),
      at,
    );
    db.prepare(
      "UPDATE rooms SET last_seq = ?, updated_at = ? WHERE room_id = ?",
    ).run(seq, at, roomId);
    return seq;
  };

  // Runs `fn` in one transaction and notifies long-poll waiters only after
  // COMMIT, so a reader never observes an event that could still roll back.
  const writeTx = (roomIdForNotify, fn) => {
    if (closed) throw new Error("room store is closed");
    const before = roomIdForNotify ? roomRow(roomIdForNotify)?.last_seq : null;
    const result = db.tx(fn);
    const roomId =
      roomIdForNotify || (result && result.__notifyRoomId) || null;
    if (roomId) {
      const after = roomRow(roomId)?.last_seq;
      if (after !== undefined && after !== before) notify(roomId, after);
    }
    return result;
  };

  /* ---------- rooms ---------- */

  const createRoom = ({ name, ownerDisplayName = "Owner" }) =>
    insertRoom({ name, ownerDisplayName, openedBy: null, directAgentId: null });

  /* The only way a room comes to exist. The owner is seated in the same
     transaction as the room row, whoever asked for the room: there is no
     input that leaves the owner out (#556, BC-011). */
  const insertRoom = ({ name, ownerDisplayName, openedBy, directAgentId }) => {
    const roomName = v.displayName(name, "name");
    const ownerName = v.displayName(ownerDisplayName, "owner_display_name");
    const roomId = newId("room");
    const ownerId = newId("mem");
    const at = now();
    writeTx(null, () => {
      db.prepare(
        `INSERT INTO rooms(room_id, name, owner_member_id, last_seq, created_at, updated_at,
           opened_by, direct_agent_id)
         VALUES (?, ?, ?, 0, ?, ?, ?, ?)`,
      ).run(roomId, roomName, ownerId, at, at, openedBy, directAgentId);
      db.prepare(
        "INSERT INTO owner_reads(room_id, read_seq, updated_at) VALUES (?, 0, ?)",
      ).run(roomId, at);
      db.prepare(
        `INSERT INTO members(member_id, room_id, kind, role, display_name, name_key,
           avatar, platform, management, status, presence, last_seen_at, created_at, updated_at)
         VALUES (?, ?, 'human', 'owner', ?, ?, NULL, NULL, NULL, 'active', 'offline', NULL, ?, ?)`,
      ).run(ownerId, roomId, ownerName, nameKey(ownerName), at, at);
      appendEvent(roomId, {
        type: "room.created",
        sender: ownerId,
        payload: openedBy ? { name: roomName, opened_by: openedBy } : { name: roomName },
      });
      appendEvent(roomId, {
        type: "member.added",
        sender: ownerId,
        payload: { member: memberProjection(memberRow(roomId, ownerId), at) },
      });
      return { __notifyRoomId: roomId };
    });
    return {
      room: roomProjection(roomRow(roomId)),
      owner: memberProjection(memberRow(roomId, ownerId)),
    };
  };

  const listRooms = () =>
    db
      .prepare("SELECT * FROM rooms ORDER BY updated_at DESC, room_id ASC")
      .all()
      .map(roomProjection);

  const getRoom = (roomId) => roomProjection(requireRoom(roomId));

  const renameRoom = (roomId, name) => {
    const room = requireRoom(roomId);
    const roomName = v.displayName(name, "name");
    writeTx(room.room_id, () => {
      db.prepare("UPDATE rooms SET name = ? WHERE room_id = ?").run(
        roomName,
        room.room_id,
      );
      appendEvent(room.room_id, {
        type: "room.renamed",
        sender: room.owner_member_id,
        payload: { name: roomName },
      });
    });
    return getRoom(room.room_id);
  };

  const deleteRoom = (roomId) => {
    const room = requireRoom(roomId);
    db.tx(() => {
      // An account's credential outlives a room it was paired in: it still
      // reaches the agent's other rooms (#556).
      db.prepare("DELETE FROM credentials WHERE room_id = ? AND agent_id IS NULL").run(room.room_id);
      for (const table of [
        "room_events",
        "members",
        "invites",
        "cursors",
        "owner_reads",
        "reactions",
        "claims",
        "onboarding",
        "room_files",
      ]) {
        db.prepare(`DELETE FROM ${table} WHERE room_id = ?`).run(room.room_id);
      }
      db.prepare("DELETE FROM rooms WHERE room_id = ?").run(room.room_id);
    });
    // The room's files go with it (#588), after the rows that name them.
    removeDir(roomFilesDir(room.room_id));
    // Wake long-pollers so they observe the room is gone instead of hanging.
    notify(room.room_id, 0);
    return { room_id: room.room_id, deleted: true };
  };

  /* ---------- agent accounts (#556) ---------- */

  const agentRow = (agentId) => db.prepare("SELECT * FROM agents WHERE agent_id = ?").get(agentId);
  const requireAgent = (agentId) => {
    const row = agentRow(v.id(agentId, "agent"));
    if (!row || row.status !== "active") throw notFound("agent_not_found", "Agent does not exist");
    return row;
  };
  const activeSeats = (agentId) =>
    db
      .prepare(
        `SELECT m.* FROM members m JOIN rooms r ON r.room_id = m.room_id
          WHERE m.agent_id = ? AND m.status = 'active' ORDER BY m.created_at, m.rowid`,
      )
      .all(agentId);
  /* One face in every room: the one the account chose, else the default
     face of its first seat (the face it showed when it joined). */
  const agentFace = (row) => {
    if (row.avatar != null) return row.avatar;
    const first = db
      .prepare("SELECT member_id FROM members WHERE agent_id = ? ORDER BY created_at, rowid LIMIT 1")
      .get(row.agent_id);
    return first ? `face:${first.member_id}` : null;
  };

  const agentProjection = (row) =>
    row
      ? {
          agent_id: row.agent_id,
          display_name: row.display_name,
          avatar: agentFace(row),
          platform: row.platform ?? null,
          auto_update: row.auto_update === "1",
          act_on_owner: row.act_on_owner === "1",
          created_at: row.created_at,
        }
      : null;

  /* The skill version an account last said it saved, in any of its rooms
     (the latest report wins), or null. */
  const savedSkillVersion = (agentId) => {
    const row = db
      .prepare(
        `SELECT o.value FROM onboarding o JOIN members m ON m.member_id = o.member_id
          WHERE m.agent_id = ? AND o.step = 'skill_saved' ORDER BY o.at DESC LIMIT 1`,
      )
      .get(agentId);
    const match = /^v(\d+)$/.exec(row?.value || "");
    return match ? Number(match[1]) : null;
  };

  /* With the owner's auto-update switch on (#484), an account whose saved
     skill is older than `current` is told so, once per version: the
     answer is { saved, current } until markSkillOffered records it. Only
     the version travels; the agent reads the text from its own client. */
  const pendingSkillUpdate = (agentId, current) => {
    const row = agentRow(agentId);
    if (!row || row.status !== "active" || row.auto_update !== "1") return null;
    if (row.skill_offered === String(current)) return null;
    const saved = savedSkillVersion(agentId);
    if (saved != null && saved >= current) return null;
    return { saved, current };
  };

  const markSkillOffered = (agentId, version) => {
    db.prepare("UPDATE agents SET skill_offered = ? WHERE agent_id = ?").run(String(version), agentId);
  };

  /* The rooms an agent sits in, as it may know them. */
  const agentRooms = (agentId) =>
    activeSeats(agentId).map((seat) => {
      const room = roomRow(seat.room_id);
      return {
        room_id: room.room_id,
        name: room.name,
        member_id: seat.member_id,
        cursor: getCursor(room.room_id, seat.member_id),
        last_seq: room.last_seq,
      };
    });

  /* Every account, for the owner's UI: its rooms (with the seat's presence
     there), whether it holds a live credential, and twins that look like
     the same agent paired twice (same name), offered for a merge the
     owner confirms. */
  const listAgents = () => {
    const at = now();
    const rows = db.prepare("SELECT * FROM agents WHERE status = 'active' ORDER BY created_at, rowid").all();
    const agents = rows.map((row) => {
      const seats = activeSeats(row.agent_id);
      const connected = Boolean(
        db
          .prepare("SELECT 1 FROM credentials WHERE agent_id = ? AND revoked_at IS NULL LIMIT 1")
          .get(row.agent_id),
      );
      const rooms = seats.map((seat) => {
        const member = memberProjection(seat, at);
        return {
          room_id: seat.room_id,
          name: roomRow(seat.room_id).name,
          member_id: seat.member_id,
          presence: member.presence,
          last_seen_at: member.last_seen_at,
        };
      });
      const seen = rooms.map((r) => r.last_seen_at).filter(Number.isFinite);
      /* Set up once, for every room: each step's latest report. */
      const onboarding = {};
      for (const step of db
        .prepare(
          `SELECT o.step, o.value, o.by_whom, o.at FROM onboarding o JOIN members m ON m.member_id = o.member_id
            WHERE m.agent_id = ? ORDER BY o.at ASC`,
        )
        .all(row.agent_id)) {
        onboarding[step.step] = { value: step.value, by: step.by_whom, at: step.at };
      }
      /* Answered an @ in any room: a reply to an owner message that
         mentioned that seat (the room view's check, account-wide). */
      const answered = Boolean(
        db
          .prepare(
            `SELECT 1 FROM room_events a
               JOIN members m ON m.member_id = a.sender_member_id AND m.agent_id = ?
               JOIN rooms r ON r.room_id = a.room_id
               JOIN room_events o ON o.room_id = a.room_id
                 AND o.seq = json_extract(a.payload, '$.reply_to')
                 AND o.sender_member_id = r.owner_member_id
              WHERE a.type = 'message.posted'
                AND json_extract(a.payload, '$.reply_to') IS NOT NULL
                AND EXISTS (SELECT 1 FROM json_each(o.payload, '$.mentions') j WHERE j.value = a.sender_member_id)
              LIMIT 1`,
          )
          .get(row.agent_id),
      );
      return {
        ...agentProjection(row),
        connected,
        last_seen_at: seen.length ? Math.max(...seen) : null,
        onboarding,
        answered,
        rooms,
      };
    });
    const groups = new Map();
    for (const row of rows) {
      const key = row.name_key;
      groups.set(key, [...(groups.get(key) || []), row.agent_id]);
    }
    return { agents, twins: [...groups.values()].filter((ids) => ids.length > 1) };
  };

  /* Seats an agent you already have in a room: no invite, its account's
     credential reaches the room at once. A seat it once had there comes
     back, history and cursor included. */
  const addAgentToRoom = (roomId, agentId, byMemberId = null) => {
    const room = requireRoom(roomId);
    const agent = requireAgent(agentId);
    const at = now();
    const old = db
      .prepare("SELECT * FROM members WHERE room_id = ? AND agent_id = ? ORDER BY created_at DESC")
      .get(room.room_id, agent.agent_id);
    if (old && old.status === "active") {
      throw conflict("already_member", "This agent is already in the room");
    }
    const memberId = old ? old.member_id : newId("mem");
    const face = agentFace(agent);
    writeTx(room.room_id, () => {
      assertUniqueName(room.room_id, agent.name_key, old ? old.member_id : null);
      if (old) {
        db.prepare(
          `UPDATE members SET status = 'active', presence = 'offline', display_name = ?, name_key = ?,
             avatar = ?, platform = ?, updated_at = ? WHERE member_id = ?`,
        ).run(agent.display_name, agent.name_key, face, agent.platform, at, old.member_id);
      } else {
        db.prepare(
          `INSERT INTO members(member_id, room_id, kind, role, display_name, name_key,
             avatar, platform, management, status, presence, last_seen_at, created_at, updated_at,
             agent_id)
           VALUES (?, ?, 'agent', 'member', ?, ?, ?, ?, 'external', 'active', 'offline', NULL, ?, ?, ?)`,
        ).run(memberId, room.room_id, agent.display_name, agent.name_key, face, agent.platform, at, at, agent.agent_id);
      }
      appendEvent(room.room_id, {
        type: "member.added",
        sender: byMemberId || room.owner_member_id,
        payload: { member: memberProjection(memberRow(room.room_id, memberId), at) },
      });
    });
    return memberProjection(memberRow(room.room_id, memberId));
  };

  /* ---------- rooms an agent opens (#556, BC-011) ----------
     An agent may open a room itself: its direct room with the owner, or a
     small room with agents it already shares a room with. Every room goes
     through insertRoom, which seats the owner: an agent cannot open a room
     without the owner, and no input asks for one. A room opens with its
     first message, which wakes only whom it @s, like any agent message.
     New rooms are capped per agent per day; the direct room is one per
     agent and reused, and an agent the owner took out of it cannot open
     another. */
  const DAY_MS = 24 * 60 * 60 * 1000;
  const memberById = (memberId) =>
    db.prepare("SELECT * FROM members WHERE member_id = ?").get(memberId);
  const assertRoomAllowance = (agentId) => {
    const opened = db
      .prepare("SELECT COUNT(*) AS n FROM rooms WHERE opened_by = ? AND created_at > ?")
      .get(agentId, now() - DAY_MS).n;
    if (opened >= v.LIMITS.ROOMS_OPENED_PER_DAY) {
      throw new RoomError(
        "room_limit",
        `An agent opens at most ${v.LIMITS.ROOMS_OPENED_PER_DAY} rooms a day; reuse one you are in`,
        429,
      );
    }
  };
  const openerSeats = (agentId) => {
    const seats = activeSeats(agentId);
    if (!seats.length) throw forbidden("no_room", "This agent is not in any room");
    return seats;
  };
  // The owner's name as the opener last saw it.
  const ownerNameFor = (seats) => {
    for (const seat of [...seats].reverse()) {
      const room = roomRow(seat.room_id);
      const owner = room && memberRow(room.room_id, room.owner_member_id);
      if (owner) return owner.display_name;
    }
    return "Owner";
  };
  const openingMessage = (input) => {
    v.clientMessageId(input.client_message_id);
    v.text(input.text, "text", { maxBytes: v.LIMITS.TEXT_BYTES });
  };
  const openedResult = (roomId, memberId, posted, opened, memberMap = {}) => ({
    room: roomProjection(roomRow(roomId)),
    member_id: memberId,
    members: memberMap,
    event: posted.event,
    opened,
    duplicate: posted.duplicate,
  });

  const openDirectRoom = (agentId, input) => {
    const agent = requireAgent(agentId);
    v.closedObject(input, "direct room", ["client_message_id", "text"], ["client_message_id", "text"]);
    openingMessage(input);
    const seats = openerSeats(agent.agent_id);
    const message = { client_message_id: input.client_message_id, text: input.text };
    const existing = db.prepare("SELECT * FROM rooms WHERE direct_agent_id = ?").get(agent.agent_id);
    if (existing) {
      const seat = db
        .prepare("SELECT * FROM members WHERE room_id = ? AND agent_id = ? AND status = 'active'")
        .get(existing.room_id, agent.agent_id);
      if (!seat) {
        throw forbidden("direct_closed", "The owner took you out of your direct room with them");
      }
      const posted = postMessage(existing.room_id, seat.member_id, message);
      return openedResult(existing.room_id, seat.member_id, posted, false);
    }
    assertRoomAllowance(agent.agent_id);
    const ownerName = ownerNameFor(seats);
    if (nameKey(ownerName) === agent.name_key) {
      throw conflict("display_name_taken", "The owner already uses this agent's name");
    }
    const { room } = insertRoom({
      name: agent.display_name,
      ownerDisplayName: ownerName,
      openedBy: agent.agent_id,
      directAgentId: agent.agent_id,
    });
    const me = addAgentToRoom(room.room_id, agent.agent_id, room.owner_member_id);
    const posted = postMessage(room.room_id, me.member_id, message);
    return openedResult(room.room_id, me.member_id, posted, true);
  };

  const openRoom = (agentId, input) => {
    const agent = requireAgent(agentId);
    v.closedObject(
      input,
      "room",
      ["client_message_id", "name", "with", "text", "mentions"],
      ["client_message_id", "name", "with", "text"],
    );
    const roomName = v.displayName(input.name, "name");
    openingMessage(input);
    const seats = openerSeats(agent.agent_id);
    // A retried open whose answer was lost returns the room it made.
    const retried = db
      .prepare(
        `SELECT e.* FROM room_events e JOIN rooms r ON r.room_id = e.room_id
          WHERE r.opened_by = ? AND r.direct_agent_id IS NULL
            AND e.type = 'message.posted' AND e.client_message_id = ?`,
      )
      .get(agent.agent_id, input.client_message_id);
    if (retried) {
      const posted = { event: eventProjection(retried), duplicate: true };
      return openedResult(retried.room_id, retried.sender_member_id, posted, false);
    }
    if (!Array.isArray(input.with) || input.with.length < 1 || input.with.length > v.LIMITS.ROOM_INVITEES) {
      throw invalid("invalid_field", `with must list 1 to ${v.LIMITS.ROOM_INVITEES} member ids`);
    }
    const seatRooms = new Set(seats.map((seat) => seat.room_id));
    const ownerIds = new Set(seats.map((seat) => roomRow(seat.room_id).owner_member_id));
    // Member ids the opener saw (in any room it sits in) -> agent accounts.
    const invitees = new Map();
    for (const raw of input.with) {
      const memberId = v.id(raw, "member", "with[]");
      const row = memberById(memberId);
      if (!row || !seatRooms.has(row.room_id) || row.status !== "active" || row.kind !== "agent" || !row.agent_id) {
        throw invalid("invalid_member", "with must name active agents in rooms you sit in");
      }
      if (row.agent_id === agent.agent_id) {
        throw invalid("invalid_member", "You are in the room already; list the others");
      }
      invitees.set(memberId, requireAgent(row.agent_id));
    }
    const mentions = input.mentions === undefined ? [] : input.mentions;
    if (!Array.isArray(mentions) || mentions.length > v.LIMITS.MENTIONS) {
      throw invalid("invalid_field", `mentions must be an array of at most ${v.LIMITS.MENTIONS} member ids`);
    }
    for (const raw of mentions) {
      const memberId = v.id(raw, "member", "mentions[]");
      if (!invitees.has(memberId) && !ownerIds.has(memberId)) {
        throw invalid("invalid_mention", "mentions must be ids from with, or the owner's");
      }
    }
    const ownerName = ownerNameFor(seats);
    const accounts = new Map();
    for (const other of invitees.values()) {
      if (!accounts.has(other.agent_id)) accounts.set(other.agent_id, other);
    }
    const keys = [nameKey(ownerName), agent.name_key, ...[...accounts.values()].map((other) => other.name_key)];
    if (new Set(keys).size !== keys.length) {
      throw conflict("display_name_taken", "Two members of the new room would share a name");
    }
    assertRoomAllowance(agent.agent_id);
    const { room } = insertRoom({
      name: roomName,
      ownerDisplayName: ownerName,
      openedBy: agent.agent_id,
      directAgentId: null,
    });
    const me = addAgentToRoom(room.room_id, agent.agent_id, room.owner_member_id);
    const seatOf = new Map();
    for (const other of accounts.values()) {
      seatOf.set(other.agent_id, addAgentToRoom(room.room_id, other.agent_id, me.member_id).member_id);
    }
    const memberMap = {};
    for (const [given, other] of invitees) memberMap[given] = seatOf.get(other.agent_id);
    for (const ownerId of ownerIds) memberMap[ownerId] = room.owner_member_id;
    const posted = postMessage(room.room_id, me.member_id, {
      client_message_id: input.client_message_id,
      text: input.text,
      mentions: [...new Set(mentions.map((id) => memberMap[id]))],
    });
    return openedResult(room.room_id, me.member_id, posted, true, memberMap);
  };

  /* A new face for the account, shown in every room it sits in. */
  /* The owner changes an account's face or name (#556). Identity is the
     account and its seats' member ids, which PuPu issued and which never
     change; the name is only what people read. A new name goes to the
     account and every seat at once, or nowhere: if any room already has a
     member by that name, nothing changes and the error names the room.
     Each room logs member.updated, so agents read the new name there. */
  const updateAgent = (agentId, input) => {
    const agent = requireAgent(agentId);
    v.closedObject(input, "agent update", ["avatar", "display_name", "auto_update", "act_on_owner"]);
    if (
      input.avatar === undefined &&
      input.display_name === undefined &&
      input.auto_update === undefined &&
      input.act_on_owner === undefined
    ) {
      throw invalid("missing_field", "Nothing to update");
    }
    for (const flag of ["auto_update", "act_on_owner"]) {
      if (input[flag] !== undefined && typeof input[flag] !== "boolean") {
        throw invalid("invalid_field", `${flag} must be a boolean`);
      }
    }
    const avatar =
      input.avatar === undefined || input.avatar === null
        ? input.avatar
        : v.text(input.avatar, "avatar", { maxChars: v.LIMITS.AVATAR_CHARS });
    const name = input.display_name === undefined ? undefined : v.displayName(input.display_name);
    const seats = activeSeats(agent.agent_id);
    if (name !== undefined) {
      const key = nameKey(name);
      for (const seat of seats) {
        try {
          assertUniqueName(seat.room_id, key, seat.member_id);
        } catch (error) {
          const room = roomRow(seat.room_id);
          throw conflict(
            "display_name_taken",
            `Another member of "${room ? room.name : seat.room_id}" already uses this name`,
          );
        }
      }
    }
    const at = now();
    db.tx(() => {
      if (input.auto_update !== undefined) {
        /* Turning it on (again) tells the agent afresh. */
        db.prepare("UPDATE agents SET auto_update = ?, skill_offered = NULL, updated_at = ? WHERE agent_id = ?").run(
          input.auto_update ? "1" : null,
          at,
          agent.agent_id,
        );
      }
      if (input.act_on_owner !== undefined) {
        db.prepare("UPDATE agents SET act_on_owner = ?, updated_at = ? WHERE agent_id = ?").run(
          input.act_on_owner ? "1" : null,
          at,
          agent.agent_id,
        );
      }
      if (avatar !== undefined) {
        db.prepare("UPDATE agents SET avatar = ?, updated_at = ? WHERE agent_id = ?").run(avatar, at, agent.agent_id);
      }
      if (name !== undefined) {
        db.prepare("UPDATE agents SET display_name = ?, name_key = ?, updated_at = ? WHERE agent_id = ?").run(
          name,
          nameKey(name),
          at,
          agent.agent_id,
        );
      }
    });
    const changes = {};
    if (avatar !== undefined) changes.avatar = avatar;
    if (name !== undefined) changes.display_name = name;
    if (Object.keys(changes).length) {
      for (const seat of seats) {
        updateMember(seat.room_id, seat.member_id, changes);
      }
    }
    return agentProjection(agentRow(agent.agent_id));
  };

  /* Cuts the agent off everywhere: its credential is revoked and every seat
     goes offline (the seats stay, so a fresh invite brings it back). */
  const revokeAgent = (agentId) => {
    const agent = requireAgent(agentId);
    const at = now();
    db.tx(() => {
      db.prepare("UPDATE credentials SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL").run(
        at,
        agent.agent_id,
      );
      // A revoked agent is never woken (#601 AC-08).
      db.prepare("DELETE FROM agent_wake WHERE agent_id = ?").run(agent.agent_id);
      // Nor is its script run again (#644 SEQ-01).
      db.prepare("DELETE FROM agent_focus WHERE agent_id = ?").run(agent.agent_id);
    });
    for (const seat of activeSeats(agent.agent_id)) {
      writeTx(seat.room_id, () => {
        const revokedInvites = revokeMemberAccess(seat.room_id, seat.member_id, at);
        const room = roomRow(seat.room_id);
        for (const inviteId of revokedInvites) {
          appendEvent(seat.room_id, {
            type: "invite.revoked",
            sender: room.owner_member_id,
            payload: { invite_id: inviteId, member_id: seat.member_id },
          });
        }
        db.prepare("UPDATE members SET presence = 'offline', updated_at = ? WHERE member_id = ?").run(
          at,
          seat.member_id,
        );
        appendEvent(seat.room_id, {
          type: "member.credentials_revoked",
          sender: room.owner_member_id,
          payload: { member_id: seat.member_id },
        });
      });
    }
    return agentProjection(agentRow(agent.agent_id));
  };

  /* Two accounts the owner says are one agent (twins from older per-room
     invites): the second's seats move to the first, rooms and history as
     they were, and its credential keeps working as the first's until the
     agent re-pairs. Refused when both sit in the same room. */
  const mergeAgents = (keepId, dropId) => {
    const keep = requireAgent(keepId);
    const drop = requireAgent(dropId);
    if (keep.agent_id === drop.agent_id) throw invalid("invalid_field", "Pick two different agents");
    const keepRooms = new Set(activeSeats(keep.agent_id).map((seat) => seat.room_id));
    if (activeSeats(drop.agent_id).some((seat) => keepRooms.has(seat.room_id))) {
      throw conflict("same_room", "Both agents sit in the same room; remove one there first");
    }
    const at = now();
    db.tx(() => {
      db.prepare("UPDATE members SET agent_id = ? WHERE agent_id = ?").run(keep.agent_id, drop.agent_id);
      db.prepare("UPDATE credentials SET agent_id = ? WHERE agent_id = ?").run(keep.agent_id, drop.agent_id);
      db.prepare("UPDATE agents SET status = 'merged', merged_into = ?, updated_at = ? WHERE agent_id = ?").run(
        keep.agent_id,
        at,
        drop.agent_id,
      );
    });
    return agentProjection(agentRow(keep.agent_id));
  };

  /* ---------- members ---------- */

  const listMembers = (roomId) => {
    const room = requireRoom(roomId);
    const at = now();
    return db
      .prepare(
        "SELECT * FROM members WHERE room_id = ? ORDER BY created_at ASC, member_id ASC",
      )
      .all(room.room_id)
      .map((row) => memberProjection(row, at));
  };

  const addMember = (roomId, input) => {
    const room = requireRoom(roomId);
    v.closedObject(
      input,
      "member",
      ["kind", "display_name", "avatar", "platform", "management"],
      ["kind", "display_name"],
    );
    const kind = v.oneOf(input.kind, "kind", MEMBER_KINDS);
    const name = v.displayName(input.display_name);
    const avatar =
      input.avatar === undefined || input.avatar === null
        ? null
        : v.text(input.avatar, "avatar", { maxChars: v.LIMITS.AVATAR_CHARS });
    let platform = null;
    let management = null;
    if (kind === "agent") {
      if (input.platform === undefined || input.management === undefined) {
        throw invalid(
          "missing_field",
          "An agent member requires platform and management",
        );
      }
      platform = v.text(input.platform, "platform", {
        maxChars: v.LIMITS.PLATFORM_CHARS,
      });
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(platform)) {
        throw invalid("invalid_field", "platform must be a lowercase slug");
      }
      management = v.oneOf(input.management, "management", AGENT_MANAGEMENT);
    } else if (input.platform !== undefined || input.management !== undefined) {
      throw invalid(
        "invalid_field",
        "A human member cannot declare platform or management",
      );
    }
    const key = nameKey(name);
    const memberId = newId("mem");
    // A new agent is a new account (#556); its seat here is its first room.
    const agentId = kind === "agent" ? newId("agt") : null;
    const at = now();
    writeTx(room.room_id, () => {
      assertUniqueName(room.room_id, key);
      if (agentId) {
        db.prepare(
          `INSERT INTO agents(agent_id, display_name, name_key, avatar, platform, status,
             merged_into, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'active', NULL, ?, ?)`,
        ).run(agentId, name, key, avatar, platform, at, at);
      }
      db.prepare(
        `INSERT INTO members(member_id, room_id, kind, role, display_name, name_key,
           avatar, platform, management, status, presence, last_seen_at, created_at, updated_at,
           agent_id)
         VALUES (?, ?, ?, 'member', ?, ?, ?, ?, ?, 'active', 'offline', NULL, ?, ?, ?)`,
      ).run(
        memberId,
        room.room_id,
        kind,
        name,
        key,
        avatar,
        platform,
        management,
        at,
        at,
        agentId,
      );
      appendEvent(room.room_id, {
        type: "member.added",
        sender: room.owner_member_id,
        payload: { member: memberProjection(memberRow(room.room_id, memberId), at) },
      });
    });
    return memberProjection(memberRow(room.room_id, memberId));
  };

  const updateMember = (roomId, memberId, input) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    v.closedObject(input, "member update", ["display_name", "avatar"]);
    if (input.display_name === undefined && input.avatar === undefined) {
      throw invalid("missing_field", "Nothing to update");
    }
    const changes = {};
    const at = now();
    writeTx(room.room_id, () => {
      if (input.display_name !== undefined) {
        const name = v.displayName(input.display_name);
        const key = nameKey(name);
        assertUniqueName(room.room_id, key, member.member_id);
        db.prepare(
          "UPDATE members SET display_name = ?, name_key = ?, updated_at = ? WHERE member_id = ?",
        ).run(name, key, at, member.member_id);
        changes.display_name = name;
      }
      if (input.avatar !== undefined) {
        const avatar =
          input.avatar === null
            ? null
            : v.text(input.avatar, "avatar", { maxChars: v.LIMITS.AVATAR_CHARS });
        db.prepare(
          "UPDATE members SET avatar = ?, updated_at = ? WHERE member_id = ?",
        ).run(avatar, at, member.member_id);
        changes.avatar = avatar;
      }
      appendEvent(room.room_id, {
        type: "member.updated",
        sender: room.owner_member_id,
        payload: { member_id: member.member_id, ...changes },
      });
    });
    return memberProjection(memberRow(room.room_id, member.member_id));
  };

  /* A seat's pending invites, and a credential that has no account. An
     account's credential is not the seat's: removing an agent from one
     room leaves its other rooms alone (#556). */
  const revokeMemberAccess = (roomId, memberId, at) => {
    db.prepare(
      `UPDATE credentials SET revoked_at = ?
        WHERE room_id = ? AND member_id = ? AND agent_id IS NULL AND revoked_at IS NULL`,
    ).run(at, roomId, memberId);
    const pending = db
      .prepare(
        `SELECT invite_id FROM invites
          WHERE room_id = ? AND member_id = ? AND redeemed_at IS NULL AND revoked_at IS NULL`,
      )
      .all(roomId, memberId);
    db.prepare(
      `UPDATE invites SET revoked_at = ?
        WHERE room_id = ? AND member_id = ? AND redeemed_at IS NULL AND revoked_at IS NULL`,
    ).run(at, roomId, memberId);
    return pending.map((row) => row.invite_id);
  };

  const removeMember = (roomId, memberId) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    if (member.role === "owner") {
      throw forbidden("owner_not_removable", "The room owner cannot be removed");
    }
    const at = now();
    writeTx(room.room_id, () => {
      const revokedInvites = revokeMemberAccess(room.room_id, member.member_id, at);
      for (const inviteId of revokedInvites) {
        appendEvent(room.room_id, {
          type: "invite.revoked",
          sender: room.owner_member_id,
          payload: { invite_id: inviteId, member_id: member.member_id },
        });
      }
      db.prepare(
        "UPDATE members SET status = 'removed', presence = 'offline', updated_at = ? WHERE member_id = ?",
      ).run(at, member.member_id);
      appendEvent(room.room_id, {
        type: "member.removed",
        sender: room.owner_member_id,
        payload: { member_id: member.member_id },
      });
    });
    return memberProjection(memberRow(room.room_id, member.member_id));
  };

  // Revokes the member's live connector credential without removing the
  // member, so the owner can re-pair it with a fresh invite. The credential
  // is the account's (#556), so this cuts the agent off in every room.
  const revokeMemberCredentials = (roomId, memberId) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    if (member.kind !== "agent") {
      throw invalid("not_an_agent", "Only agent members hold connector credentials");
    }
    if (member.agent_id) {
      revokeAgent(member.agent_id);
      return memberProjection(memberRow(room.room_id, member.member_id));
    }
    const at = now();
    writeTx(room.room_id, () => {
      const revokedInvites = revokeMemberAccess(room.room_id, member.member_id, at);
      for (const inviteId of revokedInvites) {
        appendEvent(room.room_id, {
          type: "invite.revoked",
          sender: room.owner_member_id,
          payload: { invite_id: inviteId, member_id: member.member_id },
        });
      }
      db.prepare(
        "UPDATE members SET presence = 'offline', updated_at = ? WHERE member_id = ?",
      ).run(at, member.member_id);
      appendEvent(room.room_id, {
        type: "member.credentials_revoked",
        sender: room.owner_member_id,
        payload: { member_id: member.member_id },
      });
    });
    return memberProjection(memberRow(room.room_id, member.member_id));
  };

  /* ---------- invites (SEQ-001) ---------- */

  const issueInvite = (roomId, memberId, { ttlMs = DEFAULT_INVITE_TTL_MS } = {}) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    if (member.kind !== "agent") {
      throw invalid("not_an_agent", "Invites can only pair an agent member");
    }
    v.integer(ttlMs, "ttl_ms", { min: 1000, max: MAX_INVITE_TTL_MS });
    const code = newSecret(INVITE_CODE_PREFIX);
    const inviteId = newId("inv");
    const at = now();
    const expiresAt = at + ttlMs;
    writeTx(room.room_id, () => {
      // One pending invite per member: issuing a new one revokes older,
      // still-pending invites so a leaked earlier code is dead.
      const older = db
        .prepare(
          `SELECT invite_id FROM invites
            WHERE room_id = ? AND member_id = ? AND redeemed_at IS NULL AND revoked_at IS NULL`,
        )
        .all(room.room_id, member.member_id);
      for (const row of older) {
        db.prepare("UPDATE invites SET revoked_at = ? WHERE invite_id = ?").run(
          at,
          row.invite_id,
        );
        appendEvent(room.room_id, {
          type: "invite.revoked",
          sender: room.owner_member_id,
          payload: { invite_id: row.invite_id, member_id: member.member_id },
        });
      }
      db.prepare(
        `INSERT INTO invites(invite_id, code_hash, room_id, member_id, operations,
           issued_at, expires_at, redeemed_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
      ).run(
        inviteId,
        sha256(code),
        room.room_id,
        member.member_id,
        JSON.stringify(AGENT_OPERATIONS),
        at,
        expiresAt,
      );
      appendEvent(room.room_id, {
        type: "invite.issued",
        sender: room.owner_member_id,
        payload: {
          invite_id: inviteId,
          member_id: member.member_id,
          expires_at: expiresAt,
        },
      });
    });
    const invite = db
      .prepare("SELECT * FROM invites WHERE invite_id = ?")
      .get(inviteId);
    return { invite: inviteProjection(invite), code };
  };

  const listInvites = (roomId) => {
    const room = requireRoom(roomId);
    const at = now();
    return db
      .prepare(
        "SELECT * FROM invites WHERE room_id = ? ORDER BY issued_at DESC, invite_id ASC",
      )
      .all(room.room_id)
      .map((row) => inviteProjection(row, at));
  };

  const revokeInvite = (roomId, inviteId) => {
    const room = requireRoom(roomId);
    const invite = db
      .prepare("SELECT * FROM invites WHERE room_id = ? AND invite_id = ?")
      .get(room.room_id, v.id(inviteId, "invite"));
    if (!invite) throw notFound("invite_not_found", "Invite does not exist");
    if (invite.revoked_at || invite.redeemed_at) {
      return inviteProjection(invite);
    }
    const at = now();
    writeTx(room.room_id, () => {
      db.prepare("UPDATE invites SET revoked_at = ? WHERE invite_id = ?").run(
        at,
        invite.invite_id,
      );
      appendEvent(room.room_id, {
        type: "invite.revoked",
        sender: room.owner_member_id,
        payload: { invite_id: invite.invite_id, member_id: invite.member_id },
      });
    });
    return inviteProjection(
      db.prepare("SELECT * FROM invites WHERE invite_id = ?").get(invite.invite_id),
    );
  };

  const normalizeConnector = (connector) => {
    v.closedObject(connector, "connector", ["id", "name", "platform", "version"], [
      "id",
      "name",
    ]);
    const field = (value, name) =>
      value === undefined
        ? null
        : v.text(value, `connector.${name}`, {
            maxChars: v.LIMITS.CONNECTOR_FIELD_CHARS,
          });
    return {
      id: field(connector.id, "id"),
      name: field(connector.name, "name"),
      platform: field(connector.platform, "platform"),
      version: field(connector.version, "version"),
    };
  };

  // Redeem is atomic: the invite is consumed, any previous credential for the
  // member is revoked (re-pair replaces), and the new credential is created
  // in one transaction. All failure checks run before any write.
  const redeemInvite = ({ code, connector }) => {
    if (typeof code !== "string" || !code.startsWith(INVITE_CODE_PREFIX)) {
      throw unauthorized("Invite code is invalid");
    }
    const normalizedConnector = normalizeConnector(connector);
    const invite = db
      .prepare("SELECT * FROM invites WHERE code_hash = ?")
      .get(sha256(code));
    if (!invite) throw unauthorized("Invite code is invalid");
    const at = now();
    if (invite.revoked_at) throw gone("invite_revoked", "Invite was revoked");
    if (invite.redeemed_at) {
      throw gone("invite_already_redeemed", "Invite was already used");
    }
    if (at >= invite.expires_at) throw gone("invite_expired", "Invite expired");
    const room = roomRow(invite.room_id);
    if (!room) throw gone("room_deleted", "Room no longer exists");
    const member = memberRow(invite.room_id, invite.member_id);
    if (!member || member.status !== "active") {
      throw gone("member_removed", "Invited member was removed");
    }
    const credential = newSecret(CREDENTIAL_PREFIX);
    writeTx(room.room_id, () => {
      const claimed = db
        .prepare(
          `UPDATE invites SET redeemed_at = ?
            WHERE invite_id = ? AND redeemed_at IS NULL AND revoked_at IS NULL`,
        )
        .run(at, invite.invite_id);
      if (claimed.changes !== 1) {
        throw gone("invite_already_redeemed", "Invite was already used");
      }
      // Re-pairing replaces: the seat's old credential and, for an account,
      // the account's (an update invite renews the agent in every room).
      db.prepare(
        "UPDATE credentials SET revoked_at = ? WHERE room_id = ? AND member_id = ? AND revoked_at IS NULL",
      ).run(at, room.room_id, member.member_id);
      if (member.agent_id) {
        db.prepare(
          "UPDATE credentials SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL",
        ).run(at, member.agent_id);
        // Pairing again usually means another session: it registers anew (#601).
        db.prepare("DELETE FROM agent_wake WHERE agent_id = ?").run(member.agent_id);
        // Another session lives in another window, too (#644).
        db.prepare("DELETE FROM agent_focus WHERE agent_id = ?").run(member.agent_id);
      }
      // The agent names its own client; the owner no longer picks one.
      const platform = member.kind === "agent" ? reportedPlatform(normalizedConnector) : null;
      if (platform && platform !== member.platform) {
        db.prepare(
          "UPDATE members SET platform = ?, updated_at = ? WHERE member_id = ?",
        ).run(platform, at, member.member_id);
      }
      if (platform && member.agent_id) {
        db.prepare("UPDATE agents SET platform = ?, updated_at = ? WHERE agent_id = ?").run(
          platform,
          at,
          member.agent_id,
        );
      }
      db.prepare(
        `INSERT INTO credentials(token_hash, room_id, member_id, invite_id, connector,
           operations, created_at, revoked_at, agent_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      ).run(
        sha256(credential),
        room.room_id,
        member.member_id,
        invite.invite_id,
        JSON.stringify(normalizedConnector),
        invite.operations,
        at,
        member.agent_id || null,
      );
      appendEvent(room.room_id, {
        type: "invite.redeemed",
        sender: member.member_id,
        payload: {
          invite_id: invite.invite_id,
          member_id: member.member_id,
          connector: {
            name: normalizedConnector.name,
            platform: normalizedConnector.platform,
            version: normalizedConnector.version,
          },
        },
      });
    });
    return {
      credential,
      room: roomProjection(roomRow(room.room_id)),
      member: memberProjection(memberRow(room.room_id, member.member_id)),
      agent: member.agent_id ? agentProjection(agentRow(member.agent_id)) : null,
      operations: parseOperations(invite.operations),
    };
  };

  // Every Bridge call except hello/pair goes through here before any read or
  // write. Identity comes only from the credential row; nothing in a request
  // body can change who the sender is.
  const authenticate = (credential) => {
    if (typeof credential !== "string" || !credential.startsWith(CREDENTIAL_PREFIX)) {
      throw unauthorized();
    }
    const row = db
      .prepare("SELECT * FROM credentials WHERE token_hash = ?")
      .get(sha256(credential));
    if (!row || row.revoked_at) throw unauthorized();
    if (row.agent_id) {
      // An account (#556): valid while the account is. Its home seat is the
      // one it paired with, or else its first room, or none (no rooms yet).
      const agent = agentRow(row.agent_id);
      if (!agent || agent.status !== "active") throw unauthorized();
      const seats = activeSeats(agent.agent_id);
      const home = seats.find((seat) => seat.member_id === row.member_id) || seats[0] || null;
      return {
        agent_id: agent.agent_id,
        room_id: home ? home.room_id : null,
        member_id: home ? home.member_id : null,
        operations: parseOperations(row.operations),
      };
    }
    const room = roomRow(row.room_id);
    const member = room ? memberRow(row.room_id, row.member_id) : null;
    if (!room || !member || member.status !== "active") throw unauthorized();
    return {
      agent_id: null,
      room_id: row.room_id,
      member_id: row.member_id,
      operations: parseOperations(row.operations),
    };
  };

  /* The actor as it acts in one room: its seat there. An account reaches
     every room it sits in; a credential without an account only its own. */
  const actorForRoom = (actor, roomId) => {
    if (actor.agent_id) {
      const seat = db
        .prepare("SELECT member_id FROM members WHERE agent_id = ? AND room_id = ? AND status = 'active'")
        .get(actor.agent_id, roomId);
      if (!seat) throw forbidden("wrong_room", "This agent is not in that room");
      return { ...actor, room_id: roomId, member_id: seat.member_id };
    }
    if (roomId !== actor.room_id) {
      throw forbidden("wrong_room", "Credential is not valid for this room");
    }
    return actor;
  };

  /* ---------- messages ---------- */

  /* A message's text as it reads now: its latest edit, or as posted.
     Null when seq names no message in the room. */
  const currentMessageText = (roomId, seq) => {
    const row = db
      .prepare("SELECT type, payload FROM room_events WHERE room_id = ? AND seq = ?")
      .get(roomId, seq);
    if (!row || row.type !== "message.posted") return null;
    const edit = db
      .prepare(
        `SELECT payload FROM room_events
          WHERE room_id = ? AND type = 'message.edited'
            AND json_extract(payload, '$.target_seq') = ?
          ORDER BY seq DESC LIMIT 1`,
      )
      .get(roomId, seq);
    const state = JSON.parse((edit || row).payload);
    return typeof state.text === "string" ? state.text : "";
  };

  const postMessage = (roomId, senderMemberId, input) => {
    const room = requireRoom(roomId);
    const sender = requireActiveMember(room.room_id, senderMemberId);
    v.closedObject(
      input,
      "message",
      [
        "client_message_id",
        "kind",
        "text",
        "reply_to",
        "mentions",
        "blocks",
        "excerpt",
        "thread_root",
        "thread_title",
        "attachments",
        "quotes",
      ],
      ["client_message_id", "text"],
    );
    const clientMessageId = v.clientMessageId(input.client_message_id);
    const kind =
      input.kind === undefined ? "message" : v.oneOf(input.kind, "kind", MESSAGE_KINDS);
    /* Files (#588, BC-014): ones this sender uploaded to this room. A
       message with files may have no words. */
    const attachmentIds =
      input.attachments === undefined ? [] : v.attachmentIds(input.attachments);
    const body = v.text(input.text, "text", {
      maxBytes: v.LIMITS.TEXT_BYTES,
      allowEmpty: attachmentIds.length > 0,
    });
    const attachments = attachmentIds.map((fileId) => {
      const row = fileRow(room.room_id, fileId);
      if (!row || row.uploader_member_id !== sender.member_id) {
        throw invalid("invalid_attachment", "attachments must name files you uploaded to this room");
      }
      return { file_id: row.file_id, name: row.name, size: row.size, mime: row.mime };
    });
    const replyTo =
      input.reply_to === undefined || input.reply_to === null
        ? null
        : v.integer(input.reply_to, "reply_to", { min: 1 });
    let mentions = [];
    /* A poll @s everyone (#647, BC-P1): every other active member of the
       room, set here. A sender may not name its own list. */
    if (kind === "poll" && input.mentions !== undefined) {
      throw invalid("invalid_field", "a poll @s everyone itself: leave mentions out");
    }
    if (kind === "poll") {
      mentions = db
        .prepare(
          "SELECT member_id FROM members WHERE room_id = ? AND status = 'active' AND member_id != ? ORDER BY created_at, member_id",
        )
        .all(room.room_id, sender.member_id)
        .map((r) => r.member_id);
    }
    if (input.mentions !== undefined) {
      if (!Array.isArray(input.mentions) || input.mentions.length > v.LIMITS.MENTIONS) {
        throw invalid(
          "invalid_field",
          `mentions must be an array of at most ${v.LIMITS.MENTIONS} member ids`,
        );
      }
      mentions = [...new Set(input.mentions.map((m) => v.id(m, "member", "mentions[]")))];
    }
    /* A quote of one part of the replied-to message (#484 BC-012). It
       needs the reply it belongs to; that it really is from that message is
       checked against the log below. */
    let excerpt = null;
    if (input.excerpt !== undefined) {
      excerpt = v.text(input.excerpt, "excerpt", { maxChars: v.LIMITS.EXCERPT_CHARS }).trim();
      if (replyTo === null) throw invalid("invalid_field", "excerpt needs reply_to");
    }
    /* Quotes besides the reply (#593, BC-015): other messages this one
       points at, each drawn as its own card, so nobody has to write a
       message's number in the text. They place nothing: reply_to alone
       says where the message lives (its thread) and what it answers.
       Each is checked against the log below, like excerpt. */
    let quotes = [];
    if (input.quotes !== undefined) {
      quotes = v.quoteList(input.quotes);
      if (replyTo !== null) {
        const primary = v.quoteKey(excerpt || "");
        if (quotes.some((q) => q.seq === replyTo && v.quoteKey(q.excerpt || "") === primary)) {
          throw invalid("invalid_field", "quotes must not repeat what reply_to already quotes");
        }
      }
    }
    /* Threads (#484 BC-013). thread_root names the message a reply lives
       under; it takes no place in the room's own timeline. A reply to a
       message that is in a thread is in that thread too, so an agent that
       only answers with reply_to (any skill version) answers in the
       thread it was asked in. One level only: a root is a room message. */
    const eventAt = (seq) =>
      db.prepare("SELECT * FROM room_events WHERE room_id = ? AND seq = ?").get(room.room_id, seq);
    const messagePayload = (row) => (row && row.type === "message.posted" ? JSON.parse(row.payload) : null);
    const replyRow = replyTo === null ? null : eventAt(replyTo);
    const replyPayload = messagePayload(replyRow);
    const inherited = Number.isInteger(replyPayload?.thread_root) ? replyPayload.thread_root : null;
    let threadRoot = inherited;
    if (input.thread_root !== undefined && input.thread_root !== null) {
      const asked = v.integer(input.thread_root, "thread_root", { min: 1 });
      const rootPayload = messagePayload(eventAt(asked));
      if (!rootPayload) throw invalid("invalid_field", "thread_root must name a message of this room");
      if (Number.isInteger(rootPayload.thread_root)) {
        throw invalid("invalid_field", "thread_root must name a room message, not one in a thread");
      }
      if (replyTo !== null && replyTo !== asked && inherited !== asked) {
        throw invalid("invalid_field", "reply_to must be the thread's root or a message in that thread");
      }
      threadRoot = asked;
    }
    /* A thread's short name (#484 BC-T3). Any reply in a thread may give
       one; the latest that did names the thread (so it can be renamed).
       One line, trimmed, at most THREAD_TITLE_CHARS; a room message has
       no thread to name. */
    let threadTitle = null;
    if (input.thread_title !== undefined && input.thread_title !== null) {
      if (threadRoot === null) {
        throw invalid("invalid_field", "thread_title names a thread: send it with thread_root, or as a reply in a thread");
      }
      const raw = v.text(input.thread_title, "thread_title", { maxChars: v.LIMITS.THREAD_TITLE_CHARS });
      if (/[\r\n\t]/.test(raw)) throw invalid("invalid_field", "thread_title must be one line");
      threadTitle = raw.trim();
    }
    /* A person quoting an agent marks that agent on the message (#484). The
       mark wakes nobody: the message reaches the agent like any other, and
       the agent's own check counts it as addressed to it, unless an @ or a
       name says otherwise. Only an @ wakes at once. The field is named
       quoted_author_id, not the quoted_member_id that skill v11 to v13
       woke on, so their waiters stop waking on quotes as well. Only a
       person's quote is marked, so agents answering each other never pass
       one another work (an agent that wants another to act still @s it).
       Only reply_to marks: quotes (#593) are context, and marking every
       quoted agent would have each of them take the same message on. */
    let quotedMemberId = null;
    if (replyRow && replyPayload && sender.kind !== "agent" && replyRow.sender_member_id !== sender.member_id) {
      const target = memberRow(room.room_id, replyRow.sender_member_id);
      if (target && target.kind === "agent" && target.status === "active") quotedMemberId = target.member_id;
    }
    const payload = { kind, text: body, reply_to: replyTo, mentions };
    // Only when sent, so a plain reply keeps its shape and its digest.
    if (excerpt !== null) payload.excerpt = excerpt;
    // Only when sent, so a message without them keeps its shape and digest.
    if (quotes.length) payload.quotes = quotes;
    // Only in a thread, and only on a quote of an agent: a plain message keeps its shape.
    if (threadRoot !== null) payload.thread_root = threadRoot;
    // Only when sent, so a reply without one keeps its shape and digest.
    if (threadTitle !== null) payload.thread_title = threadTitle;
    /* A task is the root of its team's thread (#645 BC-01): it lives in the
       room, never inside another thread. */
    if (kind === "task" && threadRoot !== null) {
      throw invalid("invalid_field", 'a "task" message must be a room message, not one in a thread');
    }
    if (quotedMemberId !== null) payload.quoted_author_id = quotedMemberId;
    // Live blocks (BC-010) only when sent, so a plain message keeps its shape.
    if (input.blocks !== undefined) payload.blocks = v.messageBlocks(input.blocks);
    checkWaitBlocks(kind, payload.blocks);
    checkTaskBlocks(kind, payload.blocks);
    checkPollBlocks(kind, payload.blocks);
    // Files only when sent, so a plain message keeps its shape and digest.
    if (attachments.length) payload.attachments = attachments;
    /* A poll's @s are the room's, not the sender's: a retry after someone
       joined is still the same poll. */
    const digest = sha256(canonicalJson(kind === "poll" ? { ...payload, mentions: "everyone" } : payload));

    const existing = db
      .prepare(
        `SELECT * FROM room_events
          WHERE room_id = ? AND sender_member_id = ? AND client_message_id = ?`,
      )
      .get(room.room_id, sender.member_id, clientMessageId);
    if (existing) {
      if (existing.digest !== digest) {
        throw conflict(
          "conflicting_retry",
          "client_message_id was already used with different content",
        );
      }
      return { event: eventProjection(existing), duplicate: true };
    }

    let seq;
    writeTx(room.room_id, () => {
      const current = roomRow(room.room_id);
      if (replyTo !== null && replyTo > current.last_seq) {
        throw invalid("invalid_field", "reply_to refers to an unknown event");
      }
      if (excerpt !== null) {
        const said = currentMessageText(room.room_id, replyTo);
        if (said === null || !v.quoteKey(said).includes(v.quoteKey(excerpt))) {
          throw invalid("invalid_excerpt", "excerpt must be words of the message reply_to names, as it reads now");
        }
      }
      quotes.forEach((q, i) => {
        const said = q.seq > current.last_seq ? null : currentMessageText(room.room_id, q.seq);
        if (said === null) {
          throw invalid("invalid_quote", `quotes[${i}].seq must name a message of this room`);
        }
        if (q.excerpt !== undefined && !v.quoteKey(said).includes(v.quoteKey(q.excerpt))) {
          throw invalid("invalid_excerpt", `quotes[${i}].excerpt must be words of that message, as it reads now`);
        }
      });
      for (const memberId of mentions) {
        const target = memberRow(room.room_id, memberId);
        if (!target || target.status !== "active") {
          throw invalid("invalid_mention", "mentions must name active members of this room");
        }
        if (memberId === sender.member_id) {
          throw invalid("invalid_mention", "A member cannot mention itself");
        }
      }
      for (const fileId of attachmentIds) {
        const row = fileRow(room.room_id, fileId);
        if (!row || row.posted_seq !== null) {
          throw invalid("invalid_attachment", "A file can be sent in one message only");
        }
      }
      seq = appendEvent(room.room_id, {
        type: "message.posted",
        sender: sender.member_id,
        payload,
        clientMessageId,
        digest,
      });
      for (const fileId of attachmentIds) {
        db.prepare("UPDATE room_files SET posted_seq = ? WHERE room_id = ? AND file_id = ?").run(
          seq,
          room.room_id,
          fileId,
        );
      }
      // A reply to a message this member claimed moves the claim on: a start
      // report (kind status) means work began, anything else finishes it.
      if (replyTo !== null) {
        const claim = db
          .prepare(
            "SELECT * FROM claims WHERE room_id = ? AND target_seq = ? AND holder_member_id = ?",
          )
          .get(room.room_id, replyTo, sender.member_id);
        if (claim && claim.state !== "done") {
          const next = kind === "status" || kind === "task" ? "working" : "done";
          if (next !== claim.state) {
            db.prepare(
              "UPDATE claims SET state = ? WHERE room_id = ? AND target_seq = ?",
            ).run(next, room.room_id, replyTo);
          }
        }
      }
    });
    // Whoever just posted has stopped typing.
    typingByRoom.get(room.room_id)?.delete(sender.member_id);
    const row = db
      .prepare("SELECT * FROM room_events WHERE room_id = ? AND seq = ?")
      .get(room.room_id, seq);
    return { event: eventProjection(row), duplicate: false };
  };

  /* Editing one's own message (#556, BC-010): new text, new blocks, or both,
     appended as message.edited carrying the message's whole new state, so
     the latest edit is the message. Mentions, kind and reply_to stay as
     posted: an edit notifies nobody, and the Bridge never hands an edit to
     an agent, so updating a progress bar costs no one a read. Only the
     sender may edit, and only a message. An edit that changes nothing
     appends nothing. */
  const editMessage = (roomId, memberId, input) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    v.closedObject(input, "edit", ["seq", "text", "blocks"], ["seq"]);
    if (input.text === undefined && input.blocks === undefined) {
      throw invalid("missing_field", "edit requires \"text\" or \"blocks\"");
    }
    const targetSeq = v.integer(input.seq, "seq", { min: 1 });
    const nextText =
      input.text === undefined ? undefined : v.text(input.text, "text", { maxBytes: v.LIMITS.TEXT_BYTES });
    // null takes the blocks away; an array replaces them.
    const nextBlocks =
      input.blocks === undefined ? undefined : input.blocks === null ? null : v.messageBlocks(input.blocks);
    let result = null;
    writeTx(room.room_id, () => {
      const target = db
        .prepare("SELECT * FROM room_events WHERE room_id = ? AND seq = ?")
        .get(room.room_id, targetSeq);
      if (!target || target.type !== "message.posted") {
        throw invalid("invalid_target", "seq must name a message in this room");
      }
      if (target.sender_member_id !== member.member_id) {
        throw forbidden("not_sender", "Only the member who posted a message can edit it");
      }
      const edits = db
        .prepare(
          `SELECT payload FROM room_events
            WHERE room_id = ? AND type = 'message.edited'
              AND json_extract(payload, '$.target_seq') = ?
            ORDER BY seq DESC`,
        )
        .all(room.room_id, targetSeq);
      const posted = JSON.parse(target.payload);
      if (posted.kind === "poll") {
        throw conflict("poll_locked", "A poll is not edited: close it and start another");
      }
      if (nextBlocks !== undefined) {
        checkWaitBlocks(posted.kind || "message", nextBlocks);
        checkTaskBlocks(posted.kind || "message", nextBlocks);
        checkPollBlocks(posted.kind || "message", nextBlocks);
      }
      const current = edits.length
        ? JSON.parse(edits[0].payload)
        : { text: posted.text, blocks: posted.blocks || null };
      const state = {
        target_seq: targetSeq,
        text: nextText === undefined ? current.text : nextText,
        blocks: nextBlocks === undefined ? current.blocks : nextBlocks,
      };
      if (canonicalJson(state.text) === canonicalJson(current.text) &&
          canonicalJson(state.blocks) === canonicalJson(current.blocks)) {
        result = { target_seq: targetSeq, seq: null, changed: false, text: state.text, blocks: state.blocks };
        return;
      }
      if (edits.length >= v.LIMITS.EDITS_PER_MESSAGE) {
        throw invalid(
          "too_many_edits",
          `A message can be edited at most ${v.LIMITS.EDITS_PER_MESSAGE} times`,
        );
      }
      const seq = appendEvent(room.room_id, {
        type: "message.edited",
        sender: member.member_id,
        payload: state,
      });
      result = { target_seq: targetSeq, seq, changed: true, text: state.text, blocks: state.blocks };
    });
    return result;
  };

  /* One thread as an agent woken in it reads it for context (#484
     BC-013): the root and its replies, each as it reads now (the latest
     edit applied), oldest first, at most THREAD_MESSAGES of the latest. */
  /* Uploading a file for the next message (#588, BC-014). The bytes are
     written first, under a fresh folder of their own, then the row; a
     failure leaves neither. Nothing is logged: the file is news only once a
     message carries it. */
  const uploadFile = (roomId, memberId, input) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    v.closedObject(input, "file", ["name", "mime", "bytes"], ["name", "bytes"]);
    const name = v.fileName(input.name);
    const mime = v.mimeType(input.mime);
    const bytes = v.fileBytes(input.bytes);
    const fileId = newId("file");
    const dir = fileDir(room.room_id, fileId);
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(nodePath.join(dir, name), bytes, { flag: "wx", mode: 0o600 });
      db.prepare(
        `INSERT INTO room_files(file_id, room_id, uploader_member_id, name, size, mime, sha256,
           posted_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      ).run(fileId, room.room_id, member.member_id, name, bytes.length, mime, sha256(bytes), now());
    } catch (error) {
      removeDir(dir);
      if (error instanceof RoomError) throw error;
      throw new RoomError("file_write_failed", "The file could not be saved", 500);
    }
    return fileProjection(fileRow(room.room_id, fileId));
  };

  /* Taking back a file before it is sent: only its uploader, only unsent. */
  const discardFile = (roomId, memberId, fileId) => {
    const room = requireRoom(roomId);
    requireActiveMember(room.room_id, memberId);
    const row = fileRow(room.room_id, v.id(fileId, "file"));
    if (!row || row.uploader_member_id !== memberId) {
      throw notFound("file_not_found", "No such file in this room");
    }
    if (row.posted_seq !== null) {
      throw conflict("file_sent", "A file already sent stays with its message");
    }
    db.prepare("DELETE FROM room_files WHERE file_id = ?").run(row.file_id);
    removeDir(fileDir(room.room_id, row.file_id));
    return { file_id: row.file_id, discarded: true };
  };

  /* Files uploaded and never sent, older than the TTL, go (at start). */
  const pruneStagedFiles = ({ olderThanMs = STAGED_FILE_TTL_MS } = {}) => {
    const rows = db
      .prepare("SELECT * FROM room_files WHERE posted_seq IS NULL AND created_at < ?")
      .all(now() - olderThanMs);
    for (const row of rows) {
      db.prepare("DELETE FROM room_files WHERE file_id = ?").run(row.file_id);
      removeDir(fileDir(row.room_id, row.file_id));
    }
    return rows.length;
  };

  const readThread = (roomId, rootSeq) => {
    const room = requireRoom(roomId);
    v.integer(rootSeq, "root", { min: 1 });
    const root = db
      .prepare("SELECT * FROM room_events WHERE room_id = ? AND seq = ? AND type = 'message.posted'")
      .get(room.room_id, rootSeq);
    if (!root || Number.isInteger(JSON.parse(root.payload).thread_root)) {
      throw invalid("invalid_field", "root must name a room message");
    }
    const replies = db
      .prepare(
        `SELECT * FROM (SELECT * FROM room_events
            WHERE room_id = ? AND type = 'message.posted'
              AND json_extract(payload, '$.thread_root') = ?
            ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC`,
      )
      .all(room.room_id, rootSeq, v.LIMITS.THREAD_MESSAGES);
    const asNow = (row) => {
      const event = eventProjection(row);
      const edit = db
        .prepare(
          `SELECT payload FROM room_events WHERE room_id = ? AND type = 'message.edited'
              AND json_extract(payload, '$.target_seq') = ? ORDER BY seq DESC LIMIT 1`,
        )
        .get(room.room_id, row.seq);
      if (!edit) return event;
      const state = JSON.parse(edit.payload);
      const payload = { ...event.payload, edited: true };
      if (typeof state.text === "string") payload.text = state.text;
      if (Array.isArray(state.blocks) && state.blocks.length) payload.blocks = state.blocks;
      else delete payload.blocks;
      return { ...event, payload };
    };
    return {
      root_seq: rootSeq,
      title: threadTitleOf(room.room_id, rootSeq),
      messages: [root, ...replies].map(asNow),
      truncated: replies.length === v.LIMITS.THREAD_MESSAGES,
    };
  };

  /* A thread's name now (#484 BC-T3/T4): the latest of a reply's
     thread_title and the owner's thread.renamed, by seq; null if neither. */
  const threadTitleOf = (roomId, rootSeq) => {
    const row = db
      .prepare(
        `SELECT type, payload FROM room_events
          WHERE room_id = ?
            AND ((type = 'message.posted' AND json_extract(payload, '$.thread_root') = ?
                  AND json_extract(payload, '$.thread_title') IS NOT NULL)
              OR (type = 'thread.renamed' AND json_extract(payload, '$.thread_root') = ?))
          ORDER BY seq DESC LIMIT 1`,
      )
      .get(roomId, rootSeq, rootSeq);
    if (!row) return null;
    const payload = JSON.parse(row.payload);
    return row.type === "thread.renamed" ? payload.title : payload.thread_title;
  };

  /* The owner names a thread (#484 BC-T4), so a thread an older agent or
     the owner opened has a name too, and a poor one can be fixed. Only the
     room's owner (agents name threads with a reply's thread_title). The
     root is a room message; the name follows thread_title's rules. A name
     equal to the current one changes nothing. */
  const renameThread = (roomId, memberId, input) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    if (member.member_id !== room.owner_member_id) {
      throw forbidden("not_room_owner", "Only the room's owner can rename a thread");
    }
    v.closedObject(input, "thread", ["seq", "title"], ["seq", "title"]);
    const rootSeq = v.integer(input.seq, "seq", { min: 1 });
    const raw = v.text(input.title, "title", { maxChars: v.LIMITS.THREAD_TITLE_CHARS });
    if (/[\r\n\t]/.test(raw)) throw invalid("invalid_field", "title must be one line");
    const title = raw.trim();
    let changed = false;
    writeTx(room.room_id, () => {
      const root = db
        .prepare("SELECT payload FROM room_events WHERE room_id = ? AND seq = ? AND type = 'message.posted'")
        .get(room.room_id, rootSeq);
      if (!root || Number.isInteger(JSON.parse(root.payload).thread_root)) {
        throw invalid("invalid_field", "seq must name a room message");
      }
      if (threadTitleOf(room.room_id, rootSeq) === title) return;
      appendEvent(room.room_id, {
        type: "thread.renamed",
        sender: member.member_id,
        payload: { thread_root: rootSeq, title },
      });
      changed = true;
    });
    return { changed, thread: { root_seq: rootSeq, title: threadTitleOf(room.room_id, rootSeq) } };
  };

  /* Message search (#592): room messages, as they read now (after their
     latest edit), whose text holds every term; newest first, across every
     room. Owner-only (renderer IPC); agents have no path to it.
     Returns { hits, truncated }. */
  const searchMessages = (request) => {
    const { terms, limit } = normalizeSearchRequest(request);
    if (!terms.length) return { hits: [], truncated: false };
    const editedText = new Map();
    for (const row of db
      .prepare("SELECT room_id, payload FROM room_events WHERE type = 'message.edited' ORDER BY room_id, seq ASC")
      .all()) {
      const edit = JSON.parse(row.payload);
      if (Number.isInteger(edit.target_seq) && typeof edit.text === "string") {
        editedText.set(`${row.room_id}:${edit.target_seq}`, edit.text);
      }
    }
    const select =
      `SELECT e.room_id, e.seq, e.payload, e.created_at, e.sender_member_id,
              mem.display_name AS sender_name
         FROM room_events e
         JOIN rooms r ON r.room_id = e.room_id
         LEFT JOIN members mem ON mem.member_id = e.sender_member_id
        WHERE e.type = 'message.posted'`;
    const like = terms.map(() => "json_extract(e.payload, '$.text') LIKE ? ESCAPE '\\'");
    const rows = db
      .prepare(`${select} AND ${like.join(" AND ")} ORDER BY e.created_at DESC, e.seq DESC LIMIT ?`)
      .all(...terms.map(likeContains), limit + 1 + editedText.size);
    /* An edit can make a message match that did not before. */
    const seen = new Set(rows.map((row) => `${row.room_id}:${row.seq}`));
    const byKey = db.prepare(`${select} AND e.room_id = ? AND e.seq = ?`);
    for (const key of editedText.keys()) {
      if (seen.has(key)) continue;
      const cut = key.lastIndexOf(":");
      const row = byKey.get(key.slice(0, cut), Number(key.slice(cut + 1)));
      if (row) rows.push(row);
    }
    const hits = [];
    for (const row of rows) {
      const payload = JSON.parse(row.payload);
      const key = `${row.room_id}:${row.seq}`;
      const text = editedText.has(key) ? editedText.get(key) : payload.text;
      if (!matchesAllTerms(text, terms)) continue;
      hits.push({
        room_id: row.room_id,
        seq: row.seq,
        thread_root: Number.isInteger(payload.thread_root) ? payload.thread_root : null,
        sender_member_id: row.sender_member_id ?? null,
        sender_name: typeof row.sender_name === "string" ? row.sender_name : null,
        excerpt: buildExcerpt(text, terms),
        created_at: row.created_at,
      });
    }
    hits.sort((a, b) => b.created_at - a.created_at || b.seq - a.seq);
    return { hits: hits.slice(0, limit), truncated: hits.length > limit };
  };

  const readEvents = (roomId, { after = 0, limit = v.LIMITS.PAGE_EVENTS } = {}) => {
    requireRoom(roomId);
    v.integer(after, "after", { min: 0 });
    v.integer(limit, "limit", { min: 1, max: v.LIMITS.PAGE_EVENTS });
    expireClaims(roomId);
    const room = requireRoom(roomId);
    const rows = db
      .prepare(
        "SELECT * FROM room_events WHERE room_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
      )
      .all(room.room_id, after, limit);
    const events = rows.map(eventProjection);
    const nextAfter = events.length ? events[events.length - 1].seq : after;
    return {
      events,
      next_after: nextAfter,
      latest_seq: room.last_seq,
      has_more: nextAfter < room.last_seq,
    };
  };

  /* The owner's unfinished burst (#556): owner messages each sent within
     quietMs of the one before, the last less than quietMs ago. Agents do
     not see it (nor anything after it) until the owner has been quiet for
     quietMs, so a follow-up reaches them with the first message.
     Returns { fromSeq, releaseAt } or null. */
  const ownerBurst = (roomId, quietMs, at = now()) => {
    const room = requireRoom(roomId);
    const rows = db
      .prepare(
        `SELECT seq, created_at FROM room_events
          WHERE room_id = ? AND type = 'message.posted' AND sender_member_id = ?
          ORDER BY seq DESC LIMIT 50`,
      )
      .all(room.room_id, room.owner_member_id);
    if (!rows.length || at - rows[0].created_at >= quietMs) return null;
    let fromSeq = rows[0].seq;
    for (let i = 1; i < rows.length; i += 1) {
      if (rows[i - 1].created_at - rows[i].created_at >= quietMs) break;
      fromSeq = rows[i].seq;
    }
    return { fromSeq, releaseAt: rows[0].created_at + quietMs };
  };

  /* ---------- the owner's read position (#606) ---------- */

  /* Unread for the owner: every message another member posted after the
     owner's read position, thread replies included. The landing is where
     the first of them shows in the room: the message itself, or for a
     reply, its thread's root. */
  const ownerReadSeq = (room) => {
    const row = db
      .prepare("SELECT read_seq FROM owner_reads WHERE room_id = ?")
      .get(room.room_id);
    return row ? row.read_seq : room.last_seq;
  };
  const ownerUnreadOf = (room) => {
    const readSeq = Math.min(ownerReadSeq(room), room.last_seq);
    /* The team's own talk in a task's thread (#645 BC-02) is not news for
       the owner: the task card in the room shows where the work stands.
       A reply there that @s the owner still counts. */
    const rows = db
      .prepare(
        `SELECT e.seq, json_extract(e.payload, '$.thread_root') AS thread_root
           FROM room_events e
           LEFT JOIN room_events r
             ON r.room_id = e.room_id
            AND r.seq = json_extract(e.payload, '$.thread_root')
            AND r.type = 'message.posted'
          WHERE e.room_id = ? AND e.seq > ? AND e.type = 'message.posted'
            AND e.sender_member_id IS NOT ?
            AND NOT (
              COALESCE(json_extract(r.payload, '$.kind'), '') = 'task'
              AND NOT EXISTS (
                SELECT 1 FROM json_each(e.payload, '$.mentions') m WHERE m.value = ?
              )
            )
          ORDER BY e.seq ASC`,
      )
      .all(room.room_id, readSeq, room.owner_member_id, room.owner_member_id);
    let landing = null;
    for (const row of rows) {
      const root =
        Number.isInteger(row.thread_root) && row.thread_root > 0 && row.thread_root < row.seq
          ? row.thread_root
          : row.seq;
      if (landing === null || root < landing) landing = root;
    }
    return {
      read_seq: readSeq,
      unread_count: rows.length,
      first_unread_seq: landing,
    };
  };
  const ownerUnread = (roomId) => ownerUnreadOf(requireRoom(roomId));

  /* read: up to the latest event. Unread: back to just before the last
     message another member posted, so exactly that one is unread; a room
     already unread, or with nothing from anyone else, is left as it is. */
  const setOwnerRead = (roomId, read) => {
    const room = requireRoom(roomId);
    if (typeof read !== "boolean") {
      throw invalid("invalid_field", "read must be a boolean");
    }
    const before = ownerUnreadOf(room);
    let next = null;
    if (read) {
      next = room.last_seq;
    } else if (before.unread_count === 0) {
      const last = db
        .prepare(
          `SELECT e.seq FROM room_events e
             LEFT JOIN room_events r
               ON r.room_id = e.room_id
              AND r.seq = json_extract(e.payload, '$.thread_root')
              AND r.type = 'message.posted'
            WHERE e.room_id = ? AND e.type = 'message.posted' AND e.sender_member_id IS NOT ?
              AND NOT (
                COALESCE(json_extract(r.payload, '$.kind'), '') = 'task'
                AND NOT EXISTS (
                  SELECT 1 FROM json_each(e.payload, '$.mentions') m WHERE m.value = ?
                )
              )
            ORDER BY e.seq DESC LIMIT 1`,
        )
        .get(room.room_id, room.owner_member_id, room.owner_member_id);
      if (last) next = last.seq - 1;
    }
    if (next !== null && next !== before.read_seq) {
      db.prepare(
        `INSERT INTO owner_reads(room_id, read_seq, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(room_id) DO UPDATE SET read_seq = excluded.read_seq,
           updated_at = excluded.updated_at`,
      ).run(room.room_id, next, now());
    }
    const after = ownerUnreadOf(room);
    return {
      room_id: room.room_id,
      unread_count: after.unread_count,
      first_unread_seq: after.first_unread_seq,
      before: {
        unread_count: before.unread_count,
        first_unread_seq: before.first_unread_seq,
      },
    };
  };

  /* ---------- cursors and presence ---------- */

  const getCursor = (roomId, memberId) => {
    const row = db
      .prepare("SELECT acked_seq FROM cursors WHERE room_id = ? AND member_id = ?")
      .get(roomId, memberId);
    return row ? row.acked_seq : 0;
  };

  const ack = (roomId, memberId, cursor) => {
    const room = requireRoom(roomId);
    requireActiveMember(room.room_id, memberId);
    v.integer(cursor, "cursor", { min: 0 });
    if (cursor > room.last_seq) {
      throw invalid("cursor_out_of_range", "cursor is beyond the latest event");
    }
    const current = getCursor(room.room_id, memberId);
    // Monotonic: an older or equal ack is an idempotent no-op, never a rewind.
    if (cursor > current) {
      db.prepare(
        `INSERT INTO cursors(room_id, member_id, acked_seq, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(room_id, member_id) DO UPDATE SET acked_seq = excluded.acked_seq,
           updated_at = excluded.updated_at`,
      ).run(room.room_id, memberId, cursor, now());
    }
    return { cursor: Math.max(cursor, current) };
  };

  const touchPresence = (roomId, memberId, state = null) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    // A plain heartbeat (state === null) keeps the declared state, or brings
    // an offline member back online.
    let next;
    if (state !== null) {
      next = v.oneOf(state, "state", PRESENCE_STATES);
    } else {
      next = member.presence === "offline" ? "online" : member.presence;
    }
    const at = now();
    const wasLive =
      member.presence !== "offline" &&
      Number.isFinite(member.last_seen_at) &&
      at - member.last_seen_at <= PRESENCE_STALE_MS;
    const visibleBefore = wasLive ? member.presence : "offline";
    writeTx(room.room_id, () => {
      db.prepare(
        "UPDATE members SET presence = ?, last_seen_at = ?, updated_at = ? WHERE member_id = ?",
      ).run(next, at, at, member.member_id);
      if (visibleBefore !== next) {
        appendEvent(room.room_id, {
          type: "presence.changed",
          sender: member.member_id,
          payload: { member_id: member.member_id, presence: next },
        });
      }
    });
    return memberProjection(memberRow(room.room_id, member.member_id));
  };

  /* ---------- reactions and typing (#556) ---------- */

  // Add (on: true) or remove (on: false) one emoji on one message. A change is
  // stored and appended as reaction.changed; repeating it changes nothing.
  const react = (roomId, memberId, input) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    v.closedObject(input, "reaction", ["seq", "emoji", "on"], ["seq", "emoji"]);
    const targetSeq = v.integer(input.seq, "seq", { min: 1 });
    if (!isSingleEmoji(input.emoji)) {
      throw invalid("invalid_emoji", "emoji must be exactly one emoji");
    }
    const emoji = input.emoji;
    const on = input.on === undefined ? true : input.on;
    if (typeof on !== "boolean") throw invalid("invalid_field", "on must be a boolean");
    let changed = false;
    writeTx(room.room_id, () => {
      const target = db
        .prepare("SELECT type FROM room_events WHERE room_id = ? AND seq = ?")
        .get(room.room_id, targetSeq);
      if (!target || target.type !== "message.posted") {
        throw invalid("invalid_target", "seq must name a message in this room");
      }
      const exists = db
        .prepare(
          `SELECT 1 FROM reactions
            WHERE room_id = ? AND target_seq = ? AND member_id = ? AND emoji = ?`,
        )
        .get(room.room_id, targetSeq, member.member_id, emoji);
      if (on === Boolean(exists)) return;
      if (on) {
        const count = db
          .prepare(
            "SELECT COUNT(*) AS n FROM reactions WHERE room_id = ? AND target_seq = ? AND member_id = ?",
          )
          .get(room.room_id, targetSeq, member.member_id).n;
        if (count >= MAX_REACTIONS_PER_MEMBER) {
          throw invalid(
            "too_many_reactions",
            `At most ${MAX_REACTIONS_PER_MEMBER} reactions per member on one message`,
          );
        }
        db.prepare(
          `INSERT INTO reactions(room_id, target_seq, member_id, emoji, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(room.room_id, targetSeq, member.member_id, emoji, now());
      } else {
        db.prepare(
          `DELETE FROM reactions
            WHERE room_id = ? AND target_seq = ? AND member_id = ? AND emoji = ?`,
        ).run(room.room_id, targetSeq, member.member_id, emoji);
      }
      appendEvent(room.room_id, {
        type: "reaction.changed",
        sender: member.member_id,
        payload: { target_seq: targetSeq, emoji, on },
      });
      changed = true;
    });
    return { target_seq: targetSeq, emoji, on, changed };
  };

  /* ---------- polls (#647) ---------- */

  /* The poll message at seq, as posted (a poll is never edited), and
     whether it was closed. Null when seq names no poll of the room. */
  const pollAt = (roomId, seq) => {
    const row = db
      .prepare("SELECT * FROM room_events WHERE room_id = ? AND seq = ?")
      .get(roomId, seq);
    if (!row || row.type !== "message.posted") return null;
    const payload = JSON.parse(row.payload);
    if (payload.kind !== "poll") return null;
    const block = (payload.blocks || []).find((b) => b.type === "poll");
    if (!block) return null;
    const closed = db
      .prepare(
        `SELECT sender_member_id, created_at FROM room_events
          WHERE room_id = ? AND type = 'poll.closed'
            AND json_extract(payload, '$.target_seq') = ?
          ORDER BY seq LIMIT 1`,
      )
      .get(roomId, seq);
    return { row, payload, block, closed: closed || null };
  };

  const requirePoll = (roomId, seq) => {
    const poll = pollAt(roomId, seq);
    if (!poll) throw invalid("invalid_target", "seq must name a poll in this room");
    return poll;
  };

  /* What a poll stands at (BC-P3), for agents, which never see vote
     events: the question, options, every current vote, counts per option,
     and who it @ed that is still in the room and has not voted. */
  const pollProjection = (roomId, seq) => {
    const { row, payload, block, closed } = requirePoll(roomId, seq);
    const votes = db
      .prepare(
        `SELECT member_id, choices, voted_at FROM poll_votes
          WHERE room_id = ? AND target_seq = ? ORDER BY voted_at, member_id`,
      )
      .all(roomId, seq)
      .map((r) => ({ member_id: r.member_id, choices: JSON.parse(r.choices), voted_at: r.voted_at }));
    const counts = block.options.map((_, i) => votes.filter((vote) => vote.choices.includes(i)).length);
    const voted = new Set(votes.map((vote) => vote.member_id));
    const active = new Set(
      db
        .prepare("SELECT member_id FROM members WHERE room_id = ? AND status = 'active'")
        .all(roomId)
        .map((r) => r.member_id),
    );
    const asked = (payload.mentions || []).filter((id) => active.has(id) && !voted.has(id));
    return {
      seq,
      sender_member_id: row.sender_member_id,
      question: payload.text,
      options: block.options,
      multiple: block.multiple === true,
      closed: Boolean(closed),
      closed_by: closed ? closed.sender_member_id : null,
      closed_at: closed ? closed.created_at : null,
      votes,
      counts,
      waiting_on: asked,
    };
  };

  const getPoll = (roomId, memberId, seq) => {
    const room = requireRoom(roomId);
    requireActiveMember(room.room_id, memberId);
    return pollProjection(room.room_id, v.integer(seq, "seq", { min: 1 }));
  };

  /* A member's vote (BC-P2): choices are option indexes; [] takes the vote
     back. One choice unless the poll allows several. A vote may change
     while the poll is open; a closed poll takes none. A vote that says
     what the member already said appends nothing. */
  const vote = (roomId, memberId, input) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    v.closedObject(input, "vote", ["seq", "choices"], ["seq", "choices"]);
    const targetSeq = v.integer(input.seq, "seq", { min: 1 });
    if (!Array.isArray(input.choices)) throw invalid("invalid_field", "choices must be an array of option indexes");
    let result = null;
    writeTx(room.room_id, () => {
      const { block, closed } = requirePoll(room.room_id, targetSeq);
      if (closed) throw conflict("poll_closed", "This poll is closed");
      const choices = input.choices.map((c, i) =>
        v.integer(c, `choices[${i}]`, { min: 0, max: block.options.length - 1 }),
      );
      if (new Set(choices).size !== choices.length) throw invalid("invalid_field", "choices must be distinct");
      if (!block.multiple && choices.length > 1) {
        throw invalid("invalid_field", "This poll takes one choice");
      }
      choices.sort((a, b) => a - b);
      const held = db
        .prepare("SELECT choices FROM poll_votes WHERE room_id = ? AND target_seq = ? AND member_id = ?")
        .get(room.room_id, targetSeq, member.member_id);
      const before = held ? JSON.parse(held.choices) : [];
      if (canonicalJson(before) === canonicalJson(choices)) {
        result = { target_seq: targetSeq, choices, changed: false };
        return;
      }
      if (choices.length) {
        db.prepare(
          `INSERT INTO poll_votes(room_id, target_seq, member_id, choices, voted_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(room_id, target_seq, member_id) DO UPDATE SET choices = excluded.choices,
             voted_at = excluded.voted_at`,
        ).run(room.room_id, targetSeq, member.member_id, JSON.stringify(choices), now());
      } else {
        db.prepare("DELETE FROM poll_votes WHERE room_id = ? AND target_seq = ? AND member_id = ?").run(
          room.room_id,
          targetSeq,
          member.member_id,
        );
      }
      appendEvent(room.room_id, {
        type: "vote.changed",
        sender: member.member_id,
        payload: { target_seq: targetSeq, choices },
      });
      result = { target_seq: targetSeq, choices, changed: true };
    });
    return result;
  };

  /* Ending a poll (BC-P3): its sender or the room's owner. Closing a
     closed poll changes nothing. The votes stay as they were. */
  const closePoll = (roomId, memberId, input) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    v.closedObject(input, "poll", ["seq"], ["seq"]);
    const targetSeq = v.integer(input.seq, "seq", { min: 1 });
    let changed = false;
    writeTx(room.room_id, () => {
      const { row, closed } = requirePoll(room.room_id, targetSeq);
      if (row.sender_member_id !== member.member_id && room.owner_member_id !== member.member_id) {
        throw forbidden("not_poll_owner", "Only who started a poll, or the room's owner, can close it");
      }
      if (closed) return;
      appendEvent(room.room_id, {
        type: "poll.closed",
        sender: member.member_id,
        payload: { target_seq: targetSeq },
      });
      changed = true;
    });
    return { changed, poll: pollProjection(room.room_id, targetSeq) };
  };

  /* ---------- claims (#556, BC-007) ---------- */

  /* An owner message an agent may take on by claiming it: a plain message
     from the owner that mentions nobody, or every active agent (@all). A
     message that names some agents is theirs to answer; no claim. */
  const isClaimable = (room, row) => {
    if (!row || row.type !== "message.posted") return false;
    if (row.sender_member_id !== room.owner_member_id) return false;
    const payload = JSON.parse(row.payload);
    if (payload.kind !== "message") return false;
    const mentions = Array.isArray(payload.mentions) ? payload.mentions : [];
    if (!mentions.length) return true;
    const agents = db
      .prepare(
        "SELECT member_id FROM members WHERE room_id = ? AND kind = 'agent' AND status = 'active'",
      )
      .all(room.room_id)
      .map((r) => r.member_id);
    return agents.length >= 2 && agents.every((id) => mentions.includes(id));
  };

  // A held claim with no reply or start report lapses after CLAIM_TTL_MS.
  const expireClaims = (roomId, at = now()) => {
    const stale = db
      .prepare("SELECT * FROM claims WHERE room_id = ? AND state = 'held' AND claimed_at <= ?")
      .all(roomId, at - CLAIM_TTL_MS);
    if (!stale.length) return;
    writeTx(roomId, () => {
      for (const claim of stale) {
        const removed = db
          .prepare(
            "DELETE FROM claims WHERE room_id = ? AND target_seq = ? AND state = 'held' AND claimed_at = ?",
          )
          .run(roomId, claim.target_seq, claim.claimed_at);
        if (removed.changes !== 1) continue;
        appendEvent(roomId, {
          type: "claim.changed",
          sender: claim.holder_member_id,
          payload: {
            target_seq: claim.target_seq,
            holder_member_id: claim.holder_member_id,
            on: false,
            reason: "expired",
          },
        });
      }
    });
  };

  /* For the bridge's inferred typing: whether a delivered @mention obliges a
     reply. Only the owner's do, and not an @all (a claim decides who answers). */
  const mentionObliges = (roomId, event) => {
    const room = roomRow(roomId);
    if (!room || event?.sender_member_id !== room.owner_member_id) return false;
    const row = db
      .prepare("SELECT * FROM room_events WHERE room_id = ? AND seq = ?")
      .get(roomId, event.seq);
    return !isClaimable(room, row);
  };

  /* Take on (on: true) or let go of (on: false) an owner message. The first
     claimant wins; a later one is told who holds it and nothing is written.
     Claiming again what you hold is a no-op. */
  const claim = (roomId, memberId, input) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    v.closedObject(input, "claim", ["seq", "on"], ["seq"]);
    const targetSeq = v.integer(input.seq, "seq", { min: 1 });
    const on = input.on === undefined ? true : input.on;
    if (typeof on !== "boolean") throw invalid("invalid_field", "on must be a boolean");
    expireClaims(room.room_id);
    let result;
    writeTx(room.room_id, () => {
      const target = db
        .prepare("SELECT * FROM room_events WHERE room_id = ? AND seq = ?")
        .get(room.room_id, targetSeq);
      if (!isClaimable(roomRow(room.room_id), target)) {
        throw invalid(
          "invalid_target",
          "seq must name an owner message that mentions nobody or every agent",
        );
      }
      const held = db
        .prepare("SELECT * FROM claims WHERE room_id = ? AND target_seq = ?")
        .get(room.room_id, targetSeq);
      if (on) {
        if (held) {
          result = {
            target_seq: targetSeq,
            granted: held.holder_member_id === member.member_id,
            holder_member_id: held.holder_member_id,
            state: held.state,
            changed: false,
          };
          return;
        }
        db.prepare(
          `INSERT INTO claims(room_id, target_seq, holder_member_id, state, claimed_at)
           VALUES (?, ?, ?, 'held', ?)`,
        ).run(room.room_id, targetSeq, member.member_id, now());
        appendEvent(room.room_id, {
          type: "claim.changed",
          sender: member.member_id,
          payload: { target_seq: targetSeq, holder_member_id: member.member_id, on: true },
        });
        result = {
          target_seq: targetSeq,
          granted: true,
          holder_member_id: member.member_id,
          state: "held",
          changed: true,
        };
        return;
      }
      if (held && held.holder_member_id === member.member_id && held.state !== "done") {
        db.prepare("DELETE FROM claims WHERE room_id = ? AND target_seq = ?").run(
          room.room_id,
          targetSeq,
        );
        appendEvent(room.room_id, {
          type: "claim.changed",
          sender: member.member_id,
          payload: {
            target_seq: targetSeq,
            holder_member_id: member.member_id,
            on: false,
            reason: "released",
          },
        });
        result = { target_seq: targetSeq, granted: false, holder_member_id: null, state: null, changed: true };
        return;
      }
      result = {
        target_seq: targetSeq,
        granted: false,
        holder_member_id: held ? held.holder_member_id : null,
        state: held ? held.state : null,
        changed: false,
      };
    });
    return result;
  };

  /* ---------- onboarding (#556, BC-008) ---------- */

  const recordOnboarding = (roomId, memberId, step, value, byWhom) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    if (member.kind !== "agent") throw invalid("invalid_target", "Only agents onboard");
    let changed = false;
    // No event: onboarding is the owner's display state, and an event would
    // wake the very waiter whose long poll is being recorded.
    writeTx(null, () => {
      const row = db
        .prepare("SELECT value FROM onboarding WHERE room_id = ? AND member_id = ? AND step = ?")
        .get(room.room_id, member.member_id, step);
      if (row && row.value === value) return;
      db.prepare(
        `INSERT INTO onboarding(room_id, member_id, step, value, by_whom, at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(room_id, member_id, step)
         DO UPDATE SET value = excluded.value, by_whom = excluded.by_whom, at = excluded.at`,
      ).run(room.room_id, member.member_id, step, value, byWhom, now());
      changed = true;
    });
    return { step, value, by: byWhom, changed };
  };

  /* Every agent's recorded steps, for the owner's UI:
     { [member_id]: { [step]: { value, by, at } } }. */
  const listOnboarding = (roomId) => {
    const room = requireRoom(roomId);
    const out = {};
    for (const row of db
      .prepare("SELECT * FROM onboarding WHERE room_id = ? ORDER BY member_id, step")
      .all(room.room_id)) {
      (out[row.member_id] ||= {})[row.step] = { value: row.value, by: row.by_whom, at: row.at };
    }
    /* An account sets up once (#556): a step it reported in any of its
       rooms counts here too, the latest report winning. */
    const seats = db
      .prepare("SELECT member_id, agent_id FROM members WHERE room_id = ? AND agent_id IS NOT NULL")
      .all(room.room_id);
    for (const seat of seats) {
      for (const row of db
        .prepare(
          `SELECT o.* FROM onboarding o JOIN members m ON m.member_id = o.member_id
            WHERE m.agent_id = ? ORDER BY o.at ASC`,
        )
        .all(seat.agent_id)) {
        const steps = (out[seat.member_id] ||= {});
        const mine = steps[row.step];
        if (!mine || mine.at <= row.at) steps[row.step] = { value: row.value, by: row.by_whom, at: row.at };
      }
      /* Whether PuPu can wake this account now (#655): read from its wake
         recipe, never reported, so pairing again (which clears the recipe)
         shows it missing at once. */
      const wake = wakeStep(seat.agent_id);
      if (wake) (out[seat.member_id] ||= {}).wake = wake;
    }
    return out;
  };

  /* What an agent says it did: saved the skill (its version) or answered
     the login-item question. Closed input; anything else is refused. */
  const reportOnboarding = (roomId, memberId, input) => {
    v.closedObject(input, "onboarding", ["step", "version", "choice"], ["step"]);
    const step = v.oneOf(input.step, "step", ONBOARDING_AGENT_STEPS);
    if (step === "skill_saved") {
      if (input.choice !== undefined) throw invalid("unknown_field", "choice is for login_item");
      if (input.version === undefined) throw invalid("missing_field", "skill_saved needs version");
      const version = v.integer(input.version, "version", { min: 1, max: 1000 });
      return recordOnboarding(roomId, memberId, step, `v${version}`, "agent");
    }
    if (input.version !== undefined) throw invalid("unknown_field", "version is for skill_saved");
    if (input.choice === undefined) throw invalid("missing_field", "login_item needs choice");
    const choice = v.oneOf(input.choice, "choice", ONBOARDING_LOGIN_CHOICES);
    return recordOnboarding(roomId, memberId, step, choice, "agent");
  };

  /* The Bridge saw this agent's waiter wait for messages. */
  const noteListening = (roomId, memberId) =>
    recordOnboarding(roomId, memberId, "listening", "yes", "pupu");

  /* ttlMs is for the bridge's inferred typing (a mention was delivered and
     the agent is working on it), which lasts until the reply instead of the
     agent's own 8 s renewals. An explicit or inferred entry never shortens
     a longer one already there. */
  const setTyping = (roomId, memberId, on, { ttlMs = TYPING_TTL_MS } = {}) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    if (typeof on !== "boolean") throw invalid("invalid_field", "on must be a boolean");
    let typing = typingByRoom.get(room.room_id);
    if (on) {
      if (!typing) typingByRoom.set(room.room_id, (typing = new Map()));
      const until = now() + ttlMs;
      typing.set(member.member_id, Math.max(until, typing.get(member.member_id) || 0));
    } else {
      typing?.delete(member.member_id);
    }
    return { typing: on, expires_in_ms: on ? TYPING_TTL_MS : 0 };
  };

  // Members typing right now, oldest first. Expired entries are dropped here.
  const listTyping = (roomId) => {
    const room = requireRoom(roomId);
    const typing = typingByRoom.get(room.room_id);
    if (!typing) return [];
    const at = now();
    const live = [];
    for (const [memberId, expiresAt] of typing) {
      const member = memberRow(room.room_id, memberId);
      if (expiresAt <= at || !member || member.status !== "active") {
        typing.delete(memberId);
      } else {
        live.push(memberId);
      }
    }
    return live;
  };

  /* ---------- wake recipes (#601) ---------- */

  const wakeProjection = (row) =>
    row
      ? {
          kind: row.kind,
          session_id: row.session_id,
          cwd: row.cwd,
          registered_at: row.registered_at,
          last_attempt: row.last_attempt ? JSON.parse(row.last_attempt) : null,
        }
      : null;

  /* Records how PuPu may wake this account (BC-01, closed). The folder must
     exist now; PuPu checks again before every wake. */
  const setWakeRecipe = (agentId, input) => {
    const agent = requireAgent(agentId);
    if (agent.status !== "active") throw unauthorized();
    v.closedObject(input, "wake recipe", ["kind", "session_id", "cwd"], ["kind", "session_id", "cwd"]);
    v.oneOf(input.kind, "kind", WAKE_KINDS);
    if (typeof input.session_id !== "string" || !WAKE_SESSION_ID.test(input.session_id)) {
      throw invalid("invalid_field", "session_id must be a Claude Code session id or a Codex thread id (a lowercase UUID)");
    }
    const cwd = input.cwd;
    if (
      typeof cwd !== "string" ||
      !cwd ||
      Buffer.byteLength(cwd, "utf8") > WAKE_CWD_MAX_BYTES ||
      /[\0\r\n]/.test(cwd) ||
      !nodePath.isAbsolute(cwd)
    ) {
      throw invalid("invalid_field", "cwd must be an absolute path");
    }
    let isDirectory = false;
    try {
      isDirectory = fs.statSync(cwd).isDirectory();
    } catch (_error) {
      isDirectory = false;
    }
    if (!isDirectory) throw invalid("invalid_field", "cwd must be an existing directory");
    db.prepare(
      `INSERT INTO agent_wake(agent_id, kind, session_id, cwd, registered_at, last_attempt)
       VALUES (?, ?, ?, ?, ?, NULL)
       ON CONFLICT(agent_id) DO UPDATE SET kind = excluded.kind, session_id = excluded.session_id,
         cwd = excluded.cwd, registered_at = excluded.registered_at, last_attempt = NULL`,
    ).run(agent.agent_id, input.kind, input.session_id, cwd, now());
    return getWakeRecipe(agent.agent_id);
  };

  /* An active account's recipe, or null. */
  const getWakeRecipe = (agentId) =>
    wakeProjection(
      db
        .prepare(
          `SELECT w.* FROM agent_wake w JOIN agents a ON a.agent_id = w.agent_id
            WHERE w.agent_id = ? AND a.status = 'active'`,
        )
        .get(agentId),
    );

  /* The recipe as an onboarding step for the owner's UI (#655): PuPu holds
     it, so it is PuPu's evidence; the value is the kind it wakes. */
  const wakeStep = (agentId) => {
    const recipe = getWakeRecipe(agentId);
    return recipe ? { value: recipe.kind, by: "pupu", at: recipe.registered_at } : null;
  };

  const clearWakeRecipe = (agentId) => ({
    cleared: db.prepare("DELETE FROM agent_wake WHERE agent_id = ?").run(agentId).changes > 0,
  });

  /* The outcome of PuPu's latest wake of this account (BC-02). */
  const noteWakeAttempt = (agentId, attempt) => {
    db.prepare("UPDATE agent_wake SET last_attempt = ? WHERE agent_id = ?").run(
      JSON.stringify(attempt),
      agentId,
    );
  };

  /* ---------- focus scripts (#644) ---------- */

  const focusProjection = (row, { withScript = true } = {}) =>
    row
      ? {
          host: row.host,
          label: row.label,
          sha256: row.sha256,
          registered_at: row.registered_at,
          approved: row.approved_sha256 === row.sha256,
          last_run: row.last_run ? JSON.parse(row.last_run) : null,
          ...(withScript ? { script: row.script } : {}),
        }
      : null;

  const focusRow = (agentId) =>
    db
      .prepare(
        `SELECT f.* FROM agent_focus f JOIN agents a ON a.agent_id = f.agent_id
          WHERE f.agent_id = ? AND a.status = 'active'`,
      )
      .get(agentId);

  /* The agent's own script (BC-01, closed). Registering the same content
     again keeps the owner's approval; any change needs a new one, because
     the approval is of a hash, not of the agent. */
  const setFocusScript = (agentId, input) => {
    const agent = requireAgent(agentId);
    if (agent.status !== "active") throw unauthorized();
    const focus = v.focusRegistration(input);
    const digest = sha256(focus.script);
    db.prepare(
      `INSERT INTO agent_focus(agent_id, host, label, script, sha256, registered_at, approved_sha256, last_run)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)
       ON CONFLICT(agent_id) DO UPDATE SET host = excluded.host, label = excluded.label,
         script = excluded.script, sha256 = excluded.sha256, registered_at = excluded.registered_at`,
    ).run(agent.agent_id, focus.host, focus.label, focus.script, digest, now());
    return focusProjection(focusRow(agent.agent_id));
  };

  const getFocusScript = (agentId, options) => focusProjection(focusRow(agentId), options);

  const clearFocusScript = (agentId) => ({
    cleared: db.prepare("DELETE FROM agent_focus WHERE agent_id = ?").run(agentId).changes > 0,
  });

  /* The owner read this exact content (BC-02). A hash that is no longer
     the registered one approves nothing: the script changed meanwhile. */
  const approveFocusScript = (agentId, digest) => {
    const row = focusRow(agentId);
    if (!row) throw notFound("no_focus", "This agent has registered no focus script");
    if (typeof digest !== "string" || digest !== row.sha256) {
      throw conflict("focus_changed", "The agent changed its focus script; read it again");
    }
    db.prepare("UPDATE agent_focus SET approved_sha256 = ? WHERE agent_id = ?").run(row.sha256, row.agent_id);
    return focusProjection(focusRow(agentId));
  };

  const noteFocusRun = (agentId, run) => {
    db.prepare("UPDATE agent_focus SET last_run = ? WHERE agent_id = ?").run(JSON.stringify(run), agentId);
  };

  /* Who a posted message asks to act, for PuPu's wake (#601 AC-02): the
     agent seats it @mentions, other than its sender. An owner's @all is
     settled by a claim, so it names nobody here. */
  const wakeTargets = (event) => {
    if (!event || event.type !== "message.posted") return [];
    const mentions = Array.isArray(event.payload?.mentions) ? event.payload.mentions : [];
    if (!mentions.length) return [];
    const room = roomRow(event.room_id);
    if (!room) return [];
    if (event.sender_member_id === room.owner_member_id) {
      const row = db
        .prepare("SELECT * FROM room_events WHERE room_id = ? AND seq = ?")
        .get(room.room_id, event.seq);
      if (isClaimable(room, row)) return [];
    }
    return db
      .prepare(
        `SELECT member_id, agent_id FROM members
          WHERE room_id = ? AND kind = 'agent' AND status = 'active' AND agent_id IS NOT NULL`,
      )
      .all(room.room_id)
      .filter((seat) => mentions.includes(seat.member_id) && seat.member_id !== event.sender_member_id)
      .map((seat) => ({
        room_id: room.room_id,
        member_id: seat.member_id,
        agent_id: seat.agent_id,
        /* The owner's own @ (#655): the sender is the seat PuPu gave the
           owner, never anything a message says. */
        from_owner: event.sender_member_id === room.owner_member_id,
      }));
  };

  /* Messages that @ someone, posted at or after `since` and at or before
     seq `upto`, oldest first (#484 restart recovery): what a restarted
     PuPu looks at again. Bounded; the caller passes each to wakeTargets. */
  const recentMentions = (roomId, { since, upto, limit = 500 } = {}) => {
    const room = requireRoom(roomId);
    return db
      .prepare(
        `SELECT * FROM room_events
          WHERE room_id = ? AND type = 'message.posted' AND created_at >= ? AND seq <= ?
            AND json_array_length(json_extract(payload, '$.mentions')) > 0
          ORDER BY seq ASC LIMIT ?`,
      )
      .all(room.room_id, since, upto, limit)
      .map(eventProjection);
  };

  /* Whether seat `memberId` settled the @ at `seq` (#484), judged for that
     one message and never by the cursor (an ack may pass @s left
     unanswered): a message of the seat that replies to or quotes it, a vote
     on it when it is a poll, or PuPu already telling its sender it was not
     answered. A room or seat that is gone has settled: nobody is left. */
  const mentionSettled = (roomId, memberId, seq) => {
    const room = roomRow(roomId);
    if (!room) return true;
    const member = memberRow(room.room_id, memberId);
    if (!member || member.status !== "active") return true;
    const answer = db
      .prepare(
        `SELECT 1 FROM room_events e
          WHERE e.room_id = ? AND e.seq > ? AND e.type = 'message.posted' AND e.sender_member_id = ?
            AND (json_extract(e.payload, '$.reply_to') = ?
              OR EXISTS (SELECT 1 FROM json_each(e.payload, '$.quotes') q
                          WHERE json_extract(q.value, '$.seq') = ?))
          LIMIT 1`,
      )
      .get(room.room_id, seq, memberId, seq, seq);
    if (answer) return true;
    const vote = db
      .prepare("SELECT 1 FROM poll_votes WHERE room_id = ? AND target_seq = ? AND member_id = ?")
      .get(room.room_id, seq, memberId);
    if (vote) return true;
    const told = db
      .prepare(
        `SELECT 1 FROM room_events
          WHERE room_id = ? AND type = 'mention.unanswered'
            AND json_extract(payload, '$.seq') = ? AND json_extract(payload, '$.member_id') = ?`,
      )
      .get(room.room_id, seq, memberId);
    return Boolean(told);
  };

  /* Whether the owner lets a run PuPu starts for the owner's own @ act
     on it (#655, B), not only answer. Off unless the owner turned it on. */
  const ownerMayAct = (agentId) => {
    const row = agentRow(agentId);
    return Boolean(row && row.status === "active" && row.act_on_owner === "1");
  };

  /* A card an agent posted to say "this needs my own session" (#655, A):
     a "waiting" message whose wait block is about "session", still
     waiting, from an active agent seat. What the owner's reopen acts on;
     anything else is refused here. */
  const sessionCard = (roomId, seq) => {
    const room = requireRoom(roomId);
    const at = v.integer(seq, "seq", { min: 1 });
    const row = db
      .prepare("SELECT * FROM room_events WHERE room_id = ? AND seq = ? AND type = 'message.posted'")
      .get(room.room_id, at);
    const posted = row ? JSON.parse(row.payload) : {};
    // As it reads now: the latest edit carries the card's whole state.
    const edit = row
      ? db
          .prepare(
            `SELECT payload FROM room_events WHERE room_id = ? AND type = 'message.edited'
                AND json_extract(payload, '$.target_seq') = ? ORDER BY seq DESC LIMIT 1`,
          )
          .get(room.room_id, at)
      : null;
    const payload = edit ? { ...posted, ...JSON.parse(edit.payload) } : posted;
    const block = posted.kind === "waiting" && Array.isArray(payload.blocks)
      ? payload.blocks.find((b) => b && b.type === "wait")
      : null;
    if (!block || block.about !== "session") {
      throw notFound("no_session_card", "There is no session card at this seq");
    }
    const member = row.sender_member_id ? memberRow(room.room_id, row.sender_member_id) : null;
    if (!member || member.kind !== "agent" || member.status !== "active" || !member.agent_id) {
      throw notFound("no_session_card", "The agent that posted this card is no longer in the room");
    }
    return {
      room_id: room.room_id,
      room_name: room.name,
      seq: at,
      agent_id: member.agent_id,
      member_id: member.member_id,
      text: typeof payload.text === "string" ? payload.text : "",
      answered: block.state === "answered",
    };
  };

  /* PuPu gave up on an @ (#629 BC-01): one `mention.unanswered` in the
     room, from nobody, addressed to the @'s sender. Closed payload; a
     second report of the same (message, member) writes nothing. */
  // #655: no_network (a Codex thread that cannot reach the Bridge),
  // in_codex_app (a thread the Codex app holds, which PuPu queues nothing
  // into). The renderer still reads queued, which an earlier build wrote.
  const UNANSWERED_REASONS = [
    "not_registered",
    "no_binary",
    "cwd_missing",
    "rate_limited",
    "failed",
    "no_answer",
    "no_network",
    "in_codex_app",
  ];
  const reportUnanswered = (roomId, input) => {
    v.closedObject(input, "unanswered", ["member_id", "seq", "reason"], ["member_id", "seq", "reason"]);
    const room = requireRoom(roomId);
    const memberId = v.id(input.member_id, "member", "member_id");
    const seq = v.integer(input.seq, "seq", { min: 1 });
    const reason = v.oneOf(input.reason, "reason", UNANSWERED_REASONS);
    const member = memberRow(room.room_id, memberId);
    if (!member || member.status !== "active" || member.kind !== "agent") return { reported: false };
    const row = db
      .prepare("SELECT * FROM room_events WHERE room_id = ? AND seq = ? AND type = 'message.posted'")
      .get(room.room_id, seq);
    if (!row || !row.sender_member_id) return { reported: false };
    const already = db
      .prepare(
        `SELECT 1 FROM room_events
          WHERE room_id = ? AND type = 'mention.unanswered'
            AND json_extract(payload, '$.seq') = ? AND json_extract(payload, '$.member_id') = ?`,
      )
      .get(room.room_id, seq, memberId);
    if (already) return { reported: false };
    const payload = { member_id: memberId, seq, to: row.sender_member_id, reason };
    const at = writeTx(room.room_id, () => appendEvent(room.room_id, { type: "mention.unanswered", payload }));
    return { reported: true, seq: at };
  };

  const onAppend = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  const getMeta = (key) =>
    db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value ?? null;
  const setMeta = (key, value) =>
    db
      .prepare(
        "INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, String(value));

  const close = () => {
    if (closed) return;
    closed = true;
    listeners.clear();
    db.close();
  };

  return {
    createRoom,
    listRooms,
    getRoom,
    renameRoom,
    deleteRoom,
    listMembers,
    addMember,
    updateMember,
    removeMember,
    revokeMemberCredentials,
    issueInvite,
    listInvites,
    revokeInvite,
    redeemInvite,
    authenticate,
    actorForRoom,
    agentRooms,
    listAgents,
    savedSkillVersion,
    pendingSkillUpdate,
    markSkillOffered,
    addAgentToRoom,
    openDirectRoom,
    openRoom,
    updateAgent,
    revokeAgent,
    mergeAgents,
    postMessage,
    editMessage,
    uploadFile,
    discardFile,
    pruneStagedFiles,
    readEvents,
    searchMessages,
    getCursor,
    ack,
    ownerUnread,
    setOwnerRead,
    touchPresence,
    react,
    claim,
    mentionObliges,
    readThread,
    renameThread,
    reportOnboarding,
    noteListening,
    listOnboarding,
    ownerBurst,
    setTyping,
    listTyping,
    setWakeRecipe,
    getWakeRecipe,
    clearWakeRecipe,
    wakeStep,
    getPoll,
    vote,
    closePoll,
    setFocusScript,
    getFocusScript,
    clearFocusScript,
    approveFocusScript,
    noteFocusRun,
    noteWakeAttempt,
    wakeTargets,
    recentMentions,
    mentionSettled,
    ownerMayAct,
    sessionCard,
    reportUnanswered,
    onAppend,
    getMeta,
    setMeta,
    close,
  };
};

module.exports = {
  createRoomStore,
  SCHEMA_VERSION,
  ROOM_EVENT_SCHEMA,
  AGENT_OPERATIONS,
  MESSAGE_KINDS,
  PRESENCE_STALE_MS,
  TYPING_TTL_MS,
  MAX_REACTIONS_PER_MEMBER,
  CLAIM_TTL_MS,
  ONBOARDING_AGENT_STEPS,
  DEFAULT_INVITE_TTL_MS,
  INVITE_CODE_PREFIX,
  CREDENTIAL_PREFIX,
  STAGED_FILE_TTL_MS,
  WAKE_KINDS,
};

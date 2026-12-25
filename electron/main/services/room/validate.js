// Strict validators for CLOSED room envelopes. A plain object with an
// unexpected key is rejected rather than ignored, so producers cannot rely on
// fields this consumer does not understand.

const { invalid } = require("./errors");

const LIMITS = Object.freeze({
  BODY_BYTES: 64 * 1024,
  TEXT_BYTES: 32 * 1024,
  NAME_CHARS: 80,
  AVATAR_CHARS: 64,
  PLATFORM_CHARS: 32,
  CLIENT_MESSAGE_ID_CHARS: 128,
  PAGE_EVENTS: 100,
  LONG_POLL_SECONDS: 25,
  MENTIONS: 20,
  CONNECTOR_FIELD_CHARS: 128,
  BLOCKS: 4,
  BLOCK_LABEL_CHARS: 120,
  CHECKLIST_ITEMS: 50,
  CHECKLIST_ITEM_CHARS: 200,
  PROGRESS_TOTAL: 100000,
  EDITS_PER_MESSAGE: 500,
  ROOMS_OPENED_PER_DAY: 3,
  ROOM_INVITEES: 4,
  EXCERPT_CHARS: 500,
  /* Messages one message may quote besides the one it replies to (#593):
     with reply_to, at most six quote cards on a message. */
  QUOTES: 5,
  // Messages a thread read returns: the root and the latest replies (#484 BC-013).
  THREAD_MESSAGES: 100,
  /* A thread's short name (#484 BC-T3): two to four words the owner finds
     the thread by, in a 96px column of the composer's thread list. */
  THREAD_TITLE_CHARS: 24,
  /* Files in a message (#588): how many, how big each, and how long a name
     may be on disk (bytes, below every common file system's 255). */
  ATTACHMENTS: 10,
  FILE_BYTES: 25 * 1024 * 1024,
  FILE_NAME_BYTES: 200,
  MIME_CHARS: 127,
});

// Realm-independent: an IPC-deserialized object may come from another
// context's Object.prototype, but it is still plain. Class instances are not.
const isPlainObject = (value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
};

const closedObject = (value, name, allowed, required = []) => {
  if (!isPlainObject(value)) {
    throw invalid("invalid_payload", `${name} must be a JSON object`);
  }
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) {
      throw invalid("unknown_field", `${name} has unknown field "${key}"`);
    }
  }
  for (const key of required) {
    if (value[key] === undefined) {
      throw invalid("missing_field", `${name} requires "${key}"`);
    }
  }
  return value;
};

const utf8Bytes = (value) => Buffer.byteLength(value, "utf8");

const text = (value, name, { maxBytes, maxChars, allowEmpty = false } = {}) => {
  if (typeof value !== "string") {
    throw invalid("invalid_field", `${name} must be a string`);
  }
  if (!allowEmpty && value.trim() === "") {
    throw invalid("invalid_field", `${name} must not be empty`);
  }
  if (maxBytes !== undefined && utf8Bytes(value) > maxBytes) {
    throw invalid("payload_too_large", `${name} exceeds ${maxBytes} bytes`);
  }
  if (maxChars !== undefined && [...value].length > maxChars) {
    throw invalid("invalid_field", `${name} exceeds ${maxChars} characters`);
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    throw invalid("invalid_field", `${name} contains control characters`);
  }
  return value;
};

/* What a quoted part is checked against (#484 BC-012): the words of a
   message as a reader sees them rendered, so a part selected on screen
   matches the Markdown it came from. Link targets, Markdown marks, list
   markers and all whitespace drop out; letters, digits and punctuation
   stay. The room view checks a selection with the same rule before it
   offers to quote it (src/COMPONENTs/rooms/room_quote.js quoteKey). */
const quoteKey = (value) =>
  String(value || "")
    .normalize("NFC")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/gm, "")
    .replace(/[*_`~#>|]/g, "")
    .replace(/\s+/g, "");

/* A message's quotes besides its reply (#593, BC-015). CLOSED: each is
   the seq of a message and, optionally, the words of it that are quoted
   (checked against that message like excerpt, by the store). The same
   message may be quoted twice for two different parts, never twice the
   same way. */
const quoteList = (value) => {
  if (!Array.isArray(value) || value.length < 1 || value.length > LIMITS.QUOTES) {
    throw invalid("invalid_field", `quotes must be an array of 1-${LIMITS.QUOTES} quotes`);
  }
  const seen = new Set();
  return value.map((entry, i) => {
    const at = `quotes[${i}]`;
    if (!isPlainObject(entry)) throw invalid("invalid_field", `${at} must be a JSON object`);
    closedObject(entry, at, ["seq", "excerpt"], ["seq"]);
    const out = { seq: integer(entry.seq, `${at}.seq`, { min: 1 }) };
    if (entry.excerpt !== undefined) {
      out.excerpt = text(entry.excerpt, `${at}.excerpt`, { maxChars: LIMITS.EXCERPT_CHARS }).trim();
    }
    const key = `${out.seq}\u0000${quoteKey(out.excerpt || "")}`;
    if (seen.has(key)) throw invalid("invalid_field", "quotes must not quote the same thing twice");
    seen.add(key);
    return out;
  });
};

const displayName = (value, name = "display_name") =>
  text(value, name, { maxChars: LIMITS.NAME_CHARS }).trim();

const integer = (value, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw invalid("invalid_field", `${name} must be an integer in [${min}, ${max}]`);
  }
  return value;
};

const ID_PATTERNS = Object.freeze({
  room: /^room_[0-9a-f]{24}$/,
  member: /^mem_[0-9a-f]{24}$/,
  invite: /^inv_[0-9a-f]{24}$/,
  agent: /^agt_[0-9a-f]{24}$/,
  file: /^file_[0-9a-f]{24}$/,
});

const id = (value, kind, name = `${kind}_id`) => {
  if (typeof value !== "string" || !ID_PATTERNS[kind].test(value)) {
    throw invalid("invalid_field", `${name} is not a valid ${kind} id`);
  }
  return value;
};

const clientMessageId = (value) => {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9._:-]{1,128}$/.test(value)
  ) {
    throw invalid(
      "invalid_field",
      "client_message_id must be 1-128 chars of [A-Za-z0-9._:-]",
    );
  }
  return value;
};

const oneOf = (value, name, values) => {
  if (!values.includes(value)) {
    throw invalid("invalid_field", `${name} must be one of: ${values.join(", ")}`);
  }
  return value;
};

/* Live blocks in a message (#556, BC-010): a progress bar or a checklist
   that the sender updates in place by editing the message. CLOSED, like the
   message itself: an unknown block type or field is rejected here, so the
   renderer only ever draws what it understands. */
const BLOCK_TYPES = Object.freeze(["progress", "checklist", "wait", "poll"]);
const CHECK_STATES = Object.freeze(["todo", "doing", "done", "failed", "skipped"]);
/* What a "waiting" message waits on in the agent's own app (#644, BC-03),
   and whether it still does. Only a message of kind "waiting" carries one,
   and the store checks that. */
/* "session" (#655, A): a run PuPu started could not do what it was asked
   (it may only post, or a command was refused); the owner reopens the
   agent's own session to finish it. */
const WAIT_ABOUT = Object.freeze(["permission", "question", "plan", "input", "session"]);
const WAIT_STATES = Object.freeze(["waiting", "answered"]);
const WAIT_TOOL_CHARS = 64;
/* A poll's options (#647, BC-P1): what the room votes on. The question is
   the message text; the block holds 2-10 distinct, trimmed options and
   whether a member may pick more than one. Only a message of kind "poll"
   carries one, and the store checks that. Options are fixed once posted:
   a vote names options by their index. */
const POLL_OPTIONS_MIN = 2;
const POLL_OPTIONS_MAX = 10;
const POLL_OPTION_CHARS = 120;

const label = (value, name) =>
  value === undefined ? undefined : text(value, name, { maxChars: LIMITS.BLOCK_LABEL_CHARS });

const messageBlock = (block, name) => {
  if (!isPlainObject(block)) throw invalid("invalid_field", `${name} must be a JSON object`);
  oneOf(block.type, `${name}.type`, BLOCK_TYPES);
  if (block.type === "progress") {
    closedObject(block, name, ["type", "label", "done", "total"], ["type", "done", "total"]);
    const total = integer(block.total, `${name}.total`, { min: 1, max: LIMITS.PROGRESS_TOTAL });
    const done = integer(block.done, `${name}.done`, { min: 0, max: total });
    const out = { type: "progress", done, total };
    const l = label(block.label, `${name}.label`);
    if (l !== undefined) out.label = l;
    return out;
  }
  if (block.type === "wait") {
    closedObject(block, name, ["type", "about", "state", "tool"], ["type", "about", "state"]);
    const out = {
      type: "wait",
      about: oneOf(block.about, `${name}.about`, WAIT_ABOUT),
      state: oneOf(block.state, `${name}.state`, WAIT_STATES),
    };
    if (block.tool !== undefined) out.tool = text(block.tool, `${name}.tool`, { maxChars: WAIT_TOOL_CHARS }).trim();
    return out;
  }
  if (block.type === "poll") {
    closedObject(block, name, ["type", "options", "multiple"], ["type", "options"]);
    if (
      !Array.isArray(block.options) ||
      block.options.length < POLL_OPTIONS_MIN ||
      block.options.length > POLL_OPTIONS_MAX
    ) {
      throw invalid(
        "invalid_field",
        `${name}.options must be an array of ${POLL_OPTIONS_MIN}-${POLL_OPTIONS_MAX} options`,
      );
    }
    const options = block.options.map((option, i) =>
      text(option, `${name}.options[${i}]`, { maxChars: POLL_OPTION_CHARS }).trim(),
    );
    if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) {
      throw invalid("invalid_field", `${name}.options must be distinct`);
    }
    if (block.multiple !== undefined && typeof block.multiple !== "boolean") {
      throw invalid("invalid_field", `${name}.multiple must be a boolean`);
    }
    return { type: "poll", options, multiple: block.multiple === true };
  }
  closedObject(block, name, ["type", "title", "items"], ["type", "items"]);
  if (
    !Array.isArray(block.items) ||
    block.items.length < 1 ||
    block.items.length > LIMITS.CHECKLIST_ITEMS
  ) {
    throw invalid(
      "invalid_field",
      `${name}.items must be an array of 1-${LIMITS.CHECKLIST_ITEMS} items`,
    );
  }
  const items = block.items.map((item, i) => {
    const at = `${name}.items[${i}]`;
    closedObject(item, at, ["text", "state"], ["text", "state"]);
    return {
      text: text(item.text, `${at}.text`, { maxChars: LIMITS.CHECKLIST_ITEM_CHARS }),
      state: oneOf(item.state, `${at}.state`, CHECK_STATES),
    };
  });
  const out = { type: "checklist", items };
  const title = label(block.title, `${name}.title`);
  if (title !== undefined) out.title = title;
  return out;
};

const messageBlocks = (value) => {
  if (!Array.isArray(value) || value.length < 1 || value.length > LIMITS.BLOCKS) {
    throw invalid("invalid_field", `blocks must be an array of 1-${LIMITS.BLOCKS} blocks`);
  }
  return value.map((block, i) => messageBlock(block, `blocks[${i}]`));
};

/* Files in a message (#588, BC-014). A file is stored under its own folder
   by the name it was picked with, so an agent that reads it by path sees the
   real name and extension. The name is made safe to be one path segment on
   macOS, Windows and Linux: no folders, no control or reserved characters,
   no "." or "..", no device names, and short enough for any file system.
   A name is cleaned rather than refused: the person picked a real file. */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i;

const fileName = (value) => {
  if (typeof value !== "string") throw invalid("invalid_field", "file.name must be a string");
  let name = value
    .normalize("NFC")
    .split(/[\\/]/)
    .pop()
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[<>:"|?*]/g, "_")
    .trim()
    // Windows drops trailing dots and spaces, so two names could meet.
    .replace(/[. ]+$/, "");
  if (!name || /^\.+$/.test(name)) name = "file";
  if (WINDOWS_DEVICE.test(name)) name = `_${name}`;
  if (utf8Bytes(name) > LIMITS.FILE_NAME_BYTES) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
    const chars = [...name.slice(0, name.length - ext.length)];
    while (chars.length && utf8Bytes(chars.join("") + ext) > LIMITS.FILE_NAME_BYTES) chars.pop();
    name = `${chars.join("").trimEnd() || "file"}${ext}`;
  }
  return name;
};

const MIME_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const mimeType = (value) => {
  if (value === undefined || value === "") return "application/octet-stream";
  if (typeof value !== "string" || value.length > LIMITS.MIME_CHARS || !MIME_PATTERN.test(value)) {
    throw invalid("invalid_field", "file.mime must be a media type such as text/plain");
  }
  return value.toLowerCase();
};

/* The bytes as Electron IPC delivers them: a Uint8Array (or any typed view)
   or an ArrayBuffer, possibly from another realm. */
const fileBytes = (value) => {
  let buffer = null;
  if (ArrayBuffer.isView(value)) {
    buffer = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  } else if (Object.prototype.toString.call(value) === "[object ArrayBuffer]") {
    buffer = Buffer.from(value);
  }
  if (!buffer) throw invalid("invalid_field", "file.bytes must be the file's bytes");
  if (buffer.length > LIMITS.FILE_BYTES) {
    throw invalid("file_too_large", `A file can be at most ${LIMITS.FILE_BYTES / (1024 * 1024)} MB`);
  }
  return buffer;
};

const attachmentIds = (value) => {
  if (!Array.isArray(value) || value.length < 1 || value.length > LIMITS.ATTACHMENTS) {
    throw invalid(
      "invalid_field",
      `attachments must be an array of 1-${LIMITS.ATTACHMENTS} file ids`,
    );
  }
  const ids = value.map((fileId) => id(fileId, "file", "attachments[]"));
  if (new Set(ids).size !== ids.length) {
    throw invalid("invalid_field", "attachments must not name a file twice");
  }
  return ids;
};

/* An agent's focus script (#644, BC-01): what PuPu runs, after the owner
   approved exactly this content, to bring the agent's own window forward.
   CLOSED. The script is a whole executable file: it must start with a
   "#!/" line naming its interpreter, holds no NUL and stays small; host
   and label are what the owner reads, never run. */
const FOCUS_HOSTS = Object.freeze([
  "terminal",
  "iterm2",
  "tmux",
  "wezterm",
  "kitty",
  "ghostty",
  "vscode",
  "cursor",
  "codex-app",
  "claude-desktop",
  "warp",
  "other",
]);
const FOCUS_SCRIPT_BYTES = 16 * 1024;
const FOCUS_LABEL_CHARS = 80;

const focusRegistration = (input) => {
  closedObject(input, "focus", ["script", "host", "label"], ["script", "host", "label"]);
  const host = oneOf(input.host, "host", FOCUS_HOSTS);
  const label = text(input.label, "label", { maxChars: FOCUS_LABEL_CHARS }).trim();
  if (typeof input.script !== "string") throw invalid("invalid_field", "script must be a string");
  const script = input.script;
  if (utf8Bytes(script) > FOCUS_SCRIPT_BYTES) {
    throw invalid("payload_too_large", `script exceeds ${FOCUS_SCRIPT_BYTES} bytes`);
  }
  if (script.includes("\0")) throw invalid("invalid_field", "script contains NUL");
  const firstLine = script.split("\n", 1)[0];
  if (!/^#!\/[^\s]+( [^\r]*)?$/.test(firstLine)) {
    throw invalid("invalid_field", "script must start with a #!/ line naming its interpreter by absolute path");
  }
  return { script, host, label };
};

module.exports = {
  BLOCK_TYPES,
  CHECK_STATES,
  WAIT_ABOUT,
  WAIT_STATES,
  POLL_OPTIONS_MIN,
  POLL_OPTIONS_MAX,
  POLL_OPTION_CHARS,
  FOCUS_HOSTS,
  FOCUS_SCRIPT_BYTES,
  focusRegistration,
  messageBlocks,
  LIMITS,
  isPlainObject,
  closedObject,
  text,
  displayName,
  integer,
  id,
  clientMessageId,
  oneOf,
  utf8Bytes,
  quoteKey,
  quoteList,
  fileName,
  mimeType,
  fileBytes,
  attachmentIds,
};

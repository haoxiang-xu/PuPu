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
  // Messages a thread read returns: the root and the latest replies (#484 BC-013).
  THREAD_MESSAGES: 100,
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
const BLOCK_TYPES = Object.freeze(["progress", "checklist"]);
const CHECK_STATES = Object.freeze(["todo", "doing", "done", "failed", "skipped"]);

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

module.exports = {
  BLOCK_TYPES,
  CHECK_STATES,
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
};

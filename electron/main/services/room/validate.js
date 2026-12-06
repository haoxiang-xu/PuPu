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

module.exports = {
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
};

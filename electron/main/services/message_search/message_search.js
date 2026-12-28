// Message search (#592): the parts the chat store and the room store share.
//
// A query is split on whitespace into terms; a message matches when its text
// holds every term, case-insensitively. SQLite's LIKE does the narrowing
// (ASCII case-insensitive), and matchesAllTerms() confirms each candidate in
// JS, where case folding also covers non-ASCII letters. A hit carries a short
// one-line excerpt around its first match, never the whole message: a chat
// message may run to 100k characters.

const MAX_QUERY_CHARS = 200;
const MAX_TERMS = 8;
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 50;
const EXCERPT_BEFORE = 40;
const EXCERPT_CHARS = 200;

const searchError = (code, message) => {
  const error = new Error(message);
  error.code = code;
  return error;
};

const isPlainObject = (value) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

const toTerms = (query) => {
  const seen = new Set();
  const terms = [];
  for (const raw of String(query).toLowerCase().split(/\s+/)) {
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    terms.push(raw);
    if (terms.length === MAX_TERMS) break;
  }
  return terms;
};

/* The request is CLOSED: { query, limit? } and nothing else. */
const normalizeSearchRequest = (request) => {
  if (!isPlainObject(request)) {
    throw searchError("invalid_search_request", "search request must be an object");
  }
  for (const key of Object.keys(request)) {
    if (key !== "query" && key !== "limit") {
      throw searchError("invalid_search_request", `unknown search field: ${key}`);
    }
  }
  const { query, limit = DEFAULT_LIMIT } = request;
  if (typeof query !== "string" || query.length > MAX_QUERY_CHARS) {
    throw searchError(
      "invalid_search_request",
      `query must be a string of at most ${MAX_QUERY_CHARS} characters`,
    );
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw searchError(
      "invalid_search_request",
      `limit must be an integer in [1, ${MAX_LIMIT}]`,
    );
  }
  return { terms: toTerms(query.trim()), limit };
};

const matchesAllTerms = (text, terms) => {
  if (typeof text !== "string" || !terms.length) return false;
  const lower = text.toLowerCase();
  return terms.every((term) => lower.includes(term));
};

/* LIKE pattern for one term, with % _ and \ taken literally (ESCAPE '\'). */
const likeContains = (term) => `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/* The same term as it appears inside a JSON-encoded payload column, so a
   cheap LIKE over the raw row can rule rows out before any JSON parsing. */
const likeContainsJson = (term) => likeContains(JSON.stringify(term).slice(1, -1));

const buildExcerpt = (text, terms) => {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  const lower = flat.toLowerCase();
  let first = -1;
  for (const term of terms) {
    const at = lower.indexOf(term);
    if (at >= 0 && (first < 0 || at < first)) first = at;
  }
  const start = first > EXCERPT_BEFORE ? first - EXCERPT_BEFORE : 0;
  const end = Math.min(flat.length, start + EXCERPT_CHARS);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
};

module.exports = {
  MAX_QUERY_CHARS,
  MAX_TERMS,
  MAX_LIMIT,
  DEFAULT_LIMIT,
  EXCERPT_CHARS,
  normalizeSearchRequest,
  matchesAllTerms,
  likeContains,
  likeContainsJson,
  buildExcerpt,
  toTerms,
};

// reply_pacing — opt-in conversational replies (#642).
//
// When the switch is on, every chat request carries `options.reply_pacing:
// true`, and the sidecar appends the pacing rules to the chat agent's
// instructions (unchain_runtime/server/reply_pacing.py). The agent then picks,
// per turn, between a short burst of messages and one complete reply. Burst
// parts are separated by a line holding only REPLY_PACING_MARKER; the chat
// bubbles render each part as its own message via splitReplySegments.
//
// The marker is an HTML comment, which the markdown sanitizer drops, so a
// reply rendered without the split still reads as short paragraphs.
//
// Persistence goes through settings_repository (namespace "reply_pacing"),
// never bare localStorage. Keep REPLY_PACING_MARKER in sync with the sidecar.

import {
  readNamespace,
  updateNamespace,
  subscribeSettings,
} from "./settings_repository";

export const REPLY_PACING_MARKER = "<!-- msg -->";

const REPLY_PACING_NAMESPACE = "reply_pacing";

const isPlainObject = (value) =>
  value != null && typeof value === "object" && !Array.isArray(value);

export const normalizeReplyPacingSettings = (raw) => ({
  enabled: isPlainObject(raw) && raw.enabled === true,
});

export const readReplyPacingSettings = () =>
  normalizeReplyPacingSettings(readNamespace(REPLY_PACING_NAMESPACE, {}));

/* Returns the repository persistence promise; callers handle rejection. */
export const writeReplyPacingEnabled = (enabled) =>
  updateNamespace(REPLY_PACING_NAMESPACE, () =>
    normalizeReplyPacingSettings({ enabled: enabled === true }),
  );

export const subscribeReplyPacingSettings = (listener) => {
  if (typeof listener !== "function") {
    return () => {};
  }
  return subscribeSettings(({ namespace }) => {
    if (namespace !== REPLY_PACING_NAMESPACE) return;
    listener(readReplyPacingSettings());
  });
};

/* Request assembly: the switch rides the payload as a bare boolean. Off means
   the key is absent, so a request with the switch off is unchanged. An
   explicit per-request boolean (for example from a test harness) wins. */
export const injectReplyPacingIntoPayload = (payload) => {
  if (!isPlainObject(payload)) {
    return payload;
  }
  const currentOptions = isPlainObject(payload.options) ? payload.options : {};
  if (typeof currentOptions.reply_pacing === "boolean") {
    return payload;
  }
  if (!readReplyPacingSettings().enabled) {
    return payload;
  }
  return {
    ...payload,
    options: { ...currentOptions, reply_pacing: true },
  };
};

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

const trimBlankLines = (lines) => {
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start].trim()) start += 1;
  while (end > start && !lines[end - 1].trim()) end -= 1;
  return lines.slice(start, end);
};

/* Split a finished reply into the messages the agent meant to send. A
   boundary is a line that is exactly the marker (surrounding spaces allowed)
   and sits outside a fenced code block. Empty parts are dropped. A reply with
   no boundary comes back as a single part, unchanged. */
export const splitReplySegments = (text) => {
  const source = typeof text === "string" ? text : "";
  if (!source.includes(REPLY_PACING_MARKER)) {
    return source ? [source] : [];
  }

  const segments = [];
  let current = [];
  let fence = null;
  const flush = () => {
    const lines = trimBlankLines(current);
    if (lines.length > 0) segments.push(lines.join("\n"));
    current = [];
  };

  for (const line of source.split("\n")) {
    const fenceMatch = line.match(FENCE_RE);
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence[0] &&
        fenceMatch[1].length >= fence.length &&
        !line.slice(line.indexOf(fenceMatch[1]) + fenceMatch[1].length).trim()
      ) {
        fence = null;
      }
      current.push(line);
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      current.push(line);
      continue;
    }
    if (line.trim() === REPLY_PACING_MARKER) {
      flush();
      continue;
    }
    current.push(line);
  }
  flush();
  return segments;
};

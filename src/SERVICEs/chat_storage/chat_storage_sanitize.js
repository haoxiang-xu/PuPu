import { getDefaultToolkitSelection } from "../default_toolkit_store";
import { skeleton_agent_id } from "../skeleton_chat_selection";
import { normalizeToolkitIdAlias } from "../toolkit_id_aliases";
import {
  DEFAULT_CHAT_TITLE,
  DEFAULT_MODEL_ID,
  HOUR_MS,
  DAY_MS,
  MONTH_MS,
  MAX_SELECTED_TOOLKITS,
  MAX_TEXT_CHARS,
  MAX_TITLE_CHARS,
  MAX_TOOLKIT_ID_CHARS,
  MINUTE_MS,
  WEEK_MS,
  YEAR_MS,
  generateChatId,
  generateId,
  now,
} from "./chat_storage_constants";
import { sanitizeSystemPromptSections } from "../system_prompt_sections";
import { sanitizeMemoryV2TraceBundle } from "../runtime_events/memory_v2_trace_presenter";
import { normalizeCompletionDiagnosticsV1 } from "../completion_diagnostics_v1";
import {
  RUN_BUNDLE_V1_SCHEMA,
  normalizeRendererRunBundleV1,
} from "../run_bundle_v1";
import { RUN_BUNDLE_V2_SCHEMA, normalizeRunBundleV2 } from "../run_bundle_v2";

export const DEFAULT_CHAT_KIND = "default";
export const CHARACTER_CHAT_KIND = "character";
export const DEFAULT_CHARACTER_THREAD_ID = "main";
export const DEFAULT_AGENT_ORCHESTRATION = Object.freeze({
  mode: "default",
});

export const isValidTimestamp = (value) =>
  Number.isFinite(Number(value)) && Number(value) > 0;

export const isObject = (value) =>
  value != null && typeof value === "object" && !Array.isArray(value);

export const clone = (value) => {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
};

const toByteLength = (text) => {
  const value = String(text ?? "");
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(value).length;
  }
  return unescape(encodeURIComponent(value)).length;
};

export const estimateBytes = (value) => {
  try {
    return toByteLength(JSON.stringify(value));
  } catch {
    return 0;
  }
};

export const unique = (list = []) => {
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (seen.has(item)) {
      continue;
    }
    seen.add(item);
    out.push(item);
  }
  return out;
};

export const sanitizeLabel = (input, fallback = "") => {
  const raw = String(input ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const next = raw || fallback;
  return next.slice(0, MAX_TITLE_CHARS) || fallback;
};

export const trimText = (value, max = MAX_TEXT_CHARS) => {
  const text = typeof value === "string" ? value : String(value ?? "");
  return text.length > max ? text.slice(0, max) : text;
};

export const formatRelativeAgeShort = (value, referenceNow = now()) => {
  const targetMs = Number(value);
  if (!Number.isFinite(targetMs) || targetMs <= 0) {
    return "";
  }

  const baseMs = Number.isFinite(Number(referenceNow))
    ? Number(referenceNow)
    : now();
  const elapsed = Math.max(0, baseMs - targetMs);

  if (elapsed < HOUR_MS) {
    return `${Math.floor(elapsed / MINUTE_MS)}m`;
  }
  if (elapsed < DAY_MS) {
    return `${Math.floor(elapsed / HOUR_MS)}h`;
  }
  if (elapsed < WEEK_MS) {
    return `${Math.floor(elapsed / DAY_MS)}d`;
  }
  if (elapsed < MONTH_MS) {
    return `${Math.floor(elapsed / WEEK_MS)}w`;
  }
  if (elapsed < YEAR_MS) {
    return `${Math.floor(elapsed / MONTH_MS)}mo`;
  }
  return `${Math.floor(elapsed / YEAR_MS)}y`;
};

export const sanitizeAttachment = (attachment) => {
  if (!isObject(attachment)) {
    return null;
  }

  const kind = attachment.kind === "link" ? "link" : "file";
  const fallbackName = kind === "link" ? "link" : "attachment";
  const name =
    trimText(String(attachment.name || fallbackName), 300) || fallbackName;
  const mimeType = attachment.mimeType
    ? trimText(String(attachment.mimeType), 200)
    : undefined;
  const ext = attachment.ext ? trimText(String(attachment.ext), 50) : undefined;
  const source = ["local", "url", "pasted"].includes(attachment.source)
    ? attachment.source
    : kind === "link"
      ? "url"
      : "local";
  const size = Number.isFinite(Number(attachment.size))
    ? Number(attachment.size)
    : undefined;

  const cleaned = {
    id:
      typeof attachment.id === "string" && attachment.id.trim()
        ? attachment.id
        : generateId("att"),
    kind,
    name,
    source,
    createdAt: Number.isFinite(Number(attachment.createdAt))
      ? Number(attachment.createdAt)
      : now(),
  };

  if (mimeType) cleaned.mimeType = mimeType;
  if (ext) cleaned.ext = ext;
  if (size != null && size >= 0) cleaned.size = size;

  if (kind === "link") {
    const url = trimText(String(attachment.url || ""), 2000);
    if (url) cleaned.url = url;
  }

  if (typeof attachment.localRef === "string" && attachment.localRef.trim()) {
    cleaned.localRef = trimText(attachment.localRef, 2000);
  }

  if (typeof attachment.checksum === "string" && attachment.checksum.trim()) {
    cleaned.checksum = trimText(attachment.checksum, 200);
  }

  return cleaned;
};

export const sanitizeAttachments = (list) => {
  if (!Array.isArray(list)) {
    return [];
  }

  const out = [];
  for (const item of list) {
    const cleaned = sanitizeAttachment(item);
    if (cleaned) out.push(cleaned);
  }
  return out;
};

export const deriveChatTitle = (messages, fallback = DEFAULT_CHAT_TITLE) => {
  if (Array.isArray(messages)) {
    const userMessage = messages.find(
      (item) => item?.role === "user" && item?.content?.trim(),
    );
    if (userMessage && typeof userMessage.content === "string") {
      return sanitizeLabel(userMessage.content, fallback);
    }
  }
  return sanitizeLabel(fallback, DEFAULT_CHAT_TITLE);
};

export const sanitizeModel = (model) => {
  if (typeof model === "string") {
    return { id: trimText(model, 200).trim() || DEFAULT_MODEL_ID };
  }

  if (!isObject(model)) {
    return { id: DEFAULT_MODEL_ID };
  }

  const cleaned = {
    id:
      trimText(String(model.id || DEFAULT_MODEL_ID), 200).trim() ||
      DEFAULT_MODEL_ID,
  };

  if (typeof model.provider === "string" && model.provider.trim()) {
    cleaned.provider = trimText(model.provider, 100);
  }

  if (Number.isFinite(Number(model.temperature))) {
    cleaned.temperature = Number(model.temperature);
  }

  if (Number.isFinite(Number(model.maxTokens))) {
    cleaned.maxTokens = Math.max(0, Math.floor(Number(model.maxTokens)));
  }

  /* The context window the user picked in the attach panel (#227). Only a
     positive integer is a window; the sidecar rejects anything else, so
     nothing else is worth persisting. */
  if (
    typeof model.contextWindow === "number" &&
    Number.isInteger(model.contextWindow) &&
    model.contextWindow > 0
  ) {
    cleaned.contextWindow = model.contextWindow;
  }

  if (
    typeof model.reasoningEffort === "string" &&
    model.reasoningEffort.trim()
  ) {
    cleaned.reasoningEffort = trimText(model.reasoningEffort, 32)
      .trim()
      .toLowerCase();
  }

  return cleaned;
};

export const sanitizeAgentOrchestration = (agentOrchestration) => {
  if (!isObject(agentOrchestration)) {
    return { ...DEFAULT_AGENT_ORCHESTRATION };
  }

  const mode =
    typeof agentOrchestration.mode === "string" &&
    ["default", "developer_waiting_approval"].includes(
      agentOrchestration.mode.trim(),
    )
      ? agentOrchestration.mode.trim()
      : DEFAULT_AGENT_ORCHESTRATION.mode;

  return { mode };
};

const normalizeSelectedToolkitId = (value) => {
  return normalizeToolkitIdAlias(value, {
    maxLength: MAX_TOOLKIT_ID_CHARS,
    truncate: true,
    removedIds: ["mcp", "mcptoolkit"],
  });
};

export const sanitizeSelectedToolkits = (selectedToolkits) => {
  if (!Array.isArray(selectedToolkits)) {
    return [];
  }

  return unique(
    selectedToolkits
      .map((item) => normalizeSelectedToolkitId(item))
      .filter(Boolean),
  ).slice(0, MAX_SELECTED_TOOLKITS);
};

export const sanitizeSelectedWorkspaceIds = (ids) => {
  if (!Array.isArray(ids)) {
    return [];
  }

  return unique(
    ids
      .map((item) =>
        typeof item === "string" ? item.trim().slice(0, 200) : "",
      )
      .filter(Boolean),
  ).slice(0, 20);
};

export const sanitizeSystemPromptOverrides = (value) =>
  sanitizeSystemPromptSections(value, {
    allowNull: true,
    keepEmptyStrings: false,
  });

export const sanitizeChatKind = (value) =>
  value === CHARACTER_CHAT_KIND ? CHARACTER_CHAT_KIND : DEFAULT_CHAT_KIND;

export const sanitizeCharacterId = (value) =>
  typeof value === "string" && value.trim()
    ? trimText(value.trim(), 200)
    : "";

export const sanitizeCharacterSessionKeyComponent = (
  value,
  fallback = "default",
) => {
  const normalized = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return normalized || fallback;
};

export const buildCharacterMemorySessionId = (characterId, threadId = "main") =>
  `character_${sanitizeCharacterSessionKeyComponent(characterId, "character")}__dm__${sanitizeCharacterSessionKeyComponent(threadId, "main")}`;

export const sanitizeCharacterName = (value) =>
  sanitizeLabel(value, "").slice(0, MAX_TITLE_CHARS);

export const sanitizeCharacterAvatar = (value) => {
  if (!isObject(value)) {
    return null;
  }

  const cleaned = {};
  const stringFields = [
    "url",
    "absolute_path",
    "relative_path",
    "data_url",
    "mime_type",
    "sha256",
  ];
  for (const field of stringFields) {
    if (typeof value[field] !== "string" || !value[field].trim()) {
      continue;
    }
    cleaned[field] = trimText(value[field].trim(), 4000);
  }

  return Object.keys(cleaned).length > 0 ? cleaned : null;
};

export const isCharacterChatSession = (chat) =>
  sanitizeChatKind(chat?.kind) === CHARACTER_CHAT_KIND &&
  Boolean(sanitizeCharacterId(chat?.characterId));

const LEGACY_PLAN_RESULT_KEYS = [
  "plan",
  "markdown",
  "artifact",
  "artifacts",
  "proposed_plan",
];

const isPlanDocArtifact = (artifact) =>
  isObject(artifact) && artifact.type === "plan_doc";

const isLegacyPlanToolResultPayload = (payload) => {
  if (!isObject(payload) || !isObject(payload.result)) {
    return false;
  }
  const toolName =
    typeof payload.tool_name === "string"
      ? payload.tool_name.trim().toLowerCase()
      : "";
  const result = payload.result;
  return (
    toolName.startsWith("plan_") ||
    isPlanDocArtifact(result.artifact) ||
    (Array.isArray(result.artifacts) &&
      result.artifacts.some((artifact) => isPlanDocArtifact(artifact))) ||
    Object.prototype.hasOwnProperty.call(result, "proposed_plan")
  );
};

const scrubLegacyPlanToolResultPayload = (payload) => {
  if (!isLegacyPlanToolResultPayload(payload)) {
    return;
  }
  for (const key of LEGACY_PLAN_RESULT_KEYS) {
    delete payload.result[key];
  }
};

const sanitizeArtifactDescriptor = (descriptor) => {
  if (!isObject(descriptor)) return null;
  const artifactId =
    typeof descriptor.artifact_id === "string" && descriptor.artifact_id.trim()
      ? descriptor.artifact_id
      : null;
  const kind = typeof descriptor.kind === "string" ? descriptor.kind.trim() : "";
  if (!artifactId || !kind) return null;
  if (!isObject(descriptor.snapshot)) return null;
  return { ...descriptor };
};

const sanitizeArtifactBucket = (bucket) => {
  if (!isObject(bucket)) return null;
  if (bucket.status !== "completed") return null;
  const artifacts = Array.isArray(bucket.artifacts)
    ? bucket.artifacts.map(sanitizeArtifactDescriptor).filter(Boolean)
    : [];
  const order = Number.isFinite(Number(bucket.order)) ? Number(bucket.order) : 0;
  return { order, status: "completed", artifacts };
};

export const sanitizeArtifactSummariesByTurnId = (value) => {
  if (!isObject(value)) return undefined;
  const entries = Object.entries(value)
    .map(([turnId, bucket]) => {
      const cleanedTurnId = typeof turnId === "string" ? turnId.trim() : "";
      if (!cleanedTurnId) return null;
      const cleanedBucket = sanitizeArtifactBucket(bucket);
      if (!cleanedBucket) return null;
      return [cleanedTurnId, cleanedBucket];
    })
    .filter(Boolean);
  if (entries.length === 0) return undefined;
  return Object.fromEntries(entries);
};

export const sanitizeRunArtifactSummary = (value) =>
  sanitizeArtifactBucket(value) || undefined;

const TRACE_FRAME_PROVENANCE_FIELDS = [
  "run_id",
  "stage",
  "links",
  "event_id",
  "execution_id",
  "session_id",
  "event_cursor",
  "iteration",
];

const sanitizeTraceFrame = (frame) => {
  if (!isObject(frame)) return null;
  const cleanedFrame = {
    seq: Number.isFinite(Number(frame.seq)) ? Number(frame.seq) : 0,
    ts: Number.isFinite(Number(frame.ts)) ? Number(frame.ts) : 0,
    type: trimText(String(frame.type || ""), 64),
  };
  for (const field of TRACE_FRAME_PROVENANCE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(frame, field)) {
      // These fields can contradict a logical-call descriptor. Keep their
      // explicit JSON values, including malformed values, for strict readers.
      cleanedFrame[field] = clone(frame[field]);
    }
  }
  if (isObject(frame.payload)) {
    const payload = clone(frame.payload);
    if (payload) {
      if (typeof payload.content === "string") {
        payload.content = trimText(payload.content, 8000);
      }
      if (typeof payload.text === "string") {
        payload.text = trimText(payload.text, 8000);
      }
      if (typeof payload.message === "string") {
        payload.message = trimText(payload.message, 2000);
      }
      if (typeof payload.reasoning === "string") {
        payload.reasoning = trimText(payload.reasoning, 8000);
      }
      if (typeof payload.observation === "string") {
        payload.observation = trimText(payload.observation, 8000);
      }
      if (typeof payload.result === "string") {
        payload.result = trimText(payload.result, 8000);
      }
      if (typeof payload.delta === "string") {
        payload.delta = trimText(payload.delta, 2000);
      }
      scrubLegacyPlanToolResultPayload(payload);
      cleanedFrame.payload = payload;
    }
  }
  return cleanedFrame;
};

const sanitizeTraceFrames = (frames) => {
  if (!Array.isArray(frames) || frames.length === 0) {
    return [];
  }
  return frames.map((frame) => sanitizeTraceFrame(frame)).filter(Boolean);
};

const INTERJECTION_TYPES = new Set(["fyi", "btw"]);

export const sanitizeInterjections = (value) => {
  if (!Array.isArray(value)) return undefined;
  const cleaned = value
    .filter(
      (item) =>
        item && typeof item === "object" && INTERJECTION_TYPES.has(item.type),
    )
    .slice(0, 20)
    .map((item) => ({
      id: typeof item.id === "string" ? item.id : "",
      type: item.type,
      text: trimText(item.text),
      origin: item.origin === "system" ? "system" : "user",
      ...(typeof item.answer === "string" ? { answer: trimText(item.answer) } : {}),
      ...(Number.isFinite(item.ts) ? { ts: item.ts } : {}),
    }))
    .filter((item) => item.text);
  return cleaned.length ? cleaned : undefined;
};

const sanitizeSubagentMeta = (meta) => {
  if (!isObject(meta)) {
    return null;
  }
  const cleanedMeta = {
    subagentId:
      typeof meta.subagentId === "string" ? trimText(meta.subagentId, 300) : "",
    mode: typeof meta.mode === "string" ? trimText(meta.mode, 50) : "",
    template: typeof meta.template === "string" ? trimText(meta.template, 200) : "",
    batchId: typeof meta.batchId === "string" ? trimText(meta.batchId, 200) : "",
    parentId: typeof meta.parentId === "string" ? trimText(meta.parentId, 300) : "",
    lineage: Array.isArray(meta.lineage)
      ? meta.lineage
          .filter((item) => typeof item === "string" && item.trim())
          .map((item) => trimText(item, 300))
      : [],
    status: typeof meta.status === "string" ? trimText(meta.status, 100) : "",
  };
  return cleanedMeta;
};

const sanitizeSubagentFramesByRunId = (value) => {
  if (!isObject(value)) {
    return undefined;
  }
  const cleanedEntries = Object.entries(value)
    .map(([runId, frames]) => {
      const cleanedRunId =
        typeof runId === "string" ? trimText(runId, 300).trim() : "";
      if (!cleanedRunId || !Array.isArray(frames)) {
        return null;
      }
      return [cleanedRunId, sanitizeTraceFrames(frames)];
    })
    .filter(Boolean);
  if (cleanedEntries.length === 0) {
    return undefined;
  }
  return Object.fromEntries(cleanedEntries);
};

const sanitizeSubagentMetaByRunId = (value) => {
  if (!isObject(value)) {
    return undefined;
  }
  const cleanedEntries = Object.entries(value)
    .map(([runId, meta]) => {
      const cleanedRunId =
        typeof runId === "string" ? trimText(runId, 300).trim() : "";
      const cleanedMeta = sanitizeSubagentMeta(meta);
      if (!cleanedRunId || !cleanedMeta) {
        return null;
      }
      return [cleanedRunId, cleanedMeta];
    })
    .filter(Boolean);
  if (cleanedEntries.length === 0) {
    return undefined;
  }
  return Object.fromEntries(cleanedEntries);
};

/**
 * Composer sidecar (contract v1, S1↔S2 seam) — presentation-only metadata on a
 * user message. Contract §3.3 requires OPAQUE passthrough (no field whitelist /
 * strip) so future v:1 optional members survive round-trips; §4 makes the
 * sidecar atomic — any structural violation drops the WHOLE thing (reader
 * fail-open to plain content). We therefore validate only the REQUIRED shape,
 * then deep-clone the object whole (preserving unknown/forward members) rather
 * than rebuilding from a whitelist. `contentLength` is the cleaned content
 * length so templateLength (§1.4) is bounded against what is actually stored.
 *
 * NOTE (shared artery): adding this to the field-whitelist sanitizer is a
 * chat_storage behavior change required because the composer contract's §5
 * "opaque passthrough, zero-action" premise did not account for
 * sanitizeMessage's whitelist. Routed to CTO/architect for sign-off.
 */
const sanitizeComposer = (composer, contentLength) => {
  if (
    !isObject(composer) ||
    composer.v !== 1 ||
    typeof composer.rawText !== "string" ||
    composer.rawText === "" ||
    !Array.isArray(composer.commands) ||
    composer.commands.length === 0 ||
    !composer.commands.every(
      (cmd) => isObject(cmd) && typeof cmd.name === "string",
    ) ||
    !Number.isInteger(composer.templateLength) ||
    composer.templateLength < 0 ||
    composer.templateLength > contentLength
  ) {
    return null;
  }
  try {
    // Opaque passthrough (§3.3): clone whole so unknown/forward members (§1.1)
    // survive, while guaranteeing the stored value stays JSON-serializable.
    return JSON.parse(JSON.stringify(composer));
  } catch {
    return null;
  }
};

export const sanitizeMessage = (message) => {
  if (!isObject(message)) {
    return null;
  }

  const role = String(message.role || "").trim();
  if (!["system", "user", "assistant"].includes(role)) {
    return null;
  }

  const createdAt = Number.isFinite(Number(message.createdAt))
    ? Number(message.createdAt)
    : now();
  const updatedAt = Number.isFinite(Number(message.updatedAt))
    ? Number(message.updatedAt)
    : createdAt;

  const cleaned = {
    id:
      typeof message.id === "string" && message.id.trim()
        ? message.id
        : generateId(role),
    role,
    content: trimText(message.content, MAX_TEXT_CHARS),
    createdAt,
    updatedAt,
  };

  if (role === "assistant") {
    cleaned.status = ["streaming", "done", "error", "cancelled"].includes(
      message.status,
    )
      ? message.status
      : "done";

    const cleanedTraceFrames = sanitizeTraceFrames(message.traceFrames);
    if (cleanedTraceFrames.length > 0) {
      cleaned.traceFrames = cleanedTraceFrames;
    }

    const cleanedSubagentFrames = sanitizeSubagentFramesByRunId(
      message.subagentFrames,
    );
    if (cleanedSubagentFrames) {
      cleaned.subagentFrames = cleanedSubagentFrames;
    }

    const cleanedSubagentMeta = sanitizeSubagentMetaByRunId(
      message.subagentMetaByRunId,
    );
    if (cleanedSubagentMeta) {
      cleaned.subagentMetaByRunId = cleanedSubagentMeta;
    }

    const cleanedArtifactSummaries = sanitizeArtifactSummariesByTurnId(
      message.artifactSummariesByTurnId,
    );
    if (cleanedArtifactSummaries) {
      cleaned.artifactSummariesByTurnId = cleanedArtifactSummaries;
    }

    const cleanedRunArtifactSummary = sanitizeRunArtifactSummary(
      message.runArtifactSummary,
    );
    if (cleanedRunArtifactSummary) {
      cleaned.runArtifactSummary = cleanedRunArtifactSummary;
    }

    const interjections = sanitizeInterjections(message.interjections);
    if (interjections) {
      cleaned.interjections = interjections;
    }
  }

  if (role === "user" && Array.isArray(message.attachments)) {
    const attachments = sanitizeAttachments(message.attachments);
    if (attachments.length > 0) {
      cleaned.attachments = attachments;
    }
  }

  if (role === "user" && "composer" in message) {
    const composer = sanitizeComposer(message.composer, cleaned.content.length);
    if (composer) {
      cleaned.composer = composer;
    }
  }

  if (isObject(message.meta)) {
    const meta = {};

    if (typeof message.meta.model === "string" && message.meta.model.trim()) {
      meta.model = trimText(message.meta.model, 200);
    }

    if (
      typeof message.meta.requestId === "string" &&
      message.meta.requestId.trim()
    ) {
      meta.requestId = trimText(message.meta.requestId, 200);
    }

    if (
      typeof message.meta.turnMutationOperationId === "string" &&
      message.meta.turnMutationOperationId.trim()
    ) {
      meta.turnMutationOperationId = trimText(
        message.meta.turnMutationOperationId,
        240,
      );
    }

    if (
      typeof message.meta.attemptId === "string" &&
      message.meta.attemptId.trim()
    ) {
      meta.attemptId = trimText(message.meta.attemptId, 200);
    }

    if (
      typeof message.meta.executionSessionId === "string" &&
      message.meta.executionSessionId.trim()
    ) {
      meta.executionSessionId = trimText(
        message.meta.executionSessionId,
        240,
      );
    }

    if (message.meta.turnMutationServerAcknowledged === true) {
      meta.turnMutationServerAcknowledged = true;
    }

    if (isObject(message.meta.error)) {
      meta.error = {
        code: trimText(String(message.meta.error.code || "unknown"), 100),
        message: trimText(
          String(message.meta.error.message || "Unknown error"),
          2000,
        ),
      };
    }

    if (isObject(message.meta.bundle)) {
      const b = message.meta.bundle;
      if (b.schema === RUN_BUNDLE_V1_SCHEMA || b.schema === RUN_BUNDLE_V2_SCHEMA) {
        try {
          meta.bundle = b.schema === RUN_BUNDLE_V2_SCHEMA
            ? normalizeRunBundleV2(b)
            : normalizeRendererRunBundleV1(b);
        } catch {
          // A malformed canonical claim is never downgraded into a legacy
          // token bundle during durable reload.
        }
      } else {
        const bundle = {};
        if (typeof b.consumed_tokens === "number") bundle.consumed_tokens = b.consumed_tokens;
        if (typeof b.input_tokens === "number") bundle.input_tokens = b.input_tokens;
        if (typeof b.output_tokens === "number") bundle.output_tokens = b.output_tokens;
        if (typeof b.cache_read_input_tokens === "number") bundle.cache_read_input_tokens = b.cache_read_input_tokens;
        if (typeof b.cache_creation_input_tokens === "number") bundle.cache_creation_input_tokens = b.cache_creation_input_tokens;
        if (typeof b.model === "string" && b.model.trim()) bundle.model = trimText(b.model, 200);
        const memoryV2 = sanitizeMemoryV2TraceBundle(b.memory_v2);
        if (memoryV2) bundle.memory_v2 = memoryV2;
        if (Object.keys(bundle).length > 0) meta.bundle = bundle;
      }
    }

    if (Object.prototype.hasOwnProperty.call(message.meta, "completion_diagnostics")) {
      try {
        const completionDiagnostics = normalizeCompletionDiagnosticsV1(
          message.meta.completion_diagnostics,
        );
        if (completionDiagnostics) {
          meta.completion_diagnostics = completionDiagnostics;
        }
      } catch {
        // Durable chat loading is fail-closed for malformed diagnostics: keep
        // the message, but never replay an unadmitted renderer envelope.
      }
    }

    if (Object.keys(meta).length > 0) {
      cleaned.meta = meta;
    }
  }

  return cleaned;
};

export const sanitizeMessages = (messages) => {
  if (!Array.isArray(messages)) {
    return [];
  }

  const out = [];
  for (const message of messages) {
    const cleaned = sanitizeMessage(message);
    if (cleaned) out.push(cleaned);
  }
  return out;
};

export const computeLastMessageAt = (messages, fallback = null) => {
  if (!Array.isArray(messages) || messages.length === 0) {
    return Number.isFinite(Number(fallback)) ? Number(fallback) : null;
  }

  let latest = 0;
  for (const message of messages) {
    const value = Number.isFinite(Number(message.updatedAt))
      ? Number(message.updatedAt)
      : Number(message.createdAt);
    if (Number.isFinite(value) && value > latest) {
      latest = value;
    }
  }

  return latest || null;
};

export const computeChatStats = (chat) => ({
  messageCount: Array.isArray(chat.messages) ? chat.messages.length : 0,
  approxBytes: estimateBytes({
    threadId: chat.threadId,
    model: chat.model,
    agentOrchestration: chat.agentOrchestration,
    selectedToolkits: chat.selectedToolkits,
    systemPromptOverrides: chat.systemPromptOverrides,
    draft: chat.draft,
    messages: chat.messages,
  }),
});

export const sanitizeDraft = (draft) => ({
  text: trimText(draft?.text || "", 20000),
  attachments: sanitizeAttachments(draft?.attachments),
  updatedAt: Number.isFinite(Number(draft?.updatedAt))
    ? Number(draft.updatedAt)
    : now(),
});

/* An id the store may keep, or "".
 *
 * The renderer's own reader is the authority on the spelling (it mirrors the
 * server's closed charset); this keeps the stored field to what that reader
 * accepts, so a value that could never be sent is never written either. */
export const sanitizeSelectedSkeletonAgentId = (value) =>
  skeleton_agent_id(value);

export const sanitizeChatSession = (chat, fallbackId) => {
  const createdAt = Number.isFinite(Number(chat?.createdAt))
    ? Number(chat.createdAt)
    : now();
  const messages = sanitizeMessages(chat?.messages);
  const draft = sanitizeDraft(chat?.draft || {});
  const updatedAt = Number.isFinite(Number(chat?.updatedAt))
    ? Number(chat.updatedAt)
    : Math.max(createdAt, draft.updatedAt);

  const title =
    sanitizeLabel(chat?.title, "") ||
    deriveChatTitle(messages, DEFAULT_CHAT_TITLE);
  const kind = sanitizeChatKind(chat?.kind);
  const characterId =
    kind === CHARACTER_CHAT_KIND ? sanitizeCharacterId(chat?.characterId) : "";
  const characterName =
    kind === CHARACTER_CHAT_KIND
      ? sanitizeCharacterName(chat?.characterName || title)
      : "";
  const characterAvatar =
    kind === CHARACTER_CHAT_KIND
      ? sanitizeCharacterAvatar(chat?.characterAvatar)
      : null;
  const resolvedTitle =
    kind === CHARACTER_CHAT_KIND && characterName ? characterName : title;

  const cleaned = {
    id:
      typeof chat?.id === "string" && chat.id.trim()
        ? chat.id
        : typeof fallbackId === "string" && fallbackId.trim()
          ? fallbackId
          : generateChatId(),
    kind,
    title: resolvedTitle,
    createdAt,
    updatedAt,
    lastMessageAt: computeLastMessageAt(messages, chat?.lastMessageAt),
    threadId:
      typeof chat?.threadId === "string" && chat.threadId.trim()
        ? trimText(chat.threadId, 200)
        : null,
    model: sanitizeModel(chat?.model),
    agentOrchestration: sanitizeAgentOrchestration(chat?.agentOrchestration),
    selectedToolkits: sanitizeSelectedToolkits(chat?.selectedToolkits),
    selectedWorkspaceIds: sanitizeSelectedWorkspaceIds(
      chat?.selectedWorkspaceIds,
    ),
    selectedRecipeName:
      typeof chat?.selectedRecipeName === "string" &&
      chat.selectedRecipeName.trim()
        ? trimText(chat.selectedRecipeName.trim(), 200)
        : "Default",
    /* Which stored Skeleton Agent this chat runs, by resource id, "" for the
       ordinary default. It is a separate field from the legacy Recipe name on
       purpose: a Recipe and a Skeleton resource can carry the same spelling
       and they are not the same thing, so one field holding either would make
       a name decide an identity. Exactly one of the two is ever non-default —
       the selector clears the other — and the send refuses to put them in one
       request, which is also what the server's contract requires. */
    selectedSkeletonAgentId: sanitizeSelectedSkeletonAgentId(
      chat?.selectedSkeletonAgentId,
    ),
    systemPromptOverrides: sanitizeSystemPromptOverrides(
      chat?.systemPromptOverrides,
    ),
    draft,
    messages,
    isTransientNewChat: chat?.isTransientNewChat === true,
    /* #597: how many replies finished while the chat was not open, and the
       message the unread part starts at (null when unknown: the landing then
       counts back from the end). hasUnreadGeneratedReply is kept as the
       legacy mirror (count > 0) so older readers still see a flag. */
    ...sanitizeChatUnread(chat),
    // Meta flag maintained by setChatMessages (v3: the tree reads this instead
    // of scanning messages, which are lazy placeholders for non-active chats).
    isGenerating: chat?.isGenerating === true,
    stats: {
      messageCount: 0,
      approxBytes: 0,
    },
  };

  if (kind === CHARACTER_CHAT_KIND) {
    cleaned.characterId = characterId;
    cleaned.characterName = characterName || resolvedTitle;
    cleaned.characterAvatar = characterAvatar;
    cleaned.agentOrchestration = { ...DEFAULT_AGENT_ORCHESTRATION };
    cleaned.selectedToolkits = [];
    cleaned.selectedWorkspaceIds = [];
    cleaned.selectedRecipeName = "Default";
    cleaned.selectedSkeletonAgentId = "";
    cleaned.systemPromptOverrides = {};
    cleaned.isTransientNewChat = false;
    cleaned.threadId =
      typeof chat?.threadId === "string" && chat.threadId.trim()
        ? trimText(chat.threadId, 200)
        : DEFAULT_CHARACTER_THREAD_ID;
  }

  cleaned.stats = computeChatStats(cleaned);

  // v3 lazy-messages guard: non-active chats keep `messages: []` placeholders
  // in the renderer while their real stats live in the persisted meta.
  // Recomputing stats from the placeholder would clobber the real counts
  // (breaking tree ordering/summaries) — preserve the incoming stats instead.
  if (
    messages.length === 0 &&
    isObject(chat?.stats) &&
    Number(chat.stats.messageCount) > 0
  ) {
    cleaned.stats = {
      messageCount: Math.floor(Number(chat.stats.messageCount)),
      approxBytes: Number.isFinite(Number(chat.stats.approxBytes))
        ? Math.max(0, Number(chat.stats.approxBytes))
        : cleaned.stats.approxBytes,
    };
  }

  return cleaned;
};

/* #597 unread state. A count of replies that finished while the chat was
   not open, capped so a runaway loop can't grow it without bound. An
   explicit `hasUnreadGeneratedReply: false` wins (every writer sets both, so
   false always means read); a legacy payload with only the flag reads as one
   unread reply. */
export const MAX_CHAT_UNREAD_COUNT = 999;
export const sanitizeChatUnread = (chat) => {
  const rawCount =
    typeof chat?.unreadCount === "number" ? chat.unreadCount : NaN;
  let unreadCount = 0;
  if (chat?.hasUnreadGeneratedReply === false) {
    unreadCount = 0;
  } else if (Number.isInteger(rawCount) && rawCount > 0) {
    unreadCount = Math.min(rawCount, MAX_CHAT_UNREAD_COUNT);
  } else if (chat?.hasUnreadGeneratedReply === true) {
    unreadCount = 1;
  }
  const fromId =
    unreadCount > 0 &&
    typeof chat?.unreadFromMessageId === "string" &&
    chat.unreadFromMessageId.trim()
      ? trimText(chat.unreadFromMessageId.trim(), 200)
      : null;
  return {
    hasUnreadGeneratedReply: unreadCount > 0,
    unreadCount,
    unreadFromMessageId: fromId,
  };
};

export const createChatSession = (overrides = {}) => {
  const seed = now();
  const hasExplicitToolkits = Array.isArray(overrides.selectedToolkits);
  const toolkits = hasExplicitToolkits
    ? overrides.selectedToolkits
    : getDefaultToolkitSelection("global");

  return sanitizeChatSession(
    {
      id: overrides.id || generateChatId(),
      title: overrides.title || DEFAULT_CHAT_TITLE,
      kind: overrides.kind,
      characterId: overrides.characterId,
      characterName: overrides.characterName,
      characterAvatar: overrides.characterAvatar,
      createdAt: seed,
      updatedAt: seed,
      lastMessageAt: null,
      threadId: overrides.threadId || null,
      model: overrides.model || { id: DEFAULT_MODEL_ID },
      agentOrchestration: sanitizeAgentOrchestration(
        overrides.agentOrchestration,
      ),
      selectedToolkits: sanitizeSelectedToolkits(toolkits),
      selectedWorkspaceIds: sanitizeSelectedWorkspaceIds(
        overrides.selectedWorkspaceIds,
      ),
      systemPromptOverrides: sanitizeSystemPromptOverrides(
        overrides.systemPromptOverrides,
      ),
      draft: {
        text: "",
        attachments: [],
        updatedAt: seed,
      },
      messages: [],
      isTransientNewChat: overrides.isTransientNewChat === true,
    },
    overrides.id,
  );
};

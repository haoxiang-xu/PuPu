// Main-only adapter for the pinned /v1/offline transport. The caller owns
// admission, the durable dispatch fence and the verified process-bound lease.
const controls = new Set(['start', 'poll', 'respond', 'question_respond', 'cancel']);
const preparedRequests = new WeakSet();
const requestBytes = 16 * 1024;
const replyBytes = 8 * 1024 * 1024;
const runKeys = ['chat_id', 'run_id'];
const pollKeys = ['state', 'text', 'approval', 'approval_history', 'tool_history',
  'effective_reasoning_effort', 'no_request_sent', 'error', 'receipt', 'thread_id',
  'question', 'question_history'];
const knownReasons = new Set(['OPENBOX_AUTH_REQUIRED', 'OPENBOX_AUTH_STATUS_UNAVAILABLE',
  'OPENBOX_MODEL_UNAVAILABLE', 'OPENBOX_EFFORT_UNAVAILABLE', 'OPENBOX_MODE_UNAVAILABLE',
  'OPENBOX_TOOL_SELECTION_UNAVAILABLE', 'OPENBOX_TOOL_SESSION_RESTART_REQUIRED',
  'OPENBOX_QUESTION_UNAVAILABLE', 'OPENBOX_IMAGE_UNSUPPORTED', 'OPENBOX_PROVIDER_ERROR',
  'OPENBOX_CANCELLED_BEFORE_DISPATCH', 'OPENBOX_CANCELLED_EFFECTS_UNKNOWN']);

const plain = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key));
const bounded = (value, max, allowEmpty = false) => typeof value === 'string'
  && (allowEmpty || value.length > 0) && Buffer.byteLength(value) <= max;
const opaque = (value, max = 128) => bounded(value, max) && !/\p{Cc}/u.test(value);
const rid = value => typeof value === 'string' && value.length === 32 && /^[a-f0-9]{32}$/.test(value);
const sid = value => typeof value === 'string' && value.length === 36 && /^[a-f0-9-]{36}$/.test(value);
const digest = value => typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/.test(value);
const nullableOpaque = (value, max = 256) => value === null || opaque(value, max);
const wireError = code => Object.assign(new Error(code), { code });
const invalidRequest = () => wireError('OPENBOX_BUILDER_V1_REQUEST_INVALID');
const invalidReply = () => wireError('OPENBOX_BUILDER_V1_REPLY_INVALID');

function freezeJson(value) {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(freezeJson);
    Object.freeze(value);
  }
  return value;
}

function snapshot(value, max, error) {
  try {
    const raw = JSON.stringify(value, (_key, item) => {
      if (item === null || ['string', 'boolean'].includes(typeof item) || Number.isFinite(item)
        || Array.isArray(item) || plain(item)) return item;
      throw error();
    });
    if (Buffer.byteLength(raw) <= max) return freezeJson(JSON.parse(raw));
  } catch (_) {
    throw error();
  }
  throw error();
}

function checkIdentity(identity, error) {
  if (!exact(identity, runKeys) || !opaque(identity.chat_id) || !rid(identity.run_id)) throw error();
}

function validToolBinding(value) {
  if (!plain(value)) return false;
  const keys = ['schema', 'binding_id', 'revision', 'tools'];
  if (value.schema === 'openbox.tools.binding.v2') {
    if (!exact(value, [...keys, 'scope_digest']) || !digest(value.scope_digest)) return false;
  } else if (value.schema !== 'openbox.tools.binding.v1' || !exact(value, keys)) {
    return false;
  }
  return opaque(value.binding_id) && opaque(value.revision) && Array.isArray(value.tools)
    && value.tools.length > 0 && value.tools.length <= 128
    && value.tools.every(tool => exact(tool, ['name', 'description', 'inputSchema', 'toolkit_id'])
      && opaque(tool.name) && /^[a-zA-Z0-9_-]+$/.test(tool.name) && opaque(tool.toolkit_id)
      && bounded(tool.description, 4096, true) && plain(tool.inputSchema))
    && new Set(value.tools.map(tool => tool.name)).size === value.tools.length;
}

function validStart(input) {
  return Object.hasOwn(input, 'text') && bounded(input.text, 4096)
    && Object.keys(input).every(key => ['text', 'model_id', 'reasoning_effort', 'tool_binding'].includes(key))
    && (!Object.hasOwn(input, 'model_id') || opaque(input.model_id, 256))
    && (!Object.hasOwn(input, 'reasoning_effort')
      || (Object.hasOwn(input, 'model_id') && opaque(input.reasoning_effort, 256)))
    && (!Object.hasOwn(input, 'tool_binding') || validToolBinding(input.tool_binding));
}

function validAnswer(input) {
  if (!exact(input, ['question_id', 'revision', 'action', 'answers'])
    || !rid(input.question_id) || !rid(input.revision)
    || !['accept', 'decline', 'cancel'].includes(input.action) || !plain(input.answers)) return false;
  const fields = Object.entries(input.answers);
  if (input.action !== 'accept') return fields.length === 0;
  return fields.length <= 32 && fields.every(([key, value]) => opaque(key)
    && (bounded(value, 4096, true) || (Array.isArray(value) && value.length <= 30
      && value.every(choice => bounded(choice, 4096)) && new Set(value).size === value.length)));
}

function prepareCliBuilderV1Request(action, identity, input = {}) {
  checkIdentity(identity, invalidRequest);
  if (!controls.has(action) || !plain(input)) throw invalidRequest();
  const fields = snapshot(input, requestBytes, invalidRequest);
  const valid = action === 'start' ? validStart(fields)
    : action === 'respond' ? exact(fields, ['approval_id', 'decision'])
      && opaque(fields.approval_id) && ['allow', 'deny'].includes(fields.decision)
    : action === 'question_respond' ? validAnswer(fields)
    : exact(fields, []);
  if (!valid) throw invalidRequest();
  const command = Object.freeze({ action, body: snapshot({ ...identity, ...fields }, requestBytes, invalidRequest) });
  preparedRequests.add(command);
  return command;
}

async function sendCliBuilderV1Request(selectedHost, engine, prepared) {
  if (!['claude', 'codex'].includes(engine) || selectedHost?.engine !== engine
    || typeof selectedHost.request !== 'function' || !preparedRequests.has(prepared)) throw invalidRequest();
  return selectedHost.request(prepared.action, prepared.body);
}

function validQuestion(value, thread) {
  const keys = ['schema', 'id', 'revision', 'session_id', 'tool_call_id', 'message', 'fields'];
  if (!exact(value, keys) || value.schema !== 'openbox.question.v1' || !rid(value.id)
    || !rid(value.revision) || value.session_id !== thread || !nullableOpaque(value.tool_call_id)
    || !bounded(value.message, 4096, true) || !Array.isArray(value.fields)
    || value.fields.length === 0 || value.fields.length > 32) return false;
  const fieldKeys = ['key', 'kind', 'title', 'description', 'required', 'options', 'custom_for'];
  if (!value.fields.every(field => exact(field, fieldKeys) && opaque(field.key)
    && ['text', 'single', 'multi'].includes(field.kind) && typeof field.required === 'boolean'
    && bounded(field.title, 4096, true) && bounded(field.description, 4096, true)
    && nullableOpaque(field.custom_for, 128) && Array.isArray(field.options) && field.options.length <= 30
    && (field.kind === 'text' ? !field.options.length : field.options.length > 0)
    && field.options.every(option => exact(option, ['value', 'label', 'description'])
      && bounded(option.value, 4096) && bounded(option.label, 4096, true)
      && bounded(option.description, 4096, true))
    && new Set(field.options.map(option => option.value)).size === field.options.length)) return false;
  const names = new Set(value.fields.map(field => field.key));
  return names.size === value.fields.length
    && value.fields.every(field => field.custom_for === null || names.has(field.custom_for));
}

function validApproval(value) {
  return exact(value, ['id', 'tool', 'arguments', 'interact_type', 'interact_config'])
    && opaque(value.id) && opaque(value.tool) && plain(value.arguments)
    && ['confirmation', 'code_diff'].includes(value.interact_type) && plain(value.interact_config);
}

function parseReceipt(entry, identity) {
  const receiptKeys = ['schema', 'chat_id', 'operation_id', 'call_id', 'binding_id',
    'descriptor_digest', 'toolkit_id', 'tool_name', 'arguments_sha256', 'result_sha256', 'status', 'result'];
  if (!exact(entry, ['call_id', 'tool', 'arguments', 'receipt']) || !plain(entry.arguments)
    || !opaque(entry.call_id, 256) || !opaque(entry.tool)) throw invalidReply();
  const receipt = entry.receipt;
  if (!exact(receipt, receiptKeys) || receipt.schema !== 'openbox.tool.receipt.v1'
    || receipt.chat_id !== identity.chat_id || receipt.operation_id !== identity.run_id
    || receipt.call_id !== entry.call_id || receipt.tool_name !== entry.tool
    || !opaque(receipt.binding_id) || !opaque(receipt.descriptor_digest) || !opaque(receipt.toolkit_id)
    || !digest(receipt.arguments_sha256) || !digest(receipt.result_sha256)
    || !['completed', 'failed', 'unknown'].includes(receipt.status)) throw invalidReply();
  const status = receipt.status === 'completed' && receipt.result?.denied === true ? 'denied' : receipt.status;
  return { call_id: entry.call_id, tool: entry.tool, status,
    result: receipt.result, result_sha256: receipt.result_sha256 };
}

function parsePoll(value, identity) {
  if (!exact(value, pollKeys) || !sid(value.thread_id) || !bounded(value.text, replyBytes, true)
    || !['starting', 'running', 'approval', 'question', 'completed', 'failed', 'unknown'].includes(value.state)
    || !nullableOpaque(value.effective_reasoning_effort)
    || (value.no_request_sent !== null && (value.no_request_sent !== true || value.state !== 'failed'))
    || (value.error !== null && !bounded(value.error, 8192, true))
    || !Array.isArray(value.approval_history) || !Array.isArray(value.tool_history)
    || !Array.isArray(value.question_history) || value.receipt !== null) throw invalidReply();
  const { approval, question, state, error } = value;
  if ((state === 'approval') !== (approval !== null) || (state === 'question') !== (question !== null)
    || (approval !== null && !validApproval(approval))
    || (question !== null && !validQuestion(question, value.thread_id))) throw invalidReply();
  const pending = question !== null ? { kind: 'question', id: question.id, revision: question.revision, question }
    : approval !== null ? { kind: 'permission', ...approval } : null;
  const receipts = value.tool_history.map(entry => parseReceipt(entry, identity));
  if (new Set(receipts.map(receipt => receipt.call_id)).size !== receipts.length) throw invalidReply();
  const reason = knownReasons.has(error) ? error
    : state === 'unknown' ? 'OPENBOX_HOST_RUN_UNKNOWN'
    : state === 'failed' ? 'OPENBOX_HOST_RUN_FAILED' : null;
  return freezeJson({ sid: value.thread_id, state, text: value.text, pending, receipts,
    reason, no_request_sent: value.no_request_sent === true });
}

const cancelOutcomes = new Set([
  'cancelled/confirmed/unchanged', 'cancelled/not_applicable/unchanged',
  'cancelled/confirmed/unknown', 'unknown/unconfirmed/unchanged', 'unknown/unconfirmed/unknown',
  'unavailable/not_applicable/unchanged', 'already_terminal/not_applicable/unknown',
  'already_terminal/confirmed/unknown', 'already_terminal/unconfirmed/unknown',
]);

function parseCliBuilderV1Reply(action, raw, identity) {
  checkIdentity(identity, invalidReply);
  const value = snapshot(raw, replyBytes, invalidReply);
  if (action === 'poll') return parsePoll(value, identity);
  if (action === 'start' && exact(value, ['thread_id', 'run_id', 'effective_reasoning_effort'])
    && value.run_id === identity.run_id && sid(value.thread_id) && nullableOpaque(value.effective_reasoning_effort)) {
    return Object.freeze({ sid: value.thread_id, effective_reasoning_effort: value.effective_reasoning_effort });
  }
  if (action === 'respond' && exact(value, ['ok']) && value.ok === true) return value;
  if (action === 'question_respond' && exact(value, ['ok', 'replayed']) && value.ok === true
    && typeof value.replayed === 'boolean') return value;
  if (action === 'cancel' && exact(value, ['schema', 'status', 'cleanup', 'effects'])
    && value.schema === 'openbox.offline.cancel.v1'
    && [value.status, value.cleanup, value.effects].every(field => typeof field === 'string')
    && cancelOutcomes.has([value.status, value.cleanup, value.effects].join('/'))) return value;
  throw invalidReply();
}

module.exports = { prepareCliBuilderV1Request, sendCliBuilderV1Request, parseCliBuilderV1Reply };

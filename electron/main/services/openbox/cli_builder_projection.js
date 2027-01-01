const VIEW_SCHEMA = 'pupu.builder-cli-run-view.v1';
const ERROR_CODE = 'OPENBOX_BUILDER_PROJECTION_INVALID';
const hostStates = ['starting', 'running', 'approval', 'question', 'completed', 'failed', 'cancelled', 'unknown', 'unavailable'];
const ledgerStates = ['reserved', 'dispatched', 'unknown', 'stop_requested', 'completed', 'failed', 'stopped', 'not_dispatched'];
const observationKeys = ['chat_id', 'run_id', 'sid', 'state', 'text', 'pending', 'receipts', 'reason', 'no_request_sent'];
const receiptKeys = ['call_id', 'tool', 'status', 'result', 'result_sha256'];
const fieldKeys = ['key', 'kind', 'title', 'description', 'required', 'options', 'custom_for'];

const closed = (row, keys) => row && typeof row === 'object' && !Array.isArray(row)
  && Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key));
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(value);
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const bounded = (value, limit) => typeof value === 'string' && Buffer.byteLength(value) <= limit;
const opaque = (value, limit) => bounded(value, limit) && value.length > 0 && !/\p{Cc}/u.test(value);
const problem = () => Object.assign(new Error(ERROR_CODE), { code: ERROR_CODE });

function safeField(field) {
  if (!closed(field, fieldKeys) || !bounded(field.key, 128) || !field.key.length
    || !['single', 'multi', 'text'].includes(field.kind) || !bounded(field.title, 4096)
    || !bounded(field.description, 4096) || typeof field.required !== 'boolean'
    || !(field.custom_for === null || (bounded(field.custom_for, 128) && field.custom_for.length > 0))
    || !Array.isArray(field.options) || field.options.length > 30
    || (field.kind === 'text' && field.options.length !== 0)) throw problem();
  const options = field.options.map(option => {
    if (!closed(option, ['value', 'label', 'description']) || !bounded(option.value, 4096)
      || !option.value.length || !bounded(option.label, 4096) || !bounded(option.description, 4096)) throw problem();
    return { value: option.value, label: option.label, description: option.description };
  });
  if (new Set(options.map(option => option.value)).size !== options.length) throw problem();
  return { key: field.key, kind: field.kind, title: field.title, description: field.description,
    required: field.required, options, custom_for: field.custom_for };
}

function pendingView(observation) {
  const { pending, sid, state } = observation;
  if (state === 'approval') {
    if (!closed(pending, ['kind', 'id', 'tool', 'arguments', 'interact_type', 'interact_config'])
      || pending.kind !== 'permission' || !opaque(pending.id, 128) || !opaque(pending.tool, 128)) throw problem();
    // Only presentation metadata leaves this path. A usable approval card
    // still requires a trusted effect preview and a live lease.
    return { kind: 'tool_approval', id: pending.id, tool: pending.tool };
  }
  if (state !== 'question') {
    if (pending !== null) throw problem();
    return null;
  }
  if (!closed(pending, ['kind', 'id', 'revision', 'question']) || pending.kind !== 'question'
    || !id(pending.id) || !id(pending.revision)) throw problem();
  const question = pending.question;
  if (!closed(question, ['schema', 'id', 'revision', 'session_id', 'tool_call_id', 'message', 'fields'])
    || question.schema !== 'openbox.question.v1' || question.id !== pending.id
    || question.revision !== pending.revision || question.session_id !== sid
    || !bounded(question.message, 4096) || !Array.isArray(question.fields)
    || !question.fields.length || question.fields.length > 32) throw problem();
  const fields = question.fields.map(safeField);
  const keys = new Set(fields.map(field => field.key));
  if (keys.size !== fields.length || fields.some(field => field.custom_for !== null && !keys.has(field.custom_for))
    || Buffer.byteLength(JSON.stringify({ message: question.message, fields })) > 65536) throw problem();
  return { kind: 'human_input', id: pending.id, revision: pending.revision, message: question.message, fields };
}

function receiptViews(rows) {
  const seen = new Set();
  return rows.map(row => {
    if (!closed(row, receiptKeys) || !opaque(row.call_id, 256) || seen.has(row.call_id) || !opaque(row.tool, 128)
      || !['completed', 'failed', 'denied', 'unknown'].includes(row.status)
      || !(row.result_sha256 == null || digest(row.result_sha256))) throw problem();
    seen.add(row.call_id);
    return { call_id: row.call_id, tool: row.tool, status: row.status, result_sha256: row.result_sha256 ?? null };
  });
}

function validateObservation(turn, observation) {
  const canLackSid = ['starting', 'unknown', 'unavailable'].includes(observation?.state)
    || (observation?.state === 'cancelled' && ['stopped', 'not_dispatched'].includes(turn.state));
  if (!closed(observation, observationKeys) || observation.chat_id !== turn.chat_id
    || observation.run_id !== turn.run_id || !hostStates.includes(observation.state)
    || !(observation.sid === null || (id(observation.sid) && observation.sid === turn.sid))
    || (observation.sid === null && !canLackSid)
    || !(observation.text === null || bounded(observation.text, 8 * 1024 * 1024))
    || !(observation.reason === null || (typeof observation.reason === 'string' && /^OPENBOX_[A-Z0-9_]{1,70}$/.test(observation.reason)))
    || !(observation.no_request_sent === null || typeof observation.no_request_sent === 'boolean')
    || !Array.isArray(observation.receipts) || observation.receipts.length > 1024) throw problem();
  return { pending: pendingView(observation), receipts: receiptViews(observation.receipts) };
}

// Main may call this only with an owned ledger lookup and an already
// authenticated, reconciled observation. This view grants no dispatch,
// interaction, replay or Stop authority. Do not project raw Host replies.
function projectCliBuilderRun(turn, observation = null) {
  if (!turn || ![turn.run_id, turn.request_id, turn.chat_id].every(id)
    || !['codex', 'claude'].includes(turn.engine) || !digest(turn.revision_digest)
    || !ledgerStates.includes(turn.state) || !(turn.sid === null || id(turn.sid))) throw problem();
  const presentation = observation === null ? null : validateObservation(turn, observation);
  const view = {
    schema: VIEW_SCHEMA,
    run_id: turn.run_id,
    request_id: turn.request_id,
    revision_digest: turn.revision_digest,
    engine: turn.engine,
    status: 'outcome_unknown',
    reason: observation?.reason ?? 'OPENBOX_RUN_UNCONFIRMED',
    action: 'refresh',
    pending: null,
    receipts: presentation?.receipts ?? [],
    progress: null,
    output: null,
    stop_cleanup: null,
  };
  if (turn.process_cleanup) {
    const refusal = turn.process_cleanup.refusal_code;
    return {
      ...view,
      status: refusal ? 'unavailable' : 'outcome_unknown',
      reason: refusal ?? 'OPENBOX_RUN_UNCONFIRMED',
      stop_cleanup: turn.state === 'stop_requested' ? 'unconfirmed' : null,
      runtime_evidence: { identity: refusal ? 'refused' : 'unconfirmed', dispatch: refusal ? 'none' : 'unknown',
        cleanup: 'unconfirmed' },
    };
  }
  if (turn.state === 'completed') {
    const output = observation?.state === 'completed' && observation.text !== null ? { message: observation.text } : null;
    return { ...view, status: 'completed', action: null, reason: null, output };
  }
  if (turn.state === 'failed') {
    const reason = observation?.state === 'failed' ? observation.reason : null;
    return { ...view, status: 'failed', action: null, reason: reason ?? 'OPENBOX_HOST_RUN_FAILED' };
  }
  if (turn.state === 'stopped') {
    return { ...view, status: 'cancelled', action: null, reason: null, stop_cleanup: 'confirmed' };
  }
  if (turn.state === 'not_dispatched') {
    if (observation?.state === 'unavailable') {
      return { ...view, status: 'unavailable', action: 'setup', reason: observation.reason ?? 'OPENBOX_SETUP_REQUIRED', stop_cleanup: 'not_required' };
    }
    return { ...view, status: 'cancelled', action: null, reason: 'OPENBOX_CANCELLED_BEFORE_DISPATCH', stop_cleanup: 'not_required' };
  }
  if (turn.state === 'stop_requested') {
    if (observation?.state === 'unknown') return { ...view, stop_cleanup: 'unconfirmed' };
    return { ...view, status: 'stopping', reason: null, stop_cleanup: 'unconfirmed' };
  }
  if (turn.state === 'reserved') return { ...view, status: 'starting', reason: null, action: 'stop' };
  if (turn.state === 'dispatched' && ['starting', 'running', 'approval', 'question'].includes(observation?.state)) {
    return { ...view, status: presentation.pending ? 'waiting' : observation.state,
      reason: null, action: 'stop', pending: presentation.pending, progress: observation.text };
  }
  return view;
}

module.exports = { projectCliBuilderRun };

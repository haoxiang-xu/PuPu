// Preserve the ordinary Builder envelope. The public ID identifies one exact
// card, not a native question, approval token or a reusable permission.
const { createHash } = require('node:crypto');
const stale = () => Object.assign(new Error('Refresh this run before answering.'), {
  code: 'skeleton_interaction_request_missing', status: 409,
});
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function validResponse(fields, reply) {
  if (!reply || Object.keys(reply).sort().join(',') !== 'action,answers'
    || !['accept', 'decline', 'cancel'].includes(reply.action) || !reply.answers
    || typeof reply.answers !== 'object' || Array.isArray(reply.answers)) return false;
  const names = Object.keys(reply.answers);
  if (reply.action !== 'accept') return names.length === 0;
  if (names.some(name => !fields.some(field => field.key === name))) return false;
  return fields.every(field => {
    if (!Object.hasOwn(reply.answers, field.key)) return !field.required;
    const answer = reply.answers[field.key];
    const offered = item => field.options.some(option => option.value === item);
    if (field.kind === 'text') return typeof answer === 'string' && (!field.required || answer.length > 0);
    if (field.kind === 'single') return offered(answer);
    return Array.isArray(answer) && (!field.required || answer.length > 0)
      && new Set(answer).size === answer.length && answer.every(offered);
  });
}

function createCliBuilderInteractions({ runService, reviewPermission }) {
  function present(key, view) {
    const pending = view.pending;
    if (!pending || view.status !== 'waiting') return null;
    let card;
    if (pending.kind === 'human_input') {
      card = { tool_name: 'Ask user', arguments: {}, interact_type: 'openbox_question',
        interact_config: { message: pending.message, fields: pending.fields } };
    } else if (pending.kind === 'tool_approval') {
      // Do not render or approve a native payload on its own. A trusted
      // broker matches the actual claim, arguments and scope and redacts it.
      const preview = runService.permissionPreview(key, pending.id, reviewPermission);
      if (!preview || typeof preview.description !== 'string' || !preview.description.trim()
        || !preview.arguments || typeof preview.arguments !== 'object' || Array.isArray(preview.arguments)
        || Buffer.byteLength(JSON.stringify(preview)) > 16384) return null;
      card = { tool_name: pending.tool, arguments: preview.arguments, description: preview.description,
        interact_type: preview.diff ? 'code_diff' : 'confirmation', interact_config: preview.diff || {} };
    } else return null;
    const id = fingerprint([key, pending, card]);
    if (pending.kind === 'human_input') card.interact_config.id = id;
    return {
      interaction_id: id, kind: pending.kind, status: 'awaiting_response', payload: {}, subject: {},
      presentation: { trace_frame: null, tool_call: { ...card, confirmation_id: id, call_id: id } },
    };
  }
  function respond(key, request) {
    const view = runService.read(key);
    const shown = present(key, view);
    if (!shown || shown.interaction_id !== request.interaction_id) throw stale();
    const pending = view.pending;
    if (pending.kind === 'human_input') {
      if (!request.approved || !validResponse(pending.fields, request.answer)) throw stale();
      return runService.respond(key, 'question_respond', {
        question_id: pending.id, revision: pending.revision, action: request.answer.action, answers: request.answer.answers,
      });
    }
    if (request.answer !== null) throw stale();
    return runService.respond(key, 'respond', { approval_id: pending.id, decision: request.approved ? 'allow' : 'deny' });
  }
  return { present, respond };
}

// Project only receipt metadata. Never carry unchecked provider result bodies
// or native tool arguments into the Builder trace.
function projectBuilderActivity(sessionId, view) {
  const events = [];
  const append = (type, links, payload) => events.push({
    schema_version: 'v4', session_id: sessionId, run_id: view.run_id, turn_id: view.run_id,
    event_id: view.run_id + ':' + events.length, seq: events.length + 1, type, links, payload,
  });
  if (view.receipts.length) append('session.started', {}, {});
  for (const receipt of view.receipts) {
    const step_id = 'tool:' + receipt.call_id;
    const links = { step_id, tool_call_id: receipt.call_id };
    const tool = { step_id, step_type: 'tool', tool_name: receipt.tool, call_id: receipt.call_id };
    append('step.started', links, tool);
    append('step.completed', links, { ...tool, status: receipt.status,
      result: { status: receipt.status, result_sha256: receipt.result_sha256 } });
  }
  return events;
}

module.exports = { createCliBuilderInteractions, projectBuilderActivity };

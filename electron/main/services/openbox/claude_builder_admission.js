const questionSchema = 'openbox.offline.question-capabilities.v1';

function questionUnavailable() {
  return Object.assign(new Error('Claude Code questions are unavailable on the selected Host.'), {
    code: 'OPENBOX_QUESTION_UNAVAILABLE',
    status: 409,
  });
}

// Main supplies one verified, process-bound connection. Both methods must
// use that connection without selecting or reconnecting to another Host.
// readQuestionCapabilities reads the existing authenticated v1 endpoint.
async function startClaudeBuilderTurn({ selectVerifiedHost, payload }) {
  const selected = await selectVerifiedHost('claude');
  if (selected?.engine !== 'claude' || typeof selected.readQuestionCapabilities !== 'function'
    || typeof selected.request !== 'function') throw questionUnavailable();
  const readQuestionCapabilities = selected.readQuestionCapabilities.bind(selected);
  const request = selected.request.bind(selected);
  let capability;
  try { capability = await readQuestionCapabilities(); }
  catch (_) { throw questionUnavailable(); }
  if (!capability || typeof capability !== 'object' || Array.isArray(capability)
    || Object.keys(capability).length !== 2 || !Object.hasOwn(capability, 'schema')
    || !Object.hasOwn(capability, 'supported') || capability.schema !== questionSchema
    || capability.supported !== true) throw questionUnavailable();

  return request('start', payload);
}

module.exports = { startClaudeBuilderTurn };

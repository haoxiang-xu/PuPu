const { createCliBuilderInteractions, projectBuilderActivity } = require('./cli_builder_interactions');
const { checkBuilderTestCommand, checkBuilderTestReply } = require('../unchain/builder_tests');

const allowed = new Set(['open', 'read', 'start', 'cancel', 'respond']);
const legacyStartOptions = ['fallback_model', 'memory_agent_config', 'use_default_workspace'];
const closedStates = new Set(['completed', 'failed', 'stopped', 'not_dispatched']);
const refuse = (code, message) => Object.assign(new Error(message), { code, status: 409 });
const unavailable = () => refuse('builder_cli_harness_unavailable', 'Set up a compatible CLI runtime to run this Agent.');

function projectTurn(turn, view, editToken, key, interactions, message) {
  const pending = interactions.present(key, view);
  const status = view.status === 'unavailable' ? 'failed'
    : view.status === 'stopping' ? 'running' : view.status;
  const error = view.status === 'waiting' && !pending
    ? ['builder_cli_review_unavailable', 'Tool review is unavailable. Stop this run to continue.']
    : view.stop_cleanup === 'unconfirmed'
    ? ['builder_cli_cleanup_unconfirmed', 'Stop cleanup could not be confirmed. Refresh this run to check its status.']
    : view.status === 'unavailable' ? ['builder_cli_harness_unavailable', 'A compatible CLI runtime is required.'] : null;
  return {
    id: turn.run_id, request_id: turn.request_id, edit_token: editToken,
    definition_digest: turn.revision_digest, inputs: message ? { message } : {}, status,
    output: view.output, error: error ? { code: error[0], path: [], message: error[1] } : null,
    pending, graphs: [], events: projectBuilderActivity(key.session_id, view), trace_complete: true,
  };
}

// All authority comes from the Main-owned selectors. The renderer supplies its
// usual Test Run command, never the native IDs, engine, policy, or tool binding.
function createCliBuilderTestEntry({ ledger, runService, resolveSession, prepareStart, reviewPermission }) {
  const interactions = createCliBuilderInteractions({ runService, reviewPermission });
  // Display cache only. The durable run ledger deliberately has no plaintext inputs.
  const messages = new Map();
  return async payload => {
    const request = checkBuilderTestCommand(payload);
    if (!allowed.has(request.op) || (request.kind && request.kind !== 'agent')
      || legacyStartOptions.some(key => Object.hasOwn(request, key))) {
      throw refuse('builder_test_command_refused', 'This CLI Test Run command is unavailable.');
    }
    const resolved = await resolveSession(request);
    const session = resolved?.session;
    if (!session || session.resource_id !== request.resource_id ||
        (request.session_id && session.session_id !== request.session_id) ||
        typeof resolved.editToken !== 'string' || !resolved.editToken ||
        !/^[0-9a-f]{64}$/.test(resolved.revisionDigest)) throw unavailable();

    if (request.op === 'open') ledger.openSession(session);
    const held = ledger.listRuns(session);
    if (!held) throw unavailable();
    const keyFor = run_id => ({ ...session, chat_id: held.chat_id, run_id });

    let latest = null;
    if (request.op === 'start') {
      if (request.expected_edit_token !== resolved.editToken) {
        throw refuse('test_save_required', 'Reopen the saved Agent before running it.');
      }
      const prepared = await prepareStart(request, session);
      try {
        if (prepared?.turn?.revision_digest !== resolved.revisionDigest) throw unavailable();
        const started = runService.start(session, {
          ...prepared.turn, request_id: request.request_id,
        }, prepared.input, prepared.runId);
        messages.set(started.key.run_id, request.inputs.message);
        if (messages.size > 128) messages.delete(messages.keys().next().value);
        latest = await started.settled;
      } catch (error) {
        if (error.message !== 'OPENBOX_BUILDER_RUN_CONFLICT') throw error;
        throw refuse('builder_cli_run_conflict', 'Refresh the recorded run before starting another turn.');
      } finally {
        await prepared?.releaseUnused?.();
      }
    } else if (request.op === 'respond') {
      if (held.turns.at(-1)?.run_id !== request.run_id) throw unavailable();
      latest = await interactions.respond(keyFor(request.run_id), request);
    } else if (request.op === 'cancel') {
      if (!held.turns.some(turn => turn.run_id === request.run_id)) throw unavailable();
      latest = await runService.stop(keyFor(request.run_id));
    } else {
      const last = held.turns.at(-1);
      if (last && !closedStates.has(last.state)) latest = await runService.poll(keyFor(last.run_id));
    }

    const current = ledger.listRuns(session);
    const runs = current.turns.slice(-100).map(turn => projectTurn(turn,
      latest?.run_id === turn.run_id ? latest : runService.read(keyFor(turn.run_id)),
      turn.revision_digest === resolved.revisionDigest ? resolved.editToken : '', keyFor(turn.run_id), interactions, messages.get(turn.run_id)));
    return checkBuilderTestReply({
      schema: 'pupu.builder-test.v1',
      session: { id: session.session_id, resource_id: session.resource_id, kind: 'agent' },
      runs,
    }, request);
  };
}

module.exports = { createCliBuilderTestEntry };

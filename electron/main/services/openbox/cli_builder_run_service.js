const { createHash } = require('node:crypto');
const { startClaudeBuilderTurn } = require('./claude_builder_admission');
const { projectCliBuilderRun } = require('./cli_builder_projection');
const { createRuntimeObservationRequest, parseRuntimeObservation } = require('./cli_builder_runtime_observation');
const { prepareCliBuilderV1Request, sendCliBuilderV1Request, parseCliBuilderV1Reply } = require('./cli_builder_v1_wire');

const closed = new Set(['completed', 'failed', 'stopped', 'not_dispatched']);
const actionable = new Set(['question', 'approval', 'running', 'starting']);
const unavailable = 'OPENBOX_BUILDER_HOST_UNAVAILABLE';
const inconclusive = 'OPENBOX_BUILDER_OUTCOME_UNKNOWN';
const refuse = code => Object.assign(new Error(code), { code });
const originalIds = ({ chat_id, run_id }) => ({ chat_id, run_id });
const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);

// Main-private composition. Only trusted admission code can supply the lease.
// Query and Stop selection must resolve an existing, authenticated read/control
// connection. It must never launch an engine or resubmit an uncertain Start.
function createCliBuilderRunService({ ledger, selectVerifiedHost }) {
  const entries = new Map();
  function entryFor(run) {
    const prior = entries.get(run.run_id);
    const entry = prior || { lease: null, observed: null, decisionKeys: new Set(), ticket: 0, stop: null, ackSid: null, admitting: false };
    if (prior) entries.delete(run.run_id);
    entries.set(run.run_id, entry);
    // This cache holds views and current in-process interaction authority.
    // Eviction fences decisions; it cannot grant a new prompt or lose the ledger.
    if (entries.size > 128) entries.delete(entries.keys().next().value);
    return entry;
  }

  function original(key) {
    const run = ledger.queryRun(key);
    if (!run) throw refuse('OPENBOX_BUILDER_RUN_UNAVAILABLE');
    return run;
  }

  function view(run, entry) {
    const observation = entry.observed || (entry.admitting && run.state === 'dispatched'
      ? { ...originalIds(run), state: 'starting', sid: null, text: null, pending: null, receipts: [],
        reason: null, no_request_sent: null } : null);
    // Authoritative same-run readback can display live progress after an ACK
    // loss. The durable Unknown state still prevents opening another turn.
    const visible = run.state === 'unknown' && observation && actionable.has(observation.state)
      ? { ...run, state: 'dispatched' } : run;
    return projectCliBuilderRun(visible, observation);
  }

  function note(key, entry, state, reason) {
    const run = original(key);
    entry.observed = { ...originalIds(key), sid: run.sid, state, text: null, pending: null,
      receipts: entry.observed?.receipts || [], reason, no_request_sent: null };
    return view(run, entry);
  }

  function uncertain(key, entry, reason = inconclusive) {
    const run = original(key);
    // An inconclusive read during the original Start must not orphan the
    // verified process-bound lease before its acknowledgement can arrive.
    if (!entry.admitting) entry.lease = null;
    if (closed.has(run.state)) return view(run, entry);
    if (run.state !== 'stop_requested') ledger.reconcileMissing(key, 'unconfirmed');
    return note(key, entry, 'unknown', reason);
  }

  async function select(key, run, purpose) {
    const lease = await selectVerifiedHost({ ...run, session_id: key.session_id, resource_id: key.resource_id,
      actor_digest: key.actor_digest }, purpose);
    if (lease?.engine !== run.engine || typeof lease.request !== 'function'
      || typeof lease.readRuntime !== 'function' || typeof lease.matchesRuntime !== 'function') throw refuse(unavailable);
    return lease;
  }

  async function wire(lease, key, prepared) {
    const reply = await sendCliBuilderV1Request(lease, key.engine, prepared);
    return parseCliBuilderV1Reply(prepared.action, reply, originalIds(key));
  }

  async function readIdentity(lease, key) {
    const ids = originalIds(key);
    const raw = await lease.readRuntime(createRuntimeObservationRequest(ids));
    return parseRuntimeObservation(raw, { ...ids, engine: key.engine });
  }

  function matchesRuntime(lease, identity, run) {
    const expectedMode = run.engine === 'codex' ? 'read-only' : 'default';
    return identity.status === 'verified' && identity.effective?.mode === expectedMode
      && identity.capabilities.pupu_tools_multiturn === true && identity.capabilities.pupu_tools_cancel === 1
      && (run.engine !== 'claude' || identity.capabilities.question === true)
      && lease.matchesRuntime(identity, run) === true;
  }

  function stillCurrent(key, entry, ticket) {
    return entries.get(key.run_id) === entry && entry.ticket === ticket;
  }

  async function reconcile(key, entry, stopProvedTerminal = false) {
    const run = original(key);
    const ticket = ++entry.ticket;
    if (!run.dispatch_fenced) {
      if (run.state === 'reserved' && !entry.admitting) ledger.recordOutcome(key, 'not_dispatched');
      return view(original(key), entry);
    }
    try {
      const lease = entry.lease || await select(key, run, 'query');
      const prepared = prepareCliBuilderV1Request('poll', originalIds(key));
      const [identity, poll] = await Promise.allSettled([readIdentity(lease, key), wire(lease, key, prepared)]);
      if (!stillCurrent(key, entry, ticket)) return view(original(key), entry);
      const evidence = identity.status === 'fulfilled' ? identity.value : null;
      const current = evidence?.process
        ? ledger.recordUnconfirmedCleanup(key, evidence.identity?.code ?? null) : original(key);
      if (current.process_cleanup || (current.state === 'stop_requested' && !stopProvedTerminal && !entry.stop)) {
        // Poll and H4 can observe progress but cannot clear a pending cleanup.
        return note(key, entry, 'unknown', null);
      }
      if (evidence?.record !== 'found') return uncertain(key, entry);
      if (!closed.has(current.state) && !current.sid && evidence.dispatch.status === 'none'
        && evidence.identity.status === 'refused') {
        ledger.recordOutcome(key, 'not_dispatched');
        entry.lease = null;
        return note(key, entry, 'unavailable', evidence.identity.code);
      }
      if (!matchesRuntime(lease, evidence.identity, current)
        || poll.status !== 'fulfilled') return uncertain(key, entry);
      const snapshot = poll.value;
      const hasLiveLease = entry.lease === lease && !closed.has(current.state);
      if (evidence.dispatch.status !== 'observed') {
        if (!closed.has(current.state) && !current.sid && evidence.dispatch.status === 'none'
          && snapshot.state === 'failed' && snapshot.no_request_sent === true) {
          ledger.recordOutcome(key, 'not_dispatched');
          entry.lease = null;
          return note(key, entry, 'unavailable', unavailable);
        }
        if (!hasLiveLease || !actionable.has(snapshot.state)) return uncertain(key, entry);
        if (evidence.dispatch.status === 'none') return note(key, entry, 'starting', null);
        // The Host records 'observed' after the final native prompt response.
        // While it waits for a question or approval, live v1 readback on the
        // original lease can show that interaction. No terminal settlement
        // and no reattached decision use this exception.
      }
      if (!snapshot.sid || (entry.ackSid && entry.ackSid !== snapshot.sid)
        || (current.sid && current.sid !== snapshot.sid)) return uncertain(key, entry);
      if (closed.has(current.state) && snapshot.state !== current.state) return view(current, entry);
      if (current.state === 'stop_requested') {
        if (!stopProvedTerminal) return view(current, entry);
        if (!['completed', 'failed'].includes(snapshot.state)) return note(key, entry, 'unknown', null);
      }
      const pending = snapshot.pending;
      const canAnswer = entry.lease === lease && current.state !== 'stop_requested' && !closed.has(current.state)
        && pending && !entry.decisionKeys.has(pending.id);
      const observation = { ...originalIds(key), ...snapshot, pending: canAnswer ? pending : null };
      if (!canAnswer && pending) observation.state = 'running';
      const terminalState = ['completed', 'failed'].includes(snapshot.state) ? snapshot.state : null;
      // Prove the projected reply before changing the durable outcome.
      projectCliBuilderRun({ ...current, sid: snapshot.sid, state: terminalState || current.state }, observation);
      ledger.recordAdmission(key, snapshot.sid);
      // Only a fresh, verified lease may attach the Main-owned tool worker.
      // Never attach on a read after process replacement or after Stop.
      if (!closed.has(current.state) && current.state !== 'stop_requested' && lease.onVerifiedRun
        && (terminalState || (hasLiveLease && actionable.has(snapshot.state)))) {
        let ready = false;
        try { ready = await lease.onVerifiedRun(current, terminalState); }
        catch (_) { /* A failed worker handshake cannot qualify a terminal poll. */ }
        if (!stillCurrent(key, entry, ticket)) return view(original(key), entry);
        if (ready !== true) {
          ledger.recordUnconfirmedCleanup(key, null);
          return uncertain(key, entry);
        }
      }
      if (terminalState) ledger.recordOutcome(key, terminalState);
      entry.observed = observation;
      if (snapshot.state === 'unknown') return uncertain(key, entry, snapshot.reason || inconclusive);
      return view(original(key), entry);
    } catch (_) {
      return stillCurrent(key, entry, ticket) ? uncertain(key, entry) : view(original(key), entry);
    }
  }

  async function dispatch(key, entry, prepared) {
    let run = original(key);
    try {
      const lease = await select(key, run, 'start');
      if (typeof lease.allowsBuilderStart !== 'function' || await lease.allowsBuilderStart(run, prepared.body) !== true) {
        throw refuse(unavailable);
      }
      const send = async () => {
        if (original(key).state !== 'reserved') throw refuse('OPENBOX_CANCELLED_BEFORE_DISPATCH');
        ledger.markDispatched(key);
        entry.lease = lease;
        return wire(lease, key, prepared);
      };
      const ack = key.engine === 'claude'
        ? await startClaudeBuilderTurn({
          selectVerifiedHost: () => ({
            engine: lease.engine, request: send, readQuestionCapabilities: lease.readQuestionCapabilities?.bind(lease),
          }),
          payload: prepared.body,
        })
        : await send();
      entry.ackSid = ack.sid;
    } catch (error) {
      run = original(key);
      if (run.state === 'reserved') {
        ledger.recordOutcome(key, 'not_dispatched');
        return note(key, entry, 'unavailable',
          error.code === 'OPENBOX_QUESTION_UNAVAILABLE' ? error.code : unavailable);
      }
      // Request failure can be ACK loss. Only the original IDs are queried.
      if (!run.dispatch_fenced) return view(run, entry);
    } finally { entry.admitting = false; }
    return reconcile(key, entry);
  }

  function start(session, turn, input, runId) {
    const { chat_id } = ledger.openSession(session);
    const validated = prepareCliBuilderV1Request('start', { chat_id, run_id: '0'.repeat(32) }, input);
    const { chat_id: _chat, run_id: _run, ...fields } = validated.body;
    if (fields.tool_binding?.schema !== 'openbox.tools.binding.v2'
      || fields.tool_binding.scope_digest !== turn.scope_digest) throw refuse('OPENBOX_BUILDER_SCOPE_MISMATCH');
    const intent_digest = createHash('sha256').update(canonical(fields)).digest('hex');
    const reservation = ledger.reserveTurn(session, { ...turn, intent_digest }, runId);
    const key = Object.freeze({ ...session, chat_id, run_id: reservation.run_id });
    const run = original(key);
    const entry = entryFor(run);
    const prepared = prepareCliBuilderV1Request('start', originalIds(key), fields);
    if (reservation.fresh) entry.admitting = true;
    const settled = reservation.fresh ? dispatch(key, entry, prepared) : reconcile(key, entry);
    return { key, settled };
  }

  async function poll(key) {
    const requested = Object.freeze({ ...key });
    return reconcile(requested, entryFor(original(requested)));
  }

  async function respond(key, action, input) {
    key = Object.freeze({ ...key });
    const run = original(key);
    const entry = entryFor(run);
    const pending = entry.observed?.pending;
    const allowed = pending && ((action === 'respond' && pending.kind === 'permission' && input?.approval_id === pending.id)
      || (action === 'question_respond' && pending.kind === 'question' && input?.question_id === pending.id
        && input.revision === pending.revision));
    if (!allowed || !entry.lease || closed.has(run.state) || run.state === 'stop_requested'
      || entry.decisionKeys.has(pending.id)) throw refuse('OPENBOX_BUILDER_INTERACTION_STALE');
    const prepared = prepareCliBuilderV1Request(action, originalIds(key), input);
    entry.decisionKeys.add(pending.id);
    const ticket = ++entry.ticket;
    entry.observed = { ...entry.observed, state: 'running', pending: null };
    try { await wire(entry.lease, key, prepared); }
    catch (_) {
      if (stillCurrent(key, entry, ticket)) uncertain(key, entry);
    }
    return reconcile(key, entry);
  }

  async function cancel(key, run, entry) {
    try {
      const lease = entry.lease || await select(key, run, 'stop');
      if (!entry.lease) {
        const evidence = await readIdentity(lease, key);
        if (evidence.process) {
          ledger.recordUnconfirmedCleanup(key, evidence.identity?.code ?? null);
          return note(key, entry, 'unknown', null);
        }
        if (evidence.record !== 'found' || !matchesRuntime(lease, evidence.identity, run)) return uncertain(key, entry);
      }
      if (closed.has(original(key).state)) return view(original(key), entry);
      const result = await wire(lease, key, prepareCliBuilderV1Request('cancel', originalIds(key)));
      const latest = original(key);
      if (closed.has(latest.state)) return view(latest, entry);
      entry.ticket++;
      if (result.status === 'cancelled' && !latest.sid && result.effects === 'unchanged'
        && ['confirmed', 'not_applicable'].includes(result.cleanup)) {
        ledger.recordOutcome(key, 'not_dispatched', result.cleanup === 'confirmed');
        entry.lease = null;
        entry.observed = null;
        return view(original(key), entry);
      }
      if (result.status === 'cancelled' && result.cleanup === 'confirmed' && result.effects === 'unchanged') {
        ledger.recordOutcome(key, 'stopped', true);
        entry.lease = null;
        return note(key, entry, 'cancelled', null);
      }
      if (result.status === 'already_terminal' && result.cleanup !== 'unconfirmed') return reconcile(key, entry, true);
      return uncertain(key, entry);
    } catch (_) {
      return uncertain(key, entry);
    }
  }

  async function stop(key) {
    key = Object.freeze({ ...key });
    const entry = entryFor(original(key));
    const run = ledger.requestStop(key);
    if (closed.has(run.state)) return view(run, entry);
    if (entry.stop) return entry.stop;
    entry.ticket++;
    if (entry.observed?.pending) entry.observed = { ...entry.observed, pending: null, state: 'running' };
    entry.stop = cancel(key, run, entry);
    try { return await entry.stop; }
    finally { entry.stop = null; }
  }

  function permissionPreview(key, id, review) {
    if (typeof review !== 'function') return null;
    const run = original(key);
    const entry = entries.get(run.run_id);
    const pending = entry?.observed?.pending;
    if (!entry?.lease || pending?.kind !== 'permission' || pending.id !== id || entry.decisionKeys.has(id)
      || closed.has(run.state) || run.state === 'stop_requested' || run.process_cleanup) return null;
    return review(key, pending, run);
  }

  return { start, poll, respond, stop, permissionPreview, read: key => {
    const run = original(key);
    return view(run, entryFor(run));
  } };
}

module.exports = { createCliBuilderRunService };

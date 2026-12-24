import {
  GOOSE_DEV_TERMINAL,
  gooseDevCancel,
  gooseDevPoll,
  gooseDevRespond,
  gooseDevStartBuilderRun,
} from "../../../../../SERVICEs/goose_dev_api";
import { can_preflight, can_save } from "../skeleton_resource_session";

/* PuPu#522 S4 — the Goose dev run of one saved Agent, kept OUTSIDE the panel.
 *
 * The Run panel is a view: closing it (Run toggled off, another node
 * selected, Escape) must not drop the run Main and the Host still hold. So the
 * run's identity, its last snapshot, the polling and the author's
 * "I checked" acknowledgement live here, one controller per Agent, and a
 * reopened panel shows the same run with its approval and Stop.
 *
 *   - Polling only reads. A failed read is retried a bounded number of times
 *     with backoff; after that the panel offers Refresh (one more read). A
 *     retry never starts a run.
 *   - Every read or command reply is applied only while it still belongs to
 *     the current run (run ID and generation). A late reply for an earlier run
 *     cannot replace the view or the polling of a newer one.
 *   - A start whose reply was lost (Main answers goose_dev_start_unconfirmed
 *     with the run's ID) is kept and read by that ID; Run stays off until the
 *     read settles it. */

export const POLL_MS = 600;
export const RETRY_LIMIT = 5;
const RETRY_MAX_MS = 5000;

const newRequestId = () => `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const defaultApi = {
  start: gooseDevStartBuilderRun,
  poll: gooseDevPoll,
  respond: gooseDevRespond,
  cancel: gooseDevCancel,
};

const terminal = (run) => Boolean(run) && GOOSE_DEV_TERMINAL.includes(run.status);

export const createGooseDevRunController = (api = defaultApi, timers = { set: setTimeout, clear: clearTimeout }) => {
  let state = {
    runId: null, // the run Main owns for this Agent (set even before its first snapshot)
    run: null, // its last snapshot
    error: null,
    busy: false,
    unknownAcknowledged: null, // run ID the author confirmed they checked
    failures: 0, // consecutive failed reads
    stalled: false, // reads stopped after RETRY_LIMIT failures: offer Refresh
  };
  let generation = 0;
  let timer = null;
  // Within one run, a reply is applied only if no later-sent request's reply
  // was applied already (an older snapshot must not overwrite a newer one).
  let sent = 0;
  let appliedSeq = 0;
  const listeners = new Set();

  const set = (patch) => {
    state = { ...state, ...patch };
    listeners.forEach((fn) => fn());
  };
  const stopTimer = () => {
    if (timer !== null) timers.clear(timer);
    timer = null;
  };
  const current = (gen, runId) => gen === generation && runId === state.runId;

  // A reply for the current run: show it, and keep reading while it is live.
  const apply = (gen, runId, run, seq) => {
    if (!current(gen, runId)) return false;
    if (seq < appliedSeq) return false;
    appliedSeq = seq;
    set({ run, error: null, failures: 0, stalled: false });
    if (terminal(run)) stopTimer();
    else schedule(gen, runId, POLL_MS);
    return true;
  };

  const fail = (gen, runId, error, { retry }) => {
    if (!current(gen, runId)) return;
    const failures = state.failures + 1;
    if (retry && failures < RETRY_LIMIT) {
      set({ error, failures });
      schedule(gen, runId, Math.min(POLL_MS * 2 ** failures, RETRY_MAX_MS));
    } else {
      stopTimer();
      set({ error, failures, stalled: true });
    }
  };

  const read = async (gen, runId) => {
    const seq = ++sent;
    try {
      const run = await api.poll(runId);
      apply(gen, runId, run, seq);
    } catch (error) {
      fail(gen, runId, error, { retry: true });
    }
  };

  function schedule(gen, runId, delay) {
    if (!current(gen, runId)) return;
    stopTimer();
    timer = timers.set(() => {
      timer = null;
      read(gen, runId);
    }, delay);
  }

  const live = () => Boolean(state.runId) && !terminal(state.run);

  // A run is bound to the editing sitting whose Run button was pressed (the
  // Agent's resource ID and the Builder's open_id). `current()` reads the
  // editor's session as it is NOW, synchronously (the editor updates it
  // before React renders, so the clicked view may already be stale):
  //   - before saving: the sitting on screen must still be the clicked one,
  //     and it is the current session (not the rendered one) that decides
  //     whether a save is needed;
  //   - after saving, right before sending: the save must answer for that
  //     sitting, with nothing typed since (same version, saved, not dirty),
  //     and the editor must still hold exactly that saved state. Otherwise
  //     the start is dropped: nothing is sent with another sitting's ID, a
  //     stale token, or a draft the author has since changed.
  // A run already started keeps its own ID and is read back as before.
  // (Without `current`, as in a bare controller: the clicked session before
  // saving and the save's answer after it.)
  const start = async ({ session, onSave, text, current = null, isOpen = () => true }) => {
    if (live() || state.busy) return;
    stopTimer();
    generation += 1;
    const gen = generation;
    set({ runId: null, run: null, error: null, busy: true, failures: 0, stalled: false });
    const seq = ++sent;
    const agentId = session?.document?.id || null;
    const openId = session && session.open_id !== undefined ? session.open_id : null;
    const sameSitting = (s) => Boolean(s && s.document && s.document.id)
      && (agentId === null || s.document.id === agentId)
      && (openId === null || s.open_id === openId)
      && isOpen(s.document.id, openId);
    const changed = (message, code) => Object.assign(new Error(message), { code });
    try {
      const before = current ? current() : session;
      if (!sameSitting(before)) {
        throw changed("Another Agent is open now; the run was not started", "goose_dev_target_changed");
      }
      // The Builder's own rules: nothing is written while a save, a legacy
      // pool conversion or a conflict is in progress (they move the stored
      // version without changing what this check sees otherwise).
      const builderSession = current !== null && before.status !== undefined;
      const busy = builderSession && (before.saving || before.converting || before.conflict
        || (before.dirty ? !can_save(before) : !can_preflight(before)));
      if (busy) {
        throw changed("The Agent is being saved or converted; run again when it is done", "goose_dev_draft_changed");
      }
      let target = before;
      if (target.dirty || !target.edit_token) target = await onSave();
      if (gen !== generation) return;
      if (!target || target.dirty || !target.edit_token || !target.document?.id) {
        throw Object.assign(new Error("Save the Agent first"), { code: "goose_dev_unsaved" });
      }
      if (!sameSitting(target)) {
        throw changed("Another Agent was opened while this one saved; the run was not started", "goose_dev_target_changed");
      }
      const now = current ? current() : target;
      if (!sameSitting(now)) {
        throw changed("Another Agent was opened while this one saved; the run was not started", "goose_dev_target_changed");
      }
      if (now.dirty || now.edit_token !== target.edit_token
        || (target.version !== undefined && now.version !== target.version)
        || (builderSession && !can_preflight(now))) {
        throw changed("The Agent changed after it was saved; save and run again", "goose_dev_draft_changed");
      }
      const first = await api.start({
        resource_id: target.document.id,
        expected_edit_token: target.edit_token,
        request_id: newRequestId(),
        inputs: { text },
      });
      if (gen !== generation) return;
      set({ runId: first.run_id, busy: false });
      apply(gen, first.run_id, first, seq);
    } catch (error) {
      if (gen !== generation) return;
      if (error && error.runId) {
        // Main owns a run whose start was not confirmed: read it, never resend.
        set({ runId: error.runId, run: null, error, busy: false });
        schedule(gen, error.runId, POLL_MS);
      } else {
        set({ error, busy: false });
      }
    }
  };

  // Answer and Stop act on the run they were pressed for; their replies are
  // fenced like reads.
  const command = async (send) => {
    const gen = generation;
    const runId = state.runId;
    if (!runId) return;
    const seq = ++sent;
    try {
      const run = await send(runId);
      apply(gen, runId, run, seq);
    } catch (error) {
      fail(gen, runId, error, { retry: false });
      if (current(gen, runId) && live()) {
        // The command's outcome is unknown; keep reading the run.
        set({ stalled: false, failures: 0 });
        schedule(gen, runId, POLL_MS);
      }
    }
  };

  const answer = (decision) => {
    const pending = state.run && state.run.pending;
    if (!pending) return Promise.resolve();
    return command((runId) => api.respond(runId, pending.interaction_id, decision));
  };
  const stop = () => command((runId) => api.cancel(runId));

  /** One read of the current run (the panel's Refresh). Never starts a run. */
  const refresh = () => {
    if (!state.runId) return Promise.resolve();
    stopTimer();
    set({ failures: 0, stalled: false });
    return read(generation, state.runId);
  };

  const acknowledgeUnknown = () => {
    if (state.run && state.run.status === "outcome_unknown") set({ unknownAcknowledged: state.run.run_id });
  };

  return {
    getState: () => state,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    live,
    start,
    answer,
    stop,
    refresh,
    acknowledgeUnknown,
    dispose: () => {
      generation += 1;
      stopTimer();
      listeners.clear();
    },
  };
};

// One controller per saved Agent for the life of this window.
const controllers = new Map();

export const gooseDevRunController = (resourceId, api) => {
  if (!controllers.has(resourceId)) controllers.set(resourceId, createGooseDevRunController(api));
  return controllers.get(resourceId);
};

/** Tests only. */
export const resetGooseDevRunControllers = () => {
  controllers.forEach((c) => c.dispose());
  controllers.clear();
};

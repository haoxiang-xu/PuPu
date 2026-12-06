import { useCallback, useEffect, useRef, useState } from "react";
import {
  GOOSE_DEV_TERMINAL,
  gooseDevCancel,
  gooseDevPoll,
  gooseDevRespond,
  gooseDevStartBuilderRun,
  gooseDevAvailable,
  gooseDevStatus,
} from "../../../../../SERVICEs/goose_dev_api";

const POLL_MS = 600;
const newRequestId = () =>
  `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/* One Goose dev run of the saved Agent at a time. Status comes from Main; the
 * run is read by polling Main, which reads the OpenBox Host. Poll never
 * dispatches anything; Stop is the only stop request. */
export default function useGooseDevRun({ session, onSave, deps = {} }) {
  const api = {
    status: deps.status || gooseDevStatus,
    start: deps.start || gooseDevStartBuilderRun,
    poll: deps.poll || gooseDevPoll,
    respond: deps.respond || gooseDevRespond,
    cancel: deps.cancel || gooseDevCancel,
  };
  const apiRef = useRef(api);
  apiRef.current = api;
  const [devStatus, setDevStatus] = useState({ enabled: false });
  const [run, setRun] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    // No bridge (web build, tests): stay off without asking anyone.
    if (deps.status || gooseDevAvailable()) {
      apiRef.current.status().then((s) => mounted.current && setDevStatus(s));
    }
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
    // Read once on mount: the dev switch only changes with a PuPu restart.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const schedule = useCallback((runId) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      try {
        const next = await apiRef.current.poll(runId);
        if (!mounted.current) return;
        setRun(next);
        if (!GOOSE_DEV_TERMINAL.includes(next.status)) schedule(runId);
      } catch (e) {
        if (mounted.current) setError(e);
      }
    }, POLL_MS);
  }, []);

  const start = useCallback(async (text) => {
    setError(null);
    setBusy(true);
    try {
      let target = session;
      if (!target || target.dirty || !target.edit_token) target = await onSave();
      if (!target || target.dirty || !target.edit_token || !target.document?.id) {
        throw Object.assign(new Error("Save the Agent first"), { code: "goose_dev_unsaved" });
      }
      const first = await apiRef.current.start({
        resource_id: target.document.id,
        expected_edit_token: target.edit_token,
        request_id: newRequestId(),
        inputs: { text },
      });
      if (!mounted.current) return;
      setRun(first);
      if (!GOOSE_DEV_TERMINAL.includes(first.status)) schedule(first.run_id);
    } catch (e) {
      if (mounted.current) setError(e);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [session, onSave, schedule]);

  const answer = useCallback(async (decision) => {
    if (!run || !run.pending) return;
    setError(null);
    try {
      const next = await apiRef.current.respond(run.run_id, run.pending.interaction_id, decision);
      if (!mounted.current) return;
      setRun(next);
      if (!GOOSE_DEV_TERMINAL.includes(next.status)) schedule(next.run_id);
    } catch (e) {
      if (mounted.current) setError(e);
    }
  }, [run, schedule]);

  const stop = useCallback(async () => {
    if (!run) return;
    try {
      const next = await apiRef.current.cancel(run.run_id);
      if (!mounted.current) return;
      setRun(next);
      if (!GOOSE_DEV_TERMINAL.includes(next.status)) schedule(next.run_id);
    } catch (e) {
      if (mounted.current) setError(e);
    }
  }, [run, schedule]);

  const live = Boolean(run) && !GOOSE_DEV_TERMINAL.includes(run.status);
  return { devStatus, run, error, busy, live, start, answer, stop };
}

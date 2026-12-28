import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { gooseDevAvailable, gooseDevStatus } from "../../../../../SERVICEs/goose_dev_api";
import { createGooseDevRunController, gooseDevRunController } from "./goose_dev_run_controller";

/* The Run panel's view of the Goose dev run of this saved Agent. The run
 * itself (identity, last snapshot, polling, the "I checked" acknowledgement)
 * lives in a controller outside the panel, so hiding and reopening the panel
 * shows the same run with its approval and Stop. Status comes from Main. */
export default function useGooseDevRun({ session, onSave, currentSession, deps = {} }) {
  const resourceId = session?.document?.id || null;
  // Tests inject the Main calls: they get a controller of their own.
  const injected = Boolean(deps.start || deps.poll || deps.respond || deps.cancel);
  const controller = useMemo(() => {
    const api = { start: deps.start, poll: deps.poll, respond: deps.respond, cancel: deps.cancel };
    if (deps.controller) return deps.controller;
    if (injected) return createGooseDevRunController(api);
    return resourceId ? gooseDevRunController(resourceId) : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resourceId, injected, deps.controller]);

  const subscribe = useCallback((fn) => (controller ? controller.subscribe(fn) : () => {}), [controller]);
  const snapshot = useCallback(() => (controller ? controller.getState() : EMPTY), [controller]);
  const state = useSyncExternalStore(subscribe, snapshot);

  const [devStatus, setDevStatus] = useState({ enabled: false });
  useEffect(() => {
    let mounted = true;
    const status = deps.status || gooseDevStatus;
    // No bridge (web build, tests): stay off without asking anyone.
    if (deps.status || gooseDevAvailable()) status().then((s) => mounted && setDevStatus(s));
    return () => {
      mounted = false; // the run and its polling stay with the controller
    };
    // Read once on mount: the dev switch only changes with a PuPu restart.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The Agent open in the editor now (not when Run was pressed): a start
  // whose save finishes after the author opened another Agent is dropped.
  const openRef = useRef(null);
  openRef.current = { id: resourceId, openId: session && session.open_id !== undefined ? session.open_id : null };
  const isOpen = useCallback(
    (id, openId) => mountedRef.current && openRef.current.id === id && (openId === null || openRef.current.openId === openId),
    [],
  );
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // The editor's session as it is now (it moves before this view renders);
  // without the editor's getter, the latest rendered one.
  const renderedRef = useRef(session);
  renderedRef.current = session;
  const current = useCallback(
    () => (mountedRef.current ? (currentSession ? currentSession() : renderedRef.current) : null),
    [currentSession],
  );
  const start = useCallback(
    (text) => controller && controller.start({ session, onSave, text, current, isOpen }),
    [controller, session, onSave, current, isOpen],
  );
  const answer = useCallback((decision) => controller && controller.answer(decision), [controller]);
  const stop = useCallback(() => controller && controller.stop(), [controller]);
  const refresh = useCallback(() => controller && controller.refresh(), [controller]);
  const acknowledgeUnknown = useCallback(() => controller && controller.acknowledgeUnknown(), [controller]);

  return {
    devStatus,
    run: state.run,
    runId: state.runId,
    error: state.error,
    busy: state.busy,
    stalled: state.stalled,
    unknownAcknowledged: state.unknownAcknowledged,
    live: Boolean(controller) && controller.live(),
    start,
    answer,
    stop,
    refresh,
    acknowledgeUnknown,
  };
}

const EMPTY = Object.freeze({ runId: null, run: null, error: null, busy: false, stalled: false, unknownAcknowledged: null });

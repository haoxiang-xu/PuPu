import React, { useState } from "react";
import useGooseDevRun from "./use_goose_dev_run";
import { Region, hairline, note, primaryButtonStyle, problem as problemStyle, text as textColor } from "../detail_panel/panel_style";

/* Goose dev mode (PuPu#522 S4): run the saved Agent on Goose through the
 * OpenBox dev Host. Rendered only when Main reports the dev switch on and the
 * resource is an Agent; otherwise this component draws nothing at all.
 *
 * It shows, top to bottom: the dev label, the task box and Run, the run's
 * status (or the Host's refusal code), a pending tool approval with Approve /
 * Deny, the output, and Stop while the run is live. */

/* The OpenBox dev run returns exactly `{message}` (frozen run format), so the
 * Host refuses any other End mapping before dispatch (`unsupported_node`).
 * Say so up front instead of letting the author find out from a refusal. */
export function end_returns_message(document) {
  const nodes = Array.isArray(document?.nodes) ? document.nodes : [];
  const ends = nodes.filter((n) => n?.type === "end");
  const outs = ends.length === 1 ? ends[0]?.config?.execution?.outputs : null;
  return Array.isArray(outs) && outs.length === 1 && outs[0]?.name === "message" &&
    outs[0]?.source?.kind === "input" && Array.isArray(outs[0]?.source?.path) && outs[0].source.path.length === 1;
}

const button = (isDark, disabled) => ({
  ...primaryButtonStyle(isDark),
  opacity: disabled ? 0.5 : 1,
  cursor: disabled ? "default" : "pointer",
  border: "none",
});

export default function GooseDevRunPanel({ session, onSave, currentSession, isDark, deps }) {
  const {
    devStatus, run, runId, error, busy, live, stalled, unknownAcknowledged,
    start, answer, stop, refresh, acknowledgeUnknown,
  } = useGooseDevRun({ session, onSave, currentSession, deps });
  const [text, setText] = useState("");
  // After an unknown outcome the author confirms they checked before the next
  // run (the Host has already stopped that Goose process). The confirmation is
  // kept with the run, so closing the panel does not reset it.
  if (!devStatus.enabled || session?.document?.kind !== "agent") return null;
  const pending = run && run.pending;
  const endOk = end_returns_message(session.document);
  const unknownPending = run && run.status === "outcome_unknown" && unknownAcknowledged !== run.run_id;
  const recovered = (run && run.host_recovered_unknown) || devStatus.recovered_unknown || [];
  const blocked = busy || live || !text.trim() || !endOk || unknownPending;
  return (
    <Region isDark={isDark} testid="goose-dev-run-panel" style={{ marginTop: 8 }}>
      <div style={{ ...note(isDark), fontWeight: 600 }}>Run on Goose (dev)</div>
      <div style={note(isDark)}>
        Dev experiment only: the saved Agent runs on the pinned Goose through the OpenBox dev Host,
        offline, with the dev workspace and tools.
      </div>
      {!endOk && (
        <div data-testid="goose-dev-end-hint" style={{ ...problemStyle(isDark), marginTop: 6 }}>
          Goose dev runs need an End with one output named message, taken from the Agent's reply.
        </div>
      )}
      <textarea
        data-testid="goose-dev-task"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Task for the Agent"
        rows={3}
        style={{ width: "100%", boxSizing: "border-box", marginTop: 6, color: textColor(isDark), background: "transparent", border: `1px solid ${hairline(isDark)}`, borderRadius: 6, padding: 6 }}
      />
      <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
        <button data-testid="goose-dev-run" type="button" disabled={blocked} style={button(isDark, blocked)} onClick={() => start(text)}>
          Run on Goose
        </button>
        {live && (
          <button data-testid="goose-dev-stop" type="button" style={button(isDark, false)} onClick={stop}>
            Stop
          </button>
        )}
      </div>
      {error && <div data-testid="goose-dev-error" style={{ ...problemStyle(isDark), marginTop: 6 }}>{error.code}: {error.message}</div>}
      {runId && !run && (
        <div data-testid="goose-dev-start-unconfirmed" style={{ ...note(isDark), marginTop: 6 }}>
          The Host may have started this run ({runId}); it is being read. Run stays off, for every Agent, until the Host
          reports it or the Host stops. If it never shows up, quit and reopen PuPu to clear it.
        </div>
      )}
      {runId && (stalled || (error && live)) && (
        <div style={{ marginTop: 6 }}>
          <button data-testid="goose-dev-refresh" type="button" style={button(isDark, false)} onClick={refresh}>
            Refresh run
          </button>
          {stalled && <span style={{ ...note(isDark), marginLeft: 6 }}>Reading stopped after repeated failures.</span>}
        </div>
      )}
      {run && (
        <div data-testid="goose-dev-status" style={{ ...note(isDark), marginTop: 6 }}>
          Status: {run.status}
          {run.refusal ? ` — ${run.refusal.code}` : ""}
        </div>
      )}
      {run && run.refusal && run.refusal.detail && (
        <div data-testid="goose-dev-refusal-detail" style={{ ...problemStyle(isDark), marginTop: 4, whiteSpace: "pre-wrap" }}>
          {run.refusal.detail}
        </div>
      )}
      {unknownPending && (
        <div data-testid="goose-dev-unknown" style={{ ...problemStyle(isDark), marginTop: 6 }}>
          {run.host_lost ? (
            <>
              {run.host_lost.message}
              {run.host_lost.detail && (
                <div data-testid="goose-dev-host-lost-detail" style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>{run.host_lost.detail}</div>
              )}
            </>
          ) : (
            <>
              The result of this run is unknown: Goose did not answer, so it may or may not have
              finished, and a tool may or may not have taken effect.{" "}
              {run.goose && run.goose.process_state === "exited" ? (
                <span data-testid="goose-dev-unknown-exited">That Goose process was stopped.</span>
              ) : (
                <span data-testid="goose-dev-unknown-unconfirmed">
                  PuPu could not confirm that the Goose process stopped; it may still be running.
                </span>
              )}{" "}
              Check the dev workspace before running again.
            </>
          )}
          <div style={{ marginTop: 4 }}>
            <button data-testid="goose-dev-unknown-ack" type="button" style={button(isDark, false)} onClick={acknowledgeUnknown}>
              I checked, allow a new run
            </button>
          </div>
        </div>
      )}
      {recovered.length > 0 && (
        <div data-testid="goose-dev-recovered-unknown" style={{ ...problemStyle(isDark), marginTop: 6 }}>
          The previous OpenBox Host stopped with {recovered.length} tool call{recovered.length === 1 ? "" : "s"} whose
          outcome is unknown ({recovered.join(", ")}). Check the dev workspace.
        </div>
      )}
      {pending && (
        <div data-testid="goose-dev-approval" style={{ marginTop: 6, padding: 6, border: `1px solid ${hairline(isDark)}`, borderRadius: 6 }}>
          <div style={note(isDark)}>Approve {pending.tool} ({pending.environment_id})?</div>
          <pre style={{ ...note(isDark), whiteSpace: "pre-wrap", margin: "4px 0" }}>{JSON.stringify(pending.arguments, null, 2)}</pre>
          <div style={{ display: "flex", gap: 6 }}>
            <button data-testid="goose-dev-approve" type="button" style={button(isDark, false)} onClick={() => answer("approve")}>Approve</button>
            <button data-testid="goose-dev-deny" type="button" style={button(isDark, false)} onClick={() => answer("deny")}>Deny</button>
          </div>
        </div>
      )}
      {run && run.output && (
        <div data-testid="goose-dev-output" style={{ marginTop: 6, color: textColor(isDark), whiteSpace: "pre-wrap", fontSize: 12.5 }}>
          {run.output.message}
        </div>
      )}
      {run && run.invocations.length > 0 && (
        <div data-testid="goose-dev-invocations" style={{ ...note(isDark), marginTop: 6 }}>
          {run.invocations.map((inv) => (
            <div key={inv.invocation_id}>
              {inv.tool}: {inv.outcome ? inv.outcome.status : inv.approval ? inv.approval.decision : "running"}
            </div>
          ))}
        </div>
      )}
    </Region>
  );
}

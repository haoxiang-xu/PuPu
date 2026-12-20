// Goose dev mode (PuPu#522 S4) — what the renderer may see of diagnostics.
//
// Host refusals, Host exit reasons and run snapshots can carry absolute
// paths (the profile lives under the home directory, so they name the
// account) and, in principle, any text a process printed. Before a value
// crosses IPC, every string in it is redacted: the secrets Main holds (the
// provider key from dev.json, the Host's dev-API token) become
// "[redacted]", the home directory becomes "~", and control characters
// other than newline and tab are dropped. The raw text stays in the Host
// log on disk, which only the user reads.

const MIN_SECRET = 8;
const RUN_SCHEMA = "openbox.goose_dev.run.v1";
const RUN_KEEP = ["schema", "profile_id", "session_id", "run_id", "request_id", "attempt_id", "status", "projection_sha256"];
const PENDING_KEEP = ["kind", "interaction_id", "invocation_id", "arguments_sha256", "expires_at"];
const INVOCATION_KEEP = ["schema", "invocation_id", "arguments_sha256", "policy", "late"];
const APPROVAL_KEEP = ["approval_id", "arguments_sha256", "decision"];
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

const createRedactor = ({ homeDir = "", secrets = () => [] } = {}) => {
  const text = (value) => {
    let out = String(value).replace(CONTROL, "");
    for (const secret of secrets()) {
      if (typeof secret === "string" && secret.length >= MIN_SECRET) out = out.split(secret).join("[redacted]");
    }
    if (typeof homeDir === "string" && homeDir.length > 1) {
      const home = homeDir.replace(/[\\/]+$/, "");
      out = out.split(home).join("~");
    }
    return out;
  };
  // Every string is display text and is redacted, nested ones included
  // (approval arguments, messages, output, refusal and Host-loss detail).
  const all = (value) => {
    if (typeof value === "string") return text(value);
    if (Array.isArray(value)) return value.map(all);
    if (value !== null && typeof value === "object") {
      const out = {};
      for (const [k, v] of Object.entries(value)) out[k] = all(v);
      return out;
    }
    return value;
  };
  // A run snapshot (already checked by validate.checkRun) keeps exactly the
  // protocol fields the renderer passes back to Main or branches on, at
  // their checked paths; nothing else is exempt.
  const deep = (value) => {
    const out = all(value);
    if (value !== null && typeof value === "object" && !Array.isArray(value) && value.schema === RUN_SCHEMA) {
      for (const key of RUN_KEEP) if (Object.prototype.hasOwnProperty.call(value, key)) out[key] = value[key];
      if (value.pending && typeof value.pending === "object") {
        for (const key of PENDING_KEEP) out.pending[key] = value.pending[key];
      }
      if (Array.isArray(value.invocations)) {
        value.invocations.forEach((inv, i) => {
          if (!inv || typeof inv !== "object") return;
          for (const key of INVOCATION_KEEP) if (key in inv) out.invocations[i][key] = inv[key];
          if (inv.approval && typeof inv.approval === "object") {
            for (const key of APPROVAL_KEEP) out.invocations[i].approval[key] = inv.approval[key];
          }
          if (inv.outcome && typeof inv.outcome === "object") {
            for (const key of ["status", "result_sha256"]) out.invocations[i].outcome[key] = inv.outcome[key];
          }
        });
      }
      if (value.refusal && typeof value.refusal === "object") out.refusal.code = value.refusal.code;
      if (value.goose && typeof value.goose === "object") out.goose.process_state = value.goose.process_state;
      if (value.host_lost && typeof value.host_lost === "object") out.host_lost.code = value.host_lost.code;
    }
    return out;
  };
  return { text, deep };
};

module.exports = { createRedactor };

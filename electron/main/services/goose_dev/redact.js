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
const RUN_KEEP = ["schema", "profile_id", "session_id", "run_id", "request_id", "attempt_id", "status", "projection_sha256"];
const PENDING_KEEP = ["kind", "interaction_id", "invocation_id", "arguments_sha256"];
const INVOCATION_KEEP = ["schema", "invocation_id", "arguments_sha256", "policy", "late"];
const APPROVAL_KEEP = ["approval_id", "arguments_sha256", "decision"];
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// `folders()` lists [path, label] pairs: each path (a configured folder and
// its real-path aliases) is shown as its label wherever it appears as a
// whole path component, before the home directory is shortened. Longest
// first, so an alias inside another path is not cut in half.
const createRedactor = ({ homeDir = "", secrets = () => [], folders = () => [] } = {}) => {
  const text = (value) => {
    let out = String(value).replace(CONTROL, "");
    for (const secret of secrets()) {
      if (typeof secret === "string" && secret.length >= MIN_SECRET) out = out.split(secret).join("[redacted]");
    }
    const pairs = folders()
      .filter((p) => Array.isArray(p) && typeof p[0] === "string" && p[0].length > 1)
      .map(([from, label]) => [from.replace(/[\\/]+$/, ""), label])
      .sort((a, b) => b[0].length - a[0].length);
    for (const [from, label] of pairs) {
      out = out.replace(new RegExp(`${escape(from)}(?=$|[\\\\/\\s"'),;:\\]])`, "g"), label);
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
      // Keys of free objects (approval arguments, capabilities) are data too.
      for (const [k, v] of Object.entries(value)) out[text(k)] = all(v);
      return out;
    }
    return value;
  };
  // A run snapshot (already checked by validate.checkRun) keeps exactly the
  // protocol fields the renderer passes back to Main or branches on, at
  // their checked paths; nothing else is exempt.
  // `isCheckedRun(value)` says the value is a run snapshot Main itself
  // validated (validate.checkRun) or built from one; a value merely
  // claiming the run schema is treated as free data.
  const deep = (value, isCheckedRun = () => false) => {
    const out = all(value);
    if (value !== null && typeof value === "object" && !Array.isArray(value) && isCheckedRun(value)) {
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

/**
 * How a log file is named to the renderer: under the home directory as
 * "~/...", anywhere else only by its file name in the profile folder (a full
 * path outside the home directory can name other volumes or accounts).
 */
const logLabel = (file, homeDir = "") => {
  const home = typeof homeDir === "string" ? homeDir.replace(/[\\/]+$/, "") : "";
  if (home.length > 1 && typeof file === "string" && (file.startsWith(`${home}/`) || file.startsWith(`${home}\\`))) {
    return `~${file.slice(home.length)}`;
  }
  const name = typeof file === "string" ? file.split(/[\\/]/).pop() : "host.stderr.log";
  return `${name} in the Goose dev profile folder`;
};

/** Display length limit, applied only to text that was already redacted. */
const DISPLAY_LIMIT = 2000;
const limit = (redacted, max = DISPLAY_LIMIT) => (redacted.length > max ? `${redacted.slice(0, max - 1)}…` : redacted);

module.exports = { DISPLAY_LIMIT, createRedactor, limit, logLabel };

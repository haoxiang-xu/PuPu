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
const IDENTITY = /(^|_)id$|_sha256$|digest$|^schema$/;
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
  // Identifiers and digests are passed back to Main (poll, answer, Stop),
  // so they cross unchanged; they are formats Main checks, never free text.
  const deep = (value, key = "") => {
    if (typeof value === "string") return IDENTITY.test(key) ? value : text(value);
    if (Array.isArray(value)) return value.map((v) => deep(v, key));
    if (value !== null && typeof value === "object") {
      const out = {};
      for (const [k, v] of Object.entries(value)) out[k] = deep(v, k);
      return out;
    }
    return value;
  };
  return { text, deep };
};

module.exports = { createRedactor };

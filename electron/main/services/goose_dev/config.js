// Goose dev mode (PuPu#522 S4) — the explicit dev switch.
//
// Dev mode is OFF unless BOTH hold:
//   * PuPu was launched with PUPU_GOOSE_DEV=1, and
//   * the dev config file ~/.pupu/goose-dev/dev.json exists and is valid.
// Nothing in the renderer can turn it on: the renderer only reads the
// resulting {enabled} state through Main. When it is off, Main starts no
// OpenBox Host, makes no /v1/dev/goose/* request, adds no toolkit and the
// Builder shows no dev panel.
//
// The config names only local, already-installed artifacts (OpenBox Host and
// Goose binaries with their SHA-256, pinned worker environments) and the
// loopback fixture provider. It carries no real provider credential: the dev
// experiment is offline (D3 is not authorized).

const { readPrivateFile } = require("./private_files");
const os = require("os");
const path = require("path");

const CONFIG_SCHEMA = "pupu.goose_dev.dev_config.v1";
const ENV_SWITCH = "PUPU_GOOSE_DEV";
const DEV_PROFILE_ID = "pupu-goose-dev";

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const closed = (v, keys, optional = []) =>
  isRecord(v) &&
  Object.keys(v).every((k) => keys.includes(k) || optional.includes(k)) &&
  keys.every((k) => Object.prototype.hasOwnProperty.call(v, k));
const absPath = (v) => typeof v === "string" && v.length > 0 && v.length < 4096 && path.isAbsolute(v);
const sha256 = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const name = (v) => typeof v === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(v);
const posInt = (v) => Number.isSafeInteger(v) && v > 0;
const LOOPBACK = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/;

const defaultConfigPath = (homeDir = os.homedir()) =>
  path.join(homeDir, ".pupu", "goose-dev", "dev.json");

/** Validate a parsed dev config. Returns {ok:true, config} or {ok:false, reason}. */
const checkDevConfig = (value) => {
  const bad = (reason) => ({ ok: false, reason });
  if (
    !closed(value, [
      "schema",
      "host_binary",
      "host_binary_sha256",
      "goose_binary",
      "profile_root",
      "workspace_root",
      "environments",
      "policy",
      "provider",
      "max_tokens",
      "context_limit",
    ], ["approval_ttl_ms", "cancel_grace_ms"])
  ) return bad("dev config fields");
  if (value.schema !== CONFIG_SCHEMA) return bad("dev config schema");
  for (const k of ["host_binary", "goose_binary", "profile_root", "workspace_root"]) {
    if (!absPath(value[k])) return bad(`${k} must be an absolute path`);
  }
  if (!sha256(value.host_binary_sha256)) return bad("host_binary_sha256");
  const ws = path.resolve(value.workspace_root);
  const profile = path.resolve(value.profile_root);
  if (ws === profile || ws.startsWith(profile + path.sep) || profile.startsWith(ws + path.sep)) {
    return bad("workspace_root and profile_root overlap");
  }
  if (
    !Array.isArray(value.environments) ||
    value.environments.length === 0 ||
    value.environments.length > 8 ||
    value.environments.some((e) => !closed(e, ["record", "dir"]) || !absPath(e.record) || !absPath(e.dir))
  ) return bad("environments");
  const p = value.policy;
  if (
    !closed(p, ["revision", "needs_approval"], ["deny"]) ||
    !name(p.revision) ||
    !Array.isArray(p.needs_approval) ||
    p.needs_approval.some((t) => !name(t)) ||
    (p.deny !== undefined && (!Array.isArray(p.deny) || p.deny.some((t) => !name(t))))
  ) return bad("policy");
  const pr = value.provider;
  if (
    !closed(pr, ["name", "model", "host", "api_key"], ["base_path"]) ||
    !name(pr.name) ||
    typeof pr.model !== "string" ||
    !pr.model ||
    !LOOPBACK.test(pr.host) ||
    Number(LOOPBACK.exec(pr.host)[1]) > 65535 ||
    typeof pr.api_key !== "string" ||
    (pr.base_path !== undefined && (typeof pr.base_path !== "string" || !/^[A-Za-z0-9._/-]{1,128}$/.test(pr.base_path) || pr.base_path.includes("..") || pr.base_path.startsWith("/")))
  ) return bad("provider must be a loopback fixture provider (http://127.0.0.1:<port>)");
  if (!posInt(value.max_tokens) || !posInt(value.context_limit) || value.max_tokens >= value.context_limit) {
    return bad("max_tokens/context_limit");
  }
  for (const k of ["approval_ttl_ms", "cancel_grace_ms"]) {
    if (value[k] !== undefined && !posInt(value[k])) return bad(k);
  }
  return { ok: true, config: value };
};

/**
 * Read the dev switch. Never throws; any problem leaves dev mode off with a
 * reason that names no secret.
 */
const readDevSwitch = ({ env = process.env, homeDir = os.homedir(), readConfig = (file) => readPrivateFile(file), platform = process.platform } = {}) => {
  if (env[ENV_SWITCH] !== "1") return { enabled: false, reason: "switch_off" };
  // The OpenBox Host's dev entry (--dev-goose) exists on Unix only. On
  // Windows the experiment is refused before dev.json is read or anything is
  // written; PuPu's ordinary features are not affected.
  if (platform === "win32") return { enabled: false, reason: "unsupported_platform" };
  const file = defaultConfigPath(homeDir);
  let parsed;
  try {
    // It holds the provider key: read only from a regular file of this
    // user, 0600 or tighter, checked on the descriptor it is read from.
    const read = readConfig(file);
    if (read.problem) return { enabled: false, reason: read.problem };
    parsed = JSON.parse(read.text);
  } catch (error) {
    return { enabled: false, reason: error && error.code === "ENOENT" ? "config_missing" : "config_unreadable" };
  }
  const checked = checkDevConfig(parsed);
  if (!checked.ok) return { enabled: false, reason: `config_invalid: ${checked.reason}` };
  return { enabled: true, config: checked.config, configPath: file };
};

/** The `--dev-goose` config the Host reads (its DevConfig, deny_unknown_fields). */
const hostConfigFor = (config) => ({
  profile_id: DEV_PROFILE_ID,
  profile_root: path.join(config.profile_root, "host"),
  goose_binary: config.goose_binary,
  workspace_root: config.workspace_root,
  environments: config.environments.map((e) => ({ record: e.record, dir: e.dir })),
  policy_revision: config.policy.revision,
  needs_approval: [...config.policy.needs_approval],
  deny: [...(config.policy.deny || [])],
  approval_ttl_ms: config.approval_ttl_ms || 120000,
  cancel_grace_ms: config.cancel_grace_ms || 3000,
  provider: {
    name: config.provider.name,
    model: config.provider.model,
    host: config.provider.host,
    ...(config.provider.base_path ? { base_path: config.provider.base_path } : {}),
    api_key: config.provider.api_key,
  },
  max_tokens: config.max_tokens,
  context_limit: config.context_limit,
});

module.exports = {
  CONFIG_SCHEMA,
  DEV_PROFILE_ID,
  ENV_SWITCH,
  checkDevConfig,
  defaultConfigPath,
  hostConfigFor,
  readDevSwitch,
};

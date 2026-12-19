// Strict validators for the frozen OpenBox dev Host API (openbox.goose_dev.*.v1,
// PuPu#522 S0 schemas, vendored in ./schemas with provenance). Every object is
// CLOSED: unknown or missing keys fail. A reply that fails validation is never
// shown or acted on; Main reports `goose_dev_protocol_error` instead.

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const SHA = /^[a-f0-9]{64}$/;
const ENV_REV = /^sha256:[a-f0-9]{64}$/;

const RUN_STATUS = ["starting", "running", "waiting", "completed", "failed", "cancelled", "refused", "outcome_unknown"];
const TERMINAL = ["completed", "failed", "cancelled", "refused", "outcome_unknown"];
const PROCESS_STATE = ["not_started", "running", "exited", "unknown"];
const REFUSAL_CODES = [
  "dev_profile_required", "goose_unavailable", "goose_digest_mismatch", "environment_changed",
  "unsupported_node", "multiple_agent_nodes", "subagent_pool_unsupported", "hooks_pool_unsupported",
  "tool_unavailable", "context_required", "attachments_unsupported", "provider_not_allowlisted",
  "engine_binding_missing", "engine_binding_stale", "budget_unverifiable", "budget_not_preservable",
  "kernel_not_upgraded", "goose_command_prefix", "developer_absent", "extensions_equal_gateway",
  "tools_all_gateway", "config_matches_generated", "mode_is_approve", "provider_allowlisted",
  "no_system_config", "no_custom_providers", "no_plugins", "no_skills", "no_slash_commands",
  "budget_effective", "permission_store_empty", "real_provider_not_authorized", "run_busy",
  "template_syntax_unsupported",
];
const OUTCOME = ["completed", "failed", "denied", "cancelled", "unknown"];
const POLICY = ["allow", "needs_approval", "deny"];
const APPROVAL_DECISION = ["pending", "approved", "denied", "expired", "cancelled"];
const CALLER_KIND = ["goose_gateway", "direct", "flow", "listener"];
const ERROR_CODE = ["invalid_arguments", "denied", "unavailable", "timeout", "cancelled", "host_service_failed", "internal"];

const fail = (where) => {
  throw Object.assign(new Error(`Invalid Goose dev Host reply (${where})`), { code: "goose_dev_protocol_error" });
};
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const closed = (v, keys) =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(v, k));
const str = (v) => typeof v === "string";
const nullOr = (v, check) => v === null || check(v);
const nonNegInt = (v) => Number.isSafeInteger(v) && v >= 0;

const checkCapabilities = (v) => {
  if (!closed(v, ["schema", "contract", "dev_profile_id", "goose", "host", "environments", "matrix", "real_provider", "refusal_codes"]) ||
    v.schema !== "openbox.goose_dev.capabilities.v1" || v.contract !== "goose-dev-v1" || !ID.test(v.dev_profile_id)) fail("capabilities");
  if (!closed(v.goose, ["version", "commit", "binary_sha256", "verified"]) || v.goose.version !== "1.61.1" ||
    v.goose.commit !== "66a0e6ce7c1cbe7da735779adcbf2035144f2906" || !SHA.test(v.goose.binary_sha256) ||
    typeof v.goose.verified !== "boolean") fail("capabilities.goose");
  if (!closed(v.host, ["version", "commit", "binary_sha256"]) || !str(v.host.version) || !str(v.host.commit) ||
    !SHA.test(v.host.binary_sha256)) fail("capabilities.host");
  if (!Array.isArray(v.environments) || v.environments.some((e) =>
    !closed(e, ["environment_id", "revision"]) || !str(e.environment_id) || !ENV_REV.test(e.revision))) fail("capabilities.environments");
  if (!closed(v.matrix, ["chat", "builder_single_agent"]) || typeof v.matrix.chat !== "boolean" ||
    typeof v.matrix.builder_single_agent !== "boolean") fail("capabilities.matrix");
  if (v.real_provider !== false) fail("capabilities.real_provider");
  if (!Array.isArray(v.refusal_codes) || v.refusal_codes.some((c) => !REFUSAL_CODES.includes(c))) fail("capabilities.refusal_codes");
  return v;
};

const checkError = (e) => closed(e, ["code", "message"]) && ERROR_CODE.includes(e.code) && str(e.message);

const checkInvocation = (r) => {
  if (!closed(r, ["schema", "invocation_id", "caller", "binding_id", "binding_generation", "binding_rev", "env_rev",
    "policy_rev", "tool", "environment_id", "arguments_sha256", "goose_call_id", "policy", "approval", "dispatch",
    "outcome", "late", "admitted_at"]) || r.schema !== "openbox.invocation.v1" || !ID.test(r.invocation_id) ||
    !closed(r.caller, ["kind", "id"]) || !CALLER_KIND.includes(r.caller.kind) || !str(r.caller.id) || !str(r.binding_id) ||
    !(Number.isSafeInteger(r.binding_generation) && r.binding_generation >= 1) || !str(r.binding_rev) || !ENV_REV.test(r.env_rev) || !str(r.policy_rev) ||
    !str(r.tool) || !str(r.environment_id) || !SHA.test(r.arguments_sha256) || !str(r.goose_call_id) ||
    !POLICY.includes(r.policy) || typeof r.late !== "boolean" || !str(r.admitted_at)) fail("invocation");
  if (!nullOr(r.approval, (a) => closed(a, ["approval_id", "arguments_sha256", "requested_at", "expires_at", "decision", "decided_at"]) &&
    ID.test(a.approval_id) && SHA.test(a.arguments_sha256) && str(a.requested_at) && str(a.expires_at) &&
    APPROVAL_DECISION.includes(a.decision) && nullOr(a.decided_at, str))) fail("invocation.approval");
  if (!nullOr(r.dispatch, (d) => closed(d, ["intent_written_at", "sent"]) && str(d.intent_written_at) && typeof d.sent === "boolean")) fail("invocation.dispatch");
  if (!nullOr(r.outcome, (o) => closed(o, ["status", "error", "result_sha256", "recorded_at"]) && OUTCOME.includes(o.status) &&
    nullOr(o.error, checkError) && nullOr(o.result_sha256, (s) => SHA.test(s)) && str(o.recorded_at))) fail("invocation.outcome");
  return r;
};

/** A dev run snapshot. `expect` pins the identity the caller asked about. */
const checkRun = (v, expect = {}) => {
  if (!closed(v, ["schema", "profile_id", "session_id", "run_id", "request_id", "attempt_id", "status", "refusal",
    "pending", "invocations", "messages", "goose", "projection_sha256", "output"]) || v.schema !== "openbox.goose_dev.run.v1") fail("run");
  for (const k of ["profile_id", "session_id", "run_id", "request_id", "attempt_id"]) if (!ID.test(v[k])) fail(`run.${k}`);
  for (const [k, want] of Object.entries(expect)) if (want !== undefined && v[k] !== want) fail(`run.${k} identity`);
  if (!RUN_STATUS.includes(v.status)) fail("run.status");
  if (!nullOr(v.refusal, (r) => closed(r, ["code", "detail"]) && REFUSAL_CODES.includes(r.code) && str(r.detail))) fail("run.refusal");
  if ((v.status === "refused") !== (v.refusal !== null)) fail("run.refusal/status");
  if (!nullOr(v.pending, (p) => closed(p, ["kind", "interaction_id", "invocation_id", "tool", "environment_id", "arguments",
    "arguments_sha256", "expires_at"]) && p.kind === "tool_approval" && ID.test(p.interaction_id) && ID.test(p.invocation_id) &&
    str(p.tool) && str(p.environment_id) && isRecord(p.arguments) && SHA.test(p.arguments_sha256) && str(p.expires_at))) fail("run.pending");
  if (v.pending !== null && v.status !== "waiting") fail("run.pending/status");
  if (!Array.isArray(v.invocations)) fail("run.invocations");
  v.invocations.forEach(checkInvocation);
  if (!Array.isArray(v.messages) || v.messages.some((m) => !closed(m, ["role", "text"]) || !["user", "assistant"].includes(m.role) || !str(m.text))) fail("run.messages");
  const g = v.goose;
  if (!closed(g, ["session_id", "pid", "process_group", "process_state"]) || !nullOr(g.session_id, str) ||
    !nullOr(g.pid, nonNegInt) || !nullOr(g.process_group, nonNegInt) || !PROCESS_STATE.includes(g.process_state)) fail("run.goose");
  if (!nullOr(v.projection_sha256, (s) => SHA.test(s))) fail("run.projection_sha256");
  if (!nullOr(v.output, (o) => closed(o, ["message"]) && str(o.message))) fail("run.output");
  if (v.output !== null && v.status !== "completed") fail("run.output/status");
  return v;
};

const checkBootstrap = (v) => {
  if (!closed(v, ["schema", "host_pid", "generation", "endpoint", "token", "workers", "refusals", "previous_children", "recovered_unknown"]) ||
    v.schema !== "openbox.goose_dev.bootstrap.v1" || !nonNegInt(v.host_pid) || !nonNegInt(v.generation) ||
    !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(v.endpoint) || !str(v.token) || v.token.length < 16 ||
    !Array.isArray(v.workers) || !Array.isArray(v.refusals) || !Array.isArray(v.previous_children) ||
    !Array.isArray(v.recovered_unknown)) fail("bootstrap");
  return v;
};

module.exports = {
  REFUSAL_CODES,
  RUN_STATUS,
  TERMINAL,
  checkBootstrap,
  checkCapabilities,
  checkInvocation,
  checkRun,
};

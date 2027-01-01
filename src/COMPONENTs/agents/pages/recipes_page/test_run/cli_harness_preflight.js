import { agentProblem } from "../agents_i18n";

const SCHEMA = "pupu.builder-cli-harness.v1";
const HOST_CONTRACT = "openbox.offline.capabilities.v1";
const PLATFORM = "darwin-arm64";
const REQUIRED = ["schema", "engine", "platform", "host_contract"];
const OPTIONAL = ["credential_ref", "workspace_ref"];
const MODEL_OPTIONAL = ["model_id", "reasoning_effort"];
const LABELS = new Map([["codex", "Codex"], ["claude", "Claude Code CLI"]]);
const LOGICAL_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (value, key) => record(value) && Object.prototype.hasOwnProperty.call(value, key);

function validRequirement(value) {
  const modelChoice = value?.schema === "pupu.builder-cli-harness.v2";
  return record(value)
    && REQUIRED.every(key => own(value, key))
    && Object.keys(value).every(key => REQUIRED.includes(key) || OPTIONAL.includes(key) || (modelChoice && MODEL_OPTIONAL.includes(key)))
    && [SCHEMA, "pupu.builder-cli-harness.v2"].includes(value.schema)
    && LABELS.has(value.engine)
    && value.platform === PLATFORM
    && value.host_contract === HOST_CONTRACT
    && (!modelChoice || (typeof value.model_id === 'string' && value.model_id.length > 0
      && MODEL_OPTIONAL.every(key => !own(value, key) || (typeof value[key] === 'string' && value[key].length > 0
        && !value[key].includes('\0') && !/[\uD800-\uDFFF]/u.test(value[key]) && new TextEncoder().encode(value[key]).length <= 256))))
    && OPTIONAL.every(key => !own(value, key)
      || (typeof value[key] === "string" && LOGICAL_REFERENCE.test(value[key])));
}

export { validRequirement as validBuilderCliHarnessRequirement };

export const BUILDER_CLI_ENGINES = Object.freeze(Object.fromEntries(LABELS));

export function createBuilderCliHarnessRequirement(engine) {
  return LABELS.has(engine)
    ? { schema: SCHEMA, engine, platform: PLATFORM, host_contract: HOST_CONTRACT }
    : null;
}

/* The requirement is held beside the closed Unchain graph. A pending removal
   still fences a legacy run until the editor saves the new authored revision. */
export function builderCliHarnessProblem(session, admitted = false) {
  const hasRequirement = own(session, "cli_harness");
  const misplaced = own(session?.document, "cli_harness");
  if (!hasRequirement && !misplaced) return null;
  const requirement = session?.cli_harness;
  if (!misplaced && session?.document?.kind === "agent" && requirement === null && session.dirty) {
    return agentProblem("agents.test_run.problem.cli_harness_save_default", undefined,
      { code: "builder_cli_harness_unavailable", status: 409 });
  }
  if (misplaced || session?.document?.kind !== "agent" || !validRequirement(requirement)) {
    return agentProblem("agents.test_run.problem.cli_harness_invalid", undefined,
      { code: "builder_cli_harness_invalid", status: 409 });
  }
  if (admitted && !session.dirty && session.edit_token) return null;
  return agentProblem("agents.test_run.problem.cli_harness_unavailable",
    { engine: LABELS.get(requirement.engine) }, { code: "builder_cli_harness_unavailable", status: 409 });
}

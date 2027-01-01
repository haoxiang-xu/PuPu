// Draft source contract: OpenBox f38d1fee, OfflineRuntime and runtime_answer.
// H4 is evidence about the original run. Its reply cannot admit a new run,
// authorize effects, or establish that the current Host may resume the run.
const REQUEST_SCHEMA = 'openbox.offline.runtime-request.v1';
const REPLY_SCHEMA = 'openbox.offline.runtime.v1';
const HOST_CONTRACT = 'openbox.offline.capabilities.v1';
const CLOSURE_ROLES = {
  claude: ['adapter', 'cli'],
  codex: ['runtime', 'adapter', 'cli', 'helper'],
};
const LAUNCH = {
  runtime: 'host_spawned',
  adapter: 'host_spawned',
  cli: 'pinned_path_for_adapter',
  helper: 'sandbox_allowed_not_observed',
};
const REFUSALS = new Set([
  'OPENBOX_RUNTIME_IDENTITY_MISMATCH',
  'OPENBOX_PROTOCOL_UNSUPPORTED',
  'OPENBOX_MODE_UNAVAILABLE',
]);
const isRuntimeRefusalCode = code => REFUSALS.has(code);

function invalidObservation() {
  return Object.assign(new Error('Invalid OpenBox runtime observation.'), {
    code: 'OPENBOX_RUNTIME_OBSERVATION_INVALID',
  });
}

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function validScope(scope) {
  return typeof scope.chat_id === 'string' && scope.chat_id.isWellFormed() &&
    scope.chat_id.length > 0 && Buffer.byteLength(scope.chat_id) <= 128 &&
    typeof scope.run_id === 'string' && scope.run_id.length === 32 && /^[0-9a-f]{32}$/.test(scope.run_id);
}

function createRuntimeObservationRequest(scope) {
  if (!exactKeys(scope, ['chat_id', 'run_id']) || !validScope(scope)) throw invalidObservation();
  return Object.freeze({ schema: REQUEST_SCHEMA, chat_id: scope.chat_id, run_id: scope.run_id });
}

function isTime(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isDigest(value) {
  return typeof value === 'string' && value.length === 64 && /^[0-9a-f]{64}$/.test(value);
}

function isText(value) {
  return typeof value === 'string' && value.length > 0 && value.isWellFormed() &&
    Buffer.byteLength(value) <= 512;
}

function parseDispatch(value) {
  if (exactKeys(value, ['status']) && (value.status === 'none' || value.status === 'unknown')) {
    return Object.freeze({ status: value.status });
  }
  if (!exactKeys(value, ['status', 'observed_at_unix_ms']) || value.status !== 'observed' ||
      !isTime(value.observed_at_unix_ms)) throw invalidObservation();
  return Object.freeze({ status: value.status, observed_at_unix_ms: value.observed_at_unix_ms });
}

function parseComponents(value, engine) {
  const roles = CLOSURE_ROLES[engine];
  if (!Array.isArray(value) || value.length !== roles.length) throw invalidObservation();
  const seen = new Set();
  const components = [];
  for (const entry of value) {
    if (!exactKeys(entry, ['role', 'name', 'version', 'sha256', 'launch']) ||
        !roles.includes(entry.role) || seen.has(entry.role) || !isText(entry.name) ||
        !isDigest(entry.sha256) || entry.launch !== LAUNCH[entry.role]) throw invalidObservation();
    const versionUnavailable = entry.role === 'cli' && engine === 'claude' && entry.version === null;
    if (!versionUnavailable && !isText(entry.version)) throw invalidObservation();
    seen.add(entry.role);
    components.push(Object.freeze({ ...entry }));
  }
  return Object.freeze(components);
}

function parseEffective(value) {
  if (value === null) return null;
  const fields = ['mode', 'model', 'reasoning_effort'];
  if (!exactKeys(value, fields) || !fields.every(key => value[key] === null || isText(value[key]))) {
    throw invalidObservation();
  }
  return Object.freeze({ ...value });
}

function parseVerifiedIdentity(value, engine) {
  const fields = ['status', 'verified_at_unix_ms', 'host', 'engine', 'components',
    'protocol', 'agent', 'effective', 'capabilities'];
  if (!exactKeys(value, fields) || !isTime(value.verified_at_unix_ms) ||
      value.engine !== engine) throw invalidObservation();

  const { host, protocol, agent, capabilities } = value;
  if (!exactKeys(host, ['sha256', 'contract']) || !isDigest(host.sha256) ||
      host.contract !== HOST_CONTRACT ||
      !exactKeys(protocol, ['acp']) || protocol.acp !== 1 ||
      !exactKeys(agent, ['name', 'version'])) throw invalidObservation();
  if (!exactKeys(capabilities, ['pupu_tools_multiturn', 'pupu_tools_cancel', 'pupu_tools_cold_resume', 'question']) ||
      capabilities.pupu_tools_multiturn !== true || capabilities.pupu_tools_cancel !== 1 ||
      ![0, 1].includes(capabilities.pupu_tools_cold_resume) ||
      typeof capabilities.question !== 'boolean') throw invalidObservation();

  const components = parseComponents(value.components, engine);
  const adapter = components.find(component => component.role === 'adapter');
  if (agent.name !== adapter.name || agent.version !== adapter.version) throw invalidObservation();

  return Object.freeze({
    status: value.status,
    verified_at_unix_ms: value.verified_at_unix_ms,
    host: Object.freeze({ ...host }),
    engine,
    components,
    protocol: Object.freeze({ ...protocol }),
    agent: Object.freeze({ ...agent }),
    effective: parseEffective(value.effective),
    capabilities: Object.freeze({ ...capabilities }),
  });
}

function parseRefusedIdentity(value, engine, dispatch) {
  if (!exactKeys(value, ['status', 'checked_at_unix_ms', 'code', 'engine', 'mismatched_roles']) ||
      value.engine !== engine || !REFUSALS.has(value.code) ||
      !isTime(value.checked_at_unix_ms) || dispatch.status !== 'none') throw invalidObservation();
  const roles = value.mismatched_roles;
  const possibleRoles = CLOSURE_ROLES[engine];
  if (!Array.isArray(roles) || roles.length > possibleRoles.length ||
      !Array.from(roles).every(role => possibleRoles.includes(role)) ||
      new Set(roles).size !== roles.length) throw invalidObservation();
  return Object.freeze({ ...value, mismatched_roles: Object.freeze([...roles]) });
}

function parseIdentity(value, engine, dispatch) {
  switch (value?.status) {
    case 'verified':
      return parseVerifiedIdentity(value, engine);
    case 'refused':
      return parseRefusedIdentity(value, engine, dispatch);
    case 'unconfirmed':
      if (exactKeys(value, ['status', 'reason']) && value.reason === 'OPENBOX_RUNTIME_UNCONFIRMED') {
        return Object.freeze({ ...value });
      }
      break;
    default:
      break;
  }
  throw invalidObservation();
}

function parseRuntimeObservation(value, expected) {
  if (!exactKeys(expected, ['chat_id', 'run_id', 'engine']) || !validScope(expected) ||
      typeof expected.engine !== 'string' || !Object.hasOwn(CLOSURE_ROLES, expected.engine)) {
    throw invalidObservation();
  }
  const fields = ['schema', 'chat_id', 'run_id', 'record'];
  const matched = value?.schema === REPLY_SCHEMA && value.chat_id === expected.chat_id &&
    value.run_id === expected.run_id;
  if (!matched) throw invalidObservation();

  const hasProcess = Object.hasOwn(value, 'process');
  if (hasProcess && (!exactKeys(value.process, ['cleanup']) || value.process.cleanup !== 'unconfirmed')) {
    throw invalidObservation();
  }
  if (hasProcess) fields.push('process');
  const process = hasProcess ? { process: Object.freeze({ cleanup: 'unconfirmed' }) } : {};
  const envelope = { schema: REPLY_SCHEMA, chat_id: expected.chat_id, run_id: expected.run_id };
  if (value.record === 'not_found' && exactKeys(value, fields)) {
    return Object.freeze({ ...envelope, record: 'not_found', ...process });
  }
  if (value.record !== 'found' || !exactKeys(value, [...fields, 'identity', 'dispatch'])) {
    throw invalidObservation();
  }
  const dispatch = parseDispatch(value.dispatch);
  const identity = parseIdentity(value.identity, expected.engine, dispatch);
  if (hasProcess && identity.status !== 'refused') throw invalidObservation();
  return Object.freeze({ ...envelope, record: 'found', identity, dispatch, ...process });
}

module.exports = { createRuntimeObservationRequest, parseRuntimeObservation, isRuntimeRefusalCode };

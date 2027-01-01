const {
  createRuntimeObservationRequest,
  parseRuntimeObservation,
} = require('../../main/services/openbox/cli_builder_runtime_observation');

// Wire examples follow the draft OpenBox-cli021 producer at 10d1febe:
// OfflineRuntime, runtime_answer(), runtime_snapshot(), and pinned_components().
// Digests are local fixtures. These tests never construct a Host or its client.
const request = { chat_id: 'builder-chat', run_id: '0123456789abcdef'.repeat(2) };
const expected = { ...request, engine: 'claude' };
const reply = { schema: 'openbox.offline.runtime.v1', ...request };
const adapter = {
  role: 'adapter', name: '@agentclientprotocol/claude-agent-acp', version: '0.113.0',
  sha256: '1'.repeat(64), launch: 'host_spawned',
};
const cli = {
  role: 'cli', name: 'claude', version: null,
  sha256: '2'.repeat(64), launch: 'pinned_path_for_adapter',
};

function verified() {
  return {
    ...reply,
    record: 'found',
    identity: {
      status: 'verified',
      verified_at_unix_ms: 42,
      host: { sha256: '3'.repeat(64), contract: 'openbox.offline.capabilities.v1' },
      engine: 'claude',
      components: [{ ...adapter }, { ...cli }],
      protocol: { acp: 1 },
      agent: { name: adapter.name, version: adapter.version },
      effective: { mode: 'default', model: 'claude-sonnet', reasoning_effort: null },
      capabilities: {
        pupu_tools_multiturn: true, pupu_tools_cancel: 1, pupu_tools_cold_resume: 0, question: true,
      },
    },
    dispatch: { status: 'observed', observed_at_unix_ms: 45 },
  };
}

function refused() {
  return {
    ...reply,
    record: 'found',
    identity: {
      status: 'refused', code: 'OPENBOX_RUNTIME_IDENTITY_MISMATCH', checked_at_unix_ms: 42,
      engine: 'claude', mismatched_roles: ['adapter'],
    },
    dispatch: { status: 'none' },
  };
}

const invalid = expect.objectContaining({ code: 'OPENBOX_RUNTIME_OBSERVATION_INVALID' });

test('writes only the H4 request fields by original chat and run IDs', () => {
  expect(createRuntimeObservationRequest(request)).toStrictEqual({
    schema: 'openbox.offline.runtime-request.v1', ...request,
  });
  expect(createRuntimeObservationRequest({ ...request, chat_id: 'é'.repeat(64) }).chat_id).toHaveLength(64);
});

test.each([
  null, { ...request, schema: 'openbox.offline.runtime-request.v1' },
  { ...request, chat_id: '' }, { ...request, chat_id: 'é'.repeat(65) },
  { ...request, run_id: 'abcdef' }, { ...request, run_id: request.run_id.toUpperCase() },
  { ...request, run_id: request.run_id + '\n' },
])('refuses invalid H4 request identities or unknown fields (%#)', value => {
  expect(() => createRuntimeObservationRequest(value)).toThrow(invalid);
});

test('parses a verified Claude observation without claiming that the adapter launched its pinned CLI', () => {
  const input = verified();
  const observed = parseRuntimeObservation(input, expected);
  expect(observed).toStrictEqual(input);
  expect(observed.identity.components[1]).toEqual(cli);
  expect(Object.isFrozen(observed)).toBe(true);
  expect(Object.isFrozen(observed.identity.components)).toBe(true);
  expect(Object.isFrozen(observed.identity.components[0])).toBe(true);
  input.identity.host.sha256 = '0'.repeat(64);
  input.identity.components[0].name = 'changed at source';
  expect(observed.identity.host.sha256).toBe('3'.repeat(64));
  expect(observed.identity.components[0].name).toBe(adapter.name);
});

test('parses the Codex closure while preserving an unobserved helper and unknown dispatch', () => {
  const input = verified();
  input.identity.engine = 'codex';
  input.identity.effective = null;
  input.identity.capabilities.pupu_tools_cold_resume = 1;
  input.identity.agent = { name: '@agentclientprotocol/codex-acp', version: '2.12.1' };
  input.identity.components = [
    { role: 'runtime', name: 'node', version: '24.18.0', sha256: '4'.repeat(64), launch: 'host_spawned' },
    { ...adapter, ...input.identity.agent },
    { ...cli, name: 'codex', version: '0.172.0' },
    { role: 'helper', name: 'codex-code-mode-host', version: '0.172.0', sha256: '5'.repeat(64),
      launch: 'sandbox_allowed_not_observed' },
  ];
  input.dispatch = { status: 'unknown' };
  expect(parseRuntimeObservation(input, { ...request, engine: 'codex' })).toStrictEqual(input);
});

test.each(['OPENBOX_RUNTIME_IDENTITY_MISMATCH', 'OPENBOX_PROTOCOL_UNSUPPORTED', 'OPENBOX_MODE_UNAVAILABLE'])(
  'retains the original %s and no dispatch without making it a missing run', code => {
    const input = refused();
    input.identity.code = code;
    if (code !== 'OPENBOX_RUNTIME_IDENTITY_MISMATCH') input.identity.mismatched_roles = [];
    expect(parseRuntimeObservation(input, expected)).toStrictEqual(input);
  },
);

test('keeps missing records and historical unconfirmed records distinct', () => {
  const absent = { ...reply, record: 'not_found' };
  const older = {
    ...reply,
    record: 'found',
    identity: { status: 'unconfirmed', reason: 'OPENBOX_RUNTIME_UNCONFIRMED' },
    dispatch: { status: 'unknown' },
  };
  expect(parseRuntimeObservation(absent, expected)).toStrictEqual(absent);
  expect(parseRuntimeObservation(older, expected)).toStrictEqual(older);
  expect(parseRuntimeObservation({ ...older, dispatch: verified().dispatch }, expected).dispatch.status)
    .toBe('observed');
});

test.each([
  ['missing', () => ({ ...reply, record: 'not_found' })],
  ['refused', refused],
])('admits exact cleanup evidence on the %s branch and freezes it', (_, makeReply) => {
  const input = { ...makeReply(), process: { cleanup: 'unconfirmed' } };
  const result = parseRuntimeObservation(input, expected);
  expect(result).toStrictEqual(input);
  expect(Object.isFrozen(result.process)).toBe(true);
  input.process.cleanup = 'confirmed';
  expect(result.process.cleanup).toBe('unconfirmed');
});

test.each([
  ['null process', () => ({ ...reply, record: 'not_found', process: null })],
  ['wrong cleanup status', () => ({ ...refused(), process: { cleanup: 'confirmed' } })],
  ['extra process keys', () => ({ ...refused(), process: { cleanup: 'unconfirmed', pid: 1 } })],
  ['extra envelope keys', () => ({ ...refused(), process: { cleanup: 'unconfirmed' }, extra: true })],
  ['verified identity', () => ({ ...verified(), process: { cleanup: 'unconfirmed' } })],
  ['unconfirmed identity', () => ({ ...verified(), process: { cleanup: 'unconfirmed' },
    identity: { status: 'unconfirmed', reason: 'OPENBOX_RUNTIME_UNCONFIRMED' } })],
  ['refusal with dispatch unknown', () => ({ ...refused(), process: { cleanup: 'unconfirmed' }, dispatch: { status: 'unknown' } })],
  ['refusal with dispatch observed', () => ({ ...refused(), process: { cleanup: 'unconfirmed' }, dispatch: verified().dispatch })],
  ['foreign run', () => ({ ...reply, run_id: '0'.repeat(32), record: 'not_found', process: { cleanup: 'unconfirmed' } })],
  ['foreign chat', () => ({ ...refused(), chat_id: 'other', process: { cleanup: 'unconfirmed' } })],
])('refuses cleanup evidence with %s', (_, makeReply) => {
  expect(() => parseRuntimeObservation(makeReply(), expected)).toThrow(invalid);
});

test.each([
  ['wrong schema', r => { r.schema = 'openbox.offline.runtime.v2'; }],
  ['wrong chat', r => { r.chat_id = 'other'; }],
  ['wrong run', r => { r.run_id = 'f'.repeat(32); }],
  ['unknown field', r => { r.events = []; }],
  ['missing dispatch', r => { delete r.dispatch; }],
  ['record state misspelling', r => { r.record = 'missing'; }],
  ['extra fields on not_found', r => { r.record = 'not_found'; }],
  ['wrong engine', r => { r.identity.engine = 'codex'; }],
  ['identity extension', r => { r.identity.sid = 'never provided by H4'; }],
  ['unknown identity state', r => { r.identity.status = 'partially_verified'; }],
  ['malformed Host digest', r => { r.identity.host.sha256 = 'broken'; }],
  ['Host digest trailing newline', r => { r.identity.host.sha256 += '\n'; }],
  ['unsupported Host capability contract', r => { r.identity.host.contract = 'openbox.offline.capabilities.v2'; }],
  ['missing adapter', r => { r.identity.components.shift(); }],
  ['component array slot absent', r => { delete r.identity.components[0]; }],
  ['duplicate component', r => { r.identity.components[1] = { ...r.identity.components[0] }; }],
  ['unknown component role', r => { r.identity.components[1].role = 'provider'; }],
  ['non-pinned launch', r => { r.identity.components[1].launch = 'path'; }],
  ['component digest missing', r => { delete r.identity.components[1].sha256; }],
  ['unsupported ACP protocol', r => { r.identity.protocol.acp = 2; }],
  ['protocol with extra key', r => { r.identity.protocol.minor = 0; }],
  ['adapter handshake identity drift', r => { r.identity.agent.version = '2.0.0'; }],
  ['effective config missing key', r => { delete r.identity.effective.model; }],
  ['effective config extra key', r => { r.identity.effective.scope_digest = 'unknown'; }],
  ['capability value from unknown H4 version', r => { r.identity.capabilities.pupu_tools_cold_resume = 2; }],
  ['wrong question capability type', r => { r.identity.capabilities.question = 'true'; }],
  ['unrecognized dispatch status', r => { r.dispatch.status = 'sent'; }],
  ['fabricated timestamp on unknown dispatch', r => { r.dispatch.status = 'unknown'; }],
  ['no timestamp on observed dispatch', r => { delete r.dispatch.observed_at_unix_ms; }],
  ['string timestamp on observed dispatch', r => { r.dispatch.observed_at_unix_ms = '45'; }],
])('rejects %s', (_, corrupt) => {
  const input = verified();
  corrupt(input);
  expect(() => parseRuntimeObservation(input, expected)).toThrow(invalid);
});

test.each([
  ['refused and observed', r => { r.dispatch = verified().dispatch; }],
  ['refused and unknown', r => { r.dispatch = { status: 'unknown' }; }],
  ['unknown refusal code', r => { r.identity.code = 'OPENBOX_MAYBE'; }],
  ['unknown refusal role', r => { r.identity.mismatched_roles = ['vendor']; }],
  ['duplicate refusal role', r => { r.identity.mismatched_roles.push('adapter'); }],
])('rejects inconsistent refusal: %s', (_, corrupt) => {
  const input = refused();
  corrupt(input);
  expect(() => parseRuntimeObservation(input, expected)).toThrow(invalid);
});

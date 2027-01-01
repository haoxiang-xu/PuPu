const { createHash } = require('node:crypto');
const { runCliAuthoringCommand } = require('../../main/services/unchain/cli_authoring_transport');
const { readSkeletonResourceResponse } = require('../../main/services/unchain/skeleton_resource_response');
const { createMisoBridge } = require('../../preload/bridges/unchain_bridge');
const { CHANNELS } = require('../../shared/channels');
const { createSkeletonResourceReply } = require('../../shared/skeleton_resource_transport');
const capture = require('../fixtures/managed_code_producer.json');

const harness = {
  schema: 'pupu.builder-cli-harness.v1',
  engine: 'codex',
  platform: 'darwin-arm64',
  host_contract: 'openbox.offline.capabilities.v1',
  credential_ref: 'local-codex',
};
const edit = { ...capture.edit, schema: 'pupu.skeleton-edit.v3', cli_harness: harness };
const id = edit.document.id;
const reply = (cliHarness = harness) => {
  const authoringDigest = cliHarness === null ? capture.resource.content_digest : createHash('sha256').update(JSON.stringify({
    cli_harness: Object.fromEntries(Object.entries(cliHarness).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)),
    content_digest: capture.resource.content_digest,
    schema: 'pupu.skeleton-authoring.v1',
  })).digest('hex');
  return {
    ...capture.resource,
    resource: cliHarness === null ? capture.resource.resource : {
      ...capture.resource.resource,
      edit_token: 'edit-2-' + authoringDigest.slice(0, 24),
    },
    schema: 'pupu.skeleton-resource.v3',
    cli_harness: cliHarness,
    authoring_digest: authoringDigest,
  };
};
const http = (body, status = 200) => ({ ok: status < 400, text: async () => JSON.stringify(body), status });
const mockSidecar = value => {
  const fetchImpl = jest.fn()
    .mockResolvedValueOnce(http(capture.capabilities))
    .mockResolvedValueOnce(http(value));
  return { baseUrl: 'http://127.0.0.1:5879', authToken: 'sidecar-fixture', fetchImpl, readResponse: readSkeletonResourceResponse };
};

test.each(['codex', 'claude'])('v3 %s Save and Load use the existing verified runtime and close the round trip', async engine => {
  const requirement = { ...harness, engine };
  const value = reply(requirement);
  const save = mockSidecar(value);
  const load = mockSidecar(value);
  await expect(runCliAuthoringCommand('author_save', { ...edit, cli_harness: requirement }, save)).resolves.toEqual(value);
  await expect(runCliAuthoringCommand('author_get', { resource_id: id }, load)).resolves.toEqual(value);
  expect(save.fetchImpl.mock.calls.map(([url]) => url)).toEqual([
    save.baseUrl + '/skeleton_resources/v2/capabilities',
    save.baseUrl + '/skeleton_resources/v3',
  ]);
  expect(JSON.parse(save.fetchImpl.mock.calls[1][1].body)).toEqual({ ...edit, cli_harness: requirement });
  expect(load.fetchImpl.mock.calls[1]).toEqual([load.baseUrl + '/skeleton_resources/v3/' + id, {
    method: 'GET', headers: { 'x-unchain-auth': 'sidecar-fixture' },
  }]);
});

test('explicit null retains the existing content digest', async () => {
  const value = reply(null);
  await expect(runCliAuthoringCommand('author_save', { ...edit, cli_harness: null }, mockSidecar(value))).resolves.toEqual(value);
  const wrong = { ...value, authoring_digest: 'b'.repeat(64) };
  await expect(runCliAuthoringCommand('author_get', { resource_id: id }, mockSidecar(wrong))).rejects.toMatchObject({ code: 'managed_source_protocol_error' });
});

test.each([
  { ...edit, schema: 'pupu.skeleton-edit.v2' },
  { ...edit, unexpected: true },
  { ...edit, document: { ...edit.document, cli_harness: harness } },
  { ...edit, document: { ...edit.document, kind: 'workflow' } },
  { ...edit, document: { ...edit.document, id: ' wrong' } },
  { ...edit, cli_harness: { ...harness, credential_ref: '/local/file' } },
  { ...edit, cli_harness: { ...harness, unexpected: true } },
  { ...edit, cli_harness: { ...harness, engine: 'auto' } },
  { ...edit, cli_harness: undefined },
])('malformed author edits fail closed before any request %#', async value => {
  const sidecar = mockSidecar(reply());
  await expect(runCliAuthoringCommand('author_save', value, sidecar)).rejects.toMatchObject({ code: 'managed_source_protocol_error' });
  expect(sidecar.fetchImpl).not.toHaveBeenCalled();
});

test.each([
  value => ({ ...value, schema: 'pupu.skeleton-resource.v2' }),
  value => ({ ...value, cli_harness: { ...harness, workspace_ref: '/ambient' } }),
  value => ({ ...value, authoring_digest: 'not-digest' }),
  value => ({ ...value, authoring_digest: 'b'.repeat(64) }),
  value => ({ ...value, authoring_digest: 'b'.repeat(64), resource: { ...value.resource, edit_token: 'edit-2-' + 'b'.repeat(24) } }),
  value => ({ ...value, resource: { ...value.resource, surprise: true } }),
  value => ({ ...value, resource: { ...value.resource, document: { ...value.resource.document, cli_harness: harness } } }),
  value => ({ ...value, resource: { ...value.resource, id: 'other', document: { ...value.resource.document, id: 'other' } } }),
  value => ({ ...value, resource: { ...value.resource, kind: 'workflow' } }),
  value => ({ ...value, contents: [] }),
  value => ({ ...value, unexpected: true }),
])('Main rejects malformed v3 replies before the IPC result %#', async change => {
  await expect(runCliAuthoringCommand('author_get', { resource_id: id }, mockSidecar(change(reply())))).rejects.toMatchObject({ code: 'managed_source_protocol_error' });
});

test('successful Save cannot substitute another valid harness', async () => {
  const sidecar = mockSidecar(reply({ ...harness, engine: 'claude' }));
  await expect(runCliAuthoringCommand('author_save', edit, sidecar)).rejects.toMatchObject({ code: 'managed_source_protocol_error' });
});

test('wrong runtime or typed v3 refusal never retries a legacy endpoint', async () => {
  const sidecar = mockSidecar(reply());
  sidecar.fetchImpl.mockReset();
  sidecar.fetchImpl.mockResolvedValueOnce(http({ ...capture.capabilities, runtime_manifest: null }));
  await expect(runCliAuthoringCommand('author_save', edit, sidecar)).rejects.toMatchObject({ code: 'managed_source_protocol_error' });
  expect(sidecar.fetchImpl).toHaveBeenCalledTimes(1);
  sidecar.fetchImpl.mockReset();
  sidecar.fetchImpl.mockResolvedValueOnce(http(capture.capabilities)).mockResolvedValueOnce(http({
    error: { code: 'edit_conflict', path: ['expected_edit_token'], message: 'Resource changed in another editor.' },
  }, 409));
  await expect(runCliAuthoringCommand('author_save', edit, sidecar)).rejects.toMatchObject({ code: 'edit_conflict', status: 409 });
  expect(sidecar.fetchImpl).toHaveBeenCalledTimes(2);
  expect(sidecar.fetchImpl.mock.calls[1][0]).toBe(sidecar.baseUrl + '/skeleton_resources/v3');
});

test('preload reports only explicit author Save and Load on the existing restricted channel', async () => {
  const ipc = { invoke: jest.fn(async (channel, command) => createSkeletonResourceReply(async () => {
    expect(channel).toBe(CHANNELS.UNCHAIN.SKELETON_RESOURCE_COMMAND);
    return runCliAuthoringCommand(command.action, command.payload, mockSidecar(reply()));
  })) };
  const bridge = createMisoBridge(ipc, {});
  expect(await bridge.saveManagedBuilderAuthoring(edit)).toEqual(reply());
  expect(await bridge.getManagedBuilderAuthoring(id)).toEqual(reply());
  expect(ipc.invoke.mock.calls.map(([, command]) => command)).toEqual([
    { action: 'author_save', payload: edit },
    { action: 'author_get', payload: { resource_id: id } },
  ]);
});

test.each(['codex','claude'])('v2 preserves exact %s native model and effort through Save and Load', async engine => {
 const requirement={schema:'pupu.builder-cli-harness.v2',engine,platform:'darwin-arm64',host_contract:'openbox.offline.capabilities.v1',model_id:'native/model:β',reasoning_effort:'high'};
 const value=reply(requirement);
 const save=mockSidecar(value),load=mockSidecar(value);
 expect(await runCliAuthoringCommand('author_save',{...edit,cli_harness:requirement},save)).toEqual(value);
 expect(await runCliAuthoringCommand('author_get',{resource_id:id},load)).toEqual(value);
 expect(JSON.parse(save.fetchImpl.mock.calls[1][1].body).cli_harness).toEqual(requirement);
});
test.each([{schema:'pupu.builder-cli-harness.v2'}, {schema:'pupu.builder-cli-harness.v2',model_id:''},
 {schema:'pupu.builder-cli-harness.v2',model_id:'x',reasoning_effort:3},
 {schema:'pupu.builder-cli-harness.v2',model_id:'\ud800'},
 {schema:'pupu.builder-cli-harness.v1',model_id:'x'},
 {schema:'pupu.builder-cli-harness.v2',model_id:'x',unknown:true}])('rejects invalid native model choices before HTTP %#',async patch=>{
 const io=mockSidecar(reply());
 await expect(runCliAuthoringCommand('author_save',{...edit,cli_harness:{...harness,...patch}},io)).rejects.toThrow();
 expect(io.fetchImpl).not.toHaveBeenCalled();
});

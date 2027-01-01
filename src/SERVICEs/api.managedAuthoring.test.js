import { api } from './api';
import capture from '../../electron/tests/fixtures/managed_code_producer.json';

const { createMisoBridge } = require('../../electron/preload/bridges/unchain_bridge');
const { createSkeletonResourceReply } = require('../../electron/shared/skeleton_resource_transport');

const id = capture.resource.resource.id;
const cliHarness = {
  schema: 'pupu.builder-cli-harness.v1', engine: 'claude', platform: 'darwin-arm64',
  host_contract: 'openbox.offline.capabilities.v1', workspace_ref: 'review-desk',
};
const digest = 'a'.repeat(64);
const reply = {
  ...capture.resource,
  schema: 'pupu.skeleton-resource.v3',
  resource: { ...capture.resource.resource, edit_token: 'edit-2-' + digest.slice(0, 24) },
  cli_harness: cliHarness,
  authoring_digest: digest,
};
const edit = { ...capture.edit, schema: 'pupu.skeleton-edit.v3', cli_harness: cliHarness };

afterEach(() => { delete window.unchainAPI; });

test('authoring methods pass the explicit actions over the existing typed bridge', async () => {
  const invoke = jest.fn(async (_channel, _command) => createSkeletonResourceReply(async () => reply));
  window.unchainAPI = createMisoBridge({ invoke }, {});
  expect(await api.unchain.getManagedBuilderAuthoring(id)).toEqual(reply);
  expect(await api.unchain.saveManagedBuilderAuthoring(edit)).toEqual(reply);
  expect(invoke.mock.calls.map(([, command]) => command)).toEqual([
    { action: 'author_get', payload: { resource_id: id } },
    { action: 'author_save', payload: edit },
  ]);
});

test('an absent or refusing authoring method never retries as v2', async () => {
  const legacy = jest.fn();
  window.unchainAPI = { saveManagedSkeletonResource: legacy };
  await expect(api.unchain.saveManagedBuilderAuthoring(edit)).rejects.toThrow();
  expect(legacy).not.toHaveBeenCalled();
  const error = { code: 'edit_conflict', status: 409, path: ['expected_edit_token'], message: 'Resource changed.' };
  window.unchainAPI.saveManagedBuilderAuthoring = jest.fn().mockRejectedValue(error);
  await expect(api.unchain.saveManagedBuilderAuthoring(edit)).rejects.toMatchObject(error);
  expect(legacy).not.toHaveBeenCalled();
});

test.each([
  capture.resource,
  { ...reply, unexpected: true },
  { ...reply, cli_harness: { ...cliHarness, workspace_ref: '/ambient/directory' } },
  { ...reply, authoring_digest: 'not-digest' },
  { ...reply, resource: { ...reply.resource, id: 'wrong-resource' } },
  { ...reply, cli_harness: null },
])('facade refuses malformed or wrong-resource Builder authoring replies %#', async value => {
  window.unchainAPI = { getManagedBuilderAuthoring: jest.fn().mockResolvedValue(value) };
  await expect(api.unchain.getManagedBuilderAuthoring(id)).rejects.toMatchObject({ code: 'managed_source_protocol_error' });
});

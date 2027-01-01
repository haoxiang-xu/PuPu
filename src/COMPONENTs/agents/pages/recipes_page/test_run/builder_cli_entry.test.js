import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import BuilderTestPanel from './builder_test_panel';

jest.mock('../../../../../BUILTIN_COMPONENTs/icon/icon', () => {
  const React = require('react');
  return function FixtureIcon({ src }) {
    return React.createElement('span', { 'data-testid': 'icon-' + src });
  };
});

const fs = require('fs');
const os = require('os');
const path = require('path');
const { registerIpcHandlers } = require('../../../../../../electron/main/ipc/register_handlers');
const { createUnchainService } = require('../../../../../../electron/main/services/unchain/service');
const { createMisoBridge } = require('../../../../../../electron/preload/bridges/unchain_bridge');
const { createCliBuilderRunLedger } = require('../../../../../../electron/main/services/openbox/cli_builder_run_ledger');
const { createCliBuilderRunService } = require('../../../../../../electron/main/services/openbox/cli_builder_run_service');
const { createCliBuilderTestEntry } = require('../../../../../../electron/main/services/openbox/cli_builder_test_entry');
const { CHANNELS } = require('../../../../../../electron/shared/channels');

const resourceId = 'fixture-agent';
const sessionId = 'fixture-builder-session';
const editToken = 'edit-fixture';
const nativeSid = '6f68e4d0-f60d-4b70-b0c4-c9ecfd732aaa';
const hostContract = 'openbox.offline.capabilities.v1';
const turn = {
  revision_digest: '1'.repeat(64),
  policy_digest: '2'.repeat(64),
  bundle_digest: '3'.repeat(64),
  scope_digest: '4'.repeat(64),
};
const toolBinding = {
  schema: 'openbox.tools.binding.v2',
  binding_id: 'fixture-read-binding',
  revision: '4'.repeat(64),
  scope_digest: turn.scope_digest,
  tools: [{ name: 'read_note', toolkit_id: 'notes', description: 'Read a fixture note', inputSchema: { type: 'object' } }],
};

let profile, previousBridge, previousOllama, previousFetch;
beforeEach(() => {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pupu-builder-entry-test-'));
  previousBridge = window.unchainAPI;
  previousOllama = window.ollamaAPI;
  window.ollamaAPI = { listInstalledModels: async () => ({ models: [] }) };
  previousFetch = global.fetch;
  global.fetch = jest.fn(async () => { throw new Error('Network is disabled in this regression'); });
});
afterEach(() => {
  if (previousBridge === undefined) delete window.unchainAPI;
  else window.unchainAPI = previousBridge;
  if (previousOllama === undefined) delete window.ollamaAPI;
  else window.ollamaAPI = previousOllama;
  global.fetch = previousFetch;
  fs.rmSync(profile, { recursive: true, force: true });
});

function savedEditor(engine) {
  return {
    document: { schema_version: 1, id: resourceId, kind: 'agent', name: 'CLI fixture', nodes: [], edges: [] },
    resource_id: resourceId,
    status: 'ready',
    edit_token: editToken,
    open_id: 1,
    dirty: false,
    saving: false,
    preflight: { ok: true },
    cli_harness: { schema: 'pupu.builder-cli-harness.v1', engine, platform: 'darwin-arm64', host_contract: hostContract },
  };
}

function hostIdentity(engine) {
  const component = (role, name, version, sha, launch) => ({ role, name, version, sha256: sha.repeat(64), launch });
  const adapter = engine === 'claude'
    ? component('adapter', '@agentclientprotocol/claude-agent-acp', '0.113.0', '5', 'host_spawned')
    : component('adapter', '@agentclientprotocol/codex-acp', '2.12.1', '5', 'host_spawned');
  const cli = component('cli', engine, engine === 'claude' ? null : '0.172.0', '6', 'pinned_path_for_adapter');
  const components = engine === 'claude' ? [adapter, cli] : [
    component('runtime', 'node', '24.18.0', '4', 'host_spawned'),
    adapter,
    cli,
    component('helper', 'codex-code-mode-host', '0.172.0', '7', 'sandbox_allowed_not_observed'),
  ];
  return {
    status: 'verified', verified_at_unix_ms: 42, host: { sha256: '9'.repeat(64), contract: hostContract },
    engine, components, protocol: { acp: 1 }, agent: { name: adapter.name, version: adapter.version },
    effective: { mode: engine === 'claude' ? 'default' : 'read-only', model: 'fixture-model', reasoning_effort: null },
    capabilities: { pupu_tools_multiturn: true, pupu_tools_cancel: 1, pupu_tools_cold_resume: 0, question: engine === 'claude' },
  };
}

// The only runtime substitute is the authenticated Host transport. Build v1
// and H4 objects independently so PuPu's strict consumers verify the fixture.
function fakeHost(engine, scenario = 'completed') {
  const calls = [];
  const runs = new Map();
  const identity = hostIdentity(engine);
  let connected = true;
  const find = (chat_id, run_id) => {
    const row = runs.get(run_id);
    expect(row?.chat_id).toBe(chat_id);
    return row;
  };
  const lease = {
    engine,
    allowsBuilderStart: () => true,
    readQuestionCapabilities: () => ({ schema: 'openbox.offline.question-capabilities.v1', supported: true }),
    matchesRuntime: actual => actual.host.sha256 === identity.host.sha256,
    readRuntime: async request => {
      const { chat_id, run_id } = request;
      expect(request).toStrictEqual({ schema: 'openbox.offline.runtime-request.v1', chat_id, run_id });
      calls.push({ op: 'h4', chat_id, run_id });
      if (!connected) throw new Error('Fixture link is down');
      const row = find(chat_id, run_id);
      return {
        schema: 'openbox.offline.runtime.v1', chat_id, run_id, record: 'found', identity,
        dispatch: row.state === 'completed' ? { status: 'observed', observed_at_unix_ms: 43 } : { status: 'unknown' },
      };
    },
    request: async (op, body) => {
      const { chat_id, run_id } = body;
      expect(run_id).toMatch(/^[0-9a-f]{32}$/);
      calls.push({ op, chat_id, run_id });
      if (op === 'start') {
        expect(body).toStrictEqual({ chat_id, run_id, text: expect.any(String), tool_binding: toolBinding });
        expect(runs.has(run_id)).toBe(false);
        runs.set(run_id, { chat_id, state: scenario.startsWith('interactive') ? 'question' : scenario.endsWith('-stop') ? 'running' : 'completed', text: body.text });
        if (scenario === 'lost-ack') {
          connected = false;
          throw new Error('Fixture lost the Start acknowledgement');
        }
        return { run_id, thread_id: nativeSid, effective_reasoning_effort: null };
      }
      const row = find(chat_id, run_id);
      if (op === 'question_respond') {
        expect(row.state).toBe('question');
        expect(body).toStrictEqual({ chat_id, run_id, question_id: 'a'.repeat(32), revision: 'b'.repeat(32),
          action: 'accept', answers: { color: 'blue' } });
        row.state = 'approval';
        return { ok: true, replayed: false };
      }
      if (op === 'respond') {
        expect(row.state).toBe('approval');
        expect(body).toStrictEqual({ chat_id, run_id, approval_id: 'approve-note', decision: scenario === 'interactive-deny' ? 'deny' : 'allow' });
        row.decision = body.decision;
        row.state = 'completed';
        return { ok: true };
      }
      expect(body).toStrictEqual({ chat_id, run_id });
      if (!connected) throw new Error('Fixture link is down');
      if (op === 'cancel') {
        expect(['unconfirmed-stop', 'lost-stop']).toContain(scenario);
        if (scenario === 'lost-stop') {
          connected = false;
          throw new Error('Fixture lost the Stop acknowledgement');
        }
        return { schema: 'openbox.offline.cancel.v1', status: 'unknown', cleanup: 'unconfirmed', effects: 'unknown' };
      }
      expect(op).toBe('poll');
      return {
        state: row.state, text: row.state === 'completed' ? 'Fixture answer to ' + row.text : 'Fixture is working',
        approval: row.state === 'approval' ? { id: 'approve-note', tool: 'read_note', arguments: { raw: 'private-argument' },
          interact_type: 'confirmation', interact_config: {} } : null,
        approval_history: [], tool_history: row.decision ? [{
          call_id: 'call-note', tool: 'read_note', arguments: { raw: 'private-argument' },
          receipt: { schema: 'openbox.tool.receipt.v1', chat_id, operation_id: run_id, call_id: 'call-note',
            binding_id: toolBinding.binding_id, descriptor_digest: toolBinding.revision, toolkit_id: 'notes', tool_name: 'read_note',
            arguments_sha256: 'f'.repeat(64), result_sha256: 'a'.repeat(64), status: 'completed',
            result: { denied: row.decision === 'deny', secret: 'private-result' } },
        }] : [], effective_reasoning_effort: null,
        no_request_sent: null, error: null, receipt: null, thread_id: nativeSid, question: row.state === 'question' ? {
          schema: 'openbox.question.v1', id: 'a'.repeat(32), revision: 'b'.repeat(32), session_id: nativeSid,
          tool_call_id: null, message: 'Choose a color', fields: [{ key: 'color', kind: 'single', required: true,
            title: 'Color', description: '', custom_for: null, options: [{ value: 'blue', label: 'Blue', description: '' }] }],
        } : null, question_history: [],
      };
    },
  };
  return { calls, lease, reconnect: () => { connected = true; } };
}

function install(engine, scenario, enableEntry = true) {
  const ledger = createCliBuilderRunLedger(profile);
  const host = fakeHost(engine, scenario);
  const session = { session_id: sessionId, resource_id: resourceId, engine, actor_digest: 'a'.repeat(64) };
  const runService = createCliBuilderRunService({ ledger, selectVerifiedHost: async () => host.lease });
  const cliBuilderTestEntry = enableEntry ? createCliBuilderTestEntry({
    ledger,
    runService,
    reviewPermission: (key, pending) => pending.tool === 'read_note' && pending.id === 'approve-note'
      && pending.arguments.raw === 'private-argument' && key.engine === engine
      ? { description: 'Read one note', arguments: { note: 'Public preview' } } : null,
    resolveSession: async request => {
      expect(request.resource_id).toBe(resourceId);
      return { session, editToken, revisionDigest: turn.revision_digest };
    },
    prepareStart: async request => ({ turn, input: { text: request.inputs.message, tool_binding: toolBinding } }),
  }) : undefined;
  const spawn = jest.fn(() => { throw new Error('No subprocesses in the Builder regression'); });
  const unchainService = createUnchainService({
    app: { isPackaged: false, getAppPath: () => profile, getPath: () => profile, getVersion: () => '0.2.1' },
    fs, path, spawn, spawnSync: spawn, crypto: require('crypto'), net: {},
    getAppIsQuitting: () => false, cliBuilderTestEntry,
  });
  const handlers = new Map();
  const webContents = { mainFrame: {} };
  registerIpcHandlers({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler), on: () => {} },
    app: {},
    services: { windowService: { getMainWindow: () => ({ webContents }) }, unchainService, chatStorageService: {}, settingsStorageService: {}, memoryVaultService: {} },
  });
  const requests = [];
  const replies = [];
  window.unchainAPI = createMisoBridge({
    invoke: async (channel, command) => {
      const isBuilder = channel === CHANNELS.UNCHAIN.SKELETON_RESOURCE_COMMAND;
      if (isBuilder) requests.push(command);
      const reply = await handlers.get(channel)({ sender: webContents, senderFrame: webContents.mainFrame }, command);
      if (isBuilder && command.action === 'builder_cli_test') replies.push({ op: command.payload.op, reply });
      return reply;
    },
  }, {});
  render(<BuilderTestPanel active session={savedEditor(engine)} isDark={false} />);
  return { host, ledger, session, requests, replies, spawn };
}

async function send(text) {
  const input = await screen.findByRole('textbox', { name: /^Message this Agent…/ });
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

function startCalls(harness) {
  return harness.host.calls.filter(call => call.op === 'start');
}

function expectReadbackOnly(harness, from, original) {
  const calls = harness.host.calls.slice(from);
  expect(new Set(calls.map(call => call.op))).toEqual(new Set(['poll', 'h4']));
  calls.forEach(call => expect(call).toEqual({ op: call.op, chat_id: original.chat_id, run_id: original.run_id }));
}

function expectPublicStatus(harness, op, status, run_id) {
  const result = harness.replies.filter(row => row.op === op).at(-1)?.reply;
  expect(result).toMatchObject({ ok: true, data: { schema: 'pupu.builder-test.v1' } });
  const run = result.data.runs.at(-1);
  expect(run).toMatchObject({ id: run_id, status });
  return run;
}

function expectIsolated(harness) {
  expect(harness.requests.filter(command => command.action === 'builder_test')).toEqual([]);
  expect(harness.spawn).not.toHaveBeenCalled();
  expect(global.fetch).not.toHaveBeenCalled();
}

test.each(['codex', 'claude'])('the saved %s Builder entry completes two turns on the same native session through preload and Main', async engine => {
  const h = install(engine);
  await send('round one');
  expect(await screen.findByText('Fixture answer to round one')).toBeVisible();
  await send('round two');
  expect(await screen.findByText('Fixture answer to round two')).toBeVisible();

  const starts = startCalls(h);
  expect(starts).toHaveLength(2);
  expect(starts[0].chat_id).toBe(starts[1].chat_id);
  expect(starts[0].run_id).not.toBe(starts[1].run_id);
  for (const { chat_id, run_id } of starts) {
    expect(h.ledger.queryRun({ ...h.session, chat_id, run_id })).toMatchObject({ sid: nativeSid, state: 'completed' });
  }
  const startRequests = h.requests.filter(command => command.action === 'builder_cli_test' && command.payload.op === 'start');
  expect(startRequests.map(command => command.payload.inputs.message)).toEqual(['round one', 'round two']);
  expect(startRequests[0].payload.request_id).not.toBe(startRequests[1].payload.request_id);
  expectIsolated(h);
});

test('a lost Host Start acknowledgement leaves the Builder on the original run until a read settles it', async () => {
  const h = install('codex', 'lost-ack');
  await send('keep the original');
  const refresh = await screen.findByRole('button', { name: 'Refresh' });
  const [original] = startCalls(h);
  expectPublicStatus(h, 'start', 'outcome_unknown', original.run_id);
  const readFrom = h.host.calls.length;
  h.host.reconnect();
  fireEvent.click(refresh);
  expect(await screen.findByText('Fixture answer to keep the original')).toBeVisible();
  expectReadbackOnly(h, readFrom, original);
  expect(startCalls(h)).toHaveLength(1);
  expect(h.ledger.queryRun({ ...h.session, chat_id: original.chat_id, run_id: original.run_id }))
    .toMatchObject({ state: 'completed', sid: nativeSid });
  expectIsolated(h);
});

test.each(['unconfirmed-stop', 'lost-stop'])('%s stays Unknown when the Builder refreshes the original run', async scenario => {
  const h = install('claude', scenario);
  await send('stop the original');
  const composer = within(await screen.findByTestId('test-run-composer'));
  const stop = await composer.findByTestId('icon-stop_mini_filled');
  const [original] = startCalls(h);
  fireEvent.click(stop.closest('button'));
  const refresh = await screen.findByRole('button', { name: 'Refresh' });
  expect(screen.getByText(/Refresh checks the original run without sending the message again/)).toBeVisible();
  expect(screen.queryByText(/send again only if/i)).toBeNull();
  expectPublicStatus(h, 'cancel', 'outcome_unknown', original.run_id);
  expect(h.host.calls.filter(call => call.op === 'cancel')).toEqual([{ ...original, op: 'cancel' }]);
  const readFrom = h.host.calls.length;
  h.host.reconnect();

  fireEvent.click(refresh);
  await waitFor(() => expectPublicStatus(h, 'read', 'outcome_unknown', original.run_id));
  expect(screen.getByRole('button', { name: 'Refresh' })).toBeVisible();
  expectReadbackOnly(h, readFrom, original);
  expect(startCalls(h)).toHaveLength(1);
  expect(h.ledger.queryRun({ ...h.session, chat_id: original.chat_id, run_id: original.run_id }))
    .toMatchObject({ state: 'stop_requested', sid: nativeSid });
  expectIsolated(h);
});

test('the CLI selector stays at Setup when Main has no admitted CLI entry', async () => {
  const h = install('codex', 'completed', false);
  await waitFor(() => expect(h.replies.find(row => row.op === 'open')?.reply)
    .toMatchObject({ ok: false, error: { code: 'builder_cli_harness_unavailable' } }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/requires Codex/);
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(h.host.calls).toEqual([]);
  expectIsolated(h);
});

test('CLI IPC rejects renderer-supplied Host identity, stale revisions, and foreign sessions before any dispatch', async () => {
  const h = install('codex');
  await screen.findByRole('textbox', { name: /^Message this Agent…/ });
  const request = { op: 'start', resource_id: resourceId, session_id: sessionId, expected_edit_token: editToken,
    request_id: 'request-refused', inputs: { message: 'blocked' }, toolkits: [], workspace_id: '' };
  await expect(window.unchainAPI.builderCliTestCommand({ ...request, engine: 'claude' }))
    .rejects.toMatchObject({ code: 'builder_test_command_refused' });
  for (const option of [{ fallback_model: 'openai:fixture' }, { use_default_workspace: true },
    { memory_agent_config: { provider: 'openai', modelId: 'fixture', displayName: '', additionalInstructions: '' } }]) {
    await expect(window.unchainAPI.builderCliTestCommand({ ...request, ...option }))
      .rejects.toMatchObject({ code: 'builder_test_command_refused' });
  }
  await expect(window.unchainAPI.builderCliTestCommand({ ...request, expected_edit_token: 'edit-stale' }))
    .rejects.toMatchObject({ code: 'test_save_required' });
  await expect(window.unchainAPI.builderCliTestCommand({ ...request, session_id: 'foreign-session' }))
    .rejects.toMatchObject({ code: 'builder_cli_harness_unavailable' });
  expect(h.host.calls).toEqual([]);
  expectIsolated(h);
});


test.each(['claude', 'codex'])('%s answers a native question separately from approving a reviewed tool', async engine => {
  const h = install(engine, 'interactive');
  await send('ask then read');
  const option = await screen.findByRole('radio', { name: 'Blue' });
  const initial = h.replies.at(-1).reply.data.runs.at(-1);
  const respond = (interaction_id, answer) => window.unchainAPI.builderCliTestCommand({
    op: 'respond', resource_id: resourceId, session_id: sessionId, run_id: initial.id, interaction_id,
    approved: true, answer,
  });
  await expect(respond(initial.pending.interaction_id, null)).rejects.toMatchObject({ code: 'skeleton_interaction_request_missing' });
  await expect(respond(initial.pending.interaction_id, { action: 'accept', answers: { color: 'invalid' } })).rejects.toMatchObject({ code: 'skeleton_interaction_request_missing' });
  fireEvent.click(option);
  fireEvent.click(screen.getByText('Submit answers'));
  const allow = await screen.findByRole('button', { name: 'Allow once' });
  const second = h.replies.at(-1).reply.data.runs.at(-1);
  expect(second.pending.kind).toBe('tool_approval');
  expect(JSON.stringify(second)).toContain('Public preview');
  expect(JSON.stringify(second)).not.toContain('private-argument');
  await expect(respond(initial.pending.interaction_id, null)).rejects.toMatchObject({ code: 'skeleton_interaction_request_missing' });
  await expect(respond(second.pending.interaction_id, { action: 'decline', answers: {} })).rejects.toMatchObject({ code: 'skeleton_interaction_request_missing' });
  expect(h.host.calls.filter(x => x.op === 'respond')).toHaveLength(0);
  fireEvent.click(allow);
  expect(await screen.findByText('Fixture answer to ask then read')).toBeVisible();
  expect(document.body.textContent).toMatch(/read_note · Completed/i);
  expect(h.host.calls.filter(x => x.op.endsWith('respond')).map(x => x.op)).toEqual(['question_respond', 'respond']);
  expectIsolated(h);
});


test.each(['claude', 'codex'])('%s denying a tool produces a distinct result after answering the question', async engine => {
  const h = install(engine, 'interactive-deny');
  await send('do not write');
  fireEvent.click(await screen.findByRole('radio', { name: 'Blue' }));
  fireEvent.click(screen.getByText('Submit answers'));
  fireEvent.click(await screen.findByRole('button', { name: /deny|reject/i }));
  expect(await screen.findByText('Fixture answer to do not write')).toBeVisible();
  const run = h.replies.at(-1).reply.data.runs.at(-1);
  expect(run.events.at(-1).payload.result.status).toBe('denied');
  expect(JSON.stringify(run)).not.toMatch(/private-argument|private-result/);
  expect(document.body.textContent).toMatch(/read_note · Denied/i);
  expectIsolated(h);
});

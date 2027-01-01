const fs = require('node:fs');
const { ReadableStream } = require('node:stream/web');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { createCliBuilderRunLedger } = require('../../main/services/openbox/cli_builder_run_ledger');
const { createBuilderHostLease } = require('../../main/services/openbox/cli_builder_host_lease');
const { createBuilderTestRuntime } = require('../../main/services/openbox/cli_builder_core');
const capture = require('../fixtures/managed_code_producer.json').resource;

const pin = 'a'.repeat(64);
const bearer = 'f'.repeat(64);
const resource_id = capture.resource.id;
const requirement = { engine: 'claude', host_contract: 'openbox.offline.capabilities.v1',
  platform: 'darwin-arm64', schema: 'pupu.builder-cli-harness.v1' };
const revision = createHash('sha256').update(JSON.stringify({
  cli_harness: requirement, content_digest: capture.content_digest, schema: 'pupu.skeleton-authoring.v1',
})).digest('hex');
const token = 'edit-3-' + revision.slice(0, 24);
const definition = { ...capture, schema: 'pupu.skeleton-resource.v3', cli_harness: requirement,
  resource: { ...capture.resource, edit_token: token }, authoring_digest: revision };
const tool = { name: 'write', description: 'Write', toolkit_id: 'core', inputSchema: { type: 'object' } };
const binding = { binding_id: '1'.repeat(48), descriptor_digest: '2'.repeat(64), tools: [tool], unsupported: [] };
let profile;
beforeEach(() => { profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-core-'))); });
afterEach(() => fs.rmSync(profile, { recursive: true, force: true }));

function processFixture() {
  const child = Object.assign(new EventEmitter(), { pid: 807, exitCode: null, signalCode: null, killed: false });
  const opts = { engine: 'claude', child, bootstrap: { endpoint: 'http://127.0.0.1:21003', token: bearer },
    hostSha256: pin, components: { adapter: pin, cli: pin }, bundleDigest: pin, policyDigest: pin,
    authorize: jest.fn(() => true), fetchImpl: jest.fn(async () => ({ ok: true, body: new ReadableStream({ start(controller) {
      controller.enqueue(Buffer.from(JSON.stringify({
      schema: 'openbox.offline.capabilities.v1', pupu_tools_multiturn: true, pupu_tools_cancel: 1, pupu_tools_cold_resume: 0,
      })));
      controller.close();
    } }) })) };
  return opts;
}

test.each(['http://localhost:8000', 'http://127.0.0.1:0', 'https://127.0.0.1:8000',
  'http://127.0.0.1:70000', 'http://127.0.0.1:1234/path', 'http://127.0.0.1:1234?token'])(
  'builder lease rejects non-bootstrap endpoint %s', endpoint => {
    expect(() => createBuilderHostLease({ ...processFixture(), bootstrap: { endpoint, token: bearer } })).toThrow();
  });

test('a lease is pinned to the verified child, component hashes, and policy, including after a late response', async () => {
  const opts = processFixture();
  const lease = createBuilderHostLease(opts);
  const identity = { engine: 'claude', host: { sha256: pin }, components: [{ role: 'adapter', sha256: pin }, { role: 'cli', sha256: pin }] };
  const run = { engine: 'claude', bundle_digest: pin, policy_digest: pin, scope_digest: pin, chat_id: 'chat', run_id: 'rid' };
  const body = { chat_id: 'chat', run_id: 'rid', tool_binding: { scope_digest: pin } };
  expect(await lease.allowsBuilderStart({ ...run, policy_digest: bearer }, body)).toBe(false);
  expect(await lease.allowsBuilderStart(run, { ...body, chat_id: 'elsewhere' })).toBe(false);
  expect(opts.fetchImpl).not.toHaveBeenCalled();
  expect(await lease.allowsBuilderStart(run, body)).toBe(true);
  expect(opts.fetchImpl).toHaveBeenCalledWith('http://127.0.0.1:21003/v1/offline/capabilities',
    expect.objectContaining({ method: 'POST', redirect: 'error' }));
  expect(lease.matchesRuntime(identity, run)).toBe(true);
  expect(lease.matchesRuntime({ ...identity, host: { sha256: bearer } }, run)).toBe(false);
  opts.components.cli = bearer;
  expect(lease.matchesRuntime(identity, run)).toBe(true);
  expect(lease.matchesRuntime({ ...identity, components: [{ role: 'adapter', sha256: pin }, { role: 'cli', sha256: bearer }] }, run)).toBe(false);
  expect(() => lease.executorRequest('start', {})).toThrow();
  const pending = lease.request('poll', {});
  opts.child.emit('exit');
  await expect(pending).rejects.toThrow();
  expect(lease.matchesRuntime(identity, run)).toBe(false);
  await expect(lease.request('respond', {})).rejects.toThrow();
  expect(opts.fetchImpl).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(lease)).not.toContain(bearer);
});

async function makeRuntime(saved = definition) {
  const ledger = createCliBuilderRunLedger(profile);
  const lease = { engine: 'claude', allowsBuilderStart: jest.fn(async () => true), executorRequest: jest.fn(),
    matchesRuntime: () => true, request: jest.fn(), readRuntime: jest.fn(),
    readQuestionCapabilities: jest.fn(async () => ({ schema: 'openbox.offline.question-capabilities.v1', supported: false })) };
  const openboxTools = jest.fn(async action => action === 'prepare' ? binding : { state: 'closed' });
  const loadAuthoring = jest.fn(async () => saved);
  const runtime = createBuilderTestRuntime({ ledger, lease, loadAuthoring, unchain: { openboxTools },
    resolveWorkspace: id => id === 'sandbox' ? { valid: true, resolvedPath: profile } : null,
    actorDigest: pin, policyDigest: pin, bundleDigest: pin });
  const open = await runtime.command({ op: 'open', kind: 'agent', resource_id });
  const start = { op: 'start', session_id: open.session.id, resource_id, expected_edit_token: token,
    request_id: 'request', inputs: { message: 'test' }, toolkits: ['core'], workspace_id: 'sandbox' };
  return { runtime, start, lease, openboxTools, loadAuthoring };
}

test('unsupported Claude questions release the exact original tool binding and never start', async () => {
  const { runtime, lease, openboxTools, start } = await makeRuntime();
  const result = await runtime.command(start);
  const id = result.runs[0].id;
  expect(result.runs[0].status).toBe('failed');
  expect(openboxTools.mock.calls).toEqual([['prepare', expect.objectContaining({ operation_id: id,
    toolkit_ids: ['CoreToolkit'], workspace_roots: [profile] })], ['close', { operation_id: id, binding_id: binding.binding_id }]]);
  expect(lease.request).not.toHaveBeenCalled();
  await expect(runtime.command(start)).rejects.toThrow();
  expect(openboxTools).toHaveBeenCalledTimes(2);
  await runtime.close();
});

test.each([{ workspace_id: 'foreign' }, { toolkits: [] }, { toolkits: ['core', 'mcp.unselected'] },
  { expected_edit_token: 'old' }, { inputs: { message: 'test', injected: true } }])(
  'refuses unauthorized or stale Builder scope %j before prepare', async change => {
    const { runtime, start, lease, openboxTools } = await makeRuntime();
    await expect(runtime.command({ ...start, ...change })).rejects.toThrow();
    expect(openboxTools).not.toHaveBeenCalled();
    expect(lease.request).not.toHaveBeenCalled();
    await runtime.close();
  });

test('a changed saved Agent while binding was being prepared closes the binding before any Host request', async () => {
  const { runtime, lease, openboxTools, loadAuthoring, start } = await makeRuntime();
  loadAuthoring.mockResolvedValueOnce(definition).mockResolvedValueOnce({ ...definition,
    resource: { ...definition.resource, edit_token: 'edit-4-' + revision.slice(0, 24) } });
  await expect(runtime.command(start)).rejects.toThrow();
  expect(openboxTools.mock.calls.map(call => call[0])).toEqual(['prepare', 'close']);
  expect(lease.request).not.toHaveBeenCalled();
  await runtime.close();
});

function modelDefinition(prompt) {
  const cli_harness = { ...requirement, schema:'pupu.builder-cli-harness.v2',model_id:'native/model',reasoning_effort:'high' };
  const authoring_digest = createHash('sha256').update(JSON.stringify({
    cli_harness:Object.fromEntries(Object.entries(cli_harness).sort(([a],[b])=>a.localeCompare(b))),
    content_digest:capture.content_digest,schema:'pupu.skeleton-authoring.v1',
  })).digest('hex');
  const document = { ...capture.resource.document,nodes:capture.resource.document.nodes.map(node=>node.type==='agent'
    ? {...node,config:{...node.config,kernel:{...node.config.kernel,prompt}}}:node) };
  return {...definition,cli_harness,authoring_digest,resource:{...capture.resource,document,edit_token:'edit-8-'+authoring_digest.slice(0,24)}};
}
test('native model choice and authored instructions reach only the explicitly started run',async()=>{
 const saved=modelDefinition('Follow the saved instructions for {{#input.message#}}');
 const r=await makeRuntime(saved);
 r.lease.readQuestionCapabilities.mockResolvedValue({schema:'openbox.offline.question-capabilities.v1',supported:true});
 expect(r.lease.request).not.toHaveBeenCalled();
 await r.runtime.command({...r.start,expected_edit_token:saved.resource.edit_token});
 const [action,body]=r.lease.request.mock.calls[0];
 expect(action).toBe('start');expect(body.model_id).toBe('native/model');expect(body.reasoning_effort).toBe('high');
 expect(body.text).toBe('[Agent instructions]\nFollow the saved instructions for test\n\n[User message]\ntest');
 await r.runtime.close();
});
test('a native Agent with an unsupported input reference never starts',async()=>{
 await expect(makeRuntime(modelDefinition('Use {{#input.other#}}'))).rejects.toThrow();
});

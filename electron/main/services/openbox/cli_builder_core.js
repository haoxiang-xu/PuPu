// Main-only, opt-in Builder lane for a verified, already running ACP Host.
// No URL, binary, workspace path, native SID or policy is selected by IPC.
const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const { createPupuTools } = require('./tools');
const { createCliBuilderRunService } = require('./cli_builder_run_service');
const { createCliBuilderTestEntry } = require('./cli_builder_test_entry');
const { validateCliAuthoringReply } = require('../unchain/cli_authoring_transport');

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const unavailable = () => Object.assign(new Error('Reopen the Agent and check its CLI and workspace settings.'), {
  code: 'builder_cli_harness_unavailable', status: 409,
});
const coreNames = new Set(['read', 'write', 'edit', 'glob', 'grep']);
const unknown = Object.freeze({ schema: 'openbox.offline.cancel.v1', status: 'unknown', cleanup: 'unconfirmed', effects: 'unknown' });

function createBuilderTestRuntime({ ledger, lease, unchain, loadAuthoring, resolveWorkspace,
  actorDigest, policyDigest, bundleDigest }) {
  if (![actorDigest, policyDigest, bundleDigest].every(sha) || !['codex', 'claude'].includes(lease?.engine)
    || !lease.executorRequest || !unchain?.openboxTools) throw unavailable();
  const active = new Map();
  const preparing = new Set();
  const finished = new Map();
  const sessions = new Map();
  let closed = false;
  const host = {
    request: (action, body) => lease.request(action, body),
    async executorRequest(action, body) {
      const state = active.get(body.run_id);
      if (!state || state.chat !== body.chat_id || state.cancelled || state.invalid) throw unavailable();
      // Pin the exact receipt we handed to the Host, including its operation,
      // binding and descriptor. The Host may retire a claim immediately after
      // accepting the result, before update's HTTP acknowledgement arrives.
      if (action === 'update' && body.kind === 'result') {
        const receipt = body.result.receipt;
        if (state.results.has(receipt.call_id)) throw unavailable();
        state.results.set(receipt.call_id, receipt);
      }
      const reply = await lease.executorRequest(action, body);
      if (action === 'update' && !state.cancelled) {
        state.review = body.kind === 'interaction' ? body.interaction : null;
      }
      return reply;
    },
  };
  const verifyRoot = async state => {
    const current = await resolveWorkspace(state.workspaceId);
    const stat = fs.statSync(state.root);
    if (closed || state.cancelled || state.invalid || current?.valid !== true || current.resolvedPath !== state.root
      || fs.realpathSync(state.root) !== state.root || stat.dev !== state.device || stat.ino !== state.inode) {
      throw unavailable();
    }
  };
  const tools = createPupuTools({ host, unchain: {
    async openboxTools(action, body) {
      if (action === 'call' || action === 'respond') {
        const state = active.get(body.operation_id);
        if (!state || state.binding.binding_id !== body.binding_id) throw unavailable();
        await verifyRoot(state);
      }
      return unchain.openboxTools(action, body);
    },
  } });
  async function release(state) {
    if (!state.cleanup) {
      state.cleanup = (async () => {
        state.review = null;
        try {
          if (state.worker) return await state.worker.settled();
          const result = await unchain.openboxTools('close', {
            binding_id: state.binding.binding_id, operation_id: state.id,
          });
          return result?.state === 'closed';
        } catch (_) { return false; }
      })();
    }
    const clean = await state.cleanup;
    if (clean) {
      active.delete(state.id);
      finished.set(state.id, state.chat);
      if (finished.size > 128) finished.delete(finished.keys().next().value);
    }
    return clean;
  }

  const selected = {
    ...lease,
    async allowsBuilderStart(run, body) {
      const state = active.get(run.run_id);
      if (state) await verifyRoot(state);
      return !closed && !!state && !state.cancelled && state.chat === run.chat_id && state.revision === run.revision_digest
        && isDeepStrictEqual(state.binding, body.tool_binding)
        && await lease.allowsBuilderStart(run, body) === true;
    },
    async onVerifiedRun(run, terminal) {
      const state = active.get(run.run_id);
      if (!state) return !!terminal && finished.get(run.run_id) === run.chat_id;
      if (state.cancelled || state.chat !== run.chat_id || state.invalid) return false;
      if (terminal) return release(state);
      if (!state.worker) state.worker = tools.attachBuilder({ engine: run.engine, chat_id: run.chat_id,
        run_id: run.run_id, binding: state.binding });
      return true;
    },
    async request(action, body) {
      const state = active.get(body.run_id);
      if (action === 'poll') {
        const poll = await lease.request(action, body);
        if (state && Array.isArray(poll?.tool_history)) {
          const terminal = ['completed', 'failed'].includes(poll.state);
          if ((terminal && poll.tool_history.length !== state.results.size)
            || poll.tool_history.some(item => !state.results.has(item?.call_id)
              || !isDeepStrictEqual(state.results.get(item.call_id), item.receipt))) {
            state.invalid = true;
            state.review = null;
            state.worker?.fence();
            throw unavailable();
          }
        }
        return poll;
      }
      if (action === 'respond' || action === 'question_respond' || action === 'start') {
        if (!state || state.chat !== body.chat_id) throw unavailable();
        await verifyRoot(state);
      }
      if (action !== 'cancel') return lease.request(action, body);
      if (!state || state.chat !== body.chat_id) return unknown;
      state.cancelled = true;
      state.worker?.fence();
      const [stop, cleanup] = await Promise.allSettled([lease.request(action, body), release(state)]);
      return stop.status === 'fulfilled' && cleanup.value === true ? stop.value : unknown;
    },
  };
  const runService = createCliBuilderRunService({ ledger, selectVerifiedHost: () => selected });
  const resolveSession = async request => {
    const id = request.resource_id;
    if (closed) throw unavailable();
    const prior = sessions.get(request.session_id);
    // Stop and read always address the originally admitted revision, even
    // when the definition was subsequently edited or removed.
    if (prior && !['start', 'open'].includes(request.op)) return prior;
    const saved = validateCliAuthoringReply({ id }, await loadAuthoring(id));
    const choice = saved.cli_harness;
    if (choice?.engine !== lease.engine || choice.workspace_ref || choice.credential_ref) throw unavailable();
    const session = { session_id: request.session_id || randomUUID(), resource_id: id,
      engine: choice.engine, actor_digest: actorDigest };
    const agentNodes = saved.resource.document.nodes.filter(node => node.type === 'agent');
    if (choice.schema === 'pupu.builder-cli-harness.v2' && agentNodes.length !== 1) throw unavailable();
    const config = agentNodes[0]?.config;
    const prompt = config?.kernel?.prompt ?? config?.kernel_draft?.prompt ?? '';
    if (choice.schema === 'pupu.builder-cli-harness.v2' && (typeof prompt !== 'string'
      || /\{\{#input\.(?!message#)[^#}]+#\}\}/.test(prompt))) throw unavailable();
    const resolved = { session, editToken: saved.resource.edit_token, revisionDigest: saved.authoring_digest, choice, prompt };
    if (request.op === 'open') {
      for (const item of sessions.values()) {
        if (item.session.resource_id !== id) continue;
        const last = ledger.listRuns(item.session)?.turns.at(-1);
        if (last && !['completed', 'failed', 'stopped', 'not_dispatched'].includes(last.state)) return item;
      }
      sessions.set(session.session_id, resolved);
      if (sessions.size > 128) sessions.delete(sessions.keys().next().value);
    }
    return resolved;
  };
  const prepareStart = async (request, session) => {
    if (Object.keys(request.inputs).join(',') !== 'message' || typeof request.inputs.message !== 'string'
      || !request.inputs.message.trim() || request.toolkits.length !== 1
      || !['core', 'CoreToolkit'].includes(request.toolkits[0]) || !request.workspace_id) throw unavailable();
    const held = ledger.listRuns(session);
    if (preparing.has(held.chat_id) || held.turns.some(t => t.request_id === request.request_id
      || !['completed', 'not_dispatched'].includes(t.state) || t.process_cleanup)) throw unavailable();
    preparing.add(held.chat_id);
    const id = randomUUID().replaceAll('-', '');
    let state;
    try {
      const root = await resolveWorkspace(request.workspace_id);
      if (root?.valid !== true || typeof root.resolvedPath !== 'string' || !path.isAbsolute(root.resolvedPath)
        || fs.realpathSync(root.resolvedPath) !== root.resolvedPath || !fs.statSync(root.resolvedPath).isDirectory()) throw unavailable();
      const { dev: device, ino: inode } = fs.statSync(root.resolvedPath);
      const prepared = await unchain.openboxTools('prepare', { chat_id: held.chat_id, operation_id: id,
        toolkit_ids: ['CoreToolkit'], workspace_roots: [root.resolvedPath] });
      if (typeof prepared?.binding_id !== 'string' || !/^[a-f0-9]{48}$/.test(prepared.binding_id)) throw unavailable();
      const scope = digest([session, policyDigest, bundleDigest, request.workspace_id, root.resolvedPath, prepared.descriptor_digest]);
      const binding = { schema: 'openbox.tools.binding.v2', binding_id: prepared.binding_id,
        revision: prepared.descriptor_digest, scope_digest: scope, tools: prepared.tools };
      state = { id, binding, chat: held.chat_id, results: new Map(),
        root: root.resolvedPath, workspaceId: request.workspace_id, device, inode };
      await verifyRoot(state);
      if (Object.keys(prepared).sort().join(',') !== 'binding_id,descriptor_digest,tools,unsupported'
        || !Array.isArray(prepared.unsupported) || !sha(binding.revision) || !Array.isArray(binding.tools)
        || !binding.tools.length || binding.tools.some(t => !coreNames.has(t.name)
          || !['core', 'CoreToolkit'].includes(t.toolkit_id))) throw unavailable();
      const current = await resolveSession(request);
      if (current.editToken !== request.expected_edit_token) throw unavailable();
      state.revision = current.revisionDigest;
      active.set(id, state);
      const firstTurn = !held.turns.some(turn => turn.state === 'completed');
      const instructions = current.choice.schema === 'pupu.builder-cli-harness.v2' && firstTurn
        ? current.prompt.replace(/\{\{#input\.message#\}\}/g, () => request.inputs.message) : '';
      const text = instructions ? `[Agent instructions]\n${instructions}\n\n[User message]\n${request.inputs.message}` : request.inputs.message;
      return { runId: id, turn: { revision_digest: state.revision, policy_digest: policyDigest,
        bundle_digest: bundleDigest, scope_digest: scope }, input: { text, tool_binding: binding,
          ...(current.choice.model_id ? { model_id: current.choice.model_id } : {}),
          ...(current.choice.reasoning_effort ? { reasoning_effort: current.choice.reasoning_effort } : {}) },
        async releaseUnused() {
          const run = ledger.queryRun({ ...session, chat_id: held.chat_id, run_id: id });
          if (!run?.dispatch_fenced || run.state === 'not_dispatched') await release(state);
        } };
    } catch (error) {
      if (state) await release(state);
      throw unavailable();
    } finally { preparing.delete(held.chat_id); }
  };
  const reviewPermission = (key, pending) => {
    const state = active.get(key.run_id);
    const item = state?.review;
    if (!item || state.invalid || state.cancelled || state.chat !== key.chat_id || item.id !== pending.id
      || item.tool !== pending.tool || !isDeepStrictEqual(item.arguments, pending.arguments)
      || item.interact_type !== pending.interact_type || !isDeepStrictEqual(item.interact_config, pending.interact_config)) return null;
    if (item.interact_type === 'code_diff') {
      const { operation, path: target, unified_diff, truncated, total_lines, displayed_lines } = item.interact_config;
      if (!['write', 'edit'].includes(item.tool) || !['create', 'edit'].includes(operation)
        || typeof target !== 'string' || !target || typeof unified_diff !== 'string'
        || typeof truncated !== 'boolean' || !Number.isSafeInteger(total_lines) || !Number.isSafeInteger(displayed_lines)
        || displayed_lines < 0 || displayed_lines > total_lines) return null;
      // Preserve the broker's actual preview, never a patch from the model.
      return { description: 'Review file changes', arguments: { path: target },
        diff: { operation, path: target, unified_diff, truncated, total_lines, displayed_lines } };
    }
    return { description: 'Review this workspace operation', arguments: item.arguments };
  };
  const command = createCliBuilderTestEntry({ ledger, runService, resolveSession, prepareStart, reviewPermission });
  return { command, async close() {
    closed = true;
    for (const state of active.values()) {
      state.cancelled = true;
      state.worker?.fence();
    }
    await Promise.all([...active.values()].map(release));
    tools.close();
    sessions.clear();
  } };
}

module.exports = { createBuilderTestRuntime };

const { createHash } = require('node:crypto');
const path = require('node:path');

const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === keys.slice().sort().join(',');
const ids = value => Array.isArray(value) && value.length <= 64 && new Set(value).size === value.length
  && value.every(id => typeof id === 'string' && id.length > 0 && id.length <= 160 && !/[\x00-\x1f\x7f]/.test(id));
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const delay = () => new Promise(resolve => setTimeout(resolve, 150));
const unavailable = () => new Error('OPENBOX_TOOLS_UNAVAILABLE');

function createPupuTools({ host, unchain, delegate, settings, runtime }) {
  const operations = new Map();
  // Share preparation and start as well as execution. A second IPC must not
  // replace an already dispatched binding while the first prepare awaits MCP.
  const replay = new Map();
  const retire = (key, op) => {
    if (operations.get(key) !== op) return;
    operations.delete(key);
    replay.set(key, op);
    while (replay.size > 256) replay.delete(replay.keys().next().value);
  };
  let closed = false;
  const rootsFor = selected => {
    const config = settings.getBootstrapSnapshot().namespaces?.runtime || {};
    const workspaces = Array.isArray(config.workspaces) ? config.workspaces : [];
    const roots = selected.map(id => {
      const row = workspaces.find(item => item?.id === id);
      if (typeof row?.path !== 'string' || !row.path.trim()) throw new Error('OPENBOX_WORKSPACE_UNAVAILABLE');
      return row.path.trim();
    });
    if (typeof config.workspace_root === 'string' && config.workspace_root.trim()) roots.push(config.workspace_root.trim());
    return [...new Set(roots)].map(root => {
      const result = runtime.validateWorkspaceRootPath(root);
      if (!result?.valid || !path.isAbsolute(result.resolvedPath)) throw new Error('OPENBOX_WORKSPACE_UNAVAILABLE');
      return result.resolvedPath;
    });
  };
  const sidecar = (op, action, body) => unchain.openboxTools(action, {
    binding_id: op.binding.binding_id, operation_id: op.run_id, ...body,
  });
  const control = (op, action, body = {}) => host.executorRequest(action, {
    chat_id: op.chat_id, run_id: op.run_id, ...body,
  }, op.engine);
  const finishCall = async (op, claim, snapshot) => {
    if (!['completed', 'failed', 'unknown'].includes(snapshot.state)) throw unavailable();
    const result = snapshot.result ?? { error: snapshot.error || (snapshot.state === 'unknown' ? 'Tool outcome unknown' : 'Tool execution failed') };
    const serialized = JSON.stringify(result);
    if (Buffer.byteLength(serialized) > 120000) throw new Error('Tool result requires an artifact reference');
    const tool = op.binding.tools.find(item => item.name === claim.name);
    const receipt = {
      schema: 'openbox.tool.receipt.v1', chat_id: op.chat_id, operation_id: op.run_id,
      call_id: claim.call_id, binding_id: op.binding.binding_id,
      descriptor_digest: op.binding.revision, toolkit_id: tool.toolkit_id, tool_name: tool.name,
      arguments_sha256: digest(claim.arguments), result_sha256: digest(result),
      status: snapshot.state, result,
    };
    const update = { claim_id: claim.claim_id, kind: 'result', result: {
      content: [{ type: 'text', text: serialized }],
      isError: snapshot.state !== 'completed' || result?.is_error === true || result?.denied === true, receipt,
    } };
    // The result appears as both MCP text and a receipt. Bound the actual wire
    // representation, including escaping, below the Host's 256 KiB limit.
    if (Buffer.byteLength(JSON.stringify({ chat_id: op.chat_id, run_id: op.run_id, ...update })) > 250000) {
      throw new Error('Tool result requires an artifact reference');
    }
    await control(op, 'update', update);
  };
  const execute = async (op, claim) => {
    if (!exact(claim, ['claim_id', 'chat_id', 'run_id', 'call_id', 'binding_id', 'name', 'arguments'])
      || claim.chat_id !== op.chat_id || claim.run_id !== op.run_id || claim.binding_id !== op.binding.binding_id
      || !op.binding.tools.some(tool => tool.name === claim.name)
      || !claim.arguments || typeof claim.arguments !== 'object' || Array.isArray(claim.arguments)) throw unavailable();
    const call = { call_id: claim.call_id, name: claim.name, arguments: claim.arguments };
    let snapshot = await sidecar(op, 'call', call);
    let interactionId;
    for (;;) {
      if (closed || op.stopped) throw new Error('Tool executor stopped');
      if (snapshot.call_id !== claim.call_id || snapshot.name !== claim.name) throw unavailable();
      if (['completed', 'failed', 'unknown'].includes(snapshot.state)) return finishCall(op, claim, snapshot);
      if (snapshot.state === 'waiting') {
        const item = snapshot.interaction;
        if (!item || typeof item.id !== 'string' || item.tool_name !== claim.name
          || !['permission', 'confirmation'].includes(item.kind)
          || !['confirmation', 'code_diff'].includes(item.interact_type || 'confirmation')) throw unavailable();
        if (item.id !== interactionId) {
          interactionId = item.id;
          await control(op, 'update', { claim_id: claim.claim_id, kind: 'interaction', interaction: {
            id: item.id, tool: claim.name, arguments: item.arguments || claim.arguments,
            interact_type: item.interact_type || 'confirmation', interact_config: item.interact_config || {},
          } });
        }
        const answer = await control(op, 'decision', { claim_id: claim.claim_id, interaction_id: item.id });
        if (answer.decision !== null) {
          if (!['allow', 'deny'].includes(answer.decision)) throw unavailable();
          await sidecar(op, 'respond', { call_id: claim.call_id, interaction_id: item.id, approved: answer.decision === 'allow' });
        }
      } else if (snapshot.state !== 'running') throw unavailable();
      await delay();
      snapshot = await sidecar(op, 'poll', { call_id: claim.call_id });
    }
  };
  const work = async op => {
    try {
      while (!closed && !op.stopped) {
        const { claim } = await control(op, 'claim');
        if (claim) {
          op.currentClaim = claim;
          await execute(op, claim);
          op.currentClaim = null;
        }
        const status = await host.request('poll', { chat_id: op.chat_id, run_id: op.run_id }, op.engine);
        if (['completed', 'failed', 'unknown'].includes(status.state)) break;
        await delay();
      }
    } catch (_error) {
      // A claimed call is never reclaimed or dispatched a second time.
      op.uncertain = true;
      if (op.currentClaim) await finishCall(op, op.currentClaim, { state: 'unknown', result: { error: 'Tool outcome unknown' } }).catch(() => {});
    } finally {
      op.stopped = true;
      await sidecar(op, 'close', {}).catch(() => {});
      retire(op.key, op);
    }
  };
  const request = async (action, payload, engine) => {
    if (payload && Object.hasOwn(payload, 'tool_binding')) throw unavailable();
    if (!payload || !Object.hasOwn(payload, 'tool_choice')) return delegate(action, payload, engine);
    if (closed || !host.pupuTools || action !== 'start' || !['codex', 'claude'].includes(engine)
      || !exact(payload.tool_choice, ['toolkit_ids', 'workspace_ids'])
      || !ids(payload.tool_choice.toolkit_ids) || !ids(payload.tool_choice.workspace_ids)
      || !payload.tool_choice.toolkit_ids.length || Object.hasOwn(payload, 'tool_id')) throw unavailable();
    const { tool_choice: choice, ...rest } = payload;
    const key = `${engine}:${payload.run_id}`;
    const intent = digest({ engine, ...payload });
    const existing = operations.get(key) || replay.get(key);
    if (existing) {
      if (existing.intent !== intent) throw unavailable();
      return existing.promise;
    }
    if (operations.size >= 256) throw unavailable();
    const op = { key, intent, engine, chat_id: payload.chat_id, run_id: payload.run_id, stopped: false };
    operations.set(key, op);
    op.promise = (async () => {
      let prepared;
      try {
        prepared = await unchain.openboxTools('prepare', {
          chat_id: payload.chat_id, operation_id: payload.run_id,
          toolkit_ids: choice.toolkit_ids, workspace_roots: rootsFor(choice.workspace_ids),
        });
        if (!exact(prepared, ['binding_id', 'descriptor_digest', 'tools', 'unsupported'])
          || typeof prepared.binding_id !== 'string' || !/^[0-9a-f]{48}$/.test(prepared.binding_id)
          || !/^[0-9a-f]{64}$/.test(prepared.descriptor_digest) || !Array.isArray(prepared.tools)
          || !prepared.tools.length || prepared.tools.length > 128 || !Array.isArray(prepared.unsupported)
          || prepared.tools.some(tool => !exact(tool, ['name', 'description', 'inputSchema', 'toolkit_id'])
            || !/^[A-Za-z0-9_-]{1,128}$/.test(tool.name) || typeof tool.description !== 'string' || Buffer.byteLength(tool.description) > 4096
            || typeof tool.toolkit_id !== 'string' || !tool.inputSchema || typeof tool.inputSchema !== 'object' || Array.isArray(tool.inputSchema))
          || new Set(prepared.tools.map(tool => tool.name)).size !== prepared.tools.length) throw unavailable();
        const binding = { schema: 'openbox.tools.binding.v1', binding_id: prepared.binding_id, revision: prepared.descriptor_digest, tools: prepared.tools };
        op.binding = binding;
        if (closed) throw unavailable();
        const result = await delegate(action, { ...rest, tool_binding: binding }, engine);
        op.worker = work(op);
        return { ...result, tool_capabilities: { descriptor_digest: prepared.descriptor_digest, unsupported: prepared.unsupported } };
      } catch (error) {
        op.stopped = true;
        if (typeof prepared?.binding_id === 'string' && /^[0-9a-f]{48}$/.test(prepared.binding_id)) {
          await unchain.openboxTools('close', { binding_id: prepared.binding_id, operation_id: payload.run_id }).catch(() => {});
        }
        retire(key, op);
        throw error;
      }
    })();
    return op.promise;
  };
  const close = () => {
    closed = true;
    for (const op of operations.values()) {
      op.stopped = true;
      if (op.binding) void sidecar(op, 'close', {}).catch(() => {});
    }
  };
  return { request, close };
}

module.exports = { createPupuTools };

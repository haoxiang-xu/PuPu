const { createHash } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { restoreVaultProjection } = require('./vault_projection');
const { createRunLedger } = require('./run_ledger');
const { isFreshHistory, matchesCompletedHistory } = require('./cold_history');

const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === keys.slice().sort().join(',');
const ids = value => Array.isArray(value) && value.length <= 64 && new Set(value).size === value.length
  && value.every(id => typeof id === 'string' && id.length > 0 && id.length <= 160 && !/[\x00-\x1f\x7f]/.test(id));
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const delay = () => new Promise(resolve => setTimeout(resolve, 150));
const unavailable = () => new Error('OPENBOX_TOOLS_UNAVAILABLE');

function createPupuTools({ host, unchain, delegate, settings, runtime, memoryVaultService, isCancelled = () => false, recordEffectProvenance, realpath = fs.realpathSync }) {
  const operations = new Map();
  // Per-chat scope and cleanup fences are active only with a negotiated Host.
  const sessions = new Map();
  // Share preparation and start as well as execution. A second IPC must not
  // replace an already dispatched binding while the first prepare awaits MCP.
  const replay = new Map();
  let ledger;
  const coldContext = async engine => {
    if (!host.pupuToolsColdRequested) return null;
    if (typeof host.ensurePupuToolsCapabilities !== 'function' || typeof host.getColdAuthority !== 'function') throw unavailable();
    await host.ensurePupuToolsCapabilities(engine);
    if (!host.pupuToolsColdResume) throw unavailable();
    const authority = host.getColdAuthority(engine);
    if (!authority?.principal?.profile || authority.provider?.engine !== engine) throw unavailable();
    if (!ledger) ledger = createRunLedger(authority.principal.profile);
    return { authority, ledger };
  };
  const cancelPendingVault = op => {
    const v = op.vaultPending;
    if (!v) return;
    op.vaultPending = null;
    const reason = 'operation_closed';
    const operation_id = `vault_cancel_${digest({ intent_id: v.intent_id, interaction_id: v.interaction_id, reason })}`;
    try {
      const cancelled = memoryVaultService.cancelUseIntent({ version: 1, operation_id, intent_id: v.intent_id,
        owner_chat_id: v.owner_chat_id, session_id: v.session_id, attempt_id: v.attempt_id,
        run_id: v.run_id, call_id: v.call_id, interaction_id: v.interaction_id, reason_code: reason });
      if (!['cancelled', 'denied'].includes(cancelled?.status)) op.uncertain = true;
    } catch (_) { op.uncertain = true; }
  };
  const retire = (key, op) => {
    if (operations.get(key) !== op) return;
    operations.delete(key);
    replay.set(key, op);
    while (replay.size > 256) {
      const evictable = [...replay].find(([, value]) => !value.ambiguousStart);
      if (!evictable) break;
      replay.delete(evictable[0]);
    }
  };
  let closed = false;
  const waitForCleanup = worker => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(unavailable()), 5000);
    Promise.resolve(worker).then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
  const rootsFor = selected => {
    const config = settings.getBootstrapSnapshot().namespaces?.runtime || {};
    const workspaces = Array.isArray(config.workspaces) ? config.workspaces : [];
    const roots = selected.map(id => {
      const row = workspaces.find(item => item?.id === id);
      if (typeof row?.path !== 'string' || !row.path.trim()) throw new Error('OPENBOX_WORKSPACE_UNAVAILABLE');
      return row.path.trim();
    });
    if (typeof config.workspace_root === 'string' && config.workspace_root.trim()) roots.push(config.workspace_root.trim());
    const canonicalRoots = roots.map(root => {
      const result = runtime.validateWorkspaceRootPath(root);
      if (!result?.valid || !path.isAbsolute(result.resolvedPath)) throw new Error('OPENBOX_WORKSPACE_UNAVAILABLE');
      let canonical;
      try { canonical = realpath(result.resolvedPath); } catch (_) { throw new Error('OPENBOX_WORKSPACE_UNAVAILABLE'); }
      if (typeof canonical !== 'string' || !path.isAbsolute(canonical)) throw new Error('OPENBOX_WORKSPACE_UNAVAILABLE');
      return canonical;
    });
    return [...new Set(canonicalRoots)];
  };
  const callTools = (version, action, body) => version === 2 ? unchain.openboxTools(action, body, 2) : unchain.openboxTools(action, body);
  const sidecar = (op, action, body) => callTools(op.toolVersion, action, {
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
    let projected = serialized;
    let invalidResource = false;
    if (receipt.tool_name === 'skill_resource_read' && snapshot.state === 'completed') {
      if (!exact(result, ['content_base64', 'path', 'sha256', 'size']) || typeof result.path !== 'string'
        || typeof result.content_base64 !== 'string' || !Number.isSafeInteger(result.size) || result.size < 0
        || typeof result.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(result.sha256)) {
        invalidResource = true;
      } else {
        const bytes = Buffer.from(result.content_base64, 'base64');
        invalidResource = bytes.toString('base64') !== result.content_base64 || bytes.length !== result.size
          || createHash('sha256').update(bytes).digest('hex') !== result.sha256;
        if (!invalidResource) {
          try {
            const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            projected = decoded.includes('\0') ? `Binary resource (base64): ${result.content_base64}` : decoded;
          } catch (_) { projected = `Binary resource (base64): ${result.content_base64}`; }
        }
      }
      if (invalidResource) projected = 'Skill resource failed integrity validation.';
    }
    const update = { claim_id: claim.claim_id, kind: 'result', result: {
      content: [{ type: 'text', text: projected }],
      isError: invalidResource || snapshot.state !== 'completed' || result?.is_error === true || result?.denied === true, receipt,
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
    const descriptor = op.binding.tools.find(item => item.name === claim.name);
    const effectKind = op.toolVersion === 2 && claim.name === 'shell' && ['core', 'CoreToolkit'].includes(descriptor.toolkit_id) ? 'shell'
      : op.toolVersion === 2 && descriptor.toolkit_id.startsWith('mcp.') ? 'mcp' : null;
    const secretCandidate = Object.hasOwn(claim.arguments, 'secret_env') || Object.hasOwn(claim.arguments, 'secret_stdin')
      || Object.entries(descriptor.inputSchema?.properties || {}).some(([key, value]) => value?.['x-pupu-secret'] === true && Object.hasOwn(claim.arguments, key));
    if (secretCandidate) { op.vaultProjections ||= new Map(); op.vaultProjections.set(claim.call_id, {schema:'openbox.vault-call-unavailable.v1'}); }
    let snapshot = await sidecar(op, 'call', call);
    let interactionId;
    let effectDecision = false;
    let vaultTouched = false;
    const respondedInteractions = new Set();
    for (;;) {
      if (closed || op.stopped) throw new Error('Tool executor stopped');
      if (snapshot.call_id !== claim.call_id || snapshot.name !== claim.name) throw unavailable();
      if (['completed', 'failed', 'unknown'].includes(snapshot.state)) {
        if (vaultTouched && (!exact(snapshot.result, ['ok', 'status']) || snapshot.result.ok !== true || snapshot.result.status !== 'complete')
          && (!exact(snapshot.result, ['ok', 'status', 'error']) || snapshot.result.ok !== false || snapshot.result.status !== 'failed' || snapshot.result.error !== 'vault_sink_failed')
          && (!exact(snapshot.result, ['ok', 'denied', 'error']) || snapshot.result.ok !== false || snapshot.result.denied !== true || snapshot.result.error !== 'vault_use_denied')) throw new Error('Vault outcome unknown');
        if (effectKind && !effectDecision && !(vaultTouched && snapshot.result?.denied === true)) throw new Error('Effect outcome unknown without approval');
        const unknown = snapshot.state === 'unknown' || (claim.name === 'skill_script_run' && snapshot.result?.status === 'unknown');
        if (unknown) {
          // Fence before notifying Host: even a completed-state wrapper can carry
          // an indeterminate script result. Never execute or acknowledge it twice.
          op.uncertain = true;
          op.currentClaim = null;
          await finishCall(op, claim, { ...snapshot, state:'unknown' });
          throw new Error('Tool outcome unknown');
        }
        const failed = claim.name === 'skill_script_run' && snapshot.result?.status === 'failed';
        if (vaultTouched) op.vaultPending = null;
        return finishCall(op, claim, (failed || (vaultTouched && snapshot.result?.status === 'failed')) ? { ...snapshot, state:'failed' } : snapshot);
      }
      if (snapshot.state === 'waiting') {
        const item = snapshot.interaction;
        if (item?.vault_use) {
          const v = item.vault_use, owner = item.ownership;
          if (!op.vaultEnabled || !exact(item, ['id', 'kind', 'tool_name', 'description', 'vault_use', 'ownership', 'audit_arguments', 'arguments_projection'])
            || item.kind !== 'permission' || typeof item.tool_name !== 'string' || typeof item.description !== 'string' || item.description.length > 4096
            || !exact(v, ['intent_id', 'interaction_id', 'operation_id', 'owner_chat_id', 'session_id', 'attempt_id', 'run_id', 'call_id'])
            || !exact(owner, ['engine', 'owner_chat_id', 'operation_id', 'binding_id', 'session_id', 'attempt_id', 'run_id', 'call_id'])
            || Object.values(v).some(value => typeof value !== 'string' || !value || value.length > 256)
            || item.id !== v.interaction_id || owner.engine !== op.engine || owner.owner_chat_id !== op.chat_id
            || owner.operation_id !== op.run_id || owner.binding_id !== op.binding.binding_id || owner.call_id !== claim.call_id
            || ['owner_chat_id', 'session_id', 'attempt_id', 'run_id', 'call_id'].some(key => owner[key] !== v[key])) throw unavailable();
          if (respondedInteractions.has(item.id)) throw new Error('Stale approval');
          if (item.id !== interactionId) {
            const bound = memoryVaultService.bindPreparedUseIntent(v);
            if (bound?.handled !== true || bound?.bound !== true) throw unavailable();
            op.vaultPending = v;
            const preview = memoryVaultService.registerOpenboxUseIntent({ binding: v, audit_arguments: item.audit_arguments });
            const alias = preview?.kind === 'mcp' ? `mcp_${createHash('sha256').update(JSON.stringify([preview.toolkit_id,preview.tool_name])).digest('hex').slice(0,40)}` : null;
            if (!preview || (preview.kind === 'shell' && (effectKind !== 'shell' || item.tool_name !== claim.name || preview.command !== claim.arguments.command))
              || (preview.kind === 'mcp' && (effectKind !== 'mcp' || preview.toolkit_id !== descriptor.toolkit_id || preview.tool_name !== item.tool_name || alias !== claim.name))
              || !['shell', 'mcp'].includes(preview.kind)) throw unavailable();
            const restored = restoreVaultProjection(item.arguments_projection, preview, claim.arguments);
            if (JSON.stringify(restored) !== JSON.stringify(claim.arguments)) throw unavailable();
            op.vaultProjections ||= new Map();
            op.vaultProjections.set(claim.call_id, item.arguments_projection);
            op.vaultApprovalCalls ||= new Map();
            op.vaultApprovalCalls.set(item.id, claim.call_id);
            vaultTouched = true;
            interactionId = item.id;
            await control(op, 'update', { claim_id: claim.claim_id, kind: 'interaction', interaction: {
              id: item.id, tool: claim.name, arguments: { ...Object.fromEntries(Object.entries(preview).filter(([key]) => key !== 'secret_fields')), fields: preview.secret_fields }, interact_type: 'confirmation', interact_config: {
                openbox_effect_scope: {version:1,kind:preview.kind,boundary:'host_process',workspace_is_sandbox:false,toolkit_id:descriptor.toolkit_id},
              },
            } });
          }
          const answer = await control(op, 'decision', { claim_id: claim.claim_id, interaction_id: item.id });
          if (answer.decision !== null) {
            if (closed || op.stopped || op.vaultPending?.intent_id !== v.intent_id || op.vaultPending?.interaction_id !== v.interaction_id) throw new Error('Tool executor stopped');
            const proof = op.vaultDecisions?.get(item.id);
            if (!proof || answer.decision !== proof.effective) throw unavailable();
            if (answer.decision === 'deny') op.vaultPending = null; // Sidecar owns explicit-denial cancellation.
            respondedInteractions.add(item.id);
            const ack = await sidecar(op, 'respond', { call_id: claim.call_id, interaction_id: item.id, approved: answer.decision === 'allow' });
            if (!exact(ack, ['call_id', 'name', 'state']) || ack.call_id !== claim.call_id || ack.name !== claim.name || ack.state !== 'running') throw new Error('Vault decision acknowledgement unknown');
            // The accepted bound native decision authorizes this exact effect.
            // Keep the private identity until terminal cleanup so close can
            // revoke an approved intent that has not begun executing.
            effectDecision = true;
          }
          await delay();
          snapshot = await sidecar(op, 'poll', { call_id: claim.call_id });
          continue;
        }
        if (!item || typeof item.id !== 'string' || item.tool_name !== claim.name
          || !['permission', 'confirmation'].includes(item.kind)
          || !['confirmation', 'code_diff'].includes(item.interact_type || 'confirmation')) throw unavailable();
        if (respondedInteractions.has(item.id)) throw new Error('Stale approval');
        if (effectKind) {
          const scope = item.interact_config?.openbox_effect_scope;
          if (!exact(scope, ['version', 'kind', 'boundary', 'workspace_is_sandbox', 'toolkit_id'])
            || scope.version !== 1 || scope.kind !== effectKind || scope.boundary !== 'host_process'
            || scope.workspace_is_sandbox !== false || scope.toolkit_id !== descriptor.toolkit_id) throw unavailable();
        }
        if (item.id !== interactionId) {
          interactionId = item.id;
          await control(op, 'update', { claim_id: claim.claim_id, kind: 'interaction', interaction: {
            id: item.id, tool: claim.name, arguments: item.arguments || claim.arguments,
            interact_type: item.interact_type || 'confirmation', interact_config: item.interact_config || {},
          } });
        }
        const answer = await control(op, 'decision', { claim_id: claim.claim_id, interaction_id: item.id });
        if (answer.decision !== null) {
          if (closed || op.stopped) throw new Error('Tool executor stopped');
          if (!['allow', 'deny'].includes(answer.decision)) throw unavailable();
          respondedInteractions.add(item.id);
          await sidecar(op, 'respond', { call_id: claim.call_id, interaction_id: item.id, approved: answer.decision === 'allow' });
          effectDecision = true;
        }
      } else if (snapshot.state !== 'running') throw unavailable();
      await delay();
      snapshot = await sidecar(op, 'poll', { call_id: claim.call_id });
    }
  };
  const work = async op => {
    let completed = false;
    try {
      if (op.cold && !op.nativeAccepted) {
        const deadline = Date.now() + 120000;
        while (!closed && !op.stopped && !op.nativeAccepted) {
          let status;
          try { status = await host.request('poll', { chat_id:op.chat_id, run_id:op.run_id }, op.engine); } catch (_) { /* Host may still be loading */ }
          if (typeof status?.thread_id === 'string' && status.thread_id.length > 0 && status.thread_id.length <= 160
            && !/[\x00-\x1f\x7f]/.test(status.thread_id) && ['running','approval','question','completed','failed','unknown'].includes(status.state)) {
            if (op.priorHead && status.thread_id !== op.priorHead.sid) {
              op.uncertain = true;
              await delegate('cancel', {chat_id:op.chat_id,run_id:op.run_id}, op.engine).catch(() => {});
              throw unavailable();
            }
            op.cold.ledger.accepted(op.ledgerKey, status.thread_id);
            op.nativeAccepted = true;
            if (op.session) op.session.threadId = status.thread_id;
            if (status.state === 'completed') { completed = true; return; }
            if (['failed', 'unknown'].includes(status.state)) { op.uncertain = true; throw unavailable(); }
            break;
          }
          if (Date.now() >= deadline) {
            op.uncertain = true;
            await delegate('cancel', {chat_id:op.chat_id,run_id:op.run_id}, op.engine).catch(() => {});
            throw unavailable();
          }
          await delay();
        }
      }
      while (!closed && !op.stopped) {
        let claim;
        try {
          ({ claim } = await control(op, 'claim'));
        } catch (error) {
          // Host may retire the broker immediately after a terminal turn,
          // before this worker's next claim. Only its authoritative terminal
          // poll can distinguish that race from an indeterminate failure.
          if (op.currentClaim) throw error;
          let terminal = false;
          for (let attempt = 0; attempt < 4; attempt += 1) {
            const status = await host.request('poll', { chat_id: op.chat_id, run_id: op.run_id }, op.engine);
            if (['completed', 'failed'].includes(status?.state)) { terminal = true; completed = status.state === 'completed'; break; }
            if (status?.state !== 'running' || attempt === 3) break;
            await delay();
          }
          if (terminal) break;
          throw error;
        }
        if (claim) {
          if (op.stopped || closed) break;
          op.currentClaim = claim;
          await execute(op, claim);
          op.currentClaim = null;
        }
        const status = await host.request('poll', { chat_id: op.chat_id, run_id: op.run_id }, op.engine);
        if (['completed', 'failed', 'unknown'].includes(status.state)) {
          completed = status.state === 'completed';
          if (status.state === 'unknown') op.uncertain = true;
          break;
        }
        await delay();
      }
    } catch (_error) {
      // A claimed call is never reclaimed or dispatched a second time.
      op.uncertain = true;
      if (op.currentClaim) await finishCall(op, op.currentClaim, { state: 'unknown', result: { error: 'Tool outcome unknown' } }).catch(() => {});
    } finally {
      op.stopped = true;
      cancelPendingVault(op);
      try {
        const cleanup = await sidecar(op, 'close', {});
        if (cleanup?.state !== 'closed') op.uncertain = true;
        else op.closeConfirmed = true;
      } catch (_) { op.uncertain = true; }
      if (op.cold && !op.stoppedByUser) {
        try { op.cold.ledger.transition(op.ledgerKey, completed && !op.uncertain ? 'completed' : 'unknown'); }
        catch (_) { op.uncertain = true; }
      }
      if (op.session && op.uncertain) op.session.blocked = true;
      retire(op.key, op);
    }
  };
  const request = async (action, payload, engine) => {
    const fenced = operations.get(`${engine}:${payload?.run_id}`) || replay.get(`${engine}:${payload?.run_id}`);
    if (fenced?.ambiguousStart && ['respond', 'question_respond'].includes(action)) throw unavailable();
    if (fenced?.ambiguousStart && action === 'poll') {
      if (fenced.chat_id !== payload?.chat_id) throw unavailable();
      // Read the original Host operation once. Its reply cannot prove the
      // lost Start or sidecar cleanup outcome, so never expose its cards.
      try { await delegate('poll', { chat_id:fenced.chat_id, run_id:fenced.run_id }, engine); } catch (_) { /* remain fenced */ }
      return { state:'unknown', text:'', approval:null, approval_history:[], tool_history:[], error:'Start outcome is unknown' };
    }
    if (host.pupuToolsColdRequested && ['respond', 'question_respond'].includes(action)) {
      const owned = operations.get(`${engine}:${payload?.run_id}`);
      if (!owned || owned.chat_id !== payload?.chat_id || !owned.nativeAccepted || owned.stopped || closed) throw unavailable();
    }
    if (action === 'respond') {
      const op = operations.get(`${engine}:${payload?.run_id}`);
      if (op?.vaultPending?.interaction_id === payload?.approval_id && op.chat_id === payload?.chat_id) {
        if (!exact(payload, ['chat_id','run_id','approval_id','decision']) || !['allow','deny'].includes(payload.decision) || op.stopped || closed) throw unavailable();
        const prior = op.vaultDecisions?.get(payload.approval_id);
        if (prior) {
          if (prior.requested !== payload.decision) throw unavailable();
          return prior.promise;
        }
        const decision = { id:payload.approval_id, requested:payload.decision, effective:null };
        if (!op.vaultDecisions) op.vaultDecisions = new Map();
        op.vaultDecisions.set(payload.approval_id, decision);
        decision.promise = (async () => {
          const confirmed = await memoryVaultService.confirmBoundUseIntent({ interactionId:payload.approval_id, rendererApproved:payload.decision === 'allow' });
          if (confirmed?.handled !== true || typeof confirmed.approved !== 'boolean' || op.stopped || closed || op.vaultPending?.interaction_id !== payload.approval_id) throw unavailable();
          decision.effective = confirmed.approved ? 'allow' : 'deny';
          const result = await delegate('respond', {...payload,decision:decision.effective}, engine);
          return {...result,effective_decision:decision.effective};
        })();
        return decision.promise;
      }
    }
    if (action === 'cancel') {
      const candidate = operations.get(`${engine}:${payload?.run_id}`) || replay.get(`${engine}:${payload?.run_id}`);
      const op = candidate && (operations.get(candidate.key) === candidate || candidate.ambiguousStart) ? candidate : null;
      if (!op && host.pupuToolsColdRequested) {
        try {
          const cold = await coldContext(engine), key = { engine, chat_id:payload?.chat_id, run_id:payload?.run_id };
          const record = cold.ledger.read(key);
          if (!record) throw unavailable();
          if (!['stopped', 'completed', 'not_dispatched', 'stop_requested'].includes(record.state)) cold.ledger.transition(key, 'stop_requested');
          const result = await delegate('cancel', { chat_id:key.chat_id, run_id:key.run_id }, engine);
          if (!exact(result,['schema','status','cleanup','effects']) || result.schema !== 'openbox.offline.cancel.v1'
            || !['cancelled','already_terminal','unavailable','unknown'].includes(result.status)
            || !['confirmed','unconfirmed','not_applicable'].includes(result.cleanup) || !['unknown','unchanged'].includes(result.effects)) throw unavailable();
          // The previous Main's sidecar lease cleanup cannot be inferred from
          // the new Host's cancellation receipt.
          return {schema:'openbox.offline.cancel.v1',status:'unknown',cleanup:'unconfirmed',effects:'unknown'};
        } catch (_) { return {schema:'openbox.offline.cancel.v1',status:'unknown',cleanup:'unconfirmed',effects:'unknown'}; }
      }
      if (!op || op.chat_id !== payload?.chat_id || !host.pupuToolsCancel) return {schema:'openbox.offline.cancel.v1',status:'unavailable',cleanup:'not_applicable',effects:'unchanged'};
      op.stopped = true;
      op.stoppedByUser = true;
      if (op.cold) { try {
        if (op.cold.ledger.read(op.ledgerKey)?.state !== 'stop_requested') op.cold.ledger.transition(op.ledgerKey, 'stop_requested');
      } catch (_) { op.uncertain = true; } }
      cancelPendingVault(op);
      // Dispatch the Host stop before waiting for any sidecar or start work.
      const hostStop = op.dispatched
        ? Promise.resolve().then(() => delegate('cancel', {chat_id:op.chat_id,run_id:op.run_id}, engine)).catch(() => null)
        : Promise.resolve(null);
      let sidecarFenced = false;
      if (op.binding && op.toolVersion === 2) {
        try { const r = await sidecar(op,'cancel',{}); sidecarFenced = ['cancelling','cancelled'].includes(r?.state); } catch (_) {}
      }
      // A cold load can keep start pending; send Stop without waiting for the
      // start response or executor worker to exist.
      const result = await hostStop;
      try { await waitForCleanup(op.promise); } catch (_) {}
      if (!op.binding || !op.worker) return {schema:'openbox.offline.cancel.v1',status:'unknown',cleanup:'unconfirmed',effects:op.dispatched ? 'unknown' : 'unchanged'};
      try { await waitForCleanup(op.worker); } catch (_) { op.uncertain=true; }
      if (op.toolVersion === 1 && op.closeConfirmed) sidecarFenced = true;
      if (!sidecarFenced || op.uncertain || !exact(result,['schema','status','cleanup','effects']) || result.schema !== 'openbox.offline.cancel.v1'
        || !['cancelled','already_terminal','unavailable','unknown'].includes(result.status) || !['confirmed','unconfirmed','not_applicable'].includes(result.cleanup)
        || !['unknown','unchanged'].includes(result.effects)) return {schema:'openbox.offline.cancel.v1',status:'unknown',cleanup:'unconfirmed',effects:'unknown'};
      return result;
    }
    if (payload && Object.hasOwn(payload, 'tool_binding')) throw unavailable();
    if (!payload || !Object.hasOwn(payload, 'tool_choice')) {
      if (host.pupuToolsColdRequested && action === 'start') throw unavailable();
      if (host.pupuToolsMultiturn && action === 'start' && sessions.has(payload?.chat_id)) throw unavailable();
      let durableRecord;
      if (host.pupuToolsColdRequested && action === 'poll') {
        const cold = await coldContext(engine);
        durableRecord = cold.ledger.read({ engine, chat_id:payload?.chat_id, run_id:payload?.run_id });
        if (!durableRecord) throw unavailable();
        if (durableRecord.state === 'not_dispatched') throw new Error('OPENBOX_RUN_NOT_DISPATCHED');
      }
      let result = await delegate(action, payload, engine);
      const op = action === 'poll' ? (operations.get(`${engine}:${payload?.run_id}`) || replay.get(`${engine}:${payload?.run_id}`)) : null;
      if (host.pupuToolsColdRequested && op && !op.nativeAccepted && !op.stopped) return { state:'running', text:'', approval:null, approval_history:[], tool_history:[] };
      if (host.pupuToolsMultiturn && op?.session && ['completed', 'failed', 'unknown'].includes(result?.state)) {
        try { await waitForCleanup(op.worker); } catch (_) { op.uncertain = true; op.session.blocked = true; }
        if (op.uncertain) result = { ...result, state: 'unknown', error: 'Tool execution or cleanup outcome is unknown' };
      }
      if (durableRecord && !op && (durableRecord.state !== 'completed' || result?.state !== 'completed' || result?.thread_id !== durableRecord.sid)) {
        // A new Main cannot own the old lease or approvals; do not expose
        // interactions that no executor can safely answer.
        return { state:'unknown', text:'', approval:null, approval_history:[], tool_history:[], error:'Tool execution or cleanup outcome is unknown' };
      }
      if (op?.vaultProjections?.size) {
        const project = item => {
          const callId = item?.call_id || op.vaultApprovalCalls?.get(item?.id);
          const projection = op.vaultProjections.get(callId);
          if (!projection) return item;
          const { arguments: _privateArguments, ...safe } = item;
          return { ...safe, call_id: callId, vault_arguments: projection };
        };
        return { ...result, ...(result.tool_history ? { tool_history: result.tool_history.map(project) } : {}),
          ...(result.approval_history ? { approval_history: result.approval_history.map(project) } : {}),
          ...(result.approval ? { approval: { ...project(result.approval), ...(op.vaultApprovalCalls?.has(result.approval.id) ? { vault_preview: result.approval.arguments } : {}) } } : {}) };
      }
      return result;
    }
    if (closed || !host.pupuTools || action !== 'start' || !['codex', 'claude'].includes(engine)
      || !exact(payload.tool_choice, ['toolkit_ids', 'workspace_ids'])
      || !ids(payload.tool_choice.toolkit_ids) || !ids(payload.tool_choice.workspace_ids)
      || (!payload.tool_choice.toolkit_ids.length && !payload.skill_lease_id) || Object.hasOwn(payload, 'tool_id')) throw unavailable();
    const { tool_choice: choice, skill_lease_id: skillLeaseId, ...rest } = payload;
    const key = `${engine}:${payload.run_id}`;
    const intent = digest({ engine, ...payload });
    const existing = operations.get(key) || replay.get(key);
    if (existing) {
      if (existing.intent !== intent) throw unavailable();
      return existing.promise;
    }
    if (typeof host.ensurePupuToolsCapabilities === 'function') {
      try { await host.ensurePupuToolsCapabilities(engine); } catch (_) { throw unavailable(); }
      const raced = operations.get(key) || replay.get(key);
      if (raced) {
        if (raced.intent !== intent) throw unavailable();
        return raced.promise;
      }
    }
    const cold = host.pupuToolsColdRequested ? await coldContext(engine) : null;
    const ledgerKey = { engine, chat_id: payload.chat_id, run_id: payload.run_id };
    let priorHead = null;
    if (cold) {
      if (Boolean(skillLeaseId) !== Boolean(rest.skill_snapshot)) throw unavailable();
      const existingRecord = cold.ledger.read(ledgerKey);
      if (existingRecord) {
        cold.ledger.reserve(ledgerKey, intent); // checks the original intent
        throw new Error('OPENBOX_RUN_RECONCILE_REQUIRED');
      }
      priorHead = cold.ledger.head(engine, payload.chat_id);
      const cleanRuns = cold.ledger.notDispatchedAfterHead(engine, payload.chat_id);
      if (!cold.ledger.reserve(ledgerKey, intent).fresh) throw new Error('OPENBOX_RUN_RECONCILE_REQUIRED');
      try {
        if (typeof unchain.openboxOfflineHistory !== 'function') throw unavailable();
        const history = await unchain.openboxOfflineHistory({ chatId: payload.chat_id });
        const historyKey = { chat_id: payload.chat_id, run_id: payload.run_id, engine, text: payload.text,
          tool_choice: choice, model_id: payload.model_id, reasoning_effort: payload.reasoning_effort,
          skill_snapshot:rest.skill_snapshot, skill_lease_id:skillLeaseId };
        if (!(priorHead ? matchesCompletedHistory(history, historyKey, priorHead, cleanRuns) : isFreshHistory(history, historyKey, cleanRuns))) throw unavailable();
        if (priorHead) {
          const previous = await delegate('poll', { chat_id: payload.chat_id, run_id: priorHead.run_id }, engine);
          if (previous?.state !== 'completed' || previous.thread_id !== priorHead.sid) throw unavailable();
        }
        if (closed || isCancelled(payload,engine)) throw new Error('OPENBOX_STOPPED_BEFORE_DISPATCH');
      } catch (error) {
        try { cold.ledger.transition(ledgerKey, 'not_dispatched'); } catch (_) { /* remain fenced */ }
        throw error;
      }
    }
    const rejectBeforeDispatch = error => {
      if (cold) { try { cold.ledger.transition(ledgerKey, 'not_dispatched'); } catch (_) { /* remain fenced */ } }
      throw error;
    };
    if (isCancelled(payload,engine)) rejectBeforeDispatch(new Error('OPENBOX_STOPPED_BEFORE_DISPATCH'));
    if (operations.size >= 256 || [...replay.values()].filter(value => value.ambiguousStart).length >= 256) rejectBeforeDispatch(unavailable());
    const sessionKey = payload.chat_id;
    let session;
    if (host.pupuToolsMultiturn) {
      session = sessions.get(sessionKey) || { engine, pending: false, blocked: false, scope: null, active: null };
      if (session.engine !== engine || session.pending || session.blocked) rejectBeforeDispatch(unavailable());
      session.pending = true;
      sessions.set(sessionKey, session);
    }
    const op = { key, intent, engine, chat_id: payload.chat_id, run_id: payload.run_id, stopped: false, session, cold, ledgerKey, priorHead };
    operations.set(key, op);
    op.promise = (async () => {
      let prepared;
      let delegated = false;
      try {
        if (session?.active) {
          await waitForCleanup(session.active.worker);
          if (session.blocked || session.active.uncertain) throw unavailable();
        }
        const roots = rootsFor(choice.workspace_ids);
        const scope = digest({ engine, toolkit_ids: choice.toolkit_ids, workspace_ids: choice.workspace_ids, roots });
        if (session?.scope && session.scope !== scope) throw unavailable();
        let features;
        try { features = await unchain.openboxFeatures?.(); } catch (_) { /* older sidecar */ }
        op.toolVersion = features?.tool_execution === 2 ? 2 : 1;
        if (cold && op.toolVersion !== 2) throw unavailable();
        if (session?.toolVersion && session.toolVersion !== op.toolVersion) throw new Error('OPENBOX_TOOL_SESSION_RESTART_REQUIRED');
        if (op.toolVersion === 1 && choice.toolkit_ids.some(id => !['core', 'CoreToolkit'].includes(id))) throw unavailable();
        if (op.toolVersion === 2 && choice.toolkit_ids.some(id => !['core', 'CoreToolkit'].includes(id) && !id.startsWith('mcp.'))) throw unavailable();
        op.vaultEnabled = op.toolVersion === 2 && features?.vault_execution === 1 && typeof memoryVaultService?.bindPreparedUseIntent === 'function' && typeof memoryVaultService?.registerOpenboxUseIntent === 'function' && typeof memoryVaultService?.confirmBoundUseIntent === 'function' && typeof memoryVaultService?.cancelUseIntent === 'function';
        const effectPolicy = { version: 1, shell: choice.toolkit_ids.some(id => ['core', 'CoreToolkit'].includes(id)), mcp: choice.toolkit_ids.some(id => id.startsWith('mcp.')), vault: op.vaultEnabled };
        prepared = await callTools(op.toolVersion, 'prepare', {
          chat_id: payload.chat_id, operation_id: payload.run_id,
          toolkit_ids: choice.toolkit_ids, workspace_roots: roots,
          ...(op.toolVersion === 2 ? { engine, effect_policy: effectPolicy } : {}),
          ...(skillLeaseId ? { skill_lease_id: skillLeaseId } : {}),
        });
        if (!exact(prepared, op.toolVersion === 2 ? ['binding_id', 'descriptor_digest', 'tools', 'unsupported', 'presentation'] : ['binding_id', 'descriptor_digest', 'tools', 'unsupported'])
          || typeof prepared.binding_id !== 'string' || !/^[0-9a-f]{48}$/.test(prepared.binding_id)
          || !/^[0-9a-f]{64}$/.test(prepared.descriptor_digest) || !Array.isArray(prepared.tools)
          || !prepared.tools.length || prepared.tools.length > 128 || !Array.isArray(prepared.unsupported)
          || prepared.tools.some(tool => !exact(tool, ['name', 'description', 'inputSchema', 'toolkit_id'])
            || !/^[A-Za-z0-9_-]{1,128}$/.test(tool.name) || typeof tool.description !== 'string' || Buffer.byteLength(tool.description) > 4096
            || typeof tool.toolkit_id !== 'string' || !tool.inputSchema || typeof tool.inputSchema !== 'object' || Array.isArray(tool.inputSchema))
          || new Set(prepared.tools.map(tool => tool.name)).size !== prepared.tools.length) throw unavailable();
        if (op.toolVersion === 2) {
          if (!Array.isArray(prepared.presentation) || prepared.presentation.length > 128 || prepared.presentation.some(item => !exact(item,['name','toolkit_id','server_name','tool_name'])
            || !['name','toolkit_id','server_name','tool_name'].every(k => typeof item[k] === 'string' && item[k].length > 0 && Buffer.byteLength(item[k]) <= 512 && !/[\x00-\x1f\x7f]/.test(item[k]))
            || !/^mcp\.[A-Za-z0-9._:-]{1,250}$/.test(item.toolkit_id) || !/^[A-Za-z0-9._:-]{1,128}$/.test(item.tool_name)
            || item.name !== `mcp_${createHash('sha256').update(JSON.stringify([item.toolkit_id,item.tool_name])).digest('hex').slice(0,40)}`
            || !prepared.tools.some(tool => tool.name === item.name && tool.toolkit_id === item.toolkit_id))
            || new Set(prepared.presentation.map(item => item.name)).size !== prepared.presentation.length
            || prepared.tools.filter(tool => tool.toolkit_id.startsWith('mcp.')).length !== prepared.presentation.length) throw unavailable();
          if (typeof recordEffectProvenance === 'function') {
            const evidence = await unchain.openboxTools('provenance',{binding_id:prepared.binding_id,operation_id:payload.run_id},2);
            recordEffectProvenance(evidence);
          }
        }
        if (op.toolVersion === 2 && session?.descriptor && session.descriptor !== prepared.descriptor_digest) throw new Error('OPENBOX_TOOL_SESSION_RESTART_REQUIRED');
        const durableScope = cold ? digest({ schema:'pupu.openbox.scope.v1', authority:cold.authority, engine,
          toolkit_ids:choice.toolkit_ids, workspace_ids:choice.workspace_ids, roots, effect_policy:effectPolicy,
          tool_version:op.toolVersion, descriptor_digest:prepared.descriptor_digest,
          skill:rest.skill_snapshot ? { identity:rest.skill_snapshot.identity, inventory_revision:rest.skill_snapshot.inventory_revision,
            skill_revision:rest.skill_snapshot.skill_revision, bundle_digest:rest.skill_snapshot.bundle_digest } : null }) : null;
        if (cold && priorHead && priorHead.scope !== durableScope) throw new Error('OPENBOX_TOOL_SESSION_RESTART_REQUIRED');
        if (cold) cold.ledger.bind(ledgerKey, durableScope);
        const binding = { schema: cold ? 'openbox.tools.binding.v2' : 'openbox.tools.binding.v1', binding_id: prepared.binding_id, revision: prepared.descriptor_digest, ...(cold ? { scope_digest: durableScope } : {}), tools: prepared.tools };
        op.binding = binding;
        if (session && cold) session.scope = scope;
        if (closed || op.stopped || isCancelled(payload,engine)) throw new Error('OPENBOX_STOPPED_BEFORE_DISPATCH');
        if (cold) cold.ledger.transition(ledgerKey, 'dispatched');
        delegated = true;
        op.dispatched = true;
        const result = await delegate(action, { ...rest, tool_binding: binding }, engine);
        if (op.stopped || closed) throw new Error('OPENBOX_STOP_OUTCOME_UNKNOWN');
        if (cold && (result?.run_id !== payload.run_id || typeof result?.thread_id !== 'string' || !result.thread_id || result.thread_id.length > 160 || /[\x00-\x1f\x7f]/.test(result.thread_id)
          || (priorHead && result.thread_id !== priorHead.sid))) {
          op.stopped = true;
          await delegate('cancel', {chat_id:op.chat_id,run_id:op.run_id}, engine).catch(() => {});
          throw new Error('OPENBOX_SESSION_IDENTITY_UNKNOWN');
        }
        if (cold) { cold.ledger.accepted(ledgerKey, result?.thread_id); op.nativeAccepted = true; }
        if (session) { session.toolVersion = op.toolVersion; if (op.toolVersion === 2) session.descriptor = prepared.descriptor_digest; }
        if (session) {
          if (typeof result?.thread_id !== 'string' || !result.thread_id || (session.threadId && session.threadId !== result.thread_id)) throw new Error('Tool session identity is unknown');
          session.threadId = result.thread_id;
          session.scope = scope;
          session.active = op;
        }
        op.worker = work(op);
        return { ...result, tool_capabilities: { descriptor_digest: prepared.descriptor_digest, unsupported: prepared.unsupported, ...(op.toolVersion === 2 ? {presentation:prepared.presentation} : {}) } };
      } catch (error) {
        const knownPreDispatch = ['OPENBOX_AUTH_REQUIRED', 'OPENBOX_AUTH_STATUS_UNAVAILABLE', 'OPENBOX_MODEL_UNAVAILABLE', 'OPENBOX_MODE_UNAVAILABLE', 'OPENBOX_EFFORT_UNAVAILABLE', 'OPENBOX_TOOL_SELECTION_UNAVAILABLE', 'OPENBOX_TOOLS_UNAVAILABLE', 'OPENBOX_WORKSPACE_UNAVAILABLE', 'OPENBOX_TOOL_SESSION_RESTART_REQUIRED', 'OPENBOX_CANCELLED_BEFORE_DISPATCH'].includes(error?.message);
        if (cold && delegated && !knownPreDispatch && !op.stopped && !closed && op.binding) {
          // A lost start response does not authorize another prepare or prompt.
          // Keep the original lease/worker alive and reconcile the same RID.
          if (session) session.active = op;
          op.worker = work(op);
          throw error;
        }
        if (!cold && delegated && !knownPreDispatch && op.binding) {
          // A lost response cannot establish whether Host accepted the run.
          // Fence all interactions and retain the original RID for Stop; a
          // subsequent poll must not display cards without an owned worker.
          op.ambiguousStart = true;
          op.uncertain = true;
        }
        op.stopped = true;
        if (cold) {
          try { cold.ledger.transition(ledgerKey, !delegated || knownPreDispatch ? 'not_dispatched' : 'unknown'); } catch (_) { /* remain fenced */ }
        }
        if (session && delegated && !knownPreDispatch) session.blocked = true;
        if (typeof prepared?.binding_id === 'string' && /^[0-9a-f]{48}$/.test(prepared.binding_id)) {
          await callTools(op.toolVersion, 'close', { binding_id: prepared.binding_id, operation_id: payload.run_id }).catch(() => {});
        }
        retire(key, op);
        throw error;
      } finally {
        if (session) {
          session.pending = false;
          if (!session.scope && !session.blocked && sessions.get(sessionKey) === session) sessions.delete(sessionKey);
        }
      }
    })();
    return op.promise;
  };
  const close = () => {
    closed = true;
    for (const op of operations.values()) {
      op.stopped = true;
      cancelPendingVault(op);
      if (op.binding) void sidecar(op, 'close', {}).catch(() => {});
    }
  };
  // Main only. Builder owns Start and its durable ledger. Reuse the chat
  // executor only after Main has verified the actual Host, SID and scope.
  const attachBuilder = ({ engine, chat_id, run_id, binding }) => {
    const key = engine + ':' + run_id;
    if (closed || operations.has(key) || replay.has(key) || !['codex', 'claude'].includes(engine)
      || !/^[a-f0-9]{32}$/.test(run_id) || !chat_id || binding?.schema !== 'openbox.tools.binding.v2'
      || !binding.tools.length || binding.tools.some(tool => !['core', 'CoreToolkit'].includes(tool.toolkit_id)
        || !['read', 'write', 'edit', 'glob', 'grep'].includes(tool.name))) throw unavailable();
    const op = { key, engine, chat_id, run_id, binding, toolVersion: 1, stopped: false, uncertain: false };
    operations.set(key, op);
    op.worker = work(op);
    return {
      fence() { op.stopped = true; },
      async settled() {
        try { await waitForCleanup(op.worker); } catch (_) { return false; }
        return !op.uncertain;
      },
    };
  };
  return { request, close, resolveRoots: rootsFor, attachBuilder };
}

module.exports = { createPupuTools };

"""Isolated, single-call durable Vault execution for OpenBox.

The caller owns admission, the trusted confirmation UI, and uncertainty fencing.
This module never starts a model loop and never exposes the sink's raw output.
"""
from __future__ import annotations

import copy
import hashlib
import json
import os
import threading
import re
import secrets
from dataclasses import replace

from unchain.execution import ExecutionRuntime
from unchain.interaction.runtime import DurableInteractionRuntime
from unchain.kernel.application import apply_run_delta
from unchain.kernel.harness import HarnessContext
from unchain.kernel.loop import KernelLoop
from unchain.kernel.state import ProviderState, RunState, SessionState
from unchain.kernel.types import ToolCall
from unchain.journal import AttemptRef, GenerationRef
from unchain.journal.runtime import SemanticEventDraft
from unchain.memory import KernelMemoryRuntime
from unchain.memory.checkpoint_state import build_execution_checkpoint
from unchain.tools.execution import ToolExecutionHarness
from unchain.tools.runtime import ToolRuntimeOutcome
from unchain.tools.toolkit import Toolkit
from unchain.tools.base import ToolContext

from vault_sink_runtime import (VaultSinkRuntimePlugin, augment_toolkits_for_vault,
                                clone_toolkits_for_vault, classify_vault_tool_call, _digest)


class VaultCallUncertain(RuntimeError):
    """The caller must fence the operation and never repeat this call."""


class VaultCallFence:
    """Single-call cancellation fence; cancellation during an effect is Unknown."""
    def __init__(self):
        self._lock = threading.Lock()
        self._cancelled = False
        self._started = False
        self.intent = None

    def bind_intent(self, intent):
        with self._lock:
            if self._cancelled:
                raise VaultCallUncertain('vault_call_cancelled')
            self.intent = copy.deepcopy(intent)

    def cancel(self):
        with self._lock:
            self._cancelled = True
            return 'unknown' if self._started else 'cancelled'

    def check(self):
        with self._lock:
            if self._cancelled:
                raise VaultCallUncertain('vault_call_cancelled')

    def begin_effect(self):
        with self._lock:
            if self._cancelled or self._started:
                raise VaultCallUncertain('vault_call_fenced')
            self._started = True


class _BoundClient:
    def __init__(self, client, fence):
        self.client, self.fence = client, fence
        self.receipt = None

    def prepare_intent(self, payload):
        self.fence.check()
        return self.client.prepare_intent(payload)

    def cancel_intent(self, payload):
        return self.client.cancel_intent(payload)

    def execute_intent(self, payload):
        self.fence.begin_effect()
        # OpenBox effect calls may legitimately run longer than the shared
        # broker client's five-second control-plane timeout.  Override only
        # this request's socket deadline; cancellation uses a separate request.
        from vault_sink_client import VaultSinkClient
        client = self.client
        if isinstance(client, VaultSinkClient):
            original_urlopen = client._urlopen
            def effect_urlopen(request, *, timeout):
                return original_urlopen(request, timeout=75.0)
            client = replace(client, _urlopen=effect_urlopen)
        response = client.execute_intent(payload)
        self.fence.check()
        if type(response) is not dict:
            raise VaultCallUncertain('vault_result_unknown')
        result = response.get('result')
        if type(result) is not dict or set(result) != {'outcome'} or result['outcome'] not in ('success', 'failed', 'unknown'):
            raise VaultCallUncertain('vault_result_unknown')
        receipt_id = response.get('receipt_id')
        if not isinstance(receipt_id, str) or re.fullmatch(r'pvr1_[0-9a-f]{32}', receipt_id) is None:
            raise VaultCallUncertain('vault_result_unknown')
        self.receipt = {'receipt_id': receipt_id, 'outcome': result['outcome'],
                        'outcome_digest': hashlib.sha256(json.dumps(result, sort_keys=True, separators=(',', ':')).encode()).hexdigest()}
        return response


class _SafeVaultPlugin(VaultSinkRuntimePlugin):
    def _classification(self, tool_call, context):
        classification = super()._classification(tool_call, context)
        if classification.supported and classification.sink_kind in ('shell_secret_env', 'shell_secret_stdin'):
            tool = context.toolkit.get(tool_call.name)
            fingerprint = getattr(tool, '_pupu_openbox_schema_fingerprint', '')
            if not fingerprint:
                from mcp_toolkits import _vault_schema_fingerprint
                fingerprint = _vault_schema_fingerprint(tool.to_json()['parameters'])
            if not isinstance(fingerprint, str) or re.fullmatch(r'[0-9a-f]{64}', fingerprint) is None:
                return replace(classification, supported=False)
            classification = replace(classification, schema_fingerprint=fingerprint)
        if classification.supported and classification.sink_kind == 'mcp_schema_secret':
            tool = context.toolkit.get(tool_call.name)
            fingerprint = getattr(tool, '_pupu_openbox_config_fingerprint', '')
            if not isinstance(fingerprint, str) or re.fullmatch(r'[0-9a-f]{64}', fingerprint) is None:
                return replace(classification, supported=False)
            audit = {**classification.audit_arguments, 'openbox_config_fingerprint': fingerprint}
            return replace(classification, audit_arguments=audit)
        return classification

    def execute(self, *, tool_call, context):
        outcome = super().execute(tool_call=tool_call, context=context)
        result = outcome.tool_result if isinstance(outcome.tool_result, dict) else {}
        safe_outcome = (result.get('result') or {}).get('outcome') if type(result.get('result')) is dict else None
        if result.get('ok') is True and result.get('status') == 'complete' and safe_outcome == 'success':
            safe = {'ok': True, 'status': 'complete'}
        elif result.get('ok') is True and result.get('status') == 'complete' and safe_outcome == 'failed':
            safe = {'ok': False, 'status': 'failed', 'error': 'vault_sink_failed'}
        elif result.get('denied') is True:
            safe = {'ok': False, 'denied': True, 'error': 'vault_use_denied'}
        else:
            safe = {'ok': False, 'error': 'vault_execution_unknown'}
        return ToolRuntimeOutcome(handled=True, tool_result=safe, should_observe=False)


def execute_vault_call(*, store, audit_store, client, engine, owner_chat_id, operation_id, binding_id,
                       call_id, toolkits, name, arguments, present, fence, original_arguments=None, claim_tool_name=None):
    """Commit a real interaction before presenting it, then resume exactly once.

    ``present`` is the trusted finite-wait bridge; it receives a closed projection
    of the committed request and returns only a boolean after Main confirmation.
    A timeout or exception leaves the checkpoint in place and raises uncertainty.
    The persisted ownership record links the native run to this isolated session.
    """
    if any(not isinstance(x, str) or not x or len(x) > 160 for x in
           (engine, owner_chat_id, operation_id, binding_id, call_id, name)):
        raise ValueError('invalid_vault_identity')
    if engine not in ('codex', 'claude'):
        raise ValueError('invalid_vault_engine')
    candidates = [tk.get(name) for tk in toolkits if tk.get(name) is not None]
    if len(candidates) != 1 or type(arguments) is not dict:
        raise ValueError('invalid_vault_tool')
    classification = classify_vault_tool_call(tool_name=name, arguments=arguments, tool_obj=candidates[0])
    if not classification.matched or not classification.supported:
        raise ValueError('vault_sink_not_allowed')
    from openbox_vault_projection import project_vault_arguments
    arguments_projection = project_vault_arguments(
        arguments if original_arguments is None else original_arguments, classification)
    if not isinstance(fence, VaultCallFence):
        raise ValueError('vault_fence_required')
    fence.check()
    session_id = 'openbox-vault-' + secrets.token_hex(24)
    attempt_id = 'attempt-' + secrets.token_hex(24)
    run_id = 'run-' + secrets.token_hex(24)
    memory = KernelMemoryRuntime.from_config(store=store)
    interactions = DurableInteractionRuntime(memory)
    snapshot = memory.load_session_snapshot(session_id)
    guard = ExecutionRuntime(store).acquire(session_id, owner_id=attempt_id, expected_revision=snapshot.revision)
    try:
        audit = {'engine': engine, 'owner_chat_id': owner_chat_id,
                 'operation_id': operation_id, 'binding_id': binding_id,
                 'session_id': session_id, 'attempt_id': attempt_id,
                 'run_id': run_id, 'call_id': call_id}
        snapshot = memory.save_session_state(session_id, {'openbox_vault_ownership_v1': audit},
                                             expected_revision=snapshot.revision, execution_fence=guard.fence)
        bound_client = _BoundClient(client, fence)
        plugin = _SafeVaultPlugin(client=bound_client, owner_chat_id=owner_chat_id,
                                  session_id=session_id, attempt_id=attempt_id)
        clones = clone_toolkits_for_vault(toolkits)
        augment_toolkits_for_vault(clones, plugin)
        plugin.mark_mounted()
        merged = Toolkit({n: tk.get(n) for tk in clones for n in tk.tools})
        tool_call = ToolCall(call_id=call_id, name=name, arguments=copy.deepcopy(arguments))
        state = RunState(provider_state=ProviderState(provider='openai', model='openbox'),
                         session_state=SessionState(session_id=session_id), run_status='running',
                         memory_state={'session_revision': snapshot.revision})
        loop = KernelLoop(interaction_runtime=interactions)
        events = []
        event = {'toolkit': merged, 'tool_call': tool_call, 'tool_calls': [],
                 'run_id': run_id, 'loop': loop, 'tool_runtime_plugins': [plugin],
                 'execution_guard': guard, 'callback': lambda e: events.append(e) if e.get('type') == 'tool_result' else None}
        guard.assert_active()
        outcome = ToolExecutionHarness().apply(HarnessContext(state=state, phase='on_tool_call', event=event))
        if outcome is None or outcome.delta is None:
            raise VaultCallUncertain('vault_suspension_missing')
        apply_run_delta(state, outcome.delta)
        if state.run_status != 'awaiting_interaction':
            raise VaultCallUncertain('vault_suspension_missing')
        request = state.suspend_state.payload.get('interaction_request')
        checkpoint = build_execution_checkpoint(state, status='awaiting_interaction', run_id=run_id)
        persisted, committed = memory.save_execution_checkpoint_snapshot(session_id, checkpoint, interaction_request=request,
                                expected_revision=snapshot.revision, execution_fence=guard.fence)
        active = interactions.load_active(session_id)
        if active.checkpoint_id != persisted['checkpoint_id'] or active.session_snapshot.revision != committed.revision:
            raise VaultCallUncertain('vault_checkpoint_mismatch')
        raw = active.request.to_dict()
        payload = raw.get('payload') or {}
        config = payload.get('interact_config') or {}
        vault_use = config.get('vault_use')
        keys = {'intent_id', 'operation_id', 'owner_chat_id', 'session_id', 'attempt_id', 'run_id', 'call_id'}
        if (type(vault_use) is not dict or set(vault_use) != keys
                or raw.get('kind') != 'tool_approval' or payload.get('tool_name') != 'vault_sink_use'
                or payload.get('call_id') != call_id
                or any(vault_use.get(k) != audit[k] for k in ('owner_chat_id', 'session_id', 'attempt_id', 'run_id', 'call_id'))):
            raise VaultCallUncertain('vault_request_mismatch')
        context = ToolContext(harness_context=HarnessContext(state=state, phase='on_tool_call', event=event), tool_component_name='tool_execution')
        classification = plugin._classification(tool_call, context)
        identity = plugin._identity(tool_call, context, classification)
        subject = (raw.get('subject') or {}).get('extra') or {}
        if subject.get('vault_binding_hash') != _digest(identity):
            raise VaultCallUncertain('vault_binding_mismatch')
        audit_arguments = classification.audit_arguments
        if classification.sink_kind in ('shell_secret_env', 'shell_secret_stdin'):
            cwd = audit_arguments.get('cwd')
            command = audit_arguments.get('command')
            if (not isinstance(cwd, str) or not os.path.isabs(cwd)
                    or os.path.realpath(cwd) != cwd or not isinstance(command, str) or not command):
                raise ValueError('vault_shell_preview_invalid')
            preview = {'kind': 'shell', 'command': command, 'cwd': cwd,
                       'secret_fields': audit_arguments['secret_fields']}
        elif classification.sink_kind == 'mcp_schema_secret':
            preview = {'kind': 'mcp', 'toolkit_id': audit_arguments['toolkit_id'],
                       'tool_name': audit_arguments['tool_name'], 'secret_fields': audit_arguments['secret_fields']}
        else:
            raise ValueError('vault_sink_not_allowed')
        fence.bind_intent({**vault_use, 'interaction_id': active.request.interaction_id})
        journal = audit_store.bind_execution(session_id)
        audit_event = SemanticEventDraft(
            event_id='vault-ownership-' + secrets.token_hex(16),
            event_type='openbox.vault.interaction.bound',
            attempt=AttemptRef(GenerationRef(session_id, 'generation-' + attempt_id), attempt_id),
            operation_id='vault-audit-' + secrets.token_hex(16),
            payload={**audit, 'interaction_id': active.request.interaction_id,
                     'vault_intent_id': vault_use['intent_id'],
                     'vault_operation_id': vault_use['operation_id']},
        )
        journal.append(request=audit_event.to_append_request())
        from openbox_vault_projection import issue_vault_projection
        arguments_projection = issue_vault_projection(arguments_projection, chat_id=owner_chat_id,
            operation_id=operation_id, call_id=call_id, tool_name=claim_tool_name or name,
            interaction_id=active.request.interaction_id)
        interaction = {'id': active.request.interaction_id, 'kind': 'permission', 'tool_name': name,
                       'description': 'Use a saved secret once in the selected tool.',
                       'vault_use': {**vault_use, 'interaction_id': active.request.interaction_id},
                       'ownership': copy.deepcopy(audit), 'audit_arguments': copy.deepcopy(audit_arguments),
                       'arguments_projection': arguments_projection}
        fence.check()
        answer = present(interaction)
        fence.check()
        if type(answer) is not bool:
            raise VaultCallUncertain('vault_answer_unavailable')
        guard.assert_active()
        interactions.record_receipt(session_id, interaction_id=active.request.interaction_id,
                response={'approved': answer}, submitted_by='openbox:main',
                expected_revision=committed.revision, execution_fence=guard.fence)
        accepted = interactions.require_receipt(session_id, interaction_id=active.request.interaction_id)
        guard.assert_active()
        journal.append(request=SemanticEventDraft(
            event_id='vault-answer-' + secrets.token_hex(16),
            event_type='openbox.vault.interaction.answered',
            attempt=AttemptRef(GenerationRef(session_id, 'generation-' + attempt_id), attempt_id),
            operation_id='vault-audit-' + secrets.token_hex(16),
            payload={**audit, 'interaction_id': active.request.interaction_id,
                     'approved': accepted.receipt.response['approved']},
        ).to_append_request())
        continuation = persisted.get('continuation') or {}
        if continuation.get('paused_call_id') != call_id:
            raise VaultCallUncertain('vault_continuation_mismatch')
        state.run_status = 'running'
        state.last_continuation = None
        state.suspend_state.signal_kind = None
        state.suspend_state.payload = {}
        state.iteration = int(continuation.get('tool_iteration', 0))
        event['interaction_request'] = accepted.request.to_dict()
        event['interaction_response'] = copy.deepcopy(accepted.receipt.response)
        outcome = ToolExecutionHarness().apply(HarnessContext(state=state, phase='on_tool_call', event=event))
        if outcome is None or outcome.delta is None or len(events) != 1:
            raise VaultCallUncertain('vault_result_unknown')
        apply_run_delta(state, outcome.delta)
        result = events[0].get('result')
        if not isinstance(result, dict):
            raise VaultCallUncertain('vault_result_unknown')
        # Failure after an attempted broker effect is uncertain until independently reconciled.
        if result.get('ok') is not True and result.get('denied') is not True and result.get('status') != 'failed':
            raise VaultCallUncertain('vault_result_unknown')
        guard.assert_active()
        journal.append(request=SemanticEventDraft(
            event_id='vault-result-' + secrets.token_hex(16),
            event_type='openbox.vault.interaction.settled',
            attempt=AttemptRef(GenerationRef(session_id, 'generation-' + attempt_id), attempt_id),
            operation_id='vault-audit-' + secrets.token_hex(16),
            payload={**audit, 'interaction_id': active.request.interaction_id,
                     'status': 'complete' if result.get('ok') else ('denied' if result.get('denied') else 'failed'),
                     'sink_receipt': copy.deepcopy(bound_client.receipt)},
        ).to_append_request())
        fence.check()
        cleared, _ = memory.clear_execution_checkpoint_snapshot(session_id,
                     expected_checkpoint_id=persisted['checkpoint_id'],
                     expected_revision=accepted.session_snapshot.revision, execution_fence=guard.fence)
        if not cleared:
            raise VaultCallUncertain('vault_checkpoint_clear_failed')
        return result
    finally:
        guard.release()


def prepare_vault_toolkits(toolkits, client, owner_chat_id):
    """Return private per-binding clones whose descriptors expose Vault inputs."""
    clones = clone_toolkits_for_vault(toolkits)
    plugin = _SafeVaultPlugin(client=client, owner_chat_id=owner_chat_id,
                              session_id='descriptor-' + secrets.token_hex(24),
                              attempt_id='descriptor-' + secrets.token_hex(24))
    augment_toolkits_for_vault(clones, plugin)
    plugin.mark_mounted()
    return clones


def classify_bound_vault_call(toolkits, name, arguments):
    candidates = [tk.get(name) for tk in toolkits if tk.get(name) is not None]
    if len(candidates) != 1:
        raise ValueError('invalid_vault_tool')
    return classify_vault_tool_call(tool_name=name, arguments=arguments, tool_obj=candidates[0])


def execute_bound_vault_call(*, binding, call, arguments, lock, store, audit_store, client, original_arguments=None):
    """Adapt one already-admitted binding call to the existing poll/response lane.

    The route creates and stores ``vault_fence`` before starting this worker;
    it must omit the fence from snapshots and call cancel on close/stop.
    """
    fence = call['vault_fence']
    def present(interaction):
        with lock:
            fence.check()
            if binding['closed']:
                raise VaultCallUncertain('vault_call_cancelled')
            call['event'].clear()
            call['response'] = None
            call['interaction'] = interaction
            call['state'] = 'waiting'
        if not call['event'].wait(300):
            fence.cancel()
            raise VaultCallUncertain('vault_answer_unavailable')
        with lock:
            fence.check()
            if binding['closed']:
                raise VaultCallUncertain('vault_call_cancelled')
            response = call.get('response')
            if type(response) is not dict or set(response) != {'approved'} or type(response['approved']) is not bool:
                raise VaultCallUncertain('vault_answer_unavailable')
            return response['approved']
    try:
        result = execute_vault_call(store=store, audit_store=audit_store, client=client,
            engine=binding['engine'], owner_chat_id=binding['chat_id'], operation_id=binding['operation_id'],
            binding_id=binding['binding_id'], call_id=call['call_id'],
            toolkits=binding.get('vault_toolkits_by_alias', {}).get(call['name'], binding['vault_toolkits']),
            name=call.get('vault_native_name', call['name']), arguments=arguments, present=present, fence=fence,
            original_arguments=original_arguments, claim_tool_name=call['name'])
        with lock:
            fence.check()
            call['result'] = result
            call['state'] = 'completed'
    except Exception:
        with lock:
            binding['fenced'] = True
            call['state'] = 'unknown'

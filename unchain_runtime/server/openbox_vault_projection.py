"""Lossless journal-safe projection of an admitted Vault tool call."""
import copy
import hashlib
import json
import math
import secrets
import threading
import time

from vault_sink_runtime import _extract_exact_handle

_FORBIDDEN_KEYS = frozenset({'__proto__', 'prototype', 'constructor'})
_PROOFS = {}
_PROOFS_LOCK = threading.RLock()


def _projection_digest(projection):
    raw = json.dumps(projection, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')
    if len(raw) > 120000:
        raise ValueError('vault_projection_too_large')
    return hashlib.sha256(raw).hexdigest()


def issue_vault_projection(projection, *, chat_id, operation_id, call_id, tool_name, interaction_id):
    now = time.monotonic()
    proof_id = 'pvp1_' + secrets.token_hex(24)
    value = {**copy.deepcopy(projection), 'proof_id': proof_id}
    with _PROOFS_LOCK:
        for key, item in list(_PROOFS.items()):
            if item['expires'] < now:
                _PROOFS.pop(key, None)
        if len(_PROOFS) >= 1024:
            raise ValueError('vault_projection_capacity')
        _PROOFS[proof_id] = {'chat_id': chat_id, 'operation_id': operation_id,
            'call_id': call_id, 'tool_name': tool_name, 'interaction_id': interaction_id,
            'digest': _projection_digest(value), 'expires': now + 1800}
    return value


def validate_issued_vault_projection(projection, *, chat_id, operation_id, call_id, tool_name, interaction_id):
    if type(projection) is not dict or type(projection.get('proof_id')) is not str:
        raise ValueError('vault_projection_unavailable')
    with _PROOFS_LOCK:
        proof = _PROOFS.get(projection['proof_id'])
        if (proof is None or proof['expires'] < time.monotonic() or proof['chat_id'] != chat_id
                or proof['operation_id'] != operation_id or proof['call_id'] != call_id
                or proof['tool_name'] != tool_name or proof['interaction_id'] != interaction_id
                or proof['digest'] != _projection_digest(projection)):
            raise ValueError('vault_projection_unavailable')


def project_vault_arguments(original, classification):
    if type(original) is not dict or not classification.matched or not classification.supported:
        raise ValueError('vault_projection_unavailable')
    orders = []
    nodes = [0]
    def visit(value, path):
        nodes[0] += 1
        if nodes[0] > 2048 or len(path) > 12:
            raise ValueError('vault_projection_too_complex')
        if type(value) is dict:
            if any(type(key) is not str or not key or key in _FORBIDDEN_KEYS or '\x00' in key for key in value):
                raise ValueError('vault_projection_invalid_key')
            orders.append({'path': list(path), 'keys': list(value)})
            for key, item in value.items():
                visit(item, [*path, key])
        elif type(value) is list:
            for index, item in enumerate(value):
                visit(item, [*path, index])
        elif value is not None and type(value) not in (str, int, float, bool):
            raise ValueError('vault_projection_invalid_value')
        elif type(value) is float and not math.isfinite(value):
            raise ValueError('vault_projection_invalid_value')
    visit(original, [])
    public = copy.deepcopy(original)
    references = []
    handles = dict(classification.handles)
    if classification.sink_kind == 'shell_secret_env':
        values = original.get('secret_env')
        if type(values) is not dict or set(values) != set(handles):
            raise ValueError('vault_projection_binding_mismatch')
        for name, marker in values.items():
            if _extract_exact_handle(marker) != handles[name]:
                raise ValueError('vault_projection_binding_mismatch')
            references.append({'path': ['secret_env', name], 'marker': marker})
        public.pop('secret_env')
    elif classification.sink_kind == 'shell_secret_stdin':
        marker = original.get('secret_stdin')
        if set(handles) != {'stdin'} or _extract_exact_handle(marker) != handles['stdin']:
            raise ValueError('vault_projection_binding_mismatch')
        references.append({'path': ['secret_stdin'], 'marker': marker})
        public.pop('secret_stdin')
    elif classification.sink_kind == 'mcp_schema_secret':
        for name in original:
            if name in handles:
                marker = original[name]
                if _extract_exact_handle(marker) != handles[name]:
                    raise ValueError('vault_projection_binding_mismatch')
                references.append({'path': [name], 'marker': marker})
                public.pop(name)
        if len(references) != len(handles):
            raise ValueError('vault_projection_binding_mismatch')
    else:
        raise ValueError('vault_projection_unavailable')
    result = {'schema': 'openbox.vault-call.v1', 'public_arguments': public,
              'object_orders': orders, 'references': references}
    if len(json.dumps(result, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')) > 119900:
        raise ValueError('vault_projection_too_large')
    # Apply the actual journal guard before this private projection reaches
    # Main or a renderer. Unclassified sensitive keys remain ordinary keys
    # and must be rejected, never concealed by the projection.
    from unchain.journal.models import AttemptRef, GenerationRef
    from unchain.journal.runtime import SemanticEventDraft
    SemanticEventDraft(event_id='projection-check', event_type='openbox.tool.call',
        attempt=AttemptRef(GenerationRef('projection', 'v1'), 'check'),
        operation_id='projection-check', payload={'vault_call': result}).to_append_request()
    return result

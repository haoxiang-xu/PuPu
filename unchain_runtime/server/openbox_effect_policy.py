"""Closed per-binding authorization policy for OpenBox effects."""
import hashlib
import json


def validate_effect_policy(value):
    if (type(value) is not dict or set(value) != {'version', 'shell', 'mcp', 'vault'}
            or type(value['version']) is not int or value['version'] != 1
            or type(value['shell']) is not bool or type(value['mcp']) is not bool
            or type(value['vault']) is not bool):
        raise ValueError('invalid_effect_policy')
    return dict(value)


def effect_scope_digest(*, engine, policy, toolkit_ids, workspace_roots, descriptors):
    if engine not in ('codex', 'claude'):
        raise ValueError('invalid_engine')
    value = {'policy': validate_effect_policy(policy), 'toolkit_ids': toolkit_ids,
             'workspace_roots': workspace_roots, 'descriptors': descriptors, 'engine': engine}
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()

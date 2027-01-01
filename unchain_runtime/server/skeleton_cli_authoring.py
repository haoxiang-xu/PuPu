"""PuPu authoring requirement beside the closed Unchain graph."""

import re

from skeleton_resource_store import SkeletonResourceError, _digest, _json_text, _strict_json


STORE_SCHEMA = 'pupu.skeleton_resource_store.v5'
EDIT_SCHEMA = 'pupu.skeleton-edit.v3'
RESOURCE_SCHEMA = 'pupu.skeleton-resource.v3'
REQUIREMENT_SCHEMA = 'pupu.builder-cli-harness.v1'
AUTHORITY_SCHEMA = 'pupu.skeleton-authoring.v1'
_REQUIRED = frozenset({'schema', 'engine', 'platform', 'host_contract'})
_OPTIONAL = frozenset({'credential_ref', 'workspace_ref'})
_MODEL_OPTIONAL = frozenset({'model_id', 'reasoning_effort'})
_REFERENCE = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}')


def normalize_requirement(value, kind):
    if value is None:
        return None
    if kind != 'agent':
        raise SkeletonResourceError('invalid_value', ('cli_harness',),
                                    'Only an Agent can declare a CLI harness.')
    model_choice = type(value) is dict and value.get('schema') == 'pupu.builder-cli-harness.v2'
    optional = _OPTIONAL | _MODEL_OPTIONAL if model_choice else _OPTIONAL
    if type(value) is not dict or not _REQUIRED <= value.keys() <= (_REQUIRED | optional):
        raise SkeletonResourceError('invalid_value', ('cli_harness',),
                                    'CLI harness requirements must use the declared fields.')
    allowed = {
        'schema': (REQUIREMENT_SCHEMA, 'pupu.builder-cli-harness.v2'),
        'engine': ('codex', 'claude'),
        'platform': ('darwin-arm64',),
        'host_contract': ('openbox.offline.capabilities.v1',),
    }
    for key, names in allowed.items():
        if type(value[key]) is not str or value[key] not in names:
            raise SkeletonResourceError('invalid_value', ('cli_harness', key),
                                        'CLI harness requirement is unsupported.')
    for key in _OPTIONAL:
        if key in value and (type(value[key]) is not str or _REFERENCE.fullmatch(value[key]) is None):
            raise SkeletonResourceError('invalid_value', ('cli_harness', key),
                                        'CLI harness binding must be a logical reference.')
    if model_choice:
        if 'model_id' not in value:
            raise SkeletonResourceError('invalid_value', ('cli_harness', 'model_id'), 'Choose a CLI model.')
        for key in _MODEL_OPTIONAL & value.keys():
            item = value[key]
            if type(item) is not str or not item or '\0' in item or len(item.encode('utf-8', errors='surrogatepass')) > 256 or any(0xD800 <= ord(char) <= 0xDFFF for char in item):
                raise SkeletonResourceError('invalid_value', ('cli_harness', key), 'CLI model option is invalid.')
    return dict(value)


def _stored_requirement(row):
    return row['cli_harness_json'] if 'cli_harness_json' in row.keys() else None


def require_legacy_authoring(row):
    """Fail before a graph-only caller can read or rewrite CLI authority."""
    if _stored_requirement(row) is not None:
        raise SkeletonResourceError('cli_harness_authoring_required', ('resource_id',),
                                    'This Agent requires the CLI authoring and execution interface.',
                                    status=409)


def read_requirement(row):
    raw = _stored_requirement(row)
    if raw is None:
        return None
    try:
        checked = normalize_requirement(_strict_json(raw), row['kind'])
        if (checked is None or _json_text(checked) != raw or 'code_content_digest' not in row.keys()
                or row['code_content_digest'] is None):
            raise ValueError('incomplete authoring record')
        return checked
    except (ValueError, TypeError, RecursionError) as error:
        raise SkeletonResourceError('cli_harness_store_corrupt', ('cli_harness',),
                                    'Stored CLI authoring requirement is invalid.', status=409) from error


def authoring_digest(content_digest, requirement):
    if requirement is None:
        return content_digest
    return _digest({
        'schema': AUTHORITY_SCHEMA,
        'content_digest': content_digest,
        'cli_harness': requirement,
    })

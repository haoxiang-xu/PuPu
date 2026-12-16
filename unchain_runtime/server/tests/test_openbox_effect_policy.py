import pytest


def test_effect_policy_requires_exact_version_and_boolean_fields():
    from openbox_effect_policy import validate_effect_policy
    assert validate_effect_policy({'version': 1, 'shell': True, 'mcp': False, 'vault': False}) == {'version': 1, 'shell': True, 'mcp': False, 'vault': False}
    for value in ({'version': True, 'shell': True, 'mcp': False, 'vault': False}, {'version': 1, 'shell': 1, 'mcp': False, 'vault': False}, {'version': 1, 'shell': True}, {'version': 1, 'shell': True, 'mcp': False, 'vault': False, 'extra': 0}):
        with pytest.raises(ValueError):
            validate_effect_policy(value)


def test_effect_policy_digest_binds_scope():
    from openbox_effect_policy import effect_scope_digest
    scope = {'version': 1, 'shell': True, 'mcp': False, 'vault': False}
    base = effect_scope_digest(engine='codex', policy=scope, toolkit_ids=['core'], workspace_roots=['/workspace'], descriptors=[])
    assert base != effect_scope_digest(engine='claude', policy=scope, toolkit_ids=['core'], workspace_roots=['/workspace'], descriptors=[])
    assert base != effect_scope_digest(engine='codex', policy={**scope, 'shell': False}, toolkit_ids=['core'], workspace_roots=['/workspace'], descriptors=[])
    assert base != effect_scope_digest(engine='codex', policy=scope, toolkit_ids=['core'], workspace_roots=['/other'], descriptors=[])
    assert base != effect_scope_digest(engine='codex', policy=scope, toolkit_ids=['core'], workspace_roots=['/workspace'], descriptors=[{'toolkit_id': 'core', 'name': 'shell'}])

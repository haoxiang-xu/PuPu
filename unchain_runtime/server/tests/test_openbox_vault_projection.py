import json
import pytest


def test_projection_roundtrips_exact_handles_and_nested_order_without_plaintext_fields():
    from openbox_vault_projection import project_vault_arguments
    from test_vault_sink_runtime import marker
    from vault_sink_runtime import classify_vault_tool_call
    original = {'z': {'b': 1, 'a': [{'y': 2, 'x': 3}]}, 'action': 'run', 'command': 'true', 'secret_env': {'SECOND': marker(), 'FIRST': marker()}}
    classification = classify_vault_tool_call(tool_name='shell', arguments=original, tool_obj=None)
    projection = project_vault_arguments(original, classification)
    assert projection['public_arguments'] == {'z': original['z'], 'action': 'run', 'command': 'true'}
    assert projection['references'] == [{'path': ['secret_env', name], 'marker': marker()} for name in ('SECOND', 'FIRST')]
    assert {'path': ['z', 'a', 0], 'keys': ['y', 'x']} in projection['object_orders']
    from unchain.journal.models import AttemptRef, GenerationRef
    from unchain.journal.runtime import SemanticEventDraft
    SemanticEventDraft(event_id='event', event_type='openbox.tool.call', attempt=AttemptRef(GenerationRef('chat', 'g'), 'attempt'), operation_id='op', payload={'vault_call': projection}).to_append_request()
    assert 'secret_env' not in projection['public_arguments']


def test_projection_never_hides_unclassified_plaintext():
    from openbox_vault_projection import project_vault_arguments
    from test_vault_sink_runtime import marker
    from vault_sink_runtime import classify_vault_tool_call
    original = {'action': 'run', 'command': 'true', 'secret_env': {'TOKEN': marker(), 'OTHER': 'plaintext'}}
    classification = classify_vault_tool_call(tool_name='shell', arguments=original, tool_obj=None)
    with pytest.raises(ValueError): project_vault_arguments(original, classification)


def test_unclassified_sensitive_public_field_still_rejected_by_core():
    from openbox_vault_projection import project_vault_arguments
    from test_vault_sink_runtime import marker
    from vault_sink_runtime import classify_vault_tool_call
    from unchain.journal.models import AttemptRef, GenerationRef
    from unchain.journal.runtime import SemanticEventDraft
    original = {'action': 'run', 'command': 'true', 'secret_env': {'TOKEN': marker()}, 'password': 'plaintext'}
    classification = classify_vault_tool_call(tool_name='shell', arguments=original, tool_obj=None)
    with pytest.raises(ValueError):
        project_vault_arguments(original, classification)

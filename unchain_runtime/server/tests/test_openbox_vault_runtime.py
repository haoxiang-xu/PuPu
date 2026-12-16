from __future__ import annotations

import json
import unchain
from unchain.memory import InMemorySessionStore
from unchain.runtime import runtime_protocol
from unchain.persistence.sqlite_v2 import SQLiteContextV2Store
from unchain.tools.toolkit import Toolkit

from openbox_vault_runtime import execute_vault_call, VaultCallFence
from test_vault_sink_runtime import _Client as _BaseClient, _shell_tool, marker, HANDLE_A


class _Client(_BaseClient):
    def execute_intent(self, payload):
        result = super().execute_intent(payload)
        result["result"] = {"outcome": "success"}
        return result


def test_real_harness_commits_then_resumes_and_never_projects_sink_output(tmp_path):
    print('CONSUMER', unchain.__file__, runtime_protocol.__file__, runtime_protocol.runtime_protocol_manifest()['manifest_digest'])
    store = InMemorySessionStore()
    audit_store = SQLiteContextV2Store(database_path=tmp_path / 'audit.db', object_directory=tmp_path / 'objects')
    client = _Client()
    toolkit = Toolkit()
    toolkit.register(_shell_tool())
    presentations = []
    def present(request):
        presentations.append(request)
        pending = store.load(request['ownership']['session_id'])
        assert pending['interaction_journal']
        assert HANDLE_A not in json.dumps(pending)
        assert '"command": "true"' not in json.dumps(pending)
        assert request['audit_arguments']['cwd'] == str(tmp_path.resolve())
        return True
    result = execute_vault_call(store=store, audit_store=audit_store, client=client, fence=VaultCallFence(), engine='codex', owner_chat_id='chat-a', operation_id='op-a',
        binding_id='binding-a', call_id='call-a', toolkits=[toolkit], name='shell',
        arguments={'action': 'run', 'command': 'true', 'cwd': str(tmp_path.resolve()), 'secret_env': {'TOKEN': marker()}}, present=present)
    assert result == {'ok': True, 'status': 'complete'}
    assert len(client.executed) == 1
    assert 'stdout' not in json.dumps(result)
    assert len(presentations) == 1


def test_deny_has_no_effect_and_checkpoint_is_tombstoned(tmp_path):
    from unchain.memory.qdrant import JsonFileSessionStore
    store = JsonFileSessionStore(tmp_path / 'sessions')
    audit_store = SQLiteContextV2Store(database_path=tmp_path / 'audit.db', object_directory=tmp_path / 'objects')
    client = _Client()
    toolkit = Toolkit()
    toolkit.register(_shell_tool())
    seen = []
    def present(interaction):
        seen.append(interaction)
        assert interaction['vault_use']['interaction_id'] == interaction['id']
        assert interaction['ownership']['engine'] == 'claude'
        return False
    result = execute_vault_call(store=store, audit_store=audit_store, client=client, fence=VaultCallFence(), engine='claude', owner_chat_id='chat-a', operation_id='op-a',
        binding_id='binding-a', call_id='call-a', toolkits=[toolkit], name='shell',
        arguments={'action': 'run', 'command': 'true', 'cwd': str(tmp_path.resolve()), 'secret_stdin': marker()}, present=present)
    assert result == {'ok': False, 'denied': True, 'error': 'vault_use_denied'}
    assert not client.executed and len(client.cancelled) == 1
    persisted = store.load(seen[0]['ownership']['session_id'])
    assert 'execution_checkpoint' not in persisted
    assert persisted['openbox_vault_ownership_v1'] == seen[0]['ownership']


def test_lost_response_preserves_pending_checkpoint_and_never_executes(tmp_path):
    import pytest
    from unchain.memory.qdrant import JsonFileSessionStore
    from openbox_vault_runtime import VaultCallUncertain
    store = JsonFileSessionStore(tmp_path / 'sessions')
    audit_store = SQLiteContextV2Store(database_path=tmp_path / 'audit.db', object_directory=tmp_path / 'objects')
    client = _Client()
    toolkit = Toolkit()
    toolkit.register(_shell_tool())
    seen = []
    def present(interaction):
        seen.append(interaction)
        return None
    with pytest.raises(VaultCallUncertain):
        execute_vault_call(store=store, audit_store=audit_store, client=client, fence=VaultCallFence(), engine='codex', owner_chat_id='chat-a', operation_id='op-a',
            binding_id='binding-a', call_id='call-a', toolkits=[toolkit], name='shell',
            arguments={'action': 'run', 'command': 'true', 'cwd': str(tmp_path.resolve()), 'secret_stdin': marker()}, present=present)
    persisted = store.load(seen[0]['ownership']['session_id'])
    assert 'execution_checkpoint' in persisted
    assert HANDLE_A not in json.dumps(persisted)
    assert '"command": "true"' not in json.dumps(persisted)
    assert not client.executed


def test_unmatched_or_unsupported_sink_never_requests_confirmation(tmp_path):
    import pytest
    store = InMemorySessionStore()
    audit_store = SQLiteContextV2Store(database_path=tmp_path / 'audit.db', object_directory=tmp_path / 'objects')
    client = _Client()
    toolkit = Toolkit()
    toolkit.register(_shell_tool())
    for arguments in ({'action': 'run', 'command': 'true'},
                      {'action': 'run', 'command': 'true', 'cwd': str(tmp_path.resolve()), 'run_in_background': True, 'secret_stdin': marker()}):
        with pytest.raises(ValueError):
            execute_vault_call(store=store, audit_store=audit_store, client=client, fence=VaultCallFence(), engine='codex', owner_chat_id='chat-a', operation_id='op-a',
                binding_id='binding-a', call_id='call-a', toolkits=[toolkit], name='shell',
                arguments=arguments, present=lambda _: True)
    assert not client.prepared and not client.executed


def test_untrusted_sink_output_never_reaches_result_checkpoint_or_audit(tmp_path):
    from unchain.memory.qdrant import JsonFileSessionStore
    from unchain.persistence.sqlite_v2 import SQLiteContextV2Store
    synthetic = 'synthetic-sink-output-91bc'
    class LeakyClient(_Client):
        def execute_intent(self, payload):
            result = super().execute_intent(payload)
            result['result'] = {'stdout': synthetic, 'nested': {'value': synthetic.encode().hex()}}
            return result
    store = JsonFileSessionStore(tmp_path / 'sessions')
    audit_store = SQLiteContextV2Store(database_path=tmp_path / 'audit.sqlite', object_directory=tmp_path / 'objects')
    client = LeakyClient()
    toolkit = Toolkit()
    toolkit.register(_shell_tool())
    seen = []
    import pytest
    from openbox_vault_runtime import VaultCallUncertain
    with pytest.raises(VaultCallUncertain):
        execute_vault_call(store=store, audit_store=audit_store, client=client, fence=VaultCallFence(), engine='codex', owner_chat_id='chat-a',
            operation_id='op-a', binding_id='binding-a', call_id='call-a', toolkits=[toolkit], name='shell',
            arguments={'action': 'run', 'command': 'true', 'cwd': str(tmp_path.resolve()), 'secret_stdin': marker()},
            present=lambda interaction: seen.append(interaction) or True)
    result = {}
    persisted = store.load(seen[0]['ownership']['session_id'])
    events = audit_store.bind_execution(seen[0]['ownership']['session_id']).capture_snapshot().events
    projected = json.dumps([result, seen, persisted, [event.to_dict() for event in events]])
    assert synthetic not in projected
    assert synthetic.encode().hex() not in projected
    assert len(client.executed) == 1


def test_sink_outcomes_are_strict_and_cancellation_fences(tmp_path):
    import pytest
    from openbox_vault_runtime import VaultCallUncertain
    toolkit = Toolkit()
    toolkit.register(_shell_tool())
    for outcome, expected in [('success', {'ok': True, 'status': 'complete'}),
                              ('failed', {'ok': False, 'status': 'failed', 'error': 'vault_sink_failed'}),
                              ('unknown', None)]:
        class Client(_Client):
            def execute_intent(self, payload):
                result = super().execute_intent(payload)
                result['result'] = {'outcome': outcome}
                return result
        store = InMemorySessionStore()
        audit = SQLiteContextV2Store(database_path=tmp_path / f'{outcome}.db', object_directory=tmp_path / outcome)
        client = Client()
        kwargs = dict(store=store, audit_store=audit, client=client, fence=VaultCallFence(), engine='codex',
            owner_chat_id='chat-a', operation_id='op-a', binding_id='binding-a', call_id='call-a',
            toolkits=[toolkit], name='shell', arguments={'action': 'run', 'command': 'true',
            'cwd': str(tmp_path.resolve()), 'secret_stdin': marker()}, present=lambda _: True)
        if expected is None:
            with pytest.raises(VaultCallUncertain): execute_vault_call(**kwargs)
        else:
            assert execute_vault_call(**kwargs) == expected
        assert len(client.executed) == 1
    fence = VaultCallFence()
    client = _Client()
    audit = SQLiteContextV2Store(database_path=tmp_path / 'cancel.db', object_directory=tmp_path / 'cancel')
    def cancel(_):
        assert fence.cancel() == 'cancelled'
        return True
    with pytest.raises(VaultCallUncertain):
        execute_vault_call(store=InMemorySessionStore(), audit_store=audit, client=client, fence=fence, engine='codex',
            owner_chat_id='chat-a', operation_id='op-a', binding_id='binding-a', call_id='call-a',
            toolkits=[toolkit], name='shell', arguments={'action': 'run', 'command': 'true',
            'cwd': str(tmp_path.resolve()), 'secret_stdin': marker()}, present=cancel)
    assert not client.executed
    assert fence.intent is not None


def test_cancellation_during_effect_is_unknown_and_cannot_reenter(tmp_path):
    import pytest
    from openbox_vault_runtime import VaultCallUncertain
    fence = VaultCallFence()
    class CancellingClient(_Client):
        def execute_intent(self, payload):
            result = super().execute_intent(payload)
            assert fence.cancel() == 'unknown'
            return result
    client = CancellingClient()
    toolkit = Toolkit()
    toolkit.register(_shell_tool())
    audit = SQLiteContextV2Store(database_path=tmp_path / 'audit.db', object_directory=tmp_path / 'objects')
    kwargs = dict(store=InMemorySessionStore(), audit_store=audit, client=client, fence=fence, engine='claude',
        owner_chat_id='chat-a', operation_id='op-a', binding_id='binding-a', call_id='call-a',
        toolkits=[toolkit], name='shell', arguments={'action': 'run', 'command': 'true',
        'cwd': str(tmp_path.resolve()), 'secret_stdin': marker()}, present=lambda _: True)
    with pytest.raises(VaultCallUncertain): execute_vault_call(**kwargs)
    with pytest.raises(VaultCallUncertain): execute_vault_call(**kwargs)
    assert len(client.executed) == 1

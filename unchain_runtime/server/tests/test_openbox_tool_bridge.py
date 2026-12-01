import os
import time

import pytest
import route_openbox_tools as bridge


def wait(base, expected):
    for _ in range(300):
        value = bridge._dispatch('poll', base)
        if value['state'] in expected:
            return value
        time.sleep(.01)
    raise AssertionError('call timed out')


def test_core_tools_approval_and_fencing(tmp_path):
    prepared = bridge._dispatch('prepare', {'chat_id': 'chat', 'operation_id': 'op', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)]})
    assert {item['name'] for item in prepared['tools']} == {'read', 'write', 'edit', 'glob', 'grep'}
    assert {'shell', 'lsp', 'web_fetch'} <= {item['tool_name'] for item in prepared['unsupported']}
    assert any(item['tool_name'] == 'ask_user_question' for item in prepared['unsupported'])
    base = {'binding_id': prepared['binding_id'], 'operation_id': 'op', 'call_id': 'c1'}
    target = str(tmp_path / 'test.txt')
    bridge._dispatch('call', {**base, 'name': 'write', 'arguments': {'path': target, 'content': 'hello'}})
    pending = wait(base, {'waiting'})
    assert not os.path.exists(target)
    with pytest.raises(ValueError):
        bridge._dispatch('respond', {**base, 'interaction_id': 'wrong', 'approved': True})
    bridge._dispatch('respond', {**base, 'interaction_id': pending['interaction']['id'], 'approved': False})
    assert wait(base, {'completed'})['result']['denied'] is True
    assert not os.path.exists(target)
    with pytest.raises(ValueError):
        bridge._dispatch('call', {**base, 'name': 'write', 'arguments': {'path': target, 'content': 'hello'}})
    base['call_id'] = 'c2'
    bridge._dispatch('call', {**base, 'name': 'write', 'arguments': {'path': target, 'content': 'hello'}})
    pending = wait(base, {'waiting'})
    bridge._dispatch('respond', {**base, 'interaction_id': pending['interaction']['id'], 'approved': True})
    assert wait(base, {'completed'})['result']['bytes_written'] == 5
    base['call_id'] = 'c3'
    bridge._dispatch('call', {**base, 'name': 'read', 'arguments': {'path': target}})
    assert 'hello' in wait(base, {'completed'})['result']['content']
    with pytest.raises(ValueError):
        bridge._dispatch('call', {**base, 'call_id': 'c4', 'name': 'read', 'arguments': {'path': 'pvh1_' + 'a' * 64}})
    with pytest.raises(ValueError):
        bridge._dispatch('call', {**base, 'call_id': 'c4', 'name': 'ask_user_question', 'arguments': {}})
    with pytest.raises(ValueError):
        bridge._dispatch('call', {**base, 'call_id': 'c4', 'name': 'shell', 'arguments': {'action': 'run', 'command': 'printenv UNCHAIN_AUTH_TOKEN'}})
    with pytest.raises(ValueError):
        bridge._dispatch('call', {**base, 'call_id': 'c4', 'name': 'run_shell', 'arguments': {}})
    assert bridge._dispatch('close', {k: base[k] for k in ('binding_id', 'operation_id')}) == {'state': 'closed'}


def test_closed_shape_and_workspace_required():
    with pytest.raises(ValueError):
        bridge._dispatch('prepare', {'chat_id': 'chat', 'operation_id': 'op', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [], 'extra': True})
    with pytest.raises(ValueError):
        bridge._dispatch('prepare', {'chat_id': 'chat', 'operation_id': 'op', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': []})


def test_runtime_provenance_and_default_off(monkeypatch):
    from flask import Flask
    import routes
    from unchain.runtime import runtime_protocol
    import unchain
    import unchain.tools.execution as execution
    app = Flask(__name__)
    app.register_blueprint(bridge.api_blueprint)
    monkeypatch.setattr(routes, '_is_authorized', lambda: True)
    monkeypatch.delenv('PUPU_OPENBOX_TOOLS_BRIDGE_QA', raising=False)
    client = app.test_client()
    assert client.get('/api/openbox/tools/runtime-provenance/v1').status_code == 404
    monkeypatch.setenv('PUPU_OPENBOX_TOOLS_BRIDGE_QA', '1')
    response = client.get('/api/openbox/tools/runtime-provenance/v1')
    assert response.status_code == 200
    value = response.get_json()
    assert value['unchain_file'] == os.path.realpath(unchain.__file__)
    assert value['tool_execution_file'] == os.path.realpath(execution.__file__)
    assert value['runtime_protocol_file'] == os.path.realpath(runtime_protocol.__file__)
    assert value['manifest_digest'] == runtime_protocol.runtime_protocol_manifest()['manifest_digest']
    expected_root = os.environ.get('OPENBOX_TEST_UNCHAIN_ROOT')
    expected_manifest = os.environ.get('OPENBOX_TEST_MANIFEST_DIGEST')
    if expected_root:
        assert os.path.commonpath([expected_root, value['tool_execution_file']]) == expected_root
    if expected_manifest:
        assert value['manifest_digest'] == expected_manifest


def test_close_pending_denies_and_rejects_late_response(tmp_path):
    result = bridge._dispatch('prepare', {'chat_id': 'chat', 'operation_id': 'op', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)]})
    base = {'binding_id': result['binding_id'], 'operation_id': 'op', 'call_id': 'call'}
    target = tmp_path / 'never.txt'
    bridge._dispatch('call', {**base, 'name': 'write', 'arguments': {'path': str(target), 'content': 'no'}})
    pending = wait(base, {'waiting'})
    assert bridge._dispatch('close', {k: base[k] for k in ('binding_id', 'operation_id')})['state'] == 'unknown'
    with pytest.raises(ValueError):
        bridge._dispatch('respond', {**base, 'interaction_id': pending['interaction']['id'], 'approved': True})
    for _ in range(100):
        if result['binding_id'] not in bridge._BINDINGS:
            break
        time.sleep(.01)
    assert not target.exists()
    assert result['binding_id'] not in bridge._BINDINGS


def test_http_gate_and_closed_wire_shape(monkeypatch, tmp_path):
    from flask import Flask
    import routes
    app = Flask(__name__)
    app.register_blueprint(bridge.api_blueprint)
    client = app.test_client()
    monkeypatch.setenv('PUPU_OPENBOX_TOOLS_BRIDGE_QA', '1')
    monkeypatch.setattr(routes, '_is_authorized', lambda: False)
    payload = {'chat_id': 'chat', 'operation_id': 'op', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)]}
    assert client.post('/api/openbox/tools/v1/prepare', json=payload).status_code == 401
    monkeypatch.setattr(routes, '_is_authorized', lambda: True)
    assert client.post('/api/openbox/tools/v1/prepare', json={**payload, 'extra': 1}).status_code == 400
    response = client.post('/api/openbox/tools/v1/prepare', json=payload)
    assert response.status_code == 200
    value = response.get_json()
    assert set(value) == {'binding_id', 'descriptor_digest', 'tools', 'unsupported'}
    assert client.post('/api/openbox/tools/v1/close', json={'binding_id': value['binding_id'], 'operation_id': 'op'}).status_code == 200


def test_queued_approval_is_denied_if_closed_before_consumer_takes_lock(tmp_path):
    prepared = bridge._dispatch('prepare', {'chat_id': 'chat', 'operation_id': 'race-op', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)]})
    base = {'binding_id': prepared['binding_id'], 'operation_id': 'race-op', 'call_id': 'c'}
    target = tmp_path / 'never-created'
    bridge._dispatch('call', {**base, 'name': 'write', 'arguments': {'path': str(target), 'content': 'no'}})
    pending = wait(base, {'waiting'})
    with bridge._LOCK:
        bridge._dispatch('respond', {**base, 'interaction_id': pending['interaction']['id'], 'approved': True})
        assert bridge._dispatch('close', {k: base[k] for k in ('binding_id', 'operation_id')})['state'] == 'unknown'
    for _ in range(200):
        if prepared['binding_id'] not in bridge._BINDINGS:
            break
        time.sleep(.01)
    assert prepared['binding_id'] not in bridge._BINDINGS
    assert not target.exists()


def test_unsupported_only_does_not_start_mcp_or_publish(monkeypatch):
    import unchain_adapter as adapter
    def forbidden(*args, **kwargs):
        raise AssertionError('unsupported MCP must not start')
    monkeypatch.setattr(adapter, '_build_selected_toolkits', forbidden)
    before = set(bridge._BINDINGS)
    with pytest.raises(ValueError):
        bridge._dispatch('prepare', {'chat_id': 'chat', 'operation_id': 'op', 'toolkit_ids': ['mcp.example'], 'workspace_roots': []})
    assert set(bridge._BINDINGS) == before


def test_empty_admitted_toolkit_is_shutdown(monkeypatch, tmp_path):
    import unchain_adapter as adapter
    from unchain.tools.toolkit import Toolkit
    toolkit = Toolkit()
    toolkit.register(lambda: None, name='shell')
    stopped = []
    monkeypatch.setattr(toolkit, 'shutdown', lambda: stopped.append(True))
    monkeypatch.setattr(adapter, '_build_selected_toolkits', lambda *args, **kwargs: [toolkit])
    monkeypatch.setattr(adapter, '_get_runtime_toolkit_metadata', lambda item: {'toolkit_id': 'core'})
    before = set(bridge._BINDINGS)
    with pytest.raises(ValueError):
        bridge._dispatch('prepare', {'chat_id': 'chat', 'operation_id': 'op', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)]})
    assert stopped == [True]
    assert set(bridge._BINDINGS) == before


def test_slow_prepare_does_not_hold_global_lock(monkeypatch, tmp_path):
    import threading
    import unchain_adapter as adapter
    from flask import Flask
    import routes
    original = adapter._build_selected_toolkits
    entered, release = threading.Event(), threading.Event()
    def slow(*args, **kwargs):
        entered.set()
        assert release.wait(3)
        return original(*args, **kwargs)
    monkeypatch.setattr(adapter, '_build_selected_toolkits', slow)
    monkeypatch.setattr(routes, '_is_authorized', lambda: True)
    monkeypatch.setenv('PUPU_OPENBOX_TOOLS_BRIDGE_QA', '1')
    app = Flask(__name__)
    app.register_blueprint(bridge.api_blueprint)
    outcome = []
    def prepare():
        with app.test_client() as client:
            outcome.append(client.post('/api/openbox/tools/v1/prepare', json={'chat_id': 'chat', 'operation_id': 'op', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)]}))
    worker = threading.Thread(target=prepare)
    worker.start()
    try:
        assert entered.wait(2)
        with app.test_client() as client:
            response = client.post('/api/openbox/tools/v1/poll', json={'binding_id': 'missing', 'operation_id': 'op', 'call_id': 'c'})
            assert response.status_code == 400
    finally:
        release.set()
        worker.join(3)
    assert not worker.is_alive() and outcome[0].status_code == 200
    binding = outcome[0].get_json()['binding_id']
    bridge._dispatch('close', {'binding_id': binding, 'operation_id': 'op'})


def test_descriptors_include_exact_normalized_roots_and_bind_digest(tmp_path):
    import json
    first = tmp_path / 'first'
    second = tmp_path / '二'
    first.mkdir()
    second.mkdir()
    def prepare(roots):
        return bridge._dispatch('prepare', {'chat_id': 'chat', 'operation_id': 'op', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': roots})
    first_result = prepare([str(first), str(second)])
    expected = json.dumps([str(first.resolve()), str(second.resolve())], ensure_ascii=False, separators=(',', ':'))
    for tool in first_result['tools']:
        assert tool['description'].endswith('Authorized workspace roots (absolute paths; JSON data): ' + expected)
    second_result = prepare([str(first)])
    assert first_result['descriptor_digest'] != second_result['descriptor_digest']
    for result in (first_result, second_result):
        bridge._dispatch('close', {'binding_id': result['binding_id'], 'operation_id': 'op'})


def test_oversized_workspace_context_fails_before_build(monkeypatch, tmp_path):
    import unchain_adapter as adapter
    created = []
    monkeypatch.setattr(adapter, '_build_selected_toolkits', lambda *args, **kwargs: created.append(True))
    before = set(bridge._BINDINGS)
    with pytest.raises(ValueError, match='workspace_context_too_large'):
        bridge._dispatch('prepare', {'chat_id': 'chat', 'operation_id': 'op', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)] * 200})
    assert not created
    assert set(bridge._BINDINGS) == before


def test_oversized_description_rejects_and_shuts_down_toolkit(monkeypatch, tmp_path):
    import unchain_adapter as adapter
    from unchain.tools.toolkit import Toolkit
    toolkit = Toolkit()
    toolkit.register(lambda: None, name='read', description='界' * 1400)
    stopped = []
    monkeypatch.setattr(toolkit, 'shutdown', lambda: stopped.append(True))
    monkeypatch.setattr(adapter, '_build_selected_toolkits', lambda *args, **kwargs: [toolkit])
    monkeypatch.setattr(adapter, '_get_runtime_toolkit_metadata', lambda item: {'toolkit_id': 'core'})
    before = set(bridge._BINDINGS)
    with pytest.raises(ValueError, match='tool_description_too_large'):
        bridge._dispatch('prepare', {'chat_id': 'chat', 'operation_id': 'op', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)]})
    assert stopped == [True]
    assert set(bridge._BINDINGS) == before

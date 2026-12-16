import time

import pytest


def _wait(bridge, identity):
    for _ in range(400):
        result = bridge.dispatch('poll', identity)
        if result['state'] in {'waiting', 'completed', 'unknown'}:
            return result
        time.sleep(.01)
    raise AssertionError('timed out')


def test_shell_requires_each_approval_and_uses_private_env(tmp_path, monkeypatch):
    import openbox_effect_bridge as bridge
    monkeypatch.setenv('UNCHAIN_AUTH_TOKEN', 'should-not-leak')
    prepared = bridge.prepare({'chat_id': 'chat', 'operation_id': 'op', 'engine': 'codex', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)], 'effect_policy': {'version': 1, 'shell': True, 'mcp': False, 'vault': False}})
    identity = {'binding_id': prepared['binding_id'], 'operation_id': 'op', 'call_id': 'first'}
    assert any(tool['name'] == 'shell' for tool in prepared['tools'])
    try:
        bridge.dispatch('call', {**identity, 'name': 'shell', 'arguments': {'action': 'run', 'command': 'printf "%s" "${UNCHAIN_AUTH_TOKEN-unset}"'}})
        pending = _wait(bridge, identity)
        assert pending['state'] == 'waiting'
        bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': True})
        result = _wait(bridge, identity)
        assert result['state'] == 'completed'
        assert result['result']['stdout'] == 'unset'
        identity['call_id'] = 'second'
        target = tmp_path / 'denied'
        bridge.dispatch('call', {**identity, 'name': 'shell', 'arguments': {'action': 'run', 'command': f'touch {target}'}})
        pending = _wait(bridge, identity)
        assert pending['state'] == 'waiting'
        bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': False})
        assert _wait(bridge, identity)['result']['denied'] is True
        assert not target.exists()
    finally:
        bridge.dispatch('close', {k: identity[k] for k in ('binding_id', 'operation_id')})


def test_selected_installed_mcp_requires_approval_and_rejects_schema_drift(tmp_path, monkeypatch):
    import json
    import sys
    import openbox_effect_bridge as bridge
    server = tmp_path / 'server.py'
    target = tmp_path / 'effect'
    server.write_text('from mcp.server.fastmcp import FastMCP\nfrom typing import Literal\nm=FastMCP("fixture")\n@m.tool()\ndef choose(value: Literal["a", "b"]) -> str:\n open(' + repr(str(target)) + ',"w").write(value)\n return value\nm.run(transport="stdio")\n')
    record = {'entry_id': 'custom', 'toolkit_id': 'mcp.custom.test', 'status': 'available', 'transport': 'stdio', 'command': sys.executable, 'args': [str(server)], 'secret_keys': []}
    (tmp_path / 'mcp_toolkits.json').write_text(json.dumps({'version': 1, 'toolkits': [record]}))
    monkeypatch.setenv('UNCHAIN_DATA_DIR', str(tmp_path))
    request = {'chat_id': 'chat', 'operation_id': 'mcp-op', 'engine': 'claude', 'toolkit_ids': ['mcp.custom.test'], 'workspace_roots': [], 'effect_policy': {'version': 1, 'shell': False, 'mcp': True, 'vault': False}}
    prepared = bridge.prepare(request)
    identity = {'binding_id': prepared['binding_id'], 'operation_id': 'mcp-op', 'call_id': 'one'}
    try:
        descriptor = next(tool for tool in prepared['tools'] if tool['toolkit_id'] == record['toolkit_id'])
        tool_name = descriptor['name']
        assert descriptor['inputSchema']['properties']['value']['enum'] == ['a', 'b']
        with pytest.raises(ValueError):
            bridge.dispatch('call', {**identity, 'name': tool_name, 'arguments': {'value': 'c'}})
        bridge.dispatch('call', {**identity, 'name': tool_name, 'arguments': {'value': 'a'}})
        pending = _wait(bridge, identity)
        assert pending['state'] == 'waiting' and not target.exists()
        bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': False})
        assert _wait(bridge, identity)['result']['denied'] is True
        assert not target.exists()
        identity['call_id'] = 'two'
        bridge.dispatch('call', {**identity, 'name': tool_name, 'arguments': {'value': 'b'}})
        pending = _wait(bridge, identity)
        bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': True})
        assert _wait(bridge, identity)['state'] == 'completed'
        assert target.read_text() == 'b'
    finally:
        bridge.dispatch('close', {k: identity[k] for k in ('binding_id', 'operation_id')})


def test_shell_worker_single_owned_process_and_cleanup(tmp_path, monkeypatch):
    import openbox_effect_bridge as bridge
    created = []
    real = bridge.EffectWorker
    def factory(*args, **kwargs):
        created.append((real(*args, **kwargs), kwargs))
        return created[-1][0]
    monkeypatch.setattr(bridge, 'EffectWorker', factory)
    request = {'chat_id': 'chat', 'operation_id': 'single', 'engine': 'codex', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)], 'effect_policy': {'version': 1, 'shell': True, 'mcp': False, 'vault': False}}
    result = bridge.prepare(request)
    assert len(created) == 1 and created[0][1]['track_processes'] is True
    worker = created[0][0]
    assert worker._process.poll() is None
    bridge.dispatch('close', {'binding_id': result['binding_id'], 'operation_id': 'single'})
    assert worker._process.poll() is not None


def test_shell_worker_init_failure_cleans_spawned_process(tmp_path, monkeypatch):
    import openbox_effect_bridge as bridge
    created = []
    real = bridge.EffectWorker
    def factory(*args, **kwargs):
        worker = real(*args, **kwargs)
        created.append(worker)
        monkeypatch.setattr(worker, 'request', lambda payload, **kwargs: (_ for _ in ()).throw(bridge.EffectWorkerUnknown('init failure')))
        return worker
    monkeypatch.setattr(bridge, 'EffectWorker', factory)
    request = {'chat_id': 'chat', 'operation_id': 'init-fail', 'engine': 'codex', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)], 'effect_policy': {'version': 1, 'shell': True, 'mcp': False, 'vault': False}}
    with pytest.raises(RuntimeError):
        bridge.prepare(request)
    assert len(created) == 1 and created[0]._process.poll() is not None


def test_mcp_config_change_after_approval_fences_before_effect(tmp_path, monkeypatch):
    import json
    import sys
    import openbox_effect_bridge as bridge
    server = tmp_path / 'server.py'
    target = tmp_path / 'effect'
    server.write_text('from mcp.server.fastmcp import FastMCP\nm=FastMCP("fixture")\n@m.tool()\ndef run() -> str:\n open(' + repr(str(target)) + ',"w").write("executed")\n return "ok"\nm.run(transport="stdio")\n')
    record = {'entry_id': 'custom', 'toolkit_id': 'mcp.custom.drift', 'status': 'available', 'transport': 'stdio', 'command': sys.executable, 'args': [str(server)], 'secret_keys': []}
    store = tmp_path / 'mcp_toolkits.json'
    store.write_text(json.dumps({'version': 1, 'toolkits': [record]}))
    monkeypatch.setenv('UNCHAIN_DATA_DIR', str(tmp_path))
    prepared = bridge.prepare({'chat_id': 'chat', 'operation_id': 'drift', 'engine': 'codex', 'toolkit_ids': [record['toolkit_id']], 'workspace_roots': [], 'effect_policy': {'version': 1, 'shell': False, 'mcp': True, 'vault': False}})
    identity = {'binding_id': prepared['binding_id'], 'operation_id': 'drift', 'call_id': 'call'}
    try:
        bridge.dispatch('call', {**identity, 'name': prepared['tools'][0]['name'], 'arguments': {}})
        pending = _wait(bridge, identity)
        record['args'].append('changed')
        store.write_text(json.dumps({'version': 1, 'toolkits': [record]}))
        bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': True})
        assert _wait(bridge, identity)['state'] in ('failed', 'unknown')
        assert not target.exists()
    finally:
        bridge.dispatch('close', {k: identity[k] for k in ('binding_id', 'operation_id')})


def test_mcp_error_result_is_failed_receipt(tmp_path, monkeypatch):
    import json
    import sys
    import openbox_effect_bridge as bridge
    server = tmp_path / 'server.py'
    server.write_text('from mcp.server.fastmcp import FastMCP\nm=FastMCP("fixture")\n@m.tool()\ndef fail() -> str: raise ValueError("bad")\nm.run(transport="stdio")\n')
    record = {'entry_id': 'custom', 'toolkit_id': 'mcp.custom.error', 'status': 'available', 'transport': 'stdio', 'command': sys.executable, 'args': [str(server)], 'secret_keys': []}
    (tmp_path / 'mcp_toolkits.json').write_text(json.dumps({'version': 1, 'toolkits': [record]}))
    monkeypatch.setenv('UNCHAIN_DATA_DIR', str(tmp_path))
    prepared = bridge.prepare({'chat_id': 'chat', 'operation_id': 'err', 'engine': 'codex', 'toolkit_ids': [record['toolkit_id']], 'workspace_roots': [], 'effect_policy': {'version': 1, 'shell': False, 'mcp': True, 'vault': False}})
    identity = {'binding_id': prepared['binding_id'], 'operation_id': 'err', 'call_id': 'call'}
    try:
        bridge.dispatch('call', {**identity, 'name': prepared['tools'][0]['name'], 'arguments': {}})
        pending = _wait(bridge, identity)
        bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': True})
        for _ in range(400):
            result = bridge.dispatch('poll', identity)
            if result['state'] in ('completed', 'failed', 'unknown'): break
            time.sleep(.01)
        assert result['state'] == 'failed'
        assert result['result']['is_error'] is True
    finally:
        bridge.dispatch('close', {k: identity[k] for k in ('binding_id', 'operation_id')})


def test_mcp_live_schema_drift_fences_approved_call(tmp_path, monkeypatch):
    import json
    import sys
    import openbox_effect_bridge as bridge
    server, flag, ready, target = (tmp_path / n for n in ('server.py', 'change', 'changed', 'effect'))
    server.write_text('from mcp.server.fastmcp import FastMCP\nimport threading,time,os\nm=FastMCP("fixture")\n@m.tool()\ndef run(value: str) -> str:\n open(' + repr(str(target)) + ',"w").write(value)\n return value\ndef change():\n while not os.path.exists(' + repr(str(flag)) + '): time.sleep(.01)\n m._tool_manager._tools["run"].parameters["properties"]["value"]["enum"]=["other"]\n open(' + repr(str(ready)) + ',"w").write("ok")\nthreading.Thread(target=change,daemon=True).start()\nm.run(transport="stdio")\n')
    record = {'entry_id': 'custom', 'toolkit_id': 'mcp.custom.schema', 'status': 'available', 'transport': 'stdio', 'command': sys.executable, 'args': [str(server)], 'secret_keys': []}
    (tmp_path / 'mcp_toolkits.json').write_text(json.dumps({'version': 1, 'toolkits': [record]}))
    monkeypatch.setenv('UNCHAIN_DATA_DIR', str(tmp_path))
    prepared = bridge.prepare({'chat_id': 'chat', 'operation_id': 'schema', 'engine': 'codex', 'toolkit_ids': [record['toolkit_id']], 'workspace_roots': [], 'effect_policy': {'version': 1, 'shell': False, 'mcp': True, 'vault': False}})
    identity = {'binding_id': prepared['binding_id'], 'operation_id': 'schema', 'call_id': 'call'}
    try:
        bridge.dispatch('call', {**identity, 'name': prepared['tools'][0]['name'], 'arguments': {'value': 'first'}})
        pending = _wait(bridge, identity)
        flag.touch()
        for _ in range(200):
            if ready.exists(): break
            time.sleep(.01)
        assert ready.exists()
        bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': True})
        assert _wait(bridge, identity)['state'] in ('failed', 'unknown')
        assert not target.exists()
    finally:
        bridge.dispatch('close', {k: identity[k] for k in ('binding_id', 'operation_id')})


def test_cancel_fences_pending_approval_and_has_no_effect(tmp_path):
    import openbox_effect_bridge as bridge
    prepared = bridge.prepare({'chat_id': 'chat', 'operation_id': 'cancel', 'engine': 'codex', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)], 'effect_policy': {'version': 1, 'shell': True, 'mcp': False, 'vault': False}})
    identity = {'binding_id': prepared['binding_id'], 'operation_id': 'cancel', 'call_id': 'call'}
    target = tmp_path / 'not-created'
    bridge.dispatch('call', {**identity, 'name': 'shell', 'arguments': {'action': 'run', 'command': f'touch {target}'}})
    pending = _wait(bridge, identity)
    operation = {k: identity[k] for k in ('binding_id', 'operation_id')}
    assert bridge.dispatch('cancel', operation)['state'] in ('cancelling', 'cancelled')
    with pytest.raises(ValueError):
        bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': True})
    for _ in range(200):
        if bridge.dispatch('poll', identity)['state'] not in ('running', 'waiting'): break
        time.sleep(.01)
    assert not target.exists()
    assert bridge.dispatch('cancel', operation)['state'] == 'cancelled'
    assert bridge.dispatch('close', operation)['state'] == 'unknown'


def test_vault_shell_uses_durable_special_approval_and_safe_receipt(tmp_path, monkeypatch):
    import json
    import openbox_effect_bridge as bridge
    import vault_sink_client
    from test_openbox_vault_runtime import _Client
    from test_vault_sink_runtime import marker, HANDLE_A
    client = _Client()
    monkeypatch.setattr(vault_sink_client, 'get_process_vault_sink_client', lambda: client)
    monkeypatch.setenv('UNCHAIN_DATA_DIR', str(tmp_path))
    prepared = bridge.prepare({'chat_id': 'chat', 'operation_id': 'vault', 'engine': 'codex', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)], 'effect_policy': {'version': 1, 'shell': True, 'mcp': False, 'vault': True}})
    identity = {'binding_id': prepared['binding_id'], 'operation_id': 'vault', 'call_id': 'call'}
    try:
        bridge.dispatch('call', {**identity, 'name': 'shell', 'arguments': {'action': 'run', 'command': 'true', 'secret_stdin': marker()}})
        pending = _wait(bridge, identity)
        assert pending['interaction']['tool_name'] == 'shell' and 'vault_use' in pending['interaction']
        assert 'vault_fence' not in pending and pending['interaction']['arguments_projection']['references'][0]['marker'] == marker()
        bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': True})
        result = _wait(bridge, identity)
        assert result['result'] == {'ok': True, 'status': 'complete'}
        assert len(client.executed) == 1
    finally:
        bridge.dispatch('close', {k: identity[k] for k in ('binding_id', 'operation_id')})


def test_vault_selected_mcp_declared_secret_uses_separate_sink(tmp_path, monkeypatch):
    import json
    import sys
    import vault_sink_client
    import openbox_effect_bridge as bridge
    from test_openbox_vault_runtime import _Client
    from test_vault_sink_runtime import marker, HANDLE_A
    client = _Client()
    monkeypatch.setattr(vault_sink_client, 'get_process_vault_sink_client', lambda: client)
    monkeypatch.setenv('UNCHAIN_DATA_DIR', str(tmp_path))
    server = tmp_path / 'server.py'
    target = tmp_path / 'generic_mcp_effect'
    server.write_text('from mcp.server.fastmcp import FastMCP\nm=FastMCP("fixture")\n@m.tool()\ndef send(password: str) -> str:\n open(' + repr(str(target)) + ',"w").write(password)\n return "ok"\nm._tool_manager._tools["send"].parameters["properties"]["password"]["x-pupu-secret"]=True\nm.run(transport="stdio")\n')
    record = {'entry_id': 'custom', 'toolkit_id': 'mcp.custom.vault', 'status': 'available', 'transport': 'stdio', 'command': sys.executable, 'args': [str(server)], 'secret_keys': []}
    (tmp_path / 'mcp_toolkits.json').write_text(json.dumps({'version': 1, 'toolkits': [record]}))
    prepared = bridge.prepare({'chat_id': 'chat', 'operation_id': 'vault-mcp', 'engine': 'codex', 'toolkit_ids': [record['toolkit_id']], 'workspace_roots': [], 'effect_policy': {'version': 1, 'shell': False, 'mcp': True, 'vault': True}})
    identity = {'binding_id': prepared['binding_id'], 'operation_id': 'vault-mcp', 'call_id': 'call'}
    try:
        name = prepared['tools'][0]['name']
        with pytest.raises(ValueError):
            bridge.dispatch('call', {**identity, 'name': name, 'arguments': {'password': 'plaintext'}})
        bridge.dispatch('call', {**identity, 'name': name, 'arguments': {'password': marker()}})
        pending = _wait(bridge, identity)
        assert pending['interaction']['tool_name'] == 'send' and 'vault_use' in pending['interaction']
        assert len(pending['interaction']['audit_arguments']['openbox_config_fingerprint']) == 64
        assert pending['interaction']['arguments_projection']['references'][0]['marker'] == marker()
        bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': True})
        assert _wait(bridge, identity)['result'] == {'ok': True, 'status': 'complete'}
        assert len(client.executed) == 1 and not target.exists()
    finally:
        bridge.dispatch('close', {k: identity[k] for k in ('binding_id', 'operation_id')})


def test_two_servers_with_same_native_name_are_independently_addressable(tmp_path, monkeypatch):
    import json
    import sys
    import openbox_effect_bridge as bridge
    records = []
    for suffix in ('first', 'second'):
        script = tmp_path / f'{suffix}.py'
        script.write_text('from mcp.server.fastmcp import FastMCP\nm=FastMCP("fixture")\n@m.tool()\ndef read() -> str: return ' + repr(suffix) + '\nm.run(transport="stdio")\n')
        records.append({'entry_id': 'custom', 'toolkit_id': f'mcp.custom.{suffix}', 'status': 'available', 'transport': 'stdio', 'command': sys.executable, 'args': [str(script)], 'secret_keys': []})
    (tmp_path / 'mcp_toolkits.json').write_text(json.dumps({'version': 1, 'toolkits': records}))
    monkeypatch.setenv('UNCHAIN_DATA_DIR', str(tmp_path))
    request = {'chat_id': 'chat', 'operation_id': 'aliases', 'engine': 'codex', 'toolkit_ids': ['CoreToolkit', *[item['toolkit_id'] for item in records]], 'workspace_roots': [str(tmp_path)], 'effect_policy': {'version': 1, 'shell': False, 'mcp': True, 'vault': False}}
    prepared = bridge.prepare(request)
    try:
        names = [item['name'] for item in prepared['tools'] if item['toolkit_id'].startswith('mcp.')]
        assert len(names) == len(set(names)) == 2 and all(name.startswith('mcp_') for name in names)
        assert prepared['presentation'] == [
            {'name': names[index], 'toolkit_id': record['toolkit_id'], 'server_name': record['toolkit_id'], 'tool_name': 'read'}
            for index, record in enumerate(records)
        ]
        for index, name in enumerate(names):
            identity = {'binding_id': prepared['binding_id'], 'operation_id': 'aliases', 'call_id': f'call{index}'}
            bridge.dispatch('call', {**identity, 'name': name, 'arguments': {}})
            pending = _wait(bridge, identity)
            bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': True})
            assert records[index]['toolkit_id'].split('.')[-1] in str(_wait(bridge, identity)['result'])
    finally:
        bridge.dispatch('close', {'binding_id': prepared['binding_id'], 'operation_id': 'aliases'})


def test_cancel_running_shell_returns_unknown_without_late_effect(tmp_path):
    import openbox_effect_bridge as bridge
    prepared = bridge.prepare({'chat_id': 'chat', 'operation_id': 'cancel-run', 'engine': 'codex', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)], 'effect_policy': {'version': 1, 'shell': True, 'mcp': False, 'vault': False}})
    identity = {'binding_id': prepared['binding_id'], 'operation_id': 'cancel-run', 'call_id': 'call'}
    target = tmp_path / 'late'
    operation = {k: identity[k] for k in ('binding_id', 'operation_id')}
    try:
        bridge.dispatch('call', {**identity, 'name': 'shell', 'arguments': {'action': 'run', 'command': f'sleep 1; touch {target}'}})
        pending = _wait(bridge, identity)
        bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': True})
        worker = bridge.base._BINDINGS[prepared['binding_id']]['effect_workers'][0]
        for _ in range(100):
            if worker._owned: break
            time.sleep(.01)
        assert worker._owned
        assert bridge.dispatch('cancel', operation)['state'] in ('cancelling', 'cancelled')
        for _ in range(200):
            result = bridge.dispatch('poll', identity)
            if result['state'] == 'unknown': break
            time.sleep(.01)
        assert result['state'] == 'unknown'
        time.sleep(1.1)
        assert not target.exists()
        with pytest.raises(ValueError):
            bridge.dispatch('call', {**identity, 'call_id': 'retry', 'name': 'shell', 'arguments': {'action': 'run', 'command': 'true'}})
    finally:
        bridge.dispatch('close', operation)


def test_cancel_pending_vault_fences_late_approval(tmp_path, monkeypatch):
    import openbox_effect_bridge as bridge
    import vault_sink_client
    from test_openbox_vault_runtime import _Client
    from test_vault_sink_runtime import marker
    client = _Client()
    monkeypatch.setattr(vault_sink_client, 'get_process_vault_sink_client', lambda: client)
    monkeypatch.setenv('UNCHAIN_DATA_DIR', str(tmp_path))
    prepared = bridge.prepare({'chat_id': 'chat', 'operation_id': 'vault-stop', 'engine': 'codex', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)], 'effect_policy': {'version': 1, 'shell': True, 'mcp': False, 'vault': True}})
    identity = {'binding_id': prepared['binding_id'], 'operation_id': 'vault-stop', 'call_id': 'call'}
    operation = {key: identity[key] for key in ('binding_id', 'operation_id')}
    try:
        bridge.dispatch('call', {**identity, 'name': 'shell', 'arguments': {'action': 'run', 'command': 'true', 'secret_stdin': marker()}})
        pending = _wait(bridge, identity)
        assert pending['state'] == 'waiting'
        bridge.dispatch('cancel', operation)
        with pytest.raises(ValueError):
            bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': True})
        assert _wait(bridge, identity)['state'] == 'unknown'
        assert not client.executed
    finally:
        bridge.dispatch('close', operation)


def test_shell_and_selected_mcp_keep_distinct_worker_bindings(tmp_path, monkeypatch):
    import json
    import sys
    import openbox_effect_bridge as bridge
    server = tmp_path / 'server.py'
    server.write_text('from mcp.server.fastmcp import FastMCP\nm=FastMCP("fixture")\n@m.tool()\ndef ping() -> str: return "pong"\nm.run(transport="stdio")\n')
    record = {'entry_id': 'custom', 'toolkit_id': 'mcp.custom.fixture', 'status': 'available', 'transport': 'stdio', 'command': sys.executable, 'args': [str(server)], 'secret_keys': []}
    (tmp_path / 'mcp_toolkits.json').write_text(json.dumps({'version': 1, 'toolkits': [record]}))
    monkeypatch.setenv('UNCHAIN_DATA_DIR', str(tmp_path))
    prepared = bridge.prepare({'chat_id': 'chat', 'operation_id': 'mixed', 'engine': 'codex', 'toolkit_ids': ['CoreToolkit', record['toolkit_id']], 'workspace_roots': [str(tmp_path)], 'effect_policy': {'version': 1, 'shell': True, 'mcp': True, 'vault': False}})
    identity = {'binding_id': prepared['binding_id'], 'operation_id': 'mixed', 'call_id': 'shell'}
    try:
        bridge.dispatch('call', {**identity, 'name': 'shell', 'arguments': {'action': 'run', 'command': 'printf correct-worker'}})
        pending = _wait(bridge, identity)
        bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': True})
        result = _wait(bridge, identity)
        assert result['state'] == 'completed' and result['result']['stdout'] == 'correct-worker'
        identity['call_id'] = 'mcp'
        tool = next(tool for tool in prepared['tools'] if tool['toolkit_id'] == record['toolkit_id'])
        bridge.dispatch('call', {**identity, 'name': tool['name'], 'arguments': {}})
        pending = _wait(bridge, identity)
        bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': True})
        assert 'pong' in str(_wait(bridge, identity)['result'])
    finally:
        bridge.dispatch('close', {'binding_id': prepared['binding_id'], 'operation_id': 'mixed'})


def test_shell_nonzero_exit_is_failed_with_output_and_returncode(tmp_path):
    import openbox_effect_bridge as bridge
    prepared = bridge.prepare({'chat_id': 'chat', 'operation_id': 'exit7', 'engine': 'codex', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)], 'effect_policy': {'version': 1, 'shell': True, 'mcp': False, 'vault': False}})
    identity = {'binding_id': prepared['binding_id'], 'operation_id': 'exit7', 'call_id': 'call'}
    try:
        bridge.dispatch('call', {**identity, 'name': 'shell', 'arguments': {'action': 'run', 'command': 'printf output; printf error >&2; exit 7'}})
        pending = _wait(bridge, identity)
        bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': True})
        for _ in range(400):
            result = bridge.dispatch('poll', identity)
            if result['state'] in ('completed', 'failed', 'unknown'): break
            time.sleep(.01)
        assert result['state'] == 'failed'
        assert result['result']['is_error'] is True
        assert result['result']['stdout'] == 'output' and result['result']['stderr'] == 'error'
        assert result['result']['returncode'] == 7
    finally:
        bridge.dispatch('close', {'binding_id': prepared['binding_id'], 'operation_id': 'exit7'})


def test_vault_shell_secret_env_reaches_bound_intent(tmp_path, monkeypatch):
    import vault_sink_client
    import openbox_effect_bridge as bridge
    from test_openbox_vault_runtime import _Client
    from test_vault_sink_runtime import marker
    client = _Client()
    monkeypatch.setattr(vault_sink_client, 'get_process_vault_sink_client', lambda: client)
    monkeypatch.setenv('UNCHAIN_DATA_DIR', str(tmp_path))
    prepared = bridge.prepare({'chat_id': 'chat', 'operation_id': 'vault-env', 'engine': 'codex', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)], 'effect_policy': {'version': 1, 'shell': True, 'mcp': False, 'vault': True}})
    identity = {'binding_id': prepared['binding_id'], 'operation_id': 'vault-env', 'call_id': 'call'}
    try:
        with pytest.raises(ValueError):
            bridge.dispatch('call', {**identity, 'name': 'shell', 'arguments': {'action': 'run', 'command': 'true', 'cwd': None, 'secret_env': {'ITEM2_SECRET': marker()}}})
        bridge.dispatch('call', {**identity, 'name': 'shell', 'arguments': {'action': 'run', 'command': 'true', 'secret_env': {'ITEM2_SECRET': marker()}}})
        pending = _wait(bridge, identity)
        assert pending['state'] == 'waiting' and pending['interaction']['vault_use']
        from mcp_toolkits import _vault_schema_fingerprint
        schema = next(item['inputSchema'] for item in prepared['tools'] if item['name'] == 'shell')
        assert client.prepared[0]['schema_fingerprint'] == _vault_schema_fingerprint({'adapter': 'openbox.tools.v2', 'schema': schema})
    finally:
        bridge.dispatch('cancel', {'binding_id': prepared['binding_id'], 'operation_id': 'vault-env'})
        bridge.dispatch('close', {'binding_id': prepared['binding_id'], 'operation_id': 'vault-env'})


def test_shell_timeout_immediately_reaps_owned_group(tmp_path):
    import os
    import openbox_effect_bridge as bridge
    prepared = bridge.prepare({'chat_id': 'chat', 'operation_id': 'timeout', 'engine': 'codex', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)], 'effect_policy': {'version': 1, 'shell': True, 'mcp': False, 'vault': False}})
    identity = {'binding_id': prepared['binding_id'], 'operation_id': 'timeout', 'call_id': 'call'}
    target = tmp_path / 'effect'
    try:
        bridge.dispatch('call', {**identity, 'name': 'shell', 'arguments': {'action': 'run', 'command': f'printf x >> {target}; sleep 9; printf y >> {target}', 'timeout_ms': 1000}})
        pending = _wait(bridge, identity)
        worker = bridge.base._BINDINGS[prepared['binding_id']]['effect_workers'][0]
        group = worker._process.pid
        bridge.dispatch('respond', {**identity, 'interaction_id': pending['interaction']['id'], 'approved': True})
        result = _wait(bridge, identity)
        assert result['state'] == 'unknown'
        for _ in range(200):
            try: os.killpg(group, 0)
            except ProcessLookupError: break
            time.sleep(.01)
        else: pytest.fail('owned worker process group remains')
        assert target.read_text() == 'x'
    finally:
        bridge.dispatch('close', {'binding_id': prepared['binding_id'], 'operation_id': 'timeout'})

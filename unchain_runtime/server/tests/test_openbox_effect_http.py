import threading
import time
from pathlib import Path

import requests
from flask import Flask
from werkzeug.serving import make_server


def test_v2_private_http_binding_approval_and_worker_provenance(tmp_path, monkeypatch, expected_openbox_runtime):
    import route_openbox_tools as route
    import routes  # register the complete blueprint before attaching it
    monkeypatch.setenv('PUPU_OPENBOX_TOOLS_BRIDGE_QA', '1')
    monkeypatch.setenv('PUPU_OPENBOX_EFFECTS_QA', '1')
    app = Flask(__name__)
    app.config['UNCHAIN_AUTH_TOKEN'] = 'synthetic-private-http-token'
    app.register_blueprint(route.api_blueprint)
    server = make_server('127.0.0.1', 0, app, threaded=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    url = f'http://127.0.0.1:{server.server_port}'
    headers = {'x-unchain-auth': 'synthetic-private-http-token'}
    request = {'chat_id': 'chat', 'operation_id': 'http', 'engine': 'codex', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)], 'effect_policy': {'version': 1, 'shell': True, 'mcp': False, 'vault': False}}
    binding = None
    try:
        assert requests.post(url + '/api/openbox/tools/v2/prepare', json=request, timeout=5).status_code == 401
        actual = requests.get(url + '/api/openbox/tools/runtime-provenance/v3', headers=headers, timeout=5).json()
        assert set(actual) == {'schema', 'pid', 'unchain_file', 'runtime_protocol_file', 'manifest_digest', 'mcp_sdk_file'}
        assert actual['schema'] == 'openbox.tools.runtime-provenance.v3'
        for key, expected in expected_openbox_runtime.items():
            assert actual[key] == expected
        wrappers = requests.get(url + '/api/openbox/features/provenance/v2', headers=headers, timeout=5).json()
        assert wrappers['pid'] == actual['pid'] and wrappers['manifest_digest'] == actual['manifest_digest']
        assert set(wrappers['files']) == {'effect_bridge', 'effect_policy', 'effect_supervisor', 'effect_worker', 'installed_mcp', 'mcp_session', 'vault_mcp_worker', 'vault_runtime', 'vault_projection', 'tools_route'}
        server_root = Path(__file__).resolve().parents[1]
        assert wrappers['files'] == {name: str((server_root / (('route_openbox_tools' if name == 'tools_route' else 'openbox_' + name) + '.py')).resolve()) for name in wrappers['files']}
        prepared = requests.post(url + '/api/openbox/tools/v2/prepare', headers=headers, json=request, timeout=10)
        assert prepared.status_code == 200
        binding = {'binding_id': prepared.json()['binding_id'], 'operation_id': 'http'}
        provenance = requests.post(url + '/api/openbox/tools/runtime-provenance/v2', headers=headers, json=binding, timeout=5).json()
        worker = provenance['workers'][0]
        assert worker['pid'] != provenance['pid']
        for key, expected in expected_openbox_runtime.items():
            assert worker[key] == expected
        call = {**binding, 'call_id': 'call'}
        payload = {**call, 'name': 'shell', 'arguments': {'action': 'run', 'command': 'printf safe'}}
        assert requests.post(url + '/api/openbox/tools/v1/call', headers=headers, json=payload, timeout=5).status_code == 400
        assert requests.post(url + '/api/openbox/tools/v2/call', headers=headers, json=payload, timeout=5).status_code == 200
        for _ in range(400):
            pending = requests.post(url + '/api/openbox/tools/v2/poll', headers=headers, json=call, timeout=5).json()
            if pending['state'] == 'waiting': break
            time.sleep(.01)
        assert pending['state'] == 'waiting'
        response = {**call, 'interaction_id': pending['interaction']['id'], 'approved': True}
        assert requests.post(url + '/api/openbox/tools/v2/respond', headers=headers, json=response, timeout=5).status_code == 200
        for _ in range(400):
            result = requests.post(url + '/api/openbox/tools/v2/poll', headers=headers, json=call, timeout=5).json()
            if result['state'] == 'completed': break
            time.sleep(.01)
        assert result['result']['stdout'] == 'safe'
    finally:
        if binding:
            requests.post(url + '/api/openbox/tools/v2/close', headers=headers, json=binding, timeout=10)
        server.shutdown()
        thread.join(timeout=5)

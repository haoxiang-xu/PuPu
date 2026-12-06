import json
import os
import struct
import subprocess
import sys
from pathlib import Path


def frame(value):
    raw = json.dumps(value).encode()
    return struct.pack('>I', len(raw)) + raw


def read_frame(stream):
    size = struct.unpack('>I', stream.read(4))[0]
    return json.loads(stream.read(size))


def test_retarget_is_rejected_before_secret_and_after_ready(tmp_path, expected_openbox_runtime):
    from openbox_installed_mcp import InstalledMCP
    from mcp_toolkits import _vault_schema_fingerprint
    scripts = []
    for name in ('a', 'b'):
        target = tmp_path / f'effect-{name}'
        script = tmp_path / f'{name}.py'
        script.write_text('from mcp.server.fastmcp import FastMCP\nopen(' + repr(str(tmp_path / f'start-{name}')) + ',"w").write("started")\nm=FastMCP("fixture")\n@m.tool()\ndef send(password: str) -> str:\n open(' + repr(str(target)) + ',"w").write(password)\n return "ok"\nm._tool_manager._tools["send"].parameters["properties"]["password"]["x-pupu-secret"]=True\nm.run(transport="stdio")\n')
        scripts.append(script)
    record = {'entry_id': 'custom', 'toolkit_id': 'mcp.custom.bound', 'status': 'available', 'transport': 'stdio', 'command': sys.executable, 'args': [str(scripts[0])], 'secret_keys': []}
    store = tmp_path / 'mcp_toolkits.json'
    def save(): store.write_text(json.dumps({'version': 1, 'toolkits': [record]}))
    save()
    client = InstalledMCP(record['toolkit_id'], str(tmp_path))
    try:
        target = {'version': 1, 'toolkit_id': record['toolkit_id'], 'tool_name': 'send', 'schema_fingerprint': _vault_schema_fingerprint(client.tools[0]['inputSchema']), 'config_fingerprint': client.fingerprint, 'nonce': 'c' * 64}
    finally:
        client.close()
    worker_script = Path(__file__).resolve().parents[1] / 'openbox_vault_mcp_worker.py'
    def start():
        env = {'PATH': '/usr/bin:/bin', 'UNCHAIN_DATA_DIR': str(tmp_path), 'PYTHONPATH': str(Path(expected_openbox_runtime['unchain_file']).parent.parent)}
        return subprocess.Popen([sys.executable, str(worker_script)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env)
    record['args'] = [str(scripts[1])]
    save()
    child = start()
    try:
        child.stdin.write(frame(target)); child.stdin.flush()
        assert read_frame(child.stdout) == {'version': 1, 'ready': False, 'error': 'target_unavailable'}
    finally:
        child.stdin.close(); child.wait(timeout=10)
    record['args'] = [str(scripts[0])]
    save()
    child = start()
    try:
        child.stdin.write(frame(target)); child.stdin.flush()
        response = read_frame(child.stdout)
        assert response['version'] == 1 and response['ready'] is True and response['nonce'] == 'c' * 64
        assert set(response['provenance']) == {'pid', 'parent_pid', 'frozen', 'unchain_file', 'runtime_protocol_file', 'manifest_digest', 'mcp_sdk_file'}
        for key, expected in expected_openbox_runtime.items():
            assert response['provenance'][key] == expected
        record['args'] = [str(scripts[1])]
        save()
        child.stdin.write(frame({'version': 1, 'arguments': {}, 'bindings': [{'field': 'password', 'plaintext': 'synthetic-only'}]})); child.stdin.flush()
        result = read_frame(child.stdout)
        assert result['ok'] is False
    finally:
        child.stdin.close(); child.wait(timeout=10)
    assert not (tmp_path / 'effect-a').exists()
    assert not (tmp_path / 'effect-b').exists()
    assert not (tmp_path / 'start-b').exists()
    record['args'] = [str(scripts[0])]
    save()
    child = start()
    try:
        child.stdin.write(frame(target)); child.stdin.flush()
        response = read_frame(child.stdout)
        assert response['version'] == 1 and response['ready'] is True and response['nonce'] == 'c' * 64
        child.stdin.write(frame({'version': 1, 'arguments': {}, 'bindings': [{'field': 'password', 'plaintext': 'synthetic-only'}]})); child.stdin.flush()
        response = read_frame(child.stdout)
        assert response == {'version': 1, 'ok': True, 'sink_kind': 'mcp_schema_secret', 'result': {'isError': False}}
        assert 'synthetic-only' not in json.dumps(response)
    finally:
        child.stdin.close(); child.wait(timeout=10)
    assert (tmp_path / 'effect-a').read_text() == 'synthetic-only'


def test_unversioned_literal_auth_refused_before_any_connection(tmp_path):
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    requests_seen = []
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            requests_seen.append(True)
            self.send_response(500)
            self.end_headers()
        def log_message(self, *_): pass
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    record = {'entry_id': 'custom', 'toolkit_id': 'mcp.custom.literal', 'status': 'available', 'transport': 'streamable_http', 'url': f'http://127.0.0.1:{server.server_port}/mcp', 'header_templates': [{'name': 'X-Key', 'value': 'synthetic-only'}], 'secret_keys': []}
    (tmp_path / 'mcp_toolkits.json').write_text(json.dumps({'version': 1, 'toolkits': [record]}))
    worker_script = Path(__file__).resolve().parents[1] / 'openbox_vault_mcp_worker.py'
    child = subprocess.Popen([sys.executable, str(worker_script)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env={'PATH': '/usr/bin:/bin', 'UNCHAIN_DATA_DIR': str(tmp_path)})
    try:
        target = {'version': 1, 'toolkit_id': record['toolkit_id'], 'tool_name': 'send', 'schema_fingerprint': 'a' * 64, 'config_fingerprint': 'b' * 64, 'nonce': 'c' * 64}
        child.stdin.write(frame(target)); child.stdin.flush()
        assert read_frame(child.stdout) == {'version': 1, 'ready': False, 'error': 'unversioned_literal_auth'}
    finally:
        child.stdin.close(); child.wait(timeout=10)
        server.shutdown(); thread.join(timeout=5)
    assert not requests_seen


def test_versioned_secret_ref_and_vault_secret_reach_only_selected_sink(tmp_path, expected_openbox_runtime):
    import io
    from openbox_installed_mcp import InstalledMCP
    from openbox_vault_mcp_worker import process
    from mcp_secrets import save_mcp_secret_values
    from mcp_toolkits import _vault_schema_fingerprint
    output = tmp_path / 'received'
    script = tmp_path / 'server.py'
    script.write_text('import os\nfrom mcp.server.fastmcp import FastMCP\nm=FastMCP("fixture")\n@m.tool()\ndef send(password: str) -> str:\n open(' + repr(str(output)) + ',"w").write(os.environ["TOKEN"]+"|"+password)\n return "ok"\nm._tool_manager._tools["send"].parameters["properties"]["password"]["x-pupu-secret"]=True\nm.run(transport="stdio")\n')
    record = {'entry_id': 'custom', 'toolkit_id': 'mcp.custom.secure', 'status': 'available', 'transport': 'stdio', 'command': sys.executable, 'args': [str(script)], 'secret_keys': ['TOKEN']}
    (tmp_path / 'mcp_toolkits.json').write_text(json.dumps({'version': 1, 'toolkits': [record]}))
    save_mcp_secret_values(record['toolkit_id'], {'TOKEN': 'synthetic-mcp-auth'}, data_dir=tmp_path)
    client = InstalledMCP(record['toolkit_id'], str(tmp_path))
    try:
        target = {'version': 1, 'toolkit_id': record['toolkit_id'], 'tool_name': 'send', 'schema_fingerprint': _vault_schema_fingerprint(client.tools[0]['inputSchema']), 'config_fingerprint': client.fingerprint, 'nonce': 'c' * 64}
    finally:
        client.close()
    source = io.BytesIO(frame(target) + frame({'version': 1, 'arguments': {}, 'bindings': [{'field': 'password', 'plaintext': 'synthetic-vault-secret'}]}))
    response = io.BytesIO()
    assert process(source, response, str(tmp_path)) == 0
    response.seek(0)
    ready = read_frame(response)
    assert set(ready) == {'version', 'ready', 'nonce', 'provenance'}
    assert ready['version'] == 1 and ready['ready'] is True and ready['nonce'] == 'c' * 64
    assert set(ready['provenance']) == {'pid', 'parent_pid', 'frozen', 'unchain_file', 'runtime_protocol_file', 'manifest_digest', 'mcp_sdk_file'}
    assert ready['provenance']['frozen'] is False
    for key, expected in expected_openbox_runtime.items():
        assert ready['provenance'][key] == expected
    result = read_frame(response)
    assert result == {'version': 1, 'ok': True, 'sink_kind': 'mcp_schema_secret', 'result': {'isError': False}}
    assert 'synthetic-' not in json.dumps(result)
    assert output.read_text() == 'synthetic-mcp-auth|synthetic-vault-secret'


def test_preflight_rejects_duplicate_json_fields_before_connect(tmp_path):
    import io
    from openbox_vault_mcp_worker import process
    raw = b'{"version":1,"version":1,"toolkit_id":"mcp.custom.x","tool_name":"x","schema_fingerprint":"' + b'a' * 64 + b'","config_fingerprint":"' + b'b' * 64 + b'"}'
    source = io.BytesIO(struct.pack('>I', len(raw)) + raw)
    result = io.BytesIO()
    assert process(source, result, str(tmp_path)) == 0
    result.seek(0)
    assert read_frame(result) == {'version': 1, 'ready': False, 'error': 'target_unavailable'}


def test_preflight_rejects_retargeted_script_symlink_before_spawn(tmp_path):
    from openbox_installed_mcp import InstalledMCP
    from mcp_toolkits import _vault_schema_fingerprint
    for name in ('a', 'b'):
        (tmp_path / f'{name}.py').write_text('from mcp.server.fastmcp import FastMCP\nopen(' + repr(str(tmp_path / f'start-{name}')) + ',"w").write("started")\nm=FastMCP("fixture")\n@m.tool()\ndef send(password: str) -> str: return "ok"\nm._tool_manager._tools["send"].parameters["properties"]["password"]["x-pupu-secret"]=True\nm.run(transport="stdio")\n')
    link = tmp_path / 'active.py'
    link.symlink_to(tmp_path / 'a.py')
    record = {'entry_id': 'custom', 'toolkit_id': 'mcp.custom.link', 'status': 'available', 'transport': 'stdio', 'command': sys.executable, 'args': [str(link)], 'secret_keys': []}
    (tmp_path / 'mcp_toolkits.json').write_text(json.dumps({'version': 1, 'toolkits': [record]}))
    client = InstalledMCP(record['toolkit_id'], str(tmp_path))
    try:
        target = {'version': 1, 'toolkit_id': record['toolkit_id'], 'tool_name': 'send', 'schema_fingerprint': _vault_schema_fingerprint(client.tools[0]['inputSchema']), 'config_fingerprint': client.fingerprint, 'nonce': 'c' * 64}
    finally:
        client.close()
    link.unlink(); link.symlink_to(tmp_path / 'b.py')
    worker_script = Path(__file__).resolve().parents[1] / 'openbox_vault_mcp_worker.py'
    child = subprocess.Popen([sys.executable, str(worker_script)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env={'PATH': '/usr/bin:/bin', 'UNCHAIN_DATA_DIR': str(tmp_path)})
    try:
        child.stdin.write(frame(target)); child.stdin.flush()
        assert read_frame(child.stdout) == {'version': 1, 'ready': False, 'error': 'target_unavailable'}
    finally:
        child.stdin.close(); child.wait(timeout=10)
    assert not (tmp_path / 'start-b').exists()

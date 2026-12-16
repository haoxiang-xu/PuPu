import os
import sys

import pytest


def test_worker_protocol_uses_minimal_environment_and_deadline(tmp_path, monkeypatch):
    from openbox_effect_supervisor import EffectWorker, EffectWorkerUnknown
    monkeypatch.setenv('UNCHAIN_AUTH_TOKEN', 'never-inherit-this')
    program = tmp_path / 'worker.py'
    program.write_text('import json,os,sys,time\nfor line in sys.stdin:\n x=json.loads(line)\n if x.get("sleep"): time.sleep(3)\n print(json.dumps({"auth":os.getenv("UNCHAIN_AUTH_TOKEN"),"home":os.getenv("HOME")}),flush=True)\n')
    worker = EffectWorker([sys.executable, str(program)], timeout=0.3)
    try:
        result = worker.request({})
        assert result['auth'] is None
        assert result['home'] != os.path.expanduser('~')
        with pytest.raises(EffectWorkerUnknown):
            worker.request({'sleep': True})
        with pytest.raises(EffectWorkerUnknown):
            worker.request({})
    finally:
        worker.close()


def test_real_core_shell_isolated_environment_and_workspace(tmp_path, monkeypatch):
    from pathlib import Path
    from openbox_effect_supervisor import EffectWorker
    monkeypatch.setenv('UNCHAIN_AUTH_TOKEN', 'must-not-be-in-child')
    worker_script = Path(__file__).resolve().parents[1] / 'openbox_effect_worker.py'
    worker = EffectWorker([sys.executable, str(worker_script)], timeout=10, track_processes=True)
    try:
        ready = worker.request({'action': 'prepare_shell', 'workspace_roots': [str(tmp_path)]})
        assert ready['schema']['name'] == 'shell'
        result = worker.request({'action': 'shell', 'arguments': {'action': 'run', 'command': 'printf "%s" "${UNCHAIN_AUTH_TOKEN-unset}"'}})
        assert result['result']['stdout'] == 'unset'
        assert result['result']['cwd'] == str(tmp_path.resolve())
    finally:
        worker.close()


def test_real_local_mcp_preserves_raw_schema_and_calls(tmp_path):
    from pathlib import Path
    from openbox_effect_supervisor import EffectWorker
    server = tmp_path / 'server.py'
    server.write_text('from mcp.server.fastmcp import FastMCP\nfrom typing import Literal\nm=FastMCP("fixture")\n@m.tool()\ndef choose(value: Literal["a", "b"]) -> str:\n return value\nm.run(transport="stdio")\n')
    worker_script = Path(__file__).resolve().parents[1] / 'openbox_effect_worker.py'
    worker = EffectWorker([sys.executable, str(worker_script)], timeout=20, track_processes=True)
    try:
        ready = worker.request({'action': 'prepare_mcp', 'command': sys.executable, 'args': [str(server)]})
        schema = next(tool['inputSchema'] for tool in ready['tools'] if tool['name'] == 'choose')
        assert schema['properties']['value']['enum'] == ['a', 'b']
        assert worker.request({'action': 'mcp', 'name': 'choose', 'arguments': {'value': 'c'}}) == {'error': 'invalid_arguments'}
        result = worker.request({'action': 'mcp', 'name': 'choose', 'arguments': {'value': 'b'}})
        assert 'b' in str(result['result'])
    finally:
        worker.close()


def test_real_core_background_job_lifecycle(tmp_path):
    from pathlib import Path
    from openbox_effect_supervisor import EffectWorker
    worker_script = Path(__file__).resolve().parents[1] / 'openbox_effect_worker.py'
    worker = EffectWorker([sys.executable, str(worker_script)], timeout=10, track_processes=True)
    try:
        worker.request({'action': 'prepare_shell', 'workspace_roots': [str(tmp_path)]})
        run = worker.request({'action': 'shell', 'arguments': {'action': 'run', 'command': 'sleep 30', 'run_in_background': True}})['result']
        assert run['status'] == 'running'
        assert len(worker._owned) == 1
        task_id = run['task_id']
        assert worker.request({'action': 'shell', 'arguments': {'action': 'poll', 'task_id': task_id}})['result']['status'] == 'running'
        killed = worker.request({'action': 'shell', 'arguments': {'action': 'kill', 'task_id': task_id}})['result']
        assert killed['status'] in ('killed', 'completed')
    finally:
        worker.close()


def test_selected_installed_mcp_worker_and_missing_selection(tmp_path):
    import json
    from pathlib import Path
    from openbox_effect_supervisor import EffectWorker
    server = tmp_path / 'server.py'
    server.write_text('from mcp.server.fastmcp import FastMCP\nm=FastMCP("fixture")\n@m.tool()\ndef ping(value: str) -> str: return value\nm.run(transport="stdio")\n')
    record = {'entry_id': 'custom', 'toolkit_id': 'mcp.custom.test', 'status': 'available', 'transport': 'stdio', 'command': sys.executable, 'args': [str(server)], 'secret_keys': []}
    (tmp_path / 'mcp_toolkits.json').write_text(json.dumps({'version': 1, 'toolkits': [record]}))
    worker_script = Path(__file__).resolve().parents[1] / 'openbox_effect_worker.py'
    worker = EffectWorker([sys.executable, str(worker_script)], timeout=20, track_processes=True)
    try:
        ready = worker.request({'action': 'prepare_installed_mcp', 'toolkit_id': 'mcp.custom.test', 'data_dir': str(tmp_path)})
        assert len(ready['config_fingerprint']) == 64
        assert any(item['name'] == 'ping' for item in ready['tools'])
        assert 'hello' in str(worker.request({'action': 'mcp', 'name': 'ping', 'arguments': {'value': 'hello'}}))
    finally:
        worker.close()
    other = EffectWorker([sys.executable, str(worker_script)], timeout=20, track_processes=True)
    try:
        assert other.request({'action': 'prepare_installed_mcp', 'toolkit_id': 'mcp.custom.missing', 'data_dir': str(tmp_path)}) == {'error': 'worker_request_rejected'}
    finally:
        other.close()


def test_close_without_matching_ack_is_unknown(tmp_path):
    from openbox_effect_supervisor import EffectWorker
    program = tmp_path / 'bad-close.py'
    program.write_text('import json,sys\nfor line in sys.stdin:\n print(json.dumps({"closed":False}),flush=True)\n')
    worker = EffectWorker([sys.executable, str(program)], timeout=2)
    assert worker.close() is False
    assert worker._process.poll() is not None


def test_close_kills_group_after_shell_leader_exits(tmp_path):
    import signal
    import time
    from pathlib import Path
    from openbox_effect_supervisor import EffectWorker
    pidfile = tmp_path / 'child.pid'
    worker_script = Path(__file__).resolve().parents[1] / 'openbox_effect_worker.py'
    worker = EffectWorker([sys.executable, str(worker_script)], timeout=10, track_processes=True)
    child = None
    try:
        worker.request({'action': 'prepare_shell', 'workspace_roots': [str(tmp_path)]})
        worker.request({'action': 'shell', 'arguments': {'action': 'run', 'command': f'sleep 30 & echo $! > {pidfile}; exit 0', 'run_in_background': True}})
        for _ in range(100):
            if pidfile.exists(): break
            time.sleep(.01)
        child = int(pidfile.read_text())
        group = worker._owned[0]['pgid']
        for _ in range(100):
            try:
                os.getpgid(worker._owned[0]['pid'])
            except ProcessLookupError:
                break
            time.sleep(.01)
        worker.close()
        for _ in range(100):
            try:
                os.killpg(group, 0)
            except ProcessLookupError:
                break
            time.sleep(.01)
        else:
            pytest.fail('owned process group remained alive')
    finally:
        worker.close()
        if child:
            try: os.kill(child, signal.SIGKILL)
            except ProcessLookupError: pass


def test_mcp_schema_rejects_remote_refs_without_fetching():
    from openbox_mcp_session import MCPSession
    with pytest.raises(ValueError):
        MCPSession._validate_schema({'type': 'object', 'properties': {'x': {'$ref': 'http://127.0.0.1:1/schema'}}})


def test_frozen_python_child_provenance_requires_real_parent_and_group(monkeypatch, tmp_path):
    import ctypes
    import openbox_effect_supervisor as module
    from unchain.runtime import runtime_protocol
    class FakeLib:
        def proc_pidpath(self, pid, buffer, size):
            buffer.value = b'/private/app/unchain-server'
            return len(buffer.value)
    class FakeProcess: pid = 501
    worker = object.__new__(module.EffectWorker)
    worker._process = FakeProcess()
    worker._command = '/private/app/unchain-server'
    worker._temporary = type('Tmp', (), {'name': str(tmp_path)})()
    monkeypatch.setattr(module.sys, 'frozen', True, raising=False)
    monkeypatch.setattr(module.sys, 'platform', 'darwin')
    monkeypatch.setattr(module.sys, 'executable', '/private/app/unchain-server')
    monkeypatch.setattr(module.os, 'getpgid', lambda pid: 501)
    monkeypatch.setattr(module.subprocess, 'check_output', lambda *args, **kwargs: b'501\n')
    monkeypatch.setattr(ctypes, 'CDLL', lambda path: FakeLib())
    root = str(tmp_path / '_MEIabc')
    os.mkdir(root)
    value = {'pid': 502, 'parent_pid': 501, 'frozen': True, 'unchain_file': root + '/unchain/__init__.py',
             'runtime_protocol_file': root + '/unchain/runtime/runtime_protocol.py',
             'shell_file': root + '/unchain/toolkits/builtin/core/coding_backend.py',
             'manifest_digest': runtime_protocol.runtime_protocol_manifest()['manifest_digest']}
    worker.verify_provenance(value, 'shell')
    bad_root = str(tmp_path.parent / '_MEIoutside')
    os.makedirs(bad_root, exist_ok=True)
    outside = {**value, 'unchain_file': bad_root + '/unchain/__init__.py',
               'runtime_protocol_file': bad_root + '/unchain/runtime/runtime_protocol.py',
               'shell_file': bad_root + '/unchain/toolkits/builtin/core/coding_backend.py'}
    with pytest.raises(ValueError): worker.verify_provenance(outside, 'shell')
    monkeypatch.setattr(module.os, 'getpgid', lambda pid: 999)
    with pytest.raises(ValueError): worker.verify_provenance(value, 'shell')

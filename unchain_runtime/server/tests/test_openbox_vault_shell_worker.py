import json
import os
import signal
import struct
import subprocess
import sys
import time
from pathlib import Path


def test_openbox_vault_shell_stop_kills_owned_descendants(tmp_path):
    target = tmp_path / 'effect'
    main = Path(__file__).resolve().parents[1] / 'main.py'
    payload = {'version': 1, 'sink_kind': 'shell_secret_env', 'plaintext_bindings': [{'field': 'TOKEN', 'plaintext': 'synthetic-vault'}], 'audit_arguments': {'action': 'run', 'command': f'printf x >> {target}; sleep 2; printf y >> {target}', 'cwd': str(tmp_path), 'secret_fields': ['TOKEN']}, 'toolkit_metadata': {}}
    raw = json.dumps(payload).encode()
    env = {'PATH': '/usr/bin:/bin', 'HOME': str(tmp_path), 'TMPDIR': str(tmp_path)}
    child = subprocess.Popen([sys.executable, str(main), '--openbox-vault-shell-worker'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env, start_new_session=True)
    try:
        child.stdin.write(struct.pack('>I', len(raw)) + raw); child.stdin.close()
        for _ in range(300):
            if target.exists(): break
            time.sleep(.01)
        assert target.read_text() == 'x'
        os.killpg(child.pid, signal.SIGKILL)
        child.wait(timeout=5)
        time.sleep(2.2)
        assert target.read_text() == 'x'
        try: os.killpg(child.pid, 0)
        except ProcessLookupError: pass
        else: raise AssertionError('owned worker group remains')
    finally:
        if child.poll() is None:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait(timeout=5)


def test_openbox_windows_shell_flag_rejects_before_worker_or_profile(monkeypatch):
    import builtins
    import main as sidecar_main

    real_import = builtins.__import__
    forbidden = []

    def guarded_import(name, *args, **kwargs):
        if name in {'vault_sink_worker', 'flask', 'routes', 'vault_sink_job_supervisor'}:
            forbidden.append(name)
            raise AssertionError(f'unexpected bootstrap: {name}')
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(sidecar_main.sys, 'platform', 'win32')
    monkeypatch.setattr(builtins, '__import__', guarded_import)
    assert sidecar_main.main(['--openbox-vault-shell-worker']) == 2
    assert forbidden == []

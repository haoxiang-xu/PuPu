"""Supervise one sandboxed, frozen Skill script in a private process group."""
from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import selectors
import signal
import subprocess
import sys
import tempfile
import time


def run_script(binding, lease, script_id, script_sha256, argv):
    import hashlib
    from route_openbox_tools import _LOCK
    if not getattr(sys, "frozen", False) or sys.platform != "darwin":
        return {"status": "unavailable", "reason": "packaged_macos_worker_required"}
    content = lease["content"].get(script_id)
    if (script_id not in lease["scripts"] or content is None or hashlib.sha256(content).hexdigest() != script_sha256
            or type(argv) is not list or len(argv) > 32
            or any(type(arg) is not str or len(arg.encode("utf-8")) > 4096 for arg in argv)):
        return {"status": "unavailable", "reason": "invalid_script_contract"}
    workspace = lease["script_workspace_root"]
    if not workspace or workspace not in lease["workspace_roots"]:
        return {"status": "unavailable", "reason": "workspace_unavailable"}
    with tempfile.TemporaryDirectory(prefix="pupu-openbox-skill-") as temporary:
        root = Path(temporary).resolve()
        resources = root / "resources"
        resources.mkdir()
        for relative, data in lease["content"].items():
            target = resources.joinpath(*relative.split("/"))
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            target.chmod(0o400)
        frame = {"script": base64.b64encode(content).decode("ascii"), "script_id": script_id,
                 "argv": argv, "workspace": workspace, "resource_dir": str(resources)}
        request = root / "request.json"
        request.write_text(json.dumps(frame, ensure_ascii=False), encoding="utf-8")
        env = {"PATH": "/usr/bin:/bin", "TMPDIR": str(root), "PYINSTALLER_RESET_ENVIRONMENT": "1"}
        process = None
        try:
            with request.open("rb") as source, _LOCK:
                if binding["closed"]:
                    return {"status": "unavailable", "reason": "operation_closed"}
                process = subprocess.Popen([sys.executable, "--openbox-skill-script-worker"], stdin=source,
                                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                           env=env, close_fds=True, start_new_session=True)
            selector = selectors.DefaultSelector()
            selector.register(process.stdout, selectors.EVENT_READ)
            output = bytearray()
            deadline = time.monotonic() + 30
            reason = None
            while True:
                if binding["closed"]:
                    reason = "operation_closed"
                    break
                if time.monotonic() >= deadline:
                    reason = "timeout"
                    break
                events = selector.select(timeout=.1)
                for key, _ in events:
                    chunk = os.read(key.fileobj.fileno(), 8192)
                    if not chunk:
                        selector.unregister(key.fileobj)
                    else:
                        output.extend(chunk)
                    if len(output) > 65536:
                        reason = "output_limit"
                        break
                if reason or (process.poll() is not None and not selector.get_map()):
                    break
            selector.close()
            if reason:
                return {"status": "unknown", "reason": reason}
            if process.returncode != 0:
                return {"status": "unknown", "reason": "worker_failed"}
            result = json.loads(output.decode("utf-8"))
            if (type(result) is not dict or set(result) != {"schema", "status", "reason", "output"}
                    or result["schema"] != "openbox.skill.script-result.v1"
                    or result["status"] not in ("completed", "failed") or type(result["output"]) is not str
                    or (result["status"] == "completed" and result["reason"] is not None)
                    or (result["status"] == "failed" and result["reason"] not in ("dependency_unavailable", "execution_failed"))):
                return {"status": "unknown", "reason": "worker_protocol"}
            return result
        except (OSError, ValueError, UnicodeError):
            return {"status": "unknown", "reason": "worker_unavailable"}
        finally:
            if process is not None and process.poll() is None:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait()

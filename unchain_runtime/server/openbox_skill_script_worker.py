"""Private single-use Skill Python worker; the parent owns timeout and pipes."""
from __future__ import annotations

import base64
import ctypes
import io
import json
import os
import resource
import socket  # Load the packaged extension before applying file restrictions.
import sys


class _BoundedOutput(io.StringIO):
    def write(self, value):
        if len(self.getvalue().encode("utf-8")) + len(value.encode("utf-8")) > 32768:
            raise RuntimeError("output_limit")
        return super().write(value)


def _enter_sandbox(workspace, resource_dir):
    if sys.platform != "darwin":
        raise RuntimeError("sandbox_unavailable")
    # The onefile bootloader has already finished spawning; scripts never run
    # until this process has installed its irreversible kernel sandbox.
    runtime = getattr(sys, "_MEIPASS", sys.base_prefix)
    quote = lambda value: json.dumps(os.path.realpath(value), ensure_ascii=True)
    profile = ("(version 1) (deny default) (allow process-info*) (allow sysctl-read) "
               "(allow file-read* (subpath " + quote(runtime) + ") (subpath " + quote(workspace) + ") "
               "(subpath " + quote(resource_dir) + ") (literal " + quote(sys.executable) + ") (subpath \"/System/Library\") "
               "(subpath \"/usr/lib\") (literal \"/dev/null\") (literal \"/dev/urandom\")) "
               "(allow file-write* (subpath " + quote(workspace) + "))")
    library = ctypes.CDLL("/usr/lib/libsandbox.1.dylib")
    library.sandbox_init.argtypes = [ctypes.c_char_p, ctypes.c_uint64, ctypes.POINTER(ctypes.c_char_p)]
    library.sandbox_init.restype = ctypes.c_int
    error = ctypes.c_char_p()
    if library.sandbox_init(profile.encode("utf-8"), 0, ctypes.byref(error)) != 0:
        if error:
            library.sandbox_free_error(error)
        raise RuntimeError("sandbox_unavailable")


def main():
    try:
        raw = sys.stdin.buffer.read(512 * 1024 + 1)
        if len(raw) > 512 * 1024:
            return 2
        request = json.loads(raw)
        if type(request) is not dict or set(request) != {"script", "script_id", "argv", "workspace", "resource_dir"}:
            return 2
        script = base64.b64decode(request["script"], validate=True)
        if len(script) > 65536 or type(request["argv"]) is not list:
            return 2
        workspace, resource_dir = request["workspace"], request["resource_dir"]
        script_id = request["script_id"]
        if (type(script_id) is not str or not script_id.startswith("scripts/") or not script_id.endswith(".py")
                or any(part in ("", ".", "..") for part in script_id.split("/"))):
            return 2
        if not all(type(value) is str and os.path.isabs(value) for value in (workspace, resource_dir)):
            return 2
        if os.path.realpath(workspace) != workspace or os.path.realpath(resource_dir) != resource_dir:
            return 2
        argv = request["argv"]
        if len(argv) > 32 or any(type(arg) is not str or len(arg.encode("utf-8")) > 4096 for arg in argv):
            return 2
        resource.setrlimit(resource.RLIMIT_CPU, (10, 10))
        resource.setrlimit(resource.RLIMIT_FSIZE, (8 * 1024 * 1024, 8 * 1024 * 1024))
        resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
        _enter_sandbox(workspace, resource_dir)
        code = compile(script, "<skill-script>", "exec")
        os.chdir(workspace)
        sys.argv = ["<skill-script>", *argv]
        # Never implicitly import from the workspace or a third-party install.
        sys.path = [path for path in sys.path if path and "site-packages" not in path and
                    os.path.realpath(path) != os.path.realpath(workspace)]
        sys.path[:0] = [os.path.dirname(os.path.join(resource_dir, script_id)), resource_dir]
        captured = _BoundedOutput()
        sys.stdout = captured
        sys.stderr = captured
        status = "completed"
        reason = None
        try:
            exec(code, {"__name__": "__main__", "__file__": os.path.join(resource_dir, script_id)})
        except BaseException as exc:
            status = "failed"
            reason = "dependency_unavailable" if isinstance(exc, ModuleNotFoundError) else "execution_failed"
            captured.write("\n" + type(exc).__name__ + ": " + str(exc)[:1024])
        output = {"schema": "openbox.skill.script-result.v1", "status": status, "reason": reason, "output": captured.getvalue()}
        sys.__stdout__.write(json.dumps(output, ensure_ascii=False, separators=(",", ":")))
        sys.__stdout__.flush()
        return 0
    except Exception:
        return 2

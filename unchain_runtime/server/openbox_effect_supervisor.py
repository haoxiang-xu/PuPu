"""Private, bounded process transport for an OpenBox effect worker.

This transport does not claim OS filesystem or network isolation. A caller
must additionally supervise any processes the worker deliberately detaches.
"""
import json
import os
import selectors
import signal
import subprocess
import tempfile
import threading
import time
import sys


class EffectWorkerUnknown(RuntimeError):
    """The worker may have executed the request; it must not be retried."""


class EffectWorker:
    def __init__(self, command, *, timeout=30, track_processes=False):
        if os.name != 'posix' or not 0 < timeout < 120:
            raise ValueError('unsupported_worker_configuration')
        self._temporary = tempfile.TemporaryDirectory(prefix='pupu-openbox-effect-')
        self._timeout = timeout
        self._lock = threading.Lock()
        self._buffer = bytearray()
        self._fenced = False
        self._tracked = track_processes
        self._command = command[0]
        self._owned = []
        self._cleanup_unconfirmed = False
        self._ledger_condition = threading.Condition()
        ledger_read, ledger_write = os.pipe() if track_processes else (None, None)
        env = {'PATH': '/usr/bin:/bin:/usr/sbin:/sbin', 'HOME': self._temporary.name,
               'TMPDIR': self._temporary.name, 'PYINSTALLER_RESET_ENVIRONMENT': '1'}
        if track_processes:
            env['OPENBOX_LEDGER_FD'] = str(ledger_write)
        try:
            self._process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                             stderr=subprocess.DEVNULL, env=env, close_fds=True,
                                             start_new_session=True, pass_fds=(ledger_write,) if track_processes else ())
        except Exception:
            if track_processes:
                os.close(ledger_read)
                os.close(ledger_write)
            self._temporary.cleanup()
            raise
        if track_processes:
            os.close(ledger_write)
            self._ledger = os.fdopen(ledger_read, 'rb')
            self._ledger_thread = threading.Thread(target=self._read_ledger, daemon=True)
            self._ledger_thread.start()

    def _read_ledger(self):
        try:
            for line in self._ledger:
                item = json.loads(line)
                if (type(item) is not dict or set(item) != {'pid', 'pgid'}
                        or type(item['pid']) is not int or type(item['pgid']) is not int
                        or item['pid'] <= 1 or item['pgid'] <= 1):
                    self._fenced = True
                    return
                with self._ledger_condition:
                    self._owned.append(item)
                    self._ledger_condition.notify_all()
        except Exception:
            self._fenced = True

    def verify_provenance(self, value, kind):
        import unchain
        from unchain.runtime import runtime_protocol
        extra = 'shell_file' if kind == 'shell' else 'mcp_sdk_file'
        keys = {'pid', 'parent_pid', 'frozen', 'unchain_file', 'runtime_protocol_file', 'manifest_digest', extra}
        if (type(value) is not dict or set(value) != keys or type(value['pid']) is not int
                or type(value['parent_pid']) is not int or type(value['frozen']) is not bool
                or value['frozen'] != bool(getattr(sys, 'frozen', False))
                or value['manifest_digest'] != runtime_protocol.runtime_protocol_manifest()['manifest_digest']):
            raise ValueError('worker_provenance_invalid')
        pid = value['pid']
        if os.getpgid(pid) != self._process.pid:
            raise ValueError('worker_process_group_mismatch')
        actual_parent = int(subprocess.check_output(['/bin/ps', '-p', str(pid), '-o', 'ppid='], timeout=2).strip())
        if actual_parent != value['parent_pid']:
            raise ValueError('worker_parent_mismatch')
        if value['frozen']:
            if pid != self._process.pid and actual_parent != self._process.pid:
                raise ValueError('worker_process_mismatch')
        elif pid != self._process.pid:
            raise ValueError('worker_process_mismatch')
        if sys.platform == 'darwin':
            import ctypes
            library = ctypes.CDLL('/usr/lib/libproc.dylib')
            def executable_for(process_id):
                buffer = ctypes.create_string_buffer(4096)
                if library.proc_pidpath(process_id, buffer, len(buffer)) <= 0:
                    raise ValueError('worker_executable_unavailable')
                return os.fsdecode(buffer.value)
            executable = executable_for(pid)
            expected_executable = executable_for(os.getpid())
        elif sys.platform.startswith('linux'):
            executable = os.readlink(f'/proc/{pid}/exe')
            expected_executable = os.readlink('/proc/self/exe')
        else:
            raise ValueError('worker_platform_unavailable')
        if (os.path.realpath(self._command) != os.path.realpath(sys.executable)
                or os.path.realpath(executable) != os.path.realpath(expected_executable)):
            raise ValueError('worker_executable_mismatch')
        if value['frozen']:
            root = value['unchain_file'].removesuffix('/unchain/__init__.py')
            suffix = '/unchain/toolkits/builtin/core/coding_backend.py' if kind == 'shell' else '/mcp/__init__.py'
            if (root == value['unchain_file'] or not os.path.basename(root).startswith('_MEI')
                    or not os.path.isdir(root)
                    or os.path.commonpath([os.path.realpath(root), os.path.realpath(self._temporary.name)]) != os.path.realpath(self._temporary.name)
                    or value['runtime_protocol_file'] != root + '/unchain/runtime/runtime_protocol.py'
                    or value[extra] != root + suffix):
                raise ValueError('worker_module_origin_mismatch')
        else:
            if (value['unchain_file'] != os.path.realpath(unchain.__file__)
                    or value['runtime_protocol_file'] != os.path.realpath(runtime_protocol.__file__)):
                raise ValueError('worker_module_origin_mismatch')
            if kind == 'shell':
                import unchain.toolkits.builtin.core.coding_backend as module
            else:
                import mcp as module
            if value[extra] != os.path.realpath(module.__file__):
                raise ValueError('worker_module_origin_mismatch')

    def request(self, payload, *, timeout=None):
        with self._lock:
            if self._fenced or self._process.poll() is not None:
                self._fenced = True
                self._terminate()
                self._drain_ledger()
                self._terminate_owned()
                raise EffectWorkerUnknown('worker_unavailable')
            try:
                encoded = json.dumps(payload, allow_nan=False, separators=(',', ':')).encode() + b'\n'
                if len(encoded) > 1024 * 1024:
                    raise ValueError('request_too_large')
                deadline = time.monotonic() + (self._timeout if timeout is None else min(timeout, self._timeout))
                os.set_blocking(self._process.stdin.fileno(), False)
                with selectors.DefaultSelector() as writer:
                    writer.register(self._process.stdin, selectors.EVENT_WRITE)
                    offset = 0
                    while offset < len(encoded):
                        remaining = deadline - time.monotonic()
                        if remaining <= 0 or not writer.select(remaining):
                            raise TimeoutError()
                        offset += os.write(self._process.stdin.fileno(), encoded[offset:])
                with selectors.DefaultSelector() as selector:
                    selector.register(self._process.stdout, selectors.EVENT_READ)
                    while b'\n' not in self._buffer:
                        remaining = deadline - time.monotonic()
                        if remaining <= 0 or not selector.select(remaining):
                            raise TimeoutError()
                        chunk = os.read(self._process.stdout.fileno(), 8192)
                        if not chunk:
                            raise EOFError()
                        self._buffer.extend(chunk)
                        if len(self._buffer) > 1024 * 1024:
                            raise ValueError('response_too_large')
                line, _, tail = self._buffer.partition(b'\n')
                self._buffer = bytearray(tail)
                response = json.loads(line)
                if self._tracked:
                    if type(response) is not dict or type(response.get('_ledger_seq')) is not int:
                        raise ValueError('worker_ledger_missing')
                    sequence = response.pop('_ledger_seq')
                    with self._ledger_condition:
                        while len(self._owned) < sequence:
                            remaining = deadline - time.monotonic()
                            if remaining <= 0 or self._fenced:
                                raise TimeoutError()
                            self._ledger_condition.wait(remaining)
                    if len(self._owned) != sequence:
                        raise ValueError('worker_ledger_mismatch')
                return response
            except Exception as exc:
                self._fenced = True
                self._terminate()
                self._drain_ledger()
                self._terminate_owned()
                raise EffectWorkerUnknown('worker_outcome_unknown') from exc

    def _terminate(self):
        try:
            os.killpg(self._process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        try:
            self._process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            pass

    def abort(self):
        # May interrupt a request holding _lock; never wait for its reply.
        self._fenced = True
        self._terminate()
        self._drain_ledger()
        self._terminate_owned()

    def _drain_ledger(self):
        if self._tracked:
            self._ledger_thread.join(timeout=1)

    def _terminate_owned(self):
        for item in list(self._owned):
            if item['pgid'] == self._process.pid:
                continue
            if item['pgid'] != item['pid']:
                self._cleanup_unconfirmed = True
                continue
            try:
                os.killpg(item['pgid'], signal.SIGKILL)
            except ProcessLookupError:
                pass
            except PermissionError:
                self._cleanup_unconfirmed = True

    def close(self):
        acknowledged = False
        if not self._fenced and self._process.poll() is None:
            try:
                acknowledged = self.request({'action': 'close'}, timeout=8) == {'closed': True}
            except EffectWorkerUnknown:
                pass
        with self._lock:
            self._fenced = True
            if acknowledged:
                try:
                    self._process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    acknowledged = False
            if not acknowledged:
                self._terminate()
            self._drain_ledger()
            self._terminate_owned()
            cleanup_confirmed = (not self._cleanup_unconfirmed and self._process.poll() is not None
                                 and (not self._tracked or not self._ledger_thread.is_alive()))
            for pgid in {item['pgid'] for item in self._owned} | {self._process.pid}:
                try:
                    os.killpg(pgid, 0)
                    cleanup_confirmed = False
                except ProcessLookupError:
                    pass
                except PermissionError:
                    cleanup_confirmed = False
            for stream in (self._process.stdin, self._process.stdout):
                if stream is not None:
                    stream.close()
            self._temporary.cleanup()
            return acknowledged and cleanup_confirmed

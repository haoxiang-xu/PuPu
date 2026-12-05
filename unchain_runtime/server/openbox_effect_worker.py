"""Private effect worker. Requests arrive only on a supervisor-owned pipe."""
import json
import os
import subprocess
import sys


def main():
    from unchain.toolkits import CoreToolkit
    ledger_fd_text = os.environ.pop('OPENBOX_LEDGER_FD', '')
    ledger_fd = int(ledger_fd_text) if ledger_fd_text else None
    ledger_sequence = [0]
    if ledger_fd is not None:
        os.set_inheritable(ledger_fd, False)
        original_popen = subprocess.Popen
        def tracked_popen(*args, **kwargs):
            process = original_popen(*args, **kwargs)
            try:
                pgid = os.getpgid(process.pid)
            except ProcessLookupError:
                return process
            record = json.dumps({'pid': process.pid, 'pgid': pgid}, separators=(',', ':')).encode() + b'\n'
            os.write(ledger_fd, record)
            ledger_sequence[0] += 1
            return process
        subprocess.Popen = tracked_popen

    def respond(value):
        if ledger_fd is not None:
            value['_ledger_seq'] = ledger_sequence[0]
        print(json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(',', ':')), flush=True)

    toolkit = None
    mcp = None
    try:
        for line in sys.stdin:
            try:
                request = json.loads(line)
                if type(request) is not dict:
                    raise ValueError('invalid_request')
                action = request.get('action')
                if action == 'close' and set(request) == {'action'}:
                    if mcp is not None:
                        mcp.close()
                        mcp = None
                    if toolkit is not None:
                        toolkit.shutdown()
                        toolkit = None
                    respond({'closed': True})
                    break
                if action == 'prepare_shell' and set(request) == {'action', 'workspace_roots'} and toolkit is None:
                    roots = request['workspace_roots']
                    if type(roots) is not list or not roots or any(type(root) is not str for root in roots):
                        raise ValueError('invalid_workspace')
                    toolkit = CoreToolkit(workspace_roots=roots)
                    schema = next(item for item in toolkit.to_json() if item['name'] == 'shell')
                    import unchain
                    import unchain.toolkits.builtin.core.coding_backend as shell_module
                    from unchain.runtime import runtime_protocol
                    response = {'schema': schema, 'provenance': {'pid': os.getpid(), 'parent_pid': os.getppid(), 'frozen': bool(getattr(sys, 'frozen', False)),
                        'unchain_file': os.path.realpath(unchain.__file__),
                        'shell_file': os.path.realpath(shell_module.__file__),
                        'runtime_protocol_file': os.path.realpath(runtime_protocol.__file__),
                        'manifest_digest': runtime_protocol.runtime_protocol_manifest()['manifest_digest']}}
                elif action == 'shell' and set(request) == {'action', 'arguments'} and toolkit is not None:
                    args = request['arguments']
                    if type(args) is not dict or args.get('action') not in ('run', 'poll', 'wait', 'kill'):
                        raise ValueError('unsupported_shell_action')
                    response = {'result': toolkit.get('shell').func(**args)}
                elif action == 'prepare_mcp' and set(request) == {'action', 'command', 'args'} and mcp is None:
                    if type(request['command']) is not str or type(request['args']) is not list or any(type(arg) is not str for arg in request['args']):
                        raise ValueError('invalid_mcp_config')
                    from openbox_mcp_session import MCPSession
                    mcp = MCPSession(request['command'], request['args'])
                    import mcp as sdk
                    response = {'tools': mcp.tools, 'provenance': {'pid': os.getpid(),
                        'mcp_sdk_file': os.path.realpath(sdk.__file__)}}
                elif action == 'prepare_installed_mcp' and set(request) == {'action', 'toolkit_id', 'data_dir'} and mcp is None:
                    from openbox_installed_mcp import InstalledMCP
                    import mcp as sdk
                    import unchain
                    from unchain.runtime import runtime_protocol
                    mcp = InstalledMCP(request['toolkit_id'], request['data_dir'])
                    response = {'tools': mcp.tools, 'config_fingerprint': mcp.fingerprint, 'vault_eligible': mcp.vault_eligible,
                        'server_name': mcp.server_name,
                        'provenance': {'pid': os.getpid(), 'parent_pid': os.getppid(), 'frozen': bool(getattr(sys, 'frozen', False)), 'mcp_sdk_file': os.path.realpath(sdk.__file__),
                            'unchain_file': os.path.realpath(unchain.__file__),
                            'runtime_protocol_file': os.path.realpath(runtime_protocol.__file__),
                            'manifest_digest': runtime_protocol.runtime_protocol_manifest()['manifest_digest']}}
                elif action == 'mcp' and set(request) == {'action', 'name', 'arguments'} and mcp is not None:
                    try:
                        mcp.validate(request['name'], request['arguments'])
                    except Exception:
                        response = {'error': 'invalid_arguments'}
                    else:
                        try:
                            response = {'result': mcp.call(request['name'], request['arguments'])}
                        except Exception:
                            response = {'unknown': True}
                else:
                    raise ValueError('invalid_request')
                respond(response)
            except Exception:
                # No exception details may escape the worker: they can include
                # server credentials or user data.
                respond({'error': 'worker_request_rejected'})
    finally:
        if toolkit is not None:
            toolkit.shutdown()
        if mcp is not None:
            mcp.close()
        if ledger_fd is not None:
            os.close(ledger_fd)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

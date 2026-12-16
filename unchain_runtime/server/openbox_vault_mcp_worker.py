"""Two-phase, one-use MCP Vault sink: target is admitted before secret input."""
import json
import os
import re
import struct
import sys

from openbox_installed_mcp import InstalledMCP
from mcp_toolkits import _vault_schema_fingerprint, _vault_secret_fields

_HEX = re.compile(r'^[0-9a-f]{64}$')


def _read(stream):
    header = stream.read(4)
    if len(header) != 4:
        raise ValueError('frame_missing')
    size = struct.unpack('>I', header)[0]
    if not 1 <= size <= 1024 * 1024:
        raise ValueError('invalid_frame')
    raw = stream.read(size)
    if len(raw) != size:
        raise ValueError('incomplete_frame')
    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError('duplicate_field')
            result[key] = value
        return result
    def reject_constant(_value):
        raise ValueError('invalid_number')
    return json.loads(raw.decode('utf-8'), object_pairs_hook=unique_object, parse_constant=reject_constant)


def _write(stream, value):
    data = json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()
    stream.write(struct.pack('>I', len(data)) + data)
    stream.flush()


def process(input_stream, output_stream, data_dir):
    client = None
    ready = False
    try:
        target = _read(input_stream)
        if (type(target) is not dict or set(target) != {'version', 'toolkit_id', 'tool_name', 'schema_fingerprint', 'config_fingerprint', 'nonce'}
                or type(target['version']) is not int or target['version'] != 1
                or type(target['toolkit_id']) is not str or not target['toolkit_id'].startswith('mcp.')
                or type(target['tool_name']) is not str or not target['tool_name']
                or any(type(target[key]) is not str or not _HEX.fullmatch(target[key]) for key in ('schema_fingerprint', 'config_fingerprint', 'nonce'))
                or not os.path.isabs(data_dir)):
            raise ValueError('invalid_target')
        client = InstalledMCP(target['toolkit_id'], data_dir,
            expected_fingerprint=target['config_fingerprint'], require_versioned_credentials=True)
        matching = [tool for tool in client.tools if tool['name'] == target['tool_name']]
        if (len(matching) != 1 or client.fingerprint != target['config_fingerprint']
                or _vault_schema_fingerprint(matching[0]['inputSchema']) != target['schema_fingerprint']):
            raise ValueError('target_changed')
        fields = set(_vault_secret_fields(matching[0]['inputSchema']))
        if not fields:
            raise ValueError('secret_fields_missing')
        client._check_unchanged()
        import unchain
        import mcp
        from unchain.runtime import runtime_protocol
        _write(output_stream, {'version': 1, 'ready': True, 'nonce': target['nonce'],
            'provenance': {'pid': os.getpid(), 'parent_pid': os.getppid(), 'frozen': bool(getattr(sys, 'frozen', False)), 'unchain_file': os.path.realpath(unchain.__file__),
                'runtime_protocol_file': os.path.realpath(runtime_protocol.__file__),
                'manifest_digest': runtime_protocol.runtime_protocol_manifest()['manifest_digest'],
                'mcp_sdk_file': os.path.realpath(mcp.__file__)}})
        ready = True
        request = _read(input_stream)
        if (type(request) is not dict or set(request) != {'version', 'arguments', 'bindings'}
                or type(request['version']) is not int or request['version'] != 1
                or type(request['arguments']) is not dict or type(request['bindings']) is not list
                or not request['bindings'] or len(request['bindings']) > 32):
            raise ValueError('invalid_request')
        arguments = dict(request['arguments'])
        seen = set()
        for binding in request['bindings']:
            if (type(binding) is not dict or set(binding) != {'field', 'plaintext'}
                    or type(binding['field']) is not str or binding['field'] not in fields
                    or binding['field'] in seen or binding['field'] in arguments
                    or type(binding['plaintext']) is not str or not binding['plaintext']
                    or len(binding['plaintext'].encode()) > 65536):
                raise ValueError('invalid_binding')
            seen.add(binding['field'])
            arguments[binding['field']] = binding['plaintext']
        # Recheck again with the same live session before dispatch. The public
        # result is status-only, so neither credentials nor server text escape.
        result = client.call(target['tool_name'], arguments)
        if result.get('status') == 'failed':
            failed = True
        elif type(result.get('isError')) is bool:
            failed = result['isError']
        else:
            raise ValueError('unknown_result')
        _write(output_stream, {'version': 1, 'ok': True, 'sink_kind': 'mcp_schema_secret', 'result': {'isError': failed}})
    except BaseException as exc:
        if ready:
            _write(output_stream, {'version': 1, 'ok': False, 'error': {'code': 'vault_mcp_target_unavailable'}})
        else:
            reason = 'unversioned_literal_auth' if isinstance(exc, ValueError) and str(exc) == 'mcp_unversioned_literal_header' else 'target_unavailable'
            _write(output_stream, {'version': 1, 'ready': False, 'error': reason})
    finally:
        if client is not None:
            try:
                client.close()
            except BaseException:
                return 1
    return 0


def main():
    output = os.fdopen(os.dup(sys.stdout.fileno()), 'wb')
    with open(os.devnull, 'wb', buffering=0) as null:
        os.dup2(null.fileno(), sys.stdout.fileno())
        os.dup2(null.fileno(), sys.stderr.fileno())
    try:
        return process(sys.stdin.buffer, output, os.environ.get('UNCHAIN_DATA_DIR', ''))
    finally:
        output.close()


if __name__ == '__main__':
    raise SystemExit(main())

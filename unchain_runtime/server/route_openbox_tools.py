"""Operation-scoped OpenBox tool bridge; no model or CLI credentials cross it."""
from __future__ import annotations

import copy
import hashlib
import json
import os
import re
import secrets
import threading

from flask import jsonify, request
from route_blueprint import api_blueprint
from cli_product_admission import product_cli_enabled

_BINDINGS = {}
_LOCK = threading.RLock()
_ID = re.compile(r'^[A-Za-z0-9._:-]{1,160}$')
_VAULT = re.compile(r'pvh1_[0-9a-f]{64}|<secret-handle\b')
_CORE_TOOLS = frozenset({'read', 'write', 'edit', 'glob', 'grep'})


def _identity(value):
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise ValueError('invalid_identity')
    return value


def _closed(value, keys):
    if type(value) is not dict or set(value) != set(keys):
        raise ValueError('invalid_shape')
    return value


def _binding(data):
    binding_id = _identity(data['binding_id'])
    operation_id = _identity(data['operation_id'])
    binding = _BINDINGS.get(binding_id)
    if binding is None or binding['operation_id'] != operation_id or binding['closed']:
        raise ValueError('binding_unavailable')
    return binding


def _snapshot(call):
    return copy.deepcopy({key: value for key, value in call.items() if key not in ('event', 'response', 'vault_fence', 'vault_native_name')})


def _prepare(data, *, builder=False):
    import unchain_adapter as adapter
    from unchain.tools.toolkit import Toolkit
    if type(data) is not dict or set(data) not in (set(('chat_id', 'operation_id', 'toolkit_ids', 'workspace_roots')),
                                                    set(('chat_id', 'operation_id', 'toolkit_ids', 'workspace_roots', 'skill_lease_id'))):
        raise ValueError('invalid_shape')
    chat_id, operation_id = _identity(data['chat_id']), _identity(data['operation_id'])
    ids, roots = data['toolkit_ids'], data['workspace_roots']
    if type(ids) is not list or (not ids and 'skill_lease_id' not in data) or len(ids) != len(set(ids)) or any(not isinstance(x, str) or not x or len(x) > 160 for x in ids):
        raise ValueError('invalid_toolkits')
    if type(roots) is not list or any(not isinstance(x, str) or not x.startswith('/') for x in roots):
        raise ValueError('invalid_workspace_roots')
    roots = adapter._resolve_workspace_roots(roots)
    workspace_context = '\nAuthorized workspace roots (absolute paths; JSON data): ' + json.dumps(roots, ensure_ascii=False, separators=(',', ':'))
    if len(workspace_context.encode('utf-8')) > 2048:
        raise ValueError('workspace_context_too_large')
    toolkits, tools, unsupported, names = [], [], [], set()
    try:
        for toolkit_id in ids:
            canonical = adapter._canonical_runtime_toolkit_id(toolkit_id)
            core_id = adapter._canonical_runtime_toolkit_id('CoreToolkit')
            if canonical != core_id:
                reason = 'external_process_unavailable' if canonical.startswith('mcp.') else 'toolkit_runtime_unavailable'
                unsupported.append({'toolkit_id': canonical, 'tool_name': '*', 'reason': reason})
                continue
            if canonical == core_id and not roots:
                raise ValueError('workspace_unavailable')
            built = adapter._build_selected_toolkits({'toolkits': [toolkit_id], 'workspace_roots': roots}, session_id=chat_id)
            toolkits.extend(item for item in built if isinstance(item, Toolkit))
            if len(built) != 1 or not isinstance(built[0], Toolkit):
                raise ValueError('toolkit_unavailable')
            toolkit = built[0]
            if adapter._get_runtime_toolkit_metadata(toolkit)['toolkit_id'] != canonical:
                raise ValueError('toolkit_identity_mismatch')
            schemas = toolkit.to_json()
            for schema in schemas:
                name = schema['name']
                if name in names:
                    raise ValueError('duplicate_tool_name')
                names.add(name)
                if name not in _CORE_TOOLS:
                    reason = 'typed_question_unavailable' if name == 'ask_user_question' else 'tool_capability_unavailable'
                    unsupported.append({'toolkit_id': canonical, 'tool_name': name, 'reason': reason})
                    continue
                description = schema.get('description', '') + workspace_context
                if len(description.encode('utf-8')) > 4096:
                    raise ValueError('tool_description_too_large')
                tools.append({'name': name, 'description': description, 'inputSchema': schema['parameters'], 'toolkit_id': canonical})
        if 'skill_lease_id' in data:
            import base64
            import sys
            from openbox_skill_resources import claim_lease
            lease = claim_lease(_identity(data['skill_lease_id']), chat_id, operation_id, roots, ids)
            if lease['content']:
                def skill_resource_read(path: str):
                    content = lease['content'].get(path)
                    if content is None:
                        raise ValueError('resource_unavailable')
                    return {'path': path, 'size': len(content), 'sha256': hashlib.sha256(content).hexdigest(),
                            'content_base64': base64.b64encode(content).decode('ascii')}
                toolkit = Toolkit()
                toolkit.register(skill_resource_read, name='skill_resource_read',
                                 description='Read one frozen selected Skill resource by relative manifest path. Bundle ' + lease['digest'])
                schema = toolkit.to_json()[0]
                toolkits.append(toolkit)
                tools.append({'name': schema['name'], 'description': schema['description'],
                              'inputSchema': schema['parameters'], 'toolkit_id': 'openbox.skill'})
            from route_openbox_features import _script_worker_ready
            if lease['scripts'] and lease['script_workspace_root'] and _script_worker_ready():
                from openbox_skill_script_supervisor import run_script
                def skill_script_run(script_id: str, script_sha256: str, argv: list[str]):
                    binding = _BINDINGS[binding_id]
                    result = run_script(binding, lease, script_id, script_sha256, argv)
                    if result.get('status') == 'unknown':
                        with _LOCK:
                            binding['fenced'] = True
                    return result
                toolkit = Toolkit()
                description = ('Run an approved frozen Skill Python script. Bundle ' + lease['digest'] + '. Workspace: '
                               + json.dumps(lease['script_workspace_root'], ensure_ascii=False)
                               + '. Exact scripts: ' + json.dumps(list(lease['scripts'].values()), separators=(',', ':')))
                if len(description.encode('utf-8')) > 4096:
                    raise ValueError('tool_description_too_large')
                toolkit.register(skill_script_run, name='skill_script_run', description=description, requires_confirmation=True)
                schema = toolkit.to_json()[0]
                schema['parameters']['properties']['script_id']['enum'] = list(lease['scripts'])
                schema['parameters']['additionalProperties'] = False
                toolkits.append(toolkit)
                tools.append({'name': schema['name'], 'description': schema['description'],
                              'inputSchema': schema['parameters'], 'toolkit_id': 'openbox.skill'})
            else:
                unsupported.append({'toolkit_id': 'openbox.skill', 'tool_name': 'skill_script_run', 'reason': 'sandboxed_skill_script_unavailable'})
        if not tools:
            raise ValueError('toolkit_unavailable')
        unsupported.append({'toolkit_id': '*', 'tool_name': '*', 'reason': 'vault_handles_unavailable'})
        digest = hashlib.sha256(json.dumps({'tools': tools, 'unsupported': unsupported}, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        binding_id = secrets.token_hex(24)
        with _LOCK:
            _BINDINGS[binding_id] = {'operation_id': operation_id, 'builder': builder, 'chat_id': chat_id, 'toolkits': toolkits, 'tools': {x['name']: x for x in tools}, 'calls': {}, 'closed': False, 'state': None, 'binding_id': binding_id,
                                     'skill_scripts': lease['scripts'] if 'skill_lease_id' in data else {}}
        return {'binding_id': binding_id, 'descriptor_digest': digest, 'tools': tools, 'unsupported': unsupported}
    except Exception:
        for toolkit in toolkits:
            toolkit.shutdown()
        raise


def _execute(binding, call, arguments):
    from unchain.kernel.harness import HarnessContext
    from unchain.kernel.state import RunState, ProviderState, SessionState
    from unchain.kernel.types import ToolCall
    from unchain.tools.execution import ToolExecutionHarness
    from unchain.tools.toolkit import Toolkit

    class Loop:
        def emit_event(self, callback, event_type, run_id, **fields):
            if event_type == 'tool_result':
                call['result'] = copy.deepcopy(fields['result'])

    def confirm(req):
        with _LOCK:
            if binding['closed'] or binding.get('cancelling'):
                return {'approved': False, 'reason': 'operation_closed'}
            call['event'].clear()
            call['response'] = None
            interaction = req.to_dict()
            interaction['id'] = secrets.token_hex(24)
            interaction['kind'] = 'permission'
            call['interaction'] = interaction
            call['state'] = 'waiting'
        call['event'].wait()
        with _LOCK:
            if binding['closed'] or binding.get('cancelling'):
                return {'approved': False, 'reason': 'operation_closed'}
            return call['response'] or {'approved': False, 'reason': 'operation_closed'}

    try:
        with _LOCK:
            if binding['closed']:
                call['state'] = 'failed'
                return
            if binding['state'] is None:
                binding['state'] = RunState(provider_state=ProviderState(provider='openai'), session_state=SessionState(session_id=binding['chat_id']), run_status='running')
            state = binding['state']
        merged = Toolkit({name: tk.get(name) for tk in binding['toolkits'] for name in tk.tools if name in binding['tools']})
        event = {'toolkit': merged, 'tool_call': ToolCall(call_id=call['call_id'], name=call['name'], arguments=arguments), 'run_id': binding['operation_id'], 'on_tool_confirm': confirm, 'loop': Loop(), 'tool_runtime_plugins': []}
        outcome = ToolExecutionHarness().apply(HarnessContext(state=state, phase='on_tool_call', event=event))
        with _LOCK:
            if outcome is None or call.get('result') is None:
                call['state'] = 'unknown'
            else:
                if getattr(outcome, 'delta', None) is not None:
                    state.apply_delta(outcome.delta)
                result = call['result']
                if (call['name'] == 'skill_script_run' or call['name'] in binding.get('effect_names', ())) and type(result) is dict and result.get('status') in ('unknown', 'failed'):
                    call['state'] = result['status']
                else:
                    call['state'] = 'completed'
    except Exception:
        with _LOCK:
            call['state'] = 'unknown'
    finally:
        with _LOCK:
            cleanup = binding['closed'] and not any(item['state'] in ('running', 'waiting') for item in binding['calls'].values())
            toolkits = binding['toolkits'] if cleanup else []
            if cleanup:
                binding['toolkits'] = []
                _BINDINGS.pop(binding['binding_id'], None)
        for toolkit in toolkits:
            toolkit.shutdown()


def _dispatch(action, data):
    if action == 'prepare':
        return _prepare(data)
    if action == 'call':
        _closed(data, ('binding_id', 'operation_id', 'call_id', 'name', 'arguments'))
        binding = _binding(data)
        if binding.get('fenced'):
            raise ValueError('operation_fenced')
        call_id, name = _identity(data['call_id']), _identity(data['name'])
        if call_id in binding['calls'] or name not in binding['tools'] or type(data['arguments']) is not dict:
            raise ValueError('invalid_call')
        if name == 'skill_script_run':
            args = data['arguments']
            if (set(args) != {'script_id', 'script_sha256', 'argv'} or type(args['script_id']) is not str
                    or args['script_id'] not in binding['skill_scripts'] or type(args['script_sha256']) is not str
                    or args['script_sha256'] != binding['skill_scripts'][args['script_id']]['sha256']
                    or type(args['argv']) is not list or len(args['argv']) > 32
                    or any(type(arg) is not str or len(arg.encode('utf-8')) > 4096 for arg in args['argv'])):
                raise ValueError('invalid_script_contract')
        from unchain.kernel.types import ToolCall
        from unchain.tools.confirmation import normalize_tool_arguments
        from unchain.tools.toolkit import Toolkit
        selected = next(tk for tk in binding['toolkits'] if tk.get(name) is not None)
        try:
            normalize_tool_arguments(toolkit=selected, tool_call=ToolCall(call_id=call_id, name=name, arguments=data['arguments']), validate_schema=True)
        except Exception as exc:
            raise ValueError('invalid_arguments') from exc
        if _VAULT.search(json.dumps(data['arguments'])):
            raise ValueError('vault_handles_unavailable')
        if any(c['state'] in ('running', 'waiting') for c in binding['calls'].values()):
            raise ValueError('operation_busy')
        call = {'call_id': call_id, 'name': name, 'state': 'running', 'event': threading.Event(), 'response': None}
        binding['calls'][call_id] = call
        threading.Thread(target=_execute, args=(binding, call, copy.deepcopy(data['arguments'])), daemon=True).start()
        return _snapshot(call)
    if action == 'poll':
        _closed(data, ('binding_id', 'operation_id', 'call_id'))
        binding = _binding(data)
        call = binding['calls'].get(_identity(data['call_id']))
        if call is None:
            raise ValueError('call_unavailable')
        return _snapshot(call)
    if action == 'respond':
        _closed(data, ('binding_id', 'operation_id', 'call_id', 'interaction_id', 'approved'))
        binding = _binding(data)
        call = binding['calls'].get(_identity(data['call_id']))
        if type(data['approved']) is not bool or not call or call['state'] != 'waiting' or call['interaction']['id'] != data['interaction_id']:
            raise ValueError('interaction_unavailable')
        call['response'] = {'approved': data['approved']}
        call.pop('interaction')
        call['state'] = 'running'
        call['event'].set()
        return _snapshot(call)
    if action == 'close':
        _closed(data, ('binding_id', 'operation_id'))
        binding = _binding(data)
        binding['closed'] = True
        for call in binding['calls'].values():
            call['event'].set()
        # Running effects cannot safely be declared cancelled or disconnected.
        if any(call['state'] in ('running', 'waiting') for call in binding['calls'].values()):
            return {'state': 'unknown'}
        for toolkit in binding['toolkits']:
            toolkit.shutdown()
        _BINDINGS.pop(binding['binding_id'], None)
        return {'state': 'closed'}
    raise ValueError('invalid_action')


@api_blueprint.post('/api/builder/cli-tools/v1/<action>')
def builder_cli_tools(action):
    """The packaged Builder has its own Core-only lane, independent of QA."""
    from flask import current_app
    from unchain.runtime import runtime_protocol

    token = current_app.config.get('UNCHAIN_AUTH_TOKEN')
    provided = request.headers.get('x-unchain-auth', '')
    if not token or not secrets.compare_digest(provided.encode(), token.encode()):
        return jsonify(error='unauthorized'), 401
    authority = current_app.config.get('PUPU_CLI_TOOLS_AUTH')
    supplied = request.headers.get('x-pupu-cli-tools-auth', '')
    if not isinstance(authority, str) or not re.fullmatch(r'[a-f0-9]{64}', authority) or not secrets.compare_digest(supplied.encode(), authority.encode()):
        return jsonify(error='unauthorized'), 401
    protocol = runtime_protocol.runtime_protocol_manifest()['manifest_digest']
    if (not protocol or os.environ.get('PUPU_CLI_AUTH_RUNTIME_PROTOCOL') != protocol
            or request.headers.get('x-pupu-runtime') != protocol):
        return jsonify(error='incompatible_runtime'), 409
    try:
        data = request.get_json(silent=True)
        if action == 'prepare':
            _closed(data, ('chat_id', 'operation_id', 'toolkit_ids', 'workspace_roots'))
            roots = data['workspace_roots']
            if (data['toolkit_ids'] != ['CoreToolkit'] or type(roots) is not list or len(roots) != 1
                    or type(roots[0]) is not str or roots[0] == '/' or not os.path.isabs(roots[0])
                    or os.path.realpath(roots[0]) != roots[0] or not os.path.isdir(roots[0])
                    or not re.fullmatch(r'[a-f0-9]{32}', data['operation_id'])):
                raise ValueError('invalid_scope')
            result = _prepare(data, builder=True)
        elif action in ('call', 'poll', 'respond', 'close'):
            with _LOCK:
                if not _binding(data).get('builder'):
                    raise ValueError('foreign_binding')
                result = _dispatch(action, data)
        else:
            raise ValueError('invalid_action')
        return jsonify(result), 200, {'x-pupu-runtime': protocol, 'x-pupu-pid': str(os.getpid()), 'x-pupu-cli-tools-auth-version': '1'}
    except (KeyError, ValueError, TypeError):
        return jsonify(error='invalid_request'), 400
    except Exception:
        return jsonify(error='tool_unavailable'), 503


@api_blueprint.post('/api/openbox/tools/v1/<action>')
def openbox_tools_route(action):
    import routes
    if not routes._is_authorized():
        return routes._json_error('unauthorized', 'Invalid auth token', 401)
    if os.environ.get('PUPU_OPENBOX_TOOLS_BRIDGE_QA') != '1' and not product_cli_enabled():
        return routes._json_error('unavailable', 'OpenBox tool bridge unavailable', 404)
    if product_cli_enabled():
        from flask import current_app
        authority = current_app.config.get('PUPU_CLI_TOOLS_AUTH')
        supplied = request.headers.get('x-pupu-cli-tools-auth', '')
        if not isinstance(authority, str) or not re.fullmatch(r'[a-f0-9]{64}', authority) or not secrets.compare_digest(supplied.encode(), authority.encode()):
            return routes._json_error('unauthorized', 'Invalid tool authority', 401)
    try:
        data = request.get_json(silent=True)
        if action == 'prepare':
            result = _dispatch(action, data)
        else:
            with _LOCK:
                if type(data) is dict and data.get('binding_id') in _BINDINGS and (
                    _BINDINGS[data['binding_id']].get('bridge_version') == 2 or _BINDINGS[data['binding_id']].get('builder')):
                    raise ValueError('binding_unavailable')
                result = _dispatch(action, data)
        return jsonify(result), 200, ({'x-pupu-cli-tools-auth-version': '1'} if product_cli_enabled() else {})
    except (ValueError, TypeError, KeyError):
        return routes._json_error('invalid_request', 'OpenBox tool request rejected', 400)
    except Exception:
        return routes._json_error('tool_unavailable', 'OpenBox tool service unavailable', 503)


@api_blueprint.get('/api/openbox/tools/runtime-provenance/v1')
def openbox_tools_runtime_provenance():
    import routes
    if not routes._is_authorized():
        return routes._json_error('unauthorized', 'Invalid auth token', 401)
    if os.environ.get('PUPU_OPENBOX_TOOLS_BRIDGE_QA') != '1' and not product_cli_enabled():
        return routes._json_error('unavailable', 'OpenBox tool bridge unavailable', 404)
    import unchain
    import unchain.tools.execution as execution
    from unchain.runtime import runtime_protocol
    return jsonify({'schema': 'openbox.tools.runtime-provenance.v1', 'pid': os.getpid(),
                    'unchain_file': os.path.realpath(unchain.__file__),
                    'tool_execution_file': os.path.realpath(execution.__file__),
                    'runtime_protocol_file': os.path.realpath(runtime_protocol.__file__),
                    'manifest_digest': runtime_protocol.runtime_protocol_manifest()['manifest_digest']})


@api_blueprint.post('/api/openbox/tools/v2/<action>')
def openbox_tools_v2_route(action):
    import routes
    if not routes._is_authorized():
        return routes._json_error('unauthorized', 'Invalid auth token', 401)
    if os.environ.get('PUPU_OPENBOX_TOOLS_BRIDGE_QA') != '1' or os.environ.get('PUPU_OPENBOX_EFFECTS_QA') != '1':
        return routes._json_error('unavailable', 'OpenBox effect bridge unavailable', 404)
    try:
        from openbox_effect_bridge import dispatch
        data = request.get_json(silent=True)
        if action == 'prepare':
            result = dispatch(action, data)
        else:
            with _LOCK:
                result = dispatch(action, data)
        return jsonify(result)
    except (ValueError, TypeError, KeyError) as exc:
        if isinstance(exc, ValueError) and str(exc) == 'vault_unversioned_literal_auth':
            return routes._json_error('vault_unversioned_literal_auth', 'Use a secure credential reference in MCP settings for Vault use.', 400)
        return routes._json_error('invalid_request', 'OpenBox tool request rejected', 400)
    except Exception:
        return routes._json_error('tool_unavailable', 'OpenBox tool service unavailable', 503)


@api_blueprint.post('/api/openbox/tools/runtime-provenance/v2')
def openbox_tools_v2_runtime_provenance():
    import routes
    if not routes._is_authorized():
        return routes._json_error('unauthorized', 'Invalid auth token', 401)
    if os.environ.get('PUPU_OPENBOX_TOOLS_BRIDGE_QA') != '1' or os.environ.get('PUPU_OPENBOX_EFFECTS_QA') != '1':
        return routes._json_error('unavailable', 'OpenBox effect bridge unavailable', 404)
    try:
        data = _closed(request.get_json(silent=True), ('binding_id', 'operation_id'))
        with _LOCK:
            binding = _binding(data)
            if binding.get('bridge_version') != 2:
                raise ValueError('binding_unavailable')
            return jsonify({'schema': 'openbox.tools.runtime-provenance.v2', 'pid': os.getpid(),
                            'workers': copy.deepcopy(binding.get('effect_provenance', []))})
    except (ValueError, TypeError, KeyError):
        return routes._json_error('invalid_request', 'OpenBox provenance request rejected', 400)


@api_blueprint.get('/api/openbox/tools/runtime-provenance/v3')
def openbox_tools_v3_runtime_provenance():
    import routes
    if not routes._is_authorized():
        return routes._json_error('unauthorized', 'Invalid auth token', 401)
    if os.environ.get('PUPU_OPENBOX_TOOLS_BRIDGE_QA') != '1' or os.environ.get('PUPU_OPENBOX_EFFECTS_QA') != '1':
        return routes._json_error('unavailable', 'OpenBox effect bridge unavailable', 404)
    import mcp
    import unchain
    from unchain.runtime import runtime_protocol
    return jsonify({'schema': 'openbox.tools.runtime-provenance.v3', 'pid': os.getpid(),
                    'unchain_file': os.path.realpath(unchain.__file__),
                    'runtime_protocol_file': os.path.realpath(runtime_protocol.__file__),
                    'manifest_digest': runtime_protocol.runtime_protocol_manifest()['manifest_digest'],
                    'mcp_sdk_file': os.path.realpath(mcp.__file__)})

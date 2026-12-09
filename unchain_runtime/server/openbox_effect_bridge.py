"""V2 operation-bound effect bridge (capability remains disabled until complete)."""
import copy
import hashlib
import json
import os
import sys
import secrets
import threading
from pathlib import Path

import route_openbox_tools as base
from openbox_effect_policy import effect_scope_digest, validate_effect_policy
from openbox_effect_supervisor import EffectWorker, EffectWorkerUnknown


def _worker_command():
    if getattr(sys, 'frozen', False):
        return [sys.executable, '--openbox-effect-worker']
    return [sys.executable, os.path.join(os.path.dirname(__file__), 'openbox_effect_worker.py')]


def prepare(data):
    required = {'chat_id', 'operation_id', 'toolkit_ids', 'workspace_roots', 'effect_policy', 'engine'}
    if type(data) is not dict or set(data) not in (required, required | {'skill_lease_id'}):
        raise ValueError('invalid_shape')
    policy = validate_effect_policy(data['effect_policy'])
    if data['engine'] not in ('codex', 'claude'):
        raise ValueError('invalid_engine')
    original = {key: value for key, value in data.items() if key not in ('effect_policy', 'engine')}
    import unchain_adapter as adapter
    if type(data['workspace_roots']) is not list or any(type(root) is not str or not os.path.isabs(root) for root in data['workspace_roots']):
        raise ValueError('invalid_workspace_roots')
    data = dict(data)
    data['workspace_roots'] = adapter._resolve_workspace_roots(data['workspace_roots'])
    original['workspace_roots'] = data['workspace_roots']
    core = adapter._canonical_runtime_toolkit_id('CoreToolkit')
    core_selected = core in [adapter._canonical_runtime_toolkit_id(item) for item in data['toolkit_ids']]
    if core_selected or 'skill_lease_id' in data:
        prepared = base._prepare(original)
    else:
        base._identity(data['chat_id'])
        base._identity(data['operation_id'])
        if (type(data['toolkit_ids']) is not list or not data['toolkit_ids']
                or len(data['toolkit_ids']) != len(set(data['toolkit_ids']))
                or any(type(item) is not str or not item.startswith('mcp.') for item in data['toolkit_ids'])):
            raise ValueError('invalid_toolkits')
        if type(data['workspace_roots']) is not list:
            raise ValueError('invalid_workspace_roots')
        adapter._resolve_workspace_roots(data['workspace_roots'])
        binding_id = secrets.token_hex(24)
        prepared = {'binding_id': binding_id, 'descriptor_digest': '', 'tools': [], 'unsupported': []}
        with base._LOCK:
            base._BINDINGS[binding_id] = {'operation_id': data['operation_id'], 'chat_id': data['chat_id'],
                'toolkits': [], 'tools': {}, 'calls': {}, 'closed': False, 'state': None,
                'binding_id': binding_id, 'skill_scripts': {}}
    binding = base._BINDINGS[prepared['binding_id']]
    binding['bridge_version'] = 2
    prepared['presentation'] = []
    try:
        binding['effect_names'] = set()
        binding['effect_workers'] = []
        binding['effect_provenance'] = []
        binding['vault_toolkits_by_alias'] = {}
        binding['mcp_native_names'] = {}
        binding['vault_mcp_eligible'] = {}
        binding['engine'] = data['engine']
        binding['effect_policy'] = policy
        binding['workspace_roots'] = data['workspace_roots']
        config_fingerprints = []
        vault_descriptors = None
        if policy['vault']:
            from vault_sink_client import get_process_vault_sink_client
            from vault_sink_runtime import clone_toolkits_for_vault
            from openbox_vault_runtime import prepare_vault_toolkits
            from unchain.memory.qdrant import JsonFileSessionStore
            from unchain.persistence.sqlite_v2 import SQLiteContextV2Store
            data_dir = os.environ.get('UNCHAIN_DATA_DIR', '')
            client = get_process_vault_sink_client()
            if not os.path.isabs(data_dir) or client is None or not ((core_selected and policy['shell']) or policy['mcp']):
                raise ValueError('vault_unavailable')
            root = Path(data_dir).resolve() / 'openbox-vault'
            root.mkdir(mode=0o700, parents=True, exist_ok=True)
            binding['vault_toolkits'] = clone_toolkits_for_vault(binding['toolkits'])
            if binding['vault_toolkits']:
                vault_descriptors = prepare_vault_toolkits(binding['vault_toolkits'], client, data['chat_id'])
            binding['vault_client'] = client
            binding['vault_store'] = JsonFileSessionStore(root / 'sessions')
            binding['vault_audit_store'] = SQLiteContextV2Store(database_path=root / 'context_v2.sqlite3', object_directory=root / 'objects')
        if policy['shell']:
            if not core_selected:
                raise ValueError('core_not_selected')
            toolkit = next(tk for tk in binding['toolkits'] if tk.get('shell') is not None)
            tool = toolkit.get('shell')
            from unchain.tools.toolkit import Toolkit

            class WorkerOwner(Toolkit):
                def __init__(self, owned):
                    super().__init__()
                    self.owned = owned
                def shutdown(self):
                    if not self.owned.close():
                        binding['effect_cleanup_unconfirmed'] = True

            worker = EffectWorker(_worker_command(), timeout=65, track_processes=True)
            binding['toolkits'].append(WorkerOwner(worker))
            binding['effect_workers'].append(worker)
            response = worker.request({'action': 'prepare_shell', 'workspace_roots': data['workspace_roots']})
            schema = response['schema']
            worker.verify_provenance(response['provenance'], 'shell')
            if vault_descriptors is not None:
                vault_tool = next(tk.get('shell') for tk in vault_descriptors if tk.get('shell') is not None)
                tool.parameters = copy.deepcopy(vault_tool.parameters)
                schema['parameters'] = vault_tool.to_json()['parameters']
            binding['effect_provenance'].append(response['provenance'])

            def make_shell_invoke(owned):
                def invoke(**arguments):
                    try:
                        arguments.setdefault('timeout_ms', 60000)
                        deadline = min(65, max(4, arguments['timeout_ms'] / 1000 + 3))
                        response = owned.request({'action': 'shell', 'arguments': arguments}, timeout=deadline)
                        result = response['result']
                        if result.get('status') == 'timed_out':
                            # The Core timeout can leave descendants in the
                            # worker group. Kill while its group leader is
                            # still owned and alive; outcome remains unknown.
                            owned.abort()
                            raise EffectWorkerUnknown('shell_timeout')
                        if (result.get('status') == 'completed' and type(result.get('returncode')) is int
                                and result['returncode'] != 0):
                            result = {**result, 'status': 'failed', 'is_error': True}
                        return result
                    except Exception:
                        with base._LOCK:
                            binding['fenced'] = True
                        return {'status': 'unknown'}
                return invoke

            tool.func = make_shell_invoke(worker)
            tool.requires_confirmation = True
            tool.confirmation_resolver = lambda _args, _ctx: {'requires_confirmation': True,
                'interact_config': {'openbox_effect_scope': {'version': 1, 'kind': 'shell',
                    'boundary': 'host_process', 'workspace_is_sandbox': False, 'toolkit_id': core}}}
            descriptor = {'name': 'shell', 'description': schema['description'],
                          'inputSchema': schema['parameters'], 'toolkit_id': core}
            descriptor['inputSchema']['properties']['action']['enum'] = ['run', 'poll', 'wait', 'kill']
            descriptor['inputSchema']['properties']['timeout_ms']['maximum'] = 60000
            descriptor['inputSchema']['properties']['timeout_ms']['default'] = 60000
            if policy['vault']:
                from mcp_toolkits import _vault_schema_fingerprint
                pristine_tool = next(tk.get('shell') for tk in binding['vault_toolkits'] if tk.get('shell') is not None)
                pristine_tool._pupu_openbox_schema_fingerprint = _vault_schema_fingerprint(
                    {'adapter': 'openbox.tools.v2', 'schema': descriptor['inputSchema']})
            prepared['tools'].append(descriptor)
            prepared['unsupported'] = [item for item in prepared['unsupported'] if item['tool_name'] != 'shell']
            binding['tools']['shell'] = descriptor
            binding['effect_names'].add('shell')
        if policy['mcp']:
            from unchain.tools.tool import Tool
            from unchain.tools.toolkit import Toolkit
            from mcp_toolkits import _vault_secret_fields, _vault_schema_fingerprint
            binding['mcp_secret_fields'] = {}
            mcp_ids = [item for item in data['toolkit_ids'] if item.startswith('mcp.')]
            data_dir = os.environ.get('UNCHAIN_DATA_DIR', '')
            if not mcp_ids or not os.path.isabs(data_dir):
                raise ValueError('mcp_scope_unavailable')
            for toolkit_id in mcp_ids:
                worker = EffectWorker(_worker_command(), timeout=25, track_processes=True)
                binding['effect_workers'].append(worker)
                class WorkerOwner(Toolkit):
                    def __init__(self, owned):
                        super().__init__()
                        self.owned = owned
                    def shutdown(self):
                        if not self.owned.close():
                            binding['effect_cleanup_unconfirmed'] = True
                owner = WorkerOwner(worker)
                binding['toolkits'].append(owner)
                response = worker.request({'action': 'prepare_installed_mcp', 'toolkit_id': toolkit_id,
                                           'data_dir': os.path.realpath(data_dir)})
                if set(response) != {'tools', 'config_fingerprint', 'provenance', 'vault_eligible', 'server_name'} or type(response['vault_eligible']) is not bool:
                    raise ValueError('mcp_unavailable')
                worker.verify_provenance(response['provenance'], 'mcp')
                server_name = response['server_name']
                if (type(server_name) is not str or not server_name.strip() or len(server_name.encode('utf-8')) > 256
                        or any(ord(ch) < 32 or ord(ch) == 127 for ch in server_name)):
                    raise ValueError('invalid_mcp_display_name')
                config_fingerprints.append({'toolkit_id': toolkit_id, 'fingerprint': response['config_fingerprint']})
                binding['effect_provenance'].append(response['provenance'])
                for raw in response['tools']:
                    name = base._identity(raw['name'])
                    identity = json.dumps([toolkit_id, name], ensure_ascii=False, separators=(',', ':')).encode()
                    alias = 'mcp_' + hashlib.sha256(identity).hexdigest()[:40]
                    if alias in binding['tools']:
                        raise ValueError('duplicate_tool_name')
                    input_schema = copy.deepcopy(raw['inputSchema'])
                    class MCPProxy(Tool):
                        def __init__(self, raw_schema, **kwargs):
                            self.raw_schema = raw_schema
                            super().__init__(**kwargs)
                        def _parameters_json_schema(self):
                            return copy.deepcopy(self.raw_schema)
                    def make_invoke(owned, tool_name):
                        def invoke_mcp(**arguments):
                            try:
                                result = owned.request({'action': 'mcp', 'name': tool_name, 'arguments': arguments})
                                if 'result' not in result:
                                    raise EffectWorkerUnknown('mcp_outcome_unknown')
                                return result['result']
                            except Exception:
                                with base._LOCK:
                                    binding['fenced'] = True
                                return {'status': 'unknown'}
                        return invoke_mcp
                    scope = {'version': 1, 'kind': 'mcp', 'boundary': 'host_process',
                             'workspace_is_sandbox': False, 'toolkit_id': toolkit_id}
                    proxy = MCPProxy(input_schema, name=alias, description=raw.get('description') or '',
                        func=make_invoke(worker, name), requires_confirmation=True,
                        confirmation_resolver=lambda _args, _ctx, _scope=scope: {'requires_confirmation': True,
                            'interact_config': {'openbox_effect_scope': _scope}})
                    proxy._pupu_vault_secret_fields = _vault_secret_fields(input_schema)
                    proxy._pupu_vault_schema_fingerprint = _vault_schema_fingerprint(input_schema)
                    proxy._pupu_vault_mcp_toolkit_id = toolkit_id
                    proxy._pupu_openbox_config_fingerprint = response['config_fingerprint']
                    binding['mcp_secret_fields'][alias] = set(proxy._pupu_vault_secret_fields)
                    binding['mcp_native_names'][alias] = name
                    binding['vault_mcp_eligible'][alias] = response['vault_eligible']
                    owner.register(proxy)
                    if policy['vault']:
                        native_proxy = copy.copy(proxy)
                        native_proxy.name = name
                        native_owner = Toolkit({name: native_proxy})
                        binding['vault_toolkits_by_alias'][alias] = [native_owner]
                    descriptor = {'name': alias, 'description': raw.get('description') or '',
                                  'inputSchema': input_schema, 'toolkit_id': toolkit_id}
                    prepared['tools'].append(descriptor)
                    prepared['presentation'].append({'name': alias, 'toolkit_id': toolkit_id,
                        'server_name': server_name, 'tool_name': name})
                    binding['tools'][alias] = descriptor
                    binding['effect_names'].add(alias)
                    if proxy._pupu_vault_secret_fields and not response['vault_eligible']:
                        prepared['unsupported'].append({'toolkit_id': toolkit_id, 'tool_name': alias,
                                                        'reason': 'vault_unversioned_literal_auth'})
                prepared['unsupported'] = [item for item in prepared['unsupported'] if item['toolkit_id'] != toolkit_id or item['reason'] == 'vault_unversioned_literal_auth']
        if not prepared['tools']:
            raise ValueError('toolkit_unavailable')
        prepared['descriptor_digest'] = effect_scope_digest(engine=data['engine'], policy=policy, toolkit_ids=data['toolkit_ids'],
            workspace_roots=data['workspace_roots'], descriptors=[prepared['tools'], prepared['unsupported'], prepared['presentation'], config_fingerprints])
        return prepared
    except Exception:
        base._dispatch('close', {'binding_id': prepared['binding_id'], 'operation_id': data['operation_id']})
        raise


def dispatch(action, data):
    if action == 'prepare':
        return prepare(data)
    binding = base._binding(data)
    if binding.get('bridge_version') != 2:
        raise ValueError('binding_unavailable')
    if action == 'cancel':
        base._closed(data, ('binding_id', 'operation_id'))
        binding['cancelling'] = True
        binding['fenced'] = True
        for call in binding['calls'].values():
            fence = call.get('vault_fence')
            if fence is not None:
                fence.cancel()
            call['event'].set()
        for worker in binding.get('effect_workers', ()):
            worker.abort()
        running = any(call['state'] in ('running', 'waiting') for call in binding['calls'].values())
        return {'state': 'cancelling' if running else 'cancelled'}
    if binding.get('cancelling') and action in ('call', 'respond'):
        raise ValueError('operation_fenced')
    if action == 'call' and type(data.get('arguments')) is dict:
        import json
        arguments = data['arguments']
        declared_fields = binding.get('mcp_secret_fields', {}).get(data.get('name'), set())
        if base._VAULT.search(json.dumps(arguments)) or 'secret_env' in arguments or 'secret_stdin' in arguments or declared_fields.intersection(arguments):
            return _dispatch_vault(binding, data)
    if action == 'call' and data.get('name') == 'shell':
        import jsonschema
        descriptor = binding['tools'].get('shell')
        if not descriptor:
            raise ValueError('tool_unavailable')
        try:
            jsonschema.validate(data.get('arguments'), descriptor['inputSchema'])
        except Exception as exc:
            raise ValueError('invalid_arguments') from exc
    if action == 'close':
        for call in binding['calls'].values():
            if call.get('vault_fence') is not None:
                call['vault_fence'].cancel()
                call['event'].set()
        if any(call['state'] in ('running', 'waiting') for call in binding['calls'].values()):
            for worker in binding.get('effect_workers', ()):
                worker.abort()
    result = base._dispatch(action, data)
    if action == 'close' and binding.get('effect_cleanup_unconfirmed'):
        return {'state': 'unknown'}
    return result


def _dispatch_vault(binding, data):
    from openbox_vault_runtime import VaultCallFence, classify_bound_vault_call, execute_bound_vault_call
    base._closed(data, ('binding_id', 'operation_id', 'call_id', 'name', 'arguments'))
    if not binding['effect_policy']['vault'] or binding.get('fenced'):
        raise ValueError('vault_unavailable')
    call_id, name = base._identity(data['call_id']), base._identity(data['name'])
    if name in binding['vault_mcp_eligible'] and not binding['vault_mcp_eligible'][name]:
        raise ValueError('vault_unversioned_literal_auth')
    if call_id in binding['calls'] or name not in binding['tools'] or any(c['state'] in ('running', 'waiting') for c in binding['calls'].values()):
        raise ValueError('invalid_call')
    arguments = copy.deepcopy(data['arguments'])
    original_arguments = copy.deepcopy(data['arguments'])
    import jsonschema
    try:
        jsonschema.validate(original_arguments, binding['tools'][name]['inputSchema'])
    except Exception as exc:
        raise ValueError('invalid_vault_call') from exc
    if name == 'shell':
        roots = binding['workspace_roots']
        if not roots:
            raise ValueError('workspace_unavailable')
        cwd = arguments.get('cwd') or roots[0]
        cwd = os.path.realpath(cwd if os.path.isabs(cwd) else os.path.join(roots[0], cwd))
        if not os.path.isdir(cwd) or not any(os.path.commonpath([cwd, root]) == root for root in roots):
            raise ValueError('invalid_workspace')
        arguments['cwd'] = cwd
        # Freeze the same finite execution budget shown in the bound intent.
        arguments.setdefault('timeout_ms', 60000)
    try:
        jsonschema.validate(arguments, binding['tools'][name]['inputSchema'])
        native_name = binding['mcp_native_names'].get(name, name)
        vault_toolkits = binding['vault_toolkits_by_alias'].get(name, binding['vault_toolkits'])
        classification = classify_bound_vault_call(vault_toolkits, native_name, arguments)
    except Exception as exc:
        raise ValueError('invalid_vault_call') from exc
    if not classification.matched or not classification.supported:
        raise ValueError('vault_sink_not_allowed')
    from vault_sink_runtime import _extract_exact_handle
    if any(field in arguments and not _extract_exact_handle(arguments[field])
           for field in binding.get('mcp_secret_fields', {}).get(name, set())):
        raise ValueError('vault_sink_not_allowed')
    call = {'call_id': call_id, 'name': name, 'state': 'running', 'event': threading.Event(),
            'response': None, 'vault_fence': VaultCallFence()}
    if name in binding['mcp_native_names']:
        call['vault_native_name'] = native_name
    binding['calls'][call_id] = call
    def run():
        try:
            execute_bound_vault_call(binding=binding, call=call, arguments=arguments, lock=base._LOCK,
                store=binding['vault_store'], audit_store=binding['vault_audit_store'], client=binding['vault_client'],
                original_arguments=original_arguments)
        finally:
            with base._LOCK:
                cleanup = binding['closed'] and not any(item['state'] in ('running', 'waiting') for item in binding['calls'].values())
                toolkits = binding['toolkits'] if cleanup else []
                if cleanup:
                    binding['toolkits'] = []
                    base._BINDINGS.pop(binding['binding_id'], None)
            for toolkit in toolkits:
                toolkit.shutdown()
    threading.Thread(target=run, daemon=True).start()
    return base._snapshot(call)

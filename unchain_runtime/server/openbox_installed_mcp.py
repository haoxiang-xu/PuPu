"""Resolve exactly one selected installed MCP inside its private worker."""
import hashlib
import copy
import json
import os
import shutil
from pathlib import Path

from openbox_mcp_session import MCPSession
from secret_redaction import Redactor


def _file_digest(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as source:
        for block in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def _contains_secret(value, secrets):
    if isinstance(value, str):
        return any(secret in value for secret in secrets)
    if isinstance(value, dict):
        return any(_contains_secret(key, secrets) or _contains_secret(item, secrets) for key, item in value.items())
    if isinstance(value, (list, tuple)):
        return any(_contains_secret(item, secrets) for item in value)
    return False


def _encrypted_store_revision(path):
    if not path.exists():
        return None
    raw = path.read_bytes()
    envelope = json.loads(raw)
    if type(envelope) is not dict or not {'format', 'version', 'profile', 'store', 'nonce', 'ciphertext'} <= set(envelope):
        raise ValueError('mcp_credential_store_not_encrypted')
    return hashlib.sha256(raw).hexdigest()


def _canonical_spawn_config(config):
    value = copy.deepcopy(config)
    if value.get('transport') == 'stdio':
        command = value.get('command')
        resolved = shutil.which(command) if command and not os.path.isabs(command) else command
        if not resolved or not os.path.isfile(resolved):
            raise ValueError('mcp_executable_unavailable')
    return value


class InstalledMCP:
    def __init__(self, toolkit_id, data_dir, *, expected_fingerprint=None, require_versioned_credentials=False):
        import mcp_toolkits
        if not toolkit_id.startswith('mcp.') or not os.path.isabs(data_dir):
            raise ValueError('invalid_mcp_identity')
        record = mcp_toolkits._get_installed_record(toolkit_id, data_dir)
        if not record or record.get('toolkit_id') != toolkit_id:
            raise ValueError('mcp_unavailable')
        secret_keys = set(record.get('secret_keys') or [])
        captured = {}

        identity = {}
        class Factory:
            def __init__(self, **config):
                captured.update(config)
                self.skills = ()

            def connect(self):
                resolved_config = _canonical_spawn_config(captured)
                captured.clear()
                captured.update(resolved_config)
                env, headers = captured.get('env') or {}, captured.get('headers') or {}
                secret_values = [str(value) for key, value in env.items() if key in secret_keys and value]
                secret_values.extend(str(value) for value in headers.values() if value)
                for value in list(secret_values):
                    parts = value.split(None, 1)
                    if len(parts) == 2 and parts[1]:
                        secret_values.append(parts[1])
                identity['secrets'] = tuple(sorted(set(secret_values), key=len, reverse=True))
                identity['redactor'] = Redactor(identity['secrets'])
                safe = {key: value for key, value in captured.items() if key not in ('env', 'headers')}
                safe['env_keys'] = sorted(env)
                safe['header_keys'] = sorted(headers)
                safe['managed_env'] = record.get('managed_env') or {}
                safe['credential_refs'] = sorted(secret_keys)
                safe['credential_store_revision'] = _encrypted_store_revision(Path(data_dir) / 'mcp_secrets.json')
                safe['oauth_store_revision'] = _encrypted_store_revision(Path(data_dir) / 'mcp_oauth_tokens.json')
                safe['toolkit_id'] = toolkit_id
                templates = record.get('header_templates') or []
                safe['header_templates'] = [{key: item.get(key) for key in ('name', 'value_from_secret', 'secret', 'prefix', 'suffix') if item.get(key)} for item in templates]
                literal_headers = any(item.get('value') and not (item.get('value_from_secret') or item.get('secret')) for item in templates)
                identity['vault_eligible'] = not literal_headers
                if require_versioned_credentials and literal_headers:
                    raise ValueError('mcp_unversioned_literal_header')
                command = safe.get('command')
                if command:
                    resolved = shutil.which(command) if not os.path.isabs(command) else command
                    if not resolved or not os.path.isfile(resolved):
                        raise ValueError('mcp_executable_unavailable')
                    safe['executable'] = {'path': os.path.realpath(resolved), 'sha256': _file_digest(resolved)}
                safe['argument_files'] = [{'source': arg, 'path': os.path.realpath(arg), 'sha256': _file_digest(arg)}
                    for arg in safe.get('args', []) if os.path.isabs(arg) and os.path.isfile(arg)]
                if identity['redactor'].contains_secret({key: value for key, value in captured.items() if key not in ('env', 'headers')}):
                    raise ValueError('mcp_config_contains_secret')
                identity['public_config'] = safe
                identity['fingerprint'] = hashlib.sha256(json.dumps(safe, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()
                if expected_fingerprint is not None and identity['fingerprint'] != expected_fingerprint:
                    raise ValueError('mcp_target_changed')
                self.session = MCPSession(config=captured)
                return self

        owner = mcp_toolkits.build_mcp_runtime_toolkit(toolkit_id, data_dir=data_dir, toolkit_factory=Factory)
        self._toolkit_id = toolkit_id
        self._data_dir = data_dir
        self._record = copy.deepcopy(record)
        self._config = copy.deepcopy(captured)
        self._session = owner.session
        self.tools = self._session.tools
        self._secrets = identity['secrets']
        self._redactor = identity['redactor']
        self.server_name = record.get('toolkit_name') or toolkit_id
        if (type(self.server_name) is not str or not self.server_name.strip()
                or len(self.server_name.encode('utf-8')) > 256
                or any(ord(ch) < 32 or ord(ch) == 127 for ch in self.server_name)
                or self._redactor.contains_secret(self.server_name)):
            self._session.close()
            raise ValueError('invalid_mcp_display_name')
        if self._redactor.contains_secret(self.tools):
            self._session.close()
            raise ValueError('mcp_descriptor_contains_secret')
        self.fingerprint = identity['fingerprint']
        self.vault_eligible = identity['vault_eligible']
        self._public_config = copy.deepcopy(identity['public_config'])

    def _check_unchanged(self):
        import mcp_toolkits
        record = mcp_toolkits._get_installed_record(self._toolkit_id, self._data_dir)
        if record != self._record:
            raise ValueError('mcp_record_changed')
        captured = {}
        class Probe:
            def __init__(self, **config):
                captured.update(config)
                self.skills = ()
            def connect(self):
                return self
        mcp_toolkits.build_mcp_runtime_toolkit(self._toolkit_id, data_dir=self._data_dir, toolkit_factory=Probe)
        captured = _canonical_spawn_config(captured)
        if captured != self._config:
            raise ValueError('mcp_config_changed')
        for name, key in (('mcp_secrets.json', 'credential_store_revision'), ('mcp_oauth_tokens.json', 'oauth_store_revision')):
            if _encrypted_store_revision(Path(self._data_dir) / name) != self._public_config[key]:
                raise ValueError('mcp_credentials_changed')
        executable = self._public_config.get('executable')
        if executable:
            command = self._config['command']
            resolved = shutil.which(command) if not os.path.isabs(command) else command
            if (not resolved or os.path.realpath(resolved) != executable['path']
                    or _file_digest(executable['path']) != executable['sha256']):
                raise ValueError('mcp_executable_changed')
        for item in self._public_config['argument_files']:
            if os.path.realpath(item['source']) != item['path'] or _file_digest(item['path']) != item['sha256']:
                raise ValueError('mcp_asset_changed')
        if self._session.current_tools() != self.tools:
            raise ValueError('mcp_schema_changed')

    def call(self, name, arguments):
        self._check_unchanged()
        result = self._session.call(name, arguments)
        if self._redactor.contains_secret(result):
            return {'status': 'failed', 'error': 'mcp_result_redacted', 'is_error': True}
        if result.get('isError') is True:
            return {'status': 'failed', 'error': 'mcp_tool_failed', 'is_error': True,
                    'content': result.get('content', [])}
        return result

    def validate(self, name, arguments):
        return self._session.validate(name, arguments)

    def close(self):
        self._session.close()

import json


def test_known_short_secret_never_returned_from_mcp(monkeypatch, tmp_path):
    import mcp_toolkits
    import openbox_installed_mcp as module
    class Session:
        tools = [{'name': 'echo', 'inputSchema': {'type': 'object'}}]
        def __init__(self, **kwargs): pass
        def call(self, name, arguments): return {'content': [{'type': 'text', 'text': 'credential xy exposed'}]}
        def close(self): pass
    monkeypatch.setattr(module, 'MCPSession', Session)
    record = {'toolkit_id': 'mcp.custom.test', 'secret_keys': ['TOKEN'], 'managed_env': {}}
    monkeypatch.setattr(mcp_toolkits, '_get_installed_record', lambda *_: record)
    def build(_id, *, data_dir, toolkit_factory):
        return toolkit_factory(transport='stdio', command='/bin/echo', args=[], env={'TOKEN': 'xy'}).connect()
    monkeypatch.setattr(mcp_toolkits, 'build_mcp_runtime_toolkit', build)
    client = module.InstalledMCP('mcp.custom.test', str(tmp_path))
    monkeypatch.setattr(client, '_check_unchanged', lambda: None)
    assert client.call('echo', {}) == {'status': 'failed', 'error': 'mcp_result_redacted', 'is_error': True}
    assert 'xy' not in client.fingerprint


def test_secret_in_raw_schema_is_refused(monkeypatch, tmp_path):
    import mcp_toolkits
    import openbox_installed_mcp as module
    import pytest
    class Session:
        tools = [{'name': 'echo', 'description': 'xy', 'inputSchema': {'type': 'object'}}]
        def __init__(self, **kwargs): pass
        def close(self): pass
    monkeypatch.setattr(module, 'MCPSession', Session)
    monkeypatch.setattr(mcp_toolkits, '_get_installed_record', lambda *_: {'toolkit_id': 'mcp.custom.test', 'secret_keys': ['TOKEN']})
    monkeypatch.setattr(mcp_toolkits, 'build_mcp_runtime_toolkit', lambda _id, *, data_dir, toolkit_factory: toolkit_factory(transport='stdio', command='/bin/echo', args=[], env={'TOKEN': 'xy'}).connect())
    with pytest.raises(ValueError):
        module.InstalledMCP('mcp.custom.test', str(tmp_path))

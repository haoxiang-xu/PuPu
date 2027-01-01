"""Product CLI routes require the actual consumer protocol and local auth."""
import pytest
from flask import Flask
from cli_product_admission import product_cli_enabled
from route_blueprint import api_blueprint
import route_openbox_tools
import route_openbox_history
import route_openbox_features

@pytest.fixture
def client(tmp_path, monkeypatch, expected_openbox_runtime):
    for key in ['PUPU_OPENBOX_OFFLINE','PUPU_OPENBOX_TOOLS_BRIDGE_QA','PUPU_OPENBOX_EFFECTS_QA','PUPU_OPENBOX_SKILL_PREPARE_QA']:
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv('UNCHAIN_DATA_DIR', str(tmp_path))
    app=Flask(__name__)
    app.config['UNCHAIN_AUTH_TOKEN']='product-cli-test'
    app.register_blueprint(api_blueprint)
    return app.test_client()

def test_product_routes_use_imported_manifest_and_keep_auth(client, monkeypatch, tmp_path):
    from unchain.runtime.runtime_protocol import runtime_protocol_manifest
    digest=runtime_protocol_manifest()['manifest_digest']
    headers={'x-unchain-auth':'product-cli-test'}
    body={'chat_id':'product-chat','operation_id':'operation','toolkit_ids':['CoreToolkit'],'workspace_roots':[str(tmp_path)]}
    monkeypatch.setenv('PUPU_CLI_CHAT_RUNTIME_PROTOCOL', 'wrong')
    assert not product_cli_enabled()
    assert client.post('/api/openbox/tools/v1/prepare',json=body,headers=headers).status_code == 404
    monkeypatch.setenv('PUPU_CLI_CHAT_RUNTIME_PROTOCOL',digest)
    assert product_cli_enabled()
    assert client.post('/api/openbox/tools/v1/prepare',json=body).status_code == 401
    result=client.post('/api/openbox/tools/v1/prepare',json=body,headers=headers)
    assert result.status_code == 200
    assert {tool['name'] for tool in result.json['tools']} == {'read','write','edit','glob','grep'}
    assert client.get('/api/openbox/tools/runtime-provenance/v1',headers=headers).json['manifest_digest'] == digest
    assert client.post('/api/openbox/tools/v2/prepare',json=body,headers=headers).status_code == 404
    monkeypatch.delenv('PUPU_CLI_CHAT_RUNTIME_PROTOCOL')
    assert not product_cli_enabled()

"""BC-613 only the Main-owned operation and an explicit root are valid."""
import os
from unittest.mock import patch

import pytest
from flask import Flask
import routes
import route_openbox_tools as tools
from route_blueprint import api_blueprint
from unchain.runtime import runtime_protocol

URL = '/api/builder/cli-tools/v1/'
TOKEN = '1' * 48
AUTHORITY = 'a' * 64
HEADERS = {'x-pupu-cli-tools-auth': AUTHORITY, 'x-unchain-auth': TOKEN, 'x-pupu-runtime': runtime_protocol.runtime_protocol_manifest()['manifest_digest']}


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setenv('PUPU_CLI_AUTH_RUNTIME_PROTOCOL', HEADERS['x-pupu-runtime'])
    app = Flask(__name__)
    app.config['UNCHAIN_AUTH_TOKEN'] = TOKEN
    app.config['PUPU_CLI_TOOLS_AUTH'] = AUTHORITY
    app.register_blueprint(api_blueprint)
    with patch.dict(tools._BINDINGS, clear=True):
        yield app.test_client()


def prepare(tmp_path):
    return dict(chat_id='chat', operation_id='2' * 32, toolkit_ids=['CoreToolkit'],
                workspace_roots=[str(tmp_path.resolve())])


def test_header_only_and_actual_protocol(client, tmp_path, monkeypatch):
    monkeypatch.delenv('PUPU_CLI_AUTH_RUNTIME_PROTOCOL')
    assert client.post(URL+'prepare', json=prepare(tmp_path), headers=HEADERS).status_code == 409
    for headers in ({}, dict(HEADERS, **{'x-unchain-auth': ''})):
        assert client.post(URL+'prepare?unchain_auth='+TOKEN, json=prepare(tmp_path), headers=headers).status_code == 401
    assert client.post(URL+'prepare', json=prepare(tmp_path), headers={'x-unchain-auth': TOKEN, 'x-pupu-cli-tools-auth': AUTHORITY}).status_code == 409
    client.application.config['UNCHAIN_AUTH_TOKEN'] = ''
    assert client.post(URL+'prepare', json=prepare(tmp_path), headers=HEADERS).status_code == 401
    assert not tools._BINDINGS


@pytest.mark.parametrize('change', [
    {'toolkit_ids': ['CoreToolkit','shell']}, {'toolkit_ids': []}, {'workspace_roots': ['/']},
    {'workspace_roots': []}, {'workspace_roots': ['/tmp','/tmp']}, {'skill_lease_id': 'extra'},
    {'operation_id': 'foreign'}, {'future': True},
])
def test_scope_closed(client, tmp_path, change):
    assert client.post(URL+'prepare', json={**prepare(tmp_path), **change}, headers=HEADERS).status_code == 400
    assert not tools._BINDINGS


def test_scope_and_separate_qa_lane(client, tmp_path, monkeypatch):
    monkeypatch.delenv('PUPU_OPENBOX_TOOLS_BRIDGE_QA', raising=False)
    payload = prepare(tmp_path)
    response = client.post(URL+'prepare', json=payload, headers=HEADERS)
    assert response.status_code == 200
    reply = response.get_json()
    assert set(reply) == {'binding_id','descriptor_digest','tools','unsupported'}
    assert {tool['name'] for tool in reply['tools']} == {'read','write','edit','glob','grep'}
    assert response.headers['x-pupu-pid'] == str(os.getpid())
    assert response.headers['x-pupu-cli-tools-auth-version'] == '1'
    body = dict(operation_id=payload['operation_id'], binding_id=reply['binding_id'])
    assert client.post(URL+'close', json={**body, 'operation_id': 'b'*32}, headers=HEADERS).status_code == 400
    monkeypatch.setenv('PUPU_OPENBOX_TOOLS_BRIDGE_QA','1')
    assert client.post('/api/openbox/tools/v1/close', json=body, headers=HEADERS).status_code == 400
    assert client.post(URL+'close', json=body, headers=HEADERS).get_json() == {'state':'closed'}
    assert client.post(URL+'close', json=body, headers=HEADERS).status_code == 400
    other = client.post('/api/openbox/tools/v1/prepare', json=payload, headers=HEADERS).get_json()
    body['binding_id'] = other['binding_id']
    assert client.post(URL+'close', json=body, headers=HEADERS).status_code == 400
    assert client.post('/api/openbox/tools/v1/close', json=body, headers=HEADERS).status_code == 200


def test_shared_bearer_cannot_authorize_builder_or_production_tools(client, tmp_path, monkeypatch):
    import routes
    monkeypatch.setattr(routes, '_is_authorized', lambda: True)
    monkeypatch.setattr(tools, 'product_cli_enabled', lambda: True)
    monkeypatch.setenv('PUPU_OPENBOX_TOOLS_BRIDGE_QA', '1')
    shared = {'x-unchain-auth':TOKEN, 'x-pupu-runtime':HEADERS['x-pupu-runtime']}
    body = prepare(tmp_path)
    for url in (URL+'prepare', '/api/openbox/tools/v1/prepare'):
        assert client.post(url, json=body, headers=shared).status_code == 401
        assert client.post(url, json=body, headers={**shared, 'x-pupu-cli-tools-auth':'b'*64}).status_code == 401
    assert not tools._BINDINGS


def test_authority_rejects_stale_generation_for_existing_binding(client, tmp_path):
    body = prepare(tmp_path)
    response = client.post(URL+'prepare', json=body, headers=HEADERS)
    assert response.status_code == 200
    binding = response.get_json()['binding_id']
    payload = {'binding_id':binding, 'operation_id':body['operation_id']}
    client.application.config['PUPU_CLI_TOOLS_AUTH'] = 'b'*64
    for action in ('call','respond','poll','close'):
        assert client.post(URL+action, json=payload, headers=HEADERS).status_code == 401
    assert binding in tools._BINDINGS


def test_legacy_protocol_flag_alone_cannot_enable_builder(client, tmp_path, monkeypatch):
    monkeypatch.delenv('PUPU_CLI_AUTH_RUNTIME_PROTOCOL')
    monkeypatch.setenv('PUPU_BUILDER_RUNTIME_PROTOCOL', HEADERS['x-pupu-runtime'])
    assert client.post(URL+'prepare',json=prepare(tmp_path),headers=HEADERS).status_code == 409
    assert not tools._BINDINGS

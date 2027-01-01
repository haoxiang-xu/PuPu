"""Managed authoring qualification with an authenticated test client and real SQLite."""
from hashlib import sha256
import json
import sqlite3

import pytest

from skeleton_code_admission import prepare_code_execution_material, prepare_test_execution_material
from skeleton_code_source_store import write_prepared_draft
from skeleton_code_sources import prepare_managed_code_edit
from skeleton_resource_store import SkeletonResourceError, SkeletonResourceStore
from tests.test_skeleton_code_admission import SOURCE, code_agent, select
from tests.test_skeleton_code_source_store import logical_state, schema
from tests.test_skeleton_resource_store import agent, workflow


V2 = '/skeleton_resources/v2'
V3 = '/skeleton_resources/v3'
AUTH = {'x-unchain-auth': 'qa-cli-authoring-only'}
LEGACY_KEYS = {'schema', 'resource', 'sources_manifest', 'contents', 'content_digest'}


def make_client(root, monkeypatch):
    from flask import Flask
    from routes import api_blueprint
    import route_skeleton_code_sources as route

    monkeypatch.setattr(route, 'SkeletonResourceStore', lambda: SkeletonResourceStore(root))
    app = Flask(__name__)
    app.config['UNCHAIN_AUTH_TOKEN'] = AUTH['x-unchain-auth']
    app.register_blueprint(api_blueprint)
    return app.test_client()


def harness(engine='codex'):
    return {
        'schema': 'pupu.builder-cli-harness.v1',
        'engine': engine,
        'platform': 'darwin-arm64',
        'host_contract': 'openbox.offline.capabilities.v1',
        'credential_ref': 'local-account',
        'workspace_ref': 'project-workspace',
    }


def edit(document, requirement=None, token=None, sources=None):
    return {
        'schema': 'pupu.skeleton-edit.v3',
        'document': document,
        'expected_edit_token': token,
        'managed_sources': sources or [],
        'cli_harness': requirement,
    }


def legacy_edit(value):
    return {**{k: v for k, v in value.items() if k != 'cli_harness'}, 'schema': 'pupu.skeleton-edit.v2'}


def test_v2_rejects_expanded_edit_even_before_harness_support(tmp_path, monkeypatch):
    client = make_client(tmp_path, monkeypatch)
    value = edit(agent('root'), harness())
    value['schema'] = 'pupu.skeleton-edit.v2'
    result = client.post(V2, json=value, headers=AUTH)
    assert result.status_code == 400
    assert result.get_json()['error']['code'] == 'unknown_field'
    assert not SkeletonResourceStore(tmp_path).list_resources()


@pytest.mark.parametrize('engine', ['codex', 'claude'])
def test_authoring_save_and_cold_reopen_use_exact_bound_revision(tmp_path, monkeypatch, engine):
    value = edit(code_agent('root'), harness(engine), sources=[{'node_path': ['nodes', 3], 'text': SOURCE}])
    client = make_client(tmp_path, monkeypatch)
    assert client.post(V3, json=value).status_code == 401
    assert client.get(f'{V3}/root').status_code == 401
    response = client.post(V3, json=value, headers=AUTH)
    assert response.status_code == 200, response.get_json()
    saved = response.get_json()
    assert set(saved) == LEGACY_KEYS | {'cli_harness', 'authoring_digest'}
    assert saved['schema'] == 'pupu.skeleton-resource.v3'
    assert set(saved['resource']) == {'id', 'kind', 'name', 'description', 'archived',
                                     'edit_token', 'draft_digest', 'source_identity',
                                     'document', 'diagnostics'}
    assert saved['cli_harness'] == value['cli_harness']
    assert 'cli_harness' not in saved['resource']['document']
    expected_authoring = sha256(json.dumps({
        'schema': 'pupu.skeleton-authoring.v1', 'content_digest': saved['content_digest'],
        'cli_harness': value['cli_harness'],
    }, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    assert saved['authoring_digest'] == expected_authoring
    assert saved['resource']['edit_token'] == f'edit-1-{expected_authoring[:24]}'
    assert saved['contents'] == [{'sha256': sha256(SOURCE.encode()).hexdigest(), 'text': SOURCE}]
    store = SkeletonResourceStore(tmp_path)
    with store._connect() as db:
        row = db.execute('SELECT * FROM resources WHERE resource_id=?', ('root',)).fetchone()
        assert json.loads(row['cli_harness_json']) == value['cli_harness']
        assert json.loads(row['draft_json']) == saved['resource']['document']
        assert row['code_content_digest'] == saved['content_digest']
    assert schema(store) == 'pupu.skeleton_resource_store.v5'
    reopened = make_client(tmp_path, monkeypatch).get(f'{V3}/root', headers=AUTH)
    assert reopened.status_code == 200
    assert reopened.get_json() == saved


def test_legacy_row_and_explicit_null_keep_existing_tokens(tmp_path, monkeypatch):
    store = SkeletonResourceStore(tmp_path)
    legacy = store.save_draft(agent('root'))
    client = make_client(tmp_path, monkeypatch)
    restored = client.get(f'{V3}/root', headers=AUTH).get_json()
    assert restored['cli_harness'] is None
    assert restored['resource']['edit_token'] == legacy['edit_token']
    assert restored['authoring_digest'] == restored['content_digest']
    assert schema(store) == 'pupu.skeleton_resource_store.v1'
    saved = client.post(V3, json=edit(legacy['document'], token=legacy['edit_token']), headers=AUTH).get_json()
    assert saved['cli_harness'] is None
    assert saved['authoring_digest'] == saved['content_digest']
    assert saved['resource']['edit_token'] == f"edit-2-{saved['content_digest'][:24]}"
    assert schema(store) == 'pupu.skeleton_resource_store.v4'
    old = client.get(f'{V2}/root', headers=AUTH).get_json()
    assert old['resource'] == saved['resource']
    assert set(old) == LEGACY_KEYS


def test_stale_writer_refuses_and_clear_requires_current_v3_token(tmp_path, monkeypatch):
    doc = agent('root')
    client = make_client(tmp_path, monkeypatch)
    first = client.post(V3, json=edit(doc, harness('codex')), headers=AUTH).get_json()
    token = first['resource']['edit_token']
    second = client.post(V3, json=edit(doc, harness('claude'), token=token), headers=AUTH).get_json()
    assert second['content_digest'] == first['content_digest']
    assert second['authoring_digest'] != first['authoring_digest']
    assert second['resource']['edit_token'] != token
    store = SkeletonResourceStore(tmp_path)
    before = logical_state(store)
    stale = client.post(V3, json=edit(doc, token=token), headers=AUTH)
    assert stale.status_code == 409
    assert stale.get_json()['error']['code'] == 'edit_conflict'
    assert logical_state(store) == before
    cleared = client.post(V3, json=edit(doc, token=second['resource']['edit_token']), headers=AUTH)
    assert cleared.status_code == 200
    assert cleared.get_json()['cli_harness'] is None
    assert client.get(f'{V2}/root', headers=AUTH).status_code == 200


@pytest.mark.parametrize('change', [
    lambda e: e.pop('cli_harness'),
    lambda e: e.update(extra=True),
    lambda e: e.update(schema='pupu.skeleton-edit.v2'),
    lambda e: e['cli_harness'].update(os_path='/tmp/harness'),
    lambda e: e['cli_harness'].update(workspace_ref='/tmp/workspace'),
    lambda e: e['cli_harness'].update(schema='pupu.builder-cli-harness.v2'),
    lambda e: e['cli_harness'].update(engine=[]),
    lambda e: e['cli_harness'].update(host_contract='pupu.some-other-contract'),
    lambda e: e['cli_harness'].update(platform='darwin-x64'),
    lambda e: e.update(document=workflow('root')),
])
def test_closed_requirement_rejects_invalid_fields_without_storage(tmp_path, monkeypatch, change):
    client = make_client(tmp_path, monkeypatch)
    store = SkeletonResourceStore(tmp_path)
    before = logical_state(store)
    value = edit(agent('root'), harness())
    change(value)
    denied = client.post(V3, json=value, headers=AUTH)
    assert denied.status_code == 400
    assert logical_state(store) == before


def test_v3_rejects_ambiguous_duplicate_requirement(tmp_path, monkeypatch):
    client = make_client(tmp_path, monkeypatch)
    value = edit(agent('root'), harness())
    body = json.dumps(value)
    duplicate = body.replace('"engine": "codex"', '"engine": "codex", "engine": "claude"')
    assert duplicate != body
    response = client.post(V3, headers=AUTH, data=duplicate, content_type='application/json')
    assert response.status_code == 400
    assert response.get_json()['error']['code'] == 'duplicate_name'
    assert not SkeletonResourceStore(tmp_path).list_resources()


def test_rejected_readback_rolls_back_revision_blob_and_schema(tmp_path, monkeypatch):
    import skeleton_code_source_store as writer

    store = SkeletonResourceStore(tmp_path)
    initial = store.save_draft(code_agent('root'))
    before = logical_state(store)
    client = make_client(tmp_path, monkeypatch)

    def fail_readback(*args, **kwargs):
        raise SkeletonResourceError('fixture_readback_failed', (), 'Fixture refusal before commit.', status=409)

    monkeypatch.setattr(writer, '_authoring_response', fail_readback)
    response = client.post(V3, headers=AUTH, json=edit(
        initial['document'], harness(), token=initial['edit_token'],
        sources=[{'node_path': ['nodes', 3], 'text': SOURCE}]))
    assert response.status_code == 409
    assert response.get_json()['error']['code'] == 'fixture_readback_failed'
    assert logical_state(SkeletonResourceStore(tmp_path)) == before
    assert schema(store) == 'pupu.skeleton_resource_store.v1'


def test_v2_and_native_paths_refuse_current_cli_revision(tmp_path, monkeypatch):
    client = make_client(tmp_path, monkeypatch)
    doc = agent('root')
    saved = client.post(V3, headers=AUTH, json=edit(doc, harness())).get_json()
    token = saved['resource']['edit_token']
    value = legacy_edit(edit(doc, token=token))
    store = SkeletonResourceStore(tmp_path)
    before = logical_state(store)
    replies = [
        client.get(f'{V2}/root', headers=AUTH),
        client.post(V2, headers=AUTH, json=value),
        client.get(f'{V2}/root/export', headers=AUTH),
        client.post(f'{V2}/root/preflight', headers=AUTH, json={}),
        client.delete(f'{V2}/root', headers=AUTH, json={'expected_edit_token': token}),
    ]
    for reply in replies:
        assert reply.status_code == 409, reply.get_json()
        assert reply.get_json()['error']['code'] == 'cli_harness_authoring_required'
    for operation in (
        lambda: write_prepared_draft(store, prepare_managed_code_edit(value), importing=True),
        lambda: prepare_code_execution_material(select('root'), store=store),
        lambda: prepare_test_execution_material('root', token, 'agent', store=store),
    ):
        with pytest.raises(SkeletonResourceError) as error:
            operation()
        assert error.value.code == 'cli_harness_authoring_required'
    assert logical_state(store) == before
    assert client.get(f'{V3}/root', headers=AUTH).get_json() == saved


def test_managed_legacy_write_capability_does_not_authorize_cli_revision(tmp_path, monkeypatch):
    client = make_client(tmp_path, monkeypatch)
    value = edit(agent('root'), harness())
    assert client.post(V3, headers=AUTH, json=value).status_code == 200
    store = SkeletonResourceStore(tmp_path)
    before = logical_state(store)
    with store._connect() as db:
        db.create_function('pupu_managed_write', 0, lambda: 1)
        for sql in (
            "UPDATE resources SET draft_digest='legacy' WHERE resource_id='root'",
            "UPDATE resources SET cli_harness_json=NULL WHERE resource_id='root'",
            "DELETE FROM resources WHERE resource_id='root'",
            "INSERT OR REPLACE INTO resources SELECT * FROM resources WHERE resource_id='root'",
        ):
            with pytest.raises(sqlite3.IntegrityError, match='CLI authoring API required'):
                db.execute(sql)
    assert logical_state(store) == before


def test_cli_child_cannot_be_admitted_as_native_through_another_agent(tmp_path, monkeypatch):
    client = make_client(tmp_path, monkeypatch)
    assert client.post(V3, headers=AUTH, json=edit(agent('child'), harness())).status_code == 200
    store = SkeletonResourceStore(tmp_path)
    parent = store.save_draft(agent('parent', child_source={'kind': 'agent_ref', 'agent_id': 'child'}))
    before = logical_state(store)
    with pytest.raises(SkeletonResourceError) as blocked:
        prepare_code_execution_material(select(parent['id']), store=store)
    assert blocked.value.code == 'cli_harness_authoring_required'
    assert logical_state(store) == before


def test_legacy_upgrade_cannot_rewrite_a_cli_authoring_revision(tmp_path, monkeypatch):
    from skeleton_legacy_auto_upgrade import auto_upgrade_known_resources
    from tests.test_skeleton_legacy_upgrade_save import migrate, recipe

    store = SkeletonResourceStore(tmp_path)
    original, choices = migrate(store, recipe('Prior Agent'))
    client = make_client(tmp_path, monkeypatch)
    saved = client.post(V3, headers=AUTH, json=edit(
        original['document'], harness(), token=original['edit_token'])).get_json()
    before = logical_state(store)
    failures = auto_upgrade_known_resources(store)
    assert [failure['error']['code'] for failure in failures] == ['cli_harness_authoring_required']
    token = saved['resource']['edit_token']
    with pytest.raises(SkeletonResourceError) as blocked:
        store.preview_legacy_upgrade(original['id'], expected_edit_token=token, choices=choices)
    assert blocked.value.code == 'cli_harness_authoring_required'
    assert logical_state(store) == before
    assert client.get(f"{V3}/{original['id']}", headers=AUTH).get_json() == saved

@pytest.mark.parametrize('engine', ['codex','claude'])
def test_model_choice_v2_is_saved_and_loaded(engine, tmp_path, monkeypatch):
    client=make_client(tmp_path,monkeypatch)
    document=agent()
    choice={'schema':'pupu.builder-cli-harness.v2','engine':engine,'platform':'darwin-arm64',
            'host_contract':'openbox.offline.capabilities.v1','model_id':'native/model:β','reasoning_effort':'high'}
    saved=client.post(V3,json=edit(document,choice),headers=AUTH)
    assert saved.status_code == 200, saved.json
    loaded=client.get(V3+'/'+document['id'],headers=AUTH)
    assert loaded.status_code == 200
    assert loaded.json['cli_harness'] == choice
    assert loaded.json['resource']['edit_token'] == saved.json['resource']['edit_token']

@pytest.mark.parametrize('patch', [{'model_id':''},{'model_id':'\ud800'}, {'model_id':'x','reasoning_effort':3},
    {'model_id':'x','extra':True}, {'model_id':'x','schema':'pupu.builder-cli-harness.v1'}])
def test_model_choice_invalid_is_rejected_before_save(patch,tmp_path,monkeypatch):
    client=make_client(tmp_path,monkeypatch)
    choice={**harness(),'schema':'pupu.builder-cli-harness.v2',**patch}
    result=client.post(V3,json=edit(agent(),choice),headers=AUTH)
    assert result.status_code == 400

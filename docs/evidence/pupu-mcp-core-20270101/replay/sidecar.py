"""Read-only-to-user-data producer probe with a task-owned SQLite database."""
from pathlib import Path
from zipfile import ZipFile
import json
import os
import sys

mode = sys.argv[1]
evidence = Path(sys.argv[2]).resolve()
assert evidence.name.startswith("bc610-route-")
root = Path(os.environ["PUPU_CORE_WORKTREE"]) / "unchain_runtime/server"
sys.path.insert(0, str(root))
sys.path.insert(0, str(root / "tests"))
pinned = Path(os.environ["PUPU_CORE_RUNTIME_INPUTS"]) / "unchain-0.2.0-py3-none-any.whl"
site = (Path(os.environ["PUPU_CORE_RUNTIME_INPUTS"]) / "build-venv/lib/python3.12/site-packages").resolve()
os.environ["UNCHAIN_SOURCE_PATH"] = str(site)
os.environ["UNCHAIN_ARTIFACT_PATH"] = str(pinned)
os.environ["UNCHAIN_ARTIFACT_EVIDENCE_PATH"] = str(pinned.with_name("unchain-artifact.json"))
from openbox_expected_runtime import expected_runtime
import unchain_adapter, unchain
from unchain.runtime import runtime_protocol
from unchain.skeleton import schema
from flask import Flask
from routes import api_blueprint
from skeleton_resource_store import SkeletonResourceStore
import route_skeleton_code_sources as managed_routes
from test_skeleton_resource_store import agent as native_graph

consumer = expected_runtime(os.environ, unchain.__file__, runtime_protocol.__file__,
                            runtime_protocol.runtime_protocol_manifest())
with ZipFile(pinned) as archive:
    for module in (unchain, runtime_protocol, schema):
        source = Path(module.__file__).resolve()
        assert source.read_bytes() == archive.read(source.relative_to(site).as_posix())
assert Path(managed_routes.__file__).resolve() == root / "route_skeleton_code_sources.py"
store = SkeletonResourceStore(evidence / "isolated-db")
managed_routes.SkeletonResourceStore = lambda: store
app = Flask(__name__)
import secrets
app.config["UNCHAIN_AUTH_TOKEN"] = secrets.token_hex(32)
app.register_blueprint(api_blueprint)
client = app.test_client()
headers = {"x-unchain-auth": app.config["UNCHAIN_AUTH_TOKEN"]}

def payload(engine, *, token=None, name=None):
    graph = native_graph()
    graph.update(kind='agent', id=name or 'bc610-' + engine, name='BC-610 test definition')
    return {'schema':'pupu.skeleton-edit.v3', 'document':graph, 'expected_edit_token':token,
            'managed_sources': [], 'cli_harness':{
                'schema':'pupu.builder-cli-harness.v1', 'engine':engine, 'platform':'darwin-arm64',
                'host_contract':'openbox.offline.capabilities.v1',
            }}

def save(value):
    result = client.post('/skeleton_resources/v3', json=value, headers=headers)
    assert result.status_code == 200, (result.status_code, result.get_json())
    body = result.get_json()
    assert set(body) == {'schema','resource','sources_manifest','contents','content_digest','cli_harness','authoring_digest'}
    assert body['schema'] == 'pupu.skeleton-resource.v3'
    assert body['cli_harness'] == value['cli_harness']
    assert 'cli_harness' not in body['resource']['document']
    return body


from werkzeug.serving import make_server, WSGIRequestHandler
import unchain.tools.execution as execution
with ZipFile(pinned) as archive:
    actual=Path(execution.__file__).resolve()
    assert actual.read_bytes()==archive.read(actual.relative_to(site).as_posix())
consumer.update(tool_execution_file=str(actual),pid=os.getpid(),wheel=__import__('hashlib').sha256(pinned.read_bytes()).hexdigest())
(evidence/(mode+'-provenance.json')).write_text(json.dumps(consumer,indent=2))
if mode=='init':
    for engine in ('codex','claude'):
        item=save(payload(engine))
        print(engine,item['resource']['id'],item['resource']['diagnostics'])
else:
    class Silent(WSGIRequestHandler):
        def log(self,*a,**k): pass
    http=make_server('127.0.0.1',0,app,threaded=True,request_handler=Silent)
    print(json.dumps({'port':http.server_port,'token':app.config['UNCHAIN_AUTH_TOKEN']}),flush=True)
    http.serve_forever()

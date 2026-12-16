import hashlib
import os
from unittest.mock import patch

import pytest
import unchain_adapter  # Establish the test consumer's Unchain selection.
import app as pupu_app
from skill_packs import install_skill_pack, list_installed_skill_packs
from skills_inventory import build_skills_config, pack_skill_descriptors
from unchain.skills import SkillRegistry
from unchain.tools import Toolkit


@pytest.fixture
def prepared(tmp_path, monkeypatch):
    monkeypatch.setenv("UNCHAIN_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("PUPU_OPENBOX_SKILL_PREPARE_QA", "1")
    install_skill_pack({"toolkitId": "skillpack.probe", "toolkitName": "Probe", "skills": [{
        "name": "notes", "description": "read", "body": "Use concise notes.", "tools": [],
    }]})
    registry = SkillRegistry(build_skills_config(workspace_root=None, include_user_dirs=False,
        extra_skills=tuple(pack_skill_descriptors(list_installed_skill_packs()))), runtime_toolkit=Toolkit())
    inventory = registry.list()
    loaded = registry.get("notes")
    request = {"schema": "openbox.skill.prepare.v1", "identity": {"source": "skillpack", "source_id": "skillpack.probe", "name": "notes"}, "inventory_revision": inventory.revision, "skill_revision": loaded.revision}
    app = pupu_app.create_app()
    app.config["UNCHAIN_AUTH_TOKEN"] = "qa-test-token"
    client = app.test_client()
    client.environ_base["HTTP_X_UNCHAIN_AUTH"] = "qa-test-token"
    return client, request


def test_exact_installed_pack_snapshot(prepared):
    client, request = prepared
    response = client.post("/api/openbox/skills/prepare/v1", json=request)
    assert response.status_code == 200
    assert response.get_json() == {"schema": "openbox.skill.snapshot.v1", "identity": request["identity"],
        "inventory_revision": request["inventory_revision"], "skill_revision": request["skill_revision"],
        "body": "Use concise notes.", "body_sha256": hashlib.sha256(b"Use concise notes.").hexdigest()}


def test_closed_identity_and_stale_rejected(prepared):
    client, request = prepared
    for payload, status, code in (
        ({**request, "path": "/tmp/anything"}, 400, "invalid_request"),
        ({**request, "inventory_revision": "sha256:" + "0" * 64}, 409, "inventory_stale"),
        ({**request, "skill_revision": "sha256:" + "0" * 64}, 409, "skill_stale"),
        ({**request, "identity": {**request["identity"], "source": "user-agents"}}, 400, "invalid_identity"),
        ({**request, "identity": {**request["identity"], "source_id": "skillpack.other"}}, 404, "skill_unavailable"),
        ({**request, "identity": {**request["identity"], "extra": "bad"}}, 400, "invalid_identity"),
        ({key: value for key, value in request.items() if key != "skill_revision"}, 400, "invalid_request"),
        ({**request, "schema": "openbox.skill.prepare.v2"}, 400, "invalid_request"),
    ):
        response = client.post("/api/openbox/skills/prepare/v1", json=payload)
        assert response.status_code == status
        assert response.get_json()["error"]["code"] == code



def test_off_and_single_pack_snapshot(prepared, monkeypatch):
    client, request = prepared
    monkeypatch.delenv("PUPU_OPENBOX_SKILL_PREPARE_QA")
    with patch("skills_inventory.list_installed_skill_packs", side_effect=AssertionError("must not read")):
        assert client.post("/api/openbox/skills/prepare/v1", json=request).status_code == 503
    monkeypatch.setenv("PUPU_OPENBOX_SKILL_PREPARE_QA", "1")
    packs = list_installed_skill_packs()
    with patch("skills_inventory.list_installed_skill_packs", side_effect=[packs]) as read:
        assert client.post("/api/openbox/skills/prepare/v1", json=request).status_code == 200
        assert read.call_count == 1


def test_authentication_is_checked_before_store(prepared):
    client, payload = prepared
    with patch("skills_inventory.list_installed_skill_packs", side_effect=AssertionError("must not read")):
        for path, header in (("/api/openbox/skills/prepare/v1", ""),
                             ("/api/openbox/skills/prepare/v1", "wrong"),
                             ("/api/openbox/skills/prepare/v1?unchain_auth=qa-test-token", ""),
                             ("/api/openbox/skills/prepare/v1?miso_auth=qa-test-token", "")):
            response = client.post(path, json=payload, headers={"x-unchain-auth": header})
            assert response.status_code == 401
            assert response.get_json()["error"]["code"] == "unauthorized"
        client.application.config["UNCHAIN_AUTH_TOKEN"] = ""
        response = client.post("/api/openbox/skills/prepare/v1", json=payload)
        assert response.status_code == 401
        assert response.get_json()["error"]["code"] == "unauthorized"


@pytest.mark.parametrize("change", [{"user_invocable": False}, {"tools": ["shell"]}, {"body": "   "}, {"body": "x" * 65537}])
def test_policy_and_body_are_enforced(prepared, change):
    client, request = prepared
    packs = list_installed_skill_packs()
    packs[0]["skills"][0].update(change)
    descriptors = tuple(pack_skill_descriptors(packs))
    registry = SkillRegistry(build_skills_config(workspace_root=None, include_user_dirs=False, extra_skills=descriptors), runtime_toolkit=Toolkit())
    inventory = registry.list()
    loaded = registry.get("notes")
    request = {**request, "inventory_revision": inventory.revision,
               "skill_revision": loaded.revision if loaded else request["skill_revision"]}
    with patch("skills_inventory.list_installed_skill_packs", return_value=packs):
        assert client.post("/api/openbox/skills/prepare/v1", json=request).status_code in (400, 403, 404)


def test_runtime_provenance_from_consumer():
    import unchain
    from unchain.runtime import runtime_protocol
    from unchain.skeleton import tool_runtime
    print("CONSUMER_PROVENANCE", unchain.__file__, runtime_protocol.__file__, tool_runtime.__file__, runtime_protocol.runtime_protocol_manifest()["manifest_digest"])
    assert unchain.__file__ and runtime_protocol.__file__ and tool_runtime.__file__

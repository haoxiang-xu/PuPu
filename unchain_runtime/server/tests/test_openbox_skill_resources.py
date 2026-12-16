"""Frozen skill resources reject unsafe or changed filesystem objects."""
import hashlib

import pytest

from openbox_skill_resources import snapshot_directory


def test_directory_snapshot_is_bounded_and_content_addressed(tmp_path):
    (tmp_path / "SKILL.md").write_text("body", encoding="utf-8")
    (tmp_path / "references").mkdir()
    (tmp_path / "references" / "one.txt").write_text("hello", encoding="utf-8")
    manifest, content = snapshot_directory(tmp_path)
    assert [item["path"] for item in manifest] == ["SKILL.md", "references/one.txt"]
    assert manifest[1] == {"path": "references/one.txt", "size": 5,
                           "sha256": hashlib.sha256(b"hello").hexdigest()}
    (tmp_path / "references" / "one.txt").write_text("changed", encoding="utf-8")
    assert content["references/one.txt"] == b"hello"


def test_directory_rejects_symlink_and_oversized_files(tmp_path):
    (tmp_path / "SKILL.md").write_text("body", encoding="utf-8")
    (tmp_path / "bad").symlink_to("SKILL.md")
    with pytest.raises(ValueError):
        snapshot_directory(tmp_path)
    (tmp_path / "bad").unlink()
    (tmp_path / "large").write_bytes(b"x" * 65537)
    with pytest.raises(ValueError):
        snapshot_directory(tmp_path)


def test_registry_to_lease_to_harness(tmp_path, monkeypatch):
    import time
    import skills_inventory
    import route_openbox_tools as bridge
    from openbox_skill_resources import prepare_bundle, claim_lease, preview_skill, verify_persisted_bundle
    from unchain.skills import SkillRegistry
    from unchain.tools import Toolkit

    monkeypatch.setenv("UNCHAIN_DATA_DIR", str(tmp_path / "data"))
    workspace = tmp_path / "workspace"
    directory = workspace / ".agents" / "skills" / "demo"
    directory.mkdir(parents=True)
    (directory / "SKILL.md").write_text("---\nname: demo\ndescription: Test resources\n---\nUse the reference.\n", encoding="utf-8")
    (directory / "ref.txt").write_text("frozen", encoding="utf-8")
    config = skills_inventory.build_skills_config(workspace_root=str(workspace), include_user_dirs=False)
    registry = SkillRegistry(config, runtime_toolkit=Toolkit())
    inventory = registry.list()
    loaded = registry.get("demo")
    identity = {"source": loaded.summary.source, "source_id": loaded.summary.source_id, "name": "demo"}
    request = {"schema": "openbox.skill.prepare.v2", "identity": identity,
               "inventory_revision": inventory.revision, "skill_revision": loaded.revision,
               "chat_id": "chat", "operation_id": "run", "workspace_roots": [str(workspace)],
               "skill_workspace_root": str(workspace), "include_user_dirs": False, "toolkit_ids": []}
    preview_request = {key: value for key, value in request.items() if key not in ("skill_revision", "chat_id", "operation_id")}
    preview_request["schema"] = "openbox.skill.preview.v2"
    preview = preview_skill(preview_request)
    assert preview == {"schema": "openbox.skill.preview-result.v2", "identity": identity,
                       "inventory_revision": inventory.revision, "skill_revision": loaded.revision,
                       "bundle_digest": preview["bundle_digest"]}
    request["bundle_digest"] = preview["bundle_digest"]
    with pytest.raises(ValueError):
        preview_skill({**preview_request, "skill_workspace_root": str(tmp_path)})
    with pytest.raises(ValueError):
        prepare_bundle({**request, "unknown": True})
    with pytest.raises(ValueError):
        prepare_bundle({**request, "skill_workspace_root": str(tmp_path)})
    with pytest.raises(ValueError):
        prepare_bundle({**request, "skill_revision": "sha256:" + "0" * 64})
    (directory / "ref.txt").write_text("changed-before-start", encoding="utf-8")
    with pytest.raises(ValueError, match="skill_stale"):
        prepare_bundle(request)
    (directory / "ref.txt").write_text("frozen", encoding="utf-8")
    bundle = prepare_bundle(request)
    assert prepare_bundle(request)["lease_id"] == bundle["lease_id"]
    assert [x["path"] for x in bundle["resources"]] == ["SKILL.md", "ref.txt"]
    projection = {key: bundle[key] for key in ("identity", "inventory_revision", "skill_revision", "body_sha256", "resources", "scripts", "bundle_digest", "artifact_ref")}
    verify_persisted_bundle("chat", "run", projection)
    with pytest.raises(ValueError):
        verify_persisted_bundle("chat", "other-run", projection)
    with pytest.raises(ValueError):
        verify_persisted_bundle("chat", "run", {**projection, "body_sha256": "0" * 64})
    (directory / "ref.txt").write_text("changed", encoding="utf-8")
    with pytest.raises(ValueError, match="skill_stale"):
        prepare_bundle(request)
    with pytest.raises(ValueError):
        claim_lease(bundle["lease_id"], "other", "run", [str(workspace)], [])
    binding = bridge._dispatch("prepare", {"chat_id": "chat", "operation_id": "run", "workspace_roots": [str(workspace)],
                                            "toolkit_ids": [], "skill_lease_id": bundle["lease_id"]})
    assert [tool["name"] for tool in binding["tools"]] == ["skill_resource_read"]
    (directory / "ref.txt").write_text("frozen", encoding="utf-8")
    with pytest.raises(ValueError, match="skill_operation_unknown"):
        prepare_bundle(request)
    import app as pupu_app
    monkeypatch.setenv("PUPU_OPENBOX_OFFLINE", "1")
    monkeypatch.setenv("PUPU_OPENBOX_SKILL_PREPARE_QA", "1")
    app = pupu_app.create_app(); app.config["UNCHAIN_AUTH_TOKEN"] = "probe-token"
    with app.test_client() as client:
        response = client.post("/api/openbox/skills/prepare/v2", headers={"x-unchain-auth": "probe-token"}, json=request)
        assert response.status_code == 409 and response.json["error"]["code"] == "skill_operation_unknown"
    with pytest.raises(ValueError):
        claim_lease(bundle["lease_id"], "chat", "run", [str(workspace)], [])
    base = {"binding_id": binding["binding_id"], "operation_id": "run", "call_id": "call"}
    bridge._dispatch("call", {**base, "name": "skill_resource_read", "arguments": {"path": "ref.txt"}})
    for _ in range(100):
        result = bridge._dispatch("poll", base)
        if result["state"] not in ("running", "waiting"):
            break
        time.sleep(.01)
    assert result["state"] == "completed"
    assert "ZnJvemVu" in str(result["result"])
    missing = {**base, "call_id": "missing"}
    bridge._dispatch("call", {**missing, "name": "skill_resource_read", "arguments": {"path": "../secret"}})
    for _ in range(100):
        rejected = bridge._dispatch("poll", missing)
        if rejected["state"] not in ("running", "waiting"):
            break
        time.sleep(.01)
    assert "resource_unavailable" in str(rejected.get("result"))
    bridge._dispatch("close", {"binding_id": binding["binding_id"], "operation_id": "run"})


def test_script_requires_exact_frozen_identity_and_approval(tmp_path, monkeypatch):
    import sys
    import time
    import openbox_skill_resources as resources
    import openbox_skill_script_supervisor as supervisor
    import route_openbox_features as features
    import route_openbox_tools as bridge

    data = b"print('hello')"
    digest = hashlib.sha256(data).hexdigest()
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setenv("PUPU_OPENBOX_SKILL_SCRIPTS_QA", "1")
    monkeypatch.setattr(features, "_script_worker_ready", lambda: True)
    executions = []
    def simulate(*args):
        executions.append(args)
        return {"status": "failed", "reason": "dependency_unavailable"} if args[-1] == ["failed"] else {"status": "unknown", "reason": "timeout"}
    monkeypatch.setattr(supervisor, "run_script", simulate)
    lease_id = "a" * 48
    resources._LEASES[lease_id] = {"chat_id": "chat", "operation_id": "run", "workspace_roots": [str(tmp_path)],
        "toolkit_ids": [], "content": {"scripts/demo.py": data}, "digest": "sha256:" + "b" * 64,
        "scripts": {"scripts/demo.py": {"id": "scripts/demo.py", "sha256": digest}},
        "script_workspace_root": str(tmp_path), "expires": time.monotonic() + 60}
    result = bridge._dispatch("prepare", {"chat_id": "chat", "operation_id": "run", "workspace_roots": [str(tmp_path)],
                                           "toolkit_ids": [], "skill_lease_id": lease_id})
    base = {"binding_id": result["binding_id"], "operation_id": "run", "call_id": "call"}
    args = {"script_id": "scripts/demo.py", "script_sha256": digest, "argv": ["arg"]}
    with pytest.raises(ValueError):
        bridge._dispatch("call", {**base, "name": "skill_script_run", "arguments": {**args, "script_sha256": "0" * 64}})
    bridge._dispatch("call", {**base, "name": "skill_script_run", "arguments": args})
    for _ in range(100):
        pending = bridge._dispatch("poll", base)
        if pending["state"] == "waiting":
            break
        time.sleep(.01)
    assert pending["state"] == "waiting" and not executions
    bridge._dispatch("respond", {**base, "interaction_id": pending["interaction"]["id"], "approved": False})
    for _ in range(100):
        done = bridge._dispatch("poll", base)
        if done["state"] not in ("running", "waiting"):
            break
        time.sleep(.01)
    assert done["state"] == "completed" and not executions
    failed = {**base, "call_id": "failed"}
    bridge._dispatch("call", {**failed, "name": "skill_script_run", "arguments": {**args, "argv": ["failed"]}})
    for _ in range(100):
        pending = bridge._dispatch("poll", failed)
        if pending["state"] == "waiting":
            break
        time.sleep(.01)
    bridge._dispatch("respond", {**failed, "interaction_id": pending["interaction"]["id"], "approved": True})
    for _ in range(100):
        done = bridge._dispatch("poll", failed)
        if done["state"] not in ("running", "waiting"):
            break
        time.sleep(.01)
    assert done["state"] == "failed" and len(executions) == 1
    second = {**base, "call_id": "second"}
    bridge._dispatch("call", {**second, "name": "skill_script_run", "arguments": args})
    for _ in range(100):
        pending = bridge._dispatch("poll", second)
        if pending["state"] == "waiting":
            break
        time.sleep(.01)
    bridge._dispatch("respond", {**second, "interaction_id": pending["interaction"]["id"], "approved": True})
    for _ in range(100):
        done = bridge._dispatch("poll", second)
        if done["state"] not in ("running", "waiting"):
            break
        time.sleep(.01)
    assert len(executions) == 2 and done["state"] == "unknown" and "unknown" in str(done["result"])
    with pytest.raises(ValueError, match="operation_fenced"):
        bridge._dispatch("call", {**base, "call_id": "third", "name": "skill_script_run", "arguments": args})
    bridge._dispatch("close", {"binding_id": result["binding_id"], "operation_id": "run"})

"""Offline history contract against the actual imported Unchain journal."""
import importlib
from pathlib import Path

import pytest
from flask import Flask

import unchain_adapter  # Applies the production sidecar's runtime selection.
import route_openbox_history  # noqa: F401
import route_openbox_attachments  # noqa: F401
import route_openbox_features  # noqa: F401
import route_openbox_tools  # noqa: F401
import route_memory_v2  # noqa: F401
import route_skills  # noqa: F401
from route_blueprint import api_blueprint
from context_memory_v2_capability import resolve_context_memory_v2_capability


def test_typed_question_payload_is_closed_and_bounded():
    from route_openbox_history import _valid_question_payload

    question = {"schema": "openbox.question.v1", "id": "a" * 32, "revision": "b" * 32,
                "session_id": "session", "tool_call_id": None, "message": "Pick",
                "fields": [{"key": "choice", "kind": "single", "title": "Choice",
                            "description": "", "required": True,
                            "options": [{"value": "one", "label": "One", "description": ""}],
                            "custom_for": None}]}
    assert _valid_question_payload("openbox.question", {"question": question})
    response = {"question_id": "a" * 32, "revision": "b" * 32,
                "response": {"action": "accept", "answers": {"choice": "one"}}}
    assert _valid_question_payload("openbox.question.response", response)
    assert not _valid_question_payload("openbox.question", {"question": {**question, "secret": True}})
    assert not _valid_question_payload("openbox.question", {"question": {**question, "message": "x" * 4097}})
    assert not _valid_question_payload("openbox.question.response", {**response, "response": {"action": "cancel", "answers": {"choice": "one"}}})
    assert not _valid_question_payload("openbox.question.response", {**response, "response": {"action": "accept", "answers": {"choice": {"arbitrary": True}}}})


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("UNCHAIN_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("PUPU_OPENBOX_OFFLINE", "1")
    app = Flask(__name__)
    app.config["UNCHAIN_AUTH_TOKEN"] = "test-token"
    app.register_blueprint(api_blueprint)
    return app.test_client()


@pytest.mark.parametrize("method", ["get", "post"])
@pytest.mark.parametrize("kind,status,code,message", [
    ("validation", 400, "invalid_history_event", "Invalid history event"),
    ("conflict", 409, "history_conflict", "History event conflicts with stored state"),
])
def test_history_errors_do_not_echo_storage_details(
    client, monkeypatch, expected_openbox_runtime, method, kind, status, code, message
):
    from unchain.journal.ports import JournalConflictError

    error_type = ValueError if kind == "validation" else JournalConflictError

    def unavailable_repository(_chat_id):
        raise error_type("private-history-detail-do-not-return")

    monkeypatch.setattr(route_openbox_history, "_repository", unavailable_repository)
    options = {"headers": {"x-unchain-auth": "test-token"}}
    if method == "post":
        options["json"] = {
            "schema": "openbox.history.append.v1", "event_id": "error-event",
            "operation_id": "error-run", "event_type": "user.message",
            "attempt_id": "error-run", "payload": {"text": "hello"},
        }
    response = getattr(client, method)("/api/openbox/history/v1/error-chat", **options)
    assert response.status_code == status
    assert response.json == {"error": {"code": code, "message": message}}
    assert "private-history-detail" not in response.get_data(as_text=True)


def test_journal_roundtrip_conflict_isolation_and_runtime(client):
    import unchain
    protocol = importlib.import_module("unchain.runtime.runtime_protocol")
    journal = importlib.import_module("unchain.persistence.sqlite_v2")
    verdict = resolve_context_memory_v2_capability(requested_mode="active")
    assert verdict.ready
    print("CONSUMER_ORIGINS", Path(unchain.__file__).resolve(),
          Path(protocol.__file__).resolve(), Path(journal.__file__).resolve(),
          verdict.runtime_protocol_manifest["manifest_digest"])
    headers = {"x-unchain-auth": "test-token"}
    url = "/api/openbox/history/v1/chat-1"
    event = {"schema": "openbox.history.append.v1", "event_id": "e1",
             "operation_id": "run1", "event_type": "user.message",
             "attempt_id": "run1", "payload": {"text": "hello", "raw": {"x": 1}}}
    assert client.get(url).status_code == 401
    first = client.post(url, json=event, headers=headers)
    assert first.status_code == 200, first.json
    assert first.json["event"]["store_seq"] == 1
    assert first.json["duplicate"] is False
    assert client.post(url, json=event, headers=headers).json["duplicate"] is True
    assert client.post(url, json={**event, "payload": {"text": "changed"}}, headers=headers).status_code == 409
    second = {**event, "event_id": "e2", "operation_id": "run1", "event_type": "tool.approval", "payload": {"decision": "deny"}}
    assert client.post(url, json=second, headers=headers).json["event"]["store_seq"] == 2
    extra = []
    for number, kind in enumerate(("openbox.tool.result", "assistant.message", "host.started"), 3):
        item = {**event, "event_id": f"e{number}", "event_type": kind,
                "payload": {"number": number}}
        result = client.post(url, json=item, headers=headers)
        assert result.status_code == 200, result.json
        assert result.json["event"]["store_seq"] == number
        assert result.json["event"]["attempt"]["attempt_id"] == "run1"
        extra.append(item)
    page = client.get(url, headers=headers).json
    assert [item["payload"] for item in page["events"]] == [item["payload"] for item in [event, second, *extra]]
    assert client.get("/api/openbox/history/v1/chat-2", headers=headers).json["events"] == []
    assert client.post(url, json={**event, "extra": True}, headers=headers).status_code == 400
    assert client.post(url, json={**event, "schema": "other"}, headers=headers).status_code == 400
    assert client.post(url, json={**event, "event_type": "tool.result"}, headers=headers).status_code == 400
    assert client.post(url, json={**event, "attempt_id": "other"}, headers=headers).status_code == 400
    assert client.get("/api/openbox/history/v1/%20bad", headers=headers).status_code == 400


def test_question_events_roundtrip_and_reject_unknown_fields(client):
    headers = {"x-unchain-auth": "test-token"}
    url = "/api/openbox/history/v1/question-chat"
    question = {"schema": "openbox.question.v1", "id": "a" * 32, "revision": "b" * 32,
                "session_id": "session", "tool_call_id": None, "message": "Name?",
                "fields": [{"key": "name", "kind": "text", "title": "Name", "description": "",
                            "required": True, "options": [], "custom_for": None}]}
    event = {"schema": "openbox.history.append.v1", "event_id": "q1", "operation_id": "run1",
             "attempt_id": "run1", "event_type": "openbox.question", "payload": {"question": question}}
    assert client.post(url, headers=headers, json=event).status_code == 200
    assert client.post(url, headers=headers, json={**event, "event_id": "q2", "payload": {"question": {**question, "secret": True}}}).status_code == 400
    response = {**event, "event_id": "answer1", "event_type": "openbox.question.response",
                "payload": {"question_id": "a" * 32, "revision": "b" * 32,
                            "response": {"action": "accept", "answers": {"name": "Pat"}}}}
    assert client.post(url, headers=headers, json=response).status_code == 200
    assert [item["payload"] for item in client.get(url, headers=headers).json["events"]] == [event["payload"], response["payload"]]


def test_attachment_history_is_metadata_only(client, tmp_path):
    import base64
    import hashlib
    headers = {"x-unchain-auth": "test-token"}
    url = "/api/openbox/history/v1/media-chat"
    content = b"inert fixture"
    attachment = {"id": "asset1", "name": "photo.png", "mime_type": "image/png", "size": len(content), "sha256": hashlib.sha256(content).hexdigest()}
    upload = {"schema": "openbox.attachment.put.v1", "chat_id": "media-chat", "operation_id": "run1",
              **attachment, "content_base64": base64.b64encode(content).decode()}
    put_url = "/api/openbox/attachments/v1/put"
    stored = client.post(put_url, headers=headers, json=upload)
    assert stored.status_code == 200, stored.json
    assert client.post(put_url, headers=headers, json=upload).json == stored.json
    assert client.post(put_url, headers=headers, json={**upload, "name": "changed.png"}).status_code == 409
    attachment["artifact_ref"] = stored.json["artifact_ref"]
    read = {"schema": "openbox.attachment.read.v1", "chat_id": "media-chat", "operation_id": "run1", **attachment}
    read_url = "/api/openbox/attachments/v1/read"
    assert client.post(read_url, headers=headers, json=read).json["content_base64"] == upload["content_base64"]
    assert client.post(read_url, headers=headers, json={**read, "chat_id": "other"}).status_code == 400
    assert client.post(read_url, headers=headers, json={**read, "operation_id": "other"}).status_code == 400
    event = {"schema": "openbox.history.append.v1", "event_id": "e1", "operation_id": "run1", "attempt_id": "run1",
             "event_type": "user.message", "payload": {"text": "image", "attachments": [attachment]}}
    assert client.post(url, headers=headers, json=event).status_code == 200
    assert client.get(url, headers=headers).json["events"][0]["payload"] == event["payload"]
    for bad in ({**attachment, "bytes": "secret"}, {**attachment, "sha256": "A" * 64}, {**attachment, "size": True}):
        assert client.post(url, headers=headers, json={**event, "event_id": "bad", "payload": {"attachments": [bad]}}).status_code == 400
    from openbox_media_lifecycle import _unit_directory
    object_path = _unit_directory("media-chat", "run1", "attachment", "asset1") / "objects" / attachment["sha256"]
    object_path.write_bytes(b"corrupt")
    assert client.post(read_url, headers=headers, json=read).status_code == 503


def test_pdf_page_lineage_requires_frozen_source_and_derivative(client):
    import base64
    headers = {"x-unchain-auth": "test-token"}
    def put(identifier, name, mime, content):
        import hashlib
        body = {"schema": "openbox.attachment.put.v1", "chat_id": "pdf-chat", "operation_id": "run",
                "id": identifier, "name": name, "mime_type": mime, "size": len(content),
                "sha256": hashlib.sha256(content).hexdigest(), "content_base64": base64.b64encode(content).decode()}
        result = client.post("/api/openbox/attachments/v1/put", headers=headers, json=body)
        assert result.status_code == 200, result.json
        return {key: result.json[key] for key in ("id", "name", "mime_type", "size", "sha256", "artifact_ref")}
    import hashlib, json
    source = put("pdf", "file.pdf", "application/pdf", b"pdf fixture")
    page_bytes = b"inert page"
    page_sha = hashlib.sha256(page_bytes).hexdigest()
    key = json.dumps([source["id"], 1, page_sha], ensure_ascii=False, separators=(",", ":"))
    derived = "derived-" + hashlib.sha256(key.encode()).hexdigest()
    page = put(derived, derived + ".png", "image/png", page_bytes)
    part = {"attachment_id": source["id"], "source_sha256": source["sha256"], "page_number": 1,
            **{key: page[key] for key in ("sha256", "mime_type", "size", "artifact_ref")}}
    event = {"schema": "openbox.history.append.v1", "event_id": "pdf1", "operation_id": "run", "attempt_id": "run",
             "event_type": "user.message", "payload": {"attachments": [source], "media_parts": [part]}}
    url = "/api/openbox/history/v1/pdf-chat"
    assert client.post(url, headers=headers, json=event).status_code == 200
    assert client.post(url, headers=headers, json={**event, "event_id": "bad", "payload": {"attachments": [source], "media_parts": [{**part, "page_number": 2}]}}).status_code == 400


def test_media_lifecycle_expiry_deletion_and_other_chat_isolation(client):
    import base64, hashlib, json, time
    from openbox_media_lifecycle import _run_directory, _unit_directory, delete_openbox_chat, media_lock, prune_pending_locked
    headers = {"x-unchain-auth": "test-token"}
    content = b"same contents"
    def upload(chat, run):
        body = {"schema": "openbox.attachment.put.v1", "chat_id": chat, "operation_id": run,
                "id": "item", "name": "item.txt", "mime_type": "text/plain", "size": len(content),
                "sha256": hashlib.sha256(content).hexdigest(), "content_base64": base64.b64encode(content).decode()}
        result = client.post("/api/openbox/attachments/v1/put", headers=headers, json=body)
        assert result.status_code == 200, result.json
        item = {key: result.json[key] for key in ("id", "name", "mime_type", "size", "sha256", "artifact_ref")}
        return item
    first = upload("chat-a", "run-a")
    second = upload("chat-b", "run-b")
    upload("chat-c", "pending")
    # A second unreferenced upload in an otherwise committed run is separate.
    orphan_body = {"schema": "openbox.attachment.put.v1", "chat_id": "chat-a", "operation_id": "run-a",
                   "id": "orphan", "name": "orphan.txt", "mime_type": "text/plain", "size": len(content),
                   "sha256": hashlib.sha256(content).hexdigest(), "content_base64": base64.b64encode(content).decode()}
    assert client.post("/api/openbox/attachments/v1/put", headers=headers, json=orphan_body).status_code == 200
    for chat, run, item in (("chat-a", "run-a", first), ("chat-b", "run-b", second)):
        event = {"schema": "openbox.history.append.v1", "event_id": "e1", "operation_id": run, "attempt_id": run,
                 "event_type": "user.message", "payload": {"attachments": [item]}}
        result = client.post("/api/openbox/history/v1/" + chat, headers=headers, json=event)
        assert result.status_code == 200, result.json
    for chat, run, item_id in (("chat-a", "run-a", "item"), ("chat-b", "run-b", "item"), ("chat-c", "pending", "item"), ("chat-a", "run-a", "orphan")):
        marker = _unit_directory(chat, run, "attachment", item_id) / "owner.json"
        owner = json.loads(marker.read_text()); owner["created_at"] = time.time() - 7200
        marker.write_text(json.dumps(owner))
    with media_lock():
        prune_pending_locked()
    assert not _run_directory("chat-c", "pending").exists()
    assert not _unit_directory("chat-a", "run-a", "attachment", "orphan").exists()
    assert _run_directory("chat-a", "run-a").exists() and _run_directory("chat-b", "run-b").exists()
    delete_openbox_chat("chat-a", "delete-a")
    assert not _run_directory("chat-a", "run-a").exists()
    assert _run_directory("chat-b", "run-b").exists()
    read = {"schema": "openbox.attachment.read.v1", "chat_id": "chat-b", "operation_id": "run-b", **second}
    assert client.post("/api/openbox/attachments/v1/read", headers=headers, json=read).status_code == 200
    assert client.get("/api/openbox/history/v1/chat-a", headers=headers).status_code == 503
    with pytest.raises(RuntimeError):
        from openbox_media_lifecycle import media_repository
        with media_lock():
            media_repository("chat-a", "run-new", "item", create=True)


def test_media_pending_quota_counts_existing_bytes(client, monkeypatch):
    import base64, hashlib
    import openbox_media_lifecycle as lifecycle
    data = b"bytes"
    monkeypatch.setattr(lifecycle, "_PENDING_BYTES", 1024 * 1024 + len(data) - 1)
    body = {"schema": "openbox.attachment.put.v1", "chat_id": "quota", "operation_id": "run",
            "id": "item", "name": "a.txt", "mime_type": "text/plain", "size": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "content_base64": base64.b64encode(data).decode()}
    assert client.post("/api/openbox/attachments/v1/put", headers={"x-unchain-auth": "test-token"}, json=body).status_code == 503
    assert not lifecycle._run_directory("quota", "run").exists()


def test_media_lock_is_cross_process(client):
    import fcntl, os, subprocess, sys
    from openbox_media_lifecycle import _root
    code = ("from openbox_media_lifecycle import media_lock\n"
            "with media_lock():\n print('locked',flush=True)\n input()\n")
    env = dict(os.environ, PYTHONPATH=str(Path(__file__).resolve().parents[1]))
    child = subprocess.Popen([sys.executable, "-c", code], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             text=True, env=env)
    try:
        assert child.stdout.readline().strip() == "locked"
        fd = os.open(_root() / "media-lifecycle.lock", os.O_RDWR)
        try:
            with pytest.raises(BlockingIOError):
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        finally:
            os.close(fd)
    finally:
        child.stdin.write("\n"); child.stdin.flush()
        assert child.wait(timeout=5) == 0


def test_media_read_and_deletion_serialize_across_threads(client, monkeypatch):
    import base64, hashlib, threading
    import route_openbox_attachments as route
    from openbox_media_lifecycle import delete_openbox_chat
    data = b"owned bytes"
    headers = {"x-unchain-auth": "test-token"}
    upload = {"schema": "openbox.attachment.put.v1", "chat_id": "race", "operation_id": "run", "id": "item",
              "name": "a.txt", "mime_type": "text/plain", "size": len(data), "sha256": hashlib.sha256(data).hexdigest(),
              "content_base64": base64.b64encode(data).decode()}
    stored = client.post("/api/openbox/attachments/v1/put", headers=headers, json=upload).json
    item = {key: stored[key] for key in ("id", "name", "mime_type", "size", "sha256", "artifact_ref")}
    event = {"schema": "openbox.history.append.v1", "event_id": "e", "operation_id": "run", "attempt_id": "run",
             "event_type": "user.message", "payload": {"attachments": [item]}}
    assert client.post("/api/openbox/history/v1/race", headers=headers, json=event).status_code == 200
    entered, release, deleted = threading.Event(), threading.Event(), threading.Event()
    original = route.media_repository
    def held(*args, **kwargs):
        repo = original(*args, **kwargs)
        class Proxy:
            def read_full_verified(self, **fields):
                entered.set()
                assert release.wait(5)
                return repo.read_full_verified(**fields)
        return Proxy()
    monkeypatch.setattr(route, "media_repository", held)
    results = []
    def reader():
        with client.application.test_client() as other:
            results.append(other.post("/api/openbox/attachments/v1/read", headers=headers,
                json={"schema": "openbox.attachment.read.v1", "chat_id": "race", "operation_id": "run", **item}).status_code)
    def deleter():
        delete_openbox_chat("race", "delete-race")
        deleted.set()
    first = threading.Thread(target=reader); first.start()
    assert entered.wait(5)
    second = threading.Thread(target=deleter); second.start()
    assert not deleted.wait(.1)
    release.set(); first.join(5); second.join(5)
    assert results == [200] and deleted.is_set()


def test_media_cleanup_recovers_after_tombstone_and_interrupted_delete(client, monkeypatch):
    import base64, hashlib
    import openbox_media_lifecycle as lifecycle
    data = b"bytes"
    upload = {"schema": "openbox.attachment.put.v1", "chat_id": "recovery", "operation_id": "run", "id": "item",
              "name": "a.txt", "mime_type": "text/plain", "size": len(data), "sha256": hashlib.sha256(data).hexdigest(),
              "content_base64": base64.b64encode(data).decode()}
    headers = {"x-unchain-auth": "test-token"}
    assert client.post("/api/openbox/attachments/v1/put", headers=headers, json=upload).status_code == 200
    path = lifecycle._unit_directory("recovery", "run", "attachment", "item")
    real_remove = lifecycle.shutil.rmtree
    monkeypatch.setattr(lifecycle.shutil, "rmtree", lambda *args, **kwargs: (_ for _ in ()).throw(OSError("interrupted")))
    with pytest.raises(OSError):
        lifecycle.delete_openbox_chat("recovery", "delete")
    assert lifecycle._is_deleted("recovery") and path.exists()
    monkeypatch.setattr(lifecycle.shutil, "rmtree", real_remove)
    with lifecycle.media_lock():
        lifecycle.prune_pending_locked()
    assert not path.exists()
    assert client.post("/api/openbox/attachments/v1/put", headers=headers, json=upload).status_code == 503


def test_skill_bundle_journal_ref_persists_body_and_resources(client, tmp_path, monkeypatch):
    import json, time
    from openbox_media_lifecycle import _unit_directory, media_lock, prune_pending_locked
    import openbox_skill_resources as skill_resources
    from openbox_skill_resources import abort_unclaimed_skill, prepare_bundle, preview_skill, verify_persisted_bundle
    from skills_inventory import build_skills_config
    from unchain.skills import SkillRegistry
    from unchain.tools import Toolkit
    workspace = tmp_path / "workspace"
    skill = workspace / ".agents" / "skills" / "demo"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text("---\nname: demo\ndescription: example\n---\nRead the reference.\n")
    (skill / "reference.txt").write_text("durable resource")
    registry = SkillRegistry(build_skills_config(workspace_root=str(workspace), include_user_dirs=False), runtime_toolkit=Toolkit())
    inventory = registry.list(); loaded = registry.get("demo")
    identity = {"source": loaded.summary.source, "source_id": loaded.summary.source_id, "name": "demo"}
    request = {"schema": "openbox.skill.prepare.v2", "identity": identity, "inventory_revision": inventory.revision,
               "skill_revision": loaded.revision, "chat_id": "skill-chat", "operation_id": "run",
               "workspace_roots": [str(workspace)], "skill_workspace_root": str(workspace), "include_user_dirs": False, "toolkit_ids": []}
    preview = {key: value for key, value in request.items() if key not in ("skill_revision", "chat_id", "operation_id")}
    preview["schema"] = "openbox.skill.preview.v2"
    request["bundle_digest"] = preview_skill(preview)["bundle_digest"]
    with media_lock():
        bundle = prepare_bundle(request)
        abort_bundle = prepare_bundle({**request, "operation_id": "abort-run"})
        aborted = abort_unclaimed_skill({"schema": "openbox.skill.abort.v2", "chat_id": "skill-chat", "operation_id": "abort-run",
                                         "bundle_digest": abort_bundle["bundle_digest"], "lease_id": abort_bundle["lease_id"]})
        assert aborted["state"] == "aborted"
        prune_pending_locked()
        assert not _unit_directory("skill-chat", "abort-run", "skill", "skill").exists()
        lost = prepare_bundle({**request, "operation_id": "lost-ack"})
        marker = _unit_directory("skill-chat", "lost-ack", "skill", "skill") / "owner.json"
        owner = json.loads(marker.read_text()); owner["created_at"] = time.time() - 7200; marker.write_text(json.dumps(owner))
        skill_resources._LEASES.pop(lost["lease_id"])
        pending_count, _ = prune_pending_locked()
        assert marker.exists() and pending_count >= 1
        with pytest.raises(ValueError, match="skill_operation_unknown"):
            prepare_bundle({**request, "operation_id": "lost-ack"})
    projection = {key: bundle[key] for key in ("identity", "inventory_revision", "skill_revision", "body_sha256", "resources", "scripts", "bundle_digest", "artifact_ref")}
    event = {"schema": "openbox.history.append.v1", "event_id": "start", "operation_id": "run", "attempt_id": "run",
             "event_type": "host.started", "payload": {"skill_bundle": projection}}
    headers = {"x-unchain-auth": "test-token"}
    assert client.post("/api/openbox/history/v1/skill-chat", headers=headers, json=event).status_code == 200
    bad = {**event, "event_id": "bad", "payload": {"skill_bundle": {**projection, "bundle_digest": "sha256:" + "0" * 64}}}
    assert client.post("/api/openbox/history/v1/skill-chat", headers=headers, json=bad).status_code == 400
    marker = _unit_directory("skill-chat", "run", "skill", "skill") / "owner.json"
    owner = json.loads(marker.read_text()); owner["created_at"] = time.time() - 7200; marker.write_text(json.dumps(owner))
    (skill / "reference.txt").unlink()
    with media_lock():
        prune_pending_locked()
        verify_persisted_bundle("skill-chat", "run", projection)
    assert marker.exists()


def test_incompatible_runtime_fails_closed(client, monkeypatch):
    import context_memory_v2_capability

    class Incompatible:
        ready = False

    monkeypatch.setattr(context_memory_v2_capability, "resolve_context_memory_v2_capability",
                        lambda **kwargs: Incompatible())
    headers = {"x-unchain-auth": "test-token"}
    url = "/api/openbox/history/v1/chat-1"
    assert client.get(url, headers=headers).status_code == 503
    event = {"schema": "openbox.history.append.v1", "event_id": "e1",
             "operation_id": "run1", "event_type": "user.message",
             "attempt_id": "run1", "payload": {"text": "hello"}}
    assert client.post(url, json=event, headers=headers).status_code == 503


def test_offline_mode_must_be_explicit(client, monkeypatch):
    monkeypatch.delenv("PUPU_OPENBOX_OFFLINE")
    headers = {"x-unchain-auth": "test-token"}
    assert client.get("/api/openbox/history/v1/chat-1", headers=headers).status_code == 503


def test_runtime_provenance_is_authenticated_and_offline_only(client, monkeypatch):
    import os
    import unchain
    from unchain.persistence import sqlite_v2
    from unchain.runtime import runtime_protocol

    url = "/api/openbox/runtime-provenance/v1"
    headers = {"x-unchain-auth": "test-token"}
    assert client.get(url).status_code == 401
    result = client.get(url, headers=headers)
    assert result.status_code == 200
    assert result.json == {
        "schema": "openbox.runtime-provenance.v1", "pid": os.getpid(),
        "unchain_file": unchain.__file__, "runtime_protocol_file": runtime_protocol.__file__,
        "sqlite_v2_file": sqlite_v2.__file__,
        "manifest_digest": runtime_protocol.runtime_protocol_manifest()["manifest_digest"],
    }
    monkeypatch.delenv("PUPU_OPENBOX_OFFLINE")
    assert client.get(url, headers=headers).status_code == 503


def test_closed_wrapper_features_gate_and_provenance(client, monkeypatch):
    headers = {"x-unchain-auth": "test-token"}
    url = "/api/openbox/features/v1"
    assert client.get(url).status_code == 401
    monkeypatch.setenv("PUPU_OPENBOX_SKILL_PREPARE_QA", "1")
    response = client.get(url, headers=headers)
    assert response.status_code == 200
    assert response.json == {"schema": "openbox.features.v1", "question_history": 1, "media_artifacts": 1,
                             "skill_bundle": 2, "skill_scripts": None, "tool_execution": None, "vault_execution": None}
    monkeypatch.delenv("PUPU_OPENBOX_OFFLINE")
    response = client.get(url, headers=headers)
    assert response.json["question_history"] is None and response.json["media_artifacts"] is None
    provenance = client.get("/api/openbox/features/provenance/v1", headers=headers)
    assert provenance.status_code == 200
    assert set(provenance.json) == {"schema", "pid", "runtime_manifest_digest", "unchain_file", "runtime_protocol_file",
                                    "history_file", "attachments_file", "media_lifecycle_file", "memory_route_file", "tools_file", "skills_file", "skill_resources_file",
                                    "skill_supervisor_file", "skill_worker_file"}


def test_effect_markers_require_optin_and_actual_vault_client(client, monkeypatch):
    import vault_sink_client
    import sys
    monkeypatch.setattr(sys, 'platform', 'darwin')
    headers = {'x-unchain-auth': 'test-token'}
    monkeypatch.setenv('PUPU_OPENBOX_TOOLS_BRIDGE_QA', '1')
    monkeypatch.setenv('PUPU_OPENBOX_EFFECTS_QA', '1')
    monkeypatch.delenv('PUPU_OPENBOX_VAULT_QA', raising=False)
    value = client.get('/api/openbox/features/v1', headers=headers).json
    assert value['tool_execution'] == 2 and value['vault_execution'] is None
    monkeypatch.setenv('PUPU_OPENBOX_VAULT_QA', '1')
    monkeypatch.setattr(vault_sink_client, 'get_process_vault_sink_client', lambda: None)
    assert client.get('/api/openbox/features/v1', headers=headers).json['vault_execution'] is None
    monkeypatch.setattr(vault_sink_client, 'get_process_vault_sink_client', lambda: object())
    assert client.get('/api/openbox/features/v1', headers=headers).json['vault_execution'] == 1
    monkeypatch.setattr(sys, 'platform', 'linux')
    assert client.get('/api/openbox/features/v1', headers=headers).json['vault_execution'] is None
    monkeypatch.setattr(sys, 'platform', 'darwin')
    monkeypatch.delenv('PUPU_OPENBOX_EFFECTS_QA')
    value = client.get('/api/openbox/features/v1', headers=headers).json
    assert value['tool_execution'] is None and value['vault_execution'] is None


def test_vault_history_requires_issued_exact_bound_projection(client):
    import copy
    from openbox_vault_projection import project_vault_arguments, issue_vault_projection
    from test_vault_sink_runtime import marker
    from vault_sink_runtime import classify_vault_tool_call
    args = {'action': 'run', 'command': 'true', 'nested': {'enabled': True}, 'secret_env': {'TOKEN': marker()}}
    classification = classify_vault_tool_call(tool_name='shell', arguments=args, tool_obj=None)
    projection = issue_vault_projection(project_vault_arguments(args, classification), chat_id='chat-proof', operation_id='run-proof', call_id='call-proof', tool_name='shell', interaction_id='interaction-proof')
    payload = {'call_id': 'call-proof', 'tool': 'shell', 'approval_id': 'interaction-proof', 'vault_arguments': projection}
    event = {'schema': 'openbox.history.append.v1', 'event_id': 'event-proof', 'operation_id': 'run-proof', 'event_type': 'openbox.tool.call', 'attempt_id': 'run-proof', 'payload': payload}
    headers = {'x-unchain-auth': 'test-token'}
    url = '/api/openbox/history/v1/chat-proof'
    assert client.post(url, json=event, headers=headers).status_code == 200
    for mutation in ('marker', 'boolean', 'interaction', 'call', 'unknown'):
        value = copy.deepcopy(event)
        value['event_id'] = 'bad-' + mutation
        if mutation == 'marker': value['payload']['vault_arguments']['references'][0]['marker'] = 'plaintext'
        if mutation == 'boolean': value['payload']['vault_arguments']['public_arguments']['nested']['enabled'] = 1
        if mutation == 'interaction': value['payload']['approval_id'] = 'other'
        if mutation == 'call': value['payload']['call_id'] = 'other'
        if mutation == 'unknown': value['payload']['vault_arguments']['extra'] = True
        assert client.post(url, json=value, headers=headers).status_code == 400
    approval = {**event, 'event_id': 'approval', 'event_type': 'tool.approval', 'payload': {'id': 'interaction-proof', 'call_id': 'call-proof', 'tool': 'shell', 'vault_arguments': projection}}
    assert client.post(url, json=approval, headers=headers).status_code == 200
    page = client.get(url, headers=headers).json
    assert len(page['events']) == 2
    unavailable = {**event, 'event_id': 'unknown', 'payload': {'call_id': 'other', 'tool': 'shell', 'vault_arguments': {'schema': 'openbox.vault-call-unavailable.v1'}}}
    assert client.post(url, json=unavailable, headers=headers).status_code == 200
    unavailable_approval = {**unavailable, 'event_id': 'unknown-approval', 'event_type': 'tool.approval', 'payload': {'id': 'fake', **unavailable['payload']}}
    assert client.post(url, json=unavailable_approval, headers=headers).status_code == 400


def test_real_vault_interaction_projection_is_history_admitted(client, tmp_path, monkeypatch):
    import time
    import openbox_effect_bridge as bridge
    import vault_sink_client
    from test_openbox_vault_runtime import _Client
    from test_vault_sink_runtime import marker
    broker = _Client()
    monkeypatch.setattr(vault_sink_client, 'get_process_vault_sink_client', lambda: broker)
    prepared = bridge.prepare({'chat_id': 'real-chat', 'operation_id': 'real-run', 'engine': 'codex', 'toolkit_ids': ['CoreToolkit'], 'workspace_roots': [str(tmp_path)], 'effect_policy': {'version': 1, 'shell': True, 'mcp': False, 'vault': True}})
    identity = {'binding_id': prepared['binding_id'], 'operation_id': 'real-run', 'call_id': 'call'}
    operation = {key: identity[key] for key in ('binding_id', 'operation_id')}
    try:
        bridge.dispatch('call', {**identity, 'name': 'shell', 'arguments': {'action': 'run', 'command': 'true', 'secret_env': {'TOKEN': marker()}}})
        for _ in range(400):
            pending = bridge.dispatch('poll', identity)
            if pending['state'] in ('waiting', 'unknown'): break
            time.sleep(.01)
        assert pending['state'] == 'waiting'
        interaction = pending['interaction']
        event = {'schema': 'openbox.history.append.v1', 'event_id': 'call-event', 'event_type': 'openbox.tool.call', 'attempt_id': 'real-run', 'operation_id': 'real-run', 'payload': {'call_id': 'call', 'tool': 'shell', 'approval_id': interaction['id'], 'vault_arguments': interaction['arguments_projection']}}
        response = client.post('/api/openbox/history/v1/real-chat', headers={'x-unchain-auth': 'test-token'}, json=event)
        assert response.status_code == 200, response.json
        assert response.json['event']['payload']['vault_arguments']['references'][0]['marker'] == marker()
    finally:
        bridge.dispatch('cancel', operation)
        bridge.dispatch('close', operation)

"""Offline history contract against the actual imported Unchain journal."""
import importlib
from pathlib import Path

import pytest
from flask import Flask

import unchain_adapter  # Applies the production sidecar's runtime selection.
import route_openbox_history  # noqa: F401
from route_blueprint import api_blueprint
from context_memory_v2_capability import resolve_context_memory_v2_capability


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("UNCHAIN_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("PUPU_OPENBOX_OFFLINE", "1")
    app = Flask(__name__)
    app.config["UNCHAIN_AUTH_TOKEN"] = "test-token"
    app.register_blueprint(api_blueprint)
    return app.test_client()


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

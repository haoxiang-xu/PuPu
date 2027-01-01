"""Isolated offline OpenBox history backed by Unchain's durable journal."""
from __future__ import annotations

import hashlib
import json
import os
import re
from pathlib import Path
from cli_product_admission import product_cli_enabled

from flask import jsonify, request

from route_auth import _is_authorized, _json_error
from route_blueprint import api_blueprint
from openbox_media_lifecycle import assert_not_deleted, media_repository, serialized_media

_IDENTIFIER = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$")
_FIELDS = {"schema", "event_id", "operation_id", "event_type", "attempt_id", "payload"}
_EVENT_TYPES = {
    "user.message", "host.started", "tool.approval", "tool.decision", "openbox.tool.call",
    "openbox.tool.result", "assistant.message", "openbox.run.failed",
    "openbox.question", "openbox.question.response",
    "openbox.skill.prepared", "openbox.skill.aborted",
}


def _repository(chat_id):
    from context_memory_v2_capability import resolve_context_memory_v2_capability

    if not resolve_context_memory_v2_capability(requested_mode="active").ready:
        raise RuntimeError("Incompatible Unchain runtime manifest")
    assert_not_deleted(chat_id)
    from unchain.persistence.sqlite_v2 import SQLiteContextV2Store

    root = os.environ.get("UNCHAIN_DATA_DIR", "").strip()
    if not root:
        raise RuntimeError("UNCHAIN_DATA_DIR is not configured")
    path = Path(root).expanduser().resolve() / "openbox-offline-history-v1"
    return SQLiteContextV2Store(
        database_path=path / "journal.sqlite3", object_directory=path / "objects"
    ).bind_execution(chat_id)


def _valid_id(value):
    return isinstance(value, str) and bool(_IDENTIFIER.fullmatch(value))


def _valid_attachments(payload, *, require_ref=False, chat_id=None, operation_id=None):
    if "attachments" not in payload:
        return True
    attachments = payload["attachments"]
    if type(attachments) is not list or len(attachments) > 16:
        return False
    try:
        ids = set()
        for item in attachments:
            expected = {"id", "name", "mime_type", "size", "sha256"} | ({"artifact_ref"} if require_ref else set())
            if type(item) is not dict or set(item) != expected:
                return False
            if any(type(item[key]) is not str or not item[key] or len(item[key].encode("utf-8")) > maximum
                   for key, maximum in (("id", 160), ("name", 255), ("mime_type", 128))):
                return False
            if item["id"] in ids:
                return False
            ids.add(item["id"])
            if (type(item["size"]) is not int or not 1 <= item["size"] <= 8 * 1024 * 1024
                    or type(item["sha256"]) is not str or not re.fullmatch(r"[0-9a-f]{64}", item["sha256"])):
                return False
            if require_ref:
                from unchain.journal.models import ArtifactRef
                ref = ArtifactRef.from_dict(item["artifact_ref"])
                canonical = lambda obj: json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
                key = "oba-" + hashlib.sha256(canonical([chat_id, operation_id, item["id"]]).encode()).hexdigest()
                expected_id = "artifact-" + hashlib.sha256(canonical({"execution_id": chat_id, "logical_kind": "artifact", "logical_key": key}).encode()).hexdigest()
                preview = json.dumps({"operation_id": operation_id, "id": item["id"], "name": item["name"]},
                                     ensure_ascii=True, sort_keys=True, separators=(",", ":"))
                if (ref.to_dict() != item["artifact_ref"] or ref.ref.kind != "artifact" or ref.ref.resource_id != expected_id
                        or ref.ref.revision != 1 or ref.ref.fragment or ref.media_type != item["mime_type"]
                        or ref.byte_length != item["size"] or ref.sha256 != item["sha256"] or ref.preview != preview):
                    return False
        return True
    except (TypeError, ValueError, KeyError, UnicodeError):
        return False


def _valid_media_parts(payload, *, chat_id, operation_id):
    if "media_parts" not in payload:
        return True
    parts = payload["media_parts"]
    attachments = payload.get("attachments")
    if type(parts) is not list or len(parts) > 16 or type(attachments) is not list:
        return False
    sources = {item["id"]: item for item in attachments}
    if len(sources) != len(attachments):
        return False
    seen = set()
    for part in parts:
        if type(part) is not dict or set(part) != {"attachment_id", "source_sha256", "page_number", "sha256", "mime_type", "size", "artifact_ref"}:
            return False
        if type(part["attachment_id"]) is not str:
            return False
        source = sources.get(part["attachment_id"])
        page = part["page_number"]
        if (source is None or source["mime_type"] != "application/pdf" or source["sha256"] != part["source_sha256"]
                or type(page) is not int or not 1 <= page <= 10000 or (part["attachment_id"], page) in seen
                or part["mime_type"] != "image/png"):
            return False
        seen.add((part["attachment_id"], page))
        try:
            identity = json.dumps([part["attachment_id"], page, part["sha256"]], ensure_ascii=False, separators=(",", ":"))
            derived = "derived-" + hashlib.sha256(identity.encode("utf-8")).hexdigest()
            metadata = {"id": derived, "name": derived + ".png", "mime_type": part["mime_type"],
                        "size": part["size"], "sha256": part["sha256"], "artifact_ref": part["artifact_ref"]}
            if not _valid_attachments({"attachments": [metadata]}, require_ref=True, chat_id=chat_id, operation_id=operation_id):
                return False
        except (TypeError, ValueError, UnicodeError):
            return False
    return True


def _valid_question_payload(event_type, payload):
    """Validate the nonsecret v1 projection; legacy event payloads remain unchanged."""
    def string(value, limit=4096, *, nonempty=False):
        return type(value) is str and (bool(value) or not nonempty) and len(value.encode("utf-8")) <= limit

    def closed(value, keys):
        return type(value) is dict and set(value) == set(keys)

    try:
        if event_type not in ("openbox.question", "openbox.question.response"):
            return True
        if len(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) > 65536:
            return False
        if event_type == "openbox.question":
            if not closed(payload, ("question",)):
                return False
            q = payload["question"]
            if not closed(q, ("schema", "id", "revision", "session_id", "tool_call_id", "message", "fields")):
                return False
            if (q["schema"] != "openbox.question.v1"
                    or not all(type(q[k]) is str and re.fullmatch(r"[0-9a-f]{32}", q[k]) for k in ("id", "revision"))
                    or not string(q["session_id"], nonempty=True)
                    or not (q["tool_call_id"] is None or string(q["tool_call_id"], nonempty=True))
                    or not string(q["message"]) or type(q["fields"]) is not list or not 1 <= len(q["fields"]) <= 32):
                return False
            keys = set()
            for field in q["fields"]:
                if not closed(field, ("key", "kind", "title", "description", "required", "options", "custom_for")):
                    return False
                if (not string(field["key"], 128, nonempty=True) or field["key"] in keys
                        or field["kind"] not in ("single", "multi", "text")
                        or not string(field["title"]) or not string(field["description"])
                        or type(field["required"]) is not bool
                        or not (field["custom_for"] is None or string(field["custom_for"], 128, nonempty=True))
                        or type(field["options"]) is not list or len(field["options"]) > 30):
                    return False
                keys.add(field["key"])
                values = set()
                for option in field["options"]:
                    if (not closed(option, ("value", "label", "description"))
                            or not string(option["value"], nonempty=True) or option["value"] in values
                            or not string(option["label"]) or not string(option["description"])):
                        return False
                    values.add(option["value"])
            return all(field["custom_for"] is None or field["custom_for"] in keys for field in q["fields"])
        if event_type == "openbox.question.response":
            if (not closed(payload, ("question_id", "revision", "response"))
                    or not all(type(payload[k]) is str and re.fullmatch(r"[0-9a-f]{32}", payload[k]) for k in ("question_id", "revision"))):
                return False
            response = payload["response"]
            if (not closed(response, ("action", "answers")) or response["action"] not in ("accept", "decline", "cancel")
                    or type(response["answers"]) is not dict or len(response["answers"]) > 32):
                return False
            if response["action"] != "accept" and response["answers"]:
                return False
            return all(string(key, 128, nonempty=True) and (string(value) or
                       (type(value) is list and len(value) <= 30 and all(string(item) for item in value)))
                       for key, value in response["answers"].items())
        return True
    except (TypeError, ValueError, UnicodeError):
        return False


@api_blueprint.route("/api/openbox/runtime-provenance/v1", methods=["GET"])
def openbox_offline_runtime_provenance():
    if not _is_authorized():
        return _json_error("unauthorized", "Unauthorized", 401)
    if os.environ.get("PUPU_OPENBOX_OFFLINE") != "1" and not product_cli_enabled():
        return _json_error("openbox_offline_disabled", "Offline history is disabled", 503)
    import unchain
    from unchain.persistence import sqlite_v2
    from unchain.runtime import runtime_protocol

    return jsonify({
        "schema": "openbox.runtime-provenance.v1",
        "pid": os.getpid(),
        "unchain_file": unchain.__file__,
        "runtime_protocol_file": runtime_protocol.__file__,
        "sqlite_v2_file": sqlite_v2.__file__,
        "manifest_digest": runtime_protocol.runtime_protocol_manifest()["manifest_digest"],
    })


@api_blueprint.route("/api/openbox/history/v1/<chat_id>", methods=["GET", "POST"])
@serialized_media
def openbox_offline_history(chat_id):
    if not _is_authorized():
        return _json_error("unauthorized", "Unauthorized", 401)
    if os.environ.get("PUPU_OPENBOX_OFFLINE") != "1" and not product_cli_enabled():
        return _json_error("openbox_offline_disabled", "Offline history is disabled", 503)
    if not _valid_id(chat_id):
        return _json_error("invalid_chat_id", "Invalid chat identifier", 400)
    conflict_error = ()
    try:
        from unchain.journal.ports import JournalConflictError
        conflict_error = JournalConflictError
        if request.method == "GET":
            snapshot = _repository(chat_id).capture_snapshot()
            return jsonify({"schema": "openbox.history.page.v1", "chat_id": chat_id,
                            "events": [event.to_dict() for event in snapshot.events]})
        data = request.get_json(silent=True)
        if (type(data) is not dict or set(data) != _FIELDS
                or data.get("schema") != "openbox.history.append.v1"
                or any(not _valid_id(data.get(key)) for key in
                       ("event_id", "operation_id", "event_type", "attempt_id"))
                or data.get("event_type") not in _EVENT_TYPES
                or data.get("event_type") in ("openbox.skill.prepared", "openbox.skill.aborted")
                or data.get("operation_id") != data.get("attempt_id")
                or type(data.get("payload")) is not dict
                or (data.get("event_type") == "user.message" and not _valid_attachments(
                    data["payload"], require_ref=True, chat_id=chat_id, operation_id=data.get("operation_id")))
                or (data.get("event_type") == "user.message" and not _valid_media_parts(
                    data["payload"], chat_id=chat_id, operation_id=data.get("operation_id")))
                or not _valid_question_payload(data.get("event_type"), data.get("payload"))
                or ("run_id" in data["payload"] and data["payload"]["run_id"] != data["attempt_id"])):
            return _json_error("invalid_history_event", "Invalid history event", 400)
        payload = data['payload']
        if 'vault_arguments' in payload:
            event_type = data['event_type']
            projection = payload['vault_arguments']
            unavailable = projection == {'schema': 'openbox.vault-call-unavailable.v1'}
            required = ({'call_id', 'tool', 'vault_arguments'} if event_type == 'openbox.tool.call' and unavailable
                        else {'call_id', 'tool', 'approval_id', 'vault_arguments'} if event_type == 'openbox.tool.call'
                        else {'id', 'tool', 'call_id', 'vault_arguments'} if event_type == 'tool.approval' and not unavailable else None)
            if required is None or set(payload) != required:
                raise ValueError('vault_projection_invalid')
            if not unavailable:
                if (type(projection) is not dict or set(projection) != {'schema', 'public_arguments', 'object_orders', 'references', 'proof_id'}
                        or projection.get('schema') != 'openbox.vault-call.v1'):
                    raise ValueError('vault_projection_invalid')
                from openbox_vault_projection import validate_issued_vault_projection
                validate_issued_vault_projection(projection, chat_id=chat_id, operation_id=data['operation_id'],
                    call_id=payload['call_id'], tool_name=payload['tool'],
                    interaction_id=payload['approval_id'] if event_type == 'openbox.tool.call' else payload['id'])
        from unchain.journal.models import AttemptRef, GenerationRef
        from unchain.journal.runtime import SemanticEventDraft

        if data["event_type"] == "user.message" and data["payload"].get("attachments"):
            from unchain.journal.models import ArtifactRef
            for attachment in data["payload"]["attachments"]:
                repository = media_repository(chat_id, data["operation_id"], attachment["id"], create=False)
                repository.read_full_verified(artifact=ArtifactRef.from_dict(attachment["artifact_ref"]))
            for part in data["payload"].get("media_parts", []):
                identity = json.dumps([part["attachment_id"], part["page_number"], part["sha256"]], ensure_ascii=False, separators=(",", ":"))
                derived = "derived-" + hashlib.sha256(identity.encode()).hexdigest()
                repository = media_repository(chat_id, data["operation_id"], derived, create=False)
                repository.read_full_verified(artifact=ArtifactRef.from_dict(part["artifact_ref"]))
        if data["event_type"] == "host.started" and "skill_bundle" in data["payload"]:
            from openbox_skill_resources import verify_persisted_bundle
            verify_persisted_bundle(chat_id, data["operation_id"], data["payload"]["skill_bundle"])
            previous = [event for event in _repository(chat_id).capture_snapshot().events
                        if event.attempt.attempt_id == data["operation_id"]]
            if (any(event.event_type == "openbox.skill.aborted" for event in previous)
                    or not any(event.event_type == "openbox.skill.prepared" and
                               event.to_dict()["payload"].get("skill_bundle") == data["payload"]["skill_bundle"] for event in previous)):
                raise ValueError("skill_not_prepared")

        draft = SemanticEventDraft(
            event_id=data["event_id"], event_type=data["event_type"],
            attempt=AttemptRef(GenerationRef(chat_id, "offline-v1"), data["attempt_id"]),
            operation_id="ob-" + hashlib.sha256(json.dumps(
                [data["operation_id"], data["event_id"]], ensure_ascii=False,
                separators=(",", ":"),
            ).encode("utf-8")).hexdigest(), payload=data["payload"],
        )
        return jsonify(_repository(chat_id).append(request=draft.to_append_request()).to_dict())
    except (TypeError, ValueError):
        return _json_error("invalid_history_event", "Invalid history event", 400)
    except Exception as exc:
        if isinstance(exc, conflict_error):
            return _json_error("history_conflict", "History event conflicts with stored state", 409)
        return _json_error("history_unavailable", "History storage unavailable", 503)

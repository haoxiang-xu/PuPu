"""Isolated offline OpenBox history backed by Unchain's durable journal."""
from __future__ import annotations

import hashlib
import json
import os
import re
from pathlib import Path

from flask import jsonify, request

from route_auth import _is_authorized, _json_error
from route_blueprint import api_blueprint

_IDENTIFIER = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$")
_FIELDS = {"schema", "event_id", "operation_id", "event_type", "attempt_id", "payload"}
_EVENT_TYPES = {
    "user.message", "host.started", "tool.approval", "tool.decision", "openbox.tool.call",
    "openbox.tool.result", "assistant.message", "openbox.run.failed",
}


def _repository(chat_id):
    from context_memory_v2_capability import resolve_context_memory_v2_capability

    if not resolve_context_memory_v2_capability(requested_mode="active").ready:
        raise RuntimeError("Incompatible Unchain runtime manifest")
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


@api_blueprint.route("/api/openbox/runtime-provenance/v1", methods=["GET"])
def openbox_offline_runtime_provenance():
    if not _is_authorized():
        return _json_error("unauthorized", "Unauthorized", 401)
    if os.environ.get("PUPU_OPENBOX_OFFLINE") != "1":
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
def openbox_offline_history(chat_id):
    if not _is_authorized():
        return _json_error("unauthorized", "Unauthorized", 401)
    if os.environ.get("PUPU_OPENBOX_OFFLINE") != "1":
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
                or data.get("operation_id") != data.get("attempt_id")
                or type(data.get("payload")) is not dict
                or ("run_id" in data["payload"] and data["payload"]["run_id"] != data["attempt_id"])):
            return _json_error("invalid_history_event", "Invalid history event", 400)
        from unchain.journal.models import AttemptRef, GenerationRef
        from unchain.journal.runtime import SemanticEventDraft

        draft = SemanticEventDraft(
            event_id=data["event_id"], event_type=data["event_type"],
            attempt=AttemptRef(GenerationRef(chat_id, "offline-v1"), data["attempt_id"]),
            operation_id="ob-" + hashlib.sha256(json.dumps(
                [data["operation_id"], data["event_id"]], ensure_ascii=False,
                separators=(",", ":"),
            ).encode("utf-8")).hexdigest(), payload=data["payload"],
        )
        return jsonify(_repository(chat_id).append(request=draft.to_append_request()).to_dict())
    except (TypeError, ValueError) as exc:
        return _json_error("invalid_history_event", str(exc), 400)
    except Exception as exc:
        if isinstance(exc, conflict_error):
            return _json_error("history_conflict", str(exc), 409)
        return _json_error("history_unavailable", "History storage unavailable", 503)

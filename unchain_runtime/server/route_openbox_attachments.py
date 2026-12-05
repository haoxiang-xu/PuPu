"""Authenticated, execution-scoped storage of original OpenBox attachments."""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import os
import re

from flask import jsonify, request
from route_auth import _is_authorized, _json_error
from route_blueprint import api_blueprint
from route_openbox_history import _valid_attachments, _valid_id
from openbox_media_lifecycle import admit_upload_locked, media_repository, serialized_media

_METADATA = {"id", "name", "mime_type", "size", "sha256"}


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _metadata(data):
    item = {key: data[key] for key in _METADATA}
    if not _valid_attachments({"attachments": [item]}) or "/" not in item["mime_type"]:
        raise ValueError("invalid_attachment")
    return item


def _operation_key(chat_id, operation_id, attachment_id):
    encoded = _canonical([chat_id, operation_id, attachment_id]).encode("utf-8")
    return "oba-" + hashlib.sha256(encoded).hexdigest()


def _preview(operation_id, metadata):
    return json.dumps({"operation_id": operation_id, "id": metadata["id"], "name": metadata["name"]},
                      ensure_ascii=True, sort_keys=True, separators=(",", ":"))


@api_blueprint.post("/api/openbox/attachments/v1/<action>")
@serialized_media
def openbox_attachment(action):
    if not _is_authorized():
        return _json_error("unauthorized", "Unauthorized", 401)
    if os.environ.get("PUPU_OPENBOX_OFFLINE") != "1":
        return _json_error("attachment_unavailable", "Attachment storage unavailable", 503)
    if action not in ("put", "read"):
        return _json_error("invalid_attachment", "Invalid attachment request", 400)
    limit = 12 * 1024 * 1024 if action == "put" else 16 * 1024
    if request.content_length is None or request.content_length > limit:
        return _json_error("invalid_attachment", "Invalid attachment request", 400)
    try:
        data = request.get_json(silent=True)
        extra = {"content_base64"} if action == "put" else {"artifact_ref"}
        expected = _METADATA | {"schema", "chat_id", "operation_id"} | extra
        if (type(data) is not dict or set(data) != expected or data["schema"] != f"openbox.attachment.{action}.v1"
                or not _valid_id(data["chat_id"]) or not _valid_id(data["operation_id"])):
            raise ValueError("invalid_attachment")
        metadata = _metadata(data)
        key = _operation_key(data["chat_id"], data["operation_id"], metadata["id"])
        preview = _preview(data["operation_id"], metadata)
        from unchain.journal.models import ArtifactRef, OperationRef
        if action == "put":
            if type(data["content_base64"]) is not str or len(data["content_base64"]) > 11184812:
                raise ValueError("invalid_attachment")
            content = base64.b64decode(data["content_base64"], validate=True)
            if len(content) != metadata["size"] or hashlib.sha256(content).hexdigest() != metadata["sha256"]:
                raise ValueError("invalid_attachment")
            admit_upload_locked(data["chat_id"], data["operation_id"], metadata["id"], len(content))
            repo = media_repository(data["chat_id"], data["operation_id"], metadata["id"], create=True)
            payload_sha = hashlib.sha256(_canonical(metadata).encode("utf-8")).hexdigest()
            artifact = repo.put(content=content, media_type=metadata["mime_type"],
                                operation=OperationRef(key, payload_sha), preview=preview)
        else:
            artifact = ArtifactRef.from_dict(data["artifact_ref"])
            if artifact.to_dict() != data["artifact_ref"]:
                raise ValueError("invalid_attachment")
            expected_id = "artifact-" + hashlib.sha256(_canonical({"execution_id": data["chat_id"],
                          "logical_kind": "artifact", "logical_key": key}).encode("utf-8")).hexdigest()
            if (artifact.ref.resource_id != expected_id or artifact.ref.revision != 1 or artifact.ref.fragment
                    or artifact.media_type != metadata["mime_type"] or artifact.byte_length != metadata["size"]
                    or artifact.sha256 != metadata["sha256"] or artifact.preview != preview):
                raise ValueError("invalid_attachment")
            repo = media_repository(data["chat_id"], data["operation_id"], metadata["id"], create=False)
            content = repo.read_full_verified(artifact=artifact)
        result = {"schema": "openbox.attachment.stored.v1" if action == "put" else "openbox.attachment.read-result.v1",
                  "artifact_ref": artifact.to_dict(), **metadata}
        if action == "read":
            result["content_base64"] = base64.b64encode(content).decode("ascii")
        return jsonify(result)
    except (TypeError, ValueError, KeyError, UnicodeError, binascii.Error):
        return _json_error("invalid_attachment", "Invalid attachment request", 400)
    except Exception as exc:
        from unchain.context.ports import ContextConflictError
        if isinstance(exc, ContextConflictError):
            return _json_error("attachment_conflict", "Attachment identity conflicts", 409)
        return _json_error("attachment_unavailable", "Attachment storage unavailable", 503)

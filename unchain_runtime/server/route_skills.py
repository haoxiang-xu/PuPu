"""Skill inventory route (ticket #291, BC-005).

`GET /skills/inventory?workspace_root=<path>&include_user_dirs=<bool>&toolkits=<id,id>` returns
the backend-authoritative `pupu.skill_inventory.v1` projection the renderer
uses for its command menu; the same resolver backs the per-send stale check
in `route_chat` (`options.skill_inventory_revision`).
"""
from __future__ import annotations

from flask import Response, jsonify, request

from route_blueprint import api_blueprint
from skills_inventory import inventory_payload, resolve_skill_inventory
from openbox_media_lifecycle import serialized_media


def _root():
    import routes as routes_module

    return routes_module


def _parse_bool(raw: str | None, default: bool) -> bool | None:
    if raw is None or raw == "":
        return default
    lowered = raw.strip().lower()
    if lowered in {"true", "1", "yes", "on"}:
        return True
    if lowered in {"false", "0", "no", "off"}:
        return False
    return None


def resolve_inventory_for_request(
    *,
    workspace_root: str | None,
    include_user_dirs: bool,
    selected_toolkit_ids: list[str] | tuple[str, ...] = (),
):
    """Resolve the effective inventory for a workspace + toolkit selection."""

    resolved_root: str | None = None
    if workspace_root:
        roots = _root()._resolve_workspace_roots([workspace_root])
        resolved_root = roots[0] if roots else None
    return resolve_skill_inventory(
        workspace_root=resolved_root,
        include_user_dirs=include_user_dirs,
        selected_toolkit_ids=tuple(selected_toolkit_ids),
    )


@api_blueprint.get("/skills/inventory")
def skill_inventory_route() -> Response:
    root = _root()
    if not root._is_authorized():
        return root._json_error("unauthorized", "Invalid auth token", 401)

    workspace_root = str(request.args.get("workspace_root") or "").strip() or None
    include_user_dirs = _parse_bool(request.args.get("include_user_dirs"), True)
    if include_user_dirs is None:
        return root._json_error(
            "invalid_request", "include_user_dirs must be a boolean", 400
        )
    raw_toolkits = str(request.args.get("toolkits") or "")
    selected_toolkit_ids = [item.strip() for item in raw_toolkits.split(",") if item.strip()]
    inventory = resolve_inventory_for_request(
        workspace_root=workspace_root,
        include_user_dirs=include_user_dirs,
        selected_toolkit_ids=selected_toolkit_ids,
    )
    return jsonify(inventory_payload(inventory))


@api_blueprint.post("/api/openbox/skills/prepare/v1")
def openbox_prepare_skill_snapshot() -> Response:
    """Prepare one exact installed instruction-only skill for internal QA."""
    import copy
    import hashlib
    import hmac
    import os
    import re
    from flask import current_app

    root = _root()
    expected = current_app.config.get("UNCHAIN_AUTH_TOKEN")
    provided = request.headers.get("x-unchain-auth", "")
    if (not isinstance(expected, str) or not expected.strip() or not provided.strip()
            or not hmac.compare_digest(provided.strip().encode("utf-8"), expected.encode("utf-8"))):
        return root._json_error("unauthorized", "Invalid auth token", 401)
    if os.environ.get("PUPU_OPENBOX_SKILL_PREPARE_QA") != "1":
        return root._json_error("skill_prepare_disabled", "Skill preparation is disabled", 503)
    payload = request.get_json(silent=True)
    if type(payload) is not dict or set(payload) != {"schema", "identity", "inventory_revision", "skill_revision"} or payload.get("schema") != "openbox.skill.prepare.v1":
        return root._json_error("invalid_request", "Invalid skill preparation request", 400)
    identity = payload.get("identity")
    if (type(identity) is not dict or set(identity) != {"source", "source_id", "name"}
            or identity.get("source") != "skillpack"
            or any(type(identity.get(key)) is not str or not identity[key] or len(identity[key]) > 200 for key in ("source_id", "name"))
            or not identity["source_id"].startswith("skillpack.")):
        return root._json_error("invalid_identity", "Only an exact installed skillpack identity is supported", 400)
    if any(type(payload.get(key)) is not str or not re.fullmatch(r"sha256:[0-9a-f]{64}", payload[key]) for key in ("inventory_revision", "skill_revision")):
        return root._json_error("invalid_revision", "Exact revisions are required", 400)
    try:
        from context_memory_v2_capability import resolve_context_memory_v2_capability
        if not resolve_context_memory_v2_capability(requested_mode="active").ready:
            return root._json_error("runtime_incompatible", "Incompatible Unchain runtime", 503)
        import skills_inventory
        from skeleton_step_catalogs import _reader_plan
        from unchain.skills import SkillRegistry
        from unchain.skeleton.tool_runtime import SkeletonSkillRuntime
        from unchain.tools import Toolkit
        # Freeze the only mutable input; both inventory and exact reader use it.
        packs = copy.deepcopy(skills_inventory.list_installed_skill_packs())
        descriptors = tuple(skills_inventory.pack_skill_descriptors(packs))
        config = skills_inventory.build_skills_config(workspace_root=None, include_user_dirs=False, extra_skills=descriptors)
        registry = SkillRegistry(config, runtime_toolkit=Toolkit())
        inventory = registry.list()
        if inventory.revision != payload["inventory_revision"]:
            return root._json_error("inventory_stale", "Skill inventory changed", 409)
        summary = next((item for item in inventory.skills if item.source == identity["source"] and item.source_id == identity["source_id"] and item.name == identity["name"]), None)
        if summary is None or not summary.user_invocable:
            return root._json_error("skill_unavailable", "Skill is unavailable", 404)
        loaded = SkeletonSkillRuntime(_reader_plan(identity), registry)._read(identity)
        if loaded.revision != payload["skill_revision"]:
            return root._json_error("skill_stale", "Skill revision changed", 409)
        if not loaded.summary.user_invocable or loaded.tools:
            return root._json_error("skill_forbidden", "Skill is not instruction-only", 403)
        if type(loaded.body) is not str or not loaded.body.strip():
            return root._json_error("invalid_skill_body", "Skill body is empty", 400)
        encoded = loaded.body.encode("utf-8", errors="strict")
        if len(encoded) > 65536:
            return root._json_error("invalid_skill_body", "Skill body is too large", 400)
        return jsonify({"schema": "openbox.skill.snapshot.v1", "identity": dict(identity),
                        "inventory_revision": inventory.revision, "skill_revision": loaded.revision,
                        "body": loaded.body, "body_sha256": hashlib.sha256(encoded).hexdigest()})
    except Exception:
        return root._json_error("skill_unavailable", "Skill could not be prepared", 503)


@api_blueprint.post("/api/openbox/skills/prepare/v2")
@serialized_media
def openbox_prepare_skill_bundle() -> Response:
    import hmac
    import os
    from flask import current_app
    root = _root()
    expected = current_app.config.get("UNCHAIN_AUTH_TOKEN")
    provided = request.headers.get("x-unchain-auth", "")
    if (not isinstance(expected, str) or not expected.strip() or not provided.strip()
            or not hmac.compare_digest(provided.strip().encode("utf-8"), expected.encode("utf-8"))):
        return root._json_error("unauthorized", "Invalid auth token", 401)
    if os.environ.get("PUPU_OPENBOX_SKILL_PREPARE_QA") != "1":
        return root._json_error("skill_prepare_disabled", "Skill preparation is disabled", 503)
    try:
        from context_memory_v2_capability import resolve_context_memory_v2_capability
        if not resolve_context_memory_v2_capability(requested_mode="active").ready:
            return root._json_error("runtime_incompatible", "Incompatible Unchain runtime", 503)
        from openbox_skill_resources import prepare_bundle
        return jsonify(prepare_bundle(request.get_json(silent=True)))
    except ValueError as error:
        if str(error) in ("skill_stale", "inventory_stale", "skill_stale_or_forbidden"):
            return root._json_error("skill_stale", "Skill selection changed", 409)
        if str(error) == "skill_operation_unknown":
            return root._json_error("skill_operation_unknown", "Prior operation status is unknown", 409)
        return root._json_error("skill_unavailable", "Skill bundle could not be prepared", 400)
    except (TypeError, KeyError, UnicodeError, OSError):
        return root._json_error("skill_unavailable", "Skill bundle could not be prepared", 400)
    except Exception:
        return root._json_error("skill_unavailable", "Skill bundle could not be prepared", 503)


@api_blueprint.post("/api/openbox/skills/preview/v2")
def openbox_preview_skill_bundle() -> Response:
    import hmac
    import os
    from flask import current_app
    root = _root()
    expected = current_app.config.get("UNCHAIN_AUTH_TOKEN")
    provided = request.headers.get("x-unchain-auth", "")
    if (not isinstance(expected, str) or not expected.strip() or not provided.strip()
            or not hmac.compare_digest(provided.strip().encode("utf-8"), expected.encode("utf-8"))):
        return root._json_error("unauthorized", "Invalid auth token", 401)
    if os.environ.get("PUPU_OPENBOX_SKILL_PREPARE_QA") != "1":
        return root._json_error("skill_prepare_disabled", "Skill preparation is disabled", 503)
    try:
        from context_memory_v2_capability import resolve_context_memory_v2_capability
        if not resolve_context_memory_v2_capability(requested_mode="active").ready:
            return root._json_error("runtime_incompatible", "Incompatible Unchain runtime", 503)
        from openbox_skill_resources import preview_skill
        return jsonify(preview_skill(request.get_json(silent=True)))
    except (TypeError, ValueError, KeyError, UnicodeError, OSError):
        return root._json_error("skill_unavailable", "Skill could not be previewed", 400)
    except Exception:
        return root._json_error("skill_unavailable", "Skill could not be previewed", 503)


@api_blueprint.post("/api/openbox/skills/abort/v2")
@serialized_media
def openbox_abort_unclaimed_skill() -> Response:
    import hmac
    import os
    from flask import current_app
    root = _root()
    expected, provided = current_app.config.get("UNCHAIN_AUTH_TOKEN"), request.headers.get("x-unchain-auth", "")
    if (not isinstance(expected, str) or not expected.strip() or not provided.strip()
            or not hmac.compare_digest(provided.strip().encode("utf-8"), expected.encode("utf-8"))):
        return root._json_error("unauthorized", "Invalid auth token", 401)
    if os.environ.get("PUPU_OPENBOX_SKILL_PREPARE_QA") != "1":
        return root._json_error("skill_prepare_disabled", "Skill preparation is disabled", 503)
    try:
        from openbox_skill_resources import abort_unclaimed_skill
        return jsonify(abort_unclaimed_skill(request.get_json(silent=True)))
    except (TypeError, ValueError, KeyError):
        return root._json_error("skill_unavailable", "Skill cannot be aborted safely", 400)
    except Exception:
        return root._json_error("skill_unavailable", "Skill cannot be aborted safely", 503)

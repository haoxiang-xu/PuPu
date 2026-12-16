"""Bounded immutable snapshots of resources in an admitted Skill directory.

This module does not resolve identities or authorize a directory. Callers must
first obtain its directory from the authoritative SkillRegistry and validate
the directory's ancestry against the selected registry root.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import stat
import threading
import time
from pathlib import Path

_MAX_FILE = 65536
_MAX_TOTAL = 2 * 1024 * 1024
_MAX_FILES = 256
_LEASES = {}
_LOCK = threading.RLock()
_ID = re.compile(r"^[A-Za-z0-9._:-]{1,160}$")
_REVISION = re.compile(r"^sha256:[0-9a-f]{64}$")


def snapshot_directory(directory: Path):
    """Capture regular files without following links; reject uncertain trees."""
    files = {}
    total = 0
    nofollow = getattr(os, "O_NOFOLLOW", None)
    if nofollow is None:
        raise ValueError("resource_snapshot_unavailable")

    def walk(fd, prefix, depth):
        nonlocal total
        if depth > 16:
            raise ValueError("resource_tree_too_deep")
        before = os.fstat(fd)
        for name in sorted(os.listdir(fd)):
            if name in (".", "..") or "/" in name or "\\" in name or len(name.encode("utf-8")) > 255:
                raise ValueError("invalid_resource_path")
            path = prefix + name
            if len(path.encode("utf-8")) > 1024:
                raise ValueError("invalid_resource_path")
            info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            if stat.S_ISDIR(info.st_mode):
                child = os.open(name, os.O_RDONLY | nofollow | os.O_DIRECTORY, dir_fd=fd)
                try:
                    actual = os.fstat(child)
                    if (actual.st_dev, actual.st_ino) != (info.st_dev, info.st_ino):
                        raise ValueError("resource_changed")
                    walk(child, path + "/", depth + 1)
                finally:
                    os.close(child)
            elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                if info.st_size > _MAX_FILE or len(files) >= _MAX_FILES:
                    raise ValueError("resource_limit")
                child = os.open(name, os.O_RDONLY | nofollow | os.O_NONBLOCK, dir_fd=fd)
                try:
                    initial = os.fstat(child)
                    if (not stat.S_ISREG(initial.st_mode) or initial.st_nlink != 1
                            or (initial.st_dev, initial.st_ino) != (info.st_dev, info.st_ino)):
                        raise ValueError("resource_changed")
                    chunks = []
                    remaining = _MAX_FILE + 1
                    while remaining:
                        chunk = os.read(child, remaining)
                        if not chunk:
                            break
                        chunks.append(chunk)
                        remaining -= len(chunk)
                    final = os.fstat(child)
                    data = b"".join(chunks)
                    if (not stat.S_ISREG(final.st_mode) or final.st_nlink != 1
                            or (final.st_dev, final.st_ino) != (initial.st_dev, initial.st_ino)
                            or len(data) > _MAX_FILE or len(data) != initial.st_size
                            or (initial.st_size, initial.st_mtime_ns, initial.st_ctime_ns) !=
                            (final.st_size, final.st_mtime_ns, final.st_ctime_ns)):
                        raise ValueError("resource_changed")
                finally:
                    os.close(child)
                total += len(data)
                if total > _MAX_TOTAL:
                    raise ValueError("resource_limit")
                files[path] = data
            else:
                raise ValueError("resource_not_regular")
        after = os.fstat(fd)
        if (before.st_mtime_ns, before.st_ctime_ns) != (after.st_mtime_ns, after.st_ctime_ns):
            raise ValueError("resource_changed")

    directory = Path(directory)
    if not directory.is_absolute() or ".." in directory.parts:
        raise ValueError("invalid_resource_path")
    root = os.open("/", os.O_RDONLY | nofollow | os.O_DIRECTORY)
    try:
        for part in directory.parts[1:]:
            child = os.open(part, os.O_RDONLY | nofollow | os.O_DIRECTORY, dir_fd=root)
            os.close(root)
            root = child
        walk(root, "", 0)
    finally:
        os.close(root)
    manifest = [{"path": path, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
                for path, data in sorted(files.items())]
    return manifest, files


def _snapshot_bundle(registry, inventory, summary, loaded, identity):
    body = loaded.body.encode("utf-8", errors="strict")
    if len(body) > _MAX_FILE:
        raise ValueError("resource_limit")
    resources, content = [], {}
    if summary.base_dir is not None:
        base = Path(summary.base_dir)
        matching_roots = [r.path for r in registry.roots() if r.source == identity["source"] and base.parent == r.path]
        if len(matching_roots) != 1 or base.is_symlink() or not (base / "SKILL.md").is_file() or (base / "SKILL.md").is_symlink():
            raise ValueError("resource_source_unavailable")
        for component in (base, *base.parents):
            if component.is_symlink():
                raise ValueError("resource_source_unavailable")
        resources, content = snapshot_directory(base)
        from unchain.skills.frontmatter import parse_skill_file
        parsed = parse_skill_file(content["SKILL.md"].decode("utf-8", errors="strict"))
        second_resources, second_content = snapshot_directory(base)
        if (parsed.body != loaded.body or registry.list().revision != inventory.revision
                or second_resources != resources or second_content != content):
            raise ValueError("skill_stale")
    scripts = [{"id": item["path"], "sha256": item["sha256"], "interpreter": "packaged-python-stdlib-subset",
                "max_arguments": 32, "max_argument_bytes": 4096, "timeout_seconds": 30}
               for item in resources if item["path"].startswith("scripts/") and item["path"].endswith(".py")]
    if len(scripts) > 16:
        raise ValueError("script_limit")
    core = {"identity": identity, "inventory_revision": inventory.revision, "skill_revision": loaded.revision,
            "body_sha256": hashlib.sha256(body).hexdigest(), "resources": resources, "scripts": scripts}
    digest = "sha256:" + hashlib.sha256(json.dumps(core, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    return core, content, digest


def prepare_bundle(data):
    """Resolve a registry identity and freeze resources for one operation."""
    import base64
    import copy
    import skills_inventory
    import unchain_adapter as adapter
    from unchain.skills import SkillRegistry
    from unchain.skeleton.tool_runtime import SkeletonSkillRuntime
    from unchain.tools import Toolkit
    from skeleton_step_catalogs import _reader_plan

    fields = {"schema", "identity", "inventory_revision", "skill_revision", "bundle_digest", "chat_id", "operation_id",
              "workspace_roots", "skill_workspace_root", "include_user_dirs", "toolkit_ids"}
    if type(data) is not dict or set(data) != fields or data["schema"] != "openbox.skill.prepare.v2":
        raise ValueError("invalid_shape")
    identity = data["identity"]
    if (type(identity) is not dict or set(identity) != {"source", "source_id", "name"}
            or any(type(identity[k]) is not str or not identity[k] or len(identity[k].encode("utf-8")) > 4096 for k in identity)
            or identity["source"] not in ("skillpack", "project-unchain", "project-agents", "user-unchain", "user-agents")):
        raise ValueError("invalid_identity")
    if any(type(data[k]) is not str or not _REVISION.fullmatch(data[k]) for k in ("inventory_revision", "skill_revision", "bundle_digest")):
        raise ValueError("invalid_revision")
    if any(type(data[k]) is not str or not _ID.fullmatch(data[k]) for k in ("chat_id", "operation_id")):
        raise ValueError("invalid_identity")
    roots, toolkit_ids = data["workspace_roots"], data["toolkit_ids"]
    if (type(roots) is not list or len(roots) > 32 or any(type(x) is not str or not x.startswith("/") for x in roots)
            or type(toolkit_ids) is not list or len(toolkit_ids) > 64 or len(set(toolkit_ids)) != len(toolkit_ids)
            or any(type(x) is not str or not x or len(x) > 160 for x in toolkit_ids)
            or type(data["include_user_dirs"]) is not bool):
        raise ValueError("invalid_scope")
    resolved_roots = adapter._resolve_workspace_roots(roots)
    workspace = data["skill_workspace_root"]
    if workspace is not None and (type(workspace) is not str or workspace not in resolved_roots):
        raise ValueError("invalid_scope")
    packs = copy.deepcopy(skills_inventory.list_installed_skill_packs())
    descriptors = tuple(skills_inventory.pack_skill_descriptors(packs)) + tuple(skills_inventory.embedded_skill_descriptors(toolkit_ids))
    config = skills_inventory.build_skills_config(workspace_root=workspace, include_user_dirs=data["include_user_dirs"], extra_skills=descriptors)
    registry = SkillRegistry(config, runtime_toolkit=Toolkit())
    inventory = registry.list()
    if inventory.revision != data["inventory_revision"]:
        raise ValueError("inventory_stale")
    summary = next((item for item in inventory.skills if item.source == identity["source"] and item.source_id == identity["source_id"] and item.name == identity["name"]), None)
    if summary is None or not summary.user_invocable:
        raise ValueError("skill_unavailable")
    loaded = SkeletonSkillRuntime(_reader_plan(identity), registry)._read(identity)
    if loaded.revision != data["skill_revision"] or loaded.tools or not loaded.body.strip():
        raise ValueError("skill_stale_or_forbidden")
    core, content, digest = _snapshot_bundle(registry, inventory, summary, loaded, identity)
    if digest != data["bundle_digest"]:
        raise ValueError("skill_stale")
    from route_openbox_history import _repository
    previous = [event for event in _repository(data["chat_id"]).capture_snapshot().events
                if event.attempt.attempt_id == data["operation_id"]]
    if any(event.event_type in ("host.started", "openbox.skill.aborted") for event in previous):
        raise ValueError("skill_operation_closed")
    prepared = [event for event in previous if event.event_type == "openbox.skill.prepared"]
    if prepared:
        with _LOCK:
            for existing_id, existing in _LEASES.items():
                if (existing["chat_id"] == data["chat_id"] and existing["operation_id"] == data["operation_id"]
                        and existing["digest"] == digest and existing["expires"] >= time.monotonic()
                        and existing["workspace_roots"] == resolved_roots and existing["toolkit_ids"] == toolkit_ids
                        and existing["script_workspace_root"] == workspace):
                    return {"schema": "openbox.skill.bundle.v2", **core, "body": loaded.body,
                            "bundle_digest": digest, "artifact_ref": existing["projection"]["artifact_ref"], "lease_id": existing_id}
        raise ValueError("skill_operation_unknown")
    from openbox_media_lifecycle import admit_upload_locked, media_repository
    from unchain.journal.models import OperationRef
    persisted = {"schema": "openbox.skill.persisted.v1", **core, "body": loaded.body, "bundle_digest": digest,
                 "content_base64": {path: base64.b64encode(value).decode("ascii") for path, value in sorted(content.items())}}
    persisted_bytes = json.dumps(persisted, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(persisted_bytes) > 4 * 1024 * 1024:
        raise ValueError("resource_limit")
    admit_upload_locked(data["chat_id"], data["operation_id"], "skill", len(persisted_bytes), kind="skill")
    repository = media_repository(data["chat_id"], data["operation_id"], "skill", create=True, kind="skill")
    op_key = "obs-" + hashlib.sha256(json.dumps([data["chat_id"], data["operation_id"], "skill"],
                      ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    preview = json.dumps({"bundle_digest": digest, "operation_id": data["operation_id"]},
                         ensure_ascii=True, sort_keys=True, separators=(",", ":"))
    artifact = repository.put(content=persisted_bytes, media_type="application/vnd.openbox.skill-bundle+json",
                              operation=OperationRef(op_key, hashlib.sha256(persisted_bytes).hexdigest()), preview=preview)
    from unchain.journal.models import AttemptRef, GenerationRef
    from unchain.journal.runtime import SemanticEventDraft
    projection = {**core, "bundle_digest": digest, "artifact_ref": artifact.to_dict()}
    journal_key = hashlib.sha256(json.dumps([data["chat_id"], data["operation_id"], "skill-prepared"],
                                 ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    draft = SemanticEventDraft(event_id="skill-prepared-" + journal_key, event_type="openbox.skill.prepared",
        attempt=AttemptRef(GenerationRef(data["chat_id"], "offline-v1"), data["operation_id"]),
        operation_id="obsp-" + journal_key, payload={"skill_bundle": projection})
    _repository(data["chat_id"]).append(request=draft.to_append_request())
    lease_id = secrets.token_hex(24)
    with _LOCK:
        now = time.monotonic()
        for key in [key for key, entry in _LEASES.items() if entry["expires"] < now]:
            del _LEASES[key]
        if len(_LEASES) >= 128:
            raise ValueError("lease_capacity")
        _LEASES[lease_id] = {"chat_id": data["chat_id"], "operation_id": data["operation_id"],
                             "workspace_roots": resolved_roots, "toolkit_ids": toolkit_ids,
                             "content": content, "scripts": {item["id"]: item for item in core["scripts"]},
                             "script_workspace_root": workspace, "digest": digest, "projection": projection, "expires": now + 300}
    return {"schema": "openbox.skill.bundle.v2", **core, "body": loaded.body,
            "bundle_digest": digest, "artifact_ref": artifact.to_dict(), "lease_id": lease_id}


def claim_lease(lease_id, chat_id, operation_id, workspace_roots, toolkit_ids):
    with _LOCK:
        lease = _LEASES.get(lease_id)
        if (lease is None or lease["expires"] < time.monotonic() or lease["chat_id"] != chat_id
                or lease["operation_id"] != operation_id or lease["workspace_roots"] != workspace_roots
                or lease["toolkit_ids"] != toolkit_ids):
            raise ValueError("skill_lease_unavailable")
        del _LEASES[lease_id]
        return lease


def abort_unclaimed_skill(data):
    """Abort only while the one-use lease is provably not claimed by a run."""
    from route_openbox_history import _repository
    from unchain.journal.models import AttemptRef, GenerationRef
    from unchain.journal.runtime import SemanticEventDraft
    if (type(data) is not dict or set(data) != {"schema", "chat_id", "operation_id", "bundle_digest", "lease_id"}
            or data["schema"] != "openbox.skill.abort.v2" or any(type(data[k]) is not str for k in data)):
        raise ValueError("invalid_abort")
    with _LOCK:
        lease = _LEASES.get(data["lease_id"])
        if (lease is None or lease["chat_id"] != data["chat_id"] or lease["operation_id"] != data["operation_id"]
                or lease["digest"] != data["bundle_digest"]):
            raise ValueError("skill_lease_unavailable")
        events = _repository(data["chat_id"]).capture_snapshot().events
        if any(event.attempt.attempt_id == data["operation_id"] and event.event_type == "host.started" for event in events):
            raise ValueError("skill_already_started")
        key = hashlib.sha256(json.dumps([data["chat_id"], data["operation_id"], "skill-aborted"],
                             ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
        draft = SemanticEventDraft(event_id="skill-aborted-" + key, event_type="openbox.skill.aborted",
            attempt=AttemptRef(GenerationRef(data["chat_id"], "offline-v1"), data["operation_id"]),
            operation_id="obsa-" + key, payload={"bundle_digest": data["bundle_digest"]})
        _repository(data["chat_id"]).append(request=draft.to_append_request())
        del _LEASES[data["lease_id"]]
    return {"schema": "openbox.skill.aborted.v2", "state": "aborted"}


def preview_skill(data):
    """Resolve an existing inventory entry without granting a resource lease."""
    import copy
    import skills_inventory
    import unchain_adapter as adapter
    from unchain.skills import SkillRegistry
    from unchain.skeleton.tool_runtime import SkeletonSkillRuntime
    from unchain.tools import Toolkit
    from skeleton_step_catalogs import _reader_plan
    keys = {"schema", "identity", "inventory_revision", "workspace_roots", "skill_workspace_root", "include_user_dirs", "toolkit_ids"}
    if type(data) is not dict or set(data) != keys or data["schema"] != "openbox.skill.preview.v2":
        raise ValueError("invalid_shape")
    identity = data["identity"]
    if (type(identity) is not dict or set(identity) != {"source", "source_id", "name"}
            or any(type(identity[key]) is not str or not identity[key] or len(identity[key].encode("utf-8")) > 4096 for key in identity)
            or identity["source"] not in ("skillpack", "project-unchain", "project-agents", "user-unchain", "user-agents")
            or type(data["inventory_revision"]) is not str or not _REVISION.fullmatch(data["inventory_revision"])):
        raise ValueError("invalid_identity")
    roots, ids, workspace = data["workspace_roots"], data["toolkit_ids"], data["skill_workspace_root"]
    if (type(roots) is not list or len(roots) > 32 or any(type(root) is not str or not root.startswith("/") for root in roots)
            or type(ids) is not list or len(ids) > 64 or any(type(value) is not str or not value or len(value) > 160 for value in ids)
            or len(set(ids)) != len(ids) or type(data["include_user_dirs"]) is not bool):
        raise ValueError("invalid_scope")
    roots = adapter._resolve_workspace_roots(roots)
    if workspace is not None and (type(workspace) is not str or workspace not in roots):
        raise ValueError("invalid_scope")
    packs = copy.deepcopy(skills_inventory.list_installed_skill_packs())
    descriptors = tuple(skills_inventory.pack_skill_descriptors(packs)) + tuple(skills_inventory.embedded_skill_descriptors(ids))
    config = skills_inventory.build_skills_config(workspace_root=workspace, include_user_dirs=data["include_user_dirs"], extra_skills=descriptors)
    registry = SkillRegistry(config, runtime_toolkit=Toolkit())
    inventory = registry.list()
    if inventory.revision != data["inventory_revision"]:
        raise ValueError("inventory_stale")
    summary = next((item for item in inventory.skills if item.source == identity["source"] and item.source_id == identity["source_id"] and item.name == identity["name"]), None)
    if summary is None or not summary.user_invocable:
        raise ValueError("skill_unavailable")
    loaded = SkeletonSkillRuntime(_reader_plan(identity), registry)._read(identity)
    if loaded.tools or not loaded.body.strip():
        raise ValueError("skill_unavailable")
    _, _, digest = _snapshot_bundle(registry, inventory, summary, loaded, identity)
    return {"schema": "openbox.skill.preview-result.v2", "identity": dict(identity),
            "inventory_revision": inventory.revision, "skill_revision": loaded.revision, "bundle_digest": digest}


def verify_persisted_bundle(chat_id, operation_id, bundle):
    """Verify the journal projection against the exact stored immutable bytes."""
    import base64
    from openbox_media_lifecycle import media_repository
    from unchain.journal.models import ArtifactRef
    keys = {"identity", "inventory_revision", "skill_revision", "body_sha256", "resources", "scripts", "bundle_digest", "artifact_ref"}
    if type(bundle) is not dict or set(bundle) != keys:
        raise ValueError("invalid_skill_bundle")
    artifact = ArtifactRef.from_dict(bundle["artifact_ref"])
    if artifact.to_dict() != bundle["artifact_ref"]:
        raise ValueError("invalid_skill_bundle")
    op_key = "obs-" + hashlib.sha256(json.dumps([chat_id, operation_id, "skill"], ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    encoded_id = json.dumps({"execution_id": chat_id, "logical_kind": "artifact", "logical_key": op_key},
                            ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    preview = json.dumps({"bundle_digest": bundle["bundle_digest"], "operation_id": operation_id},
                         ensure_ascii=True, sort_keys=True, separators=(",", ":"))
    if (artifact.ref.kind != "artifact" or artifact.ref.resource_id != "artifact-" + hashlib.sha256(encoded_id).hexdigest()
            or artifact.ref.revision != 1 or artifact.ref.fragment or artifact.preview != preview
            or artifact.media_type != "application/vnd.openbox.skill-bundle+json" or artifact.byte_length > 4 * 1024 * 1024):
        raise ValueError("invalid_skill_bundle")
    repository = media_repository(chat_id, operation_id, "skill", create=False, kind="skill")
    data = json.loads(repository.read_full_verified(artifact=artifact))
    expected_keys = (keys - {"artifact_ref"}) | {"schema", "body", "content_base64"}
    if type(data) is not dict or set(data) != expected_keys or data["schema"] != "openbox.skill.persisted.v1":
        raise ValueError("invalid_skill_bundle")
    if any(data[key] != bundle[key] for key in keys - {"artifact_ref"}):
        raise ValueError("invalid_skill_bundle")
    if type(data["body"]) is not str or hashlib.sha256(data["body"].encode()).hexdigest() != data["body_sha256"]:
        raise ValueError("invalid_skill_bundle")
    core = {key: data[key] for key in ("identity", "inventory_revision", "skill_revision", "body_sha256", "resources", "scripts")}
    expected_digest = "sha256:" + hashlib.sha256(json.dumps(core, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    if expected_digest != data["bundle_digest"] or type(data["content_base64"]) is not dict or type(data["resources"]) is not list:
        raise ValueError("invalid_skill_bundle")
    paths = set()
    for item in data["resources"]:
        if type(item) is not dict or set(item) != {"path", "size", "sha256"} or type(item["path"]) is not str or item["path"] in paths:
            raise ValueError("invalid_skill_bundle")
        paths.add(item["path"])
        content = base64.b64decode(data["content_base64"][item["path"]], validate=True)
        if len(content) != item["size"] or hashlib.sha256(content).hexdigest() != item["sha256"]:
            raise ValueError("invalid_skill_bundle")
    if paths != set(data["content_base64"]):
        raise ValueError("invalid_skill_bundle")

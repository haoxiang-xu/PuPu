"""Versioned wrapper capabilities and separate same-process provenance."""
from __future__ import annotations

import hashlib
import os
import socket
import sys
import tempfile
import threading
from pathlib import Path

from flask import jsonify
from route_auth import _is_authorized, _json_error
from route_blueprint import api_blueprint

_LOCK = threading.Lock()
_SCRIPT_TEST = None


def _script_worker_ready():
    global _SCRIPT_TEST
    if (sys.platform != "darwin" or not getattr(sys, "frozen", False)
            or os.environ.get("PUPU_OPENBOX_TOOLS_BRIDGE_QA") != "1"
            or os.environ.get("PUPU_OPENBOX_SKILL_SCRIPTS_QA") != "1"):
        return False
    with _LOCK:
        if _SCRIPT_TEST is not None:
            return _SCRIPT_TEST
        try:
            from openbox_skill_script_supervisor import run_script
            with tempfile.TemporaryDirectory(prefix="pupu-skill-capability-") as directory, socket.socket() as listener:
                workspace = str(Path(directory).resolve())
                listener.bind(("127.0.0.1", 0))
                listener.listen()
                port = listener.getsockname()[1]
                script = ("import os,socket\n"
                          "open('write-ok','w').write('ok')\n"
                          "checks=[]\n"
                          "try: open('/etc/passwd').read(); checks.append(False)\n"
                          "except PermissionError: checks.append(True)\n"
                          "try: os.fork(); checks.append(False)\n"
                          "except PermissionError: checks.append(True)\n"
                          f"try: socket.create_connection(('127.0.0.1',{port}),timeout=1); checks.append(False)\n"
                          "except PermissionError: checks.append(True)\n"
                          "print('sandbox-ready' if all(checks) and len(checks)==3 else 'sandbox-failed')\n").encode()
                digest = hashlib.sha256(script).hexdigest()
                lease = {"content": {"scripts/probe.py": script}, "scripts": {"scripts/probe.py": {}},
                         "script_workspace_root": workspace, "workspace_roots": [workspace]}
                result = run_script({"closed": False}, lease, "scripts/probe.py", digest, [])
                _SCRIPT_TEST = (result.get("status") == "completed" and result.get("output") == "sandbox-ready\n"
                                and (Path(workspace) / "write-ok").read_text() == "ok")
        except Exception:
            _SCRIPT_TEST = False
        return _SCRIPT_TEST


@api_blueprint.get("/api/openbox/features/v1")
def openbox_features():
    if not _is_authorized():
        return _json_error("unauthorized", "Unauthorized", 401)
    from context_memory_v2_capability import resolve_context_memory_v2_capability
    ready = resolve_context_memory_v2_capability(requested_mode="active").ready
    from cli_product_admission import product_cli_enabled
    history = ready and (os.environ.get("PUPU_OPENBOX_OFFLINE") == "1" or product_cli_enabled())
    if history:
        try:
            from openbox_media_lifecycle import media_lock, prune_pending_locked
            with media_lock():
                prune_pending_locked()
        except Exception:
            history = False
    skill = history and os.environ.get("PUPU_OPENBOX_SKILL_PREPARE_QA") == "1"
    effects = bool(history and sys.platform == 'darwin'
                   and os.environ.get('PUPU_OPENBOX_TOOLS_BRIDGE_QA') == '1'
                   and os.environ.get('PUPU_OPENBOX_EFFECTS_QA') == '1')
    if effects:
        try:
            import openbox_effect_bridge  # noqa: F401
            import openbox_effect_worker  # noqa: F401
            import openbox_installed_mcp  # noqa: F401
            import openbox_vault_mcp_worker  # noqa: F401
            import mcp  # noqa: F401
            import jsonschema  # noqa: F401
        except ImportError:
            effects = False
    vault = False
    if effects and os.environ.get('PUPU_OPENBOX_VAULT_QA') == '1':
        from vault_sink_client import get_process_vault_sink_client
        vault = get_process_vault_sink_client() is not None
    return jsonify({"schema": "openbox.features.v1", "question_history": 1 if history else None,
                    "media_artifacts": 1 if history else None, "skill_bundle": 2 if skill else None,
                    "skill_scripts": 1 if skill and _script_worker_ready() else None,
                    "tool_execution": 2 if effects else None, "vault_execution": 1 if vault else None})


@api_blueprint.get("/api/openbox/features/provenance/v1")
def openbox_features_provenance():
    if not _is_authorized():
        return _json_error("unauthorized", "Unauthorized", 401)
    import route_openbox_attachments
    import route_openbox_history
    import route_openbox_tools
    import route_memory_v2
    import route_skills
    import openbox_media_lifecycle
    import openbox_skill_resources
    import openbox_skill_script_supervisor
    if sys.platform == "darwin":
        import openbox_skill_script_worker
        worker_file = os.path.realpath(openbox_skill_script_worker.__file__)
    else:
        worker_file = None
    import unchain
    from unchain.runtime import runtime_protocol
    return jsonify({"schema": "openbox.features.provenance.v1", "pid": os.getpid(),
                    "runtime_manifest_digest": runtime_protocol.runtime_protocol_manifest()["manifest_digest"],
                    "unchain_file": os.path.realpath(unchain.__file__),
                    "runtime_protocol_file": os.path.realpath(runtime_protocol.__file__),
                    "history_file": os.path.realpath(route_openbox_history.__file__),
                    "attachments_file": os.path.realpath(route_openbox_attachments.__file__),
                    "media_lifecycle_file": os.path.realpath(openbox_media_lifecycle.__file__),
                    "memory_route_file": os.path.realpath(route_memory_v2.__file__),
                    "tools_file": os.path.realpath(route_openbox_tools.__file__),
                    "skills_file": os.path.realpath(route_skills.__file__),
                    "skill_resources_file": os.path.realpath(openbox_skill_resources.__file__),
                    "skill_supervisor_file": os.path.realpath(openbox_skill_script_supervisor.__file__),
                    "skill_worker_file": worker_file})


@api_blueprint.get('/api/openbox/features/provenance/v2')
def openbox_features_v2_provenance():
    if not _is_authorized():
        return _json_error('unauthorized', 'Unauthorized', 401)
    if os.environ.get('PUPU_OPENBOX_TOOLS_BRIDGE_QA') != '1' or os.environ.get('PUPU_OPENBOX_EFFECTS_QA') != '1':
        return _json_error('unavailable', 'OpenBox effect bridge unavailable', 404)
    import openbox_effect_bridge
    import openbox_effect_policy
    import openbox_effect_supervisor
    import openbox_effect_worker
    import openbox_installed_mcp
    import openbox_mcp_session
    import openbox_vault_mcp_worker
    import openbox_vault_runtime
    import openbox_vault_projection
    import route_openbox_tools
    import unchain
    from unchain.runtime import runtime_protocol
    return jsonify({'schema': 'openbox.features.provenance.v2', 'pid': os.getpid(),
        'unchain_file': os.path.realpath(unchain.__file__),
        'runtime_protocol_file': os.path.realpath(runtime_protocol.__file__),
        'manifest_digest': runtime_protocol.runtime_protocol_manifest()['manifest_digest'],
        'files': {name: os.path.realpath(module.__file__) for name, module in {
            'effect_bridge': openbox_effect_bridge, 'effect_policy': openbox_effect_policy,
            'effect_supervisor': openbox_effect_supervisor, 'effect_worker': openbox_effect_worker,
            'installed_mcp': openbox_installed_mcp, 'mcp_session': openbox_mcp_session,
            'vault_mcp_worker': openbox_vault_mcp_worker, 'vault_runtime': openbox_vault_runtime,
            'vault_projection': openbox_vault_projection,
            'tools_route': route_openbox_tools}.items()}})

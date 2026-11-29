from __future__ import annotations

import copy
import hashlib
import json
import os
import re
import secrets
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Mapping

import mcp_registry
from skill_rows import normalize_skill_rows
from mcp_managed_runtime import (
    McpManagedRuntimeError,
    resolve_managed_stdio_runtime,
)
from mcp_credential_store import McpCredentialStoreError
from mcp_secrets import (
    delete_mcp_secret_values,
    get_mcp_secret_values,
    save_mcp_secret_values,
)
from mcp_oauth import (
    _oauth_commit_lock,
    delete_mcp_oauth_token,
    get_mcp_oauth_status,
    get_valid_mcp_oauth_access_token,
    McpOAuthError,
)
from secret_scrub_registry import register_secret_values


class McpToolkitError(RuntimeError):
    def __init__(self, code: str, message: str, status: int = 400):
        super().__init__(message)
        self.code = code
        self.status = status


MCP_TOOLKITS_FILENAME = "mcp_toolkits.json"

INSTALLABLE_MCP_REGISTRY = mcp_registry.INSTALLABLE_MCP_REGISTRY
_STORE_LOCKS: Dict[str, Any] = {}
_STORE_LOCKS_LOCK = threading.Lock()
_RELEASE_UNAVAILABLE_MESSAGE = "This MCP toolkit is not available in this release"


def _data_dir(explicit: str | Path | None = None) -> Path:
    if explicit is not None:
        return Path(explicit)
    raw = os.environ.get("UNCHAIN_DATA_DIR", "").strip()
    if raw:
        return Path(raw)
    return Path.home() / ".pupu"


def _mcp_runtime_workdir(
    toolkit_id: str,
    data_dir: str | Path | None = None,
) -> str:
    normalized = str(toolkit_id or "").strip()
    safe_label = re.sub(r"[^a-zA-Z0-9_-]+", "-", normalized).strip("-").lower()
    safe_label = (safe_label or "toolkit")[:48]
    digest = hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:12]
    data_root = _data_dir(data_dir)
    workdirs_root = data_root / "mcp_runtime" / "workdirs"
    candidate = workdirs_root / f"{safe_label}-{digest}"
    try:
        data_root.mkdir(parents=True, exist_ok=True)
        resolved_data_root = data_root.resolve()
        workdirs_root.mkdir(parents=True, exist_ok=True)
        resolved_workdirs_root = workdirs_root.resolve()
        resolved_workdirs_root.relative_to(resolved_data_root)
        candidate.mkdir(parents=False, exist_ok=True)
        resolved_candidate = candidate.resolve()
        resolved_candidate.relative_to(resolved_workdirs_root)
        if not resolved_candidate.is_dir():
            raise OSError("MCP runtime work directory is not a directory")
    except McpToolkitError:
        raise
    except (OSError, RuntimeError, ValueError) as exc:
        raise McpToolkitError(
            "mcp_runtime_workdir_failed",
            "Unable to prepare an isolated MCP runtime work directory",
            500,
        ) from exc
    return str(resolved_candidate)


def _store_path(data_dir: str | Path | None = None) -> Path:
    return _data_dir(data_dir) / MCP_TOOLKITS_FILENAME


def _store_scope_key(data_dir: str | Path | None = None) -> str:
    return str(_store_path(data_dir).resolve())


def _store_lock(data_dir: str | Path | None = None):
    key = _store_scope_key(data_dir)
    with _STORE_LOCKS_LOCK:
        if key not in _STORE_LOCKS:
            _STORE_LOCKS[key] = threading.RLock()
        return _STORE_LOCKS[key]


def _empty_store() -> Dict[str, Any]:
    return {"version": 1, "toolkits": []}


def _read_store(data_dir: str | Path | None = None) -> Dict[str, Any]:
    path = _store_path(data_dir)
    if not path.exists():
        return _empty_store()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return _empty_store()
    if not isinstance(raw, dict) or not isinstance(raw.get("toolkits"), list):
        return _empty_store()
    return {"version": 1, "toolkits": [r for r in raw["toolkits"] if isinstance(r, dict)]}


def _write_store(store: Dict[str, Any], data_dir: str | Path | None = None) -> None:
    path = _store_path(data_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp_path = path.with_name(
        f".{path.name}.{os.getpid()}.{threading.get_ident()}.{secrets.token_hex(4)}.tmp"
    )
    try:
        temp_path.write_text(
            json.dumps(store, indent=2, sort_keys=True),
            encoding="utf-8",
        )
        os.replace(temp_path, path)
    finally:
        try:
            temp_path.unlink(missing_ok=True)
        except OSError:
            # Best-effort cleanup; the temp file is normally already replaced.
            pass


def _registry_entry(
    entry_id: str,
    *,
    data_dir: str | Path | None = None,
) -> Dict[str, Any]:
    try:
        return mcp_registry.registry_entry(entry_id)
    except KeyError:
        try:
            from mcp_external_registries import (
                approved_external_registry_entry,
                external_entry_exists,
            )

            try:
                return approved_external_registry_entry(entry_id, data_dir=data_dir)
            except Exception as approval_exc:
                if getattr(approval_exc, "code", "") not in {
                    "mcp_registry_entry_not_approved",
                    "mcp_registry_approval_stale",
                    "mcp_registry_not_found",
                }:
                    raise

            if external_entry_exists(entry_id, data_dir=data_dir):
                raise McpToolkitError(
                    "mcp_registry_entry_untrusted",
                    "This external MCP registry entry requires review before installation",
                    403,
                )
        except McpToolkitError:
            raise
        except Exception:
            # Any other lookup failure falls through to the unsupported-entry
            # error below, so the entry still fails closed.
            pass
        raise McpToolkitError(
            "unsupported_mcp_entry",
            "This MCP entry is not supported by the registry",
            400,
        )


def _invalid_custom(message: str) -> McpToolkitError:
    return McpToolkitError("invalid_custom_mcp_recipe", message, 400)


CUSTOM_SECRET_KEY_RE = re.compile(r"^[A-Z_][A-Z0-9_]*$")


def _custom_entry(custom_recipe: Dict[str, Any] | None) -> Dict[str, Any]:
    if not isinstance(custom_recipe, dict):
        raise _invalid_custom("custom recipe is required")

    toolkit_id = str(custom_recipe.get("toolkit_id") or "").strip()
    if not toolkit_id.startswith("mcp.custom."):
        raise _invalid_custom("custom toolkit_id must start with mcp.custom.")

    toolkit_name = str(custom_recipe.get("toolkit_name") or "").strip()
    if not toolkit_name:
        raise _invalid_custom("custom toolkit_name is required")

    raw_mcp = custom_recipe.get("mcp")
    if not isinstance(raw_mcp, dict):
        raise _invalid_custom("mcp config is required")

    transport = str(raw_mcp.get("transport") or "").strip()
    if transport not in {"stdio", "http"}:
        raise _invalid_custom("transport must be stdio or http")

    if transport == "stdio":
        command = str(raw_mcp.get("command") or "").strip()
        if not command:
            raise _invalid_custom("stdio command is required")
        raw_args = raw_mcp.get("args") or []
        if not isinstance(raw_args, list):
            raise _invalid_custom("stdio args must be a list")
        mcp = {
            "transport": "stdio",
            "command": command,
            "args": [str(arg) for arg in raw_args],
        }
    else:
        url = str(raw_mcp.get("url") or "").strip()
        if not (url.startswith("https://") or url.startswith("http://")):
            raise _invalid_custom("http url must start with http:// or https://")
        if raw_mcp.get("headers"):
            raise _invalid_custom("custom http headers are not supported yet")
        mcp = {
            "transport": "http",
            "runtime_transport": "streamable_http",
            "url": url,
            "headers": [],
        }

    secrets: List[Dict[str, str]] = []
    raw_secrets = custom_recipe.get("secrets") or []
    if raw_secrets:
        if not isinstance(raw_secrets, list):
            raise _invalid_custom("secrets must be a list")
        if transport != "stdio":
            raise _invalid_custom("custom secrets are supported only for stdio env")
        seen_secret_keys = set()
        for raw_secret in raw_secrets:
            if not isinstance(raw_secret, dict):
                raise _invalid_custom("secret entries must be objects")
            key = str(raw_secret.get("key") or "").strip()
            if not CUSTOM_SECRET_KEY_RE.match(key):
                raise _invalid_custom("secret keys must be uppercase env names")
            if key in seen_secret_keys:
                continue
            seen_secret_keys.add(key)
            secrets.append({"key": key, "label": str(raw_secret.get("label") or key).strip() or key})

    sanitized_recipe = {
        "toolkit_id": toolkit_id,
        "toolkit_name": toolkit_name,
        "toolkit_description": str(
            custom_recipe.get("toolkit_description")
            or custom_recipe.get("description")
            or "Custom MCP toolkit"
        ).strip(),
        "mcp": copy.deepcopy(mcp),
    }
    if secrets:
        sanitized_recipe["secrets"] = copy.deepcopy(secrets)
    return {
        "entry_id": "custom",
        "toolkit_id": toolkit_id,
        "toolkit_name": toolkit_name,
        "toolkit_description": sanitized_recipe["toolkit_description"],
        "toolkit_icon": {
            "type": "builtin",
            "name": "server",
            "color": "#374151",
            "backgroundColor": "#f3f4f6",
        },
        "license": "custom",
        "source_repo": "",
        "docs_url": "",
        "readme_markdown": "## Custom MCP\n\nUser-provided MCP recipe.",
        "custom_recipe": sanitized_recipe,
        "secrets": copy.deepcopy(secrets),
        "mcp": mcp,
    }


def _entry_for_record(record: Dict[str, Any]) -> Dict[str, Any]:
    if record.get("entry_id") == "custom":
        return _custom_entry(record.get("custom_recipe"))
    if isinstance(record.get("external_entry_snapshot"), dict):
        return copy.deepcopy(record["external_entry_snapshot"])
    return _registry_entry(record.get("entry_id", ""))


def _record_release_gate_error(record: Dict[str, Any]) -> str:
    """Return a fail-closed release error without trusting stale record health."""

    if record.get("entry_id") == "custom":
        return ""
    external_snapshot = record.get("external_entry_snapshot")
    if (
        isinstance(external_snapshot, dict)
        and str(external_snapshot.get("trust_level") or "").strip().lower()
        == "external_approved"
    ):
        return ""
    try:
        curated_entry = mcp_registry.registry_entry_from_any_id(
            record.get("entry_id") or record.get("toolkit_id") or ""
        )
    except KeyError:
        return _RELEASE_UNAVAILABLE_MESSAGE
    oauth_recipe = mcp_registry.oauth_recipe_for_entry(curated_entry)
    oauth_release_ready = bool(oauth_recipe) and str(
        oauth_recipe.get("releaseStatus") or ""
    ).strip().lower() == "ready"
    if (
        str(curated_entry.get("status") or "").strip().lower() != "available"
        or (
            not curated_entry.get("installable")
            and not oauth_release_ready
        )
    ):
        return _RELEASE_UNAVAILABLE_MESSAGE
    return ""


def _assert_record_release_available(record: Dict[str, Any]) -> None:
    release_error = _record_release_gate_error(record)
    if release_error:
        raise McpToolkitError("mcp_entry_not_available", release_error, 403)


def _secret_keys(entry: Dict[str, Any]) -> List[str]:
    keys: List[str] = []
    for spec in entry.get("secrets") or []:
        if not isinstance(spec, dict):
            continue
        key = str(spec.get("key") or "").strip()
        if key:
            keys.append(key)
    return keys


def _resolve_secret_values(
    entry: Dict[str, Any],
    *,
    secrets: Dict[str, Any] | None = None,
    data_dir: str | Path | None = None,
) -> Dict[str, str]:
    keys = _secret_keys(entry)
    if not keys:
        return {}

    supplied = {
        str(key): str(value).strip()
        for key, value in (secrets or {}).items()
        if str(key).strip() and str(value).strip()
    }
    stored = get_mcp_secret_values(entry["toolkit_id"], keys, data_dir=data_dir)
    env: Dict[str, str] = {}
    for key in keys:
        value = supplied.get(key) or stored.get(key, "")
        if not value:
            raise McpToolkitError(
                "mcp_secret_required",
                f"{key} is required to install this MCP toolkit",
                400,
            )
        env[key] = value
    return env


def _resolve_secret_env(
    entry: Dict[str, Any],
    *,
    secrets: Dict[str, Any] | None = None,
    data_dir: str | Path | None = None,
) -> Dict[str, str]:
    return _resolve_secret_values(entry, secrets=secrets, data_dir=data_dir)


def _headers_from_templates(
    templates: List[Dict[str, Any]],
    secret_values: Dict[str, str],
) -> Dict[str, str]:
    headers: Dict[str, str] = {}
    for template in templates:
        name = str(template.get("name") or "").strip()
        if not name:
            continue
        secret_key = str(
            template.get("value_from_secret") or template.get("secret") or ""
        ).strip()
        if secret_key:
            headers[name] = (
                str(template.get("prefix") or "")
                + str(secret_values.get(secret_key) or "")
                + str(template.get("suffix") or "")
            )
        else:
            headers[name] = str(template.get("value") or "")
    return {key: value for key, value in headers.items() if value}


def _resolve_headers(
    mcp: Dict[str, Any],
    secret_values: Dict[str, str],
) -> tuple[Dict[str, str], List[Dict[str, Any]]]:
    raw_headers = mcp.get("headers") or []
    if isinstance(raw_headers, dict):
        templates = [
            {"name": str(name), "value": str(value)}
            for name, value in raw_headers.items()
            if str(name).strip() and str(value).strip()
        ]
        return _headers_from_templates(templates, secret_values), templates

    templates: List[Dict[str, Any]] = []
    for raw in raw_headers:
        if not isinstance(raw, dict):
            continue
        name = str(raw.get("name") or "").strip()
        if not name:
            continue
        template = {"name": name}
        secret_key = str(
            raw.get("value_from_secret") or raw.get("secret") or ""
        ).strip()
        if secret_key:
            template["value_from_secret"] = secret_key
            if raw.get("prefix"):
                template["prefix"] = str(raw.get("prefix") or "")
            if raw.get("suffix"):
                template["suffix"] = str(raw.get("suffix") or "")
        else:
            template["value"] = str(raw.get("value") or "")
        templates.append(template)
    return _headers_from_templates(templates, secret_values), templates


def _workspace_meta(entry_or_record: Dict[str, Any]) -> Dict[str, Any]:
    workspace = entry_or_record.get("workspace")
    workspace = workspace if isinstance(workspace, dict) else {}
    return {
        "required": bool(
            workspace.get("required")
            or entry_or_record.get("requires_workspace")
            or entry_or_record.get("requiresWorkspace")
        ),
        "placeholder": str(
            workspace.get("placeholder")
            or entry_or_record.get("workspace_placeholder")
            or entry_or_record.get("workspacePlaceholder")
            or ""
        ),
        "binding": str(
            workspace.get("binding")
            or entry_or_record.get("workspace_binding")
            or entry_or_record.get("workspaceBinding")
            or ""
        ),
    }


def _workspace_meta_for_frontend(record: Dict[str, Any]) -> Dict[str, Any]:
    meta = _workspace_meta(record)
    if meta["required"] or meta["placeholder"] or meta["binding"]:
        return meta
    try:
        return _workspace_meta(_entry_for_record(record))
    except Exception:
        return meta


def _resolve_mcp_config(
    entry: Dict[str, Any],
    workspace_root: str = "",
    *,
    secrets: Dict[str, Any] | None = None,
    data_dir: str | Path | None = None,
) -> Dict[str, Any]:
    mcp = copy.deepcopy(entry.get("mcp") or {})
    transport = str(mcp.get("transport") or "").strip()
    if transport not in {"stdio", "http"}:
        raise McpToolkitError(
            "unsupported_mcp_entry",
            "This MCP transport is not installable yet",
            400,
        )

    oauth = mcp_registry.oauth_recipe_for_entry(entry)
    if oauth:
        if transport != "http":
            raise McpToolkitError(
                "unsupported_mcp_entry",
                "OAuth MCP entries must use HTTP transport",
                400,
            )
        try:
            access_token = get_valid_mcp_oauth_access_token(
                entry["toolkit_id"],
                data_dir=data_dir,
            )
            return {
                "transport": str(mcp.get("runtime_transport") or oauth.get("transport") or "streamable_http"),
                "url": str(mcp.get("url") or oauth.get("mcpUrl") or "").strip(),
                "headers": {"Authorization": f"Bearer {access_token}"},
                "header_templates": [],
                "secret_keys": [],
                "secret_values": {},
                "workspace_root": "",
                "auth_type": "oauth",
                "auth_provider": str(oauth.get("provider") or entry.get("auth_provider") or ""),
            }
        except McpOAuthError as exc:
            if exc.code == "mcp_oauth_required" and _secret_keys(entry):
                pass
            else:
                raise McpToolkitError(exc.code, str(exc), exc.status) from exc

    if entry.get("requires_oauth") and not _secret_keys(entry):
        try:
            get_valid_mcp_oauth_access_token(entry["toolkit_id"], data_dir=data_dir)
        except McpOAuthError as exc:
            raise McpToolkitError(exc.code, str(exc), exc.status) from exc

    secret_values = _resolve_secret_values(entry, secrets=secrets, data_dir=data_dir)

    if transport == "http":
        headers, header_templates = _resolve_headers(mcp, secret_values)
        return {
            "transport": str(mcp.get("runtime_transport") or "streamable_http"),
            "url": str(mcp.get("url") or "").strip(),
            "headers": headers,
            "header_templates": header_templates,
            "secret_keys": _secret_keys(entry),
            "secret_values": secret_values,
            "workspace_root": "",
        }

    raw_args = [str(arg) for arg in mcp.get("args") or []]
    workspace_meta = _workspace_meta(entry)
    workspace_placeholder = workspace_meta["placeholder"]
    uses_workspace = workspace_meta["required"] or (
        bool(workspace_placeholder)
        and any(workspace_placeholder in arg for arg in raw_args)
    )
    resolved_workspace = str(workspace_root or "").strip() if uses_workspace else ""
    if uses_workspace and not resolved_workspace:
        raise McpToolkitError(
            "mcp_workspace_required",
            "This MCP toolkit requires an agent workspace root",
            400,
        )

    args: List[str] = []
    for text in raw_args:
        if workspace_placeholder and workspace_placeholder in text:
            text = text.replace(workspace_placeholder, resolved_workspace)
        args.append(text)

    command = str(mcp.get("command") or "").strip()
    env = dict(secret_values)
    try:
        managed = resolve_managed_stdio_runtime(
            command,
            env,
            data_dir=data_dir,
        )
    except McpManagedRuntimeError as exc:
        raise McpToolkitError(exc.code, str(exc), exc.status) from exc

    managed_env = dict(managed.get("managed_env") or {})
    ephemeral_env = dict(managed.get("ephemeral_env") or {})
    managed_args_prefix = [
        str(arg)
        for arg in managed.get("args_prefix") or []
    ]
    env = {
        **env,
        **managed_env,
        **ephemeral_env,
    }

    return {
        "transport": "stdio",
        "command": str(managed.get("command") or command).strip(),
        "args": [*managed_args_prefix, *args],
        # Installation/discovery uses the resolved command above, while the
        # persistent record keeps the logical recipe so an App move or update
        # cannot strand an absolute Resources path.
        "persisted_command": command,
        "persisted_args": args,
        "env": env,
        "cwd": _mcp_runtime_workdir(entry.get("toolkit_id", ""), data_dir),
        "secret_keys": _secret_keys(entry),
        "secret_values": secret_values,
        "workspace_root": resolved_workspace,
        "requires_workspace": workspace_meta["required"],
        "workspace_placeholder": workspace_meta["placeholder"],
        "workspace_binding": workspace_meta["binding"],
        "managed_env": managed_env,
        "managed_runtime": dict(managed.get("managed_runtime") or {}),
    }


_VAULT_AWARE_TOOLKIT_CLASS: Any | None = None
_VAULT_AWARE_TOOLKIT_CLASS_LOCK = threading.Lock()
_VAULT_SECRET_PARAMETER_DESCRIPTION = (
    "Opaque Vault handle only; never provide secret plaintext in this field."
)


def _vault_schema_fingerprint(input_schema: Mapping[str, Any]) -> str:
    try:
        canonical = json.dumps(
            dict(input_schema),
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
        ).encode("utf-8")
    except (TypeError, ValueError) as exc:
        raise McpToolkitError(
            "mcp_vault_schema_invalid",
            "MCP tool input schema is not canonical JSON",
            502,
        ) from exc
    return hashlib.sha256(canonical).hexdigest()


def _vault_secret_fields(input_schema: Mapping[str, Any]) -> tuple[str, ...]:
    properties = input_schema.get("properties")
    if not isinstance(properties, Mapping):
        return ()
    fields = []
    for raw_name, raw_schema in properties.items():
        if not isinstance(raw_name, str) or not raw_name or len(raw_name) > 512:
            continue
        if any(ord(character) < 32 or ord(character) == 127 for character in raw_name):
            continue
        if not isinstance(raw_schema, Mapping):
            continue
        if (
            raw_schema.get("type") == "string"
            and raw_schema.get("x-pupu-secret") is True
        ):
            fields.append(raw_name)
    return tuple(sorted(fields))


def _vault_runtime_redaction_values(
    secret_values: Mapping[str, Any],
    headers: Mapping[str, Any] | None = None,
) -> tuple[str, ...]:
    """Return worker-only credentials that must be scrubbed from MCP output."""

    values = {
        value
        for value in secret_values.values()
        if isinstance(value, str) and value
    }
    for raw_value in (headers or {}).values():
        if not isinstance(raw_value, str) or not raw_value:
            continue
        values.add(raw_value)
        # Authorization headers commonly wrap the actual reusable credential
        # in a scheme. Servers may echo either the complete header or token.
        parts = raw_value.split(None, 1)
        if len(parts) == 2 and parts[1]:
            values.add(parts[1])
    return tuple(sorted(values, key=lambda value: (len(value), value)))


class _VaultAwareMCPToolkitMixin:
    """PuPu metadata layer for server-declared MCP secret fields."""

    def _convert_mcp_tool(self, mcp_tool):
        converted = super()._convert_mcp_tool(mcp_tool)
        raw_schema = getattr(mcp_tool, "inputSchema", None)
        input_schema = raw_schema if isinstance(raw_schema, Mapping) else {}
        secret_fields = _vault_secret_fields(input_schema)
        converted._pupu_vault_secret_fields = secret_fields
        converted._pupu_vault_schema_fingerprint = _vault_schema_fingerprint(
            input_schema
        )
        converted._pupu_vault_mcp_toolkit_id = str(
            getattr(self, "_pupu_vault_mcp_toolkit_id", "") or ""
        ).strip()
        if secret_fields:
            secret_field_set = set(secret_fields)
            for parameter in getattr(converted, "parameters", ()) or ():
                if str(getattr(parameter, "name", "") or "") not in secret_field_set:
                    continue
                existing = str(getattr(parameter, "description", "") or "").strip()
                parameter.description = (
                    f"{_VAULT_SECRET_PARAMETER_DESCRIPTION} {existing}".strip()
                )
        return converted

    def _create_transport(self):
        if not (
            getattr(self, "_pupu_vault_worker_mode", False)
            and getattr(self, "_transport", "") == "stdio"
        ):
            return super()._create_transport()

        # A one-shot Vault worker must not let a third-party MCP server persist
        # a resolved secret in the base toolkit's temporary stderr capture.
        # /dev/null (or NUL) also prevents raw server diagnostics from reaching
        # the worker's framed stdout/stderr protocol.
        from mcp import StdioServerParameters
        from mcp.client.stdio import stdio_client

        server_params = StdioServerParameters(
            command=self._command,
            args=self._args,
            env=self._env,
            cwd=self._cwd,
        )
        self._stderr_file = open(
            os.devnull,
            mode="w+",
            encoding="utf-8",
            errors="replace",
        )
        return stdio_client(server_params, errlog=self._stderr_file)


def _default_toolkit_factory():
    global _VAULT_AWARE_TOOLKIT_CLASS
    with _VAULT_AWARE_TOOLKIT_CLASS_LOCK:
        if _VAULT_AWARE_TOOLKIT_CLASS is None:
            # Unchain is inserted on sys.path by the runtime bootstrap, so the
            # import remains lazy just as it was before this PuPu subclass.
            from unchain.toolkits import MCPToolkit

            class VaultAwareMCPToolkit(
                _VaultAwareMCPToolkitMixin,
                MCPToolkit,
            ):
                pass

            _VAULT_AWARE_TOOLKIT_CLASS = VaultAwareMCPToolkit
        return _VAULT_AWARE_TOOLKIT_CLASS


def _tool_to_dict(tool: Any) -> Dict[str, Any]:
    name = str(getattr(tool, "name", "") or "").strip()
    title = str(getattr(tool, "title", "") or "").strip() or name
    description = str(getattr(tool, "description", "") or "").strip()
    requires_confirmation = bool(
        getattr(tool, "requires_confirmation", False)
        or getattr(tool, "requiresConfirmation", False)
    )
    return {
        "name": name,
        "title": title,
        "description": description,
        "requiresConfirmation": requires_confirmation,
    }


def _describe_exception_chain(exc: BaseException, _depth: int = 0) -> str:
    """Flatten an exception into a single diagnosable line.

    An MCP stdio connect failure surfaces as an asyncio TaskGroup
    ExceptionGroup whose str() is just "unhandled errors in a TaskGroup
    (1 sub-exception)" — the actual cause (a missing interpreter, a server
    that exited, a protocol error) is only reachable through .exceptions and
    __cause__. Without this the install error reaching the UI is unactionable.
    """
    label = f"{type(exc).__name__}: {exc}"
    if _depth >= 4:
        return label
    parts = [
        _describe_exception_chain(sub, _depth + 1)
        for sub in (getattr(exc, "exceptions", None) or [])
    ]
    if not parts:
        nested = exc.__cause__ or exc.__context__
        if nested is not None and nested is not exc:
            parts = [_describe_exception_chain(nested, _depth + 1)]
    if not parts:
        return label
    return f"{label} [{'; '.join(parts)}]"


def _discover_tools(
    resolved_config: Dict[str, Any],
    toolkit_factory: Callable[..., Any] | None = None,
) -> List[Dict[str, Any]]:
    factory = toolkit_factory or _default_toolkit_factory()
    transport = str(resolved_config.get("transport") or "stdio")
    if transport == "stdio":
        toolkit = factory(
            command=resolved_config["command"],
            args=list(resolved_config.get("args") or []),
            env=dict(resolved_config.get("env") or {}),
            cwd=str(resolved_config.get("cwd") or ""),
            transport="stdio",
        )
    elif transport == "streamable_http":
        toolkit = factory(
            url=str(resolved_config.get("url") or ""),
            headers=dict(resolved_config.get("headers") or {}),
            transport="streamable_http",
        )
    else:
        raise McpToolkitError(
            "unsupported_mcp_entry",
            f"Unsupported MCP runtime transport: {transport}",
            400,
        )
    try:
        toolkit.connect()
        tools = getattr(toolkit, "tools", {}) or {}
        return [
            _tool_to_dict(tool)
            for tool in tools.values()
            if str(getattr(tool, "name", "") or "").strip()
        ]
    finally:
        disconnect = getattr(toolkit, "disconnect", None)
        if callable(disconnect):
            try:
                disconnect()
            except Exception:
                pass


def _record_to_frontend(
    record: Dict[str, Any],
    data_dir: str | Path | None = None,
) -> Dict[str, Any]:
    secret_keys = [str(key) for key in record.get("secret_keys", []) or [] if str(key).strip()]
    secret_values = get_mcp_secret_values(
        record.get("toolkit_id", ""),
        secret_keys,
        data_dir=data_dir,
    )
    policy = {
        "reviewed": True,
        "defaultEnabledTools": 0,
        "confirmationRequiredTools": sum(
            1 for t in record.get("tools", []) if t.get("requiresConfirmation")
        ),
    }
    auth_type = str(record.get("auth_type") or "")
    oauth_status = None
    if auth_type == "oauth":
        oauth_status = get_mcp_oauth_status(record.get("toolkit_id", ""), data_dir=data_dir)
    workspace_meta = _workspace_meta_for_frontend(record)

    release_error = _record_release_gate_error(record)
    frontend = {
        "entryId": record.get("entry_id", ""),
        "toolkitId": record.get("toolkit_id", ""),
        "toolkitName": record.get("toolkit_name", ""),
        "toolkitDescription": record.get("toolkit_description", ""),
        "toolkitIcon": record.get("toolkit_icon", {}),
        "source": "mcp",
        "status": "error" if release_error else record.get("status", "unknown"),
        "license": record.get("license", ""),
        "sourceRepo": record.get("source_repo", ""),
        "docsUrl": record.get("docs_url", ""),
        "readmeMarkdown": record.get("readme_markdown", ""),
        "tools": list(record.get("tools", []) or []),
        "toolCount": len(record.get("tools", []) or []),
        "skills": list(record.get("skills", []) or []),
        "lastCheckedAt": record.get("last_checked_at", 0),
        "lastError": release_error or record.get("last_error", ""),
        "releaseBlocked": bool(release_error),
        "workspaceRoot": record.get("workspace_root", ""),
        "workspace_root": record.get("workspace_root", ""),
        "requiresWorkspace": workspace_meta["required"],
        "workspaceBinding": workspace_meta["binding"],
        "workspacePlaceholder": workspace_meta["placeholder"],
        "secretKeys": secret_keys,
        "secretStatus": [
            {"key": key, "configured": bool(secret_values.get(key))}
            for key in secret_keys
        ],
        "requiresSecrets": bool(secret_keys),
        "customRecipe": copy.deepcopy(record.get("custom_recipe") or {}),
        "policySummary": policy,
    }
    if oauth_status:
        frontend.update(
            {
                "authType": "oauth",
                "authProvider": oauth_status.get("authProvider", record.get("auth_provider", "")),
                "authStatus": oauth_status.get("authStatus", "unknown"),
                "authExpiresAt": oauth_status.get("authExpiresAt", 0),
                "authLastCheckedAt": oauth_status.get("authLastCheckedAt", 0),
            }
        )
    return frontend


def _record_from_entry(
    entry: Dict[str, Any],
    resolved_config: Dict[str, Any],
    tools: List[Dict[str, Any]],
    *,
    now: float,
    status: str = "available",
    last_error: str = "",
) -> Dict[str, Any]:
    workspace_meta = _workspace_meta(entry)
    record = {
        "entry_id": entry["entry_id"],
        "toolkit_id": entry["toolkit_id"],
        "toolkit_name": entry["toolkit_name"],
        "toolkit_description": entry["toolkit_description"],
        "toolkit_icon": entry["toolkit_icon"],
        "license": entry.get("license", ""),
        "source_repo": entry.get("source_repo", ""),
        "docs_url": entry.get("docs_url", ""),
        "readme_markdown": entry.get("readme_markdown", ""),
        "transport": resolved_config.get("transport", "stdio"),
        "secret_keys": list(resolved_config.get("secret_keys") or []),
        "workspace_root": resolved_config.get("workspace_root", ""),
        "requires_workspace": workspace_meta["required"],
        "workspace_binding": workspace_meta["binding"],
        "workspace_placeholder": workspace_meta["placeholder"],
        "tools": tools,
        "skills": copy.deepcopy(entry.get("skills") or []),
        "status": status,
        "last_error": last_error,
        "last_checked_at": now,
    }
    if record["transport"] == "stdio":
        record["command"] = str(
            resolved_config["persisted_command"]
            if "persisted_command" in resolved_config
            else resolved_config["command"]
        )
        record["args"] = list(
            resolved_config["persisted_args"]
            if "persisted_args" in resolved_config
            else resolved_config.get("args") or []
        )
        managed_runtime = dict(resolved_config.get("managed_runtime") or {})
        if (
            resolved_config.get("managed_env")
            and managed_runtime.get("source") != "bundled"
        ):
            record["managed_env"] = dict(resolved_config.get("managed_env") or {})
        if managed_runtime:
            record["managed_runtime"] = managed_runtime
    else:
        record["url"] = resolved_config.get("url", "")
        record["header_templates"] = list(resolved_config.get("header_templates") or [])
    if resolved_config.get("auth_type"):
        record["auth_type"] = resolved_config.get("auth_type", "")
        record["auth_provider"] = resolved_config.get("auth_provider", "")
    if entry.get("custom_recipe"):
        record["custom_recipe"] = copy.deepcopy(entry["custom_recipe"])
    if entry.get("source") == "mcp_registry" or entry.get("registry_id"):
        record["external_entry_snapshot"] = copy.deepcopy(entry)
    return record


def list_installed_mcp_toolkits(
    data_dir: str | Path | None = None,
) -> List[Dict[str, Any]]:
    store = _read_store(data_dir)
    return [_record_to_frontend(record, data_dir) for record in store["toolkits"]]


def get_installed_mcp_toolkit(
    toolkit_id: str,
    data_dir: str | Path | None = None,
) -> Dict[str, Any] | None:
    normalized = str(toolkit_id or "").strip()
    for record in _read_store(data_dir)["toolkits"]:
        if record.get("toolkit_id") == normalized:
            return _record_to_frontend(record, data_dir)
    return None


def _get_installed_record(
    toolkit_id: str,
    data_dir: str | Path | None = None,
) -> Dict[str, Any] | None:
    normalized = str(toolkit_id or "").strip()
    for record in _read_store(data_dir)["toolkits"]:
        if record.get("toolkit_id") == normalized:
            return record
    return None


def install_mcp_toolkit(
    entry_id: str,
    *,
    workspace_root: str = "",
    secrets: Dict[str, Any] | None = None,
    custom_recipe: Dict[str, Any] | None = None,
    data_dir: str | Path | None = None,
    toolkit_factory: Callable[..., Any] | None = None,
    now_fn: Callable[[], float] | None = None,
) -> Dict[str, Any]:
    normalized_entry_id = str(entry_id or "").strip()
    entry = (
        _custom_entry(custom_recipe)
        if normalized_entry_id == "custom"
        else _registry_entry(normalized_entry_id, data_dir=data_dir)
    )
    if normalized_entry_id != "custom":
        try:
            curated_entry = mcp_registry.registry_entry_from_any_id(
                normalized_entry_id
            )
        except KeyError:
            curated_entry = None
        if curated_entry is not None:
            oauth_recipe = mcp_registry.oauth_recipe_for_entry(curated_entry)
            oauth_release_ready = bool(oauth_recipe) and str(
                oauth_recipe.get("releaseStatus") or ""
            ).strip().lower() == "ready"
            entry_available = str(
                curated_entry.get("status") or ""
            ).strip().lower() == "available"
            if not entry_available or (
                not curated_entry.get("installable") and not oauth_release_ready
            ):
                raise McpToolkitError(
                    "mcp_entry_not_available",
                    "This MCP toolkit is not available in this release",
                    403,
                )
    toolkit_id = entry["toolkit_id"]
    with _store_lock(data_dir):
        store = _read_store(data_dir)
        if any(
            record.get("toolkit_id") == toolkit_id
            for record in store["toolkits"]
        ):
            raise McpToolkitError(
                "mcp_already_installed",
                "MCP toolkit is already installed",
                409,
            )

    resolved_config = _resolve_mcp_config(
        entry,
        workspace_root,
        secrets=secrets,
        data_dir=data_dir,
    )
    try:
        tools = _discover_tools(resolved_config, toolkit_factory)
    except McpToolkitError:
        raise
    except Exception as exc:
        raise McpToolkitError(
            "mcp_install_failed", _describe_exception_chain(exc), 502
        ) from exc

    record = _record_from_entry(
        entry,
        resolved_config,
        tools,
        now=(now_fn or time.time)(),
    )
    with _store_lock(data_dir):
        store = _read_store(data_dir)
        if any(
            current.get("toolkit_id") == toolkit_id
            for current in store["toolkits"]
        ):
            raise McpToolkitError(
                "mcp_already_installed",
                "MCP toolkit is already installed",
                409,
            )
        if resolved_config.get("secret_keys"):
            save_mcp_secret_values(
                toolkit_id,
                {
                    key: resolved_config["secret_values"][key]
                    for key in resolved_config.get("secret_keys", [])
                },
                data_dir=data_dir,
            )
        store["toolkits"].append(record)
        _write_store(store, data_dir)
    return {"toolkit": _record_to_frontend(record, data_dir)}


def delete_mcp_toolkit(
    toolkit_id: str,
    *,
    data_dir: str | Path | None = None,
) -> Dict[str, Any]:
    normalized = str(toolkit_id or "").strip()
    with _oauth_commit_lock(normalized, data_dir):
        with _store_lock(data_dir):
            store = _read_store(data_dir)
            next_records = [
                record
                for record in store["toolkits"]
                if record.get("toolkit_id") != normalized
            ]
            if len(next_records) == len(store["toolkits"]):
                raise McpToolkitError(
                    "mcp_toolkit_not_found",
                    "MCP toolkit is not installed",
                    404,
                )
            store["toolkits"] = next_records
            delete_mcp_secret_values(normalized, data_dir=data_dir)
            # A locked/corrupt credential store is not successful deletion.
            # Keep the installed record so the user can retry after recovery.
            try:
                delete_mcp_oauth_token(normalized, data_dir=data_dir)
            except McpCredentialStoreError:
                raise
            except Exception:
                # Preserve removal of non-OAuth or no-longer-trusted entries.
                pass
            _write_store(store, data_dir)
    return {"ok": True, "toolkitId": normalized}


def configure_mcp_toolkit(
    toolkit_id: str,
    *,
    workspace_root: str = "",
    secrets: Dict[str, Any] | None = None,
    data_dir: str | Path | None = None,
    toolkit_factory: Callable[..., Any] | None = None,
    now_fn: Callable[[], float] | None = None,
) -> Dict[str, Any]:
    normalized = str(toolkit_id or "").strip()
    store = _read_store(data_dir)
    updated = None
    for record in store["toolkits"]:
        if record.get("toolkit_id") != normalized:
            continue

        _assert_record_release_available(record)
        entry = _entry_for_record(record)
        resolved_workspace = (
            str(workspace_root or "").strip()
            or str(record.get("workspace_root") or "")
        )
        resolved_config = _resolve_mcp_config(
            entry,
            resolved_workspace,
            secrets=secrets,
            data_dir=data_dir,
        )
        try:
            tools = _discover_tools(resolved_config, toolkit_factory)
        except McpToolkitError:
            raise
        except Exception as exc:
            raise McpToolkitError("mcp_configure_failed", str(exc), 502) from exc

        updated = _record_from_entry(
            entry,
            resolved_config,
            tools,
            now=(now_fn or time.time)(),
        )

    if updated is None:
        raise McpToolkitError("mcp_toolkit_not_found", "MCP toolkit is not installed", 404)

    with _store_lock(data_dir):
        store = _read_store(data_dir)
        found = False
        records = []
        for current in store["toolkits"]:
            if current.get("toolkit_id") == normalized:
                records.append(updated)
                found = True
            else:
                records.append(current)
        if not found:
            raise McpToolkitError(
                "mcp_toolkit_not_found",
                "MCP toolkit is not installed",
                404,
            )
        if updated.get("secret_keys"):
            save_mcp_secret_values(
                normalized,
                {
                    key: _resolve_secret_values(
                        _entry_for_record(updated),
                        secrets=secrets,
                        data_dir=data_dir,
                    )[key]
                    for key in updated.get("secret_keys", [])
                },
                data_dir=data_dir,
            )
        store["toolkits"] = records
        _write_store(store, data_dir)
    return {"toolkit": _record_to_frontend(updated, data_dir)}


def _check_record_health(
    record: Dict[str, Any],
    *,
    workspace_root: str = "",
    data_dir: str | Path | None = None,
    toolkit_factory: Callable[..., Any] | None = None,
    now_fn: Callable[[], float] | None = None,
) -> Dict[str, Any]:
    now = (now_fn or time.time)()
    try:
        _assert_record_release_available(record)
        entry = _entry_for_record(record)
        resolved_workspace = str(workspace_root or "").strip() or str(record.get("workspace_root") or "")
        resolved_config = _resolve_mcp_config(
            entry,
            resolved_workspace,
            data_dir=data_dir,
        )
        tools = _discover_tools(resolved_config, toolkit_factory)
        return _record_from_entry(entry, resolved_config, tools, now=now)
    except Exception as exc:
        failed = dict(record)
        failed["status"] = "error"
        failed["last_error"] = str(exc)
        failed["last_checked_at"] = now
        return failed


def check_mcp_toolkit_health(
    toolkit_id: str,
    *,
    workspace_root: str = "",
    data_dir: str | Path | None = None,
    toolkit_factory: Callable[..., Any] | None = None,
    now_fn: Callable[[], float] | None = None,
) -> Dict[str, Any]:
    normalized = str(toolkit_id or "").strip()
    store = _read_store(data_dir)
    record = next(
        (
            current
            for current in store["toolkits"]
            if current.get("toolkit_id") == normalized
        ),
        None,
    )
    if record is None:
        raise McpToolkitError("mcp_toolkit_not_found", "MCP toolkit is not installed", 404)
    updated = _check_record_health(
        record,
        workspace_root=workspace_root,
        data_dir=data_dir,
        toolkit_factory=toolkit_factory,
        now_fn=now_fn,
    )
    with _store_lock(data_dir):
        store = _read_store(data_dir)
        found = False
        records = []
        for current in store["toolkits"]:
            if current.get("toolkit_id") == normalized:
                records.append(updated)
                found = True
            else:
                records.append(current)
        if not found:
            raise McpToolkitError(
                "mcp_toolkit_not_found",
                "MCP toolkit is not installed",
                404,
            )
        store["toolkits"] = records
        _write_store(store, data_dir)
    return {"toolkit": _record_to_frontend(updated, data_dir)}


def probe_mcp_toolkit_health(
    toolkit_id: str,
    *,
    workspace_root: str = "",
    data_dir: str | Path | None = None,
    toolkit_factory: Callable[..., Any] | None = None,
    now_fn: Callable[[], float] | None = None,
) -> Dict[str, Any]:
    record = _get_installed_record(toolkit_id, data_dir=data_dir)
    if record is None:
        raise McpToolkitError(
            "mcp_toolkit_not_found",
            "MCP toolkit is not installed",
            404,
        )
    probed = _check_record_health(
        copy.deepcopy(record),
        workspace_root=workspace_root,
        data_dir=data_dir,
        toolkit_factory=toolkit_factory,
        now_fn=now_fn,
    )
    return {"toolkit": _record_to_frontend(probed, data_dir)}


def reload_mcp_toolkits(
    *,
    workspace_root: str = "",
    data_dir: str | Path | None = None,
    toolkit_factory: Callable[..., Any] | None = None,
    now_fn: Callable[[], float] | None = None,
) -> Dict[str, Any]:
    store = _read_store(data_dir)
    updated = [
        _check_record_health(
            record,
            workspace_root=workspace_root,
            data_dir=data_dir,
            toolkit_factory=toolkit_factory,
            now_fn=now_fn,
        )
        for record in store["toolkits"]
    ]
    updated_by_id = {
        str(record.get("toolkit_id") or ""): record
        for record in updated
        if str(record.get("toolkit_id") or "")
    }
    with _store_lock(data_dir):
        store = _read_store(data_dir)
        committed = [
            updated_by_id.get(str(record.get("toolkit_id") or ""), record)
            for record in store["toolkits"]
        ]
        store["toolkits"] = committed
        _write_store(store, data_dir)
    toolkits = [_record_to_frontend(record, data_dir) for record in committed]
    return {"toolkits": toolkits, "count": len(toolkits)}


def _assert_mcp_runtime_record_available(
    record: Dict[str, Any],
    *,
    data_dir: str | Path | None = None,
) -> None:
    if str(record.get("status") or "").strip().lower() != "available":
        raise McpToolkitError(
            "mcp_entry_not_available",
            "This MCP toolkit is not available in this release",
            403,
        )
    external_snapshot = record.get("external_entry_snapshot")
    is_approved_external = (
        isinstance(external_snapshot, dict)
        and str(external_snapshot.get("trust_level") or "").strip().lower()
        == "external_approved"
    )
    if record.get("entry_id") != "custom" and not is_approved_external:
        try:
            curated_entry = mcp_registry.registry_entry_from_any_id(
                record.get("entry_id") or record.get("toolkit_id") or ""
            )
        except KeyError as exc:
            raise McpToolkitError(
                "mcp_entry_not_available",
                "This MCP toolkit is not available in this release",
                403,
            ) from exc
        oauth_recipe = mcp_registry.oauth_recipe_for_entry(curated_entry)
        oauth_release_ready = bool(oauth_recipe) and str(
            oauth_recipe.get("releaseStatus") or ""
        ).strip().lower() == "ready"
        if (
            str(curated_entry.get("status") or "").strip().lower()
            != "available"
            or (
                not curated_entry.get("installable")
                and not oauth_release_ready
            )
        ):
            raise McpToolkitError(
                "mcp_entry_not_available",
                "This MCP toolkit is not available in this release",
                403,
            )
    if record.get("auth_type") == "oauth":
        oauth_status = get_mcp_oauth_status(
            record.get("toolkit_id", ""),
            data_dir=data_dir,
        )
        auth_status = str(oauth_status.get("authStatus") or "").strip().lower()
        if auth_status not in {"connected", "expired"}:
            raise McpToolkitError(
                "mcp_oauth_required",
                "This MCP toolkit requires OAuth setup",
                400,
            )


def build_mcp_runtime_toolkit(
    toolkit_id: str,
    *,
    data_dir: str | Path | None = None,
    toolkit_factory: Callable[..., Any] | None = None,
    vault_worker_mode: bool = False,
) -> Any:
    record = _get_installed_record(toolkit_id, data_dir)
    if record is None:
        raise McpToolkitError("mcp_toolkit_not_found", "MCP toolkit is not installed", 404)
    _assert_mcp_runtime_record_available(record, data_dir=data_dir)
    factory = toolkit_factory or _default_toolkit_factory()
    secret_keys = [str(key) for key in record.get("secret_keys", []) or [] if str(key).strip()]
    secret_values = get_mcp_secret_values(record["toolkit_id"], secret_keys, data_dir=data_dir)
    for key in secret_keys:
        if not secret_values.get(key):
            raise McpToolkitError(
                "mcp_secret_required",
                f"{key} is required to run this MCP toolkit",
                400,
            )
    transport = str(record.get("transport") or "stdio")
    vault_redaction_values = _vault_runtime_redaction_values(secret_values)
    if transport == "stdio":
        command = str(record.get("command") or "")
        args = list(record.get("args") or [])
        env = {**secret_values, **dict(record.get("managed_env") or {})}
        if (
            record.get("entry_id") != "custom"
            and not record.get("external_entry_snapshot")
        ):
            # Curated recipes are a release-time security/compatibility
            # contract. Re-read the recipe shipped with the current app so an
            # upgraded installation receives dependency cutoffs and emergency
            # transitive pins without asking the user to uninstall/reinstall.
            try:
                current_entry = mcp_registry.registry_entry_from_any_id(
                    record.get("entry_id") or record.get("toolkit_id") or ""
                )
            except KeyError:
                current_entry = {}
            current_mcp = current_entry.get("mcp")
            if (
                isinstance(current_mcp, dict)
                and current_mcp.get("transport") == "stdio"
            ):
                command = str(current_mcp.get("command") or command).strip()
                args = [str(arg) for arg in current_mcp.get("args") or []]
                workspace_meta = _workspace_meta(current_entry)
                workspace_placeholder = workspace_meta["placeholder"]
                workspace_root = str(record.get("workspace_root") or "").strip()
                uses_workspace = workspace_meta["required"] or (
                    bool(workspace_placeholder)
                    and any(workspace_placeholder in arg for arg in args)
                )
                if uses_workspace and not workspace_root:
                    raise McpToolkitError(
                        "mcp_workspace_required",
                        "This MCP toolkit requires an agent workspace root",
                        400,
                    )
                if workspace_placeholder:
                    args = [
                        arg.replace(workspace_placeholder, workspace_root)
                        for arg in args
                    ]
        managed_runtime = dict(record.get("managed_runtime") or {})
        source_command = str(
            managed_runtime.get("source_command") or ""
        ).strip()
        # Prefer the current logical recipe (including legacy Windows/Linux
        # records); source metadata remains the fallback for older macOS
        # records that persisted an absolute downloaded-runtime path.
        logical_runtime_command = (
            command if command in {"npx", "uvx", "pupu-zotero-readonly"} else source_command
        )
        if logical_runtime_command in {"npx", "uvx", "pupu-zotero-readonly"}:
            try:
                resolved_runtime = resolve_managed_stdio_runtime(
                    logical_runtime_command,
                    secret_values,
                    data_dir=data_dir,
                )
            except McpManagedRuntimeError as exc:
                raise McpToolkitError(exc.code, str(exc), exc.status) from exc
            command = str(
                resolved_runtime.get("command") or logical_runtime_command
            ).strip()
            args = [
                *[
                    str(arg)
                    for arg in resolved_runtime.get("args_prefix") or []
                ],
                *args,
            ]
            env = {
                **secret_values,
                **dict(resolved_runtime.get("managed_env") or {}),
                **dict(resolved_runtime.get("ephemeral_env") or {}),
            }
        toolkit = factory(
            command=command,
            args=args,
            env=env,
            cwd=_mcp_runtime_workdir(record.get("toolkit_id", ""), data_dir),
            transport="stdio",
        )
    elif transport == "streamable_http":
        headers = _headers_from_templates(
            list(record.get("header_templates") or []),
            secret_values,
        )
        if record.get("auth_type") == "oauth":
            headers["Authorization"] = (
                "Bearer "
                + get_valid_mcp_oauth_access_token(
                    record["toolkit_id"],
                    data_dir=data_dir,
                )
            )
        vault_redaction_values = _vault_runtime_redaction_values(
            secret_values,
            headers,
        )
        toolkit = factory(
            url=str(record.get("url") or ""),
            headers=headers,
            transport="streamable_http",
        )
    else:
        raise McpToolkitError(
            "unsupported_mcp_entry",
            f"Unsupported MCP runtime transport: {transport}",
            400,
        )
    register_secret_values(vault_redaction_values, source="mcp")
    # Bind the server-owned toolkit identity before connect() converts the raw
    # MCP schemas into Tool objects.  A custom test/factory may deliberately
    # use a slotted object; preserving that extension point is more important
    # than attaching metadata to a non-PuPu implementation, which remains
    # ineligible for Vault routing and therefore fails closed.
    try:
        toolkit._pupu_vault_mcp_toolkit_id = str(
            record.get("toolkit_id") or ""
        ).strip()
        toolkit._pupu_vault_worker_mode = bool(vault_worker_mode)
        toolkit._pupu_vault_routed = bool(vault_redaction_values)
        if vault_worker_mode:
            toolkit._pupu_vault_redaction_values = vault_redaction_values
    except (AttributeError, TypeError):
        # Slotted or non-PuPu toolkit: it stays ineligible for Vault
        # routing and fails closed (see above).
        pass
    connected = toolkit.connect()
    try:
        connected._pupu_vault_mcp_toolkit_id = str(
            record.get("toolkit_id") or ""
        ).strip()
        connected._pupu_vault_worker_mode = bool(vault_worker_mode)
        connected._pupu_vault_routed = bool(vault_redaction_values)
        if vault_worker_mode:
            connected._pupu_vault_redaction_values = vault_redaction_values
    except (AttributeError, TypeError):
        # Slotted or non-PuPu toolkit: it stays ineligible for Vault
        # routing and fails closed (see above).
        pass
    _attach_record_skills(connected, record)
    return connected


def _attach_record_skills(toolkit: Any, record: Dict[str, Any]) -> None:
    """Expose the store entry's `[[skills]]` rows as `Toolkit.skills` (ticket #291).

    Only a *selected* (connected) MCP toolkit reaches this point, so its
    embedded skills participate exactly when its executable tools are
    available. A non-PuPu toolkit object may reject the attribute; that is
    not an error, it simply contributes no skills.
    """
    try:
        from unchain.tools.models import SkillDescriptor  # submodule import: immune to lazy-export mocks
    except ImportError:  # pragma: no cover - older runtime without skills
        return
    toolkit_id = str(record.get("toolkit_id") or "").strip()
    descriptors = []
    for row in normalize_skill_rows(record.get("skills")):
        descriptors.append(
            SkillDescriptor(
                str(row["name"]),
                str(row.get("description") or ""),
                str(row["body"]),
                tuple(str(tool) for tool in row.get("tools") or ()),
                None,
                model_invocable=bool(row.get("model_invocable", True)),
                user_invocable=bool(row.get("user_invocable", True)),
                metadata=dict(row.get("metadata") or {}),
                aliases=tuple(str(alias) for alias in row.get("aliases") or ()),
                source="toolkit",
                source_id=toolkit_id,
            )
        )
    try:
        toolkit.skills = tuple(descriptors)
    except (AttributeError, TypeError):
        return

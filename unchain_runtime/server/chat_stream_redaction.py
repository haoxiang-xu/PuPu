"""Secret redaction at the chat SSE / transcript egress (issue #250).

Everything the chat routes send to Electron is relayed to the renderer, kept in
Electron's reattach replay buffer and persisted with the chat. This module is
the single choke point that keeps registered credentials out of those bytes:

* ``redact_serialized_frame``: exact-value redaction of one serialized frame.
* ``StreamDeltaHoldback``: keeps back the tail of a streamed text delta that
  could still be the beginning of a registered value, so a value split across
  chunks is redacted once its remainder arrives.
* ``redact_stream_error_message``: error text additionally gets shape-based
  scrubbing (``Bearer``, ``api_key=``, query credentials). That scrubbing is
  never applied to ordinary frame content, where it would mangle legitimate
  ``key=value`` text.
* ``register_request_secret_values``: registers the credentials a request
  carries before the first frame, so nothing depends on lazy registration
  deep inside the run, including resume after a cold sidecar restart.

Contract record: BC-001..BC-005 / SEQ-001 on issue #250.
"""

from __future__ import annotations

import json
import re
from typing import Any, Callable, Dict, Hashable, List, Optional

from secret_redaction import Redactor
from secret_scrub_registry import get_secret_scrub_registry

# Exactly the credential option keys Electron strips from its replay state
# (electron/main/services/unchain/service.js), plus the generic unchain key the
# adapter also reads. Values are registered under the registry's own rules.
REQUEST_SECRET_OPTION_KEYS = (
    "openaiApiKey",
    "openai_api_key",
    "anthropicApiKey",
    "anthropic_api_key",
    "geminiApiKey",
    "gemini_api_key",
    "custom_provider_api_key",
    "customProviderApiKey",
    "apiKey",
    "api_key",
    "unchainApiKey",
    "unchain_api_key",
)

_QUERY_CREDENTIAL_PATTERN = re.compile(
    r"(?i)([?&](?:key|api[_-]?key|access[_-]?token|token|auth|signature|sig)=)[^&#\s'\"]+"
)
# Runs before ``custom_provider.redact_text``: its ``authorization: VALUE`` rule
# alone masks the word "Bearer" and leaves the token that follows it.
# Basic/Token also start ordinary prose ("token limit", "basic auth"), so they
# need a credential-looking value: long, with a digit, ``+/=`` or mixed case.
_AUTH_SCHEME_PATTERN = re.compile(
    r"\b(?:(?i:Bearer)\s+[A-Za-z0-9._~+/=\-]{8,}"
    r"|(?i:Basic|Token)\s+(?=[A-Za-z0-9._~+/=\-]*(?:[0-9+/=]|[a-z][A-Za-z0-9._~+/=\-]*[A-Z]|[A-Z][A-Za-z0-9._~+/=\-]*[a-z]))"
    r"[A-Za-z0-9._~+/=\-]{12,})"
)


# Keep the identities and discriminators used for stream delivery and recovery.
# The same field names inside open tool data carry ordinary content.
_PROTOCOL_FIELDS = frozenset({
    "active_attempt_id", "agent_id", "artifact_id", "attempt_id", "call_id", "caused_by_event_id",
    "child_run_id", "code", "confirmation_id", "event_id", "execution_id",
    "graph_coordinator_attempt_id", "graph_step_attempt_id", "id", "interaction_id",
    "interact_type", "kind", "model", "node_id", "owner_chat_id", "parent_event_id", "parent_run_id", "preview_id",
    "protocol", "provider", "receipt_digest", "receipt_id", "request_digest",
    "request_id", "resume_kind", "run_id", "schema", "schema_version", "session_id",
    "source_attempt_id", "source_run_id", "stage", "status", "step_id", "step_type", "subagent_id",
    "thread_id", "timestamp", "tool_call_id", "tool_name", "toolkit_id", "trace_level", "turn_id", "type",
    "visibility", "workflow_node_id",
})
Snapshot = Callable[[], Redactor]
_Path = tuple[str, ...]
_FieldPolicy = dict[_Path, frozenset[str]]
_LINK_FIELDS = frozenset({
    "parent_run_id", "parent_event_id", "caused_by_event_id", "step_id", "tool_call_id",
    "interaction_id", "artifact_id", "workspace_change_set_id", "plan_id", "channel_id", "team_id",
})

# Reserved names retain their meaning only in known envelope and authority
# maps. Metadata, tool arguments/results and other nested display data are open.
_TRACE_FIELDS = {
    (): _PROTOCOL_FIELDS, ("payload",): _PROTOCOL_FIELDS,
    ("payload", "error"): frozenset({"code"}),
}
_RUNTIME_FIELDS = {**_TRACE_FIELDS, ("links",): _LINK_FIELDS, ("surface",): _PROTOCOL_FIELDS}
_REQUEST_FIELDS = {
    ("payload", "request"): _PROTOCOL_FIELDS,
    ("payload", "request", "payload"): _PROTOCOL_FIELDS,
    ("payload", "request", "subject"): _PROTOCOL_FIELDS,
    ("payload", "request", "response_contract"): _PROTOCOL_FIELDS,
}
_DONE_FIELDS = {(): _PROTOCOL_FIELDS, ("error",): frozenset({"code"})}
_PENDING_FIELDS = {
    (): _PROTOCOL_FIELDS,
    ("presentation", "tool_call"): _PROTOCOL_FIELDS,
    ("presentation", "trace_frame"): _PROTOCOL_FIELDS,
    ("presentation", "trace_frame", "payload"): _PROTOCOL_FIELDS,
}


def _snapshot() -> Redactor:
    return get_secret_scrub_registry().snapshot()


def _redact_display(
    value: Any, redactor: Redactor, policy: _FieldPolicy, *, path: _Path = (),
) -> Any:
    if isinstance(value, str):
        return redactor.redact_chat_text(value)
    if isinstance(value, dict):
        fields = policy.get(path)
        updated: dict[str, Any] = {}
        for key, item in value.items():
            if fields is not None and key in fields and isinstance(item, str):
                updated[key] = item
                continue
            display_key = key if fields is not None else redactor.redact_chat_text(key)
            if display_key != key:
                base = display_key
                suffix = 2
                while display_key in value or display_key in updated:
                    display_key = f"{base} ({suffix})"
                    suffix += 1
            updated[display_key] = _redact_display(item, redactor, policy, path=(*path, key))
        return updated
    if isinstance(value, (list, tuple)):
        return [_redact_display(item, redactor, policy, path=(*path, "")) for item in value]
    return value


def redact_serialized_frame(data: str, *, event_name: str, snapshot: Snapshot = _snapshot) -> str:
    """Redact the JSON value tree while preserving keys and protocol identities."""
    redactor = snapshot()
    if redactor.empty:
        return data
    # Read the serialized tree so `default=str` content is included too.
    value = json.loads(data)
    policy: _FieldPolicy = {}
    if isinstance(value, dict):
        has_frame_shape = (
            type(value.get("seq")) is int
            and isinstance(value.get("type"), str)
            and isinstance(value.get("payload"), dict)
        )
        if event_name == "runtime_event" and has_frame_shape:
            policy = _RUNTIME_FIELDS
            if value["type"] in {"interaction.requested", "interaction.resolved"}:
                policy = {**policy, **_REQUEST_FIELDS}
        elif event_name == "frame" and has_frame_shape:
            policy = _TRACE_FIELDS
        elif event_name == "done" and type(value.get("finished_at")) is int:
            policy = _DONE_FIELDS
    redacted = _redact_display(value, redactor, policy)
    return json.dumps(redacted, ensure_ascii=False)


def redact_registered_value(value: Any, *, snapshot: Snapshot = _snapshot) -> Any:
    redactor = snapshot()
    if redactor.empty:
        return value
    return _redact_display(value, redactor, _PENDING_FIELDS)


def redact_stream_error_message(message: object, *, snapshot: Snapshot = _snapshot) -> str:
    text = message if isinstance(message, str) else str(message)
    try:
        from custom_provider import redact_text as redact_credential_shapes
    except ImportError:  # pragma: no cover - the sidecar always ships it
        redact_credential_shapes = None
    redactor = snapshot()
    if not redactor.empty:
        text = redactor.redact_chat_text(text)
    text = _AUTH_SCHEME_PATTERN.sub(
        lambda match: f"{match.group(0).split(None, 1)[0]} ***", text
    )
    if redact_credential_shapes is not None:
        text = redact_credential_shapes(text)
    return _QUERY_CREDENTIAL_PATTERN.sub(r"\1***", text)


DeltaKey = Callable[[Dict[str, Any]], Optional[Hashable]]


def v4_delta_key(frame: Dict[str, Any]) -> Optional[Hashable]:
    if frame.get("type") != "step.delta":
        return None
    payload = frame.get("payload")
    if not isinstance(payload, dict) or not isinstance(payload.get("delta"), str):
        return None
    return ("v4", frame.get("run_id"), payload.get("step_id"), payload.get("kind"))


def v2_delta_key(frame: Dict[str, Any]) -> Optional[Hashable]:
    if frame.get("type") not in {"token_delta", "reasoning"}:
        return None
    payload = frame.get("payload")
    if not isinstance(payload, dict) or not isinstance(payload.get("delta"), str):
        return None
    return ("v2", frame.get("run_id"), frame.get("type"))


def _with_delta(frame: Dict[str, Any], text: str) -> Dict[str, Any]:
    updated = dict(frame)
    payload = dict(frame["payload"])
    payload["delta"] = text
    updated["payload"] = payload
    return updated


class StreamDeltaHoldback:
    """Hold at most one delta frame so a split value is seen whole.

    Frames leave in their original order with their original identity; only
    the text boundary between consecutive deltas of one stream moves. Invariant:
    the concatenated deltas of a stream equal the redacted concatenation of the
    source deltas. Any other frame flushes the held frame first, and callers
    must ``flush`` before ``done``, failure and cancellation frames. With an
    empty registry frames pass straight through.
    """

    def __init__(self, delta_key: DeltaKey, *, snapshot: Snapshot = _snapshot) -> None:
        self._delta_key = delta_key
        self._snapshot = snapshot
        self._key: Optional[Hashable] = None
        self._frame: Optional[Dict[str, Any]] = None
        self._text = ""
        self._covered_prefix = 0

    def push(self, frame: Dict[str, Any]) -> List[Dict[str, Any]]:
        key = self._delta_key(frame)
        if key is None:
            return [*self.flush(), frame]
        redactor = self._snapshot()
        if self._frame is None:
            if redactor.empty:
                return [frame]
            self._key, self._frame, self._text = key, frame, frame["payload"]["delta"]
            return []
        if key != self._key:
            released = self.flush()
            return [*released, *self.push(frame)]
        text, self._text, self._covered_prefix = redactor.redact_chat_prefix(
            self._text + frame["payload"]["delta"], covered_prefix=self._covered_prefix,
        )
        released = _with_delta(self._frame, text)
        self._frame = frame
        return [released]

    def flush(self) -> List[Dict[str, Any]]:
        if self._frame is None:
            return []
        text, _, _ = self._snapshot().redact_chat_prefix(
            self._text, covered_prefix=self._covered_prefix, final=True,
        )
        frame = self._frame
        self._key, self._frame, self._text = None, None, ""
        self._covered_prefix = 0
        return [_with_delta(frame, text)]


__all__ = [
    "REQUEST_SECRET_OPTION_KEYS",
    "StreamDeltaHoldback",
    "redact_registered_value",
    "redact_serialized_frame",
    "redact_stream_error_message",
    "v2_delta_key",
    "v4_delta_key",
]

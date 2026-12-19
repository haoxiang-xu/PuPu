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
from secret_scrub_registry import get_secret_scrub_registry, register_secret_values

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


def _snapshot() -> Redactor:
    return get_secret_scrub_registry().snapshot()


def register_request_secret_values(options: object) -> None:
    if not isinstance(options, dict):
        return
    values = [
        options.get(key)
        for key in REQUEST_SECRET_OPTION_KEYS
        if isinstance(options.get(key), str)
    ]
    if values:
        register_secret_values(values, source="provider")


def redact_serialized_frame(data: str, payload: object) -> str:
    """Redact registered values from ``data``, the JSON text of ``payload``.

    Variants are whole JSON-escaped strings, so a replacement stays inside a
    JSON string. Should a pathological value ever make the result invalid, the
    frame is rebuilt from a value-tree redaction rather than sent raw.
    """
    redactor = _snapshot()
    if redactor.empty:
        return data
    redacted = redactor.redact_text(data)
    if redacted is data or redacted == data:
        return data
    try:
        json.loads(redacted)
        return redacted
    except ValueError:
        return json.dumps(redactor.redact_value(payload), ensure_ascii=False, default=str)


def redact_registered_value(value: Any) -> Any:
    redactor = _snapshot()
    if redactor.empty:
        return value
    return redactor.redact_value(value)


def redact_stream_error_message(message: object) -> str:
    text = message if isinstance(message, str) else str(message)
    try:
        from custom_provider import redact_text as redact_credential_shapes
    except ImportError:  # pragma: no cover - the sidecar always ships it
        redact_credential_shapes = None
    redactor = _snapshot()
    if not redactor.empty:
        text = redactor.redact_text(text)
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

    def __init__(self, delta_key: DeltaKey) -> None:
        self._delta_key = delta_key
        self._key: Optional[Hashable] = None
        self._frame: Optional[Dict[str, Any]] = None
        self._text = ""

    def push(self, frame: Dict[str, Any]) -> List[Dict[str, Any]]:
        key = self._delta_key(frame)
        if key is None:
            return [*self.flush(), frame]
        redactor = _snapshot()
        if self._frame is None:
            if redactor.empty:
                return [frame]
            self._key, self._frame, self._text = key, frame, frame["payload"]["delta"]
            return []
        if key != self._key:
            released = self.flush()
            return [*released, *self.push(frame)]
        combined = redactor.redact_text(self._text + frame["payload"]["delta"])
        # Keep at least one character for the newer frame so no frame is ever
        # emptied by the boundary shift.
        hold = max(redactor.partial_suffix_length(combined), 1 if combined else 0)
        released = _with_delta(self._frame, combined[: len(combined) - hold])
        self._frame, self._text = frame, combined[len(combined) - hold:]
        return [released]

    def flush(self) -> List[Dict[str, Any]]:
        if self._frame is None:
            return []
        frame, text = self._frame, self._text
        self._key, self._frame, self._text = None, None, ""
        return [_with_delta(frame, _snapshot().redact_text(text))]


__all__ = [
    "REQUEST_SECRET_OPTION_KEYS",
    "StreamDeltaHoldback",
    "redact_registered_value",
    "redact_serialized_frame",
    "redact_stream_error_message",
    "register_request_secret_values",
    "v2_delta_key",
    "v4_delta_key",
]

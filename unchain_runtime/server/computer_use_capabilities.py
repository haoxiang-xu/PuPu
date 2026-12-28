"""Provider/model routing for the unified Computer toolkit.

This leaf module is the single backend authority for choosing a Computer wire
protocol.  It never falls back between providers: an unsupported or disabled
route is returned as unsupported and the toolkit is not mounted.
"""

from __future__ import annotations

import os
import re
from typing import Any, Dict

from computer_use_flag import (
    COMPUTER_USE_MODEL_PREFIXES,
    is_local_beta_enabled,
)

ANTHROPIC_PROTOCOL = "anthropic.computer_20251124"
ANTHROPIC_TOOLSET_PROTOCOL = "anthropic.computer_toolset_20260801"
COMPUTER_RECORDING_UNAVAILABLE = (
    "Computer Use for this model is unavailable with Context V2 recording. "
    "The recorded tool data does not yet use temporary Computer media storage."
)
OPENAI_PROTOCOL = "openai.responses.computer.v1"
LOCAL_PROTOCOL = "pupu.local.click3.v1"

OPENAI_COMPUTER_MODEL_PREFIXES = ("gpt-5.6",)
# GPT-6 family tiers whose model pages list Computer use (2026-12). Specialized
# variants such as gpt-6-cyber list no tools and stay unsupported.
_OPENAI_GPT6_COMPUTER_MODEL = re.compile(
    r"^gpt-6(?:\.\d+)?-(?:astra|sol|terra|luna)(?:$|[-@])"
)
# On the native Claude API these models accept only computer_toolset_20260801
# (no beta header); they must never inherit the legacy computer_20251124 tool
# through a broader prefix such as ``claude-sonnet-5``.
_ANTHROPIC_TOOLSET_ONLY_MODEL_PREFIXES = (
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
    "claude-fable-5-2",
)
LOCAL_COMPUTER_MODEL_PREFIXES = (
    "qwen3.5:4b",
    "llama3.2-vision:11b",
)

_PROVIDER_KILL_SWITCHES = {
    "anthropic": "PUPU_COMPUTER_USE_ANTHROPIC",
    "openai": "PUPU_COMPUTER_USE_OPENAI",
    "ollama": "PUPU_COMPUTER_USE_LOCAL",
}
_FALSE_VALUES = {"0", "false", "no", "off", "disabled"}


def _provider_enabled(provider: str) -> bool:
    env_name = _PROVIDER_KILL_SWITCHES.get(provider)
    if not env_name:
        return False
    return os.environ.get(env_name, "").strip().lower() not in _FALSE_VALUES


def _matches_prefix(model: str, prefixes: tuple[str, ...]) -> bool:
    normalized = str(model or "").strip().lower()
    return any(normalized.startswith(prefix) for prefix in prefixes)


def _unsupported(reason: str = "unsupported_model") -> Dict[str, Any]:
    return {
        "supported": False,
        "mode": "unsupported",
        "protocol": "",
        "stability": "stable",
        "reason": reason,
    }


def uses_anthropic_computer_toolset(tool: Any, provider: str) -> bool:
    """Identify an actual native Computer declaration on the selected provider."""
    return (
        provider == "anthropic"
        and getattr(tool, "name", None) == "computer"
        and tool.provider_native_specs.get(provider, {}).get("type") == "computer_toolset_20260801"
    )


def computer_tool_requires_temporary_storage(tool: Any, provider: str, model: str) -> bool:
    """Match native declarations on the routes newly added to Computer Use."""
    if provider == "anthropic":
        return uses_anthropic_computer_toolset(tool, provider)
    return (
        provider == "openai"
        and getattr(tool, "name", None) == "computer"
        and tool.provider_native_specs.get(provider, {}).get("type") == "computer"
        and _OPENAI_GPT6_COMPUTER_MODEL.match(model.strip().lower()) is not None
    )


def resolve_computer_use_capability(provider: str, model: str) -> Dict[str, Any]:
    """Return the strict Computer route for one provider/model pair."""
    normalized_provider = str(provider or "").strip().lower()
    normalized_model = str(model or "").strip().lower()
    if not _provider_enabled(normalized_provider):
        return _unsupported("provider_disabled")

    if normalized_provider == "anthropic":
        if _matches_prefix(normalized_model, _ANTHROPIC_TOOLSET_ONLY_MODEL_PREFIXES):
            return {
                "supported": True,
                "mode": "native",
                "protocol": ANTHROPIC_TOOLSET_PROTOCOL,
                "stability": "stable",
                "reason": "",
            }
        if not _matches_prefix(normalized_model, COMPUTER_USE_MODEL_PREFIXES):
            return _unsupported()
        return {
            "supported": True,
            "mode": "native",
            "protocol": ANTHROPIC_PROTOCOL,
            "stability": "stable",
            "reason": "",
        }

    if normalized_provider == "openai":
        if not (
            _matches_prefix(normalized_model, OPENAI_COMPUTER_MODEL_PREFIXES)
            or _OPENAI_GPT6_COMPUTER_MODEL.match(normalized_model)
        ):
            return _unsupported()
        return {
            "supported": True,
            "mode": "native",
            "protocol": OPENAI_PROTOCOL,
            "stability": "stable",
            "reason": "",
        }

    if normalized_provider == "ollama":
        if not _matches_prefix(normalized_model, LOCAL_COMPUTER_MODEL_PREFIXES):
            return _unsupported()
        candidate = {
            "supported": False,
            "mode": "local_beta",
            "protocol": LOCAL_PROTOCOL,
            "stability": "beta",
            "reason": "local_beta_disabled",
        }
        if not is_local_beta_enabled():
            return candidate
        try:
            from computer_use_probe import get_cached_probe

            probe = get_cached_probe(normalized_model)
        except Exception:
            probe = None
        if not probe or probe.get("supported") is not True:
            candidate["reason"] = (
                str((probe or {}).get("reason") or "probe_required")
            )
            return candidate
        candidate["supported"] = True
        candidate["reason"] = ""
        candidate["probe"] = {
            key: probe.get(key)
            for key in ("model", "digest", "checked_at", "expires_at")
            if probe.get(key) is not None
        }
        return candidate

    return _unsupported("unsupported_provider")


def model_supports_computer_use(provider: str, model: str) -> bool:
    return resolve_computer_use_capability(provider, model)["supported"] is True


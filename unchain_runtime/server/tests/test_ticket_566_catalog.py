"""#566: GPT-6.2 Astra/Sol and GPT-6.3 Astra through the real host.

The catalog, effort payloads and Kernel profiles all come from the installed
Unchain runtime; nothing here stubs the capability catalog. The renderer
fixture is exported from these same host answers, so the renderer test reads
the producer's own bytes rather than a hand-written shape.
"""
from __future__ import annotations

import json
import os
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import pytest

import app as host_app
import routes
import unchain_adapter as adapter
from unchain.providers import ModelTurnRequest, OpenAIModelIO
from unchain.skeleton.kernel_config import validate_kernel_config

ROOT = Path(__file__).resolve().parents[3]
FIXTURE = ROOT / "src/SERVICEs/__fixtures__/ticket_566_catalog.json"
MODELS = ("gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra")
EFFORTS = ["low", "medium", "high", "xhigh", "max"]
# `none` is rejected by GPT-6.2; `minimal` is undocumented for all three.
UNADMITTED_EFFORTS = ["none", "minimal", "invalid"]


def _host_catalog(model):
    with (
        mock.patch.object(adapter, "_fetch_ollama_models", return_value=[]),
        mock.patch.object(routes, "get_runtime_config",
                          return_value={"provider": "openai", "model": model}),
    ):
        response = host_app.create_app().test_client().get("/models/catalog")
    assert response.status_code == 200
    catalog = response.get_json()
    assert set(catalog) == {"active", "providers", "embedding_providers", "model_capabilities"}
    model_id = f"openai:{model}"
    assert model in catalog["providers"]["openai"]
    assert catalog["active"]["model_id"] == model_id
    return {
        "active": catalog["active"], "providers": {"openai": [model]},
        "embedding_providers": {},
        "model_capabilities": {model_id: catalog["model_capabilities"][model_id]},
    }


def test_real_host_catalog_and_efforts_match_renderer_fixture():
    actual = {}
    for model in MODELS:
        catalog = _host_catalog(model)
        model_id = f"openai:{model}"
        cap = catalog["model_capabilities"][model_id]
        assert cap["reasoning_efforts"] == EFFORTS
        assert cap["default_reasoning_effort"] == "medium"
        assert cap["max_context_window_tokens"] == 1_050_000
        # GPT-6.3 audio/video are not admitted by this ticket.
        assert cap["input_modalities"] == ["text", "image"]
        assert cap["computer_use"] == {
            "supported": True,
            "mode": "native",
            "protocol": "openai.responses.computer.v1",
            "stability": "stable",
            "reason": "",
        }
        assert adapter._parse_model_overrides({"model": model_id}) == {
            "provider": "openai", "model": model,
        }
        payloads = {}
        for effort in [*EFFORTS, *UNADMITTED_EFFORTS]:
            payload = adapter._build_payload(
                "openai", {"modelId": model_id, "reasoningEffort": effort}, model=model,
            )
            assert payload == {"reasoning": {"effort": effort if effort in EFFORTS else "medium"}}
            payloads[effort] = payload
        actual[model_id] = {"catalog": catalog, "payloads": payloads}
    if os.environ.get("TICKET566_EXPORT_FIXTURE") == "1":
        FIXTURE.write_text(json.dumps(actual, indent=2, sort_keys=True) + "\n")
    assert actual == json.loads(FIXTURE.read_text())


def test_provider_default_model_is_unchanged():
    assert adapter._provider_default_model("openai") == "gpt-5"


@pytest.mark.parametrize("model,effort", [(m, e) for m in MODELS for e in EFFORTS])
def test_real_host_effort_producer_reaches_strict_sdk_transport(model, effort):
    model_id = f"openai:{model}"
    payload = adapter._build_payload("openai", {
        "modelId": model_id, "reasoningEffort": effort, "temperature": 0.2, "maxTokens": 64,
    }, model=model)
    # Persisted old settings, unrecognized root extensions and the
    # persistent-reasoning surface are projected out before the wire.
    payload.update({
        "top_p": 0.3, "top_k": 4, "thinking": {"type": "disabled"}, "extension": True,
        "background": True,
    })
    sent = []

    @contextmanager
    def send(**wire):
        assert set(wire) == {"model", "input", "stream", "instructions", "max_output_tokens",
                             "truncation", "store", "include", "reasoning"}
        assert wire["model"] == model
        assert wire["reasoning"] == {"effort": effort}
        assert wire["max_output_tokens"] == 64
        assert wire["store"] is False
        assert wire["include"] == ["reasoning.encrypted_content"]
        sent.append(wire)
        yield iter([SimpleNamespace(type="response.completed", response=SimpleNamespace(
            id="resp-contract", usage={"input_tokens": 1, "output_tokens": 1},
            output=[{"type": "message", "role": "assistant",
                     "content": [{"type": "output_text", "text": "ok"}]}],
        ))])

    def factory(**_settings):
        return SimpleNamespace(responses=SimpleNamespace(create=send))

    result = OpenAIModelIO(model=model, api_key="fixture", client_factory=factory).fetch_turn(
        ModelTurnRequest(messages=[{"role": "user", "content": "hello"}], payload=payload,
                         emit_stream=True, callback=lambda _event: None),
    )
    assert result.final_text == "ok"
    assert len(sent) == 1


def test_kernel_profile_route_admits_the_new_models():
    response = host_app.create_app().test_client().get("/skeleton_kernel_profiles")
    assert response.status_code == 200
    payload = response.get_json()
    profiles = {profile["id"]: profile for profile in payload["profiles"]}
    unavailable = json.dumps(payload["unavailable"])
    for model in MODELS:
        profile = profiles[f"openai:{model}"]
        assert profile["model"] == model
        assert profile["provider"] == "openai"
        assert profile["protocol"] == "openai-responses"
        assert profile["context_window"] == 1_050_000
        assert profile["output_limit"] == 128_000
        assert profile["capabilities"]["images"] is True
        assert model not in unavailable
        admitted = validate_kernel_config({
            "schema_version": 1, "profile": profile, "prompt": "", "max_iterations": 1,
            "output_tokens": 1, "history": "root", "overflow": "error", "json_schema": None,
        })
        assert admitted["profile"] == profile

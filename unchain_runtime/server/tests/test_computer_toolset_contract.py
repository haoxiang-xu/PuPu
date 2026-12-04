"""#272 BC-272-01: PuPu ComputerToolkit -> Unchain -> Anthropic Messages wire.

Real producer (ComputerToolkit with the toolset protocol, fake hardware) and
real Unchain/Anthropic SDK stream parsing; the consumer is Unchain's strict
closed Messages validator plus exact key-set assertions on the sent request.
"""

from __future__ import annotations

import base64
import importlib
import json
import sys
from pathlib import Path
from unittest import mock

import anthropic
import pytest

SERVER_ROOT = Path(__file__).resolve().parents[1]
if str(SERVER_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVER_ROOT))

from computer_control import toolkit as toolkit_mod  # noqa: E402
from computer_control.toolkit import ComputerToolkit  # noqa: E402
from unchain.providers import AnthropicModelIO  # noqa: E402
from unchain.providers.message_contract import validate_anthropic_messages  # noqa: E402
from unchain.runtime import build_runtime_loop  # noqa: E402

httpx = importlib.import_module(next(
    base.__module__.split(".")[0]
    for base in anthropic.DefaultHttpxClient.__mro__
    if base.__name__ == "Client"
    and base.__module__.split(".")[0] in {"httpx", "httpx2"}
))

_PNG = b"\x89PNG-toolset-contract"


class _Shot:
    png_bytes = _PNG
    model_width = 1512
    model_height = 982


class _Controller:
    def __init__(self):
        self._last_scale_map = None
        self.acts = []

    def capabilities(self, refresh=False):
        return {"platform": "macos", "screenshot": True, "injection": True,
                "caveats": [], "degradation_reason": None}

    def screenshot(self, max_long_edge=None):
        self._last_scale_map = object()
        return _Shot()

    def act(self, action, **params):
        self.acts.append((action, params))
        return {"ok": True, "action": action, "coordinate_space": "logical", "caveats": []}

    def release_all(self):
        pass


def _sse(events):
    return b"".join(
        f"event: {e['type']}\ndata: {json.dumps(e)}\n\n".encode() for e in events
    )


def _start(message_id):
    return {"type": "message_start", "message": {
        "id": message_id, "type": "message", "role": "assistant",
        "model": "claude-opus-5-5", "content": [], "stop_reason": None,
        "stop_sequence": None, "usage": {"input_tokens": 5, "output_tokens": 0}}}


def _members_turn(members):
    events = [_start("msg_members")]
    for index, (call_id, name, member_input) in enumerate(members):
        events += [
            {"type": "content_block_start", "index": index, "content_block": {
                "type": "tool_use", "id": call_id, "name": name,
                "toolset_name": "computer", "input": {}}},
            {"type": "content_block_delta", "index": index, "delta": {
                "type": "input_json_delta", "partial_json": json.dumps(member_input)}},
            {"type": "content_block_stop", "index": index},
        ]
    events += [
        {"type": "message_delta", "delta": {"stop_reason": "tool_use", "stop_sequence": None},
         "usage": {"output_tokens": 9}},
        {"type": "message_stop"},
    ]
    return _sse(events)


def _done_turn():
    return _sse([
        _start("msg_done"),
        {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
        {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "ok"}},
        {"type": "content_block_stop", "index": 0},
        {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None},
         "usage": {"output_tokens": 1}},
        {"type": "message_stop"},
    ])


def _run(members, *, approve=True):
    observed = []
    bodies = [_members_turn(members), _done_turn()]

    def handler(request):
        body = json.loads(request.content)
        body["__beta__"] = request.headers.get("anthropic-beta")
        observed.append(body)
        return httpx.Response(200, headers={"content-type": "text/event-stream"},
                              content=bodies.pop(0))

    def client_factory(**kwargs):
        return anthropic.Anthropic(**kwargs, http_client=anthropic.DefaultHttpxClient(
            transport=httpx.MockTransport(handler)))

    controller = _Controller()
    with mock.patch.object(toolkit_mod, "_probe_display_geometry", return_value=(1512, 982)):
        toolkit = ComputerToolkit(
            controller=controller,
            provider="anthropic",
            protocol="anthropic.computer_toolset_20260801",
        )
    confirmations = []

    def on_tool_confirm(request):
        confirmations.append(request)
        return {"approved": approve}

    loop = build_runtime_loop(model_io=AnthropicModelIO(
        model="claude-opus-5-5", api_key="fixture", client_factory=client_factory))
    result = loop.run(
        [{"role": "user", "content": "use the computer"}],
        provider="anthropic", model="claude-opus-5-5", toolkit=toolkit,
        max_iterations=3, on_tool_confirm=on_tool_confirm,
    )
    return result, observed, controller, confirmations


def _description(request):
    return str(getattr(request, "description", "") or "")


def test_real_toolkit_round_trip_matches_the_closed_toolset_wire():
    result, observed, controller, confirmations = _run([
        ("toolu_shot", "screenshot", {}),
        ("toolu_click", "left_click", {"coordinate": [100, 200], "text": "cmd"}),
        ("toolu_type", "type", {"text": "hello world"}),
    ])

    assert result.status == "completed"
    assert observed[0]["tools"] == [{
        "type": "computer_toolset_20260801",
        "configs": {"zoom": {"enabled": False}},
        "cache_control": {"type": "ephemeral"},
    }]
    assert observed[0]["__beta__"] is None and observed[1]["__beta__"] is None

    assistant, results = observed[1]["messages"][-2:]
    uses = [b for b in assistant["content"] if b["type"] == "tool_use"]
    assert [set(b) for b in uses] == [{"type", "id", "name", "toolset_name", "input"}] * 3
    assert [(b["name"], b["input"]) for b in uses] == [
        ("screenshot", {}),
        ("left_click", {"coordinate": [100, 200], "text": "cmd"}),
        ("type", {"text": "hello world"}),
    ]
    tool_results = [b for b in results["content"] if b["type"] == "tool_result"]
    assert [b["toolset_name"] for b in tool_results] == ["computer"] * 3
    assert all("is_error" not in b for b in tool_results)
    image = tool_results[0]["content"][1]
    assert image["type"] == "image"
    assert base64.b64decode(image["source"]["data"]) == _PNG
    validate_anthropic_messages(observed[1]["messages"])

    # Hardware saw the member semantics, including the held modifier.
    assert controller.acts == [
        ("left_click", {"coordinate": [100, 200], "keys": ["cmd"]}),
        ("type", {"text": "hello world"}),
    ]
    # Read-only screenshot is exempt; each mutating member is confirmed once.
    # The user-facing description reports only the typed length (the SSE
    # boundary redacts the in-process arguments; see the adapter tests).
    assert len(confirmations) == 2
    assert _description(confirmations[1]) == "Model wants to type 11 characters."
    assert confirmations[1].arguments["toolset_name"] == "computer"


def test_denied_member_skips_the_rest_of_the_turn_without_input():
    result, observed, controller, confirmations = _run(
        [
            ("toolu_click", "left_click", {"coordinate": [1, 1]}),
            ("toolu_type", "type", {"text": "never typed"}),
        ],
        approve=False,
    )

    assert result.status == "completed"
    assert controller.acts == []
    assert len(confirmations) == 1  # the skipped member is never offered
    tool_results = [
        b for b in observed[1]["messages"][-1]["content"] if b["type"] == "tool_result"
    ]
    assert [b["is_error"] for b in tool_results] == [True, True]
    assert tool_results[1]["content"] == [{
        "type": "text",
        "text": "Not executed: an earlier computer action in this turn failed.",
    }]
    validate_anthropic_messages(observed[1]["messages"])


@pytest.mark.parametrize("member", ["zoom", "unknown_member"])
def test_unsupported_member_is_an_error_result_not_a_crash(member):
    result, observed, controller, _ = _run([("toolu_x", member, {})])
    assert result.status == "completed"
    block = [
        b for b in observed[1]["messages"][-1]["content"] if b["type"] == "tool_result"
    ][0]
    assert block["is_error"] is True and block["toolset_name"] == "computer"
    assert controller.acts == []

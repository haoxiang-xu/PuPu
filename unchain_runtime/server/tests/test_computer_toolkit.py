"""C2 unit tests for ComputerToolkit: native-spec production, beta aggregation,
action dispatch/translation, capability degradation, and the S0 image-block
redaction contract. All hardware is mocked — no real screenshot or injection.
"""

from __future__ import annotations

import base64
import sys
import unittest
from pathlib import Path
from unittest import mock

SERVER_ROOT = Path(__file__).resolve().parents[1]
if str(SERVER_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVER_ROOT))

from computer_control import toolkit as toolkit_mod
from computer_control.toolkit import ComputerToolkit


def _caps(screenshot=True, injection=True, caveats=None, degradation_reason=None):
    return {
        "platform": "macos",
        "screenshot": screenshot,
        "injection": injection,
        "caveats": list(caveats or []),
        "degradation_reason": degradation_reason,
    }


class _FakeScreenshot:
    def __init__(self, png_bytes, w, h):
        self.png_bytes = png_bytes
        self.model_width = w
        self.model_height = h


class FakeController:
    """Stand-in for C1 ComputerController with recorded calls."""

    def __init__(self, caps, *, screenshot_result=None):
        self._caps = caps
        self._last_scale_map = None
        self.act_calls = []
        self.screenshot_calls = []
        self._screenshot_result = screenshot_result or _FakeScreenshot(
            b"\x89PNGfake", 1512, 982
        )

    def capabilities(self, refresh=False):
        return self._caps

    def screenshot(self, max_long_edge=None):
        self.screenshot_calls.append(max_long_edge)
        self._last_scale_map = object()  # a screenshot was taken
        return self._screenshot_result

    def act(self, action, **params):
        self.act_calls.append((action, params))
        return {
            "ok": True,
            "action": action,
            "coordinate_space": "logical",
            "caveats": [],
        }


def _make_toolkit(caps, *, geometry=(1512, 982), controller=None, **kwargs):
    ctrl = controller or FakeController(caps)
    with mock.patch.object(
        toolkit_mod, "_probe_display_geometry", return_value=geometry
    ):
        tk = ComputerToolkit(controller=ctrl, **kwargs)
    return tk, ctrl


class NativeSpecTests(unittest.TestCase):
    def test_native_spec_and_beta_declared_when_screenshot_capable(self):
        tk, _ = _make_toolkit(_caps())
        tool = tk.get("computer")
        self.assertIsNotNone(tool)
        spec = tool.provider_native_specs.get("anthropic")
        self.assertEqual(spec["type"], "computer_20251124")
        self.assertEqual(spec["name"], "computer")
        self.assertEqual(spec["display_width_px"], 1512)
        self.assertEqual(spec["display_height_px"], 982)
        self.assertEqual(
            tool.required_betas.get("anthropic"), ["computer-use-2025-11-24"]
        )

    def test_to_provider_json_short_circuits_to_native_spec(self):
        tk, _ = _make_toolkit(_caps())
        payloads = tk.to_provider_json("anthropic")
        self.assertEqual(len(payloads), 1)
        self.assertEqual(payloads[0]["type"], "computer_20251124")
        # OpenAI uses its own built-in Computer tool, not a generic function.
        openai_payload = tk.to_provider_json("openai")[0]
        self.assertEqual(openai_payload, {"type": "computer"})
        ollama_payload = tk.to_provider_json("ollama")[0]
        self.assertEqual(ollama_payload["type"], "function")
        self.assertEqual(ollama_payload["function"]["name"], "computer")
        self.assertEqual(
            ollama_payload["function"]["parameters"]["required"],
            ["actions"],
        )

    def test_beta_aggregation(self):
        tk, _ = _make_toolkit(_caps())
        self.assertEqual(tk.required_betas("anthropic"), ["computer-use-2025-11-24"])
        self.assertEqual(tk.required_betas("openai"), [])

    def test_display_dims_budget_boundary(self):
        # Retina logical below the 1568 budget: budget = long edge (1512).
        tk, _ = _make_toolkit(_caps(), geometry=(1512, 982))
        spec = tk.get("computer").provider_native_specs["anthropic"]
        self.assertEqual((spec["display_width_px"], spec["display_height_px"]), (1512, 982))
        self.assertEqual(tk._screenshot_budget, 1512)

    def test_display_dims_downscaled_above_budget(self):
        # 1920 long edge > 1568 budget: declared scales to the 1568 budget.
        tk, _ = _make_toolkit(_caps(), geometry=(1920, 1080))
        spec = tk.get("computer").provider_native_specs["anthropic"]
        self.assertEqual(spec["display_width_px"], 1568)
        self.assertEqual(spec["display_height_px"], 882)
        self.assertEqual(tk._screenshot_budget, 1568)

    def test_construction_takes_no_screenshot(self):
        # Lazy: constructing the toolkit must never grab (TCC red line).
        _tk, ctrl = _make_toolkit(_caps())
        self.assertEqual(ctrl.screenshot_calls, [])


class DispatchTests(unittest.TestCase):
    def test_screenshot_returns_text_first_then_image_block(self):
        ctrl = FakeController(_caps(), screenshot_result=_FakeScreenshot(b"PNGDATA", 1512, 982))
        tk, _ = _make_toolkit(_caps(), controller=ctrl)
        result = tk.execute("computer", {"action": "screenshot"})
        blocks = result["content_blocks"]
        # Contract: text block FIRST, image block SECOND.
        self.assertEqual(blocks[0]["type"], "text")
        image = blocks[1]
        self.assertEqual(image["type"], "image")
        self.assertEqual(image["media_type"], "image/png")
        self.assertEqual(base64.b64decode(image["data_b64"]), b"PNGDATA")
        self.assertEqual((image["width"], image["height"]), (1512, 982))
        # screenshot captured with the pinned budget, not the raw default
        self.assertEqual(ctrl.screenshot_calls, [tk._screenshot_budget])

    def test_wait_really_sleeps_and_is_capped(self):
        tk, _ = _make_toolkit(_caps())
        with mock.patch.object(toolkit_mod.time, "sleep") as slept:
            result = tk.execute("computer", {"action": "wait", "duration": 2})
        slept.assert_called_once_with(2.0)
        self.assertTrue(result["ok"])
        # Atomic validation rejects a duration above the protocol maximum.
        with mock.patch.object(toolkit_mod.time, "sleep") as slept:
            invalid = tk.execute("computer", {"action": "wait", "duration": 999})
        slept.assert_not_called()
        self.assertFalse(invalid["ok"])
        self.assertIn("invalid_duration", invalid["caveats"])
        # default when unspecified
        with mock.patch.object(toolkit_mod.time, "sleep") as slept:
            tk.execute("computer", {"action": "wait"})
        slept.assert_called_once_with(1.0)

    def test_tool_is_always_load(self):
        tk, _ = _make_toolkit(_caps())
        self.assertTrue(tk.get("computer").always_load)

    def test_hold_key_is_supported(self):
        tk, ctrl = _make_toolkit(_caps())
        result = tk.execute("computer", {"action": "hold_key", "text": "shift"})
        self.assertTrue(result["ok"])
        self.assertEqual(ctrl.act_calls[0][0], "hold_key")

    def test_left_click_forwards_coordinate_to_controller(self):
        ctrl = FakeController(_caps())
        tk, _ = _make_toolkit(_caps(), controller=ctrl)
        ctrl._last_scale_map = object()  # pretend a screenshot happened
        result = tk.execute("computer", {"action": "left_click", "coordinate": [100, 200]})
        self.assertTrue(result["ok"])
        self.assertEqual(ctrl.act_calls[0][0], "left_click")
        self.assertEqual(ctrl.act_calls[0][1]["coordinate"], [100, 200])

    def test_mouse_move_alias_translates_to_move(self):
        ctrl = FakeController(_caps())
        tk, _ = _make_toolkit(_caps(), controller=ctrl)
        ctrl._last_scale_map = object()
        tk.execute("computer", {"action": "mouse_move", "coordinate": [5, 6]})
        self.assertEqual(ctrl.act_calls[0][0], "move")

    def test_unsupported_action_reported_not_raised(self):
        tk, ctrl = _make_toolkit(_caps())
        result = tk.execute("computer", {"action": "zoom"})
        self.assertFalse(result["ok"])
        self.assertIn("unsupported_action", result["caveats"])
        self.assertEqual(ctrl.act_calls, [])

    def test_no_screenshot_caveat_before_first_capture(self):
        ctrl = FakeController(_caps())
        tk, _ = _make_toolkit(_caps(), controller=ctrl)
        # _last_scale_map is None → the whole batch is rejected pre-dispatch.
        result = tk.execute("computer", {"action": "left_click", "coordinate": [1, 2]})
        self.assertIn("screenshot_required", result["caveats"])
        self.assertEqual(ctrl.act_calls, [])

    def test_controller_error_becomes_structured_result(self):
        class BoomController(FakeController):
            def act(self, action, **params):
                err = RuntimeError("boom")
                err.code = "invalid_coordinate"
                err.message = "bad coord"
                raise err

        ctrl = BoomController(_caps())
        tk, _ = _make_toolkit(_caps(), controller=ctrl)
        ctrl._last_scale_map = object()
        result = tk.execute("computer", {"action": "left_click", "coordinate": [1, 2]})
        self.assertFalse(result["ok"])
        self.assertEqual(result["result"], "bad coord")
        self.assertIn("invalid_coordinate", result["caveats"])

    def test_openai_batch_executes_in_order_then_returns_fresh_screenshot(self):
        ctrl = FakeController(_caps(), screenshot_result=_FakeScreenshot(b"AFTER", 1512, 982))
        tk, _ = _make_toolkit(_caps(), controller=ctrl)
        ctrl._last_scale_map = object()
        result = tk.execute(
            "computer",
            {
                "provider": "openai",
                "protocol": "openai.responses.computer.v1",
                "actions": [
                    {"type": "click", "button": "left", "x": 10, "y": 20},
                    {"type": "type", "text": "hello"},
                ],
            },
        )
        self.assertEqual([call[0] for call in ctrl.act_calls], ["left_click", "type"])
        self.assertEqual(result["schema"], "pupu.computer.actions")
        self.assertEqual(result["action_count"], 2)
        self.assertEqual(base64.b64decode(result["content_blocks"][1]["data_b64"]), b"AFTER")
        self.assertEqual(result["results"][-1]["result"], "screenshot captured")
        self.assertNotIn("content_blocks", result["results"][-1])
        self.assertNotIn("data_b64", repr(result["results"]))

    def test_ollama_batch_uses_same_executor_and_returns_fresh_screenshot(self):
        ctrl = FakeController(_caps(), screenshot_result=_FakeScreenshot(b"LOCAL", 1512, 982))
        tk, _ = _make_toolkit(
            _caps(),
            controller=ctrl,
            provider="ollama",
            protocol="pupu.local.click3.v1",
        )
        result = tk.execute(
            "computer",
            {
                "actions": [{"type": "type", "text": "hello"}],
            },
        )
        self.assertEqual(ctrl.act_calls[0][0], "type")
        self.assertEqual(base64.b64decode(result["content_blocks"][1]["data_b64"]), b"LOCAL")
        self.assertEqual(result["protocol"], "pupu.local.click3.v1")


class DegradationTests(unittest.TestCase):
    def test_no_native_spec_when_screenshot_incapable(self):
        caps = _caps(screenshot=False, injection=False, degradation_reason="Wayland")
        tk, _ = _make_toolkit(caps, geometry=None)
        tool = tk.get("computer")
        self.assertEqual(tool.provider_native_specs, {})
        self.assertEqual(tool.required_betas, {})
        # anthropic falls back to a generic function schema
        self.assertNotEqual(
            tk.to_provider_json("anthropic")[0].get("type"), "computer_20251124"
        )

    def test_screenshot_action_reports_unavailable(self):
        caps = _caps(screenshot=False, injection=False, degradation_reason="Wayland")
        tk, _ = _make_toolkit(caps, geometry=None)
        result = tk.execute("computer", {"action": "screenshot"})
        self.assertFalse(result["ok"])
        self.assertIn("screenshot_unavailable", result["caveats"])

    def test_injection_unavailable_rejects_clicks(self):
        caps = _caps(screenshot=True, injection=False)
        tk, ctrl = _make_toolkit(caps)
        ctrl._last_scale_map = object()
        result = tk.execute("computer", {"action": "left_click", "coordinate": [1, 1]})
        self.assertFalse(result["ok"])
        self.assertIn("injection_unavailable", result["caveats"])
        self.assertEqual(ctrl.act_calls, [])

    def test_windows_uipi_caveat_flows_into_results(self):
        caps = _caps(caveats=["uipi_may_block"])
        tk, _ = _make_toolkit(caps)
        result = tk.execute("computer", {"action": "screenshot"})
        self.assertIn("uipi_may_block", result["caveats"])


class RedactionContractTests(unittest.TestCase):
    """The fail-closed red line, verified at the toolkit's own output shape."""

    def test_screenshot_result_redacts_to_reference_marker(self):
        from unchain.tools.messages import redact_result_image_data

        ctrl = FakeController(_caps(), screenshot_result=_FakeScreenshot(b"BIGIMAGE", 10, 10))
        tk, _ = _make_toolkit(_caps(), controller=ctrl)
        result = tk.execute("computer", {"action": "screenshot"})
        image = result["content_blocks"][1]  # text-first, image-second
        self.assertIn("data_b64", image)

        redact_result_image_data(result)
        image = result["content_blocks"][1]
        self.assertNotIn("data_b64", image)
        self.assertTrue(image["data_omitted"])
        self.assertGreater(image["byte_len"], 0)
        # non-image metadata survives so the frontend can render a placeholder
        self.assertEqual(image["type"], "image")
        self.assertEqual(image["media_type"], "image/png")


if __name__ == "__main__":
    unittest.main()


class AnthropicToolsetTests(unittest.TestCase):
    """#272: Claude 5.5 / Fable 5.2 use computer_toolset_20260801."""

    _PROTOCOL = "anthropic.computer_toolset_20260801"

    def _toolkit(self):
        return _make_toolkit(_caps(), provider="anthropic", protocol=self._PROTOCOL)

    def test_toolset_spec_is_nameless_sizeless_and_needs_no_beta(self):
        tk, _ = self._toolkit()
        self.assertEqual(
            tk.to_provider_json("anthropic"),
            [{"type": "computer_toolset_20260801", "configs": {"zoom": {"enabled": False}}}],
        )
        self.assertEqual(tk.required_betas("anthropic"), [])
        # The spec is a copy: mutating one toolkit cannot leak into another.
        tk.get("computer").provider_native_specs["anthropic"]["configs"]["zoom"]["enabled"] = True
        other, _ = self._toolkit()
        self.assertFalse(
            other.to_provider_json("anthropic")[0]["configs"]["zoom"]["enabled"]
        )

    def test_legacy_protocol_keeps_the_legacy_spec(self):
        tk, _ = _make_toolkit(
            _caps(), provider="anthropic", protocol="anthropic.computer_20251124"
        )
        self.assertEqual(tk.to_provider_json("anthropic")[0]["type"], "computer_20251124")
        self.assertEqual(tk.required_betas("anthropic"), ["computer-use-2025-11-24"])

    def test_context_v2_recording_rejects_new_native_toolset_before_mounting(self):
        from types import SimpleNamespace
        import unchain_adapter

        class ToolkitMountReached(Exception):
            pass

        def mount_toolkit(*, tools):
            self.assertEqual(tools, (toolkit,))
            raise ToolkitMountReached

        for provider, model, protocol, mode, blocked in (
            ("anthropic", "claude-opus-5-5", self._PROTOCOL, "active", True),
            ("anthropic", "claude-opus-5-5", self._PROTOCOL, "shadow", True),
            ("anthropic", "claude-opus-5-5", self._PROTOCOL, "off", False),
            ("anthropic", "claude-sonnet-5", "anthropic.computer_20251124", "active", False),
            ("anthropic", "claude-sonnet-5", "anthropic.computer_20251124", "shadow", False),
            ("openai", "gpt-6.2-sol", "openai.responses.computer.v1", "active", True),
            ("openai", "gpt-6-astra", "openai.responses.computer.v1", "shadow", True),
            ("openai", "gpt-6.1-terra", "openai.responses.computer.v1", "off", False),
            ("openai", "gpt-5.6", "openai.responses.computer.v1", "active", False),
        ):
            with self.subTest(provider=provider, model=model, mode=mode):
                toolkit, _ = _make_toolkit(_caps(), provider=provider, protocol=protocol)
                expected = RuntimeError if blocked else ToolkitMountReached
                with mock.patch.object(
                    unchain_adapter, "_memory_v2_admission_from_options",
                    return_value=SimpleNamespace(
                        is_active=mode == "active", is_shadow=mode == "shadow",
                    ),
                ), self.assertRaises(expected) as raised:
                    unchain_adapter._build_developer_agent(
                        UnchainAgent=mock.Mock(),
                        ToolsModule=mount_toolkit,
                        MemoryModule=mock.Mock(),
                        PoliciesModule=mock.Mock(),
                        provider=provider,
                        model=model,
                        api_key="fixture",
                        max_iterations=1,
                        toolkits=[toolkit],
                        memory_manager=None,
                        context_memory_v2_modules=(object(),) if mode != "off" else (),
                        official_context_v2_active=mode == "active",
                    )
                if blocked:
                    self.assertIn("unavailable with Context V2 recording", str(raised.exception))

    def _call(self, tk, **arguments):
        return tk.execute("computer", {**arguments, "toolset_name": "computer"})

    def test_member_with_modifier_text_holds_the_modifiers(self):
        tk, ctrl = self._toolkit()
        self._call(tk, action="screenshot")
        result = self._call(tk, action="left_click", coordinate=[10, 20], text="ctrl+shift")
        self.assertTrue(result["ok"])
        action, params = ctrl.act_calls[-1]
        self.assertEqual(action, "left_click")
        self.assertEqual(params["coordinate"], [10, 20])
        self.assertEqual(params["keys"], ["ctrl", "shift"])

    def test_scroll_member_uses_modifier_text_not_typed_text(self):
        tk, ctrl = self._toolkit()
        self._call(tk, action="screenshot")
        self._call(
            tk, action="scroll", coordinate=[5, 5],
            scroll_direction="down", scroll_amount=3, text="shift",
        )
        action, params = ctrl.act_calls[-1]
        self.assertEqual(action, "scroll")
        self.assertEqual(params["keys"], ["shift"])

    def test_key_repeat_presses_the_combo_repeat_times(self):
        tk, ctrl = self._toolkit()
        result = self._call(tk, action="key", text="Down", repeat=3)
        self.assertTrue(result["ok"])
        self.assertEqual(ctrl.act_calls, [("key", {"text": "Down"})] * 3)

    def test_closed_tool_argument_schema_accepts_repeat_and_numeric_coordinates(self):
        from unchain.kernel.types import ToolCall
        from unchain.tools.confirmation import normalize_tool_arguments

        tk, _ = self._toolkit()
        schema = tk.get("computer").to_json()["parameters"]
        self.assertFalse(schema["additionalProperties"])
        self.assertNotIn("repeat", schema["required"])
        cases = [
            {"action": "key", "text": "Down", "repeat": 3},
            {
                "action": "left_click_drag",
                "start_coordinate": [10, 20],
                "coordinate": [30, 40],
            },
        ]
        for arguments in cases:
            with self.subTest(action=arguments["action"]):
                validated = normalize_tool_arguments(
                    toolkit=tk,
                    tool_call=ToolCall(call_id="call-1", name="computer", arguments=arguments),
                    validate_schema=True,
                )
                self.assertEqual(validated, arguments)

    def test_approval_describes_key_repeat_and_held_modifiers(self):
        tk, ctrl = self._toolkit()
        ctrl._last_scale_map = object()
        resolver = tk.get("computer").confirmation_resolver
        cases = [
            ({"action": "key", "text": "Down", "repeat": 3}, "Down 3 times"),
            (
                {"action": "left_click", "coordinate": [10, 20], "text": "ctrl+shift"},
                "while holding ctrl+shift",
            ),
            (
                {
                    "action": "left_click_drag",
                    "start_coordinate": [10, 20],
                    "coordinate": [30, 40],
                    "text": "shift",
                },
                "while holding shift",
            ),
            (
                {
                    "action": "scroll",
                    "scroll_direction": "down",
                    "scroll_amount": 3,
                    "text": "ctrl",
                },
                "while holding ctrl",
            ),
        ]
        for arguments, description in cases:
            with self.subTest(action=arguments["action"]):
                policy = resolver(arguments, None)
                self.assertTrue(policy["requires_confirmation"])
                self.assertIn(description, policy["description"])

    def test_key_repeat_out_of_range_fails_closed_without_input(self):
        tk, ctrl = self._toolkit()
        for repeat in (0, 101, 2.5, True, "3"):
            result = self._call(tk, action="key", text="Down", repeat=repeat)
            self.assertFalse(result["ok"], repeat)
            self.assertIn("invalid_repeat", result["caveats"])
        self.assertEqual(ctrl.act_calls, [])

    def test_mouse_down_up_and_cursor_position_members(self):
        tk, ctrl = self._toolkit()
        self._call(tk, action="left_mouse_down")
        self._call(tk, action="left_mouse_up")
        self._call(tk, action="cursor_position")
        self.assertEqual(
            [call[0] for call in ctrl.act_calls],
            ["mouse_button", "mouse_button", "cursor_position"],
        )

    def test_typed_text_member_still_requires_confirmation_without_leaking_text(self):
        tk, _ = self._toolkit()
        policy = tk.get("computer").confirmation_resolver(
            {"action": "type", "text": "secret words", "toolset_name": "computer"},
            None,
        )
        self.assertTrue(policy["requires_confirmation"])
        self.assertNotIn("secret", policy["description"])
        self.assertIn("12 characters", policy["description"])

    def test_read_only_members_skip_confirmation(self):
        tk, _ = self._toolkit()
        resolver = tk.get("computer").confirmation_resolver
        for action in ("screenshot", "cursor_position"):
            policy = resolver({"action": action, "toolset_name": "computer"}, None)
            self.assertFalse(policy["requires_confirmation"], action)

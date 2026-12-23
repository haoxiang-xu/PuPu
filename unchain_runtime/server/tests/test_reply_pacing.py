"""#642: opt-in conversational reply pacing.

The pacing block is appended to the user-facing chat agent's instructions iff
the renderer sends ``reply_pacing: true``. Every other value, and every agent
that is not the chat agent (workflow steps build their own agents without the
flag), keeps byte-identical instructions. The switch also rides the durable
resume record so a resumed run rebuilds the same instructions.
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock

SERVER_ROOT = Path(__file__).resolve().parents[1]
if str(SERVER_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVER_ROOT))

import durable_interaction_host as host  # noqa: E402
import reply_pacing  # noqa: E402
import unchain_adapter as adapter  # noqa: E402

_OPEN_TAG = "<reply_pacing>"


class _FakeModule:
    def __init__(self, **kwargs):
        self.kwargs = kwargs


class _FakeAgent:
    def __init__(self, **kwargs):
        self.kwargs = kwargs
        for key, value in kwargs.items():
            if not hasattr(self, key):
                setattr(self, key, value)


def _build(**extra):
    return adapter._build_developer_agent(
        UnchainAgent=_FakeAgent,
        ToolsModule=_FakeModule,
        MemoryModule=_FakeModule,
        PoliciesModule=_FakeModule,
        provider="anthropic",
        model="claude-opus-4-8",
        api_key="",
        max_iterations=10,
        toolkits=[],
        memory_manager=None,
        options={},
        **extra,
    )


def _custom_provider():
    return {
        "id": "sap-hyperspace",
        "display_name": "SAP Hyperspace",
        "protocol": "anthropic",
        "base_url": "http://localhost:6655/anthropic",
        "auth": {"mode": "x-api-key"},
        "models": [
            {
                "id": "anthropic--claude-4.5-haiku",
                "capabilities": {
                    "max_context_window_tokens": 200000,
                    "supports_tools": True,
                },
            }
        ],
    }


def _create(extra_options):
    import recipe_loader

    options = {
        "modelId": "custom.sap-hyperspace:anthropic--claude-4.5-haiku",
        "custom_provider": _custom_provider(),
        "custom_provider_api_key": "hs-secret",
        **extra_options,
    }
    with mock.patch.object(adapter, "_UnchainAgent", _FakeAgent), mock.patch.object(
        adapter, "_load_recipe_from_options", return_value=None
    ), mock.patch.object(
        adapter, "_build_requested_toolkits", return_value=[]
    ), mock.patch.object(
        adapter,
        "_resolve_memory_runtime",
        return_value=({"requested": False, "available": False, "reason": ""}, None),
    ), mock.patch.object(recipe_loader, "load_recipe", return_value=None):
        return adapter._create_agent(options)


class OptionParsingTests(unittest.TestCase):
    def test_only_boolean_true_enables(self):
        self.assertTrue(reply_pacing.reply_pacing_enabled({"reply_pacing": True}))
        self.assertTrue(reply_pacing.reply_pacing_enabled({"replyPacing": True}))
        for value in (False, None, "true", 1, "1", {}, []):
            with self.subTest(value=value):
                self.assertFalse(
                    reply_pacing.reply_pacing_enabled({"reply_pacing": value})
                )
        self.assertFalse(reply_pacing.reply_pacing_enabled({}))
        self.assertFalse(reply_pacing.reply_pacing_enabled(None))
        self.assertFalse(reply_pacing.reply_pacing_enabled("reply_pacing"))

    def test_snake_case_key_wins_over_camel_case(self):
        self.assertFalse(
            reply_pacing.reply_pacing_enabled(
                {"reply_pacing": False, "replyPacing": True}
            )
        )


class BuildDeveloperAgentTests(unittest.TestCase):
    def test_default_is_byte_identical_to_flag_off(self):
        self.assertEqual(
            _build().instructions, _build(reply_pacing=False).instructions
        )
        self.assertNotIn(_OPEN_TAG, _build().instructions)

    def test_flag_on_appends_block_after_base_instructions(self):
        base = _build().instructions
        paced = _build(reply_pacing=True).instructions
        self.assertTrue(paced.startswith(base))
        self.assertTrue(paced.rstrip().endswith("</reply_pacing>"))
        self.assertIn(reply_pacing.REPLY_PACING_PROMPT, paced)

    def test_prompt_names_the_renderer_marker(self):
        self.assertEqual(reply_pacing.REPLY_PACING_MARKER, "<!-- msg -->")
        self.assertIn(
            f"contains only {reply_pacing.REPLY_PACING_MARKER}",
            reply_pacing.REPLY_PACING_PROMPT,
        )


class CreateAgentWiringTests(unittest.TestCase):
    def test_renderer_option_reaches_chat_agent_instructions(self):
        self.assertIn(_OPEN_TAG, _create({"reply_pacing": True}).instructions)

    def test_absent_or_non_boolean_option_leaves_instructions_unchanged(self):
        baseline = _create({}).instructions
        self.assertNotIn(_OPEN_TAG, baseline)
        self.assertEqual(_create({"reply_pacing": "true"}).instructions, baseline)
        self.assertEqual(_create({"reply_pacing": False}).instructions, baseline)


class DurableResumeTests(unittest.TestCase):
    def test_switch_survives_the_resume_allowlist(self):
        stable = host._stable_resume_options(
            {"reply_pacing": True, "openai_api_key": "sk-secret"}
        )
        self.assertEqual(stable, {"reply_pacing": True})


if __name__ == "__main__":
    unittest.main()

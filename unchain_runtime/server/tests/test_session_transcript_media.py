"""F3 (SEC-001 P2, /守 MEDIUM) tests: tool-result image base64 must never land in
the on-disk session transcript, while transcript replay/resume stays intact.

Covers the hard red line (no base64 in the persisted JSON — messages AND the
nested execution_checkpoint transcript), round-trip re-hydration within the media
TTL, and graceful text-placeholder degradation when the media has expired.
"""

from __future__ import annotations

import base64
import copy
import inspect
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SERVER_ROOT = Path(__file__).resolve().parents[1]
if str(SERVER_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVER_ROOT))

import session_transcript_media as stm

# A recognisably "long" base64 payload (2 KB of bytes) so a substring assertion
# is unambiguous.
_RAW_BYTES = bytes(range(256)) * 8  # 2048 bytes
_BIG_B64 = base64.b64encode(_RAW_BYTES).decode("ascii")
_USER_ATTACHMENT_B64 = base64.b64encode(b"durable-user-attachment").decode("ascii")


def _state_with_typed_computer_actions():
    return {
        "messages": [
            {"role": "user", "content": "user text stays durable"},
            {
                "role": "assistant",
                "content": [
                    {
                        "type": "tool_use",
                        "id": "anthropic-call",
                        "name": "computer",
                        "input": {"action": "type", "text": "ANTHROPIC-SECRET"},
                    },
                    {
                        "type": "computer_call",
                        "call_id": "openai-call",
                        "actions": [{"type": "type", "text": "OPENAI-SECRET"}],
                    },
                    {
                        "type": "tool_use",
                        "id": "other-call",
                        "name": "notes",
                        "input": {"action": "type", "text": "OTHER-TOOL-TEXT"},
                    },
                ],
            },
        ],
        "execution_checkpoint": {
            "pending": {
                "type": "tool_call",
                "tool_name": "computer",
                "arguments": {
                    "actions": [{"type": "type", "text": "CHECKPOINT-SECRET"}]
                },
            }
        },
    }


def _state_with_completed_typed_computer_interaction():
    from unchain.interaction.durable import (
        build_interaction_receipt,
        build_interaction_request,
        mark_interaction_applied,
        new_interaction_journal,
        record_interaction_receipt,
        register_interaction_request,
    )

    request = build_interaction_request(
        session_id="sess-durable-computer",
        kind="tool_approval",
        source_run_id="run-durable-computer",
        occurrence="tool:computer-call:1",
        payload={
            "type": "tool_confirmation",
            "call_id": "computer-call",
            "tool_name": "computer",
            "description": "Type text",
            "arguments": {
                "actions": [{"type": "type", "text": "DURABLE-SECRET"}]
            },
            "render_component": None,
        },
        response_contract={"type": "object"},
        created_revision=0,
        subject={"provider": "test", "model": "test"},
    )
    journal = register_interaction_request(
        new_interaction_journal(),
        request,
        checkpoint_id="checkpoint-durable-computer",
    )
    receipt = build_interaction_receipt(
        request,
        {"approved": True, "modified_arguments": None, "reason": ""},
        submitted_by="test",
        submitted_at_ms=1,
    )
    journal = record_interaction_receipt(journal, receipt)
    journal = mark_interaction_applied(
        journal,
        interaction_id=request.interaction_id,
        receipt_id=receipt.receipt_id,
        applied_checkpoint_id="checkpoint-durable-computer",
    )
    return {"messages": [], "interaction_journal": journal}


def _image_block(b64=_BIG_B64, w=1512, h=982):
    return {
        "type": "image",
        "media_type": "image/png",
        "data_b64": b64,
        "width": w,
        "height": h,
    }


def _state_with_screenshots():
    """A session state carrying a screenshot in the live messages AND inside the
    nested execution_checkpoint transcript / replay_frame (mirrors what
    build_execution_checkpoint persists)."""
    return {
        "summary": "a session",
        "messages": [
            {"role": "user", "content": "take a screenshot"},
            {
                "role": "tool",
                "content": {
                    "content_blocks": [
                        {"type": "text", "text": "screenshot 1512x982 px"},
                        _image_block(),
                    ],
                    "ok": True,
                    "action": "screenshot",
                },
            },
        ],
        "execution_checkpoint": {
            "status": "awaiting_human_input",
            "transcript": [
                {"role": "tool", "content": {"content_blocks": [_image_block()]}},
            ],
            "replay_frame": {"pending": [_image_block(w=800, h=600)]},
        },
    }


def _state_with_anthropic_screenshot():
    """Build the provider transcript through the production message builder.

    Anthropic converts the host's flat ``data_b64`` block into a nested
    ``source.data`` field before memory persistence, so hand-written flat
    fixtures alone cannot prove the production leak is closed.
    """
    from unchain.kernel.types import ToolCall
    from unchain.tools.messages import AnthropicMessageBuilder

    result_messages = AnthropicMessageBuilder().build_tool_result_messages(
        tool_call=ToolCall(call_id="toolu-screenshot", name="computer", arguments={}),
        tool_result={
            "content_blocks": [
                {"type": "text", "text": "screenshot 1512x982 px"},
                _image_block(),
            ],
            "ok": True,
        },
    )
    messages = [
        {
            "role": "assistant",
            "content": [
                {
                    "type": "tool_use",
                    "id": "toolu-screenshot",
                    "name": "computer",
                    "input": {"action": "screenshot"},
                }
            ],
        },
        *result_messages,
    ]
    return {
        "messages": messages,
        "execution_checkpoint": {
            "status": "awaiting_human_input",
            "transcript": copy.deepcopy(messages),
            "provider_replay_frame": {"messages": copy.deepcopy(messages)},
        },
    }


def _state_with_unrelated_anthropic_image_tool():
    from unchain.kernel.types import ToolCall
    from unchain.tools.messages import AnthropicMessageBuilder

    result_messages = AnthropicMessageBuilder().build_tool_result_messages(
        tool_call=ToolCall(call_id="toolu-render", name="render_image", arguments={}),
        tool_result={
            "content_blocks": [
                {"type": "text", "text": "rendered image"},
                _image_block(),
            ],
            "ok": True,
        },
    )
    return {
        "messages": [
            {
                "role": "assistant",
                "content": [
                    {
                        "type": "tool_use",
                        "id": "toolu-render",
                        "name": "render_image",
                        "input": {},
                    }
                ],
            },
            *result_messages,
        ]
    }


class _StoreHarness(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="f3_")
        self.addCleanup(lambda: shutil.rmtree(self.tmp, ignore_errors=True))
        # tool_media_store keys its root off UNCHAIN_DATA_DIR.
        self.env = mock.patch.dict("os.environ", {"UNCHAIN_DATA_DIR": self.tmp}, clear=False)
        self.env.start()
        self.addCleanup(self.env.stop)
        self.base_dir = str(Path(self.tmp) / "sessions")
        self.store = stm.build_sanitizing_session_store(self.base_dir)

    def _raw_disk_text(self, session_id):
        path = self.store._path(session_id)
        return Path(path).read_text(encoding="utf-8")


class DiskRedactionTests(_StoreHarness):
    def test_sanitizing_store_wraps_every_session_state_writer(self):
        from unchain.memory import JsonFileSessionStore

        state_writers = {
            name
            for name, method in inspect.getmembers(
                JsonFileSessionStore,
                predicate=inspect.isfunction,
            )
            if not name.startswith("_")
            and "state" in inspect.signature(method).parameters
        }
        wrapped_writers = set(type(self.store).__dict__)

        self.assertTrue(state_writers)
        self.assertEqual(state_writers - wrapped_writers, set())

    def test_no_base64_anywhere_in_persisted_json(self):
        # THE F3 RED CASE: after save, the on-disk JSON has no image base64 —
        # neither in messages nor in the nested checkpoint transcript.
        self.store.save("sess-1", _state_with_screenshots())
        text = self._raw_disk_text("sess-1")
        self.assertNotIn("data_b64", text)
        self.assertNotIn(_BIG_B64, text)
        # The reference marker replaced it (media_id is a 32-hex token).
        self.assertIn("data_omitted", text)
        self.assertIn("media_id", text)
        # Non-image content survives.
        self.assertIn("screenshot 1512x982 px", text)

    def test_computer_typed_text_is_private_but_unrelated_text_is_unchanged(self):
        self.store.save("sess-typed", _state_with_typed_computer_actions())
        text = self._raw_disk_text("sess-typed")

        for secret in ("ANTHROPIC-SECRET", "OPENAI-SECRET", "CHECKPOINT-SECRET"):
            self.assertNotIn(secret, text)
        self.assertIn("text_omitted", text)
        self.assertIn("text_media_id", text)
        self.assertIn("OTHER-TOOL-TEXT", text)
        self.assertIn("user text stays durable", text)

    def test_completed_typed_computer_approval_is_pruned_before_save(self):
        from unchain.interaction.durable import validate_interaction_journal

        state = _state_with_completed_typed_computer_interaction()
        validate_interaction_journal(state["interaction_journal"])

        self.store.save("sess-durable-computer", state)
        text = self._raw_disk_text("sess-durable-computer")
        loaded = self.store.load("sess-durable-computer")

        self.assertNotIn("DURABLE-SECRET", text)
        self.assertEqual(loaded["interaction_journal"]["entries"], {})
        self.assertEqual(loaded["interaction_journal"]["order"], [])
        validate_interaction_journal(loaded["interaction_journal"])

    def test_save_variants_all_strip(self):
        for method, args in (
            ("save", ()),
            ("save_if_revision", (0,)),
        ):
            with self.subTest(method=method):
                sid = f"sess-{method}"
                getattr(self.store, method)(sid, _state_with_screenshots(), *args)
                self.assertNotIn(_BIG_B64, self._raw_disk_text(sid))

        sid = "sess-save_if_revision_and_fence"
        owner_id = "owner-fenced"
        lease = self.store.acquire_lease(sid, owner_id, 60_000, expected_revision=0)
        self.store.save_if_revision_and_fence(
            sid,
            _state_with_screenshots(),
            0,
            execution_id=sid,
            owner_id=owner_id,
            fencing_token=lease.fencing_token,
        )
        self.assertNotIn(_BIG_B64, self._raw_disk_text(sid))

    def test_cancellation_aware_save_variants_strip_anthropic_shape(self):
        live_sid = "sess-cancellation-aware-live"
        self.store.save_if_revision_and_execution_not_cancelled(
            live_sid,
            _state_with_anthropic_screenshot(),
            0,
            execution_id=live_sid,
            owner_id="owner-live",
        )
        live_text = self._raw_disk_text(live_sid)
        self.assertNotIn(_BIG_B64, live_text)
        self.assertNotIn('"data":', live_text)
        self.assertIn("data_omitted", live_text)

        cancelled_sid = "sess-cancellation-aware-cancelled"
        owner_id = "owner-cancelled"
        self.store.request_execution_cancel(cancelled_sid, owner_id, reason="test")
        self.store.save_if_revision_and_execution_cancelled(
            cancelled_sid,
            _state_with_anthropic_screenshot(),
            0,
            execution_id=cancelled_sid,
            owner_id=owner_id,
        )
        cancelled_text = self._raw_disk_text(cancelled_sid)
        self.assertNotIn(_BIG_B64, cancelled_text)
        self.assertNotIn('"data":', cancelled_text)
        self.assertIn("data_omitted", cancelled_text)

    def test_real_anthropic_builder_shape_round_trips_exactly(self):
        state = _state_with_anthropic_screenshot()
        expected = copy.deepcopy(state)

        self.store.save("sess-anthropic", state)
        raw_text = self._raw_disk_text("sess-anthropic")
        self.assertNotIn(_BIG_B64, raw_text)
        self.assertNotIn('"data":', raw_text)
        self.assertIn("data_omitted", raw_text)
        # Sanitizing a persisted copy must not damage the live model transcript.
        self.assertEqual(state, expected)

        loaded = self.store.load("sess-anthropic")
        self.assertEqual(loaded, expected)

    def test_user_image_attachment_is_not_treated_as_computer_output(self):
        state = _state_with_anthropic_screenshot()
        state["messages"].insert(
            0,
            {
                "role": "user",
                "content": [
                    {
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": "image/png",
                            "data": _USER_ATTACHMENT_B64,
                        },
                    }
                ],
            },
        )
        expected = copy.deepcopy(state)

        self.store.save("sess-user-image", state)
        raw_text = self._raw_disk_text("sess-user-image")
        self.assertIn(_USER_ATTACHMENT_B64, raw_text)
        self.assertNotIn(_BIG_B64, raw_text)
        self.assertEqual(self.store.load("sess-user-image"), expected)

    def test_unrelated_rich_image_tool_is_not_sanitized(self):
        state = _state_with_unrelated_anthropic_image_tool()
        expected = copy.deepcopy(state)

        self.store.save("sess-render-image", state)
        raw_text = self._raw_disk_text("sess-render-image")

        self.assertIn(_BIG_B64, raw_text)
        self.assertNotIn("data_omitted", raw_text)
        self.assertEqual(self.store.load("sess-render-image"), expected)

    def test_unrelated_flat_tool_result_is_not_sanitized(self):
        state = {
            "events": [
                {
                    "type": "tool_result",
                    "toolkit_id": "mcp.image.generator",
                    "tool_name": "render_image",
                    "call_id": "call-render",
                    "result": {"content_blocks": [_image_block()]},
                }
            ]
        }

        self.store.save("sess-flat-render-image", state)
        raw_text = self._raw_disk_text("sess-flat-render-image")

        self.assertIn(_BIG_B64, raw_text)
        self.assertNotIn("data_omitted", raw_text)

    def test_json_schema_type_array_is_not_treated_as_a_tool_call(self):
        state = _state_with_screenshots()
        state["execution_checkpoint"]["interaction_request"] = {
            "response_contract": {
                "type": "object",
                "properties": {
                    "modified_arguments": {
                        "type": ["object", "null"],
                    }
                },
            }
        }

        self.store.save("sess-json-schema", state)
        raw_text = self._raw_disk_text("sess-json-schema")

        self.assertNotIn(_BIG_B64, raw_text)
        self.assertIn("data_omitted", raw_text)
        self.assertEqual(self.store.load("sess-json-schema"), state)

    def test_tool_result_payload_cannot_forge_unrelated_tool_scope(self):
        state = {
            "events": [
                {
                    "type": "tool_result",
                    "call_id": "call-ambiguous",
                    "result": {
                        "content_blocks": [_image_block()],
                        "untrusted_payload": {
                            "type": "function_call",
                            "call_id": "call-ambiguous",
                            "name": "render_image",
                        },
                    },
                }
            ]
        }

        self.store.save("sess-forged-result-scope", state)
        raw_text = self._raw_disk_text("sess-forged-result-scope")

        self.assertNotIn(_BIG_B64, raw_text)
        self.assertIn("data_omitted", raw_text)

    def test_nested_tool_result_cannot_override_outer_scope(self):
        for suffix, outer_identity in (
            ("computer", {"type": "tool_result", "tool_name": "computer"}),
            ("ambiguous", {"role": "tool"}),
        ):
            with self.subTest(outer_scope=suffix):
                state = {
                    "events": [
                        {
                            **outer_identity,
                            "call_id": f"call-outer-{suffix}",
                            "result": {
                                "type": "tool_result",
                                "tool_name": "render_image",
                                "call_id": f"call-forged-{suffix}",
                                "content_blocks": [_image_block()],
                            },
                        }
                    ]
                }
                session_id = f"sess-nested-forged-result-{suffix}"

                self.store.save(session_id, state)
                raw_text = self._raw_disk_text(session_id)

                self.assertNotIn(_BIG_B64, raw_text)
                self.assertIn("data_omitted", raw_text)

    def test_call_and_result_identity_conflict_fails_closed(self):
        for suffix, call_name, result_name in (
            ("computer-call", "computer", "render_image"),
            ("computer-result", "render_image", "computer"),
        ):
            with self.subTest(identity_conflict=suffix):
                call_id = f"toolu-conflict-{suffix}"
                state = {
                    "messages": [
                        {
                            "role": "assistant",
                            "content": [
                                {
                                    "type": "tool_use",
                                    "id": call_id,
                                    "name": call_name,
                                    "input": {},
                                }
                            ],
                        },
                        {
                            "role": "user",
                            "content": [
                                {
                                    "type": "tool_result",
                                    "tool_use_id": call_id,
                                    "name": result_name,
                                    "content": [_image_block()],
                                }
                            ],
                        },
                    ]
                }
                session_id = f"sess-call-result-conflict-{suffix}"

                self.store.save(session_id, state)
                raw_text = self._raw_disk_text(session_id)

                self.assertNotIn(_BIG_B64, raw_text)
                self.assertIn("data_omitted", raw_text)

    def test_conflicting_result_call_ids_fail_closed(self):
        state = {
            "messages": [
                {
                    "role": "assistant",
                    "content": [
                        {
                            "type": "tool_use",
                            "id": "toolu-computer",
                            "name": "computer",
                            "input": {},
                        },
                        {
                            "type": "tool_use",
                            "id": "toolu-other",
                            "name": "render_image",
                            "input": {},
                        },
                    ],
                },
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "tool_result",
                            "tool_use_id": "toolu-other",
                            "call_id": "toolu-computer",
                            "content": [_image_block()],
                        }
                    ],
                },
            ]
        }

        self.store.save("sess-conflicting-result-call-ids", state)
        raw_text = self._raw_disk_text("sess-conflicting-result-call-ids")

        self.assertNotIn(_BIG_B64, raw_text)
        self.assertIn("data_omitted", raw_text)

    def test_non_string_tool_identity_fails_closed(self):
        state = {
            "events": [
                {
                    "type": "tool_result",
                    "toolkit_id": ["mcp.image.generator"],
                    "tool_name": {"name": "render_image"},
                    "call_id": "call-invalid-identity",
                    "result": {"content_blocks": [_image_block()]},
                }
            ]
        }

        self.store.save("sess-invalid-tool-identity", state)
        raw_text = self._raw_disk_text("sess-invalid-tool-identity")

        self.assertNotIn(_BIG_B64, raw_text)
        self.assertIn("data_omitted", raw_text)

    def test_conflicting_tool_identity_fails_closed(self):
        state = {
            "events": [
                {
                    "type": "tool_result",
                    "toolkit_id": "mcp.image.generator",
                    "tool_name": "computer",
                    "call_id": "call-conflicting-identity",
                    "result": {"content_blocks": [_image_block()]},
                }
            ]
        }

        self.store.save("sess-conflicting-tool-identity", state)
        raw_text = self._raw_disk_text("sess-conflicting-tool-identity")

        self.assertNotIn(_BIG_B64, raw_text)
        self.assertIn("data_omitted", raw_text)

    def test_media_store_failure_still_saves_without_inline_base64(self):
        for suffix, state in (
            ("flat", _state_with_screenshots()),
            ("anthropic", _state_with_anthropic_screenshot()),
        ):
            with self.subTest(shape=suffix), mock.patch(
                "tool_media_store.store_media",
                side_effect=OSError("media directory unavailable"),
            ):
                session_id = f"sess-store-failure-{suffix}"
                self.store.save(session_id, state)
                raw_text = self._raw_disk_text(session_id)
                self.assertNotIn(_BIG_B64, raw_text)
                self.assertIn("data_omitted", raw_text)

                loaded = self.store.load(session_id)
                self.assertIn("no longer available", str(loaded))

    def test_strip_does_not_mutate_caller_state(self):
        state = _state_with_screenshots()
        stripped = stm.strip_transcript_media(state, "sess-x")
        # caller's live transcript keeps its base64 (running agent may need it)
        self.assertEqual(state["messages"][1]["content"]["content_blocks"][1]["data_b64"], _BIG_B64)
        self.assertIsNot(stripped, state)
        self.assertNotIn("data_b64", stripped["messages"][1]["content"]["content_blocks"][1])

    def test_text_only_state_untouched(self):
        state = {"messages": [{"role": "user", "content": "hi"}], "summary": "s"}
        out = stm.strip_transcript_media(state, "sess")
        self.assertIs(out, state)  # no copy when there is nothing to strip

    def test_disabled_sanitization_preserves_new_writes_without_resurrecting_old_media(self):
        state = _state_with_anthropic_screenshot()
        self.store.save("sess-existing-marker", state)

        disabled_store = stm.build_sanitizing_session_store(
            str(Path(self.tmp) / "sessions-disabled"),
            sanitize_enabled=False,
        )
        disabled_store.save("sess-disabled", state)
        raw_text = Path(disabled_store._path("sess-disabled")).read_text(encoding="utf-8")
        self.assertIn(_BIG_B64, raw_text)

        disabled_existing_store = stm.build_sanitizing_session_store(
            self.base_dir,
            sanitize_enabled=False,
        )
        loaded = disabled_existing_store.load("sess-existing-marker")
        self.assertNotIn(_BIG_B64, str(loaded))
        self.assertIn("no longer available", str(loaded))

        disabled_existing_store.save("sess-existing-marker", loaded)
        rewritten = Path(
            disabled_existing_store._path("sess-existing-marker")
        ).read_text(encoding="utf-8")
        self.assertNotIn(_BIG_B64, rewritten)


class RoundTripTests(_StoreHarness):
    def test_typed_text_rehydrates_within_ttl(self):
        self.store.save("sess-typed-rt", _state_with_typed_computer_actions())
        loaded = self.store.load("sess-typed-rt")
        rendered = repr(loaded)
        self.assertIn("ANTHROPIC-SECRET", rendered)
        self.assertIn("OPENAI-SECRET", rendered)
        self.assertIn("CHECKPOINT-SECRET", rendered)
        self.assertNotIn("text_omitted", rendered)

    def test_expired_typed_text_keeps_fail_closed_marker(self):
        self.store.save("sess-typed-exp", _state_with_typed_computer_actions())
        shutil.rmtree(Path(self.tmp) / "tool_media", ignore_errors=True)
        loaded = self.store.load("sess-typed-exp")
        rendered = repr(loaded)
        self.assertNotIn("ANTHROPIC-SECRET", rendered)
        self.assertIn("text_omitted", rendered)
        self.assertIn("'text': ''", rendered)

    def test_load_repairs_legacy_completed_typed_computer_approval(self):
        from unchain.memory import JsonFileSessionStore
        from unchain.interaction.durable import validate_interaction_journal

        state = _state_with_completed_typed_computer_interaction()
        entry = next(iter(state["interaction_journal"]["entries"].values()))
        action = entry["request"]["payload"]["arguments"]["actions"][0]
        action.update(
            {
                "text": "",
                "text_omitted": True,
                "text_char_len": len("DURABLE-SECRET"),
                "text_media_id": "0" * 32,
            }
        )
        JsonFileSessionStore(base_dir=self.base_dir).save(
            "sess-legacy-durable-computer",
            state,
        )

        loaded = self.store.load("sess-legacy-durable-computer")

        self.assertEqual(loaded["interaction_journal"]["entries"], {})
        self.assertEqual(loaded["interaction_journal"]["order"], [])
        validate_interaction_journal(loaded["interaction_journal"])

    def test_load_rehydrates_within_ttl(self):
        self.store.save("sess-rt", _state_with_screenshots())
        loaded = self.store.load("sess-rt")
        block = loaded["messages"][1]["content"]["content_blocks"][1]
        self.assertEqual(block["type"], "image")
        self.assertEqual(block["data_b64"], _BIG_B64)  # exact bytes recovered
        self.assertNotIn("data_omitted", block)
        # nested checkpoint transcript rehydrated too
        cp_block = loaded["execution_checkpoint"]["transcript"][0]["content"]["content_blocks"][0]
        self.assertEqual(cp_block["data_b64"], _BIG_B64)

    def test_expired_media_degrades_to_text_placeholder(self):
        self.store.save("sess-exp", _state_with_screenshots())
        # Simulate TTL expiry / eviction: wipe the media dir.
        shutil.rmtree(Path(self.tmp) / "tool_media", ignore_errors=True)
        loaded = self.store.load("sess-exp")
        block = loaded["messages"][1]["content"]["content_blocks"][1]
        self.assertEqual(block["type"], "text")  # coherent placeholder, not a broken image
        self.assertNotIn("data_b64", block)
        self.assertIn("1512x982", block["text"])
        self.assertIn("no longer available", block["text"])


class RehydrateUnitTests(unittest.TestCase):
    def test_rehydrate_tolerates_non_dict(self):
        self.assertEqual(stm.rehydrate_transcript_media("nope", "s"), "nope")
        self.assertEqual(stm.rehydrate_transcript_media(None, "s"), None)

    def test_marker_without_media_id_becomes_placeholder(self):
        state = {"content_blocks": [{"type": "image", "data_omitted": True, "width": 4, "height": 4}]}
        stm.rehydrate_transcript_media(state, "s")
        block = state["content_blocks"][0]
        self.assertEqual(block["type"], "text")
        self.assertIn("4x4", block["text"])


if __name__ == "__main__":
    unittest.main()


# ── Anthropic computer_toolset_20260801 members (#272) ──────────────────────
def _state_with_toolset_members():
    """Native member blocks: ``name`` is the member, identity is ``toolset_name``.

    Results come from the production builder with the folded host ToolCall, so
    the fixture is the real producer shape rather than a hand-written guess.
    """
    from unchain.kernel.types import ToolCall
    from unchain.tools.messages import AnthropicMessageBuilder

    builder = AnthropicMessageBuilder()
    shot = builder.build_tool_result_messages(
        tool_call=ToolCall(
            call_id="toolu-shot",
            name="computer",
            arguments={"action": "screenshot", "toolset_name": "computer"},
        ),
        tool_result={
            "content_blocks": [
                {"type": "text", "text": "screenshot 1512x982 px"},
                _image_block(),
            ],
            "ok": True,
        },
    )
    typed = builder.build_tool_result_messages(
        tool_call=ToolCall(
            call_id="toolu-type",
            name="computer",
            arguments={"action": "type", "text": "TOOLSET-SECRET", "toolset_name": "computer"},
        ),
        tool_result={"ok": True, "result": "OK"},
    )
    assistant = {
        "role": "assistant",
        "content": [
            {"type": "tool_use", "id": "toolu-shot", "name": "screenshot",
             "toolset_name": "computer", "input": {}},
            {"type": "tool_use", "id": "toolu-type", "name": "type",
             "toolset_name": "computer", "input": {"text": "TOOLSET-SECRET"}},
        ],
    }
    messages = [{"role": "user", "content": "go"}, assistant, *shot, *typed]
    return {
        "messages": messages,
        "execution_checkpoint": {"transcript": copy.deepcopy(messages)},
    }


class ToolsetMemberTests(_StoreHarness):
    def test_toolset_screenshot_and_typed_text_never_reach_disk(self):
        self.store.save("sess-toolset", _state_with_toolset_members())
        text = self._raw_disk_text("sess-toolset")

        self.assertNotIn(_BIG_B64, text)
        self.assertNotIn("TOOLSET-SECRET", text)
        self.assertIn("text_omitted", text)
        self.assertIn('"toolset_name": "computer"', text)

    def test_toolset_member_input_round_trips_exactly_within_ttl(self):
        original = _state_with_toolset_members()
        self.store.save("sess-toolset-rt", copy.deepcopy(original))
        loaded = self.store.load("sess-toolset-rt")

        self.assertEqual(loaded["messages"], original["messages"])
        self.assertEqual(
            loaded["execution_checkpoint"]["transcript"],
            original["execution_checkpoint"]["transcript"],
        )

    def test_expired_toolset_typed_text_stays_fail_closed(self):
        self.store.save("sess-toolset-exp", _state_with_toolset_members())
        shutil.rmtree(Path(self.tmp) / "tool_media", ignore_errors=True)
        loaded = self.store.load("sess-toolset-exp")
        member = loaded["messages"][1]["content"][1]

        self.assertNotIn("TOOLSET-SECRET", repr(loaded))
        self.assertEqual(member["input"]["text"], "")
        self.assertIs(member["input"]["text_omitted"], True)
        self.assertNotIn("action", member["input"])

    def test_other_toolset_name_is_not_treated_as_computer(self):
        state = _state_with_toolset_members()
        for block in state["messages"][1]["content"]:
            block["toolset_name"] = "browser"
        for message in state["messages"][2:]:
            for block in message["content"]:
                block["toolset_name"] = "browser"
        self.store.save("sess-other-toolset", state)
        text = self._raw_disk_text("sess-other-toolset")
        self.assertIn("TOOLSET-SECRET", text)

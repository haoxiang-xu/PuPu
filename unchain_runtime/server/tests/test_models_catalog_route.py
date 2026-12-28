import sys
import unittest
import json
import tempfile
import types
from pathlib import Path
from unittest import mock

SERVER_ROOT = Path(__file__).resolve().parents[1]
if str(SERVER_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVER_ROOT))

import app as miso_app  # noqa: E402
import routes as miso_routes  # noqa: E402


class ModelsCatalogRouteTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = miso_app.create_app().test_client()

    def test_models_catalog_includes_model_capabilities(self) -> None:
        with (
            mock.patch.object(
                miso_routes,
                "get_runtime_config",
                return_value={"provider": "openai", "model": "gpt-5"},
            ),
            mock.patch.object(
                miso_routes,
                "get_capability_catalog",
                return_value={
                    "openai": ["gpt-5"],
                    "anthropic": [],
                    "ollama": [],
                },
            ),
            mock.patch.object(
                miso_routes,
                "get_embedding_provider_catalog",
                return_value={
                    "openai": ["text-embedding-3-small"],
                },
            ),
            mock.patch.object(
                miso_routes,
                "get_model_capability_catalog",
                return_value={
                    "openai:gpt-5": {
                        "input_modalities": ["text", "image"],
                        "input_source_types": {"image": ["url"]},
                    }
                },
            ),
        ):
            response = self.client.get("/models/catalog")

        payload = response.get_json()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(payload["active"]["model_id"], "openai:gpt-5")
        self.assertEqual(
            payload["active"]["capabilities"],
            {
                "input_modalities": ["text", "image"],
                "input_source_types": {"image": ["url"]},
            },
        )
        self.assertIn("model_capabilities", payload)
        self.assertIn("openai:gpt-5", payload["model_capabilities"])
        self.assertEqual(payload["providers"]["openai"], ["gpt-5"])
        self.assertEqual(
            payload["embedding_providers"]["openai"],
            ["text-embedding-3-small"],
        )

    def test_models_catalog_falls_back_to_text_only_for_unknown_active_model(self) -> None:
        with (
            mock.patch.object(
                miso_routes,
                "get_runtime_config",
                return_value={"provider": "openai", "model": "unknown-model"},
            ),
            mock.patch.object(
                miso_routes,
                "get_capability_catalog",
                return_value={
                    "openai": ["gpt-5"],
                    "anthropic": [],
                    "ollama": [],
                },
            ),
            mock.patch.object(
                miso_routes,
                "get_embedding_provider_catalog",
                return_value={
                    "openai": ["text-embedding-3-large", "text-embedding-3-small"],
                },
            ),
            mock.patch.object(
                miso_routes,
                "get_model_capability_catalog",
                return_value={
                    "openai:gpt-5": {
                        "input_modalities": ["text", "image", "pdf"],
                        "input_source_types": {"image": ["url", "base64"]},
                    }
                },
            ),
        ):
            response = self.client.get("/models/catalog")

        payload = response.get_json()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(payload["active"]["model_id"], "openai:unknown-model")
        self.assertEqual(
            payload["active"]["capabilities"],
            {
                "input_modalities": ["text"],
                "input_source_types": {},
            },
        )
        self.assertEqual(
            payload["embedding_providers"]["openai"],
            ["text-embedding-3-large", "text-embedding-3-small"],
        )

    def test_legacy_chat_stream_rejects_new_writes_before_provider_send(self) -> None:
        with mock.patch.object(
            miso_routes,
            "stream_chat",
            return_value=iter(["hello"]),
        ) as stream_chat_mock:
            response = self.client.post(
                "/chat/stream",
                json={
                    "message": "",
                    "history": [
                        {
                            "role": "user",
                            "content": "Previous question",
                        }
                    ],
                    "attachments": [
                        {
                            "type": "pdf",
                            "source": {
                                "type": "base64",
                                "media_type": "application/pdf",
                                "data": "abc",
                                "filename": "demo.pdf",
                            },
                        }
                    ],
                    "options": {
                        "modelId": "openai:gpt-5",
                    },
                },
            )
        self.assertEqual(response.status_code, 426)
        self.assertEqual(
            response.get_json()["error"],
            {
                "code": "run_bundle_protocol_required",
                "message": (
                    "Legacy chat writes are disabled; use /chat/stream/v2 "
                    "or /chat/stream/v4"
                ),
            },
        )
        stream_chat_mock.assert_not_called()

    def test_chat_stream_requires_message_or_attachments(self) -> None:
        response = self.client.post(
            "/chat/stream",
            json={
                "message": "  ",
                "attachments": [],
            },
        )

        self.assertEqual(response.status_code, 400)
        payload = response.get_json()
        self.assertEqual(payload["error"]["code"], "invalid_request")
        self.assertEqual(
            payload["error"]["message"],
            "message or attachments is required",
        )

    def test_chat_tool_confirmation_accepts_pending_confirmation(self) -> None:
        with mock.patch.object(
            miso_routes,
            "submit_tool_confirmation",
            return_value=True,
        ) as submit_mock:
            response = self.client.post(
                "/chat/tool/confirmation",
                json={
                    "confirmation_id": "confirm-1",
                    "approved": True,
                    "reason": "looks good",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.get_json(),
            {
                "status": "ok",
                "disposition": "live_only",
                "durable": False,
                "interaction_id": "confirm-1",
            },
        )
        submit_mock.assert_called_once_with(
            confirmation_id="confirm-1",
            approved=True,
            reason="looks good",
            modified_arguments=None,
            durable_receipt=None,
        )

    def test_chat_tool_confirmation_returns_not_found_when_missing(self) -> None:
        with mock.patch.object(
            miso_routes,
            "submit_tool_confirmation",
            return_value=False,
        ):
            response = self.client.post(
                "/chat/tool/confirmation",
                json={
                    "confirmation_id": "missing-id",
                    "approved": False,
                },
            )

        self.assertEqual(response.status_code, 404)
        payload = response.get_json()
        self.assertEqual(payload["error"]["code"], "not_found")

    def test_chat_tool_confirmation_validates_payload(self) -> None:
        missing_id_response = self.client.post(
            "/chat/tool/confirmation",
            json={
                "approved": True,
            },
        )
        self.assertEqual(missing_id_response.status_code, 400)
        self.assertEqual(
            missing_id_response.get_json()["error"]["message"],
            "confirmation_id is required",
        )

        invalid_modified_arguments_response = self.client.post(
            "/chat/tool/confirmation",
            json={
                "confirmation_id": "confirm-2",
                "approved": True,
                "modified_arguments": "not-a-dict",
            },
        )
        self.assertEqual(invalid_modified_arguments_response.status_code, 400)
        self.assertEqual(
            invalid_modified_arguments_response.get_json()["error"]["message"],
            "modified_arguments must be an object when provided",
        )

    def test_chat_stream_v2_emits_trace_frames(self) -> None:
        mocked_events = iter(
            [
                {
                    "type": "run_started",
                    "run_id": "run-1",
                    "iteration": 0,
                    "timestamp": 1700000000.0,
                    "provider": "openai",
                    "model": "gpt-5",
                },
                {
                    "type": "tool_call",
                    "run_id": "run-1",
                    "iteration": 0,
                    "timestamp": 1700000000.1,
                    "tool_name": "read_file",
                    "call_id": "call-1",
                    "arguments": {"path": "/tmp/demo.txt"},
                },
                {
                    "type": "tool_result",
                    "run_id": "run-1",
                    "iteration": 0,
                    "timestamp": 1700000000.2,
                    "tool_name": "read_file",
                    "call_id": "call-1",
                    "result": {"content": "demo"},
                },
                {
                    "type": "token_delta",
                    "run_id": "run-1",
                    "iteration": 1,
                    "timestamp": 1700000000.3,
                    "delta": "hello",
                },
                {
                    "type": "final_message",
                    "run_id": "run-1",
                    "iteration": 1,
                    "timestamp": 1700000000.4,
                    "content": "hello",
                },
                {
                    "type": "stream_summary",
                    "run_id": "run-1",
                    "iteration": 1,
                    "timestamp": 1700000000.5,
                    "bundle": {
                        "consumed_tokens": 21,
                        "input_tokens": 13,
                        "output_tokens": 8,
                        "max_context_window_tokens": 128000,
                        "context_window_used_pct": 3.5,
                    },
                },
            ]
        )

        with mock.patch.object(
            miso_routes,
            "stream_chat_events",
            return_value=mocked_events,
        ):
            response = self.client.post(
                "/chat/stream/v2",
                json={
                    "message": "hello",
                    "history": [],
                    "options": {"modelId": "openai:gpt-5"},
                    "trace_level": "minimal",
                },
            )
            payload_text = response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        self.assertIn("event: frame", payload_text)

        frames = []
        for block in payload_text.split("\n\n"):
            lines = [line for line in block.splitlines() if line.strip()]
            event_name = ""
            data_text = ""
            for line in lines:
                if line.startswith("event:"):
                    event_name = line.split(":", 1)[1].strip()
                if line.startswith("data:"):
                    data_text = line.split(":", 1)[1].strip()
            if event_name == "frame" and data_text:
                frames.append(json.loads(data_text))

        self.assertGreaterEqual(len(frames), 2)
        event_types = [frame.get("type") for frame in frames]
        self.assertIn("stream_started", event_types)
        self.assertIn("run_started", event_types)
        self.assertIn("tool_call", event_types)
        self.assertIn("tool_result", event_types)
        self.assertIn("token_delta", event_types)
        self.assertIn("final_message", event_types)
        self.assertIn("done", event_types)
        self.assertNotIn("stream_summary", event_types)
        done_frame = next(frame for frame in frames if frame.get("type") == "done")
        self.assertNotIn("usage", done_frame.get("payload", {}))
        self.assertEqual(done_frame.get("iteration"), 1)
        self.assertEqual(
            done_frame.get("payload", {}).get("bundle", {}).get("consumed_tokens"),
            21,
        )
        self.assertEqual(
            done_frame.get("payload", {}).get("bundle", {}).get("input_tokens"),
            13,
        )
        self.assertEqual(
            done_frame.get("payload", {}).get("bundle", {}).get("output_tokens"),
            8,
        )

    def test_chat_stream_v2_preserves_last_iteration_on_terminal_error_frame(self) -> None:
        def failing_stream_chat_events(**_kwargs):
            yield {
                "type": "run_started",
                "run_id": "run-1",
                "iteration": 2,
                "timestamp": 1700000000.0,
                "provider": "openai",
                "model": "gpt-5",
            }
            raise RuntimeError("boom")

        with mock.patch.object(
            miso_routes,
            "stream_chat_events",
            side_effect=failing_stream_chat_events,
        ):
            response = self.client.post(
                "/chat/stream/v2",
                json={
                    "message": "hello",
                    "history": [],
                    "options": {"modelId": "openai:gpt-5"},
                },
            )
            payload_text = response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)

        frames = []
        for block in payload_text.split("\n\n"):
            lines = [line for line in block.splitlines() if line.strip()]
            event_name = ""
            data_text = ""
            for line in lines:
                if line.startswith("event:"):
                    event_name = line.split(":", 1)[1].strip()
                if line.startswith("data:"):
                    data_text = line.split(":", 1)[1].strip()
            if event_name == "frame" and data_text:
                frames.append(json.loads(data_text))

        error_frame = next(frame for frame in frames if frame.get("type") == "error")
        self.assertEqual(error_frame.get("iteration"), 2)
        self.assertEqual(error_frame.get("payload", {}).get("message"), "boom")

    def test_chat_stream_v2_sets_confirmation_cancel_event_on_generator_exit(self) -> None:
        captured_cancel_event = {"value": None}

        def fake_stream_chat_events(**kwargs):
            captured_cancel_event["value"] = kwargs.get("cancel_event")
            raise GeneratorExit()
            yield  # pragma: no cover

        with mock.patch.object(
            miso_routes,
            "stream_chat_events",
            side_effect=fake_stream_chat_events,
        ):
            response = self.client.post(
                "/chat/stream/v2",
                json={
                    "message": "hello",
                    "history": [],
                    "options": {"modelId": "openai:gpt-5"},
                },
            )
            _payload_text = response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        cancel_event = captured_cancel_event["value"]
        self.assertIsNotNone(cancel_event)
        self.assertTrue(hasattr(cancel_event, "is_set"))
        self.assertTrue(cancel_event.is_set())

    def test_chat_stream_v2_preserves_memory_unavailable_error_code(self) -> None:
        with mock.patch.object(
            miso_routes,
            "stream_chat_events",
            return_value=iter(
                [
                    {
                        "type": "error",
                        "run_id": "",
                        "iteration": 0,
                        "timestamp": 1700000000.0,
                        "code": "memory_unavailable",
                        "message": "Memory is enabled but unavailable for this request",
                    }
                ]
            ),
        ):
            response = self.client.post(
                "/chat/stream/v2",
                json={
                    "message": "hello",
                    "history": [],
                    "options": {"modelId": "openai:gpt-5"},
                },
            )
            payload_text = response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        self.assertIn('"code": "memory_unavailable"', payload_text)

    def test_memory_projection_paginates_scroll_results(self) -> None:
        point_one = types.SimpleNamespace(
            id="p1",
            vector=[1.0, 0.0, 0.0],
            payload={
                "text": [
                    {"role": "user", "content": "hello"},
                    {"role": "assistant", "content": "hi"},
                ],
                "turn_start_index": 0,
                "turn_end_index": 1,
            },
        )
        point_two = types.SimpleNamespace(
            id="p2",
            vector=[0.0, 1.0, 0.0],
            payload={
                "conversation": [
                    {"role": "user", "content": [{"type": "text", "text": "next"}]},
                ],
                "turn_start_index": 2,
                "turn_end_index": 3,
            },
        )

        class FakeClient:
            def __init__(self) -> None:
                self.calls = []

            def scroll(self, **kwargs):
                self.calls.append(kwargs)
                if len(self.calls) == 1:
                    return [point_one], "offset-1"
                if len(self.calls) == 2:
                    return [point_two], None
                return [], None

        fake_client = FakeClient()
        fake_memory_factory = types.SimpleNamespace(
            _data_dir=lambda: "/tmp/memory",
            _normalize_data_dir=lambda value: value,
            _get_or_create_qdrant_client=lambda _data_dir: fake_client,
        )

        with mock.patch.dict(sys.modules, {"memory_factory": fake_memory_factory}):
            response = self.client.get("/memory/projection?session_id=chat-1")

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(len(payload["points"]), 2)
        self.assertEqual(fake_client.calls[1].get("offset"), "offset-1")
        point_texts = [point["text"] for point in payload["points"]]
        self.assertTrue(any("user: hello" in text for text in point_texts))
        self.assertTrue(any("user: next" in text for text in point_texts))

    def test_memory_projection_skips_non_finite_vectors(self) -> None:
        bad_point = types.SimpleNamespace(
            id="bad-1",
            vector=[float("nan"), 1.0, 2.0],
            payload={"text": "user: broken"},
        )

        class FakeClient:
            def scroll(self, **_kwargs):
                return [bad_point], None

        fake_client = FakeClient()
        fake_memory_factory = types.SimpleNamespace(
            _data_dir=lambda: "/tmp/memory",
            _normalize_data_dir=lambda value: value,
            _get_or_create_qdrant_client=lambda _data_dir: fake_client,
        )

        with mock.patch.dict(sys.modules, {"memory_factory": fake_memory_factory}):
            response = self.client.get("/memory/projection?session_id=chat-1")

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["points"], [])
        self.assertEqual(payload["variance"], [0.0, 0.0])

    def test_long_term_memory_projection_includes_profile_documents_without_vectors(self) -> None:
        with tempfile.TemporaryDirectory() as data_dir:
            profiles_dir = Path(data_dir) / "memory" / "long_term_profiles"
            profiles_dir.mkdir(parents=True, exist_ok=True)
            profile_path = profiles_dir / "pupu_default.json"
            profile_document = {
                "preferences": {
                    "tone": "concise",
                    "language": "zh-CN",
                }
            }
            profile_path.write_text(
                json.dumps(profile_document, ensure_ascii=False),
                encoding="utf-8",
            )

            fake_client = types.SimpleNamespace(
                get_collections=lambda: types.SimpleNamespace(collections=[]),
            )
            fake_memory_factory = types.SimpleNamespace(
                _data_dir=lambda: data_dir,
                _normalize_data_dir=lambda value: value,
                _get_or_create_qdrant_client=lambda _data_dir: fake_client,
            )

            with mock.patch.dict(sys.modules, {"memory_factory": fake_memory_factory}):
                response = self.client.get("/memory/long-term/projection")

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["points"], [])
        self.assertEqual(payload["profile_count"], 1)
        self.assertGreater(payload["profile_total_bytes"], 0)
        self.assertEqual(payload["profiles"][0]["storage_key"], "pupu_default")
        self.assertEqual(payload["profiles"][0]["document"], profile_document)

    def test_long_term_memory_projection_tolerates_empty_cluster_labels(self) -> None:
        with tempfile.TemporaryDirectory() as data_dir:
            point_one = types.SimpleNamespace(
                id="lt-1",
                vector=[1.0, 0.0, 0.0],
                payload={"text": "first memory"},
            )
            point_two = types.SimpleNamespace(
                id="lt-2",
                vector=[0.0, 1.0, 0.0],
                payload={"text": "second memory"},
            )

            class FakeClient:
                def get_collections(self):
                    return types.SimpleNamespace(
                        collections=[types.SimpleNamespace(name="long_term_legacy")]
                    )

                def scroll(self, **_kwargs):
                    return [point_one, point_two], None

            fake_client = FakeClient()
            fake_memory_factory = types.SimpleNamespace(
                _data_dir=lambda: data_dir,
                _normalize_data_dir=lambda value: value,
                _get_or_create_qdrant_client=lambda _data_dir: fake_client,
            )

            with (
                mock.patch.dict(sys.modules, {"memory_factory": fake_memory_factory}),
                mock.patch.object(miso_routes, "_kmeans_2d_numpy", return_value=[]),
            ):
                response = self.client.get("/memory/long-term/projection")

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(len(payload["points"]), 2)
        self.assertEqual(
            [point["group"] for point in payload["points"]],
            ["Cluster 1", "Cluster 1"],
        )

    def test_chat_stream_v2_requires_message_or_attachments(self) -> None:
        response = self.client.post(
            "/chat/stream/v2",
            json={
                "message": " ",
                "attachments": [],
            },
        )

        self.assertEqual(response.status_code, 400)
        payload = response.get_json()
        self.assertEqual(payload["error"]["code"], "invalid_request")
        self.assertEqual(
            payload["error"]["message"],
            "message or attachments is required",
        )

    def test_chat_stream_v2_rejects_non_string_message(self) -> None:
        with mock.patch.object(miso_routes, "stream_chat_events") as stream_mock:
            for message in (None, 12345, ["hello"]):
                with self.subTest(message=message):
                    response = self.client.post(
                        "/chat/stream/v2",
                        json={"message": message},
                    )
                    self.assertEqual(response.status_code, 400)
                    self.assertEqual(
                        response.get_json()["error"]["code"], "invalid_request"
                    )
        stream_mock.assert_not_called()

    def test_chat_stream_v2_drops_client_private_options(self) -> None:
        with mock.patch.object(
            miso_routes,
            "stream_chat_events",
            return_value=iter(
                [{"type": "final_message", "run_id": "run-1", "iteration": 0, "content": "hello"}]
            ),
        ) as stream_mock:
            response = self.client.post(
                "/chat/stream/v2",
                json={
                    "message": "hello",
                    "options": {
                        "modelId": "openai:gpt-5",
                        "_recipe_subagent_run": True,
                        "_memory_v2_requested": True,
                        "_memory_v2_owner_chat_id": "other-chat",
                    },
                },
            )
            response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        options = stream_mock.call_args.kwargs["options"]
        self.assertEqual(options, {"modelId": "openai:gpt-5"})

    def test_chat_stream_v2_accepts_system_prompt_v2_options(self) -> None:
        with mock.patch.object(
            miso_routes,
            "stream_chat_events",
            return_value=iter(
                [
                    {
                        "type": "final_message",
                        "run_id": "run-1",
                        "iteration": 0,
                        "timestamp": 1700000000.0,
                        "content": "hello",
                    }
                ]
            ),
        ) as stream_mock:
            response = self.client.post(
                "/chat/stream/v2",
                json={
                    "message": "hello",
                    "options": {
                        "modelId": "openai:gpt-5",
                        "system_prompt_v2": {
                            "enabled": True,
                            "defaults": {
                                "personality": "Helpful",
                                "rules": "No hallucinations",
                            },
                            "overrides": {
                                "personally": "Direct",
                            },
                        },
                    },
                },
            )
            payload_text = response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        self.assertIn("event: frame", payload_text)
        stream_mock.assert_called_once()
        options = stream_mock.call_args.kwargs.get("options", {})
        self.assertIn("system_prompt_v2", options)

    def test_replace_memory_session_returns_memory_factory_payload(self) -> None:
        expected_payload = {
            "applied": True,
            "session_id": "chat-1",
            "stored_message_count": 2,
            "vector_applied": True,
            "vector_indexed_count": 1,
            "vector_indexed_until": 2,
            "vector_fallback_reason": "",
        }

        fake_memory_factory = types.SimpleNamespace(
            replace_short_term_session_memory=mock.Mock(return_value=expected_payload)
        )

        with mock.patch.dict(sys.modules, {"memory_factory": fake_memory_factory}):
            response = self.client.post(
                "/memory/session/replace",
                json={
                    "session_id": "chat-1",
                    "messages": [
                        {"role": "user", "content": "u1"},
                        {"role": "assistant", "content": "a1"},
                    ],
                    "options": {"modelId": "openai:gpt-5"},
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), expected_payload)
        fake_memory_factory.replace_short_term_session_memory.assert_called_once_with(
            session_id="chat-1",
            messages=[
                {"role": "user", "content": "u1"},
                {"role": "assistant", "content": "a1"},
            ],
            options={"modelId": "openai:gpt-5"},
        )

    def test_replace_memory_session_forwards_idempotency_preconditions(self) -> None:
        fake_memory_factory = types.SimpleNamespace(
            replace_short_term_session_memory=mock.Mock(
                return_value={
                    "applied": True,
                    "operation_id": "replace-1",
                    "replayed": False,
                    "session_revision": 8,
                }
            )
        )

        with mock.patch.dict(sys.modules, {"memory_factory": fake_memory_factory}):
            response = self.client.post(
                "/memory/session/replace",
                json={
                    "session_id": "chat-1",
                    "messages": [{"role": "user", "content": "replacement"}],
                    "options": {"modelId": "openai:gpt-5"},
                    "operation_id": "replace-1",
                    "expected_session_revision": 7,
                    "expected_cancel_attempt_id": "run-1",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["operation_id"], "replace-1")
        fake_memory_factory.replace_short_term_session_memory.assert_called_once_with(
            session_id="chat-1",
            messages=[{"role": "user", "content": "replacement"}],
            options={"modelId": "openai:gpt-5"},
            operation_id="replace-1",
            expected_session_revision=7,
            expected_cancel_attempt_id="run-1",
        )

    def test_replace_memory_session_requires_messages_array(self) -> None:
        response = self.client.post(
            "/memory/session/replace",
            json={
                "session_id": "chat-1",
                "messages": "invalid",
            },
        )

        self.assertEqual(response.status_code, 400)
        payload = response.get_json()
        self.assertEqual(payload["error"]["code"], "invalid_request")
        self.assertEqual(payload["error"]["message"], "messages must be an array")

    def test_replace_memory_session_returns_revision_conflict_as_409(self) -> None:
        class RevisionConflict(RuntimeError):
            code = "session_revision_conflict"
            retryable = True
            expected_revision = 4
            actual_revision = 5

        fake_memory_factory = types.SimpleNamespace(
            replace_short_term_session_memory=mock.Mock(
                side_effect=RevisionConflict("stale session writer")
            )
        )

        with mock.patch.dict(sys.modules, {"memory_factory": fake_memory_factory}):
            response = self.client.post(
                "/memory/session/replace",
                json={"session_id": "chat-1", "messages": []},
            )

        self.assertEqual(response.status_code, 409)
        payload = response.get_json()["error"]
        self.assertEqual(payload["code"], "session_revision_conflict")
        self.assertTrue(payload["retryable"])
        self.assertEqual(payload["expected_revision"], 4)
        self.assertEqual(payload["actual_revision"], 5)

    def test_replace_memory_session_preserves_structured_durable_error(self) -> None:
        class DurableConflict(RuntimeError):
            code = "orphaned_interaction_recovery_required"
            status_code = 409
            retryable = False

        fake_memory_factory = types.SimpleNamespace(
            replace_short_term_session_memory=mock.Mock(
                side_effect=DurableConflict("cancel the pending interaction first")
            )
        )

        with mock.patch.dict(sys.modules, {"memory_factory": fake_memory_factory}):
            response = self.client.post(
                "/memory/session/replace",
                json={"session_id": "chat-1", "messages": []},
            )

        self.assertEqual(response.status_code, 409)
        payload = response.get_json()["error"]
        self.assertEqual(
            payload["code"],
            "orphaned_interaction_recovery_required",
        )
        self.assertFalse(payload["retryable"])

    def test_export_memory_session_returns_snapshot_revision(self) -> None:
        store = object()
        fake_memory_factory = types.SimpleNamespace(
            _data_dir=mock.Mock(return_value="/tmp/pupu-memory"),
            _normalize_data_dir=mock.Mock(return_value="/tmp/pupu-memory"),
            _build_session_store=mock.Mock(return_value=store),
            _load_session_snapshot_compat=mock.Mock(
                return_value=types.SimpleNamespace(
                    state={"messages": [{"role": "user", "content": "hello"}]},
                    revision=12,
                )
            ),
        )

        with mock.patch.dict(sys.modules, {"memory_factory": fake_memory_factory}):
            response = self.client.get(
                "/memory/session/export?session_id=chat-1"
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.get_json(),
            {
                "session_id": "chat-1",
                "messages": [{"role": "user", "content": "hello"}],
                "session_revision": 12,
            },
        )
        fake_memory_factory._load_session_snapshot_compat.assert_called_once_with(
            store,
            "chat-1",
        )


if __name__ == "__main__":
    unittest.main()

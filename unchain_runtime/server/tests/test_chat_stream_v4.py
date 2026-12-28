import copy
import json
import os
import tempfile
import sys
import unittest
from pathlib import Path
from unittest import mock

SERVER_ROOT = Path(__file__).resolve().parents[1]
if str(SERVER_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVER_ROOT))

import app as miso_app  # noqa: E402
import routes as miso_routes  # noqa: E402
import route_chat  # noqa: E402


def _parse_sse_blocks(payload_text: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    for block in payload_text.split("\n\n"):
        lines = [line for line in block.splitlines() if line.strip()]
        event_name = ""
        data_text = ""
        for line in lines:
            if line.startswith("event:"):
                event_name = line.split(":", 1)[1].strip()
            if line.startswith("data:"):
                data_text = line.split(":", 1)[1].strip()
        if event_name and data_text:
            events.append((event_name, json.loads(data_text)))
    return events


class ChatStreamV4RouteTests(unittest.TestCase):
    def setUp(self) -> None:
        data = tempfile.TemporaryDirectory()
        self.addCleanup(data.cleanup)
        environment = mock.patch.dict(os.environ, {"UNCHAIN_DATA_DIR": data.name})
        environment.start()
        self.addCleanup(environment.stop)
        self.client = miso_app.create_app().test_client()


    def test_route_rejects_explicit_null_reference_and_metadata(self) -> None:
        call_ref = {
            "schema": "pupu.tool_call_ref.v1",
            "execution_id": "execution-a",
            "original_attempt_id": "attempt-a",
            "call_id": "call-a",
            "tool_name": "lookup",
            "intent_cursor": {
                "schema": "unchain.event_cursor.v1",
                "store_seq": 7,
                "event_id": "event-a",
            },
        }
        sidecar = route_chat.ToolCallDisplayMetadataSidecar({
            "call_ref": call_ref,
            "timeline_merge_policy_declared": False,
            "original_arguments_declared": False,
        })
        event = {
            "schema_version": "v4",
            "type": "step.started",
            "session_id": "execution-a",
            "run_id": "attempt-a",
            "payload": {"call_id": "call-a", "tool_name": "lookup"},
        }

        projected = route_chat.project_tool_call_display_metadata(event, sidecar)
        self.assertIsNotNone(projected)
        self.assertNotIn("call_ref", event["payload"])
        self.assertEqual(projected["payload"]["call_ref"], call_ref)

        for explicit_null in ({"call_ref": None}, {"call_ref_metadata": None}):
            with self.subTest(explicit_null=explicit_null):
                conflicting = {
                    **event,
                    "payload": {**event["payload"], **explicit_null},
                }
                before = copy.deepcopy(conflicting)
                self.assertIsNone(
                    route_chat.project_tool_call_display_metadata(
                        conflicting, sidecar
                    )
                )
                self.assertEqual(conflicting, before)

    def test_chat_stream_v4_emits_safe_provider_retry_without_private_diagnostics(self) -> None:
        retry = {
            "type": "provider_retry", "run_id": "run-gemini", "iteration": 1,
            "timestamp": 1790970507.0, "provider": "gemini", "http_status": 503,
            "retry_ordinal": 1, "max_retries": 2, "delay_ms": 500,
        }
        events = iter([
            {"type": "run_started", "run_id": "run-gemini", "iteration": 1},
            retry,
            {**retry, "response_body": "private-provider-content"},
            {"type": "final_message", "run_id": "run-gemini",
             "iteration": 1, "content": "done"},
        ])
        with mock.patch.object(miso_routes, "stream_chat_events", return_value=events):
            response = self.client.post(
                "/chat/stream/v4",
                json={"message": "hello", "threadId": "chat-gemini-retry",
                      "attempt_id": "attempt-gemini-retry"},
            )
            body = response.get_data(as_text=True)
        frames = _parse_sse_blocks(body)
        retry_events = [payload for name, payload in frames
                        if name == "runtime_event" and
                        payload.get("payload", {}).get("kind") == "provider_retry"]
        self.assertEqual(len(retry_events), 1)
        self.assertEqual(retry_events[0]["type"], "step.delta")
        self.assertEqual(retry_events[0]["payload"]["retry_ordinal"], 1)
        self.assertNotIn("private-provider-content", body)

    def test_chat_stream_v4_records_latency_without_adding_a_wire_event(self) -> None:
        events = iter(
            [
                {"type": "run_started", "run_id": "run-latency", "iteration": 0},
                {"type": "final_message", "run_id": "run-latency",
                 "iteration": 0, "content": "private answer"},
            ]
        )
        with mock.patch.object(
            miso_routes, "stream_chat_events", return_value=events,
        ), mock.patch("chat_latency_diagnostics._write") as write_log:
            response = self.client.post(
                "/chat/stream/v4",
                json={
                    "message": "private question",
                    "threadId": "private-chat-id",
                    "attempt_id": "private-attempt-id",
                },
            )
            frames = _parse_sse_blocks(response.get_data(as_text=True))

        self.assertEqual(response.status_code, 200)
        self.assertEqual([name for name, _ in frames], [
            "runtime_event", "runtime_event", "runtime_event", "done",
        ])
        write_log.assert_called_once()
        record = write_log.call_args.args[0]
        self.assertEqual(record["kind"], "request")
        self.assertEqual(record["outcome"], "completed")
        self.assertIn("run_started", record["stages_ms"])
        self.assertNotIn("private question", str(record))
        self.assertNotIn("private answer", str(record))
        self.assertNotIn("private-chat-id", str(record))

    def test_chat_stream_v4_requires_message_or_attachments(self) -> None:
        response = self.client.post(
            "/chat/stream/v4",
            json={
                "message": " ",
                "attachments": [],
                "attempt_id": "attempt-empty-message",
            },
        )

        self.assertEqual(response.status_code, 400)
        payload = response.get_json()
        self.assertEqual(payload["error"]["code"], "invalid_request")

    def test_chat_stream_v4_requires_attempt_id_fail_closed(self) -> None:
        response = self.client.post(
            "/chat/stream/v4",
            json={"message": "hello", "threadId": "chat-1"},
        )

        self.assertEqual(response.status_code, 400)
        payload = response.get_json()
        self.assertEqual(payload["error"]["code"], "invalid_request")
        self.assertIn("attempt_id", payload["error"]["message"])

    def test_fresh_run_continuation_is_allowlisted_from_top_level_only(self) -> None:
        with mock.patch.object(
            miso_routes,
            "stream_chat_events",
            return_value=iter(
                [
                    {
                        "type": "final_message",
                        "run_id": "run-fresh",
                        "iteration": 0,
                        "content": "done",
                    }
                ]
            ),
        ) as stream_events:
            response = self.client.post(
                "/chat/stream/v4",
                json={
                    "message": "start fresh",
                    "threadId": "chat-fresh",
                    "attempt_id": "attempt-fresh",
                    "continued_from_run_id": "run-paused",
                    "options": {
                        "_run_bundle_continued_from_run_id": "attacker-run"
                    },
                },
            )
            response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            stream_events.call_args.kwargs["options"][
                "_run_bundle_continued_from_run_id"
            ],
            "run-paused",
        )

    def test_continuation_rejects_invalid_or_resume_inputs(self) -> None:
        invalid_payloads = (
            {
                "message": "fresh",
                "attempt_id": "attempt-fresh",
                "continued_from_run_id": {"run": "old"},
            },
            {
                "mode": "resume_interaction",
                "threadId": "chat-resume",
                "attempt_id": "attempt-resume",
                "interaction_id": "interaction-resume",
                "source_attempt_id": "attempt-paused",
                "continued_from_run_id": "attempt-paused",
            },
        )
        for payload in invalid_payloads:
            with self.subTest(payload=payload):
                response = self.client.post("/chat/stream/v4", json=payload)
                self.assertEqual(response.status_code, 400)
                self.assertEqual(
                    response.get_json()["error"]["code"],
                    "invalid_request",
                )

    def test_client_private_options_are_dropped(self) -> None:
        with mock.patch.object(
            miso_routes,
            "stream_chat_events",
            return_value=iter(
                [{"type": "final_message", "run_id": "run-private", "iteration": 0, "content": "done"}]
            ),
        ) as stream_events:
            response = self.client.post(
                "/chat/stream/v4",
                json={
                    "message": "hello",
                    "threadId": "chat-private",
                    "attempt_id": "attempt-private",
                    "options": {
                        "modelId": "openai:gpt-5",
                        "_recipe_subagent_run": True,
                        "_recipe_ref_stack": ["recipe"],
                        "_inherited_optimizer_config": {"x": 1},
                    },
                },
            )
            response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        options = stream_events.call_args.kwargs["options"]
        self.assertEqual(options["modelId"], "openai:gpt-5")
        for key in ("_recipe_subagent_run", "_recipe_ref_stack", "_inherited_optimizer_config"):
            self.assertNotIn(key, options)

    def test_non_string_message_is_rejected(self) -> None:
        with mock.patch.object(miso_routes, "stream_chat_events") as stream_events:
            for message in (None, 12345, ["hello"]):
                with self.subTest(message=message):
                    response = self.client.post(
                        "/chat/stream/v4",
                        json={"message": message, "threadId": "chat-1", "attempt_id": "attempt-1"},
                    )
                    self.assertEqual(response.status_code, 400)
                    self.assertEqual(response.get_json()["error"]["code"], "invalid_request")
        stream_events.assert_not_called()

    def test_memory_v2_agent_config_is_allowlisted_into_private_options(self) -> None:
        with mock.patch.object(
            miso_routes,
            "stream_chat_events",
            return_value=iter(
                [
                    {
                        "type": "final_message",
                        "run_id": "run-memory-v2",
                        "iteration": 0,
                        "content": "done",
                    }
                ]
            ),
        ) as stream_events:
            response = self.client.post(
                "/chat/stream/v4",
                json={
                    "message": "remember the constraints",
                    "threadId": "session-memory-v2",
                    "owner_chat_id": "chat-memory-v2",
                    "attempt_id": "attempt-memory-v2",
                    "memory_v2_requested": True,
                    "memory_agent_config": {
                        "displayName": "  Curator  ",
                        "additionalInstructions": "Keep source links.",
                        "provider": "openai",
                        "modelId": "gpt-5-mini",
                    },
                },
            )
            response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            stream_events.call_args.kwargs["options"][
                "_memory_v2_memory_agent_config"
            ],
            {
                "displayName": "Curator",
                "additionalInstructions": "Keep source links.",
                "provider": "openai",
                "modelId": "gpt-5-mini",
            },
        )

    def test_memory_v2_agent_config_rejects_unknown_or_partial_fields(self) -> None:
        base = {
            "message": "hello",
            "threadId": "session-memory-v2",
            "owner_chat_id": "chat-memory-v2",
            "attempt_id": "attempt-memory-v2",
            "memory_v2_requested": True,
        }
        for config in (
            {"displayName": "Curator", "apiKey": "must-not-pass"},
            {"displayName": "Curator", "provider": "openai", "modelId": ""},
        ):
            with self.subTest(config=config):
                response = self.client.post(
                    "/chat/stream/v4",
                    json={**base, "memory_agent_config": config},
                )
                self.assertEqual(response.status_code, 400)
                self.assertEqual(
                    response.get_json()["error"]["code"],
                    "context_v2_invalid_memory_agent_config",
                )

    def test_pending_interaction_lookup_returns_normal_none_response(self) -> None:
        with mock.patch.object(
            miso_routes,
            "get_pending_interaction",
            return_value={"status": "none", "session_id": "chat-1"},
        ) as lookup:
            response = self.client.get(
                "/chat/interactions/pending?session_id=chat-1"
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.get_json(),
            {"status": "none", "session_id": "chat-1"},
        )
        lookup.assert_called_once_with("chat-1")

    def test_execution_cancel_route_forwards_exact_attempt_and_is_idempotent(self) -> None:
        result = {
            "status": "ok",
            "execution_id": "chat-1",
            "attempt_id": "attempt-1",
            "disposition": "unchanged",
            "state": "cancelled",
            "cancellation": {"reason": "user_stop"},
        }
        with mock.patch.object(
            miso_routes,
            "cancel_chat_execution",
            return_value=result,
        ) as cancel:
            response = self.client.post(
                "/chat/executions/cancel",
                json={
                    "execution_id": "chat-1",
                    "attempt_id": "attempt-1",
                    "owner_chat_id": "owner-chat-1",
                    "interaction_id": "interaction-1",
                    "reason": "user_stop",
                    "idempotency_key": "stop:chat-1:attempt-1",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), result)
        cancel.assert_called_once_with(
            session_id="chat-1",
            attempt_id="attempt-1",
            source_attempt_id="",
            owner_chat_id="owner-chat-1",
            expected_interaction_id="interaction-1",
            reason="user_stop",
        )

    def test_execution_cancel_route_requires_both_identifiers(self) -> None:
        with mock.patch.object(miso_routes, "cancel_chat_execution") as cancel:
            response = self.client.post(
                "/chat/executions/cancel",
                json={
                    "execution_id": "chat-1",
                    "owner_chat_id": "owner-chat-1",
                },
            )

        self.assertEqual(response.status_code, 400)
        self.assertIn("attempt_id", response.get_json()["error"]["message"])
        cancel.assert_not_called()

    def test_execution_cancel_route_requires_exact_owner_chat_id(self) -> None:
        with mock.patch.object(miso_routes, "cancel_chat_execution") as cancel:
            missing = self.client.post(
                "/chat/executions/cancel",
                json={
                    "execution_id": "execution-1",
                    "attempt_id": "attempt-1",
                },
            )
            invalid = self.client.post(
                "/chat/executions/cancel",
                json={
                    "execution_id": "execution-1",
                    "attempt_id": "attempt-1",
                    "owner_chat_id": "not valid owner",
                },
            )

        self.assertEqual(missing.status_code, 400)
        self.assertEqual(invalid.status_code, 400)
        self.assertIn("owner_chat_id", missing.get_json()["error"]["message"])
        cancel.assert_not_called()

    def test_confirmation_persists_receipt_before_waking_live_waiter(self) -> None:
        from durable_interaction_host import (
            DurableInteractionReceiptHandoff,
            DurableInteractionReceiptResult,
        )
        from unchain.interaction import (
            INTERACTION_KIND_TOOL_APPROVAL,
            build_interaction_receipt,
            build_interaction_request,
        )

        call_order = []
        durable_request = build_interaction_request(
            session_id="chat-1",
            kind=INTERACTION_KIND_TOOL_APPROVAL,
            source_run_id="run-1",
            occurrence="call-route-handoff",
            payload={"call_id": "call-route-handoff"},
            response_contract={"type": "object"},
            created_revision=1,
        )
        receipt = build_interaction_receipt(
            durable_request,
            {
                "approved": True,
                "reason": "",
                "modified_arguments": None,
            },
            submitted_by="ui:test",
            submitted_at_ms=1,
        )
        handoff = DurableInteractionReceiptHandoff.from_persisted_receipt(
            session_id="chat-1",
            receipt=receipt,
        )
        durable_result = DurableInteractionReceiptResult(
            {
                "status": "ok",
                "disposition": "receipt_recorded",
                "session_id": "chat-1",
                "interaction_id": durable_request.interaction_id,
                "receipt_id": receipt.receipt_id,
            },
            handoff=handoff,
        )
        with mock.patch.object(
            miso_routes,
            "submit_tool_confirmation",
            side_effect=lambda **_kwargs: call_order.append("live") or True,
        ) as live_submit, mock.patch.object(
            miso_routes,
            "record_interaction_receipt",
            side_effect=lambda **_kwargs: call_order.append("durable")
            or durable_result,
        ) as durable_submit:
            response = self.client.post(
                "/chat/tool/confirmation",
                json={
                    "confirmation_id": durable_request.interaction_id,
                    "session_id": "chat-1",
                    "approved": True,
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["disposition"], "live_continues")
        self.assertTrue(response.get_json()["durable"])
        self.assertNotIn("response", response.get_json())
        self.assertNotIn("submitted_by", response.get_json())
        self.assertNotIn("receipt_json", response.get_json())
        self.assertEqual(call_order, ["durable", "live"])
        live_submit.assert_called_once()
        self.assertIs(
            live_submit.call_args.kwargs["durable_receipt"],
            handoff,
        )
        durable_submit.assert_called_once()

    def test_confirmation_journal_failure_after_receipt_does_not_report_continuation(self) -> None:
        call_order = []
        receipt = {
            "status": "ok",
            "disposition": "receipt_recorded",
            "session_id": "chat-1",
            "interaction_id": "interaction-1",
            "receipt_id": "receipt-1",
        }
        with self.assertLogs("route_chat", level="ERROR") as logged, mock.patch.object(
            miso_routes,
            "record_interaction_receipt",
            side_effect=lambda **_kwargs: call_order.append("durable") or receipt,
        ), mock.patch.object(
            miso_routes,
            "submit_tool_confirmation",
            side_effect=lambda **_kwargs: call_order.append("journal")
            or (_ for _ in ()).throw(RuntimeError("raw storage failure")),
        ):
            response = self.client.post(
                "/chat/tool/confirmation",
                json={
                    "confirmation_id": "interaction-1",
                    "session_id": "chat-1",
                    "approved": True,
                },
            )

        self.assertEqual(response.status_code, 500)
        self.assertEqual(call_order, ["durable", "journal"])
        self.assertEqual(
            response.get_json()["error"]["code"],
            "interaction_resolution_persistence_failed",
        )
        self.assertNotIn("raw storage failure", str(response.get_json()))
        self.assertIn("interaction_resolution_persistence_failed", logged.output[0])
        self.assertIn("Traceback", logged.output[0])
        self.assertIn("raw storage failure", logged.output[0])

    def test_confirmation_requires_a_json_boolean_decision(self) -> None:
        with mock.patch.object(
            miso_routes,
            "record_interaction_receipt",
        ) as durable_submit, mock.patch.object(
            miso_routes,
            "submit_tool_confirmation",
        ) as live_submit:
            response = self.client.post(
                "/chat/tool/confirmation",
                json={
                    "confirmation_id": "interaction-1",
                    "session_id": "chat-1",
                    "approved": "false",
                },
            )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.get_json()["error"]["code"], "invalid_request")
        self.assertIn("boolean", response.get_json()["error"]["message"])
        durable_submit.assert_not_called()
        live_submit.assert_not_called()

    def test_confirmation_labels_non_durable_live_fallback_explicitly(self) -> None:
        not_found = miso_routes.DurableInteractionHostError(
            "interaction_not_found",
            "missing",
            status_code=404,
        )
        with mock.patch.object(
            miso_routes,
            "record_interaction_receipt",
            side_effect=not_found,
        ), mock.patch.object(
            miso_routes,
            "submit_tool_confirmation",
            return_value=True,
        ):
            response = self.client.post(
                "/chat/tool/confirmation",
                json={
                    "confirmation_id": "legacy-live-1",
                    "session_id": "chat-1",
                    "approved": True,
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["disposition"], "live_only")
        self.assertFalse(response.get_json()["durable"])

    def test_confirmation_exposes_retryable_durable_store_conflict(self) -> None:
        busy = miso_routes.DurableInteractionHostError(
            "active_execution_lease",
            "busy",
            status_code=409,
            retryable=True,
        )
        with mock.patch.object(
            miso_routes,
            "record_interaction_receipt",
            side_effect=busy,
        ), mock.patch.object(
            miso_routes,
            "submit_tool_confirmation",
        ) as live_submit:
            response = self.client.post(
                "/chat/tool/confirmation",
                json={
                    "confirmation_id": "interaction-1",
                    "session_id": "chat-1",
                    "approved": True,
                },
            )

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.get_json()["error"]["code"], "active_execution_lease")
        self.assertTrue(response.get_json()["error"]["retryable"])
        live_submit.assert_not_called()

    def test_confirmation_records_durable_receipt_when_live_waiter_is_gone(self) -> None:
        with mock.patch.object(
            miso_routes,
            "submit_tool_confirmation",
            return_value=False,
        ), mock.patch.object(
            miso_routes,
            "record_interaction_receipt",
            return_value={
                "status": "ok",
                "disposition": "receipt_recorded",
                "session_id": "chat-1",
                "interaction_id": "interaction-1",
                "receipt_id": "receipt-1",
            },
        ) as durable_submit:
            response = self.client.post(
                "/chat/tool/confirmation",
                json={
                    "confirmation_id": "interaction-1",
                    "session_id": "chat-1",
                    "approved": False,
                    "reason": "no",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["disposition"], "receipt_recorded")
        durable_submit.assert_called_once_with(
            session_id="chat-1",
            interaction_id="interaction-1",
            approved=False,
            reason="no",
            modified_arguments=None,
        )

    def test_chat_stream_v3_route_is_not_registered(self) -> None:
        response = self.client.post(
            "/chat/stream/v3",
            json={"message": "hello"},
        )

        self.assertEqual(response.status_code, 404)

    def test_chat_stream_v4_emits_v4_runtime_events_and_done(self) -> None:
        mocked_events = iter(
            [
                {
                    "type": "run_started",
                    "run_id": "run-1",
                    "iteration": 0,
                    "provider": "openai",
                    "model": "gpt-5",
                },
                {
                    "type": "tool_call",
                    "run_id": "run-1",
                    "iteration": 0,
                    "tool_name": "read",
                    "call_id": "call-1",
                    "arguments": {"path": "README.md"},
                },
                {
                    "type": "tool_result",
                    "run_id": "run-1",
                    "iteration": 0,
                    "tool_name": "read",
                    "call_id": "call-1",
                    "result": {"content": "hello"},
                },
                {
                    "type": "artifact_created",
                    "run_id": "run-1",
                    "iteration": 0,
                    "artifact": {
                        "schema_version": "unchain.artifact.v1",
                        "artifact_id": "workspace_change_set:run-1",
                        "kind": "workspace_change_set",
                        "title": "Workspace changes",
                        "snapshot": {"change_set_id": "wcs_run-1"},
                        "presentation": {"surface": "run_summary", "group": "files"},
                    },
                },
                {
                    "type": "final_message",
                    "run_id": "run-1",
                    "iteration": 0,
                    "content": "done",
                },
                {
                    "type": "run_completed",
                    "run_id": "run-1",
                    "iteration": 0,
                    "status": "completed",
                },
            ]
        )

        with mock.patch.object(
            miso_routes,
            "stream_chat_events",
            return_value=mocked_events,
        ) as stream_events:
            response = self.client.post(
                "/chat/stream/v4",
                json={
                    "message": "hello",
                    "attempt_id": "attempt-v4-events",
                    "history": [],
                    "options": {"modelId": "openai:gpt-5"},
                    "trace_level": "minimal",
                },
            )
            payload_text = response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        sse_events = _parse_sse_blocks(payload_text)
        runtime_events = [
            payload for event_name, payload in sse_events if event_name == "runtime_event"
        ]
        transport_events = [event_name for event_name, _payload in sse_events]

        self.assertIn("done", transport_events)
        self.assertEqual(runtime_events[0]["run_id"], "attempt-v4-events")
        self.assertEqual(
            stream_events.call_args.kwargs["attempt_id"],
            "attempt-v4-events",
        )
        self.assertTrue(
            all(event.get("schema_version") == "v4" for event in runtime_events)
        )
        self.assertEqual(runtime_events[0]["type"], "session.started")
        self.assertEqual([event["seq"] for event in runtime_events], list(range(1, len(runtime_events) + 1)))

        event_types = [event["type"] for event in runtime_events]
        self.assertIn("step.started", event_types)
        self.assertIn("step.completed", event_types)
        self.assertIn("artifact.created", event_types)
        self.assertIn("run.completed", event_types)

        run_artifact = next(event for event in runtime_events if event["type"] == "artifact.created")
        self.assertEqual(run_artifact["surface"]["slot"], "run_summary")
        self.assertEqual(run_artifact["surface"]["scope"], "run")
        self.assertEqual(run_artifact["links"]["workspace_change_set_id"], "wcs_run-1")

    def test_chat_stream_v4_projects_private_native_child_attribution_after_normalization(self) -> None:
        from skeleton_child_events import (
            ChildEndAttribution, attach_end_attribution, attach_node_attribution,
            bind_transport_attempt, ChildNodeAttribution,
        )

        canonical_source_run_id = "canonical-native-child-source"
        transport_attempt_id = "attempt-native-child"
        child_run_id = "child-graph-run"
        node_run_id = "child-node-attempt"
        end = attach_end_attribution(
            {
                "type": "final_message", "scope": "child_end",
                "run_id": child_run_id, "content": "committed child End",
            },
            ChildEndAttribution(
                root_run_id=canonical_source_run_id, parent_run_id="parent-node-attempt",
                child_run_id=child_run_id, graph_id="child-graph-id",
            ),
        )
        end = bind_transport_attempt(
            end, root_run_id=canonical_source_run_id,
            transport_attempt_id=transport_attempt_id,
        )
        child_node = attach_node_attribution(
            {
                "type": "response_received", "run_id": node_run_id,
                "parent_run_id": child_run_id, "response_id": "child-response",
            },
            ChildNodeAttribution(
                root_run_id=canonical_source_run_id, parent_run_id="parent-node-attempt",
                child_run_id=child_run_id, graph_id="child-graph-id",
                node_run_id=node_run_id, source_type="response_received",
            ),
        )
        child_node = bind_transport_attempt(
            child_node, root_run_id=canonical_source_run_id,
            transport_attempt_id=transport_attempt_id,
        )
        child_final = bind_transport_attempt(attach_node_attribution({
            "type": "final_message", "scope": "node", "run_id": node_run_id,
            "content": "native child model text",
        }, ChildNodeAttribution(
            root_run_id=canonical_source_run_id, parent_run_id="parent-node-attempt",
            child_run_id=child_run_id, graph_id="child-graph-id",
            node_run_id=node_run_id, source_type="final_message",
        )), root_run_id=canonical_source_run_id, transport_attempt_id=transport_attempt_id)
        with mock.patch.object(
            miso_routes, "stream_chat_events",
            return_value=iter([
                child_node,
                child_final,
                end,
                {"type": "final_message", "run_id": transport_attempt_id, "content": "root final"},
            ]),
        ):
            response = self.client.post(
                "/chat/stream/v4",
                json={
                    "message": "hello", "attempt_id": transport_attempt_id, "history": [],
                    "options": {"modelId": "openai:gpt-5"}, "trace_level": "minimal",
                },
            )
            payload_text = response.get_data(as_text=True)

        runtime_events = [
            payload for name, payload in _parse_sse_blocks(payload_text)
            if name == "runtime_event"
        ]
        child_model = next(
            event for event in runtime_events
            if event.get("run_id") == node_run_id and event.get("type") == "step.completed"
        )
        child_end = next(
            event for event in runtime_events
            if event.get("run_id") == child_run_id and event.get("type") == "step.completed"
        )
        root_finals = [
            event for event in runtime_events
            if event.get("run_id") == transport_attempt_id
            and event.get("type") == "step.completed"
            and event.get("payload", {}).get("final_text") == "root final"
        ]
        self.assertNotEqual(canonical_source_run_id, transport_attempt_id)
        self.assertEqual(child_model["links"]["parent_run_id"], child_run_id)
        native_final = next(event for event in runtime_events if
            event.get("run_id") == node_run_id and
            event.get("payload", {}).get("final_text") == "native child model text")
        self.assertEqual(native_final["links"]["parent_run_id"], child_run_id)
        self.assertEqual(native_final["payload"]["step_type"], "model_response")
        self.assertEqual(child_end["links"]["parent_run_id"], "parent-node-attempt")
        self.assertEqual(child_end["payload"]["final_text"], "committed child End")
        self.assertEqual(len(root_finals), 1)
        self.assertTrue(all("_pupu_skeleton_child_attribution" not in event for event in runtime_events))

    def test_private_child_binding_keeps_root_and_transport_attempt_distinct(self) -> None:
        from skeleton_child_events import (
            ChildEndAttribution, ChildNodeAttribution, attach_end_attribution,
            attach_node_attribution, bind_transport_attempt,
            project_attribution, strip_attribution,
        )

        raw = attach_node_attribution({
            "type": "response_received", "run_id": "child-N", "parent_run_id": "child-C",
        }, ChildNodeAttribution(
            root_run_id="root-R", parent_run_id="parent-P", child_run_id="child-C",
            graph_id="child-G", node_run_id="child-N", source_type="response_received",
        ))
        bound = bind_transport_attempt(
            raw, root_run_id="root-R", transport_attempt_id="transport-T",
        )
        clean, attribution = strip_attribution(bound)
        self.assertEqual(clean["run_id"], "child-N")
        self.assertEqual(attribution.root_run_id, "root-R")
        self.assertEqual(attribution.parent_run_id, "parent-P")
        self.assertEqual(attribution.child_run_id, "child-C")
        self.assertEqual(attribution.node_run_id, "child-N")
        self.assertEqual(attribution.transport_attempt_id, "transport-T")

        projected = project_attribution(
            {"run_id": "child-N", "links": {}}, attribution,
            transport_attempt_id="transport-T",
        )
        self.assertEqual(projected["links"]["parent_run_id"], "child-C")
        with self.assertRaisesRegex(ValueError, "transport attempt"):
            project_attribution(
                {"run_id": "child-N", "links": {}}, attribution,
                transport_attempt_id="other-T",
            )
        with self.assertRaisesRegex(ValueError, "another root"):
            bind_transport_attempt(
                raw, root_run_id="other-R", transport_attempt_id="transport-T",
            )

        spoof = {
            **clean,
            "_pupu_skeleton_child_attribution": {
                "root_run_id": "root-R", "transport_attempt_id": "transport-T",
                "node_run_id": "child-N",
            },
        }
        stripped, untrusted = strip_attribution(spoof)
        self.assertNotIn("_pupu_skeleton_child_attribution", stripped)
        self.assertIsNone(untrusted)

        end_raw = attach_end_attribution({
            "type": "final_message", "run_id": "child-C", "content": "committed",
        }, ChildEndAttribution(
            root_run_id="root-R", parent_run_id="parent-P", child_run_id="child-C",
            graph_id="child-G",
        ))
        end_bound = bind_transport_attempt(
            end_raw, root_run_id="root-R", transport_attempt_id="transport-T",
        )
        end_clean, end_attribution = strip_attribution(end_bound)
        self.assertEqual(end_attribution.root_run_id, "root-R")
        self.assertEqual(end_attribution.transport_attempt_id, "transport-T")
        end_projected = project_attribution(
            {"run_id": "child-C", "links": {}}, end_attribution,
            transport_attempt_id="transport-T",
        )
        self.assertEqual(end_projected["links"]["parent_run_id"], "parent-P")

    def test_chat_stream_v4_resume_mode_allows_empty_message(self) -> None:
        mocked_events = iter(
            [
                {
                    "type": "final_message",
                    "run_id": "run-resumed",
                    "iteration": 2,
                    "content": "resumed",
                },
                {
                    "type": "run_completed",
                    "run_id": "run-resumed",
                    "iteration": 2,
                    "status": "completed",
                },
            ]
        )
        with mock.patch.object(
            miso_routes,
            "resume_chat_interaction_events",
            return_value=mocked_events,
        ) as resume_events, mock.patch.object(
            miso_routes,
            "stream_chat_events",
        ) as fresh_events:
            response = self.client.post(
                "/chat/stream/v4",
                json={
                    "mode": "resume_interaction",
                    "attempt_id": "attempt-v4-resume",
                    "source_attempt_id": "attempt-v4-source",
                    "threadId": "chat-1",
                    "interaction_id": "interaction-1",
                    "options": {"modelId": "openai:gpt-5"},
                },
            )
            payload_text = response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        resume_events.assert_called_once()
        self.assertEqual(
            resume_events.call_args.kwargs["session_id"],
            "chat-1",
        )
        self.assertEqual(
            resume_events.call_args.kwargs["interaction_id"],
            "interaction-1",
        )
        self.assertEqual(
            resume_events.call_args.kwargs["attempt_id"],
            "attempt-v4-resume",
        )
        self.assertEqual(
            resume_events.call_args.kwargs["source_attempt_id"],
            "attempt-v4-source",
        )
        fresh_events.assert_not_called()
        event_types = [
            payload.get("type")
            for event_name, payload in _parse_sse_blocks(payload_text)
            if event_name == "runtime_event"
        ]
        self.assertIn("run.completed", event_types)
        self.assertIn("done", [name for name, _ in _parse_sse_blocks(payload_text)])

    def test_chat_stream_v4_forwards_only_sanitized_completion_bundle(self) -> None:
        mocked_events = iter(
            [
                {
                    "type": "stream_summary",
                    "bundle": {
                        "model": "gpt-5",
                        "memory_v2": {
                            "mode": "active",
                            "context_build": {
                                "pressure_ratio": 0.91,
                                "checkpoint_ref": "pupu://artifact/checkpoint-1@1",
                            },
                        },
                        "provider_request": {"api_key": "must-not-leak"},
                    },
                },
                {
                    "type": "run_completed",
                    "run_id": "run-summary",
                    "iteration": 0,
                    "status": "completed",
                },
            ]
        )

        with mock.patch.object(
            miso_routes,
            "stream_chat_events",
            return_value=mocked_events,
        ), mock.patch.object(
            route_chat,
            "_execution_attempt_cancelled",
            return_value=False,
        ):
            response = self.client.post(
                "/chat/stream/v4",
                json={
                    "message": "hello",
                    "attempt_id": "attempt-v4-summary",
                    "history": [],
                    "options": {"modelId": "openai:gpt-5"},
                },
            )
            payload_text = response.get_data(as_text=True)

        done_payload = next(
            payload
            for event_name, payload in _parse_sse_blocks(payload_text)
            if event_name == "done"
        )
        self.assertEqual(done_payload["bundle"]["model"], "gpt-5")
        self.assertEqual(done_payload["bundle"]["memory_v2"]["mode"], "active")
        self.assertNotIn("provider_request", done_payload["bundle"])
        self.assertNotIn("must-not-leak", payload_text)

    def test_completion_bundle_with_schema_never_falls_back_to_legacy(self) -> None:
        from run_bundle_adapter import RunBundleProjectionError

        for bundle in (
            {"schema": "unchain.run_bundle.v999", "consumed_tokens": 12},
            {"schema": "unchain.run_bundle.v1", "consumed_tokens": 12},
        ):
            with self.subTest(schema=bundle["schema"]):
                with self.assertRaises(RunBundleProjectionError):
                    route_chat._sanitize_v4_completion_bundle(bundle)

    def test_chat_stream_v4_forwards_completion_diagnostics_beside_bundle(self) -> None:
        from completion_diagnostics import build_completion_diagnostics

        diagnostics = build_completion_diagnostics(
            {
                "schema_version": "memory_v2.context.v1",
                "mode": "shadow",
                "trace_status": "partial",
                "available_input_tokens": 42_000,
                "unknown": "drop-me",
            }
        )
        mocked_events = iter(
            [
                {
                    "type": "stream_summary",
                    "bundle": {"model": "gpt-5", "status": "completed"},
                    "completion_diagnostics": diagnostics,
                },
                {
                    "type": "run_completed",
                    "run_id": "run-diagnostics",
                    "iteration": 0,
                    "status": "completed",
                },
            ]
        )

        with mock.patch.object(
            miso_routes,
            "stream_chat_events",
            return_value=mocked_events,
        ), mock.patch.object(
            route_chat,
            "_execution_attempt_cancelled",
            return_value=False,
        ):
            response = self.client.post(
                "/chat/stream/v4",
                json={
                    "message": "hello",
                    "attempt_id": "attempt-v4-diagnostics",
                    "history": [],
                    "options": {"modelId": "openai:gpt-5"},
                },
            )
            payload_text = response.get_data(as_text=True)
        diagnostics_done = [
            payload
            for event_name, payload in _parse_sse_blocks(payload_text)
            if event_name == "done" and "completion_diagnostics" in payload
        ]
        self.assertEqual(len(diagnostics_done), 1, payload_text)
        done_payload = diagnostics_done[0]
        self.assertEqual(done_payload["bundle"]["model"], "gpt-5")
        self.assertEqual(
            done_payload["completion_diagnostics"]["memory_v2"],
            {
                "available_input_tokens": 42_000,
                "mode": "shadow",
                "schema_version": "memory_v2.context.v1",
                "trace_status": "partial",
            },
        )

    def test_chat_stream_v4_resume_mode_requires_existing_thread_id(self) -> None:
        with mock.patch.object(
            miso_routes,
            "resume_chat_interaction_events",
        ) as resume_events:
            response = self.client.post(
                "/chat/stream/v4",
                json={
                    "mode": "resume_interaction",
                    "attempt_id": "attempt-v4-missing-thread",
                    "interaction_id": "interaction-1",
                },
            )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.get_json()["error"]["code"], "invalid_request")
        resume_events.assert_not_called()

    def test_chat_stream_v4_emits_run_failed_for_stream_exception(self) -> None:
        def failing_stream_chat_events(**_kwargs):
            yield {
                "type": "run_started",
                "run_id": "run-1",
                "iteration": 0,
            }
            raise RuntimeError("boom")

        with mock.patch.object(
            miso_routes,
            "stream_chat_events",
            side_effect=failing_stream_chat_events,
        ):
            response = self.client.post(
                "/chat/stream/v4",
                json={
                    "message": "hello",
                    "attempt_id": "attempt-v4-error",
                    "history": [],
                    "options": {"modelId": "openai:gpt-5"},
                },
            )
            payload_text = response.get_data(as_text=True)

        self.assertEqual(response.status_code, 200)
        runtime_events = [
            payload
            for event_name, payload in _parse_sse_blocks(payload_text)
            if event_name == "runtime_event"
        ]

        failed = next(event for event in runtime_events if event["type"] == "run.failed")
        self.assertEqual(failed["schema_version"], "v4")
        self.assertEqual(failed["payload"]["error"]["message"], "boom")
        self.assertEqual(failed["payload"]["error"]["code"], "stream_failed")

    def test_chat_stream_v4_seals_failed_bundle_before_error_done(self) -> None:
        from unchain.run_bundle import (
            RunBundleReducer,
            RunIdentity,
            RunLifecycle,
        )

        failed_bundle = RunBundleReducer.reduce(
            identity=RunIdentity(
                execution_id="thread-failed-bundle",
                attempt_id="attempt-v4-failed-bundle",
                root_run_id="attempt-v4-failed-bundle",
                run_id="attempt-v4-failed-bundle",
                parent_run_id=None,
                relation="root",
            ),
            lifecycle=RunLifecycle(
                status="failed",
                started_at="2026-08-14T00:00:00.000000000Z",
                completed_at="2026-08-14T00:00:01.000000000Z",
            ),
            receipts=(),
        ).to_dict()

        def failing_stream_chat_events(**_kwargs):
            yield {
                "type": "stream_summary",
                "run_id": "attempt-v4-failed-bundle",
                "iteration": 0,
                "bundle": failed_bundle,
            }
            raise RuntimeError("provider failed")

        with mock.patch.object(
            miso_routes,
            "stream_chat_events",
            side_effect=failing_stream_chat_events,
        ):
            response = self.client.post(
                "/chat/stream/v4",
                json={
                    "message": "hello",
                    "threadId": "thread-failed-bundle",
                    "attempt_id": "attempt-v4-failed-bundle",
                    "history": [],
                    "options": {"modelId": "openai:gpt-5"},
                },
            )
            payload_text = response.get_data(as_text=True)

        done_payload = next(
            payload
            for event_name, payload in _parse_sse_blocks(payload_text)
            if event_name == "done"
        )
        self.assertEqual(done_payload["error"]["code"], "stream_failed")
        self.assertEqual(done_payload["bundle"], failed_bundle)
        self.assertEqual(done_payload["bundle"]["lifecycle"]["status"], "failed")
        self.assertNotIn("provider failed", json.dumps(done_payload["bundle"]))

    def test_context_v2_stream_error_exposes_only_allowlisted_reason(self) -> None:
        class ProjectionError(RuntimeError):
            code = "context_v2_journal_message_projection_invalid"

            def __init__(self, reason: str) -> None:
                self.reason = reason
                super().__init__(self.code)

        code, message = route_chat._normalize_stream_error(
            ProjectionError("terminal_scope_conflict")
        )
        self.assertEqual(code, "context_v2_journal_message_projection_invalid")
        self.assertEqual(
            message,
            "context_v2_journal_message_projection_invalid: terminal_scope_conflict",
        )

        code, message = route_chat._normalize_stream_error(
            ProjectionError("private/path/or/provider-body")
        )
        self.assertEqual(code, "context_v2_journal_message_projection_invalid")
        self.assertEqual(message, "context_v2_journal_message_projection_invalid")

        unknown = ProjectionError("terminal_scope_conflict")
        unknown.code = "context_v2_private/path"
        code, message = route_chat._normalize_stream_error(unknown)
        self.assertEqual(code, "context_v2_failed")
        self.assertEqual(message, "context_v2_failed")


if __name__ == "__main__":
    unittest.main()

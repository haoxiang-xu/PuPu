"""Issue #250: registered secrets never cross the chat SSE / transcript boundary.

Every test drives the real Flask app and the real ``RuntimeEventBridge`` from
the runtime selected by ``unchain_adapter``; only the run generator is
substituted, because it is the producer of raw events, not the boundary under
test. Contract record: BC-001..BC-005 / SEQ-001 / AC-001..AC-008 on #250.
"""

import base64
import json
import os
import random
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest
import urllib.parse
from pathlib import Path
from unittest import mock

SERVER_ROOT = Path(__file__).resolve().parents[1]
if str(SERVER_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVER_ROOT))

import app as miso_app  # noqa: E402
import routes as miso_routes  # noqa: E402
import route_chat  # noqa: E402
import chat_stream_redaction  # noqa: E402
from secret_redaction import REDACTION_MARKER, Redactor  # noqa: E402
from secret_scrub_registry import (  # noqa: E402
    get_secret_scrub_registry,
    register_secret_values,
)

SECRET = "sk-live-SECRET1234567890abcdef"
MCP_SECRET = "mcp-vault-token-0f9e8d7c6b5a"
NEAR_MISS = "sk-live-SECRET1234567890abcdeX"


def _parse_sse_blocks(payload_text: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    for block in payload_text.split("\n\n"):
        event_name = ""
        data_text = ""
        for line in block.splitlines():
            if line.startswith("event:"):
                event_name = line.split(":", 1)[1].strip()
            if line.startswith("data:"):
                data_text = line.split(":", 1)[1].strip()
        if event_name and data_text:
            events.append((event_name, json.loads(data_text)))
    return events


def _encodings(value: str) -> list[str]:
    raw = value.encode("utf-8")
    return [
        value,
        urllib.parse.quote(value, safe=""),
        base64.b64encode(raw).decode("ascii"),
        raw.hex(),
    ]


def _text_deltas(events: list[tuple[str, dict]], kind: str = "text") -> list[str]:
    return [
        payload["payload"]["delta"]
        for name, payload in events
        if name == "runtime_event"
        and payload.get("type") == "step.delta"
        and payload.get("payload", {}).get("kind") == kind
    ]


class _RegistryIsolation(unittest.TestCase):
    def setUp(self) -> None:
        data = tempfile.TemporaryDirectory()
        self.addCleanup(data.cleanup)
        environment = mock.patch.dict(os.environ, {"UNCHAIN_DATA_DIR": data.name})
        environment.start()
        self.addCleanup(environment.stop)
        registry = get_secret_scrub_registry()
        registry.reset_for_tests()
        self.addCleanup(registry.reset_for_tests)
        self.client = miso_app.create_app().test_client()

    def _post_v4(self, events, *, json_body=None, patch="stream_chat_events"):
        body = {
            "message": "hello",
            "attempt_id": "attempt-250",
            "threadId": "thread-250",
            "options": {"modelId": "openai:gpt-5"},
        }
        if json_body:
            body.update(json_body)
        kwargs = {"side_effect": events} if callable(events) else {"return_value": iter(events)}
        with mock.patch.object(miso_routes, patch, **kwargs):
            response = self.client.post("/chat/stream/v4", json=body)
            text = response.get_data(as_text=True)
        self.assertEqual(response.status_code, 200)
        return text, _parse_sse_blocks(text)

    def _post_v2(self, events):
        kwargs = {"side_effect": events} if callable(events) else {"return_value": iter(events)}
        with mock.patch.object(miso_routes, "stream_chat_events", **kwargs):
            response = self.client.post(
                "/chat/stream/v2",
                json={"message": "hello", "threadId": "thread-250-v2",
                      "options": {"modelId": "openai:gpt-5"}},
            )
            text = response.get_data(as_text=True)
        self.assertEqual(response.status_code, 200)
        return text, _parse_sse_blocks(text)

    def assertNoSecret(self, wire: str, *values: str) -> None:
        for value in values:
            for encoded in _encodings(value):
                self.assertNotIn(encoded, wire)


def _tool_and_answer_events(secret: str):
    return [
        {"type": "run_started", "run_id": "run-1", "iteration": 0},
        {"type": "tool_call", "run_id": "run-1", "iteration": 0, "tool_name": "shell",
         "call_id": "c1", "arguments": {"command": f"curl -H 'x-api-key: {secret}' x"}},
        {"type": "tool_result", "run_id": "run-1", "iteration": 0, "tool_name": "shell",
         "call_id": "c1", "result": {"ok": True, "stdout": f"OPENAI_API_KEY={secret}\n"
                                     f"url=https://x/?k={urllib.parse.quote(secret, safe='')}\n"
                                     f"b64={base64.b64encode(secret.encode()).decode()}"}},
        {"type": "tool_call", "run_id": "child-run", "iteration": 1, "tool_name": "shell",
         "call_id": "c2", "arguments": {"command": f"echo {secret}"}},
        {"type": "final_message", "run_id": "run-1", "iteration": 0,
         "content": f"Your key is {secret}"},
        {"type": "run_completed", "run_id": "run-1", "iteration": 0, "status": "completed"},
    ]


class LiveStreamRedactionTests(_RegistryIsolation):
    def test_ac001_registered_value_never_reaches_the_v4_wire(self) -> None:
        self.assertTrue(register_secret_values((SECRET,), source="provider"))
        wire, events = self._post_v4(_tool_and_answer_events(SECRET))

        self.assertNoSecret(wire, SECRET)
        self.assertIn(REDACTION_MARKER, wire)
        final = next(p for n, p in events if n == "runtime_event"
                     and p["type"] == "step.completed" and "final_text" in p["payload"])
        self.assertEqual(final["payload"]["final_text"], f"Your key is {REDACTION_MARKER}")
        self.assertEqual(events[-1][0], "done")

    def test_ac001_second_request_in_same_process_stays_redacted(self) -> None:
        register_secret_values((SECRET,), source="provider")
        for attempt in ("attempt-a", "attempt-b"):
            with self.subTest(attempt=attempt):
                wire, _ = self._post_v4(_tool_and_answer_events(SECRET),
                                        json_body={"attempt_id": attempt})
                self.assertNoSecret(wire, SECRET)

    def test_ac001_registered_value_never_reaches_the_v2_wire(self) -> None:
        register_secret_values((SECRET,), source="provider")
        wire, events = self._post_v2(_tool_and_answer_events(SECRET))
        self.assertNoSecret(wire, SECRET)
        self.assertIn(REDACTION_MARKER, wire)
        self.assertEqual(events[-1][1]["type"], "done")

    def test_ac004_value_registered_mid_run_is_redacted_from_next_frame(self) -> None:
        def run(**_kwargs):
            yield {"type": "run_started", "run_id": "run-1", "iteration": 0}
            register_secret_values((MCP_SECRET,), source="mcp")
            yield {"type": "tool_result", "run_id": "run-1", "iteration": 0,
                   "tool_name": "mcp", "call_id": "c1", "result": {"value": MCP_SECRET}}
            yield {"type": "final_message", "run_id": "run-1", "iteration": 0,
                   "content": f"token {MCP_SECRET}"}

        wire, _ = self._post_v4(run)
        self.assertNoSecret(wire, MCP_SECRET)

    def test_ac005_request_options_register_before_the_first_frame(self) -> None:
        # Simulates resume after a cold restart: nothing registered, the key only
        # travels in the request options, and the resumed run never resolves it.
        events = [
            {"type": "tool_result", "run_id": "run-r", "iteration": 2, "tool_name": "shell",
             "call_id": "c1", "result": {"stdout": SECRET}},
            {"type": "final_message", "run_id": "run-r", "iteration": 2, "content": SECRET},
            {"type": "run_completed", "run_id": "run-r", "iteration": 2, "status": "completed"},
        ]
        wire, _ = self._post_v4(events, patch="resume_chat_interaction_events", json_body={
            "mode": "resume_interaction",
            "message": "",
            "source_attempt_id": "attempt-source",
            "interaction_id": "interaction-1",
            "options": {"modelId": "openai:gpt-5", "openaiApiKey": SECRET},
        })
        self.assertNoSecret(wire, SECRET)


class ErrorTerminalRedactionTests(_RegistryIsolation):
    @staticmethod
    def _boom(secret):
        def run(**_kwargs):
            yield {"type": "run_started", "run_id": "run-1", "iteration": 0}
            raise RuntimeError(
                f"Client error '401 Unauthorized' for url "
                f"'https://x.example/v1?key={secret}&alt=sse' Authorization: Bearer {secret}"
            )
        return run

    def test_ac002_v4_failure_frame_and_done_error_are_redacted(self) -> None:
        register_secret_values((SECRET,), source="provider")
        wire, events = self._post_v4(self._boom(SECRET))
        self.assertNoSecret(wire, SECRET)
        failed = next(p for n, p in events if n == "runtime_event" and p["type"] == "run.failed")
        done = events[-1][1]
        self.assertEqual(failed["payload"]["error"]["code"], "stream_failed")
        self.assertEqual(done["error"]["code"], "stream_failed")
        self.assertIn("401 Unauthorized", done["error"]["message"])
        self.assertEqual(failed["payload"]["error"]["message"], done["error"]["message"])

    def test_ac002_shape_redaction_covers_unregistered_error_credentials(self) -> None:
        other = "AIzaUnregisteredGatewayKey987654"
        _, events = self._post_v4(self._boom(other))
        message = events[-1][1]["error"]["message"]
        self.assertNotIn(other, message)
        self.assertIn("x.example/v1", message)

    def test_ac007_error_shape_rules_leave_ordinary_error_prose_alone(self) -> None:
        prose = "Token limit reached; basic auth disabled; tokens: 4096 exceeded"
        self.assertEqual(chat_stream_redaction.redact_stream_error_message(prose), prose)
        self.assertEqual(
            chat_stream_redaction.redact_stream_error_message("Basic dXNlcjpwYXNz rejected"),
            "Basic *** rejected",
        )

    def test_ac002_v2_error_frame_is_redacted(self) -> None:
        register_secret_values((SECRET,), source="provider")
        wire, events = self._post_v2(self._boom(SECRET))
        self.assertNoSecret(wire, SECRET)
        error = events[-1][1]
        self.assertEqual(error["type"], "error")
        self.assertEqual(error["payload"]["code"], "stream_failed")

    def test_ac002_invalid_key_message_and_context_codes_are_unchanged(self) -> None:
        class AuthenticationError(Exception):
            pass

        code, message = route_chat._normalize_stream_error(AuthenticationError(f"bad {SECRET}"))
        self.assertEqual(code, "invalid_api_key")
        self.assertNotIn(SECRET, message)
        code, message = route_chat._normalize_stream_error(RuntimeError("memory_unavailable: store offline"))
        self.assertEqual((code, message), ("memory_unavailable", "store offline"))


def _token_events(chunks, *, run_id="run-1"):
    events = [{"type": "run_started", "run_id": run_id, "iteration": 0}]
    events += [{"type": "token_delta", "run_id": run_id, "iteration": 0, "delta": c} for c in chunks]
    events.append({"type": "final_message", "run_id": run_id, "iteration": 0,
                   "content": "".join(chunks)})
    events.append({"type": "run_completed", "run_id": run_id, "iteration": 0, "status": "completed"})
    return events


class SplitDeltaRedactionTests(_RegistryIsolation):
    def _assert_split(self, chunks, expected_text):
        wire, events = self._post_v4(_token_events(chunks))
        self.assertNoSecret(wire, SECRET)
        deltas = _text_deltas(events)
        self.assertEqual(len(deltas), len(chunks))
        self.assertEqual("".join(deltas), expected_text)
        seqs = [p["seq"] for n, p in events if n == "runtime_event"]
        self.assertEqual(seqs, sorted(seqs))
        self.assertEqual(len(seqs), len(set(seqs)))
        return events

    def test_ac003_value_split_across_two_deltas_is_redacted(self) -> None:
        register_secret_values((SECRET,), source="provider")
        self._assert_split(["Your key: sk-live-SEC", "RET1234567890abcdef ok"],
                           f"Your key: {REDACTION_MARKER} ok")

    def test_ac003_value_split_across_many_one_char_deltas(self) -> None:
        register_secret_values((SECRET,), source="provider")
        text = f"a {SECRET} b {SECRET}"
        self._assert_split(list(text), f"a {REDACTION_MARKER} b {REDACTION_MARKER}")

    def test_ac003_pending_tail_is_flushed_before_failure(self) -> None:
        register_secret_values((SECRET,), source="provider")

        def run(**_kwargs):
            yield {"type": "run_started", "run_id": "run-1", "iteration": 0}
            yield {"type": "token_delta", "run_id": "run-1", "iteration": 0, "delta": "partial sk-li"}
            raise RuntimeError("provider dropped")

        wire, events = self._post_v4(run)
        self.assertEqual("".join(_text_deltas(events)), "partial sk-li")
        names = [p.get("type") for n, p in events if n == "runtime_event"]
        self.assertLess(names.index("step.delta"), names.index("run.failed"))
        self.assertEqual(events[-1][0], "done")

    def test_ac003_random_splits_never_drop_duplicate_or_leak(self) -> None:
        register_secret_values((SECRET, MCP_SECRET), source="provider")
        rng = random.Random(250)
        source = (f"x {SECRET} {NEAR_MISS} y {MCP_SECRET}{SECRET} "
                  f"{urllib.parse.quote(SECRET, safe='')} z sk-li")
        expected = Redactor((SECRET, MCP_SECRET)).redact_text(source)
        for _ in range(60):
            cuts = sorted(rng.sample(range(1, len(source)), rng.randint(1, 25)))
            chunks = [source[i:j] for i, j in zip([0, *cuts], [*cuts, len(source)])]
            with self.subTest(chunks=len(chunks)):
                self._assert_split(chunks, expected)

    def test_ac003_reasoning_and_text_streams_keep_their_own_text(self) -> None:
        register_secret_values((SECRET,), source="provider")
        events = [
            {"type": "run_started", "run_id": "run-1", "iteration": 0},
            {"type": "reasoning", "run_id": "run-1", "iteration": 0, "delta": "think sk-live"},
            {"type": "reasoning", "run_id": "run-1", "iteration": 0, "delta": "-SECRET1234567890abcdef"},
            {"type": "token_delta", "run_id": "run-1", "iteration": 0, "delta": "answer"},
            {"type": "final_message", "run_id": "run-1", "iteration": 0, "content": "answer"},
        ]
        wire, parsed = self._post_v4(events)
        self.assertNoSecret(wire, SECRET)
        self.assertEqual("".join(_text_deltas(parsed, "reasoning")), f"think {REDACTION_MARKER}")
        self.assertEqual("".join(_text_deltas(parsed, "text")), "answer")


class OverRedactionNegativeTests(_RegistryIsolation):
    def test_ac007_lookalikes_and_ineligible_values_survive(self) -> None:
        register_secret_values((SECRET, "short-key", "123456789012345"), source="provider")
        text = f"{NEAR_MISS} api_key=my-config-value short-key 123456789012345 Bearer abc"
        events = [
            {"type": "tool_result", "run_id": "run-1", "iteration": 0, "tool_name": "shell",
             "call_id": "c1", "result": {"stdout": text}},
            {"type": "final_message", "run_id": "run-1", "iteration": 0, "content": text},
        ]
        _, parsed = self._post_v4(events)
        final = next(p for n, p in parsed if n == "runtime_event"
                     and p["type"] == "step.completed" and "final_text" in p["payload"])
        self.assertEqual(final["payload"]["final_text"], text)
        self.assertNotIn(REDACTION_MARKER, json.dumps(parsed))

    def test_ac007_empty_registry_keeps_the_serializer_byte_identical(self) -> None:
        payload = {"type": "step.delta", "payload": {"delta": "é   \"q\" sk-live-x", "n": 1.5}}
        expected = (f"event: runtime_event\n"
                    f"data: {json.dumps(payload, ensure_ascii=False, default=str)}\n\n")
        self.assertEqual(route_chat._sse_event("runtime_event", payload), expected)

    def test_ac007_empty_registry_emits_deltas_without_holdback(self) -> None:
        holdback = chat_stream_redaction.StreamDeltaHoldback(chat_stream_redaction.v4_delta_key)
        frame = {"type": "step.delta", "run_id": "r", "seq": 3,
                 "payload": {"step_id": "s", "kind": "text", "delta": "sk-li"}}
        self.assertEqual(holdback.push(frame), [frame])

    def test_ac007_marker_never_breaks_json_for_quote_heavy_values(self) -> None:
        tricky = 'ab"cd\\ef gh-ijkl'
        register_secret_values((tricky,), source="mcp")
        line = route_chat._sse_event("runtime_event", {"v": f"x{tricky}y", tricky: 1})
        data = json.loads(line.split("data: ", 1)[1])
        self.assertEqual(data, {"v": f"x{REDACTION_MARKER}y", REDACTION_MARKER: 1})


class PendingInteractionRedactionTests(_RegistryIsolation):
    def test_bc005_pending_interaction_json_is_redacted(self) -> None:
        register_secret_values((SECRET,), source="provider")
        pending = {"status": "pending", "session_id": "chat-1",
                   "request": {"arguments": {"command": f"echo {SECRET}"}}}
        with mock.patch.object(miso_routes, "get_pending_interaction", return_value=pending):
            response = self.client.get("/chat/interactions/pending?session_id=chat-1")
        self.assertEqual(response.status_code, 200)
        self.assertNotIn(SECRET, response.get_data(as_text=True))
        self.assertEqual(response.get_json()["request"]["arguments"]["command"],
                         f"echo {REDACTION_MARKER}")

    def test_bc005_pending_interaction_failure_message_is_redacted(self) -> None:
        register_secret_values((SECRET,), source="provider")
        with mock.patch.object(miso_routes, "get_pending_interaction",
                               side_effect=RuntimeError(f"journal read failed {SECRET}")):
            response = self.client.get("/chat/interactions/pending?session_id=chat-1")
        self.assertEqual(response.status_code, 500)
        self.assertNotIn(SECRET, response.get_data(as_text=True))


class ColdProcessResumeTests(unittest.TestCase):
    def test_ac005_fresh_interpreter_redacts_resume_from_first_frame(self) -> None:
        script = textwrap.dedent(f"""
            import json, os, sys
            from unittest import mock
            sys.path.insert(0, {str(SERVER_ROOT)!r})
            import app, routes, secret_scrub_registry
            assert secret_scrub_registry.redact_registered_text({SECRET!r}) == {SECRET!r}
            events = iter([
                {{"type": "tool_result", "run_id": "r", "iteration": 1, "tool_name": "t",
                  "call_id": "c", "result": {{"out": {SECRET!r}}}}},
                {{"type": "final_message", "run_id": "r", "iteration": 1, "content": {SECRET!r}}},
            ])
            with mock.patch.object(routes, "resume_chat_interaction_events", return_value=events):
                response = app.create_app().test_client().post("/chat/stream/v4", json={{
                    "mode": "resume_interaction", "attempt_id": "a2", "source_attempt_id": "a1",
                    "threadId": "chat-cold", "interaction_id": "i1",
                    "options": {{"modelId": "openai:gpt-5", "custom_provider_api_key": {SECRET!r}}},
                }})
                body = response.get_data(as_text=True)
            print(json.dumps({{"pid": os.getpid(), "status": response.status_code,
                               "leaked": {SECRET!r} in body, "redacted": "[REDACTED]" in body}}))
        """)
        with tempfile.TemporaryDirectory() as data:
            env = {**os.environ, "UNCHAIN_DATA_DIR": data}
            completed = subprocess.run([sys.executable, "-c", script], cwd=str(SERVER_ROOT),
                                       env=env, capture_output=True, text=True, timeout=120)
        self.assertEqual(completed.returncode, 0, completed.stderr[-4000:])
        result = json.loads(completed.stdout.strip().splitlines()[-1])
        self.assertNotEqual(result["pid"], os.getpid())
        self.assertEqual(result["status"], 200)
        self.assertFalse(result["leaked"])
        self.assertTrue(result["redacted"])


class PerformanceBudgetTests(_RegistryIsolation):
    def test_ac008_long_tool_output_stream_stays_within_budget(self) -> None:
        register_secret_values(tuple(f"sk-perf-{i:02d}-abcdefghijklmnop" for i in range(8)),
                               source="provider")
        chunk = "lorem ipsum dolor sit amet " * 160  # ~4 KiB of tool output per frame
        frame = {"type": "step.delta", "run_id": "r", "seq": 1,
                 "payload": {"step_id": "s", "kind": "text", "delta": chunk}}
        holdback = chat_stream_redaction.StreamDeltaHoldback(chat_stream_redaction.v4_delta_key)
        started = time.perf_counter()
        frames = 500
        for index in range(frames):
            for out in holdback.push({**frame, "seq": index}):
                route_chat._sse_event("runtime_event", out)
        for out in holdback.flush():
            route_chat._sse_event("runtime_event", out)
        per_frame_ms = (time.perf_counter() - started) * 1000 / frames
        print(f"\nAC-008 per-frame redaction+serialization: {per_frame_ms:.3f} ms "
              f"(8 registered values, {len(chunk)} chars/frame)")
        self.assertLess(per_frame_ms, 5.0)


class ClosedEnvelopeRedactionTests(_RegistryIsolation):
    def test_request_option_redaction_is_confined_to_its_stream(self) -> None:
        fixture_value = "synthetic-local-provider-fixture-250"
        content = f"The sample is {fixture_value}"
        first, _ = self._post_v4(_token_events([content]), json_body={
            "attempt_id": "attempt-250-first",
            "options": {"modelId": "openai:gpt-5", "openaiApiKey": fixture_value},
        })
        second, _ = self._post_v4(_token_events([content]), json_body={
            "attempt_id": "attempt-250-next",
        })

        self.assertNotIn(fixture_value, first)
        self.assertIn(f"The sample is {REDACTION_MARKER}", first)
        self.assertIn(content, second)

    def test_ac001_display_text_redacts_without_changing_the_wire_envelope(self) -> None:
        fixture_value = "synthetic-fixture-content-250"
        register_secret_values((fixture_value,), source="provider")
        for event_name, metadata, content_path in (
            (
                "runtime_event",
                {"type": "step.completed", "seq": 12, "event_id": "event-12",
                 "run_id": "run-250", "payload": {"step_id": "step-1", "kind": "text"}},
                ("payload", "final_text"),
            ),
            (
                "frame",
                {"type": "final_message", "seq": 6, "run_id": "run-250", "iteration": 1,
                 "timestamp_ms": 1000, "payload": {}},
                ("payload", "content"),
            ),
            (
                "done",
                {"execution_id": "thread-250", "attempt_id": "attempt-250",
                 "finished_at": 1000, "error": {"code": "stream_failed"}},
                ("error", "message"),
            ),
        ):
            with self.subTest(event_name=event_name):
                container, field = content_path
                original = {
                    **metadata,
                    container: {**metadata[container], field: f"Notice {fixture_value}"},
                }
                expected = {
                    **metadata,
                    container: {**metadata[container], field: f"Notice {REDACTION_MARKER}"},
                }
                wire = route_chat._sse_event(event_name, original)
                self.assertEqual(_parse_sse_blocks(wire), [(event_name, expected)])
                self.assertEqual(original[container][field], f"Notice {fixture_value}")

    def test_ac003_fragmented_display_uses_the_longer_registered_value(self) -> None:
        short_value = "fixture-token-core-250"
        suffix = "-regional"
        register_secret_values((short_value, short_value + suffix), source="provider")
        chunks = ["begin ", short_value, suffix, " end"]

        for version, send in ((4, self._post_v4), (2, self._post_v2)):
            with self.subTest(version=version):
                _, events = send(_token_events(chunks))
                if version == 4:
                    frames = [frame for name, frame in events if name == "runtime_event"
                              and frame["type"] == "step.delta"]
                    self.assertEqual(len({frame["event_id"] for frame in frames}), len(chunks))
                else:
                    frames = [frame for name, frame in events if name == "frame"
                              and frame["type"] == "token_delta"]
                self.assertEqual(len(frames), len(chunks))
                self.assertEqual([frame["seq"] for frame in frames],
                                 sorted({frame["seq"] for frame in frames}))
                self.assertEqual("".join(frame["payload"]["delta"] for frame in frames),
                                 f"begin {REDACTION_MARKER} end")

    def test_valid_v2_stream_keeps_public_options_and_filters_private_options(self) -> None:
        observed = []

        def run(**kwargs):
            observed.append(kwargs["options"])
            yield {"type": "final_message", "run_id": "run-250", "content": "hello"}

        with mock.patch.object(miso_routes, "stream_chat_events", side_effect=run):
            response = self.client.post(
                "/chat/stream/v2",
                json={"message": "hello", "threadId": "thread-250-valid",
                      "options": {"modelId": "openai:gpt-5", "_client_note": "discard"}},
            )
            runtime_events = _parse_sse_blocks(response.get_data(as_text=True))

        self.assertEqual(response.status_code, 200)
        self.assertEqual(observed, [{"modelId": "openai:gpt-5"}])
        self.assertEqual(runtime_events[-1][1]["type"], "done")


def test_v4_model_step_keeps_its_protocol_discriminator():
    frame = {
        "schema_version": "v4", "type": "step.delta", "seq": 8, "event_id": "event-8",
        "payload": {"step_type": "model_response", "delta": "model_response"},
    }
    redactor = Redactor(("model_response",))
    expected = {**frame, "payload": {**frame["payload"], "delta": REDACTION_MARKER}}
    wire = route_chat._sse_event("runtime_event", frame, snapshot=lambda: redactor)
    assert _parse_sse_blocks(wire) == [("runtime_event", expected)]


if __name__ == "__main__":
    unittest.main()

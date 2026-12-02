"""Offline regression for the production task-state recipe delegation path."""
from __future__ import annotations

import copy
import hashlib
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace

import pytest

import unchain_adapter as adapter
from context_memory_v2_capability import verify_context_memory_v2_capability
from memory_v2_unchain_read_adapter import open_pupu_unchain_memory_v2_reader
from memory_v2_unchain_run_binding import PupuMemoryV2TextInputDraft
from memory_v2_unchain_shadow_bridge import PupuUnchainShadowRunDraft
from recipe_loader import save_recipe
from unchain.agent.modules import DurabilityModule
from unchain.context import HandoffEnvelope
from unchain.context.task_state_runtime import TaskStateContextRuntime
from unchain.durability import mark_durable_persistence_failure
from unchain.journal import ArtifactRef
from unchain.memory import MEMORY_V2_MODULE_KEY
from unchain.subagents.types import SubagentWaitSignal
import unchain.providers.openai as openai_provider
import unchain.runtime.runtime_protocol as runtime_protocol


OWNER = "chat-active-recipe-delegation"
SESSION = "session-active-recipe-delegation"
ROOT = "attempt-active-recipe-delegation"
TASKS = ("inspect alpha-only-marker", "inspect beta-only-marker")
CHILD_OUTPUTS = ("alpha inspection complete", "beta inspection complete")


def _prove_actual_consumer() -> None:
    """Read the runtime only after the actual adapter import selected its root."""
    manifest = runtime_protocol.runtime_protocol_manifest()
    verdict = verify_context_memory_v2_capability(
        manifest=manifest, requested_mode="active"
    )
    assert verdict.ready, verdict.reason
    names = (
        "unchain", "unchain.runtime.runtime_protocol", "unchain.context.runtime",
        "unchain.context.task_state_runtime", "unchain.subagents.plugin",
    )
    origins = {}
    expected = os.environ.get("PUPU_RUNTIME_EXPECTED_IMPORT_ROOT")
    for name in names:
        module = sys.modules[name]
        path = Path(module.__file__).resolve()
        if expected:
            assert path.is_relative_to(Path(expected).resolve()), (name, str(path))
        # The CI contract runner imports the retained wheel directly. Its
        # zipimport origins are virtual paths; hash the actual loader's bytes.
        if path.is_file():
            data = path.read_bytes()
        else:
            assert Path(module.__spec__.origin).resolve() == path
            data = module.__spec__.loader.get_data(str(path))
        origins[name] = {
            "origin": str(path),
            "sha256": hashlib.sha256(data).hexdigest(),
        }
    evidence = {
        "pid": os.getpid(), "python": sys.executable, "cwd": os.getcwd(),
        "argv": sys.argv, "modules": origins,
        "runtime_manifest": manifest, "verdict": "MATCH",
        "mode": "offline-pytest",
    }
    print("[ticket-505-consumer] " + json.dumps(evidence, sort_keys=True), flush=True)
    destination = os.environ.get("PUPU_RUNTIME_CONSUMER_EVIDENCE")
    if destination:
        Path(destination).write_text(json.dumps(evidence, indent=2) + "\n")


@pytest.fixture(scope="module", autouse=True)
def _actual_runtime_consumer_evidence():
    _prove_actual_consumer()


class _ResponseStream:
    def __init__(self, output, index):
        self.response = SimpleNamespace(
            id=f"offline-response-{index}", output=output,
            usage={"input_tokens": 1, "output_tokens": 1, "total_tokens": 2},
        )

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def __iter__(self):
        yield SimpleNamespace(type="response.completed", response=self.response)


class _OfflineProvider:
    """Finite provider substitute; it never opens a transport or invokes a model."""
    def __init__(self):
        self.requests = []

    def client(self, **kwargs):
        assert set(kwargs) in ({"api_key"}, {"api_key", "max_retries"})
        assert kwargs["api_key"] == "offline-test-key"
        assert kwargs.get("max_retries", 0) == 0
        return SimpleNamespace(responses=self)

    def create(self, **kwargs):
        assert set(kwargs) <= {
            "model", "input", "stream", "tools", "store", "temperature",
            "parallel_tool_calls", "max_output_tokens", "previous_response_id",
        }, set(kwargs)
        assert kwargs["model"] == "gpt-test"
        assert kwargs["stream"] is True
        assert isinstance(kwargs["input"], list)
        for item in kwargs["input"]:
            assert type(item) is dict
            kind = item.get("type")
            allowed = {
                "function_call": {"type", "name", "arguments", "call_id", "id", "status"},
                "function_call_output": {"type", "call_id", "output", "id", "status"},
                "message": {"type", "role", "content", "id", "status"},
            }.get(kind, {"role", "content"})
            assert set(item) <= allowed, item
        self.requests.append(copy.deepcopy(kwargs))
        index = len(self.requests)
        assert index <= 5, "unexpected extra provider turn"
        if index in (1, 3):
            task_index = 0 if index == 1 else 1
            output = [{
                "type": "function_call", "call_id": f"delegate-{task_index + 1}",
                "name": "delegate_to_subagent", "arguments": json.dumps({
                    "target": "Explore", "task": TASKS[task_index],
                    "output_mode": "full_trace",
                }),
            }]
        else:
            text = CHILD_OUTPUTS[0] if index == 2 else (
                CHILD_OUTPUTS[1] if index == 4 else "parent delegation complete"
            )
            output = [{"type": "message", "role": "assistant", "content": [
                {"type": "output_text", "text": text},
            ]}]
        return _ResponseStream(output, index)


def _save_recipes():
    save_recipe({
        "name": "Explore", "description": "Offline repository scout",
        "model": "openai:gpt-test", "max_iterations": 1,
        "agent": {"prompt_format": "soul", "prompt": "Inspect the delegated task."},
        "toolkits": [], "subagent_pool": [],
        "subagent_profile": {
            "allowed_modes": ["delegate"], "output_mode": "full_trace",
            "memory_policy": "ephemeral", "parallel_safe": False,
        },
        "nodes": [{"id": "start", "type": "start"},
                  {"id": "inspect", "type": "agent"},
                  {"id": "end", "type": "end"}],
        "edges": [
            {"id": "e1", "kind": "flow", "source_node_id": "start", "source_port_id": "out",
             "target_node_id": "inspect", "target_port_id": "in"},
            {"id": "e2", "kind": "flow", "source_node_id": "inspect", "source_port_id": "out",
             "target_node_id": "end", "target_port_id": "in"},
        ],
    })
    save_recipe({
        "name": "Default", "description": "Offline manager", "max_iterations": 3,
        "model": "openai:gpt-test",
        "agent": {"prompt_format": "soul", "prompt": "Delegate both independent inspections."},
        "toolkits": [], "subagent_pool": [{"kind": "recipe_ref", "recipe_name": "Explore"}],
    })


def _production_agent(tmp_path, monkeypatch):
    for name, value in {
        "UNCHAIN_DATA_DIR": str(tmp_path), "PUPU_CONTEXT_V2_STORE_OWNER": "unchain",
        "PUPU_FEATURE_MEMORY_V2": "all", "PUPU_MEMORY_V2_MODE": "all",
        "PUPU_MEMORY_V2_CANARY_PERCENT": "100", "OPENAI_API_KEY": "offline-test-key",
        "UNCHAIN_API_KEY": "offline-test-key",
    }.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(adapter, "get_max_context_window_tokens", lambda *_args, **_kwargs: 16_384)
    monkeypatch.setattr(adapter, "get_durable_jobs_runtime", lambda: None)
    provider = _OfflineProvider()
    monkeypatch.setattr(openai_provider, "OpenAI", provider.client)
    _save_recipes()
    options = {
        "modelId": "openai:gpt-test", "recipe_name": "Default", "max_iterations": 3,
        "_memory_v2_requested": True, "_memory_v2_owner_chat_id": OWNER,
        "_memory_v2_attempt_id": ROOT,
        "_memory_v2_memory_agent_config": {"provider": "openai", "model_id": "gpt-test"},
    }
    runtime_context = adapter._memory_v2_root_runtime_context(
        options=options, execution_id=SESSION, run_id=ROOT,
    )
    draft = PupuUnchainShadowRunDraft(
        session_id=SESSION, identity=runtime_context.identity,
        grant=runtime_context.grant_for(MEMORY_V2_MODULE_KEY),
        current_input_draft=PupuMemoryV2TextInputDraft(content="inspect both independent tasks"),
    )
    agent = adapter._create_agent(options, session_id=SESSION, memory_v2_shadow_run=draft)
    return agent, runtime_context, provider


@pytest.mark.parametrize("host_observer", [True, False], ids=["host-observer", "no-host-observer"])
def test_production_task_state_recipe_delegation_preserves_two_tasks_and_completion(
    tmp_path, monkeypatch, host_observer,
):
    agent, runtime_context, provider = _production_agent(tmp_path, monkeypatch)
    assert agent._memory_v2_admission.is_active
    bridge = agent._memory_v2_unchain_active_bridge
    assert type(bridge.modules[0].runtime) is TaskStateContextRuntime
    # No handoff has been prepared by the test: the delegate tool must prepare it.
    assert bridge.modules[0].runtime.prepared_subagent_input("not-a-child") is None
    durability = [module.runtime for module in agent.spec.modules if isinstance(module, DurabilityModule)]
    assert len(durability) == 1
    graph_invocations = []
    original_graph_events = adapter._stream_recipe_graph_events

    def observe_graph_events(**kwargs):
        guard = kwargs["_execution_guard"]
        assert kwargs["_durability_runtime"] is durability[0]
        guard.assert_active()
        graph_invocations.append(kwargs)
        yield from original_graph_events(**kwargs)
        # Graph cleanup may release its borrowed view, never its parent's lease.
        guard.assert_active()

    monkeypatch.setattr(adapter, "_stream_recipe_graph_events", observe_graph_events)
    events = []
    result = agent.run(
        messages=[{"role": "user", "content": "inspect both independent tasks"}],
        session_id=SESSION, run_id=ROOT, runtime_context=runtime_context,
        max_iterations=3, max_context_window_tokens=16_384,
        callback=events.append if host_observer else None,
    )
    observed = {
        "events": [{key: value for key, value in event.items() if key in {
            "type", "status", "error", "message", "result", "output",
            "child_run_id", "parent_run_id", "run_id", "call_id",
        }} for event in events if event.get("type") not in {
            "model_request", "model_request_messages", "model_response",
            "message_delta", "message", "content_delta",
        }],
        "tool_outputs": [item for request in provider.requests for item in request["input"]
                         if item.get("type") == "function_call_output"],
    }
    print("[ticket-505-delegation] " + json.dumps(observed, default=str), flush=True)
    failures = [event for event in events if event.get("type") == "subagent_failed"
                or (event.get("type") == "subagent_completed" and event.get("status") != "completed")]
    assert not failures, failures
    assert result.status == "completed", observed
    assert len(provider.requests) == 5, observed
    assert len(graph_invocations) == 2
    assert result.messages[-1]["content"] == "parent delegation complete"
    for index, task in enumerate(TASKS):
        child_request = provider.requests[1 + index * 2]
        # Graph steps include a derived-handoff descriptor plus readable
        # canonical context; the provider must receive the actual task text.
        assert task in json.dumps(child_request["input"], ensure_ascii=False)
    root_attempt = bridge.attempt_for_run(ROOT)
    root_events = root_attempt.bundle.journal.capture_snapshot().events
    handoffs = [event for event in root_events if event.event_type == "handoff.recorded"
                and event.attempt == root_attempt.bundle.attempt]
    assert len(handoffs) == 2, [event.event_type for event in root_events]
    envelopes = [HandoffEnvelope.from_dict(event.payload["handoff_envelope"]) for event in handoffs]
    assert len({envelope.child_run_id for envelope in envelopes}) == 2
    reader = open_pupu_unchain_memory_v2_reader(root_dir=tmp_path / "memory_v2", owner_chat_id=OWNER)
    for index, envelope in enumerate(envelopes):
        assert envelope.status == "complete"
        result_artifact = ArtifactRef.from_dict(handoffs[index].payload["full_output_artifact"])
        completed_child = json.loads(root_attempt.bundle.artifacts.read_full(
            result_artifact, remaining_budget_bytes=result_artifact.byte_length,
        ))
        assert completed_child["status"] == "completed"
        assert CHILD_OUTPUTS[index] in json.dumps(completed_child, ensure_ascii=False)
        prepared = bridge.modules[0].runtime.prepared_subagent_input(envelope.child_run_id)
        assert prepared is not None
        assert prepared.parent_attempt == root_attempt.bundle.attempt
        assert prepared.child_attempt == envelope.child_attempt
        assert prepared.execution_id == SESSION
        assert prepared.call_id == f"delegate-{index + 1}"
        assert prepared.mode == "delegate"
        assert prepared.template_name == "Explore"
        assert prepared.lineage == ("pupu_developer", prepared.child_id)
        assert [dict(message) for message in prepared.input_messages] == [
            {"role": "user", "content": TASKS[index]},
        ]
        cold_events = reader.load_events(
            owner_chat_id=OWNER, session_id=SESSION, attempt_id=envelope.child_run_id,
            after=0, limit=200, include_payload=True,
        )["events"]
        assert cold_events
        assert {event["attempt_id"] for event in cold_events} == {envelope.child_run_id}
        assert {event["session_id"] for event in cold_events} == {SESSION}
        checkpoints = [event for event in cold_events if event["type"] == "subagent_completed"
                       and "result_checkpoint" in event["event"]]
        assert len(checkpoints) == 1
        checkpoint = checkpoints[0]
        assert checkpoint["event"]["status"] == "completed"
        assert checkpoint["event"]["result_checkpoint"]["child_attempt"] == envelope.child_attempt.to_dict()
        assert envelope.source_event_range.start.store_seq == checkpoint["store_seq"]
        assert envelope.source_event_range.end.store_seq == checkpoint["store_seq"]


@pytest.mark.parametrize("durability_count", [0, 2], ids=["missing", "ambiguous"])
def test_active_recipe_rejects_incomplete_durability_before_graph_execution(
    tmp_path, monkeypatch, durability_count,
):
    agent, runtime_context, provider = _production_agent(tmp_path, monkeypatch)
    original_run = adapter._WorkflowRecipeSubagentAgent.run
    graph_invocations = []

    def incomplete_runtime_run(self, *args, **kwargs):
        modules = tuple(self.spec.modules)
        inherited = [module for module in modules if isinstance(module, DurabilityModule)]
        assert len(inherited) == 1
        self.spec = SimpleNamespace(modules=(
            *(module for module in modules if not isinstance(module, DurabilityModule)),
            *(inherited * durability_count),
        ))
        return original_run(self, *args, **kwargs)

    def forbidden_graph_events(**kwargs):
        graph_invocations.append(kwargs)
        raise AssertionError("incomplete durability reached graph execution")
        yield

    monkeypatch.setattr(adapter._WorkflowRecipeSubagentAgent, "run", incomplete_runtime_run)
    monkeypatch.setattr(adapter, "_stream_recipe_graph_events", forbidden_graph_events)
    events = []
    agent.run(
        messages=[{"role": "user", "content": "inspect both independent tasks"}],
        session_id=SESSION, run_id=ROOT, runtime_context=runtime_context,
        max_iterations=3, max_context_window_tokens=16_384, callback=events.append,
    )
    failures = [event for event in events if event.get("type") == "subagent_failed"]
    assert len(failures) == 1
    assert failures[0]["error"] == "recipe-ref Context V2 requires one inherited durability runtime"
    assert not graph_invocations
    assert len(provider.requests) == 2  # Root intent and root's response to refusal.


def test_recipe_wrapper_forwards_the_exact_owned_execution_guard(monkeypatch):
    received = {}
    guard = object()

    def graph_events(**kwargs):
        received.update(kwargs)
        yield {"type": "final_message", "content": "delegated work complete"}

    monkeypatch.setattr(adapter, "_stream_recipe_graph_events", graph_events)
    child = adapter._WorkflowRecipeSubagentAgent(recipe=object(), options={}, name="Explore")
    result = child.run("delegated work", session_id=SESSION, run_id="child-run", _execution_guard=guard)
    assert received["_execution_guard"] is guard
    assert received["session_id"] == SESSION
    assert received["run_id_override"] == "child-run"
    assert result.status == "completed"
    assert result.messages[-1]["content"] == "delegated work complete"


@pytest.mark.parametrize("failure_kind", ["durable", "native-wait", "ordinary"])
def test_recipe_wrapper_preserves_durable_and_wait_signals(monkeypatch, failure_kind):
    error = (
        mark_durable_persistence_failure(RuntimeError("synthetic durable append failure"))
        if failure_kind == "durable" else (
            SubagentWaitSignal("wait-child", {"type": "tool_confirmation"})
            if failure_kind == "native-wait" else RuntimeError("ordinary child failure")
        )
    )

    def graph_events(**_kwargs):
        raise error
        yield  # Keep this failure at the generator iteration boundary.

    monkeypatch.setattr(adapter, "_stream_recipe_graph_events", graph_events)
    child = adapter._WorkflowRecipeSubagentAgent(recipe=object(), options={}, name="Explore")
    if failure_kind == "ordinary":
        result = child.run("delegated work", session_id=SESSION, run_id="child-run")
        assert result.status == "failed"
        assert result.messages[-1]["content"] == "ordinary child failure"
    else:
        with pytest.raises(type(error)) as caught:
            child.run("delegated work", session_id=SESSION, run_id="child-run")
        assert caught.value is error

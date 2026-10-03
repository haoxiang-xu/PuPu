"""Skeleton admission uses the loaded producer and independent host validation."""
from __future__ import annotations

from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import sys

import pytest

SERVER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVER_ROOT))
import unchain_adapter  # noqa: E402
from skeleton_resource_store import SkeletonResourceError, SkeletonResourceStore
from test_skeleton_resource_store import workflow
from unchain.runtime.runtime_protocol import runtime_protocol_manifest


def _resign(value):
    body = {key: value[key] for key in ("protocols", "runtime", "schema")}
    canonical = json.dumps(body, ensure_ascii=False, allow_nan=False,
                           separators=(",", ":"), sort_keys=True).encode()
    value["manifest_digest"] = "sha256:" + sha256(
        b"unchain.runtime_protocol_manifest.v1\\u0000" + canonical).hexdigest()
    return value


def _without_skeleton():
    value = runtime_protocol_manifest()
    value["protocols"] = [p for p in value["protocols"] if p["id"] != "skeleton_execution"]
    return _resign(value)


def test_resource_preflight_refuses_runtime_without_skeleton_protocol(tmp_path, monkeypatch):
    store = SkeletonResourceStore(tmp_path)
    saved = store.save_draft(workflow("admission"))
    old = _without_skeleton()
    monkeypatch.setattr("unchain.runtime.runtime_protocol.runtime_protocol_manifest", lambda: old)
    with pytest.raises(SkeletonResourceError) as error:
        store.preflight(saved["id"])
    assert (error.value.code, error.value.status) == ("skeleton_runtime_incompatible", 409)
    # Draft persistence remains available independently of run admission.
    assert store.get_resource(saved["id"])["document"] == saved["document"]
    with pytest.raises(SkeletonResourceError) as error:
        store.publish_workflow(saved["id"], expected_edit_token=saved["edit_token"])
    assert error.value.code == "skeleton_runtime_incompatible"
    assert store.get_resource(saved["id"])["versions"] == []


def test_real_producer_passes_independent_skeleton_consumer():
    from skeleton_runtime_capability import validate_skeleton_runtime_manifest, require_skeleton_runtime
    produced = runtime_protocol_manifest()
    assert validate_skeleton_runtime_manifest(produced) == produced
    assert require_skeleton_runtime() == produced


@pytest.mark.parametrize("mutation", [
    lambda value: {**value, "extra": True},
    lambda value: {**value, "schema": "unchain.runtime_protocol_manifest.v2"},
    lambda value: {**value, "manifest_digest": "sha256:" + "0" * 64},
    lambda value: {**value, "protocols": [{**value["protocols"][0], "extra": True}, *value["protocols"][1:]]},
])
def test_closed_manifest_rejects_mutated_real_producer(mutation):
    from skeleton_runtime_capability import validate_skeleton_runtime_manifest, SkeletonRuntimeCompatibilityError
    with pytest.raises(SkeletonRuntimeCompatibilityError) as error:
        validate_skeleton_runtime_manifest(mutation(runtime_protocol_manifest()))
    assert error.value.code == "runtime_protocol_manifest_invalid"


@pytest.mark.parametrize("change", ["missing", "major", "minor", "feature"])
def test_signed_incompatible_protocol_is_rejected(change):
    from skeleton_runtime_capability import validate_skeleton_runtime_manifest, SkeletonRuntimeCompatibilityError
    value = runtime_protocol_manifest()
    protocol = next(p for p in value["protocols"] if p["id"] == "skeleton_execution")
    if change == "missing":
        value = _without_skeleton()
    elif change == "major":
        protocol["major"] = 2
    elif change == "minor":
        protocol["minor"] = False
    else:
        protocol["features"].remove("hook_phase_receipts_v1")
    with pytest.raises(SkeletonRuntimeCompatibilityError) as error:
        validate_skeleton_runtime_manifest(_resign(value))
    assert error.value.code == ("runtime_protocol_manifest_invalid" if change == "minor" else "skeleton_runtime_incompatible")


def test_higher_minor_and_extra_features_are_forward_compatible():
    from skeleton_runtime_capability import validate_skeleton_runtime_manifest
    value = runtime_protocol_manifest()
    protocol = next(p for p in value["protocols"] if p["id"] == "skeleton_execution")
    protocol["minor"] += 1
    protocol["features"] = sorted([*protocol["features"], "future_feature"])
    assert validate_skeleton_runtime_manifest(_resign(value)) == value


def test_missing_producer_is_typed_without_secret_exception_text(monkeypatch):
    import skeleton_runtime_capability as gate
    def unavailable(_name):
        raise ImportError("PRIVATE_SENTINEL")
    monkeypatch.setattr(gate.importlib, "import_module", unavailable)
    with pytest.raises(gate.SkeletonRuntimeCompatibilityError) as error:
        gate.require_skeleton_runtime()
    assert error.value.code == "runtime_protocol_manifest_missing"
    assert "PRIVATE_SENTINEL" not in str(error.value)


def test_agent_host_refuses_incompatible_runtime_before_profile_or_effect(monkeypatch):
    from skeleton_agent_runtime import PupuSkeletonAgentExecution
    from skeleton_runtime_capability import SkeletonRuntimeCompatibilityError
    old = _without_skeleton()
    monkeypatch.setattr("unchain.runtime.runtime_protocol.runtime_protocol_manifest", lambda: old)
    def must_not_bind(*_args):
        raise AssertionError("profile binding must follow admission")
    with pytest.raises(SkeletonRuntimeCompatibilityError) as error:
        PupuSkeletonAgentExecution(None, None, graph_id="admission", bind_profile=must_not_bind,
                                   durability_runtime=None)
    assert error.value.code == "skeleton_runtime_incompatible"

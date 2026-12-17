#!/usr/bin/env python3
"""Check recorded public evidence offline; this does not replay or authenticate a run."""
import hashlib
import json
import re
import sys
from pathlib import Path

P = Path(__file__).absolute().parent
HEX = re.compile(r"[0-9a-f]{64}\Z")
MANIFEST = "sha256:3276475f4858206ab532af8ab72a4f77a7b638159ef83af83dec059d60ffe0cd"
ANCHORS = {
    "source_commit": "f7841ff4176cd8f9f30ee553c104c4ce4bea43e1",
    "asar_sha256": "ce645152ca27aaf41cd97fb90eec1df75b985d2782b9919091f0a073c788cf95",
    "sidecar_sha256": "801ea593429f6720d1ec7347ef70628716055267914290ff565f8003ae6bbd90",
    "wheel_sha256": "535530b4d749d3b100c40315cc3cebacdbe2d2446c20fa5fa351b00d92d67b98",
    "runtime_manifest_digest": MANIFEST,
}
HOST = "cca5b24469c8f3c0b832383d6de8055722bb145cc2b0bd89983908ac49e5a408"
REQUIRED = {
    "candidate.json",
    "static.json",
    "consumer-codex.json",
    "consumer-claude.json",
    "gui-codex.json",
    "gui-claude.json",
    "negative-review.json",
    "tcp-review.json",
    "outcomes.json",
    "extra-faults.json",
    "README.md",
    "verify.py",
}


def need(ok, msg):
    if not ok:
        raise ValueError(msg)


def pairs(items):
    result = {}
    for k, v in items:
        need(k not in result, "duplicate JSON key: " + k)
        result[k] = v
    return result


def read(name):
    return json.loads(
        (P / name).read_text(encoding="utf-8"),
        object_pairs_hook=pairs,
        parse_constant=lambda x: (_ for _ in ()).throw(
            ValueError("invalid JSON constant")
        ),
    )


def digest(data):
    return hashlib.sha256(data).hexdigest()


def hashval(x):
    return isinstance(x, str) and HEX.fullmatch(x) is not None


def verify():
    files = {x.name for x in P.iterdir()}
    need(
        files == REQUIRED | {"SHA256SUMS"},
        "file inventory",
    )
    need(
        all(not x.is_symlink() and x.is_file() for x in P.iterdir()),
        "regular files only",
    )
    listed = {}
    for line in (P / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
        m = re.fullmatch(r"([0-9a-f]{64})  ([A-Za-z0-9][A-Za-z0-9._-]*)", line)
        need(m is not None, "invalid checksum line")
        h, n = m.groups()
        need(n not in listed and n != "SHA256SUMS", "duplicate or self checksum")
        listed[n] = h
    need(set(listed) == files - {"SHA256SUMS"}, "checksum inventory")
    for n, h in listed.items():
        need(digest((P / n).read_bytes()) == h, "checksum mismatch: " + n)
    data = {n: read(n) for n in files if n.endswith(".json")}
    c = data["candidate.json"]
    s = data["static.json"]
    for k, v in ANCHORS.items():
        need(c[k] == v, "candidate " + k)
    for a, b in [
        ("commit", "source_commit"),
        ("asar", "asar_sha256"),
        ("sidecar", "sidecar_sha256"),
        ("wheel", "wheel_sha256"),
    ]:
        need(s[a] == c[b], "static " + a)
    need(s["host"] == c["qa_assets"]["openbox-host"] == HOST, "host identity")
    m = s["expected_runtime_manifest"]
    body = {k: v for k, v in m.items() if k != "manifest_digest"}
    canon = json.dumps(
        body, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode()
    need(
        m["manifest_digest"] == MANIFEST
        and "sha256:" + digest(b"unchain.runtime_protocol_manifest.v1\\u0000" + canon)
        == MANIFEST,
        "manifest digest",
    )
    for name, projection in c["review_projections"].items():
        need(
            name in data
            and digest((P / name).read_bytes()) == projection["public_sha256"],
            "public projection " + name,
        )
    outcomes = data["outcomes.json"]
    need(
        outcomes["app_tree_sha256"]
        == "9ed5734dff1945ff899e2f4760df5dcbc957f82e8a090a6e5d39c6804b66c0b9"
        and outcomes["inventory_records"] == 7340
        and outcomes["production_cold_enabled"] is False
        and outcomes["runtime_manifest_full_body_in_headless_runs"] is True,
        "outcomes identity",
    )
    need(
        set(outcomes["engines"]) == {"codex", "claude"}
        and isinstance(outcomes["not_run"], list)
        and len(outcomes["not_run"]) == 6,
        "outcomes scope",
    )
    neg = data["negative-review.json"]
    tcp = data["tcp-review.json"]
    types = [
        "user.message",
        "openbox.skill.prepared",
        "host.started",
        "tool.approval",
        "tool.decision",
        "openbox.tool.call",
        "openbox.tool.result",
        "assistant.message",
    ] * 2 + ["user.message", "openbox.run.failed"]
    for engine in ("codex", "claude"):
        g = data["gui-" + engine + ".json"]
        q = data["consumer-" + engine + ".json"]
        runs = g["runs"]
        j = g["journal"]
        obs = q["observations"]
        wire = q["wire"]
        need(
            g["engine"] == q["engine"] == engine
            and g["manifest_digest"] == MANIFEST
            and len(runs) == len(obs) == 2,
            "engine/manifest",
        )
        need(
            [x["seq"] for x in j] == list(range(1, 19))
            and [x["type"] for x in j] == types,
            "journal sequence",
        )
        need(
            runs[0]["sid_sha256"] == runs[1]["sid_sha256"]
            and runs[0]["rid_sha256"] != runs[1]["rid_sha256"]
            and runs[0]["binding_sha256"] != runs[1]["binding_sha256"],
            "session lineage",
        )
        for i in range(2):
            r = runs[i]
            o = obs[i]
            offset = i * 8
            need(
                all(
                    hashval(r[k])
                    for k in (
                        "rid_sha256",
                        "sid_sha256",
                        "binding_sha256",
                        "approval_sha256",
                        "receipt_result_sha256",
                        "runtime_proof_sha256",
                    )
                ),
                "run hashes",
            )
            need(
                r["decision"]
                == ("allow" if i == 0 else "deny")
                == j[offset + 4]["decision"]
                and r["observed_exit"] is True,
                "decision",
            )
            need(
                j[offset]["run_id_sha256"]
                == j[offset + 2]["run_id_sha256"]
                == r["rid_sha256"]
                and j[offset + 2]["thread_id_sha256"] == r["sid_sha256"],
                "RID/SID join",
            )
            need(
                j[offset + 3]["id_sha256"]
                == j[offset + 4]["approval_id_sha256"]
                == j[offset + 5]["approval_id_sha256"]
                == r["approval_sha256"]
                and j[offset + 5]["call_id_sha256"] == j[offset + 6]["call_id_sha256"],
                "approval/call join",
            )
            need(
                o["generation"] == i + 1
                and o["manifest_digest"] == MANIFEST
                and o["same_importing_process_for_three_getters"] is True
                and o["gui_proof_sha256"] == r["runtime_proof_sha256"]
                and o["exit_observed"] is True,
                "consumer join",
            )
            need(
                o["events_pending"] == offset + 4
                and o["events_settled"] == offset + 8
                and o["writes_at_pending"] == i
                and o["writes_after_decision"] == 1
                and o["active_at_pending"] == 1
                and o["active_at_settlement"] == 0,
                "pending effects",
            )
            expected_origins = {
                "runtime": {
                    "runtime_protocol_file": "unchain/runtime/runtime_protocol.py",
                    "sqlite_v2_file": "unchain/persistence/sqlite_v2.py",
                    "unchain_file": "unchain/__init__.py",
                },
                "tools": {
                    "runtime_protocol_file": "unchain/runtime/runtime_protocol.py",
                    "tool_execution_file": "unchain/tools/execution.py",
                    "unchain_file": "unchain/__init__.py",
                },
                "features": {
                    "attachments_file": "route_openbox_attachments.py",
                    "history_file": "route_openbox_history.py",
                    "media_lifecycle_file": "openbox_media_lifecycle.py",
                    "memory_route_file": "route_memory_v2.py",
                    "runtime_protocol_file": "unchain/runtime/runtime_protocol.py",
                    "skill_resources_file": "openbox_skill_resources.py",
                    "skill_supervisor_file": "openbox_skill_script_supervisor.py",
                    "skill_worker_file": "openbox_skill_script_worker.py",
                    "skills_file": "route_skills.py",
                    "tools_file": "route_openbox_tools.py",
                    "unchain_file": "unchain/__init__.py",
                },
            }
            need(
                o["origins"]
                == {
                    group: {k: "<frozen>/" + v for k, v in entries.items()}
                    for group, entries in expected_origins.items()
                },
                "frozen origins",
            )
        need(
            g["effects"] == 1
            and g["fixture_closed"] is True
            and g["all_sampled_processes_exited"] is True
            and q["first_tree_exited_before_next"] is True,
            "cleanup/effect",
        )
        need(
            [x["seq"] for x in wire] == list(range(1, len(wire) + 1))
            and len(wire) == (9 if engine == "codex" else 8),
            "wire sequence",
        )
        seen = {}
        for x in wire:
            need(
                x["phase"] in ("initial", "recovery")
                and x["event"] in ("request", "tool_proposal", "barrier"),
                "wire event",
            )
            if x["event"] == "request":
                need(
                    hashval(x["body_sha256"])
                    and x["turn"] in ("U", "N")
                    and x["all_counts"].get("F", 0) == 0,
                    "wire request",
                )
            if x["event"] == "tool_proposal":
                prev = seen.get(x["request_seq"])
                need(
                    prev is not None
                    and prev["event"] == "request"
                    and prev["phase"] == x["phase"]
                    and prev["turn"] == x["turn"]
                    and hashval(x["call_sha256"]),
                    "wire proposal",
                )
            seen[x["seq"]] = x
        need(
            sum(x["event"] == "barrier" for x in wire) == 1
            and next(x["seq"] for x in wire if x["event"] == "barrier")
            < next(x["seq"] for x in wire if x.get("turn") == "N"),
            "wire barrier",
        )
        projection = g["skill_projection"]
        for phase, seq in [
            ("initial", projection["initial_seq"]),
            ("recovery", projection["resumed_seq"]),
        ]:
            w = seen[seq]
            skill = w["skill"]
            need(
                w["phase"] == phase
                and w["event"] == "request"
                and skill["current_projection_count"] == 1
                and skill["current_projection_sha256"]
                == projection["projection_sha256"]
                and skill["bundle_digest"] == projection["bundle_digest"]
                and skill["skill_revision"] == projection["skill_revision"],
                "current skill projection",
            )
            if phase == "recovery":
                need(
                    all(w["all_counts"][key] >= 1 for key in ("U", "T", "N")),
                    "recovery U/T/N",
                )
        stale = q["stale_skill"]
        need(
            stale["history_length"] == [16, 18]
            and stale["previous_sha256"] != stale["changed_sha256"]
            and all(
                stale[k] is True
                for k in ("wire_unchanged", "effect_unchanged", "ledger_unchanged")
            ),
            "stale",
        )
        n = neg[engine]
        need(
            n["manifest"] == MANIFEST
            and n["effect_count"] == 1
            and len(set(n["rid_sha256"])) == 2
            and len(set(n["binding_sha256"])) == 2
            and len(set(n["approval_sha256"])) == 2,
            "negative review",
        )
        outcome = outcomes["engines"][engine]
        loss = outcome["start_response_loss"]
        stale_approval = outcome["stale_approval"]
        need(
            loss["host_response_headers"] == 200
            and loss["main_start_error"] == "fetch failed"
            and loss["starts_per_generation"] == [1, 0]
            and loss["pending_after_loss"] == "approval"
            and loss["observed_synthetic_writes"] == 0,
            "lost response",
        )
        need(
            loss["first_host_stop"]
            == {"status": "cancelled", "cleanup": "confirmed", "effect_present": False}
            and loss["first_main_stop"]
            == loss["restart_main_stop"]
            == {"status": "unknown", "cleanup": "unconfirmed", "effects": "unknown"}
            and loss["restart_poll"] == "unknown",
            "stop uncertainty",
        )
        need(
            loss["replay_errors"]
            == {
                "same": "OPENBOX_RUN_RECONCILE_REQUIRED",
                "changed": "OPENBOX_RUN_CONFLICT",
                "foreign": "OPENBOX_RUN_CONFLICT",
            },
            "replay fencing",
        )
        pending = stale_approval["pending_after_old_allow"]
        after = stale_approval["after_current_deny"]
        need(
            stale_approval["old_allow_http"] == 400
            and stale_approval["error"] == "stale interaction"
            and [pending["old_sha256"], pending["new_sha256"]] == n["approval_sha256"]
            and pending["still_pending"] is True
            and pending["state"] == "approval"
            and pending["effect_unchanged"] is True
            and after["new_sha256"] == pending["new_sha256"]
            and after["state"] == "completed"
            and after["effect_unchanged"] is True,
            "stale approval",
        )
        t = tcp[engine]
        need(
            loss["wire_rows"] == [t["wire_rows"], t["wire_rows"]], "TCP wire continuity"
        )
        need(
            t["wire_rows"] == (2 if engine == "codex" else 3)
            and all(
                hashval(t[k])
                for k in ("original_rid_sha256", "sid_sha256", "approval_sha256")
            )
            and len(t["generations"]) == 2
            and all(x["sidecar_manifest"] == MANIFEST for x in t["generations"])
            and all(hashval(v) for v in t["hashes"].values()),
            "TCP review",
        )
    wrong = neg["wrong_root"]
    need(
        wrong["runtime_manifest_digest"] == MANIFEST
        and wrong["actual_manifest_checked_by_harness"] is True
        and [x["label"] for x in wrong["rows"]] == ["wrong-root-B", "stale-choice-A"],
        "wrong root",
    )
    for x in wrong["rows"]:
        need(
            x["error"] == "OPENBOX_SKILL_STALE"
            and x["sidecar_prepare_reached"] is True
            and x["http_status"] == 409
            and x["sidecar_code"] == "skill_stale"
            and x["delegate_delta"] == 0
            and x["history_unchanged"] is True,
            "wrong root refusal",
        )
    t = neg["codex_timeout"]
    need(
        t["state"] == "unknown"
        and t["active"] == 0
        and t["effects"] == 1
        and t["no_manual_decision_reported"] is True,
        "timeout",
    )
    extra = data["extra-faults.json"]
    need(
        digest((P / "extra-faults.json").read_bytes())
        == "d0fa7dffe8723596387cc0a68c96d778d8f18d58a71006365b3a938c14f9c5ce",
        "extra faults digest",
    )
    expected_pair = {
        "wheel": c["wheel_sha256"],
        "asar": c["asar_sha256"],
        "sidecar": c["sidecar_sha256"],
        "host": HOST,
        "runtime_manifest": MANIFEST,
    }
    guard = extra["missing_guard"]
    need(
        guard["recorded_audit_matches"] == 12
        and all(
            hashval(guard[k])
            for k in ("preserved_original_guard_sha256", "current_guard_sha256")
        ),
        "guard identity",
    )
    for kind in ("missing", "delivered"):
        section = extra[kind]
        need(
            section["pairing"] == expected_pair
            and set(section["cases"]) == {"codex", "claude"},
            "fault pairing",
        )
        for engine in ("codex", "claude"):
            case = section["cases"][engine]
            need(
                case["generations"] == 3
                and case["full_actual_manifest_match_all_generations"] is True
                and case["starts_per_generation"] == [1, 1, 0]
                and case["synthetic_effect_count"] == 1
                and hashval(case["effect_sha256"])
                and all(hashval(v) for v in case["evidence_sha256"].values()),
                "fault common",
            )
            unknown = {
                "status": "unknown",
                "cleanup": "unconfirmed",
                "effects": "unknown",
            }
            if kind == "missing":
                need(
                    case["verdict"] == "PASS_BOUNDED_MISSING_TRANSCRIPT"
                    and case["harness_files_changed_since_audit"]
                    == ["closure-guard.cjs"]
                    and case["start_http_status"] == 400
                    and case["start_error"] == "OPENBOX_TOOL_SESSION_RESTART_REQUIRED"
                    and case["poll_after_refusal_and_after_restart"]
                    == ["OPENBOX_RUN_NOT_DISPATCHED"] * 2
                    and case["stop_after_refusal_and_after_restart"] == [unknown] * 2
                    and case["recovery_fixture_requests"] == 0
                    and case["captured_tree_and_listeners_closed"] is True,
                    "missing transcript",
                )
                need(
                    case["original_rid_sha256"] != case["attempted_rid_sha256"]
                    and all(
                        hashval(case[k])
                        for k in (
                            "original_sid_sha256",
                            "original_rid_sha256",
                            "attempted_rid_sha256",
                            "transcript_sha256",
                        )
                    ),
                    "missing identities",
                )
                rows = guard["engine_generations"][engine]
                need(
                    len(rows) == 3
                    and all(
                        row["generation"] == i
                        and row["audit_matches"] == 2
                        and row["source_log_sha256"]
                        == case["evidence_sha256"][f"generation-{i}.jsonl"]
                        for i, row in enumerate(rows, 1)
                    ),
                    "guard log join",
                )
            else:
                need(
                    case["status"] == "PASS_BOUNDED_POST_DELIVERY"
                    and case["fixture_recovery_requests"] == 1
                    and case["confirmed_owned_host_exit_before_release"] is True
                    and case["release_file_timing_rechecked"] is True
                    and case["restart_poll"] == "unknown"
                    and case["restart_stop"] == unknown
                    and case["all_observed_trees_and_listeners_closed"] is True,
                    "delivered interruption",
                )
                need(
                    case["initial_rid_sha256"] != case["recovery_rid_sha256"]
                    and all(
                        hashval(case[k])
                        for k in (
                            "same_native_sid_sha256",
                            "initial_rid_sha256",
                            "recovery_rid_sha256",
                        )
                    ),
                    "delivered identities",
                )
    print(
        "Recorded checksums and selected relationships match. This check does not replay the tests or authenticate the binaries."
    )


if __name__ == "__main__":
    try:
        verify()
    except (ValueError, KeyError, OSError, TypeError, IndexError) as e:
        print("FAIL:", e, file=sys.stderr)
        sys.exit(1)

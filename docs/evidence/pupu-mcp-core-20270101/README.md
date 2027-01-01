# Shared Core offline qualification — 2027-01-01

This evidence qualifies the **bounded offline Core slice for draft review**. It does not qualify a new signed installation, official accounts or the complete #135/#423 tickets. See [the implementation plan](../../implementation/pupu-mcp.md) and [independent Sol review](sol-review.md).

## Candidate and actual consumers

- PuPu base: `fcf0a5ca86bafdcdbb13edbc86343cfcfcd96b77`; fixed tested tree: `55355c7450782463fbb66278f5eae262750eb66c`. [Per-file identities](source-selection.json) cover the implementation and tests. Later evidence/documentation additions do not change those source identities.
- Original OpenBox H1: `f3951b79041598a01e4b9701f1b373579110ef80`, [CI run 52800594934](https://github.com/haoxiang-xu/OpenBox/actions/runs/52800594934), artifact `18274931904`. Host SHA-256 `534c1197414e52516defda0aec242ed180f82020ed9dd666b55b431e24c8d7bc`. [All executable pins](input-selection.json) and [role pins](component-pins.json).
- Codex adapter 2.12.1 / CLI 0.172.0 / Node 24.18.0; Claude adapter 0.113.0 / CLI 2.1.331. Code assets were cloned into task-owned storage; no account cache or global CLI was copied or changed.
- One retained Unchain wheel SHA-256 `535530b4d749d3b100c40315cc3cebacdbe2d2446c20fa5fa351b00d92d67b98`, actual manifest `sha256:3276475f4858206ab532af8ab72a4f77a7b638159ef83af83dec059d60ffe0cd`.
- The actual Python consumer checks its imported `unchain`, protocol, schema and tool execution bytes against that wheel before serving. Each Node harness checks the actual sidecar PID/response, manifest and expected import provenance before its dependent assertions. The Host's actual executable is checked with `lsof`; Builder additionally validates H4 identity, component pins, ACP, mode and run identity. [Python process proof](python-tests-provenance.json), retained `sidecar-proof-*.json` samples and harness assertions describe the source/wheel mode. They are not PyInstaller worker-generation or complete Main service-startup attestation.

The running authenticated rc.9 app remains unchanged. All native model endpoints in this matrix are isolated localhost responders. Agent login actions, vendor model requests and VM launches: **zero**.

## Results

| Layer | Observed result | Evidence |
| --- | --- | --- |
| Existing Main consumers and pure transport contracts | 18 suites, **440 tests passed** | [command](electron-command.json), [log](electron-tests.log) |
| Existing React consumers (fake transport, jsdom) | 13 suites, **354 tests passed** | [command](react-command.json), [log](react-tests.log) |
| Python with actual retained-wheel imports | **51 tests passed**, one pre-import/pytest rewrite warning | [log](python-tests.log), [proof](python-tests-provenance.json) |
| Both real CLIs, Builder entry | **8 scenarios passed** | [rows](builder-results.json), [log](builder.log) |
| Both real CLIs, ordinary-chat entry | **10 scenarios passed** | [rows](chat-results.json), [log](chat.log) |
| Both real CLIs, explicit lost-Start-ACK readback control | **2 supplemental scenarios passed**; exactly Start → same-RID Poll → same-RID Stop | [rows](chat-ack-results.json), [log](chat-ack.log) |
| Five real Core tools through both production sidecar routes | **12 calls passed**, two denied writes with no new file; Shell and foreign binding refused | [rows](core-tool-results.json), [log](core-tool.log) |
| Native model-facing MCP catalogs | Both native clients expose the same five exact executor input schemas | [check](catalog-proof.json), [Codex capture](model-catalog-codex.json), [Claude capture](model-catalog-claude.json) |

Counts are distinct scopes, not one 865-test suite. Focused Terra red/green logs are subsets of the Electron regression and are not added again. Supplemental five-tool execution has no native model transport; native model scenarios drive `write`. Catalog captures are retained across requests per engine and later runs overwrite the prior capture: they prove both clients' catalogs, not a separate capture for every entry/scenario. No raw MCP initialize/list packet trace is claimed.

Each engine's ordinary and Builder sequences cover one allowed write, a same-SID second turn with denied write, typed questions separate from approval, stale/foreign or conflicting requests, Stop at a pending tool, and unconfirmed cleanup. Builder deliberately drops its downstream Start response then reconciles the same operation and completes denial, with exactly one Start. Ordinary chat uses the original Host/RID readback but remains fenced Unknown: it does not recreate its executor or infer known effects. The supplemental readback test explicitly captures a successful Start response before discarding it and asserts the exact downstream Poll IDs. No possibly dispatched run is resubmitted.

`effects` in the result rows is a **cumulative count of files in the task workspace**, not a count of new effects for that row. The allowed first turn adds one file; denial and pending-tool Stop add none. Builder cleanup-loss uses a separate clean profile because an unresolved prior operation intentionally prevents another start; its file count is zero. The ACK-only control seeds one fixture file and asserts zero new effects. `cleanupUnknown:false` means no cleanup acknowledgement loss was injected; it is not a cleanup certification. Real Host process cleanup, sidecar binding cleanup and effect certainty are separate facts.

Five P2 findings were fixed with red-before-green controls: late Allow after Stop, ordinary v1 cleanup handling, lost-ACK ownership/readback, exact pre-dispatch refusal propagation, and producer cancellation receipt/effect handling. In-flight effects remain Unknown even when a process has exited. The replay retirement, executor and request/cancel graph risks are CRITICAL; [partitioned complete implementation and evidence analysis](graph-final-review.json) retains all named changes after the initial full listing was capped. The retirement check's first execution happened after its edit; that procedural deviation is disclosed in the plan and independently reviewed.

## What this does not establish

- The Main IPC/preload checks use a trusted-caller fixture, not an Electron window. React tests use fake transport. Native backend tests use actual Main composition and actual production tool endpoints (`/api/openbox/tools/v1` and `/api/builder/cli-tools/v1`), controlled account/release admission, an externally started sidecar and `cliBuilderTestEntry`. The full service readiness guard, packaged worker attestation, actual installed renderer and signed candidate have not been requalified here.
- No new login, official model/tool request or billing/auth method was tested. Formal-account cold recovery, cross-engine handoff, C3, clean-Mac and database downgrade/restore are separate unqualified work.
- The ordinary lost-ACK fence is in Main memory. It does not survive a Main restart as a newly proven recovery capability.
- CLI-authored Agent library Rename/Duplicate/Delete still reach legacy APIs that are intentionally refused; image/PDF product admission is unqualified. A complete product rollout must address or explicitly gate these. Existing configured default workspace roots also remain ordinary-chat grants; the evidence does not claim explicit-selection-only confinement.
- Third-party MCP forwarding and read-only Skills remain separate checkpoints. No Shell/Vault/script authority was added to the Core group. Native CLI tools retain their independent permission policy.

## Replaying without accounts

The [replay scripts](replay) are path-portable copies of the executed harnesses. Their original/executed hashes and transformed hashes are retained in [MANIFEST.json](MANIFEST.json); the transformed copies were syntax-checked, not rerun. Run them only in a new writable scratch directory with the matching PuPu checkout and immutable input code assets. They create private temporary profiles and a task-owned SQLite database; never point them at a real user profile.

1. Copy `replay/` to a writable scratch evidence directory. Obtain the [pinned OpenBox fixture](https://github.com/haoxiang-xu/OpenBox/blob/f3951b79041598a01e4b9701f1b373579110ef80/apps/openbox-host/tests/question_tool_acp_offline.py) as `question_tool_acp_offline.py`; the responder asserts SHA-256 `8fe2381d38d7668d325ac0452ec300bfefca5a0d8967aa1b5e191e7d8cce393f`.
2. Create a **private** `input-selection.json` from the published pins, resolving logical paths to the exact retained Host, CI manifest, Node and CLI code assets; preserve every digest. Copy only code assets. Do not copy native auth/config/state.
3. Set `PUPU_CORE_WORKTREE` to the intended checkout and `PUPU_CORE_RUNTIME_INPUTS` to the retained wheel directory containing its evidence and Python 3.12 `build-venv`. Use `build-venv/bin/python -IB sidecar.py init <scratch>/bc610-route-live` once in the scratch directory.
4. From the PuPu checkout run `node <scratch>/builder-core.cjs`, `node <scratch>/chat-core.cjs`, `node <scratch>/chat-ack-only.cjs`, and `node <scratch>/core-tool-matrix.cjs`. Then run `python3 <scratch>/catalog-proof.py`. The supplied flags use the full Memory V2 release profile and actual runtime digest; no vendor endpoint is admitted by the Host offline mode.
5. Keep raw output private first, verify no account data is present, and record each new run's own digests. A rerun is new evidence, not an update to this immutable record.

The Python unit command was executed via a small bootstrap enforcing the same wheel imports before `pytest.main` for `test_openbox_tool_bridge.py`, `test_builder_cli_tools.py`, `test_skeleton_cli_authoring.py` and `test_cli_product_admission.py`; use the project's retained-wheel test runner for subsequent runs.

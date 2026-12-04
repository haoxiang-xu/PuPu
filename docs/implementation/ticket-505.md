# #505 — Complete subagent handoff contracts

Ticket: https://github.com/haoxiang-xu/PuPu/issues/505
Release: #346, v0.2.1. Scope and all three original acceptance outcomes are unchanged.

## Candidate and authority

- PuPu clone: `/Users/red/Desktop/GITRepo/pupu-505`, branch `codex/ticket-505-subagent-handoff-contract`, dev base `c57982180026cdd2590eae922e942ac1afb41d26`.
- Unchain clone: `/Users/red/Desktop/GITRepo/unchain-505`, same branch name, dev base `e694d24cc7d9450dad72e7726d2a4d5a5a206064`.
- The owner explicitly requested implementation and PR delivery. Commit/push/PR/audit steps are authorized within these independent clones. Keep the ticket open; do not merge or mark Done.
- No UI changes, provider calls, local-model inference, automatic retry of uncertain effects, new execution engine, or changes to Release scope. Existing original checkouts and other instances are not this task's processes.

## Reproduction and causal path

The supplied `hello 3.json` records one real `delegate_to_subagent(target="Explore", output_mode="full_trace")` invocation, returning `recipe-ref Context V2 input has no unique prepared handoff` after 121 ms. No child provider execution is evidenced by that export; its runtime artifact identity is unknown.

PuPu's active canonical production factory selects `TaskStateContextRuntime`, whereas shadow uses the base `ContextRuntime`. The task-state runtime duplicates a completion sink that implements `record` but omits the base sink's `prepare_input`. `SubagentToolPlugin._run_child` treats preparation as optional, then PuPu's recipe wrapper cannot resolve the prepared child input. Existing task-state tests check sink construction but not delegation; the durable handoff integration uses the base runtime; the PuPu recipe integration is shadow-only.

Six routes converge on `_run_child`: delegate, handoff, worker batch, thread spawn, thread message, return handoff. Four routes omit the tool-call identity when allocating an invocation ID. Recording is checked only after child effects, and completed-result recovery currently precedes some identity/cancellation checks. The recipe wrapper can also demote a marked persistence failure into an ordinary failed result. These are part of the same handoff lifecycle and are included in this bounded repair.

## Decisions

1. Use one `ContextSubagentCompletionSink` implementation and one factory inherited by supported Context runtime subtypes. Keep the old task-state sink import as a compatibility alias; remove duplicated lifecycle behavior. The sink accepts `ContextRuntime` subtypes, consistent with the existing trusted same-process extension boundary.
2. Define an explicit durable completion-sink protocol plus a central validator. Admission checks mandatory preparation and recording before child execution. Official factory-backed Context modules require a sink and harness binding; disabled shadow, standalone nonfactory Context, absent Context, and legacy record-only sinks keep their explicit existing behavior. Native Skeleton children continue owning their graph End/completion receipts and do not use the single-Agent sink.
3. Validate typed input preparation and child/parent identities before execution or returning a recovered result. Check execution guard and sibling-abort state before preparation/replay. Each invocation ID includes parent run and tool-call ID; a communication thread's stable identity remains separate.
4. Preserve marked persistence failures and native wait signals through the PuPu recipe boundary. Ordinary child failures remain ordinary failed results. Contract errors carry a stable code, phase, missing capabilities and safe type metadata; never include prompts or credentials in diagnostics.
5. Advertise `context_memory.subagent_handoff_contract_v1` in the actual runtime protocol manifest. PuPu Python, Electron startup and retained-artifact admission require it consistently, with old/malformed/wrong-identity manifests rejected by existing independent strict validators. All five release QA runtime inputs select the final companion commit; Git SHA is provenance, not runtime admission.
6. Tests must construct the production task-state runtime and perform real input preparation. No pre-created handoff may make the regression artificially green. Offline provider transports are deterministic substitutes, not local or paid model inference.
7. The real production regression exposed additional lifecycle boundaries after preparation: the recipe graph dropped its borrowed guard, rebuilt a different durability store, and forwarded graph-owned events through the parent's persistence callback. Propagate the exact `DurabilityModule` separately from semantic memory; forward its runtime and a graph-owned borrowed guard view through private Python arguments. The graph reuses that runtime before creating a replacement, and rejects incompatible overrides. `SubagentModule` supplies the original host event observer explicitly (including None), so each child runtime persists its own events once. Native graph observation remains unchanged. Failed wrapper results retain their error and bundle.

## Relevant files

- Unchain `context/runtime.py`, `context/task_state_runtime.py`: shared sink/factory and durable preparation/recovery.
- Unchain `subagents/completion.py` (new), `subagents/plugin.py`: lifecycle protocol, early validation and all six invocation paths.
- Unchain `runtime/runtime_protocol.py`: feature declaration.
- Unchain `tests/context_v2/test_subagent_production_handoff.py`, `test_task_state_runtime.py`, new contract tests; existing native/wait/cancellation/communication regressions.
- PuPu `unchain_runtime/server/unchain_adapter.py`: recipe wrapper failure propagation.
- PuPu `context_memory_v2_capability.py`, `electron/main/services/unchain/memory_v2_rollout.js`, `scripts/release-qa/unchain-artifact.mjs`: independent runtime admission requirements.
- PuPu `.github/workflows/release-qa.yml`: one intended immutable companion revision across deterministic and platform consumers.
- PuPu new active recipe integration, runtime-protocol tests and synchronized Electron test fixtures.

## Boundary contracts

### BC-505-001 — Completion provider → plugin → child runtime

Producer: official Context module/runtime factory. Consumer: all six plugin child routes and recipe/Agent bootstrap. Canonical representation: one bound sink, exact `SubagentInputPreparation` / `PreparedSubagentInput`, parent AttemptRef and durable child invocation identity. Internal lifecycle is CLOSED for required methods and exact typed preparation; legacy recording-only capability is explicitly separate. Required methods are callable and validated before effects; absent/ambiguous provider, missing harness/sink/method and changed input/identity reject without child execution. Native graph-owned completion is an explicit alternate path, never a guessed fallback. Safe contract diagnostics have a bounded closed shape. Maps to AC-001/002/003/004.

### BC-505-002 — Parent tool intent → durable child journal → parent completion/recovery

Producer: real parent `tool_call` and canonical prepared input. Consumers: child bootstrap and exact parent completion recorder/recovery. Existing VERSIONED journal/artifact envelopes and CLOSED typed fields remain unchanged. Invocation is bound to execution/generation, parent attempt, call ID, child run, mode, template and lineage. Wrong identities, changed input, unknown fields and unsupported versions reject via existing strict consumers; persistence failures remain marked and cannot become successful/ordinary recoverable results. Cancellation and uncertain started effects cannot trigger a fresh invocation. Maps to AC-003/004/005.

### BC-505-003 — Imported runtime manifest / retained wheel → PuPu consumers

Producer: actual imported `unchain.runtime.runtime_protocol` plus one retained wheel. Consumers: independent Python/Electron/artifact validators and the actual host pytest bootstrap. Existing manifest schema is VERSIONED with exact top-level/protocol key sets, canonical feature ordering and digest validation. Require `subagent_handoff_contract_v1`; wrong version, missing feature, extra keys or invalid digest fail before active admission. Bind reports to one wheel SHA-256, actual module origins/loaded bytes and manifest digest; source path/Git revision do not substitute for capability validation. Maps to AC-006/007.

## State sequences

- **SEQ-505-001 (AC-001/003/004):** parent tool intent → prepare durable child input → child bootstrap → child run → record completion → parent result. Repeat with a distinct call; parallel children retain disjoint invocation identities. Retry the same exact prepared-but-unstarted invocation safely; a completed exact invocation replays with zero child provider effects.
- **SEQ-505-002 (AC-004/005):** cancel or durable append failure before/during child → preserve failure identity/guard → no sibling effects or silent retry → fresh process recovery reads exact persisted state. A started child without reusable completion remains explicitly unrecoverable; no blind rerun. Native waiting/resume keeps its own graph receipt semantics.
- **SEQ-505-003 (AC-006/007):** build one wheel after companion source commit → retain hash/evidence → install artifact into task-only environment → actual host consumer imports → strict manifest admission → first/second/recovery scenario. A changed wheel/manifest is a new candidate and requires matching evidence.

## Acceptance / verification matrix

- **AC-001:** Original failure reproduced red and then green via actual PuPu production-default task-state construction and Explore recipe materialization, with isolated data and offline strict transport. Assert task content, typed parent/child identity and completion.
- **AC-002:** Conformance matrix covers every supported official Context runtime subtype/sink; adding a production subtype requires a named matrix entry. Missing/noncallable preparation/recording, missing/ambiguous provider and missing harness fail before child effects. Preserve legacy no-sink/record-only, disabled shadow and nonfactory modes.
- **AC-003:** Exercise dynamic/template/recipe/native child variants and six reachable routes; assert input, call-bound invocation IDs, parallel isolation and second use. Existing native completion, wait and settlement suites remain green.
- **AC-004:** Exact retry/restart recovery reuses receipts without rerunning completed children; mismatched parent/run/input and cancelled replay reject. Existing durable replay schemas remain strict.
- **AC-005:** Preparation/completion persistence failures, recipe-wrapper durability/wait propagation and worker sibling abort are preserved. No false successful/ordinary result masks a marked durable failure.
- **AC-006:** Real producer manifest passes independent Python/JS consumers; missing feature, wrong major, noncanonical/unknown keys and bad digest fail. All QA inputs reference the intended companion source revision.
- **AC-007:** Retained-wheel verification and actual post-bootstrap pytest import/module-byte/manifest evidence match the same final pair. Keep real-app/provider/package acceptance explicitly NOT_RUN unless exercised; offline source/host tests do not establish a real-app PASS.

First and second ordinary messages are represented by distinct production invocations. First/second interaction, native wait/resume and cancellation use existing focused suites as regression, with additions where the changed path is reachable. Reset/rollback introduces no new behavior; compatibility remains manifest-admitted. UI, packaged desktop update and provider quality are outside this repair.

## Formal execution and delegation

Suitability: **partially suitable**. The strong root retains shared runtime design, admission, identity/recovery, durable failures and host integration because these require cross-boundary judgment. A lower-cost worker may implement only settled protocol feature declarations and associated negative/fixture tests, with no schema redesign or CI revision guess. Model: `gpt-6-luna` for that bounded slice; actual dispatch and result must be recorded. Strong independent agents review architecture and production integration. No UI design decision is applicable.

Checkpoints:
1. Root approves formal plan + preserves original red production regression and current consumer provenance before core implementation.
2. Review shared sink/admission diff and worker protocol slice before downstream integration; correct drift before continuing.
3. Review integrated source regressions, one retained artifact pair, independent audit and PR diff. Partial/truncated graph checks do not count.

Worker permitted slice: `subagent_handoff_contract_v1` feature declaration in Unchain `_PROTOCOLS`; matching minimum requirement in the three PuPu consumers; focused feature-removal tests and existing synchronized Electron manifest fixtures. Perform graph context/impact first; no other lifecycle or workflow edits, no commits/pushes, no app/provider calls. Stop with actual diff and tests at checkpoint 2. Root owns QA pin selection after the companion commit.

## Impact / risks and evidence status

Fresh indexes: Unchain 24,819 nodes / 60,430 edges at e694d24; PuPu 59,637 / 214,569 at c579821. Both indexes disclose capped process/callable inference; dynamic and cross-repository edges require source corroboration.

Unchain shared sink MEDIUM (12 direct imports, 43 affected); `_run_child` MEDIUM (six child routes, 7 affected; two unresolved receiver sites); completion resolver MEDIUM (six callers); invocation-ID builder MEDIUM; four route callers LOW. Task-state sink LOW. Ambiguous `prepare_subagent_completion_sink` impact is UNKNOWN until file-qualified analysis and text corroboration. PuPu recipe wrapper class HIGH (17 direct importers, 96 affected); warned before editing. Exact method/consumer impacts are recorded before each edit. No risk is waived by an empty graph process list.

External evidence is retained under `/Users/red/.codex/artifacts/pupu-505`; final compact evidence must be posted to #505/PR before cleanup. Original RED is preserved in `production-red.log` and `unchain-lifecycle-original-red.log` with actual consumer proofs. The production regression now verifies two child executions, readable exact tasks, typed preparation, full durable result/checkpoint/cold-read evidence, callback present/absent, guard lifetime, and missing/ambiguous inherited durability. Subsequent source/artifact/audit results must be recorded below; real-app, real-provider and packaged acceptance are not implied by offline tests.

## Delivery verification — 2026-12-02

The lower-model slice was dispatched to `gpt-6-luna` and reviewed by the strong root. Producer manifest tests: 21 passed; Python capability tests: 6 passed; artifact admission tests: 13 passed; both Electron capability/startup suites: 82 passed. An initially missed startup fixture was corrected without changing admission. Independent strong review then identified cached sink binding, mixed child-only durable worker admission and worker diagnostic/exception preservation; all three were corrected with seven additional regressions. The final focused lifecycle/executor checkpoint passed 57 tests.

The production regression initially failed with the reported missing-preparation error and zero child provider turns. The final eight production cases passed through `_create_agent`, the real production task-state builder and recipe materializer, using offline SDK transports. The subsequent shadow/production/protocol check passed 41 cases. Before the final seven review tests were added, the broader Unchain source matrix passed 2,396 tests (one skip, one expected failure). Do not add overlapping test counts as independent coverage.

Final companion commit: `79ee5850c4de046fb3cf78050652fea20980c6ee`. Exactly one retained wheel was built from its clean source: `unchain-0.2.0-py3-none-any.whl`, SHA-256 `71bc2b24a71a23eebf945d9c6a80c1514699a74dec9b12ea444bb5c4f98d105b`. Runtime manifest digest: `sha256:3276475f4858206ab532af8ab72a4f77a7b638159ef83af83dec059d60ffe0cd`. A fresh artifact environment installs this exact wheel, with all 87 other frozen dependency versions matched and `pip check` passing. No editable Unchain package or source fallback is used. Installed-artifact admission passes; actual post-bootstrap consumer/module-byte evidence is retained separately.

All five Release QA source selections now pin that companion commit. `context-v2-contract-matrix.mjs` adds the full lifecycle/production/durability core files and production host/capability files to the existing blocking artifact gate; its existing selector-coverage test is updated. Node matrix and artifact admission tests: 14 passed. The versioned Windows capability contract also requires the same feature, preventing drift from Python, Electron and artifact consumers. The new pytest files are also collected by the existing repository-wide CI suites.

GitNexus's CLI summary silently prints only the first 15 symbols. The direct backend `detect_changes(scope="all")` result is therefore retained instead of trusting that display. The companion result contains all 90 changed symbols across all 14 changed files, no partial/truncated flag. Its zero mapped processes is not evidence of no runtime impact: dynamic and cross-repository risks above remain covered by source review and tests. Workflow and CI matrix constant impacts are UNKNOWN; literal reads confirm the deterministic/package consumers and the artifact gate runner/test imports before their bounded pin/selector edits.

Earlier failures remain part of the evidence. The broad source host run reported 191 passes and five failures: the shadow activation predicate and Windows capability contract drift were fixed; three unchanged native hook cases passed in a fresh isolated run. Baseline timing causality was not proven. The final broad installed-wheel core run reports 2,401 passes, two failures, one skip and one expected failure: one existing test explicitly requires repository source origins and rejects installed wheels; the other native after-hook route case reported lease expiration. Neither failure is erased or treated as a passing broad suite; further isolated evidence is recorded with the final artifact results.

No app, sidecar, local-model inference or paid provider was started. Real-app/provider and packaged acceptance are **NOT_RUN**; Python changes require restarting a correctly paired sidecar before future acceptance. The feature audit cannot be a full PASS on offline tests alone. Leave the issue open and retain both clones pending that acceptance.

### Final artifact and CI results

- Actual installed-wheel PuPu host matrix: **196 passed + 16 subtests**, 396.06 seconds, wrapper exit 0. Actual consumer proof is MATCH: all **344 loaded Unchain modules** originate in the fresh artifact environment and their bytes match the retained wheel inventory; strict manifest admission matches the same wheel. This includes the previously failing shadow/Windows cases and all three native hook cases. Evidence: `final-artifact-host.log` / `final-artifact-host-consumer.json`.
- The actual blocking `run-context-v2-contract.mjs` runner passed all stages against the same retained artifact: **178 core tests**, **38 host adapter tests + 3 subtests**, and **2 strict provider-fake tests**. Its direct wheel/zipimport path first exposed a new test-proof helper's ordinary-file assumption; the helper now hashes the actual module loader's bytes for virtual zipimport paths. No runtime or admission check was relaxed. Evidence: `final-artifact-ci-gate-green.log`. The installed-wheel host matrix collected the earlier ordinary-file form of this diagnostic helper; the final helper is separately covered by this successful gate.
- Workflow/artifact-continuity/platform contract regressions: **37 passed**. Node selector/artifact admission regressions: **14 passed**. An earlier attempt lacked the checkout's `yaml` dependency; the rerun used the lockfile's `yaml@2.9.1` in a task-only dependency directory, with no dependency manifest/lockfile change.
- The broad installed-wheel core run's native after-hook route case subsequently **passed in isolation** against the same wheel, with 315 loaded modules matching its bytes. This narrows the failure; it does not establish a green broad run or prove baseline causality. The existing source-origin-only human-wait assertion remains unchanged. Evidence: `final-artifact-route-isolated-verified.log` / `final-artifact-route-isolated-verified-consumer.json`.
- Independent source review: no remaining code blocker; full i18n scan has zero missing/orphan/placeholder mismatch and zero missing English keys. Real-app check 5 remains NOT_RUN, so overall feature audit is incomplete. Keep Project In Progress, issue open and clones retained; PRs are delivered for review, not merged.

## Gatekeeper follow-up — 2026-12-02

The owner subsequently requested gatekeeping and merge of PuPu #506 and Unchain #84. That authorizes coordinated merge after the current-head CI and security assessment; it does not turn the unperformed real-app/provider/package acceptance into a PASS. #505 remains open and In Progress for that remaining acceptance.

Companion correction `daeb302b1b0afedfb433b3bc61441e2fd8c3468b` synchronizes the independent exact protocol fixture with the declared handoff feature and documents Protocol methods without no-effect ellipses. All five QA source selections use this companion. No runtime admission or handoff behavior is relaxed.

Original PuPu QA46953826856 ran the intended installed artifact: actual consumer PID3754, all 342 imported module hashes, root/protocol origins and manifest matched retained wheel SHA-256 `7a393ffad0fdf7645f69e57dcca0a9c54f514798a524638755413abde5b43204`, manifest `sha256:3276475f4858206ab532af8ab72a4f77a7b638159ef83af83dec059d60ffe0cd`. Its frontend/Electron tests passed; backend failures were two obsolete exact digest expectations and the cancellation fixture's fixed 0.2-second sleep. The digest fixture now retains an exact comparison to the new manifest.

The cancellation fixture now waits, with a five-second bound, for real Code process-tree termination before releasing its side-effect barrier. Its final status and no-late-effect assertions remain. Against the same original wheel, adding 0.35 seconds to the ownership poll reproduces the old fixture's CI failure; the new fixture passes all three authority-loss modes. Disabling parent authority checks still makes the new bounded termination assertion fail. This establishes a fixture synchronization defect; cancellation is polled, not an instantaneous termination guarantee. No production authority check was removed or changed.

Focused source core regressions: 134 passed, actual pytest consumer PID55145 and 320 modules from the isolated candidate source, actual manifest matching the declared feature. Focused installed-wheel host fixture regressions: 37 passed. The final-head hosted CI and its newly retained artifact remain the merge gate; earlier artifacts are regression evidence, not certification of a new build.

Independent source security review covered all 14 files in each original PR. Intentional function-local/TYPE_CHECKING imports preserve initialization order; four fresh import orders (completion, plugin, Context runtime and Agent first) passed. Static cyclic-import quality notices do not demonstrate an import-time failure or a security vulnerability. No diagnostic suppression or exact-type relaxation was added. Existing dependency alerts are assessed separately from the handoff diff and are not dismissed by this source-review conclusion.

The companion subsequently updates the pyasn1 floor, uv lock and legacy requirements to 0.6.5 in `00bd67ad17389b0b972cfebe1736009c2cd2aff4`; all five QA selections now pin that commit. This removes the selected vulnerable versions for GHSA-2qm8-x737-gmw5, GHSA-mm57-4v3p-rchx, GHSA-9m75-vc3g-4x39 and GHSA-fm9c-5rcf-2q5p. Against the same Python interpreter, bounded constructed BIT STRING probes preserve decoded bits and normal DER behavior while removing the repeated-growth cost (100k BER fragments: 2.158s CPU on 0.6.4, 0.162s on 0.6.5; CER: 2.833s versus 0.013s). A fresh lock-matched dependency environment passes 105 security/transport/protocol/handoff regressions. Only pyasn1 changes in the lock. The separate cryptography 48.0.1 compatibility/security conflict remains unfixed and unwaived pending the owner's platform decision; a green CI does not clear that merge blocker.

## Intel support and dependency remediation — 2026-12-03

The owner requires continued Intel Mac support, allowing individual feature restrictions only if necessary. The candidate retains all features by building cryptography 51.0.0 with statically linked OpenSSL 3.5.10 for Intel; other supported package targets use patched upstream wheels. Neither a vulnerable dependency fallback nor advisory dismissal is allowed. Upstream removed Intel wheel production in [pyca/cryptography#14738](https://github.com/pyca/cryptography/pull/14738); this does not prevent an explicitly verified source build. Version 51 also updates upstream wheels' bundled OpenSSL beyond the December 1 security release.

BC-505-CRYPTO (VERSIONED): verified upstream source archives → Core's explicit `_crypto_build` helper → Intel wheel → PuPu build interpreter → frozen sidecar. Both source SHA-256 values are fixed in the helper. The normal builder verifies the retained Core wheel before executing its helper, installs the patched Intel dependency before requirements resolution, and verifies the actual imported dependency afterward. `UNCHAIN_BUILD_SKIP_INSTALL=1` still requires the same runtime proof. Intel builds require actual x86_64 Python, OpenSSL 3.5.10 and no dynamic build-machine OpenSSL linkage. The deployment target remains macOS 12.0, matching the existing Electron minimum. End users need no compiler; Intel SDK/build-machine source installation requires Python 3.12, Xcode command-line tools, make, Perl and a compatible Rust toolchain. The explicit SDK preparation command is `PYTHONPATH=src python -m unchain._crypto_build --output-dir /absolute/wheelhouse`, followed by `python -m pip install --find-links /absolute/wheelhouse .`.

SEQ-505-CRYPTO: read the public AES-GCM ciphertext generated under 48.0.1 → authenticate/decrypt under 51 → encrypt/decrypt a fresh nonce → reject altered authenticated context → cold-start the frozen binary and repeat. No stored envelope/schema/key migration occurs. These checks use public fixtures and isolated task data, never the user's Keychain or profile. Repeat/restart applies to loading the same packaged crypto and manifest; chat retry/resume behavior is unchanged and remains covered by the existing handoff CI.

AC-505-CRYPTO-1: reject modified source digests, insecure source redirects, old crypto versions and wrong-architecture build processes; preserve the static OpenSSL license and wheel RECORD hashes. AC-505-CRYPTO-2: actual Intel consumer reports its module origins, native extension SHA-256, OpenSSL version and strict runtime manifest while passing old/new AES-GCM and tamper checks. AC-505-CRYPTO-3: freeze the exact retained Core wheel with this candidate, run the frozen offline proof and authenticated packaged-sidecar smoke, check x86_64 architecture/minimum OS/static linkage, and match the same wheel/manifest evidence. AC-505-CRYPTO-4: final-head Core full suite, native Intel dependency job and PuPu CI must pass. The earlier 48.0.1 CI is historical regression evidence, not certification of this new dependency pair.

Current source feasibility: cryptography 51.0.0 compiled as `cp312-abi3-macosx_12_0_x86_64` on the arm64 host under Rosetta. The focused actual x86_64 source consumer passed 35 crypto/protocol/provider-authentication tests, including decrypting the public 48.0.1 AES-GCM fixture and rejecting altered AAD. Native Intel CI and final retained-artifact/frozen verification remain pending. No physical older Intel Mac or real provider acceptance is claimed.

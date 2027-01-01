# Main-only Core authority and rc11 owner-test candidate

The fixed source qualifies **bounded offline Core plus installed Main/sidecar authority startup**. Sol independently reviewed this scope. It is sufficient to invite the owner to test Core in the local rc11 app. It is not a release, full signed-app CLI chat/Builder GUI, official-account, clean-Mac, notarization, C3 or cold-recovery PASS.

[Implementation and BC-623](../../implementation/pupu-mcp.md) · [Independent review](sol-review.md) · [Evidence inventory](MANIFEST.json) · [Earlier bounded Core record](../pupu-mcp-core-20270101/README.md)

## Fixed pair and consumers

- Tested source tree `0b15305f206dd9c3a4253ae3157f4865e475a0bb`, based on PR head `71489452b1e3292067cac6dcc120948e702b8836`. [Per-file hashes](source-selection.json) bind the implementation, tests and the plan as they stood at freeze. Subsequent documentation/evidence additions are separate from executable source.
- Same retained Unchain wheel `535530b4d749d3b100c40315cc3cebacdbe2d2446c20fa5fa351b00d92d67b98`, actual imported manifest `sha256:3276475f4858206ab532af8ab72a4f77a7b638159ef83af83dec059d60ffe0cd`. A fresh sidecar was built for the Python change. [Actual Python test imports](python-tests-provenance.json).
- Native offline matrix uses original H1 CI Host `534c1197414e52516defda0aec242ed180f82020ed9dd666b55b431e24c8d7bc`, source `f3951b79041598a01e4b9701f1b373579110ef80`, run `52800594934`, artifact `18274931904`; pinned adapter/CLI code assets remain Codex ACP 2.12.1 / CLI 0.172.0 / Node 24.18.0 and Claude ACP 0.113.0 / CLI 2.1.331. [Inputs](input-selection.json).
- Installed Developer-ID-signed rc11 DMG SHA-256 `f1413b0b82b99bf43b0f6a7e3af4ae280f13799fd2e3e779b5d17fbb252651f0`. [Installed resources and DMG identity](signed-rc11/installed-candidate.json). The installed signed Host has SHA-256 `b132c5474e5ebd7ff53d516f49c0c73ec798c304db883022f3b096aead821980`; it did **not** run native CLI turns in the installed app during this check. Do not substitute the unsigned/source-side matrix for that pending product test.
- All [199 Main/preload/shared/Web JavaScript files](sealed-source-rc11.json) match the frozen build input. All [269 compiled sidecar archive entries](signed-rc11/sidecar-archive.json) match before and after signing/DMG installation, including the Python archive. Code-signing envelopes have their own hashes and are not assumed identical to unsigned inputs.
- Actual installed Main PID `83781` and actual PyInstaller worker PIDs `83799`, then `84786`, were observed. The worker executable/parent, imports under its `_MEI` root and actual runtime manifest were matched to this candidate. A launcher PID is not a worker PID. [Installed Main proof](packaged-main-authority.json).

## Changed authority boundary

The ordinary sidecar bearer can appear in resource/avatar URLs. Production Core no longer treats that bearer or the public runtime digest as authority to choose a workspace.

Main generates a distinct authority for one actual sidecar generation. It writes the closed `v1:<64 lowercase hex>\n` frame once through anonymous FD 4 and closes it. Python consumes and closes that FD before application/plugin imports and removes the bootstrap coordinate. The key is held in Main/Flask memory and sent only in `x-pupu-cli-tools-auth` for protected tool requests. Vault FD 3 remains separate. Renderer resources, IPC projections, model requests, argv, worker environments and persisted state receive no key. Each generation's log emitters retain only a redaction reference so buffered old-generation output cannot expose a retired key.

Protected launches use the new internal `PUPU_CLI_AUTH_RUNTIME_PROTOCOL` opt-in and strip legacy production and QA activation variables. An older sidecar therefore remains closed instead of activating its old shared-bearer paths. Both consumers require `x-pupu-cli-tools-auth-version: 1` on successful tool replies. Ordinary requests reject redirects and bind child/key/URL across every await. Null-protocol isolated QA v1 remains a separate, explicit test lane; protected production v2 remains unavailable.

Admission and login receipt reads use validated bounded opened descriptors; admission identity/bytes are checked around signature verification. The ledger retains its inode, owner, links, mode and size checks with the descriptor opened first. A synchronous spawn error or late pipe failure cannot retain active authority or publish ready.

## Verification

| Check | Actual result | Evidence |
| --- | --- | --- |
| Electron regressions | 19 suites, **461 passed** | [command](electron-command.json), [log](electron-tests.log) |
| Existing React/jsdom UI consumers | 13 suites, **354 passed**, fake transport | [command](react-command.json), [log](react-tests.log) |
| Retained-wheel Python | **60 passed**, one benign pytest pre-import rewrite warning | [log](python-green.log), [actual origins](python-tests-provenance.json) |
| Regression sensitivity control | Same new tests: old `71489452` fails 8 assertions; frozen new source passes **62/62** | [control](js-baseline-control.json), [red](js-baseline-red.log), [green](js-baseline-green.log) |
| Real pinned CLI backend matrix | Builder **8**, ordinary **10**, ACK-specific **2** scenarios passed | [Builder](builder-results.json), [ordinary](chat-results.json), [ACK](chat-ack-results.json) and corresponding logs |
| Both production Core routes | Five real tools, **12 actual calls**, denial non-effects and scope rejections | [rows](core-tool-results.json), [log](core-tool.log) |
| Native model-facing catalogs | Both clients carry the exact five input schemas | [comparison](catalog-proof.json) |
| Each native test sidecar generation | Real FD4 consumer; generic or wrong-key prepare/call/respond on both lanes: **12×401** before Host startup | Native logs and [recorded harnesses](harnesses) |
| Actual old rc9 sidecar | All six production tool actions stay closed under new activation, **404/409** | [old consumer proof](old-sidecar-proof.json) |
| Actual fresh compiled sidecar | Generic bearer: six **401**; private authority: both routes prepare/close successfully, zero effects | [compiled consumer proof](compiled-sidecar-proof.json) |
| Actual signed installed rc11 Main | Two sidecar generations; private key distinct/rotated; **24 generic/stale-authority requests rejected**; actual Main ordinary tool client prepares/closes, zero effects | [installed Main proof](packaged-main-authority.json), [summary](main-authority.log) |

The 875 code/React tests are separate from the native/packaged scenarios. Focused suites are subsets and are not added again. Filesystem `effects` fields in native rows are cumulative file counts: only the allowed first write adds a file. Denial and Stop do not add a second file; cleanup-loss uses its own profile. The ACK-only control seeds one existing file and asserts zero new effects. A false `cleanupUnknown` value means no simulated lost cleanup ACK, not certified effect certainty.

The native matrix still uses a controlled release/account/sender and external Flask bootstrap, with the real authority consumer and production tool clients/routes. The installed-app proof separately exercises the real Main-to-PyInstaller anonymous pipe, actual worker and no-effect ordinary client; packaged negatives cover both routes, and compiled-sidecar positives cover both. It does not drive signed Host/CLI turns through the installed renderer. Typed tool-card rendering remains covered by React entry tests with fake transport until owner service testing.

Actual CUA smoke opened the rc11 chat and existing Models modal, found separate Codex and Claude Code CLI entries, and observed Not installed/Download on the deliberately empty QA profile. No download, login or message was initiated. This is an entry/navigation check, not a Core GUI-turn PASS. The existing user profile, credentials and authenticated rc9 instance were untouched.

## Limits and handoff

- The local candidate is signed, not notarized. Global MCP dependency audit is still a separate red release gate; source/scan triage on the updated exact PR head remains required. Do not merge or release based only on this record.
- Full official-account Core/Builder GUI turns are owner-operated. The installed signed Host has not been exercised with a real account or real model/tool request here.
- Formal-account cold resume, cross-engine history, C3, clean-Mac and upgrade/downgrade remain separate. Ordinary lost-ACK readback remains Unknown with no replay and no newly qualified Main-restart recovery.
- Third-party MCP and read-only Skill remain their next small checkpoints. The existing CLI-authored library actions and unqualified image/PDF capability limitations from the prior record remain open.
- The [teardown record](teardown.json) confirms that task-owned QA Main/children were stopped and disposable QA data removed after verifying zero in-flight runs. Original rc9 PID `46166` and user data remain. The local rc11 app/DMG and fixed evidence remain for the owner.

Recorded acceptance harnesses are sanitized **text evidence**, not new runtime modules. Their original executed and published hashes are in the inventory. Reproduction requires the exact matching code/assets and retained wheel, a fresh private profile and isolated localhost responders; never aim these fixtures at account state or vendor endpoints. Module suffixes and process relationships are preserved while machine-private prefixes are replaced.

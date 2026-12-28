# PuPu #548 · Offline CLI recovery on macOS arm64

**The pinned R3 QA app passed the two ordinary-chat recovery cases.** Codex and Claude Code CLI each reopened the original native session, requested a new decision and left exactly one synthetic write after the second request was denied. Production recovery stays disabled.

R3 was built from [the merge of PR #563](https://github.com/haoxiang-xu/PuPu/commit/f7841ff4176cd8f9f30ee553c104c4ce4bea43e1). The evidence applies to that build, independently of later changes on the branch that carries these files. The app was an unsigned directory build with a QA resource overlay, separate disposable profiles, pre-staged managed CLI assets and a local response service. The tests used no vendor login, live model generation or user profile.

## Ordinary chat

The operator used the macOS app through Computer Use, selected each provider's **Offline fixture** model, selected a dedicated workspace, Core and a read-only Skill, and made both decisions in chat. Each request proposed a PuPu Shell tool call that appends a synthetic marker inside the test workspace. The operator recorded the visible actions. A second reviewer joined the process, history, receipt and fixture evidence. There is no separate video or signed click-actor record.

| Observation | Codex | Claude Code CLI |
| --- | --- | --- |
| First request pending, then Allow once | 0 → 1 write, completed receipt | 0 → 1 write, completed receipt |
| All sampled first-generation app processes exited | Yes | Yes |
| Reopened chat | Prior result, same native session | Prior result, same native session |
| New run, binding and approval | All three changed | All three changed |
| Second request pending, then Deny | 1 → 1 write, denied receipt | 1 → 1 write, denied receipt |
| Read-only Skill | One current projection per turn | One current projection per turn |
| Changed Skill on disk | Refused before dispatch | Refused before dispatch |

In each case the original eight Unchain events stayed intact. Approval and settlement were observed at events 4 and 8, then 12 and 16. Changing the Skill added only a user message and a failure at 17 and 18. The request log, run ledger and effect digest did not change. The recovery request contained the first user marker (U), tool output (T), next user marker (N) and prior Skill projection. The rejected marker (F) never reached the fixture.

A separate earlier Codex attempt waited about 300 seconds without a recorded second decision. The chat and ledger reported Unknown and the effect count stayed at one. This attempt was preserved as incomplete. The successful denial used an independent fresh case. For the two historical Claude Allow observations, see the [owner's subsequent attribution](https://github.com/haoxiang-xu/PuPu/issues/548#issuecomment-7535880118). Earlier evidence is unchanged.

## Faults and refusal cases

These probes used the packaged Main modules without a renderer. They exercised the frozen sidecar, pinned Host and real adapters against local fixture responses, except for the Skill-only probe described below. The harness wrote canonical events from observed results for the multi-generation probes.

| Controlled condition | Observed on both engines |
| --- | --- |
| Start response lost | A loopback relay saw Host HTTP 200 headers and closed the sockets before forwarding the response. Exactly one start was sent. Original-run poll reached approval. After Stop and restart, the same input required reconciliation. Changed input and foreign-chat reuse conflicted. No new prepare or start occurred. Fixture event counts held at 2 for Codex and 3 for Claude. Zero writes. |
| Previous approval submitted against a new pending run | The original Allow ID received HTTP 400, stale interaction. The new approval remained pending. Denying its actual ID completed the turn. One initial write remained. |
| Matching native transcript removed from the test case after first exit | The second generation returned HTTP 400 and required a new session. No recovery request reached the fixture. Poll of the attempted run reported not dispatched in generations two and three. Stop remained unknown. |
| Host stopped after receipt and before reply | The fixture received N once and withheld its response until the identified Host process exited. The interrupted poll returned 502. A third generation queried and stopped the original recovery run, with no new prepare, start or fixture request. One initial write remained. |

For response loss, the original Host reported cancellation and confirmed its cleanup. Main conservatively retained Unknown and unconfirmed cleanup. The same conservative result followed the interrupted post-delivery run. A measured fixture write count says nothing about unspecified external effects. These records do not identify a TCP packet flag.

The wrong-root probe used the real packaged Skill module and sidecar with a counting delegate. The valid root called it once. Reusing that choice in another root or after changing the body returned HTTP 409 and added no calls or history. This probe did not launch a Host or drive the GUI.

The first post-delivery pilot released its barrier after sending a signal. The final cases required confirmed Host exit before release. The earlier missing-transcript harness guard was reconstructed after adding the delivery probe to its allowlist. The preserved bytes match all 12 module audits. Setup attempts involving an incompatible outer sandbox, relay configuration and an invalid synthetic run ID are excluded from successful cases. The CLI subprocess guard and local fixture routing were used. No system-wide network isolation or C3 result is claimed.

## Reading and checking the evidence

Run `python3 -I -B verify.py` from this directory with Python 3.10 or newer. The verifier checks the exact inventory, checksums and selected cross-file relationships. Compare the digest of `SHA256SUMS` against the independently recorded delivery digest. The verifier does not need credentials or network access.

- [Candidate](candidate.json) pins the source, executable, ASAR, Host, managed assets, sidecar and retained wheel. [Static review](static.json) binds 87 Electron files, selected renderer sources and 10 sidecar plus 6 wheel modules to the package. It also contains the full expected runtime manifest.
- [Codex](gui-codex.json) and [Claude](gui-claude.json) record the ordered history and hashed identities. The [Codex consumer](consumer-codex.json) and [Claude consumer](consumer-claude.json) record per-generation observations and synthetic wire counts. The three live getters in each generation resolved to one Main-owned importing process, one manifest digest and the same frozen extraction root. The GUI getters expose the digest and origins. Separate paired fault probes captured complete, equal manifest bodies. The Skill-only probe checked the body in process but retained only its digest and origins.
- [TCP review](tcp-review.json), [negative review](negative-review.json), [outcomes](outcomes.json) and [additional faults](extra-faults.json) separate the failure scenarios. The app inventory digest hashes a compact ASCII JSON array sorted by relative path. Regular files contribute [path, "F", SHA-256 of bytes] and internal symlinks contribute [path, "L", link target]. It excludes directory entries, metadata and extended attributes.
- Paths use a frozen-root placeholder. IDs are hashed. Private process commands, raw session files, prompts, credentials, HTTP headers, account state and executables are excluded. Digests support comparison with retained records. Reproducing the private runs requires the original test harness and candidate.

## Remaining boundaries

The pinned Host does not expose a controllable point inside the native ACP `session/load` or `session/prompt` write. Both exact interruption cells remain **NOT_RUN**. A separate instrumented Host would require its own artifact qualification. The observations above cover a missing transcript before recovery and a confirmed request at the fixture before its response.

This delivery covers BC-044, SEQ-040 and the declared offline cells of AC-064 in the [implementation plan](../../../implementation/ticket-548.md). Official-account recovery (#547 and #509), user-operated service checks (#546), arbitrary Skills or tools, cross-engine handoff, Builder, C3, clean-machine installation and a final DMG remain outside this evidence.

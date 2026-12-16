# Bundled npm semver remediation

The [four native security jobs for PR #568](https://github.com/haoxiang-xu/PuPu/actions/runs/49731967756) detected `node_modules/semver/package.json` at 7.8.5 in the generated npm distribution. The [upstream advisory](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) lists 7.8.6 as the fixed release on this major line. The finding establishes dependency presence. It does not establish that an affected operation is reachable with untrusted input in PuPu.

## BC-568 · Build and verification

The producer is the MCP runtime preparation step. Its inputs are the checksum-pinned npm 11.21.1 archive, the Node curation policy and the exact semver archive. Under the CLOSED v2 policy, require the expected semver base 7.8.5, exact package name, fixed 7.8.6 version and verified archive digest. Deliver the replacement through the existing curated package list, dependency selectors, licenses, curation record and npm tree digest. The consumer is the matching packaged runtime verifier plus the distributed npm and npx commands. A missing pin, mismatched source or incompatible payload must fail verification. Keep the dependency audit and the Node crypto guard enabled.

## SEQ-568 · Rebuild and release boundary

1. Verify pinned inputs, replace the curated package and regenerate the runtime manifest.
2. Verify the exact output tree against those pins and run npm, npx and inventory checks from the new runtime.
3. Repeat on each supported build target. An older cached runtime must never be relabeled as this candidate. A rollback restores the complete previous artifact and its original checks. Its known advisory still applies.

This build-only patch changes no chat state machine, provider messages, approval state, replay logic or persistence format. Those sequences do not occur within this operation. New release packages need their own paired runtime checks before active rollout. The #548 R3 evidence remains bound to the earlier QA package.

## AC-568 · Evidence required

- Reproduce the advisory with the preceding payload. Check the new tarball against registry integrity and pin its SHA-256.
- Reject missing or incompatible curation entries. Verify the resolved package in the native payload, exercise npm and npx, and run the existing complete bundled inventory audit without exclusions.
- Require the native checks on macOS arm64, macOS x64, Linux x64 and Windows x64. Keep unrun combinations explicitly unqualified. A pass here does not qualify a new PuPu installer or its Unchain consumer.

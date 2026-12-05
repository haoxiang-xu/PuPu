# Retire the shipped Agent Builder access flag

The published v0.2.0 tag resolves to `d100f006071fc6a99ec95d6fc2f1a484f99f5bbb`.
Its fixed v3 release profile enables Agent Builder. Remove the obsolete access
flag from current UI definitions and consumers; retain Characters, custom model
providers and Computer Use as independent flags. Published release assets and
historical v1/v2/v3 profiles remain unchanged.

## Scope and impact

Worktree: `/Users/red/Desktop/GITRepo/pupu-retire-agent-access-flag`, based on
`9e20cebcc7193ff30c7d7ca21da1e2dc74b392bf`. Its graph was indexed at this commit
without embeddings. Exact symbol impacts for the feature definitions,
AgentsWorkspace, SideMenu and AttachPanel return UNKNOWN with no resolved
callers. This is not an all-clear: literal/import inspection confirms the
configuration container, workspace host, chat input and Dev settings consumers.
Focused component tests cover the three actual UI gates.

Precommit all/compare graph analysis reports HIGH (18 symbols, 8 processes,
15 changed files after staging the new profile and plan),
not LOW. The complete raw result contains neither a partial nor a truncated
signal. All eight reported flows start at AttachPanel: one reaches the unchanged
context-composition evidence validator; seven run through the removed
readFeatureFlags call, then an inferred `normalizeFeatureFlags → results`
edge into the unrelated recipe-node palette. The latter is a false callback
dispatch: the normalizer iterates definition entries and never calls or imports
that palette. The raw HIGH verdict is retained; direct import/literal checks,
component coverage and release snapshot integration supply the missing UI
coverage. `handleWorkspaceIdsValueChange` is only adjacent to the deleted flag
state declaration; its implementation is unchanged.

## Boundary contracts

BC-001 — existing settings/build dictionaries → feature_flags service → UI.
The existing version-2 sparse envelope is VERSIONED; recognized remaining
feature keys form a CLOSED projection. The retired Agents key is ignored on
read/write for either boolean value, including production build defaults.
Other flags keep their defaults, explicit choices and subscriber behavior.
No storage rewrite, sidecar, IPC or runtime protocol change is introduced.

SEQ-001 — a profile may already contain `enable_user_access_to_agents: false`.
After loading, repeated reads and later unrelated flag writes must neither
hide Agents nor clear its selected recipe/resource ID. Reloading uses the same
projection. Old settings and old build values are tested independently.
Retry/resume/provider/runtime-artifact state matrices are N/A: no execution,
network, runtime selection or lifecycle behavior changes.

BC-002 — versioned release profile → real snapshot writer → build-web flags
and strict installed-snapshot verification. Add a CLOSED v4 profile containing
exactly the three remaining flags; retain v1/v2/v3 admission for historical
qualification fixtures. The active workflow selects v4. Reject missing,
unknown, retired, nonboolean or wrong-version v4 fields. Preserve canonical
Memory V2 all/100 settings. This is build configuration only; no active release
rollout or published artifact replacement is requested.

## Acceptance

AC-001 (BC-001, SEQ-001): development and production omit the retired flag,
including old false/true storage and build values; remaining sparse flags and
notifications work as before.

AC-002 (BC-001, SEQ-001): Agents navigation and workspace are available without
opt-in and after an old false override; Characters remains separately gated.
The composer preserves the selected Agent and legacy recipe. Character chats
still omit the Agent row through the existing model-selector policy.

AC-003 (BC-002): real v4 writer/build/ASAR consumer integration passes, invalid
v4 profiles fail at admission, output is deterministic, historical v3 and exact
older fixture behavior remain supported. Red-before-green logs and full
verification results are recorded in the PR.

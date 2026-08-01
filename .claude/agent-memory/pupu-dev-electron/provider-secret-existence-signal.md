---
name: provider-secret-existence-signal
description: After the N+1 legacy-secret deletion the renderer cannot read provider API key values at all — "is a key configured?" must come from the existence signal, never a value test
metadata:
  type: project
---

The N+1 change (delete the legacy plaintext provider secrets) landed
2026-08-01 on branch `worktree-n1-legacy-secret-removal` (082d91a), based on
dev 42ceb3a. **Not merged, not pushed, and the real-Keychain three-state smoke
has not been run.**

The load-bearing consequence for anyone touching provider/model code:

**`readModelProviders()` no longer returns the secret VALUES** on a machine
whose credentials SQL owns. Deciding "is an API key configured?" by truth-testing
`stored.openai_api_key` reports a fully configured machine as empty — which in
practice hides the OpenAI/Anthropic groups from the model selector entirely.
Ask `providerSecretConfigured(id)` / `providerSecretConfiguredForField(field)`.

**Why it had to be per-credential, not global:** a machine can be complete for
`openai` and still hold a legacy-only `anthropic` (added while the write bridge
was unavailable). Any gate coarser than "this exact identity has a ciphertext
row" would delete a key that exists nowhere else.

**How to apply:** when reviewing or extending the secret path, the invariant to
protect is that retirement stays strictly narrower than
`secretInjectionAuthoritative(id)` — we never delete a plaintext the send path
could still need. See [[electron-test-twin-mechanics]] for the test-run
mechanics and `docs/architecture/settings-sqlite-migration-plan.md` §11H for the
full record.

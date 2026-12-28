# #566 development verification

2026-12-16. Source pair: PuPu `codex/ticket-566-gpt-62-63` (base dev
`62367d63`) + Unchain `8e9d25d4593fcf8d92a8f4ca8bd0e7dc6eb8ca54` (base dev
`a4ce4b79`). No provider network calls, paid calls or packaged desktop run.

| Check | Result | Evidence |
| --- | --- | --- |
| New Unchain contract tests on baseline catalog | RED: 30 failed, 18 passed (generic SDK/restart cases) | unchain-red.txt |
| PuPu host tests on the baseline wheel | RED: 17 failed, 1 passed | pupu-host-red.txt |
| Unchain runtime regression, installed wheel | 249 passed | runtime-tests.txt |
| Full Unchain suite, candidate source (`PYTHONPATH=src`) | 7,931 passed, 17 skipped, 5 xfailed | unchain-full-suite.txt |
| PuPu host catalog/effort/Kernel/protocol, installed wheel | 284 passed, 360 subtests | host-tests.txt |
| Renderer | 33 passed, 4 suites | renderer.txt |
| Two cold real HTTP hosts, one wheel | PASS | pair-identity.json, verify_pair.py |
| Release-QA workflow contract tests after the pin move | 22 passed | (node --test, see below) |

## Artifact identity

The wheel was built once with `scripts/release-qa/build-unchain-artifact.mjs`
from the clean Unchain commit and installed into this checkout's `.venv`; every
row above except the two RED rows used that same installed wheel.

- Wheel: `unchain-0.2.0-py3-none-any.whl`, SHA-256
  `f29e085494b00a377a8b8fe5670d6abde39ff0b909b4d58adcbcd0ce9862529e`
- Runtime manifest digest (from the actually imported runtime in both cold
  hosts): `sha256:3276475f4858206ab532af8ab72a4f77a7b638159ef83af83dec059d60ffe0cd`
- Observed `unchain.__file__`: `.venv/lib/python3.12/site-packages/unchain/`
  for the runtime tests, the host tests and both cold hosts.
- `release-qa.yml` now selects this Unchain commit, so hosted CI builds the
  same source revision; its wheel is a separate build whose identity CI records.

Runtime evidence verdict: MATCH for the local source/wheel pair and scope
above. Hosted CI and packaged-app evidence are not part of this record.

## Commands

Unchain checkout (no `PYTHONPATH`, wheel installed in the PuPu venv):

```sh
<pupu checkout>/.venv/bin/python -m pytest tests/test_ticket_566_gpt_62_63.py \
  tests/test_ticket_387_catalog.py tests/test_ticket_387_replay.py \
  tests/test_september_native_models.py tests/test_provider_replay.py \
  tests/test_provider_wire_envelope.py tests/test_provider_wire_preparer.py \
  tests/test_runtime_model_payloads.py tests/test_capabilities_contracts.py -q
```

PuPu checkout:

```sh
OLLAMA_HOST=http://127.0.0.1:1 \
UNCHAIN_SOURCE_PATH=$PWD/.venv/lib/python3.12/site-packages \
.venv/bin/python -c 'import numpy,pytest; raise SystemExit(pytest.main([
"unchain_runtime/server/tests/test_ticket_566_catalog.py",
"unchain_runtime/server/tests/test_ticket_387_catalog.py",
"unchain_runtime/server/tests/test_september_provider_models.py",
"unchain_runtime/server/tests/test_models_catalog_route.py",
"unchain_runtime/server/tests/test_unchain_adapter_capabilities.py",
"unchain_runtime/server/tests/test_skeleton_kernel_profiles.py",
"unchain_runtime/server/tests/test_context_memory_v2_runtime_protocol.py",
"unchain_runtime/server/tests/test_chat_stream_runtime_protocol_gate.py","-q"]))'

CI=true node_modules/.bin/react-scripts test --watchAll=false --runInBand --runTestsByPath \
  src/SERVICEs/ticket_566_catalog.test.js src/SERVICEs/ticket_387_catalog.test.js \
  src/SERVICEs/reasoning_effort_prefs.test.js src/SERVICEs/api.modelCatalog.test.js

node --test scripts/release-qa/artifact-continuity-workflow.test.mjs \
  scripts/release-qa/cache-authority-workflow.test.mjs \
  scripts/release-qa/release-playwright-workflow.test.mjs \
  scripts/release-qa/release-publication-workflow.test.mjs

.venv/bin/python docs/implementation/ticket-566-evidence/verify_pair.py \
  <wheel> unchain-artifact.json <unchain candidate checkout>
```

The renderer fixture `src/SERVICEs/__fixtures__/ticket_566_catalog.json` is
exported by the host test itself (`TICKET566_EXPORT_FIXTURE=1`) and is compared
byte-for-byte on every run. Importing `unchain` before the host test starts
selects whatever is first on `sys.path`; the commands above import it only
inside the test session.

## State matrix

| Cell | Status |
| --- | --- |
| First normal message | PASS (cold-resume test, SDK transport test) |
| Second normal message, same session | PASS (cross-turn replay is a semantic projection; see ticket-566.md) |
| First / second tool interaction | PASS (checkpoint, resume, second tool) |
| Retry / durable resume | PASS (checkpoint + previous-response fallback with reasoning) |
| Sidecar / interpreter cold restart | PASS (interpreter-restart replay; two cold hosts) |
| Graph / subagent paths | NOT_RUN live; no code path changed, Kernel profiles admitted |
| Live OpenAI account calls, packaged desktop | NOT_RUN (no paid calls) |

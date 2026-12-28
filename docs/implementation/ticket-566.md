# #566 — OpenAI GPT-6.2 Astra, GPT-6.2 Sol and GPT-6.3 Astra

Ticket: https://github.com/haoxiang-xu/PuPu/issues/566

## Outcome

`gpt-6.2-astra`, `gpt-6.2-sol` and `gpt-6.3-astra` are native OpenAI catalog
models in Unchain. PuPu has no hard-coded OpenAI model list: the chat model
selector, the effort control and the Agent Builder Kernel profiles all derive
from the runtime catalog, so PuPu receives the models from the paired Unchain
artifact and adds contract tests, a real-host renderer fixture and a matching
release-QA Unchain pin.

| Model | Context | Max output | Input admitted | Efforts (default) |
| --- | --- | --- | --- | --- |
| gpt-6.2-astra | 1,050,000 | 128,000 | text, image | low, medium, high, xhigh, max (medium) |
| gpt-6.2-sol | 1,050,000 | 128,000 | text, image | low, medium, high, xhigh, max (medium) |
| gpt-6.3-astra | 1,050,000 | 128,000 | text, image | low, medium, high, xhigh, max (medium) |

All three use the existing Responses contract (`store: false`, encrypted
reasoning include, `truncation: auto`) and the same `allowed_payload_keys` as
gpt-6.1-sol.

Sources (read 2026-12-16): OpenAI model pages for the three IDs, the
latest-model migration guide, the reasoning guide and the persistent-reasoning
guide. The pages give the limits, modalities and streaming/function-calling
support; GPT-6.3 Astra documents `low/medium/high/xhigh/max`; GPT-6.2 only
states that `none` is rejected and recommends `low` in place of
`none`/`minimal`. Project owner decision (2026-12-16): all three declare
`low–max` with default `medium`.

## Identified, not admitted

- **GPT-6.3 audio input and `video_read` video** — not declared in
  `input_modalities`; the renderer and host never offer them.
- **GPT-6.3 persistent reasoning** (`reasoning.experimental.persistent`,
  hosted `clock` tool, `background`) — no catalog surface. The PuPu host
  producer only ever emits `{"reasoning": {"effort": <declared>}}` and
  `background` is outside `allowed_payload_keys`, so it is dropped before the
  wire. Unchain's direct Python API still forwards a caller-supplied
  `reasoning` object as is (unchanged, model-independent behavior).
- **`none` / `minimal` efforts** — not declared; the host maps them to `medium`.
- **Cross-turn reasoning replay (GPT-6.2+ prefix edits).** Within one run —
  across tool hops, the checkpoint and a cold resume — earlier input
  (including encrypted reasoning) is replayed byte-identical. When the next user
  message starts, the runtime replays the completed history as a semantic
  projection: earlier-turn reasoning items and item ids are not resent and
  function-call `arguments` are re-serialized. OpenAI documents that GPT-6.2+
  drops reasoning after such prefix edits (quality may decline, more tokens).
  This is pre-existing and identical for every OpenAI catalog model
  (reproduced with gpt-6.1-sol); it is pinned by
  `test_cold_resume_replays_reasoning_in_an_unchanged_prefix` and left as a
  follow-up candidate rather than changed here.
- GPT-6.2 appends top-level `instructions` after `input`; Unchain sends the
  default empty `instructions` and system content in `input`, so no change.

## Boundary contracts

- **BC-566-1** Unchain resources → host `/models/catalog` → renderer
  `normalizeModelCatalog`. CLOSED exact records; an older runtime cannot surface
  the IDs. AC-1, AC-3, AC-4.
- **BC-566-2** host `_build_payload` → `OpenAIModelIO` → Responses wire. CLOSED
  key set `{model, input, stream, instructions, max_output_tokens, truncation,
  store, include, reasoning[, tools]}`; sampling, unknown, persisted and
  `background` keys are projected out. AC-2, AC-3.
- **BC-566-3** Unchain catalog → host `/skeleton_kernel_profiles` →
  `validate_kernel_config`. AC-6.
- **SEQ-566-1** first message with a tool call → checkpoint → cold resume in a
  new interpreter with reasoning replayed → second tool → second normal message;
  previous-response failure → complete local fallback with reasoning. AC-5.

## Evidence

See [ticket-566-evidence/README.md](ticket-566-evidence/README.md).

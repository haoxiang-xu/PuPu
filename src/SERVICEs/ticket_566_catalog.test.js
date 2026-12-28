import { normalizeModelCatalog } from "./api.shared";
import fixture from "./__fixtures__/ticket_566_catalog.json";
import { readReasoningEffortPref, writeReasoningEffortPref } from "./reasoning_effort_prefs";

/* #566: the fixture is the real host's own /models/catalog answer and
 * effort payloads (unchain_runtime/server/tests/test_ticket_566_catalog.py). */
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

test.each(Object.entries(fixture))("%s reaches the existing model and effort controls", (modelId, entry) => {
  const normalized = normalizeModelCatalog(entry.catalog);
  const [provider, model] = modelId.split(":");
  expect(provider).toBe("openai");
  expect(normalized.activeModel).toBe(modelId);
  expect(normalized.providers.openai).toEqual([model]);
  const cap = normalized.modelCapabilities[modelId];
  expect(normalized.activeCapabilities).toEqual(cap);
  expect(cap.reasoning_efforts).toEqual(EFFORTS);
  expect(cap.default_reasoning_effort).toBe("medium");
  expect(cap.max_context_window_tokens).toBe(1050000);
  expect(cap.computer_use).toEqual({
    supported: true,
    mode: "native",
    protocol: "openai.responses.computer.v1",
    stability: "stable",
    reason: "",
  });
  for (const effort of EFFORTS) {
    expect(entry.payloads[effort]).toEqual({ reasoning: { effort } });
  }
});

test.each(Object.entries(fixture))("%s never offers unadmitted efforts or modalities", (modelId, entry) => {
  const cap = normalizeModelCatalog(entry.catalog).modelCapabilities[modelId];
  // GPT-6.2 rejects `none`; `minimal` is undocumented. Both fall back to the default.
  for (const effort of ["none", "minimal", "invalid"]) {
    expect(cap.reasoning_efforts).not.toContain(effort);
    expect(entry.payloads[effort]).toEqual({ reasoning: { effort: "medium" } });
  }
  // GPT-6.3 audio/video and persistent reasoning are not admitted by #566.
  expect(entry.catalog.model_capabilities[modelId].input_modalities).toEqual(["text", "image"]);
  expect(JSON.stringify(entry)).not.toMatch(/persistent|experimental|audio|video|background/);
});

test("an older runtime cannot invent the new catalog entries", () => {
  const old = normalizeModelCatalog({ providers: { openai: ["gpt-6.1-sol", "gpt-6-astra"] } });
  for (const modelId of Object.keys(fixture)) {
    const model = modelId.split(":")[1];
    expect(old.providers.openai).not.toContain(model);
    expect(old.modelCapabilities).not.toHaveProperty(modelId);
  }
});

test("saved effort choices of earlier models stay independent of the new models", () => {
  window.localStorage.clear();
  writeReasoningEffortPref("openai:gpt-6.1-sol", "high");
  writeReasoningEffortPref("openai:gpt-6-astra", "max");
  for (const modelId of Object.keys(fixture)) {
    expect(readReasoningEffortPref(modelId)).toBeNull();
    writeReasoningEffortPref(modelId, "low");
    expect(readReasoningEffortPref(modelId)).toBe("low");
  }
  expect(readReasoningEffortPref("openai:gpt-6.1-sol")).toBe("high");
  expect(readReasoningEffortPref("openai:gpt-6-astra")).toBe("max");
});

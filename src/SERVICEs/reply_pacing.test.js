import {
  REPLY_PACING_MARKER,
  injectReplyPacingIntoPayload,
  normalizeReplyPacingSettings,
  readReplyPacingSettings,
  splitReplySegments,
  writeReplyPacingEnabled,
} from "./reply_pacing";

// Plain functions: react-scripts resets jest.fn implementations between tests.
jest.mock("./settings_repository", () => {
  const store = {};
  const calls = [];
  return {
    __store: store,
    __calls: calls,
    readNamespace: (namespace, fallback) =>
      namespace in store ? store[namespace] : fallback,
    updateNamespace: (namespace, updater) => {
      calls.push(namespace);
      store[namespace] = updater(store[namespace]);
      return Promise.resolve();
    },
    subscribeSettings: () => () => {},
  };
});

const repository = jest.requireMock("./settings_repository");

beforeEach(() => {
  Object.keys(repository.__store).forEach((key) => delete repository.__store[key]);
  repository.__calls.length = 0;
});

describe("splitReplySegments", () => {
  test("the marker matches the sidecar prompt", () => {
    expect(REPLY_PACING_MARKER).toBe("<!-- msg -->");
  });

  test("a reply without the marker is one part, unchanged", () => {
    const text = "One full answer.\n\nWith a second paragraph.";
    expect(splitReplySegments(text)).toEqual([text]);
    expect(splitReplySegments("")).toEqual([]);
    expect(splitReplySegments(null)).toEqual([]);
  });

  test("splits on marker lines and trims blank edges", () => {
    expect(
      splitReplySegments("在的\n<!-- msg -->\n有什么事？"),
    ).toEqual(["在的", "有什么事？"]);
    expect(
      splitReplySegments("a\n\n  <!-- msg -->  \n\nb\n<!-- msg -->\nc"),
    ).toEqual(["a", "b", "c"]);
  });

  test("drops empty parts from leading, trailing or doubled markers", () => {
    expect(
      splitReplySegments("<!-- msg -->\na\n<!-- msg -->\n<!-- msg -->\nb\n<!-- msg -->"),
    ).toEqual(["a", "b"]);
  });

  test("never splits inside a fenced code block", () => {
    const code = "```html\n<!-- msg -->\n```";
    expect(splitReplySegments(`look:\n${code}\n<!-- msg -->\nok`)).toEqual([
      `look:\n${code}`,
      "ok",
    ]);
    const tilde = "~~~~\n<!-- msg -->\n```\n<!-- msg -->\n~~~~";
    expect(splitReplySegments(tilde)).toEqual([tilde]);
  });

  test("an inline marker is not a boundary", () => {
    expect(splitReplySegments("a <!-- msg --> b")).toEqual(["a <!-- msg --> b"]);
  });
});

describe("reply pacing settings", () => {
  test("only a stored boolean true is on", () => {
    expect(normalizeReplyPacingSettings({ enabled: true })).toEqual({ enabled: true });
    for (const raw of [undefined, null, {}, { enabled: "true" }, { enabled: 1 }, []]) {
      expect(normalizeReplyPacingSettings(raw)).toEqual({ enabled: false });
    }
    expect(readReplyPacingSettings()).toEqual({ enabled: false });
  });

  test("writes go through the settings repository", async () => {
    await writeReplyPacingEnabled(true);
    expect(repository.__calls).toEqual(["reply_pacing"]);
    expect(readReplyPacingSettings()).toEqual({ enabled: true });
    await writeReplyPacingEnabled("yes");
    expect(readReplyPacingSettings()).toEqual({ enabled: false });
  });
});

describe("injectReplyPacingIntoPayload", () => {
  const payload = { message: "hi", options: { modelId: "openai:gpt-5" } };

  test("switch off leaves the payload untouched", () => {
    expect(injectReplyPacingIntoPayload(payload)).toBe(payload);
  });

  test("switch on adds a bare boolean and keeps other options", async () => {
    await writeReplyPacingEnabled(true);
    const next = injectReplyPacingIntoPayload(payload);
    expect(next.options).toEqual({ modelId: "openai:gpt-5", reply_pacing: true });
    expect(payload.options).toEqual({ modelId: "openai:gpt-5" });
  });

  test("an explicit per-request boolean wins", async () => {
    await writeReplyPacingEnabled(true);
    const explicit = { options: { reply_pacing: false } };
    expect(injectReplyPacingIntoPayload(explicit)).toBe(explicit);
  });

  test("non-object payloads pass through", () => {
    expect(injectReplyPacingIntoPayload(null)).toBe(null);
    expect(injectReplyPacingIntoPayload("x")).toBe("x");
  });
});

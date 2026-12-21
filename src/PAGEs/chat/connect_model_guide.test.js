import { fireEvent, render, screen } from "@testing-library/react";
import { ConfigContext, LocaleContext } from "../../CONTAINERs/config/context";
import ConnectModelGuide, { hasChatModel, shouldShowConnectGuide } from "./connect_model_guide";
import { PUPU_OPEN_MODEL_PROVIDERS } from "../../SERVICEs/open_model_providers";

/* #622: a New Chat with no model shows one picture and one button, never a
   composer nothing could answer. */

const NONE = { hasOpenAI: false, hasAnthropic: false, hasGemini: false };
const ready = (overrides = {}) => ({
  ready: true,
  catalogRead: true,
  isCharacterChat: false,
  catalog: { providers: {} },
  configured: NONE,
  offline: { enabled: false, managed: false, checking: false, engines: [] },
  ...overrides,
});

describe("hasChatModel", () => {
  test("nothing connected has no model", () => {
    expect(hasChatModel(ready())).toBe(false);
  });

  test("each chip source counts as a model", () => {
    expect(hasChatModel(ready({ catalog: { providers: { ollama: ["llama3.2"] } } }))).toBe(true);
    for (const [provider, flag] of [["openai", "hasOpenAI"], ["anthropic", "hasAnthropic"], ["gemini", "hasGemini"]]) {
      const catalog = { providers: { [provider]: ["m"] } };
      /* A listed provider without a key is not usable, as on the chip row. */
      expect(hasChatModel(ready({ catalog }))).toBe(false);
      expect(hasChatModel(ready({ catalog, configured: { ...NONE, [flag]: true } }))).toBe(true);
    }
  });

  test("custom providers and the CLIs count", () => {
    expect(hasChatModel(ready({ catalog: { providers: { "custom.acme": ["a"] } } }))).toBe(true);
    expect(hasChatModel(ready({ catalog: { providers: { "custom.acme": [] } } }))).toBe(false);
    const cli = (engines) => ready({ offline: { enabled: false, managed: true, checking: false, engines } });
    expect(hasChatModel(cli([{ id: "claude", installed: true }]))).toBe(true);
    expect(hasChatModel(cli([{ id: "codex", installed: true }]))).toBe(true);
    expect(hasChatModel(cli([{ id: "codex", installed: false }]))).toBe(false);
    expect(hasChatModel(ready({ offline: { enabled: true } }))).toBe(true);
  });

  test("a selected model the catalog still lists counts; a stale default does not", () => {
    const catalog = { providers: { openai: ["gpt-5"], ollama: [] } };
    /* The backend may hold a key from its environment the renderer cannot see. */
    expect(hasChatModel(ready({ catalog, selectedModelId: "openai:gpt-5" }))).toBe(true);
    /* The runtime's default Ollama model, never pulled, is not a model. */
    expect(hasChatModel(ready({ catalog, selectedModelId: "ollama:deepseek-r1:14b" }))).toBe(false);
    expect(hasChatModel(ready({ catalog, selectedModelId: "unchain-unset" }))).toBe(false);
  });

  test("a saved Agent counts, since it runs with the model stored inside it", () => {
    expect(hasChatModel(ready({ savedAgentCount: 1 }))).toBe(true);
    expect(hasChatModel(ready({ savedAgentCount: 0 }))).toBe(false);
  });
});

describe("shouldShowConnectGuide", () => {
  test("shows only once the runtime is up, the catalog read and the CLI check done", () => {
    expect(shouldShowConnectGuide(ready())).toBe(true);
    expect(shouldShowConnectGuide(ready({ ready: false }))).toBe(false);
    expect(shouldShowConnectGuide(ready({ catalogRead: false }))).toBe(false);
    expect(shouldShowConnectGuide(ready({ offline: { checking: true } }))).toBe(false);
    expect(shouldShowConnectGuide(ready({ isCharacterChat: true }))).toBe(false);
    expect(shouldShowConnectGuide(ready({ catalog: { providers: { ollama: ["llama3.2"] } } }))).toBe(false);
  });
});

const renderGuide = () =>
  render(
    <ConfigContext.Provider value={{ theme: {}, onThemeMode: "light_mode" }}>
      <LocaleContext.Provider value={{ locale: "en", setLocale: jest.fn() }}>
        <ConnectModelGuide isDark={false} />
      </LocaleContext.Provider>
    </ConfigContext.Provider>,
  );

describe("ConnectModelGuide", () => {
  test("says the one thing with one button, and no composer", () => {
    renderGuide();
    const guide = screen.getByTestId("connect-model-guide");
    expect(guide).toHaveTextContent("Every model, one place");
    expect(guide).toHaveTextContent("Claude Code or Codex");
    expect(guide).toHaveTextContent("API keys are stored on this computer.");
    expect(screen.getByRole("button", { name: "Connect a model" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(guide.querySelector("textarea, input")).toBeNull();
  });

  test("the picture is filled marks only, hidden from assistive tech", () => {
    renderGuide();
    const picture = screen.getByTestId("connect-guide-picture");
    expect(picture.getAttribute("aria-hidden")).toBe("true");
    /* Four Liquid Glass app icons, one per kind of model. */
    expect(screen.getAllByTestId("connect-guide-icon").map((el) => el.getAttribute("data-app"))).toEqual([
      "ollama",
      "claude",
      "openai",
      "gemini",
    ]);
    expect(screen.getAllByTestId("glass-app-icon")).toHaveLength(4);
    const shapes = Array.from(screen.getByTestId("connect-model-guide").querySelectorAll("path, rect, circle, line, polyline"));
    expect(shapes.length).toBeGreaterThan(0);
    const stroked = shapes.filter((el) => {
      const stroke = el.getAttribute("stroke");
      return (stroke && stroke !== "none") || el.getAttribute("fill") === "none";
    });
    expect(stroked).toEqual([]);
  });

  test("Connect a model opens the Model Providers page", () => {
    renderGuide();
    const onOpen = jest.fn();
    window.addEventListener(PUPU_OPEN_MODEL_PROVIDERS, onOpen);
    fireEvent.click(screen.getByRole("button", { name: "Connect a model" }));
    window.removeEventListener(PUPU_OPEN_MODEL_PROVIDERS, onOpen);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

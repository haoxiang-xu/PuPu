import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { ConfigContext } from "../../CONTAINERs/config/context";
import { ModelProvidersModal, MODEL_PROVIDERS_MODAL_ID } from "./model_providers_modal";
import { getModalRegistry } from "../../BUILTIN_COMPONENTs/mini_react/use_modal_lifecycle";

/* ── collaborators the rail/panes read ─────────────────────────────────── */

jest.mock("../../SERVICEs/provider_secret_status", () => ({
  __esModule: true,
  providerSecretConfigured: jest.fn(() => false),
}));

jest.mock("../../SERVICEs/custom_provider_store", () => ({
  __esModule: true,
  customProviderKey: (slug) => `custom.${slug}`,
  hasCustomProviderSecret: jest.fn(() => false),
  readCustomProviders: jest.fn(() => []),
  findCustomProvider: jest.fn(() => null),
  setCustomProviderSecret: jest.fn(() => Promise.resolve({ ok: true })),
  removeCustomProviderSecret: jest.fn(() => Promise.resolve({ ok: true })),
}));

jest.mock("../../SERVICEs/feature_flags", () => ({
  __esModule: true,
  isFeatureFlagEnabled: jest.fn(() => false),
}));

let mockRefreshListeners = [];
jest.mock("../../SERVICEs/model_catalog_refresh", () => ({
  __esModule: true,
  emitModelCatalogRefresh: jest.fn(),
  subscribeModelCatalogRefresh: (fn) => {
    mockRefreshListeners.push(fn);
    return () => {
      mockRefreshListeners = mockRefreshListeners.filter((l) => l !== fn);
    };
  },
}));

jest.mock("../settings/model_providers/storage", () => ({
  __esModule: true,
  readModelProviders: () => ({}),
  writeModelProviders: jest.fn(() => Promise.resolve([{ ok: true }])),
}));

const mockOllamaState = { status: "offline", models: [] };
jest.mock("../settings/local_storage/hooks/use_ollama_installed", () => ({
  __esModule: true,
  useOllamaInstalled: () => ({
    status: mockOllamaState.status,
    models: mockOllamaState.models,
    hasOllamaBridge: false,
    load: jest.fn(),
    restart: jest.fn(),
    removeLocally: jest.fn(),
  }),
}));

/* Heavy panes are not under test here — the routing to them is. */
jest.mock("./panes/ollama_pane", () => ({
  __esModule: true,
  OLLAMA_STATUS_CAPTION_KEY: { ready: "running", offline: "offline", loading: "loading" },
  OllamaHeadingActions: () => <span data-testid="ollama-heading-actions" />,
  OllamaPane: () => <div data-testid="ollama-pane" />,
  useOllamaTab: () => ["installed", () => {}],
}));
jest.mock("./panes/custom_provider_pane", () => ({
  __esModule: true,
  CustomProviderPane: ({ entry }) => (
    <div data-testid={`custom-provider-pane-${entry.provider.id}`} />
  ),
}));
jest.mock("./panes/add_provider_pane", () => ({
  __esModule: true,
  AddProviderPane: () => <div data-testid="add-provider-pane" />,
}));

jest.mock("../../BUILTIN_COMPONENTs/mini_react/use_translation", () => ({
  __esModule: true,
  useTranslation: () => ({ t: (k) => k }),
}));

jest.mock("../../BUILTIN_COMPONENTs/icon/icon", () => () => null);

/* The real Modal portals and animates; the shell's lifecycle registration is
   what we assert, so the Modal itself becomes a plain gate. */
jest.mock("../../BUILTIN_COMPONENTs/modal/modal", () => ({
  __esModule: true,
  default: ({ open, children }) => (open ? <div role="dialog">{children}</div> : null),
}));

const { providerSecretConfigured } = require("../../SERVICEs/provider_secret_status");
const {
  readCustomProviders,
  findCustomProvider,
} = require("../../SERVICEs/custom_provider_store");
const { isFeatureFlagEnabled } = require("../../SERVICEs/feature_flags");

const renderModal = (props = {}) =>
  render(
    <ConfigContext.Provider value={{ theme: {}, onThemeMode: "dark_mode" }}>
      <ModelProvidersModal open onClose={() => {}} {...props} />
    </ConfigContext.Provider>,
  );

const flushLazy = async () => {
  await screen.findByTestId("provider-rail");
};

const clickRailRow = (id) =>
  fireEvent.click(within(screen.getByTestId(`provider-rail-row-${id}`)).getByRole("button"));

beforeEach(() => {
  mockRefreshListeners = [];
  mockOllamaState.status = "offline";
  mockOllamaState.models = [];
  providerSecretConfigured.mockReset().mockReturnValue(false);
  readCustomProviders.mockReset().mockReturnValue([]);
  findCustomProvider.mockReset().mockReturnValue(null);
  isFeatureFlagEnabled.mockReset().mockReturnValue(false);
});

describe("ModelProvidersModal shell", () => {
  test("registers in the modal registry while open (Test API modal_open)", async () => {
    const { rerender } = renderModal();
    await flushLazy();
    expect(getModalRegistry().openIds()).toContain(MODEL_PROVIDERS_MODAL_ID);

    rerender(
      <ConfigContext.Provider value={{ theme: {}, onThemeMode: "dark_mode" }}>
        <ModelProvidersModal open={false} onClose={() => {}} />
      </ConfigContext.Provider>,
    );
    expect(getModalRegistry().openIds()).not.toContain(MODEL_PROVIDERS_MODAL_ID);
  });

  test("renders the rail in registry order with B1 dots", async () => {
    providerSecretConfigured.mockImplementation((id) => id === "anthropic" || id === "custom.deepseek");
    renderModal();
    await flushLazy();

    const rows = screen.getAllByTestId(/^provider-rail-row-/);
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
      "provider-rail-row-openai",
      "provider-rail-row-anthropic",
      "provider-rail-row-gemini",
      "provider-rail-row-deepseek",
      "provider-rail-row-kimi",
      "provider-rail-row-ollama",
    ]);
    expect(screen.getByTestId("provider-rail-row-anthropic").dataset.configured).toBe("true");
    expect(screen.getByTestId("provider-rail-row-deepseek").dataset.configured).toBe("true");
    expect(screen.getByTestId("provider-rail-row-openai").dataset.configured).toBe("false");
    expect(screen.getByTestId("provider-rail-row-ollama").dataset.configured).toBe("false");
    expect(screen.queryByText("model_providers.page.rail_custom")).toBeNull();
  });

  test("nothing configured → welcome pane (G3), and its path lands on a key provider", async () => {
    renderModal();
    await flushLazy();
    expect(screen.getByTestId("model-providers-welcome")).toBeInTheDocument();
    expect(screen.queryByTestId("provider-key-section-openai_api_key")).toBeNull();

    fireEvent.click(screen.getByText("model_providers.page.path_key_action"));
    expect(screen.queryByTestId("model-providers-welcome")).toBeNull();
    expect(screen.getByTestId("provider-key-section-openai_api_key")).toBeInTheDocument();
    expect(screen.getByTestId("provider-rail-row-openai").dataset.selected).toBe("true");
  });

  test("welcome's local path opens the Ollama pane", async () => {
    renderModal();
    await flushLazy();
    fireEvent.click(screen.getByText("model_providers.page.path_local_open"));
    expect(screen.getByTestId("ollama-pane")).toBeInTheDocument();
  });

  test("opens on the first configured provider and never on welcome once one is lit", async () => {
    providerSecretConfigured.mockImplementation((id) => id === "custom.kimi-cn");
    renderModal();
    await flushLazy();
    expect(screen.queryByTestId("model-providers-welcome")).toBeNull();
    expect(screen.getByTestId("provider-rail-row-kimi").dataset.selected).toBe("true");
    expect(screen.getByTestId("provider-key-section-kimi")).toBeInTheDocument();
  });

  test("the pane heading is a fixed header outside the scrolling body (like Settings)", async () => {
    providerSecretConfigured.mockImplementation((id) => id === "anthropic");
    renderModal();
    await flushLazy();
    const heading = screen.getByTestId("model-providers-pane-heading");
    const body = screen.getByTestId("model-providers-pane-body");
    expect(within(heading).getByText("Anthropic")).toBeInTheDocument();
    expect(within(body).getByTestId("provider-key-section-anthropic_api_key")).toBeInTheDocument();
    expect(within(body).queryByText("Anthropic")).toBeNull();
    // Ollama: caption + actions live in the header too
    clickRailRow("ollama");
    expect(within(heading).getByText("Ollama")).toBeInTheDocument();
    expect(within(heading).getByTestId("ollama-heading-actions")).toBeInTheDocument();
    expect(within(body).getByTestId("ollama-pane")).toBeInTheDocument();
  });

  test("initialEntryId wins over the default selection", async () => {
    providerSecretConfigured.mockImplementation((id) => id === "anthropic");
    renderModal({ initialEntryId: "gemini" });
    await flushLazy();
    expect(screen.getByTestId("provider-rail-row-gemini").dataset.selected).toBe("true");
    expect(screen.getByTestId("provider-key-section-gemini_api_key")).toBeInTheDocument();
  });

  test("clicking a rail row swaps the pane; key panes carry the get-key link", async () => {
    providerSecretConfigured.mockImplementation((id) => id === "openai");
    renderModal();
    await flushLazy();
    clickRailRow("anthropic");
    expect(screen.getByTestId("provider-key-section-anthropic_api_key")).toBeInTheDocument();
    expect(screen.getByTestId("provider-key-url").getAttribute("href")).toBe(
      "https://console.anthropic.com/settings/keys",
    );
  });

  test("a catalog refresh (key saved elsewhere) relights the rail without reopening (SEQ-001)", async () => {
    renderModal();
    await flushLazy();
    expect(screen.getByTestId("provider-rail-row-gemini").dataset.configured).toBe("false");

    providerSecretConfigured.mockImplementation((id) => id === "gemini");
    act(() => {
      mockRefreshListeners.forEach((fn) => fn());
    });
    expect(screen.getByTestId("provider-rail-row-gemini").dataset.configured).toBe("true");
  });

  test("welcome gives way when Ollama comes up after the first render (AC-06)", async () => {
    renderModal();
    await flushLazy();
    expect(screen.getByTestId("model-providers-welcome")).toBeInTheDocument();

    mockOllamaState.status = "ready";
    act(() => {
      mockRefreshListeners.forEach((fn) => fn());
    });
    expect(screen.queryByTestId("model-providers-welcome")).toBeNull();
    expect(screen.getByTestId("ollama-pane")).toBeInTheDocument();
    expect(screen.getByTestId("provider-rail-row-ollama").dataset.selected).toBe("true");
  });

  test("Ollama service ready lights the Ollama dot", async () => {
    mockOllamaState.status = "ready";
    renderModal();
    await flushLazy();
    expect(screen.getByTestId("provider-rail-row-ollama").dataset.configured).toBe("true");
    // Ollama ready counts as configured → no welcome, Ollama selected.
    expect(screen.queryByTestId("model-providers-welcome")).toBeNull();
    expect(screen.getByTestId("ollama-pane")).toBeInTheDocument();
  });

  test("flag on: custom group with one row per provider plus Add; routes to their panes", async () => {
    isFeatureFlagEnabled.mockImplementation((f) => f === "enable_custom_model_providers");
    readCustomProviders.mockReturnValue([
      { id: "hyperspace", display_name: "Hyperspace", enabled: true, auth: { mode: "none" } },
    ]);
    findCustomProvider.mockImplementation((slug) =>
      slug === "hyperspace"
        ? { id: "hyperspace", display_name: "Hyperspace", enabled: true, auth: { mode: "none" } }
        : null,
    );
    renderModal();
    await flushLazy();

    expect(screen.getByText("model_providers.page.rail_custom")).toBeInTheDocument();
    expect(screen.getByTestId("provider-rail-row-custom:hyperspace").dataset.configured).toBe("true");
    // auth none + enabled → configured → it is the default selection.
    expect(screen.getByTestId("custom-provider-pane-hyperspace")).toBeInTheDocument();

    clickRailRow("custom:add");
    expect(screen.getByTestId("add-provider-pane")).toBeInTheDocument();
  });

  test("flag off (AC-09 negative): no custom group, no Add entry, even with stored definitions", async () => {
    readCustomProviders.mockReturnValue([
      { id: "hyperspace", display_name: "Hyperspace", enabled: true, auth: { mode: "none" } },
    ]);
    renderModal();
    await flushLazy();
    expect(screen.queryByTestId("provider-rail-row-custom:hyperspace")).toBeNull();
    expect(screen.queryByTestId("provider-rail-row-custom:add")).toBeNull();
    expect(readCustomProviders).not.toHaveBeenCalled();
  });
});

/* ── Paired agents live in Teams, not here (#484) ──────────────────────── */

describe("Model Providers — no agents (#484)", () => {
  afterEach(() => {
    delete window.roomAPI;
  });

  test("paired agents are not listed: their contact pages are in Teams", async () => {
    const listAgents = jest.fn(async () => ({
      agents: [{ agent_id: "agt_c", display_name: "Codex", connected: true, rooms: [] }],
      twins: [],
      skill_version: 4,
    }));
    window.roomAPI = { listRooms: async () => ({ rooms: [] }), listAgents };
    renderModal();
    await flushLazy();
    expect(screen.queryByTestId("provider-rail-row-agent:agt_c")).toBeNull();
    expect(screen.queryByText("model_providers.page.rail_agents")).toBeNull();
    expect(screen.queryByTestId("agent-pane")).toBeNull();
    expect(listAgents).not.toHaveBeenCalled();
  });
});

describe("CLI management in Models", () => {
  const existing = window.unchainAPI;
  const label = key => "model_providers.builder_cli." + key;
  afterEach(() => { window.unchainAPI = existing; });

  test.each(["codex", "claude"])("only explicit clicks manage the selected %s installation", async engine => {
    let installed = false;
    const manage = jest.fn(async ({ op }) => {
      if (["status","catalog"].includes(op)) return { available: true, engines: ["codex", "claude"].map(id => ({
        engine: id, state: id === engine && installed ? "installed" : "missing",
      })) };
      if (op === "install") installed = true;
      if (op === "uninstall") installed = false;
      if (op === "login") return {state:"connecting",attempt_id:"12345678-1234-4234-8234-123456789abc"};
      return { state: { install: "sign_in", login_status: "ready", inspect: "ready", uninstall: "missing" }[op] };
    });
    window.unchainAPI = { builderCliManage: manage };
    renderModal({ initialEntryId: "builder-cli:" + engine });
    const pane = within(await screen.findByTestId("builder-cli-" + engine));
    const rail = within(screen.getByTestId("provider-rail-row-builder-cli:" + engine));
    expect(rail.queryByTestId("provider-rail-dot")).toBeNull();
    const actions = () => manage.mock.calls.map(([args]) => args).filter(args => !["status","catalog"].includes(args.op));
    expect(actions()).toEqual([]);
    fireEvent.click(pane.getByText(label("download")));
    fireEvent.click(await pane.findByText(label("login")));
    await pane.findByText(label("connecting"));
    await pane.findByText(label("ready"));
    fireEvent.click(pane.getByText(label("remove")));
    fireEvent.click(pane.getByText(label("cancel")));
    expect(actions()).toEqual([{op:"install",engine}, {op:"login",engine},
      {op:"login_status",engine,attempt_id:"12345678-1234-4234-8234-123456789abc"}]);
    fireEvent.click(pane.getByText(label("remove")));
    fireEvent.click(pane.getByText(label("remove")));
    await pane.findByText(label("download"));
    expect(actions()[3]).toEqual({ op: "uninstall", engine });
    const other = engine === "claude" ? "codex" : "claude";
    clickRailRow("builder-cli:" + other);
    expect(await screen.findByTestId("builder-cli-" + other)).toBeTruthy();
    expect(actions()).toHaveLength(4);
  });

  test.each([undefined, { available: false }, { available: true, engines: [
    { engine: "codex", state: "missing" }, { engine: "codex", state: "missing" },
  ] }])("hides CLI controls without complete release status", async status => {
    const manage = jest.fn(async () => status);
    window.unchainAPI = { builderCliManage: manage };
    renderModal();
    await flushLazy();
    await act(async () => {});
    expect(manage).toHaveBeenCalledWith({ op: "catalog" });
    expect(screen.queryByTestId("provider-rail-row-builder-cli:codex")).toBeNull();
    expect(screen.queryByTestId("provider-rail-row-builder-cli:claude")).toBeNull();
  });
});

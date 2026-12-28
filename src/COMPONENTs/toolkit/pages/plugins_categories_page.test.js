import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import PluginsCategoriesPage from "./plugins_categories_page";
import api from "../../../SERVICEs/api";

jest.mock("../../../BUILTIN_COMPONENTs/icon/icon", () => ({
  __esModule: true,
  default: ({ src }) => <span aria-hidden="true" data-icon-name={src} />,
}));

/* NOTE: useTranslation is intentionally left un-mocked, same rationale as
   plugins_installed_page.test.js — the vocabulary assertion reads rendered
   TEXT and an identity-key mock would leak key NAMES (containing "tool")
   into the DOM. */

/* Collections come from the curation JSON; the page's own tests pin a
   fixture instead of the real file. */
jest.mock("../../../SERVICEs/plugin_presentation", () => {
  const actual = jest.requireActual("../../../SERVICEs/plugin_presentation");
  return { __esModule: true, ...actual, loadStoreCuration: jest.fn() };
});

const { loadStoreCuration } = require("../../../SERVICEs/plugin_presentation");

jest.mock("../../../SERVICEs/api", () => ({
  __esModule: true,
  default: {
    unchain: {
      listToolModalCatalog: jest.fn(),
    },
  },
}));

jest.mock("../../../SERVICEs/toolkit_catalog_refresh", () => ({
  __esModule: true,
  subscribeToolkitCatalogRefresh: jest.fn(() => () => {}),
  emitToolkitCatalogRefresh: jest.fn(),
}));

jest.mock("../../../SERVICEs/toast", () => ({
  __esModule: true,
  toast: { success: jest.fn(), error: jest.fn() },
}));

/* The store skill-pack half (S6b) is mocked so the page's own tests stay
   decoupled from the real curation JSON — the dedicated describe below
   re-arms listStoreSkillPacks with its own fixture. The orchestration
   itself is covered by skill_pack_store_install.test.js. */
jest.mock("../utils/skill_pack_store_install", () => ({
  __esModule: true,
  listStoreSkillPacks: jest.fn(() => []),
  installStoreSkillPack: jest.fn(),
}));

const {
  listStoreSkillPacks,
  installStoreSkillPack,
} = require("../utils/skill_pack_store_install");

/* Scoped to just isBaseToolkitId (the only thing this page needs from
   plugin_actions.js) — the real module also pulls in mcp_install.js and
   default_toolkit_store.js, which this page never touches. None of this
   page's fixtures use a base-toolkit id, so a static false is equivalent to
   the real predicate for every case exercised here; plugin_actions.js's own
   behavior is covered by plugin_actions.test.js. */
jest.mock("../utils/plugin_actions", () => ({
  __esModule: true,
  isBaseToolkitId: () => false,
}));

/* ── Store registry half of the union ── */
const REGISTRY_ENTRIES = [
  {
    id: "notion",
    toolkitId: "mcp.productivity.notion-remote",
    toolkitName: "Notion",
    toolkitDescription: "Read, search and summarize your pages and databases.",
    source: "mcp",
    category: "productivity",
    status: "available",
    installable: true,
    tools: [{ name: "notion_search", title: "Search pages", requiresConfirmation: false }],
    skills: [{ name: "summarize", title: "Summarize", description: "Summarize a page." }],
  },
  {
    id: "aws",
    toolkitId: "mcp.devops.aws",
    toolkitName: "AWS",
    toolkitDescription: "Manage cloud infrastructure.",
    source: "mcp",
    category: "devops",
    status: "available",
    installable: true,
    tools: [{ name: "aws_describe", title: "Describe resources", requiresConfirmation: false }],
    skills: [],
  },
];

/* ── Installed/builtin catalog half of the union ── */
const CATALOG_PLAN = {
  toolkitId: "plan",
  toolkitName: "Plan",
  toolkitDescription: "Workspace-backed planning: draft, refine and finalize step-by-step plans.",
  source: "builtin",
  tools: [{ name: "plan_start", title: "Plan Start", requiresConfirmation: false }],
  skills: [{ name: "plan", title: "Plan First", description: "Draft a plan first." }],
};
const CATALOG_CORE = {
  toolkitId: "agent_reach",
  toolkitName: "Agent Reach",
  toolkitDescription: "Reach out to other agents.",
  source: "builtin",
  tools: [{ name: "reach", title: "Reach", requiresConfirmation: false }],
  skills: [],
};
/* Same toolkitId as the REGISTRY_ENTRIES "notion" entry — this is the
   already-installed duplicate the union must dedupe down to the registry
   row only. */
const CATALOG_NOTION_INSTALLED = {
  toolkitId: "mcp.productivity.notion-remote",
  toolkitName: "Notion",
  toolkitDescription: "Read, search and summarize your pages and databases.",
  source: "mcp",
  tools: [{ name: "notion_search", title: "Search pages", requiresConfirmation: false }],
  skills: [{ name: "summarize", title: "Summarize", description: "Summarize a page." }],
};
/* An MCP install with no matching registry entry (e.g. a custom server) —
   catalog-only, must still land under the MCP segment with an OPEN pill.
   Name deliberately avoids the substring "tool" (see the vocabulary test
   below). */
const CATALOG_CUSTOM_MCP = {
  toolkitId: "mcp.custom.home-bridge",
  toolkitName: "Home Bridge",
  toolkitDescription: "A locally installed custom MCP server.",
  source: "mcp",
  tools: [],
  skills: [],
};

jest.mock("../../../SERVICEs/mcp_toolkit_store", () => ({
  __esModule: true,
  listMcpStoreEntries: jest.fn(),
  searchMcpStoreEntries: jest.fn(),
  resolveMcpIcon: jest.fn(),
  withMcpStoreIcon: (tk) => tk,
}));

const {
  listMcpStoreEntries,
  searchMcpStoreEntries,
} = require("../../../SERVICEs/mcp_toolkit_store");

/* react-scripts sets `resetMocks: true` — every jest.fn() implementation is
   wiped before EACH test, so implementations must be re-established here
   rather than in the jest.mock factory above (same pattern as
   plugins_shell.test.js / plugins_installed_page.test.js). */
beforeEach(() => {
  loadStoreCuration.mockReturnValue({ featured: null, essentials: [], collections: [] });
  listStoreSkillPacks.mockReturnValue([]);
  listMcpStoreEntries.mockReturnValue(REGISTRY_ENTRIES);
  searchMcpStoreEntries.mockImplementation((entries, query) => {
    const q = (query || "").trim().toLowerCase();
    return entries.filter((e) => {
      if (e.status === "deprecated" || e.deprecated === true) return false;
      if (!q) return true;
      return (e.toolkitName || "").toLowerCase().includes(q);
    });
  });
  require("../../../SERVICEs/mcp_toolkit_store").resolveMcpIcon.mockReturnValue({
    type: "builtin",
    name: "plug",
  });
  api.unchain.listToolModalCatalog.mockReset();
  api.unchain.listToolModalCatalog.mockResolvedValue({
    toolkits: [CATALOG_PLAN, CATALOG_CORE, CATALOG_NOTION_INSTALLED, CATALOG_CUSTOM_MCP],
  });
});

const renderPage = async (props = {}) => {
  let rendered;
  await act(async () => {
    rendered = render(
      <PluginsCategoriesPage
        isDark={false}
        onOpenDetail={() => {}}
        installedIds={new Set()}
        installingIds={new Set()}
        {...props}
      />,
    );
  });
  return rendered;
};

/* #207: a store page is one category (by what a plugin is for), one
   curated collection, or the side menu search's results. */
describe("PluginsCategoriesPage — category pages", () => {
  test("a category shows its registry plugins under its large title and blurb", async () => {
    await renderPage({ categoryId: "productivity" });

    expect(screen.getByText("Productivity")).toBeInTheDocument();
    expect(
      screen.getByText("Notes, docs and the apps you plan your work in."),
    ).toBeInTheDocument();
    expect(screen.getByTestId("category-row-notion")).toBeInTheDocument();
    expect(screen.queryByText("AWS")).not.toBeInTheDocument();
    /* Catalog-only plugins carry no category: they are not placed here. */
    expect(screen.queryByText("Plan")).not.toBeInTheDocument();
    expect(screen.queryByText("Home Bridge")).not.toBeInTheDocument();
  });

  test("Developer covers both the dev and devops registry categories", async () => {
    await renderPage({ categoryId: "developer" });

    expect(screen.getByTestId("category-row-aws")).toBeInTheDocument();
    expect(screen.queryByText("Notion")).not.toBeInTheDocument();
  });

  test("a category with nothing in it says so", async () => {
    await renderPage({ categoryId: "communication" });

    expect(screen.getByText("Nothing here yet.")).toBeInTheDocument();
    expect(screen.queryByTestId("store-list-grid")).not.toBeInTheDocument();
  });

  test("rows sit in the two-column grid, with no segmented control or theme pills", async () => {
    await renderPage({ categoryId: "productivity" });

    expect(screen.getByTestId("store-list-grid")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "MCP" })).not.toBeInTheDocument();
  });

  test("clicking a registry row fires onOpenDetail with the entry id", async () => {
    const onOpenDetail = jest.fn();
    await renderPage({ categoryId: "productivity", onOpenDetail });

    fireEvent.click(screen.getByText("Notion"));

    expect(onOpenDetail).toHaveBeenCalledWith("notion");
  });
});

describe("PluginsCategoriesPage — Skills", () => {
  test("shows every plugin that carries a command, from either source", async () => {
    await renderPage({ categoryId: "skills" });
    await waitFor(() => expect(screen.getByText("Plan")).toBeInTheDocument());

    expect(screen.getByTestId("category-row-notion")).toBeInTheDocument();
    expect(screen.getByTestId("category-row-plan")).toBeInTheDocument();
    expect(screen.queryByText("AWS")).not.toBeInTheDocument();
    expect(screen.queryByText("Agent Reach")).not.toBeInTheDocument();
    expect(screen.queryByText("Home Bridge")).not.toBeInTheDocument();
  });

  test("the row names the command and prefers the command's own description", async () => {
    await renderPage({ categoryId: "skills" });
    await waitFor(() => expect(screen.getByText("Plan")).toBeInTheDocument());

    const row = screen.getByTestId("category-row-notion");
    expect(within(row).getByText("/summarize")).toBeInTheDocument();
    expect(within(row).getByText("Summarize a page.")).toBeInTheDocument();
  });

  test("outside Skills the row's line is the plugin's tagline", async () => {
    await renderPage({ categoryId: "productivity" });

    const row = screen.getByTestId("category-row-notion");
    expect(row.textContent).toContain(
      "Read, search and summarize your pages and databases.",
    );
  });
});

describe("PluginsCategoriesPage — union de-dupe", () => {
  test("an id present in both the registry and the catalog renders exactly one row", async () => {
    await renderPage({ categoryId: "skills" });
    await waitFor(() => expect(screen.getByText("Plan")).toBeInTheDocument());

    /* The surviving row is keyed by the registry entry's `id` ("notion"),
       not the shared toolkitId: the catalog duplicate was dropped. */
    expect(screen.getAllByTestId("category-row-notion")).toHaveLength(1);
    expect(
      screen.queryByTestId("category-row-mcp.productivity.notion-remote"),
    ).not.toBeInTheDocument();
  });

  test("the surviving row is the registry entry, marked installed via installedIds", async () => {
    await renderPage({
      categoryId: "productivity",
      installedIds: new Set(["mcp.productivity.notion-remote"]),
    });

    const row = screen.getByTestId("category-row-notion");
    expect(within(row).getByText("Open")).toBeInTheDocument();
  });
});

describe("PluginsCategoriesPage — catalog-only Open row", () => {
  test("a catalog-only builtin gets the Open pill, which opens a presentation-shaped detail", async () => {
    const onOpenDetail = jest.fn();
    await renderPage({ categoryId: "skills", onOpenDetail });
    await waitFor(() => expect(screen.getByText("Plan")).toBeInTheDocument());

    fireEvent.click(within(screen.getByTestId("category-row-plan")).getByText("Open"));

    expect(onOpenDetail).toHaveBeenCalledTimes(1);
    const arg = onOpenDetail.mock.calls[0][0];
    expect(arg.id).toBe("plan");
    expect(arg.raw.toolkitId).toBe("plan");
  });
});

describe("PluginsCategoriesPage — collection pages", () => {
  beforeEach(() => {
    loadStoreCuration.mockReturnValue({
      featured: null,
      essentials: [],
      collections: [
        {
          id: "daily-kit",
          title: "Daily Kit",
          blurb: "Plan the day and keep notes.",
          pluginIds: ["mcp.productivity.notion-remote", "plan"],
        },
      ],
    });
  });

  test("shows exactly the collection's plugins, from either source, under its title", async () => {
    await renderPage({ collectionId: "daily-kit" });
    await waitFor(() => expect(screen.getByText("Plan")).toBeInTheDocument());

    expect(screen.getByText("Daily Kit")).toBeInTheDocument();
    expect(screen.getByText("Plan the day and keep notes.")).toBeInTheDocument();
    expect(screen.getByTestId("category-row-notion")).toBeInTheDocument();
    expect(screen.getByTestId("category-row-plan")).toBeInTheDocument();
    expect(screen.queryByText("AWS")).not.toBeInTheDocument();
    expect(screen.queryByText("Home Bridge")).not.toBeInTheDocument();
  });
});

describe("PluginsCategoriesPage — search results", () => {
  test("searches the registry and the catalog together under a results title", async () => {
    await renderPage({ search: "plan" });
    await waitFor(() => expect(screen.getByText("Plan")).toBeInTheDocument());

    expect(screen.getByText("Results for “plan”")).toBeInTheDocument();
    expect(screen.queryByText("Notion")).not.toBeInTheDocument();
  });

  test("a catalog-only plugin with no command is still found by search", async () => {
    await renderPage({ search: "home" });

    await waitFor(() => expect(screen.getByText("Home Bridge")).toBeInTheDocument());
  });

  test("a query with no matches shows the empty search state", async () => {
    await renderPage({ search: "zzzz" });
    await waitFor(() => expect(api.unchain.listToolModalCatalog).toHaveBeenCalled());

    expect(screen.queryByTestId("store-list-grid")).not.toBeInTheDocument();
    expect(screen.getByText("zzzz")).toBeInTheDocument();
  });
});

describe("PluginsCategoriesPage — vocabulary", () => {
  test("row copy never renders the word 'tool'", async () => {
    await renderPage({ search: "e" });
    await waitFor(() => expect(screen.getByText("Home Bridge")).toBeInTheDocument());

    expect(screen.getByTestId("store-list-grid").textContent).not.toMatch(/tool/i);
  });
});

describe("PluginsCategoriesPage — trust badges", () => {
  test("keeps trust badges out of registry, builtin and custom MCP rows", async () => {
    const onOpenDetail = jest.fn();
    const onInstall = jest.fn();
    await renderPage({ search: "e", onOpenDetail, onInstall });
    await waitFor(() => expect(screen.getByText("Home Bridge")).toBeInTheDocument());

    expect(screen.queryByTestId("plugin-trust-badge")).toBeNull();
    expect(onOpenDetail).not.toHaveBeenCalled();
    expect(onInstall).not.toHaveBeenCalled();
  });
});

describe("PluginsCategoriesPage — release gating", () => {
  test("hides needs-review entries from the ordinary Store", async () => {
    const needsReviewEntry = {
      id: "external-review",
      toolkitId: "mcp.external.review",
      toolkitName: "External Review",
      toolkitDescription: "Pending review.",
      source: "mcp_registry",
      status: "needs_review",
      installable: false,
      tools: [],
    };
    listMcpStoreEntries.mockReturnValue([...REGISTRY_ENTRIES, needsReviewEntry]);
    searchMcpStoreEntries.mockImplementation((entries) => entries);

    await renderPage({ search: "e" });

    expect(screen.queryByText("External Review")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Needs review" })).not.toBeInTheDocument();
  });

  test("a coming-soon OAuth entry never exposes Connect", async () => {
    const comingSoonEntry = {
      id: "remote-pending",
      toolkitId: "mcp.remote.pending",
      toolkitName: "Remote Pending",
      toolkitDescription: "Provider approval pending.",
      source: "mcp",
      status: "coming_soon",
      installable: false,
      auth: { oauth: { releaseStatus: "ready" } },
      tools: [],
    };
    listMcpStoreEntries.mockReturnValue([comingSoonEntry]);
    searchMcpStoreEntries.mockImplementation((entries) => entries);

    await renderPage({ search: "e" });

    const row = screen.getByTestId("category-row-remote-pending");
    expect(within(row).getByText("Coming soon")).toBeInTheDocument();
    expect(within(row).queryByText("Connect")).not.toBeInTheDocument();
    expect(
      within(row).getByRole("button", { name: "Coming soon" }),
    ).toBeDisabled();
  });
});

/* C2 regression (review-mandated, carried over from the pre-split
   Categories page): a secrets-backed entry's row pill reads "Set up"
   (usePluginInstallState's opensSetup) — clicking it must open the detail
   page to collect the secret, never fire a bare install. Exercises the real
   StoreAppRow + PluginInstallPill + usePluginInstallState wiring this page
   uses (not a mock), so a regression in any of them would fail this test. */
describe("PluginsCategoriesPage — Set-up pill", () => {
  const SECRET_ENTRY = {
    id: "browser-use-local",
    toolkitId: "mcp.browser.browser-use-local",
    toolkitName: "Browser Use",
    toolkitDescription: "Local browser automation agent.",
    source: "mcp",
    category: "dev",
    status: "available",
    installable: true,
    mcp: { transport: "stdio" },
    secrets: [{ key: "OPENAI_API_KEY", label: "OpenAI API key" }],
    tools: [],
  };

  test("clicking the Set-up pill opens detail instead of installing", async () => {
    listMcpStoreEntries.mockReturnValue([SECRET_ENTRY]);
    searchMcpStoreEntries.mockImplementation((entries) => entries);
    api.unchain.listToolModalCatalog.mockResolvedValue({ toolkits: [] });

    const onInstall = jest.fn();
    const onOpenDetail = jest.fn();
    await renderPage({ categoryId: "developer", onInstall, onOpenDetail });

    const pill = screen.getByText("Set up");
    fireEvent.click(pill);

    expect(onInstall).not.toHaveBeenCalled();
    expect(onOpenDetail).toHaveBeenCalledWith("browser-use-local");
  });
});

describe("PluginsCategoriesPage — store skill packs (S6b)", () => {
  const STORE_PACK = {
    id: "skillpack.test-pack",
    title: "Test Pack",
    titleZh: "测试包",
    blurb: "Battle-tested methodology commands.",
    blurbZh: "经过实战检验的方法论命令。",
    gradient: ["#6478f6", "#4a5bd8"],
    source: {
      provider: "github",
      repo: "obra/superpowers",
      sha: "a".repeat(40),
      license: "MIT",
    },
    subset: ["skills/brainstorming"],
    manifest: [{ path: "skills/brainstorming/SKILL.md", sha256: "b".repeat(64) }],
    review: { recordId: "S5-test", reviewedAt: "2026-07-18", reviewers: ["x"] },
  };

  beforeEach(() => {
    listStoreSkillPacks.mockReturnValue([STORE_PACK]);
  });

  test("renders a Get row under Skills and in search, but not in other categories", async () => {
    const { rerender } = await renderPage({ categoryId: "skills" });
    const row = screen.getByTestId("skillpack-row-skillpack.test-pack");
    expect(within(row).getByText("Test Pack")).toBeInTheDocument();
    expect(within(row).getByText("/brainstorming")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Get" })).toBeInTheDocument();

    await act(async () => {
      rerender(
        <PluginsCategoriesPage
          isDark={false}
          installedIds={new Set()}
          installingIds={new Set()}
          search="test"
        />,
      );
    });
    expect(screen.getByTestId("skillpack-row-skillpack.test-pack")).toBeInTheDocument();

    await act(async () => {
      rerender(
        <PluginsCategoriesPage
          isDark={false}
          installedIds={new Set()}
          installingIds={new Set()}
          categoryId="developer"
        />,
      );
    });
    expect(
      screen.queryByTestId("skillpack-row-skillpack.test-pack"),
    ).not.toBeInTheDocument();
  });

  test("keeps trust badges out of skill pack rows", async () => {
    const onOpenDetail = jest.fn();
    const onInstall = jest.fn();
    await renderPage({ categoryId: "skills", onOpenDetail, onInstall });
    await waitFor(() => expect(screen.getByText("Test Pack")).toBeInTheDocument());

    const row = screen.getByTestId("skillpack-row-skillpack.test-pack");
    expect(within(row).queryByTestId("plugin-trust-badge")).toBeNull();

    expect(onOpenDetail).not.toHaveBeenCalled();
    expect(onInstall).not.toHaveBeenCalled();
    expect(installStoreSkillPack).not.toHaveBeenCalled();
  });

  test("an already-installed pack (present in the catalog) drops its store row", async () => {
    api.unchain.listToolModalCatalog.mockResolvedValue({
      toolkits: [
        CATALOG_PLAN,
        {
          toolkitId: "skillpack.test-pack",
          toolkitName: "Test Pack",
          toolkitDescription: "Battle-tested methodology commands.",
          source: "skillpack",
          tools: [],
          skills: [{ name: "brainstorming", title: "Brainstorming", description: "Ideate first." }],
        },
      ],
    });
    await renderPage({ categoryId: "skills" });
    await waitFor(() => expect(screen.getByText("Test Pack")).toBeInTheDocument());

    /* The pack renders exactly once — as the catalog row (quiet Open pill),
       never as a duplicate store GET row. */
    expect(
      screen.queryByTestId("skillpack-row-skillpack.test-pack"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("category-row-skillpack.test-pack"),
    ).toBeInTheDocument();
  });

  test("GET runs the install chain and emits a catalog refresh on success", async () => {
    const { emitToolkitCatalogRefresh } = require("../../../SERVICEs/toolkit_catalog_refresh");
    installStoreSkillPack.mockResolvedValue({
      toolkitId: "skillpack.test-pack",
      toolkitName: "Test Pack",
      skills: [{ name: "brainstorming" }],
    });
    await renderPage({ categoryId: "skills" });
    await waitFor(() => expect(screen.getByText("Test Pack")).toBeInTheDocument());

    const row = screen.getByTestId("skillpack-row-skillpack.test-pack");
    await act(async () => {
      fireEvent.click(within(row).getByRole("button", { name: "Get" }));
    });

    expect(installStoreSkillPack).toHaveBeenCalledWith(STORE_PACK);
    expect(emitToolkitCatalogRefresh).toHaveBeenCalledWith({
      source: "skill_pack_store_install",
    });
  });

  test("a coded install failure surfaces its own error strip", async () => {
    const failure = new Error("integrity");
    failure.code = "integrity";
    installStoreSkillPack.mockRejectedValue(failure);
    await renderPage({ categoryId: "skills" });
    await waitFor(() => expect(screen.getByText("Test Pack")).toBeInTheDocument());

    const row = screen.getByTestId("skillpack-row-skillpack.test-pack");
    await act(async () => {
      fireEvent.click(within(row).getByRole("button", { name: "Get" }));
    });

    expect(
      screen.getByText(/reviewed fingerprint/i),
    ).toBeInTheDocument();
  });
});

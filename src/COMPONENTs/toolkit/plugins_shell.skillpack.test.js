import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PluginsShell } from "./plugins_shell";
import api from "../../SERVICEs/api";
import { installStoreSkillPack, getInstalledSkillPackIds } from "./utils/skill_pack_store_install";
import { loadStoreSkillPacks } from "./utils/skill_pack_presentation";
import { getInstalledMcpIds } from "../../SERVICEs/mcp_install";
import { toast } from "../../SERVICEs/toast";

/* S6b shell wiring: the store skill-pack install handler. The heavy install
   chain (installStoreSkillPack) + temp cleanup is unit-tested in
   skill_pack_store_install.test.js; here we prove the shell calls it, maps a
   failure code to its i18n string on the shared error surface, and reloads the
   installed set + toasts on success. */

jest.mock("../../BUILTIN_COMPONENTs/mini_react/use_translation", () => ({
  __esModule: true,
  useTranslation: () => ({ t: (key) => key, locale: "en", setLocale: () => {} }),
}));

jest.mock("../../BUILTIN_COMPONENTs/icon/icon", () => ({
  __esModule: true,
  default: ({ src }) => <span data-testid={`icon-${src}`} />,
}));

jest.mock("./pages/plugins_discover_page", () => ({ __esModule: true, default: () => <div>Discover</div> }));
jest.mock("./pages/plugins_installed_page", () => ({ __esModule: true, default: () => <div>Installed</div> }));
jest.mock("./pages/plugin_detail_page", () => ({ __esModule: true, default: () => <div>Detail</div> }));
jest.mock("./pages/custom_mcp_page", () => ({ __esModule: true, default: () => <div>Custom</div> }));
jest.mock("./pages/import_skills_page", () => ({ __esModule: true, default: () => <div>Import</div> }));

/* The store page mock exposes the skill-pack install callback + detail opener
   and echoes the shell-provided installError message so the mapping is
   observable. */
jest.mock("./pages/plugins_categories_page", () => ({
  __esModule: true,
  default: ({ skillPacks, onInstallSkillPack, onOpenSkillPackDetail, installError, installedSkillPackIds }) => (
    <div>
      <span>Store</span>
      <span>Error: {installError?.message || "none"}</span>
      <span>Installed count: {installedSkillPackIds?.size ?? 0}</span>
      {(skillPacks || []).map((pack) => (
        <div key={pack.id}>
          <button onClick={() => onInstallSkillPack?.(pack)}>Install {pack.id}</button>
          <button onClick={() => onOpenSkillPackDetail?.(pack)}>Open {pack.id}</button>
        </div>
      ))}
    </div>
  ),
}));

jest.mock("./pages/skill_pack_detail_page", () => ({
  __esModule: true,
  default: ({ pack, installed }) => (
    <div>
      <span>SkillPack Detail: {pack?.id}</span>
      <span>Installed: {String(installed)}</span>
    </div>
  ),
}));

const PACK = {
  id: "skillpack.superpowers-essentials",
  title: "Superpowers Essentials",
  source: { provider: "github", repo: "obra/superpowers", sha: "a".repeat(40) },
  manifest: [{ path: "skills/x/SKILL.md", sha256: "a".repeat(64) }],
  review: { recordId: "S5-x" },
  installable: true,
};

jest.mock("./utils/skill_pack_presentation", () => ({
  __esModule: true,
  loadStoreSkillPacks: jest.fn(() => [
    {
      id: "skillpack.superpowers-essentials",
      title: "Superpowers Essentials",
      source: { provider: "github", repo: "obra/superpowers", sha: "a".repeat(40) },
      manifest: [{ path: "skills/x/SKILL.md", sha256: "a".repeat(64) }],
      review: { recordId: "S5-x" },
      installable: true,
    },
  ]),
  toSkillPackPresentation: jest.fn(() => ({
    id: "skillpack.superpowers-essentials",
    name: "Superpowers Essentials",
    blurb: "",
    repo: "obra/superpowers",
    commands: [],
    commandCount: 1,
    installable: true,
    gradient: [],
  })),
}));

jest.mock("./utils/skill_pack_store_install", () => ({
  __esModule: true,
  installStoreSkillPack: jest.fn(),
  getInstalledSkillPackIds: jest.fn(),
  skillPackErrorKey: (code) =>
    ["invalid_payload", "network", "timeout", "not_found", "too_large", "malformed", "integrity", "fs"].includes(code)
      ? `toolkit.skillpack_error_${code}`
      : "toolkit.skillpack_error_generic",
}));

jest.mock("../../SERVICEs/mcp_install", () => ({
  __esModule: true,
  getInstalledMcpIds: jest.fn(() => Promise.resolve(new Set())),
  installMcpEntry: jest.fn(),
  connectMcpOAuthEntry: jest.fn(),
  ensureWorkspaceForEntry: jest.fn(),
}));

jest.mock("../../SERVICEs/mcp_toolkit_store", () => ({
  __esModule: true,
  getMcpStoreEntry: jest.fn(() => null),
  setMcpStoreEntriesCache: jest.fn(),
  setMcpStoreMetadataCache: jest.fn(),
}));

jest.mock("../../SERVICEs/toast", () => ({
  __esModule: true,
  toast: { success: jest.fn(), error: jest.fn() },
}));

jest.mock("../../SERVICEs/api", () => ({
  __esModule: true,
  default: {
    unchain: {
      listMcpStoreEntries: jest.fn(() => Promise.resolve({ entries: [] })),
      listMcpStoreMetadata: jest.fn(() => Promise.resolve({ entries: [] })),
    },
  },
}));

const renderShell = async () => {
  await act(async () => {
    render(<PluginsShell activePage="store" onNavigate={() => {}} installedCount={0} />);
  });
};

beforeEach(() => {
  // react-scripts sets resetMocks:true — re-establish factory implementations.
  getInstalledSkillPackIds.mockResolvedValue(new Set());
  api.unchain.listMcpStoreEntries.mockResolvedValue({ entries: [] });
  api.unchain.listMcpStoreMetadata.mockResolvedValue({ entries: [] });
  getInstalledMcpIds.mockResolvedValue(new Set());
  loadStoreSkillPacks.mockReturnValue([PACK]);
});

describe("PluginsShell — skill-pack install handler (S6b)", () => {
  test("success: reloads installed ids and toasts", async () => {
    installStoreSkillPack.mockResolvedValue({ ok: true, toolkitId: PACK.id });
    getInstalledSkillPackIds
      .mockResolvedValueOnce(new Set()) // mount
      .mockResolvedValueOnce(new Set([PACK.id])); // post-install reload

    await renderShell();
    await act(async () => {
      fireEvent.click(screen.getByText(`Install ${PACK.id}`));
    });

    await waitFor(() => expect(installStoreSkillPack).toHaveBeenCalled());
    expect(toast.success).toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByText("Installed count: 1")).toBeInTheDocument(),
    );
  });

  test("failure: maps the structured code to its i18n error string", async () => {
    installStoreSkillPack.mockResolvedValue({ ok: false, code: "integrity" });

    await renderShell();
    await act(async () => {
      fireEvent.click(screen.getByText(`Install ${PACK.id}`));
    });

    await waitFor(() =>
      expect(
        screen.getByText("Error: toolkit.skillpack_error_integrity"),
      ).toBeInTheDocument(),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  test("opening a skill pack routes to the skill-pack detail page", async () => {
    await renderShell();
    await act(async () => {
      fireEvent.click(screen.getByText(`Open ${PACK.id}`));
    });
    expect(
      screen.getByText(`SkillPack Detail: ${PACK.id}`),
    ).toBeInTheDocument();
  });
});

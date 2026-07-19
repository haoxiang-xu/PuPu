import {
  SKILL_REPO_ERROR_CODES,
  skillPackErrorKey,
  getInstalledSkillPackIds,
  removeSkillRepoTemp,
  installStoreSkillPack,
} from "./skill_pack_store_install";
import api from "../../../SERVICEs/api";
import { runtimeBridge } from "../../../SERVICEs/bridges/unchain_bridge";
import { emitToolkitCatalogRefresh } from "../../../SERVICEs/toolkit_catalog_refresh";

jest.mock("../../../SERVICEs/api", () => ({
  __esModule: true,
  default: {
    unchain: {
      downloadSkillRepo: jest.fn(),
      scanSkillDir: jest.fn(),
      installSkillPack: jest.fn(),
      listToolModalCatalog: jest.fn(),
    },
  },
}));

jest.mock("../../../SERVICEs/bridges/unchain_bridge", () => ({
  __esModule: true,
  runtimeBridge: { deleteRuntimeEntry: jest.fn() },
}));

jest.mock("../../../SERVICEs/toolkit_catalog_refresh", () => ({
  __esModule: true,
  emitToolkitCatalogRefresh: jest.fn(),
}));

const PACK = {
  id: "skillpack.superpowers-essentials",
  title: "Superpowers Essentials",
  source: { provider: "github", repo: "obra/superpowers", sha: "a".repeat(40) },
  manifest: [{ path: "skills/brainstorming/SKILL.md", sha256: "d".repeat(64) }],
};

const GOOD_SCAN = {
  ok: true,
  dirName: "pupu-skillpack-abc",
  files: [
    {
      relPath: "brainstorming/SKILL.md",
      content: "---\nname: brainstorming\ndescription: Brainstorm first\n---\nBody",
      folderFiles: ["brainstorming/SKILL.md"],
    },
  ],
};

const TEMP_DIR = "/var/folders/tmp/pupu-skillpack-abc";

beforeEach(() => {
  jest.clearAllMocks();
  runtimeBridge.deleteRuntimeEntry.mockResolvedValue({ ok: true });
});

describe("skillPackErrorKey — the eight r1.2 codes + fallback", () => {
  it("maps every frozen code to its own key", () => {
    expect(SKILL_REPO_ERROR_CODES).toHaveLength(8);
    for (const code of SKILL_REPO_ERROR_CODES) {
      expect(skillPackErrorKey(code)).toBe(`toolkit.skillpack_error_${code}`);
    }
  });

  it("falls back to the generic key for anything off the enum", () => {
    expect(skillPackErrorKey("generic")).toBe("toolkit.skillpack_error_generic");
    expect(skillPackErrorKey(undefined)).toBe("toolkit.skillpack_error_generic");
    expect(skillPackErrorKey("bomb")).toBe("toolkit.skillpack_error_generic");
  });
});

describe("installStoreSkillPack — golden path", () => {
  it("downloads, scans, installs with the CURATED id, refreshes, deletes temp", async () => {
    api.unchain.downloadSkillRepo.mockResolvedValue({ ok: true, dir: TEMP_DIR });
    api.unchain.scanSkillDir.mockResolvedValue(GOOD_SCAN);
    api.unchain.installSkillPack.mockResolvedValue({ ok: true });

    const result = await installStoreSkillPack(PACK);

    expect(result).toEqual({ ok: true, toolkitId: PACK.id });
    // downloaded with the pinned load-data (not the entry id)
    expect(api.unchain.downloadSkillRepo).toHaveBeenCalledWith({
      repo: "obra/superpowers",
      sha: "a".repeat(40),
      manifest: PACK.manifest,
    });
    // installed descriptor carries the curated id/name, NOT the uuid dir slug
    const descriptor = api.unchain.installSkillPack.mock.calls[0][0];
    expect(descriptor.toolkitId).toBe("skillpack.superpowers-essentials");
    expect(descriptor.toolkitName).toBe("Superpowers Essentials");
    expect(descriptor.skills).toHaveLength(1);
    expect(emitToolkitCatalogRefresh).toHaveBeenCalled();
    // temp dir deleted via the existing runtime primitive (parent + basename)
    expect(runtimeBridge.deleteRuntimeEntry).toHaveBeenCalledWith(
      "/var/folders/tmp",
      "pupu-skillpack-abc",
    );
  });
});

describe("installStoreSkillPack — temp deletion is unconditional (S6d I4)", () => {
  it("deletes temp even when scanSkillDir fails after a successful download", async () => {
    api.unchain.downloadSkillRepo.mockResolvedValue({ ok: true, dir: TEMP_DIR });
    api.unchain.scanSkillDir.mockResolvedValue({ ok: false });

    const result = await installStoreSkillPack(PACK);

    expect(result).toEqual({ ok: false, code: "malformed" });
    expect(api.unchain.installSkillPack).not.toHaveBeenCalled();
    expect(runtimeBridge.deleteRuntimeEntry).toHaveBeenCalledWith(
      "/var/folders/tmp",
      "pupu-skillpack-abc",
    );
  });

  it("deletes temp even when installSkillPack throws", async () => {
    api.unchain.downloadSkillRepo.mockResolvedValue({ ok: true, dir: TEMP_DIR });
    api.unchain.scanSkillDir.mockResolvedValue(GOOD_SCAN);
    api.unchain.installSkillPack.mockRejectedValue(new Error("backend down"));

    const result = await installStoreSkillPack(PACK);

    expect(result).toEqual({ ok: false, code: "generic" });
    expect(runtimeBridge.deleteRuntimeEntry).toHaveBeenCalledWith(
      "/var/folders/tmp",
      "pupu-skillpack-abc",
    );
  });
});

describe("installStoreSkillPack — download failure surfaces the code", () => {
  it("returns the structured error code and never touches temp (main cleaned it)", async () => {
    api.unchain.downloadSkillRepo.mockResolvedValue({ ok: false, error: "integrity" });

    const result = await installStoreSkillPack(PACK);

    expect(result).toEqual({ ok: false, code: "integrity" });
    expect(api.unchain.scanSkillDir).not.toHaveBeenCalled();
    expect(runtimeBridge.deleteRuntimeEntry).not.toHaveBeenCalled();
  });

  it("coerces an unknown download error to network", async () => {
    api.unchain.downloadSkillRepo.mockResolvedValue({ ok: false, error: "weird" });
    const result = await installStoreSkillPack(PACK);
    expect(result).toEqual({ ok: false, code: "network" });
  });

  it("coerces a thrown facade error to network", async () => {
    api.unchain.downloadSkillRepo.mockRejectedValue(new Error("boom"));
    const result = await installStoreSkillPack(PACK);
    expect(result).toEqual({ ok: false, code: "network" });
  });
});

describe("removeSkillRepoTemp — guards", () => {
  it("no-ops on empty / non-skillpack paths (never rm an unrelated dir)", async () => {
    await removeSkillRepoTemp("");
    await removeSkillRepoTemp("/etc/passwd");
    await removeSkillRepoTemp("/tmp/some-other-dir");
    expect(runtimeBridge.deleteRuntimeEntry).not.toHaveBeenCalled();
  });

  it("splits a real temp dir into parent + basename", async () => {
    await removeSkillRepoTemp("/a/b/pupu-skillpack-xyz");
    expect(runtimeBridge.deleteRuntimeEntry).toHaveBeenCalledWith(
      "/a/b",
      "pupu-skillpack-xyz",
    );
  });
});

describe("getInstalledSkillPackIds", () => {
  it("collects skillpack.* toolkitIds from the catalog", async () => {
    api.unchain.listToolModalCatalog.mockResolvedValue({
      toolkits: [
        { toolkitId: "skillpack.superpowers-essentials", source: "skillpack" },
        { toolkitId: "mcp.dev.github-remote", source: "mcp" },
        { toolkitId: "files.toolkit", source: "builtin" },
      ],
    });
    const ids = await getInstalledSkillPackIds();
    expect(ids.has("skillpack.superpowers-essentials")).toBe(true);
    expect(ids.has("mcp.dev.github-remote")).toBe(false);
    expect(ids.size).toBe(1);
  });

  it("returns an empty set on catalog failure", async () => {
    api.unchain.listToolModalCatalog.mockRejectedValue(new Error("no catalog"));
    const ids = await getInstalledSkillPackIds();
    expect(ids.size).toBe(0);
  });
});

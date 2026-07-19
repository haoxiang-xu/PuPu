import {
  isSkillPackInstallable,
  loadStoreSkillPacks,
  toSkillPackPresentation,
} from "./skill_pack_presentation";

/* The real curated region is what ships — assert against it so a curation edit
   that drops the review record or empties the manifest is caught here. */
describe("skill_pack_presentation — curated region", () => {
  it("loads the superpowers-essentials pack as installable", () => {
    const packs = loadStoreSkillPacks();
    const sp = packs.find((p) => p.id === "skillpack.superpowers-essentials");
    expect(sp).toBeTruthy();
    expect(sp.installable).toBe(true);
    expect(sp.source.repo).toBe("obra/superpowers");
    expect(sp.manifest.length).toBe(5);
  });
});

describe("isSkillPackInstallable — architect ruling 1 (fail-closed)", () => {
  const base = {
    id: "skillpack.x",
    title: "X",
    source: { provider: "github", repo: "a/b", sha: "a".repeat(40) },
    manifest: [{ path: "skills/x/SKILL.md", sha256: "d".repeat(64) }],
    review: { recordId: "S5-x" },
  };

  it("is installable with review record + non-empty manifest", () => {
    expect(isSkillPackInstallable(base)).toBe(true);
  });

  it("is NOT installable with no review record", () => {
    expect(isSkillPackInstallable({ ...base, review: undefined })).toBe(false);
    expect(isSkillPackInstallable({ ...base, review: { recordId: "" } })).toBe(false);
  });

  it("is NOT installable with an empty manifest", () => {
    expect(isSkillPackInstallable({ ...base, manifest: [] })).toBe(false);
    expect(isSkillPackInstallable({ ...base, manifest: undefined })).toBe(false);
  });
});

describe("loadStoreSkillPacks — validation", () => {
  // loadStoreSkillPacks reads the real json; validate the shaping/marking via
  // isSkillPackInstallable + toSkillPackPresentation which take arbitrary packs.
  it("marks a no-review entry installable:false rather than dropping it", () => {
    const pres = toSkillPackPresentation({
      id: "skillpack.noreview",
      title: "No Review",
      source: { provider: "github", repo: "a/b", sha: "a".repeat(40) },
      manifest: [{ path: "skills/y/SKILL.md", sha256: "e".repeat(64) }],
    });
    expect(pres.installable).toBe(false);
  });
});

describe("toSkillPackPresentation", () => {
  const pack = {
    id: "skillpack.superpowers-essentials",
    title: "Superpowers Essentials",
    titleZh: "超能力精选",
    blurb: "Five methodology skills.",
    blurbZh: "五条方法论技能。",
    source: { provider: "github", repo: "obra/superpowers", sha: "a".repeat(40), license: "MIT" },
    manifest: [
      { path: "skills/brainstorming/SKILL.md", sha256: "a".repeat(64) },
      { path: "skills/systematic-debugging/SKILL.md", sha256: "b".repeat(64) },
    ],
    review: { recordId: "S5-superpowers" },
  };

  it("derives command names + count from the manifest paths", () => {
    const pres = toSkillPackPresentation(pack);
    expect(pres.commandCount).toBe(2);
    expect(pres.commands.map((c) => c.name)).toEqual([
      "/brainstorming",
      "/systematic-debugging",
    ]);
    expect(pres.repo).toBe("obra/superpowers");
    expect(pres.license).toBe("MIT");
  });

  it("uses English title/blurb by default", () => {
    const pres = toSkillPackPresentation(pack);
    expect(pres.name).toBe("Superpowers Essentials");
    expect(pres.blurb).toBe("Five methodology skills.");
  });

  it("uses zh title/blurb under a zh locale", () => {
    const pres = toSkillPackPresentation(pack, { locale: "zh-CN" });
    expect(pres.name).toBe("超能力精选");
    expect(pres.blurb).toBe("五条方法论技能。");
  });
});

import { fireEvent, render, screen } from "@testing-library/react";
import SkillPackDetailPage from "./skill_pack_detail_page";
import { toSkillPackPresentation } from "../utils/skill_pack_presentation";

jest.mock("../components/toolkit_icon", () => ({
  __esModule: true,
  ...jest.requireActual("../components/toolkit_icon"),
  ToolkitIconFrame: () => <span data-testid="icon" />,
}));

const PACK = {
  id: "skillpack.superpowers-essentials",
  title: "Superpowers Essentials",
  blurb: "Five methodology skills.",
  source: { provider: "github", repo: "obra/superpowers", sha: "a".repeat(40), license: "MIT" },
  manifest: [
    { path: "skills/brainstorming/SKILL.md", sha256: "a".repeat(64) },
    { path: "skills/systematic-debugging/SKILL.md", sha256: "b".repeat(64) },
  ],
  review: { recordId: "S5-superpowers", reviewedAt: "2026-07-18" },
};

const renderDetail = (props = {}) =>
  render(
    <SkillPackDetailPage
      presentation={toSkillPackPresentation(PACK)}
      pack={PACK}
      isDark={false}
      onInstall={() => {}}
      onBack={() => {}}
      {...props}
    />,
  );

describe("SkillPackDetailPage", () => {
  test("renders the manifest-derived command list", () => {
    renderDetail();
    expect(screen.getByText("/brainstorming")).toBeInTheDocument();
    expect(screen.getByText("/systematic-debugging")).toBeInTheDocument();
  });

  test("shows a GET pill when not installed and fires onInstall with the pack", () => {
    const onInstall = jest.fn();
    renderDetail({ onInstall, installed: false });
    fireEvent.click(screen.getByText("GET"));
    expect(onInstall).toHaveBeenCalledWith(PACK);
  });

  test("shows OPEN when installed", () => {
    renderDetail({ installed: true });
    expect(screen.getByText("OPEN")).toBeInTheDocument();
  });

  test("no install button when the pack is not installable", () => {
    const notInstallable = { ...PACK, review: undefined };
    render(
      <SkillPackDetailPage
        presentation={toSkillPackPresentation(notInstallable)}
        pack={notInstallable}
        isDark={false}
        onBack={() => {}}
      />,
    );
    expect(screen.queryByText("GET")).toBeNull();
    expect(screen.queryByText("OPEN")).toBeNull();
  });

  test("shows the source repo", () => {
    renderDetail();
    expect(screen.getAllByText("obra/superpowers").length).toBeGreaterThan(0);
  });
});

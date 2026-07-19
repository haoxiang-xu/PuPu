import { fireEvent, render, screen } from "@testing-library/react";
import SkillPackInstallPill from "./skill_pack_install_pill";

const noop = () => {};

describe("SkillPackInstallPill — three-state machine", () => {
  test("renders GET when installable and not installed", () => {
    render(<SkillPackInstallPill isDark={false} installable installed={false} onInstall={noop} />);
    expect(screen.getByText("GET")).toBeInTheDocument();
  });

  test("renders OPEN when installed", () => {
    render(<SkillPackInstallPill isDark={false} installable installed onOpenDetail={noop} />);
    expect(screen.getByText("OPEN")).toBeInTheDocument();
  });

  test("renders Installing… + spinner while installing", () => {
    const { container } = render(
      <SkillPackInstallPill isDark={false} installable installing onInstall={noop} />,
    );
    expect(screen.getByText("Installing…")).toBeInTheDocument();
    expect(container.querySelector(".mini-ui-arc-spinner-svg")).toBeTruthy();
  });

  test("renders NOTHING when not installable (architect ruling 1)", () => {
    const { container } = render(
      <SkillPackInstallPill isDark={false} installable={false} onInstall={noop} />,
    );
    expect(container.querySelector("button")).toBeNull();
  });

  test("clicking GET fires onInstall", () => {
    const onInstall = jest.fn();
    render(<SkillPackInstallPill isDark={false} installable onInstall={onInstall} />);
    fireEvent.click(screen.getByRole("button"));
    expect(onInstall).toHaveBeenCalledTimes(1);
  });

  test("clicking OPEN fires onOpenDetail, not onInstall", () => {
    const onInstall = jest.fn();
    const onOpenDetail = jest.fn();
    render(
      <SkillPackInstallPill
        isDark={false}
        installable
        installed
        onInstall={onInstall}
        onOpenDetail={onOpenDetail}
      />,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(onOpenDetail).toHaveBeenCalledTimes(1);
    expect(onInstall).not.toHaveBeenCalled();
  });

  test("clicking while installing is a no-op", () => {
    const onInstall = jest.fn();
    render(<SkillPackInstallPill isDark={false} installable installing onInstall={onInstall} />);
    fireEvent.click(screen.getByRole("button"));
    expect(onInstall).not.toHaveBeenCalled();
  });
});

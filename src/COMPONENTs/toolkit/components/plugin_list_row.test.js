import { fireEvent, render, screen } from "@testing-library/react";
import PluginListRow from "./plugin_list_row";

jest.mock("./store_app_icon", () => ({
  __esModule: true,
  default: ({ toolkitId, size }) => (
    <span data-testid="icon" data-toolkit={toolkitId} data-size={size} />
  ),
}));

describe("PluginListRow", () => {
  test("renders the name and, when given, the description", () => {
    render(<PluginListRow name="Plan" description="Plan before you build" />);

    expect(screen.getByText("Plan")).toBeInTheDocument();
    expect(screen.getByText("Plan before you build")).toBeInTheDocument();
  });

  test("renders a command chip when a command is given, and omits it otherwise", () => {
    const { rerender } = render(<PluginListRow name="Plan" command="/plan" />);
    expect(screen.getByText("/plan")).toBeInTheDocument();

    rerender(<PluginListRow name="Core" />);
    expect(screen.queryByText("/plan")).not.toBeInTheDocument();
  });

  test("passes the toolkit id through to the squircle app icon", () => {
    render(<PluginListRow name="GitHub" toolkitId="github" />);
    const icon = screen.getByTestId("icon");
    expect(icon).toHaveAttribute("data-toolkit", "github");
    expect(icon).toHaveAttribute("data-size", "44");
  });

  test("clicking the row calls onOpenDetail", () => {
    const onOpenDetail = jest.fn();
    render(<PluginListRow name="Plan" onOpenDetail={onOpenDetail} />);

    fireEvent.click(screen.getByText("Plan"));

    expect(onOpenDetail).toHaveBeenCalledTimes(1);
  });

  test("renders the right-slot children", () => {
    render(
      <PluginListRow name="Plan">
        <button>toggle</button>
      </PluginListRow>,
    );

    expect(screen.getByText("toggle")).toBeInTheDocument();
  });

  test("clicking inside the right slot does not also trigger onOpenDetail", () => {
    const onOpenDetail = jest.fn();
    render(
      <PluginListRow name="Plan" onOpenDetail={onOpenDetail}>
        <button>toggle</button>
      </PluginListRow>,
    );

    fireEvent.click(screen.getByText("toggle"));

    expect(onOpenDetail).not.toHaveBeenCalled();
  });

  /* `commandFirst` puts the command before the name; off by default so
     every caller keeps the name-first order. */
  describe("commandFirst", () => {
    test("defaults to name-first order", () => {
      const { container } = render(<PluginListRow name="Plan" command="/plan" />);

      const rnm = container.querySelector('[data-testid="icon"]').nextSibling
        .firstChild;
      expect(rnm.firstChild.textContent).toBe("Plan");
      expect(rnm.lastChild.textContent).toBe("/plan");
    });

    test("when true, renders the command chip before the name", () => {
      const { container } = render(
        <PluginListRow name="Plan" command="/plan" commandFirst />,
      );

      const rnm = container.querySelector('[data-testid="icon"]').nextSibling
        .firstChild;
      expect(rnm.firstChild.textContent).toBe("/plan");
      expect(rnm.lastChild.textContent).toBe("Plan");
    });

    test("with no command, order is irrelevant and only the name renders", () => {
      render(<PluginListRow name="Plan" commandFirst />);

      expect(screen.getByText("Plan")).toBeInTheDocument();
    });
  });
});

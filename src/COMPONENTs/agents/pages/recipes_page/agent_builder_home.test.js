import { fireEvent, render, screen, within } from "@testing-library/react";
import AgentBuilderHome from "./agent_builder_home";
import { TOP_BAR_HEIGHT } from "../../../../BUILTIN_COMPONENTs/electron/title_bar";

/* The Agent Builder home (#484): the two ways to make something, then the
   library as App Store rows; archived items stay off it, and a row only
   opens. */

const items = [
  { id: "a1", name: "Planner", kind: "agent", archived: false, description: "Plans the week" },
  { id: "w1", name: "Triage", kind: "workflow", archived: false },
  { id: "old", name: "Retired", kind: "agent", archived: true },
];

test("lists Agents and Workflows apart, leaves archived items off, and opens a card by id", () => {
  const onOpen = jest.fn();
  render(<AgentBuilderHome items={items} onOpen={onOpen} onCreate={jest.fn()} />);
  const agents = screen.getByTestId("agent-builder-home-agents");
  const workflows = screen.getByTestId("agent-builder-home-workflows");
  expect(within(agents).getByText("Planner")).toBeInTheDocument();
  expect(within(workflows).getByText("Triage")).toBeInTheDocument();
  expect(within(agents).queryByText("Triage")).toBeNull();
  expect(screen.queryByText("Retired")).toBeNull();
  fireEvent.click(screen.getByTestId("agent-builder-home-card-w1"));
  expect(onOpen).toHaveBeenCalledWith("w1");
});

test("the create tiles ask for an Agent or a Workflow, and are hidden when nothing can be made", () => {
  const onCreate = jest.fn();
  const { rerender } = render(<AgentBuilderHome items={[]} onOpen={jest.fn()} onCreate={onCreate} />);
  fireEvent.click(screen.getByTestId("agent-builder-home-new-agent"));
  fireEvent.click(screen.getByTestId("agent-builder-home-new-workflow"));
  expect(onCreate.mock.calls).toEqual([["agent"], ["workflow"]]);
  rerender(<AgentBuilderHome items={[]} canCreate={false} onOpen={jest.fn()} onCreate={onCreate} />);
  expect(screen.queryByTestId("agent-builder-home-new-agent")).toBeNull();
});

test("leaves the title bar uncovered, so the window can still be dragged from it", () => {
  render(<AgentBuilderHome items={[]} onOpen={jest.fn()} onCreate={jest.fn()} />);
  expect(screen.getByTestId("agent-builder-home")).toHaveStyle({ top: `${TOP_BAR_HEIGHT}px` });
});

test("draws every Agent and Workflow as a flat squircle app icon, on a page of its own", () => {
  render(<AgentBuilderHome items={items} onOpen={jest.fn()} onCreate={jest.fn()} />);
  const home = screen.getByTestId("agent-builder-home");
  /* A page, not the canvas: its own background covers the dot grid. */
  expect(home).toHaveStyle({ background: "var(--pupu-background)" });
  const agentIcon = within(screen.getByTestId("agent-builder-home-card-a1")).getByTestId("app-icon");
  const workflowIcon = within(screen.getByTestId("agent-builder-home-card-w1")).getByTestId("app-icon");
  expect(agentIcon).toHaveAttribute("data-shape", "squircle");
  expect(workflowIcon).toHaveAttribute("data-shape", "squircle");
  ["agent-builder-home-new-agent", "agent-builder-home-new-workflow"].forEach((id) =>
    expect(within(screen.getByTestId(id)).getByTestId("app-icon")).toHaveAttribute("data-shape", "squircle"),
  );
});

test("a row shows the item's own description and nothing in its place when there is none", () => {
  render(<AgentBuilderHome items={items} onOpen={jest.fn()} onCreate={jest.fn()} />);
  expect(within(screen.getByTestId("agent-builder-home-card-a1")).getByText("Plans the week")).toBeInTheDocument();
  expect(screen.getByTestId("agent-builder-home-card-w1").textContent).toBe("Triage");
});

test("the Create capsule creates once, not once for itself and again for its card", () => {
  const onCreate = jest.fn();
  render(<AgentBuilderHome items={[]} onOpen={jest.fn()} onCreate={onCreate} />);
  fireEvent.click(within(screen.getByTestId("agent-builder-home-new-workflow")).getByText("Create"));
  expect(onCreate.mock.calls).toEqual([["workflow"]]);
});

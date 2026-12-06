import { render, screen } from "@testing-library/react";
import MessageBlocks, { ProgressBar, TaskChecklist, normalizeBlocks } from "./message_blocks";

describe("message blocks (#556 BC-010)", () => {
  test("normalizeBlocks keeps known, well-formed blocks and drops the rest", () => {
    expect(
      normalizeBlocks([
        { type: "progress", done: 12, total: 8, label: "Tests" },
        { type: "progress", done: 1, total: 0 },
        { type: "checklist", title: "Plan", items: [{ text: "a", state: "done" }, { text: "b", state: "weird" }, { state: "done" }] },
        { type: "checklist", items: [] },
        { type: "chart" },
        null,
      ]),
    ).toEqual([
      { type: "progress", done: 8, total: 8, label: "Tests" },
      { type: "checklist", title: "Plan", items: [{ text: "a", state: "done" }, { text: "b", state: "todo" }] },
    ]);
    expect(normalizeBlocks(null)).toEqual([]);
    expect(normalizeBlocks({ type: "progress", done: 1, total: 1 })).toEqual([]);
  });

  test("a progress bar shows its label, count and share", () => {
    render(<ProgressBar label="Tests" done={3} total={8} />);
    expect(screen.getByText("Tests")).toBeTruthy();
    expect(screen.getByText("3 / 8")).toBeTruthy();
    const bar = screen.getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("3");
    expect(bar.getAttribute("aria-valuemax")).toBe("8");
    expect(screen.getByTestId("message-block-progress-fill").style.width).toBe("37.5%");
  });

  test("a checklist shows each task's state and counts done of those not skipped", () => {
    render(
      <TaskChecklist
        title="Plan"
        items={[
          { text: "Read", state: "done" },
          { text: "Fix", state: "doing" },
          { text: "Docs", state: "skipped" },
          { text: "Test", state: "todo" },
          { text: "Ship", state: "failed" },
        ]}
      />,
    );
    expect(screen.getByText("1 / 4")).toBeTruthy();
    expect(screen.getAllByTestId("message-block-check").map((el) => el.dataset.state)).toEqual([
      "done",
      "doing",
      "skipped",
      "todo",
      "failed",
    ]);
  });

  test("MessageBlocks draws nothing without a known block", () => {
    const { container } = render(<MessageBlocks blocks={[{ type: "chart" }]} />);
    expect(container.innerHTML).toBe("");
    render(<MessageBlocks blocks={[{ type: "progress", done: 1, total: 2 }, { type: "checklist", items: [{ text: "x", state: "todo" }] }]} />);
    expect(screen.getByTestId("message-block-progress")).toBeTruthy();
    expect(screen.getByTestId("message-block-checklist")).toBeTruthy();
  });
});

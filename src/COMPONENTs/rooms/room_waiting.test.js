import { act, fireEvent, render, screen } from "@testing-library/react";
import { WaitingCard, waitOf } from "./room_waiting";

/* An agent that stopped in its own app (#644, BC-03), and the owner's jump
   to its window (BC-02): the script is shown before it first runs. */

const item = (over = {}) => ({
  type: "message",
  key: "m-7",
  seq: 7,
  kind: "waiting",
  text: "Bash needs your approval: run the tests",
  mentionNames: [],
  quietNames: [],
  senderName: "Claude",
  sender: { member_id: "mem_c", agent_id: "agt_c", kind: "agent" },
  blocks: [{ type: "wait", about: "permission", state: "waiting", tool: "Bash" }],
  ...over,
});

const FOCUS = {
  host: "iterm2",
  label: "iTerm2 pane w0t1p0",
  script: "#!/bin/sh\nexit 0\n",
  sha256: "a".repeat(64),
  approved: false,
  registered_at: 1,
  last_run: null,
};

const fakeClient = ({ focus = FOCUS, run = { result: "focused", exit_code: 0 } } = {}) => {
  let current = focus;
  return {
    getAgentFocus: jest.fn(async () => ({ focus: current })),
    runAgentFocus: jest.fn(async (agentId, sha256, options) => {
      if (!current.approved && !options?.approve) {
        const error = new Error("needs approval");
        error.code = "focus_needs_approval";
        throw error;
      }
      current = { ...current, approved: true };
      return { run, focus: current };
    }),
  };
};

describe("waitOf", () => {
  test("reads the wait block of a waiting message only", () => {
    expect(waitOf(item())).toEqual({ about: "permission", answered: false, tool: "Bash" });
    expect(waitOf(item({ blocks: [{ type: "wait", about: "plan", state: "answered" }] }))).toEqual({ about: "plan", answered: true, tool: null });
    expect(waitOf(item({ kind: "message" }))).toBeNull();
    expect(waitOf(item({ blocks: null }))).toBeNull();
    // An about this build does not know reads as input.
    expect(waitOf(item({ blocks: [{ type: "wait", about: "future", state: "waiting" }] })).about).toBe("input");
  });
});

describe("WaitingCard (#644)", () => {
  test("a first jump shows the script; approving runs exactly that hash", async () => {
    const client = fakeClient();
    render(<WaitingCard item={item()} client={client} />);
    const card = screen.getByTestId("room-waiting-card");
    expect(card.getAttribute("data-state")).toBe("waiting");
    expect(card.textContent).toContain("Bash needs your approval: run the tests");
    await act(async () => {
      fireEvent.click(screen.getByText("Jump to its window"));
    });
    expect(client.getAgentFocus).toHaveBeenCalledWith("agt_c");
    // Not approved yet: nothing ran, the script is on screen.
    expect(client.runAgentFocus).not.toHaveBeenCalled();
    expect(screen.getByTestId("room-focus-script").textContent).toBe(FOCUS.script);
    await act(async () => {
      fireEvent.click(screen.getByText("Trust and jump"));
    });
    expect(client.runAgentFocus).toHaveBeenCalledWith("agt_c", FOCUS.sha256, { approve: true });
  });

  test("an approved script runs at once; a partial jump says so", async () => {
    const client = fakeClient({ focus: { ...FOCUS, approved: true }, run: { result: "app", exit_code: 3 } });
    render(<WaitingCard item={item()} client={client} />);
    await act(async () => {
      fireEvent.click(screen.getByText("Jump to its window"));
    });
    expect(client.runAgentFocus).toHaveBeenCalledWith("agt_c", FOCUS.sha256, undefined);
    expect(screen.queryByTestId("room-focus-script")).toBeNull();
    expect(screen.getByTestId("room-waiting-note").textContent).toBe("Only the app came to the front, not the exact window");
  });

  test("no registered script: a note, nothing runs", async () => {
    const client = fakeClient({ focus: null });
    render(<WaitingCard item={item()} client={client} />);
    await act(async () => {
      fireEvent.click(screen.getByText("Jump to its window"));
    });
    expect(client.runAgentFocus).not.toHaveBeenCalled();
    expect(screen.getByTestId("room-waiting-note").textContent).toBe("This agent has not registered a way to jump to its window yet");
  });

  test("an answered card offers no jump", () => {
    render(<WaitingCard item={item({ blocks: [{ type: "wait", about: "question", state: "answered" }] })} client={fakeClient()} />);
    expect(screen.getByTestId("room-waiting-card").getAttribute("data-state")).toBe("answered");
    expect(screen.queryByText("Jump to its window")).toBeNull();
    expect(screen.getByText("Answered")).toBeTruthy();
  });
});

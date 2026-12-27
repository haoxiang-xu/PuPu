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

/* #655 (A): a run PuPu started hands back what it could not do; the
   owner reopens the agent's own session from the card. */
describe("WaitingCard: a session card (#655)", () => {
  const sessionItem = (over = {}) =>
    item({
      text: "Push 82d7f21 to PR17 and post the CI result",
      blocks: [{ type: "wait", about: "session", state: "waiting" }],
      ...over,
    });
  const reopenClient = (answer) => ({
    ...fakeClient({ focus: { ...FOCUS, approved: true } }),
    reopenAgentSession: jest.fn(async () => {
      if (answer instanceof Error) throw answer;
      return { run: { result: answer, at: 1 }, agent_id: "agt_c" };
    }),
  });

  test("waitOf reads about session", () => {
    expect(waitOf(sessionItem())).toEqual({ about: "session", answered: false, tool: null });
  });

  test("the button reopens that card's session; it never runs the focus script", async () => {
    const client = reopenClient("opened");
    render(<WaitingCard item={sessionItem()} roomId="room_1" client={client} />);
    expect(screen.getByTestId("room-waiting-card").textContent).toContain("needs its own session to finish");
    expect(screen.queryByText("Jump to its window")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByText("Continue in its session"));
    });
    expect(client.reopenAgentSession).toHaveBeenCalledWith("room_1", 7);
    expect(client.runAgentFocus).not.toHaveBeenCalled();
    expect(screen.getByTestId("room-waiting-note").textContent).toBe("Opened its session in Terminal");
  });

  test("a session that is open already is brought forward with the jump", async () => {
    const client = reopenClient("running");
    render(<WaitingCard item={sessionItem()} roomId="room_1" client={client} />);
    await act(async () => {
      fireEvent.click(screen.getByText("Continue in its session"));
    });
    expect(client.getAgentFocus).toHaveBeenCalledWith("agt_c");
    expect(client.runAgentFocus).toHaveBeenCalledWith("agt_c", FOCUS.sha256, undefined);
  });

  test("refusals say why", async () => {
    const noRecipe = Object.assign(new Error("no recipe"), { code: "no_wake_recipe" });
    const client = reopenClient(noRecipe);
    render(<WaitingCard item={sessionItem()} roomId="room_1" client={client} />);
    await act(async () => {
      fireEvent.click(screen.getByText("Continue in its session"));
    });
    expect(screen.getByTestId("room-waiting-note").textContent).toBe("This agent hasn't told PuPu how to reach its session");
  });

  test("no room to reopen in, or an answered card: no button", () => {
    const { rerender } = render(<WaitingCard item={sessionItem()} client={reopenClient("opened")} />);
    expect(screen.queryByText("Continue in its session")).toBeNull();
    rerender(
      <WaitingCard
        item={sessionItem({ blocks: [{ type: "wait", about: "session", state: "answered" }] })}
        roomId="room_1"
        client={reopenClient("opened")}
      />,
    );
    expect(screen.queryByText("Continue in its session")).toBeNull();
  });
});

/* #655 / #484: a Codex agent's session card opens its conversation in the
   Codex app; it never offers the Terminal reopen that only Claude Code has. */
describe("WaitingCard: a Codex agent's session card (#655)", () => {
  const original = window.osInfo;
  afterEach(() => {
    window.osInfo = original;
  });
  const codexItem = (over = {}) =>
    item({
      text: "Push 82d7f21 to PR17 and post the CI result",
      senderName: "OpenBox CO",
      sender: { member_id: "mem_x", agent_id: "agt_x", kind: "agent", platform: "codex" },
      blocks: [{ type: "wait", about: "session", state: "waiting" }],
      ...over,
    });
  const client = (answer) => ({
    ...fakeClient({ focus: { ...FOCUS, approved: true } }),
    reopenAgentSession: jest.fn(async () => ({ run: { result: answer, at: 1 }, agent_id: "agt_x" })),
  });

  test("on macOS the button opens its conversation in Codex", async () => {
    window.osInfo = { platform: "darwin" };
    const c = client("opened_app");
    render(<WaitingCard item={codexItem()} roomId="room_1" client={c} />);
    expect(screen.queryByText("Continue in its session")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByText("Open in Codex"));
    });
    expect(c.reopenAgentSession).toHaveBeenCalledWith("room_1", 7);
    expect(c.runAgentFocus).not.toHaveBeenCalled();
    expect(screen.getByTestId("room-waiting-note").textContent).toBe("Opened its conversation in Codex. Ask it to continue there");
  });

  test("without the app, or refused, the note says to open it in Codex, never 'Claude Code only'", async () => {
    window.osInfo = { platform: "darwin" };
    for (const [answer, text] of [
      ["no_app", "Couldn't find the Codex app. Open its conversation in Codex to continue"],
      ["unsupported", "Open its conversation in Codex to continue"],
    ]) {
      const { unmount } = render(<WaitingCard item={codexItem()} roomId="room_1" client={client(answer)} />);
      await act(async () => {
        fireEvent.click(screen.getByText("Open in Codex"));
      });
      expect(screen.getByTestId("room-waiting-note").textContent).toBe(text);
      expect(screen.getByTestId("room-waiting-card").textContent).not.toContain("Claude Code");
      unmount();
    }
  });

  test("outside macOS there is no button, only the sentence", () => {
    for (const platform of ["win32", "linux"]) {
      window.osInfo = { platform };
      const c = client("opened_app");
      const { unmount } = render(<WaitingCard item={codexItem()} roomId="room_1" client={c} />);
      expect(screen.queryByText("Open in Codex")).toBeNull();
      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.getByTestId("room-waiting-codex").textContent).toBe("Open its conversation in Codex to continue");
      unmount();
    }
  });

  test("a Claude Code card on the same host keeps its Terminal reopen", () => {
    window.osInfo = { platform: "win32" };
    render(
      <WaitingCard
        item={codexItem({ sender: { member_id: "mem_c", agent_id: "agt_c", kind: "agent", platform: "claude-code" } })}
        roomId="room_1"
        client={client("opened")}
      />,
    );
    expect(screen.getByText("Continue in its session")).toBeTruthy();
    expect(screen.queryByTestId("room-waiting-codex")).toBeNull();
  });

  test("an answered Codex card shows neither", () => {
    window.osInfo = { platform: "linux" };
    render(<WaitingCard item={codexItem({ blocks: [{ type: "wait", about: "session", state: "answered" }] })} roomId="room_1" client={client("opened_app")} />);
    expect(screen.queryByTestId("room-waiting-codex")).toBeNull();
    expect(screen.queryByText("Open in Codex")).toBeNull();
  });
});

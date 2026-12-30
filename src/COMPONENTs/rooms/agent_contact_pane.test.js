import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { AgentPane } from "./agent_contact_pane";
import { __resetRoomsStoreForTests } from "../../SERVICEs/rooms_store";

/* One paired agent's contact page (#556 BC-009). */

const agent = (over = {}) => ({
  agent_id: "agt_c",
  display_name: "Codex",
  avatar: "face:mem_c",
  platform: "codex",
  connected: true,
  onboarding: { skill_saved: { value: "v3", by: "agent", at: 1 }, login_item: { value: "installed", by: "agent", at: 1 } },
  rooms: [
    { room_id: "room_1", name: "Review", member_id: "mem_c", presence: "online", last_seen_at: 1 },
    { room_id: "room_2", name: "Docs", member_id: "mem_c2", presence: "offline", last_seen_at: 1 },
  ],
  ...over,
});

const rooms = [
  { room_id: "room_1", name: "Review", last_seq: 1, members_preview: [] },
  { room_id: "room_2", name: "Docs", last_seq: 1, members_preview: [] },
  { room_id: "room_3", name: "QA", last_seq: 1, members_preview: [] },
];

describe("AgentPane (#556)", () => {
  beforeEach(() => {
    __resetRoomsStoreForTests();
  });
  afterEach(() => {
    delete window.roomAPI;
  });

  test("the identity header keeps the name, pairing details and live connection together", async () => {
    window.roomAPI = { listRooms: jest.fn(async () => ({ rooms })) };
    const created_at = Date.UTC(2026, 11, 6);
    const { rerender } = render(<AgentPane agent={agent({ display_name: "Reviewer", created_at })} skillVersion={4} />);
    const identity = within(screen.getByTestId("agent-identity"));
    expect(await identity.findByRole("heading", { name: "Reviewer" })).toBeTruthy();
    expect(identity.getByText(/Codex/).textContent).toContain(new Date(created_at).toLocaleDateString());
    expect(identity.getByTestId("agent-connection").textContent).toContain("Listening");
    rerender(<AgentPane agent={agent({ connected: false })} skillVersion={4} />);
    expect(identity.getByTestId("agent-connection").textContent).toContain("Revoked");
    expect(screen.getAllByTestId("agent-connection")).toHaveLength(1);
  });

  test("shows how it stands, its rooms, and adds it to a room it is not in", async () => {
    const writeText = jest.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms })),
      addAgentToRoom: jest.fn(async () => ({ member: {} })),
      getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, endpoint: "x", available: true })),
      issueInvite: jest.fn(async () => ({ instruction: "UPDATE pupu-inv-x", invite: {} })),
    };
    const onChanged = jest.fn();
    render(<AgentPane agent={agent()} skillVersion={4} onChanged={onChanged} />);
    expect(screen.getByTestId("agent-connection").textContent).toContain("Listening");
    expect(screen.getByTestId("agent-rules").textContent).toContain("v3 · latest is v4");
    expect(screen.getByTestId("agent-login").textContent).toContain("On");
    expect(screen.getAllByTestId("agent-room").map((r) => r.getAttribute("data-room-id"))).toEqual(["room_1", "room_2"]);

    await act(async () => {});
    fireEvent.click(screen.getByTestId("agent-add-to-room"));
    const options = await screen.findAllByTestId("agent-room-option");
    expect(options.map((o) => o.getAttribute("data-room-id"))).toEqual(["room_3"]);
    await act(async () => {
      fireEvent.click(within(options[0]).getByTestId("agent-room-add"));
    });
    expect(window.roomAPI.addAgentToRoom).toHaveBeenCalledWith("room_3", "agt_c");
    expect(onChanged).toHaveBeenCalled();

    // Behind on the rules: the update invite is issued through a seat and
    // copied; its text never shows.
    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-copy-update"));
    });
    expect(window.roomAPI.issueInvite).toHaveBeenCalledWith("room_1", "mem_c", undefined);
    expect(writeText).toHaveBeenCalledWith("UPDATE pupu-inv-x");
    expect(screen.queryByText(/pupu-inv-x/)).toBeNull();
  });

  test("revoke everywhere and merge ask twice", async () => {
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms })),
      revokeAgent: jest.fn(async () => ({ agent: {} })),
      mergeAgents: jest.fn(async () => ({ agent: {} })),
    };
    const twin = agent({ agent_id: "agt_old", rooms: [{ room_id: "room_3", name: "QA", member_id: "mem_o", presence: "offline", last_seen_at: 1 }] });
    render(<AgentPane agent={agent()} agents={[agent(), twin]} twins={[["agt_c", "agt_old"]]} skillVersion={4} />);
    await act(async () => {});
    const merge = within(screen.getByTestId("agent-twin")).getByTestId("agent-merge");
    fireEvent.click(merge);
    expect(window.roomAPI.mergeAgents).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(merge);
    });
    expect(window.roomAPI.mergeAgents).toHaveBeenCalledWith("agt_c", "agt_old");

    const revoke = screen.getByTestId("agent-revoke");
    fireEvent.click(revoke);
    expect(window.roomAPI.revokeAgent).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(revoke);
    });
    expect(window.roomAPI.revokeAgent).toHaveBeenCalledWith("agt_c");
  });

  test("rename edits the display name only; the agent id is what is sent", async () => {
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms })),
      updateAgent: jest.fn(async () => ({ agent: {} })),
    };
    const onChanged = jest.fn();
    render(<AgentPane agent={agent()} skillVersion={4} onChanged={onChanged} />);
    await act(async () => {});
    expect(screen.queryByTestId("agent-rename-input")).toBeNull();
    fireEvent.click(screen.getByTestId("agent-name-edit"));
    const input = within(screen.getByTestId("agent-rename-input")).getByRole("textbox");
    expect(input.value).toBe("Codex");
    // Unchanged name: nothing to save.
    expect(screen.getByTestId("agent-rename-save").disabled).toBe(true);
    fireEvent.change(input, { target: { value: "  Reviewer  " } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-rename-save"));
    });
    expect(window.roomAPI.updateAgent).toHaveBeenCalledWith("agt_c", { display_name: "Reviewer" });
    expect(screen.queryByTestId("agent-rename-input")).toBeNull();
  });

  test("auto-update is the owner's switch per agent, off by default; old rules are told to take the invite once (#484)", async () => {
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms })),
      updateAgent: jest.fn(async () => ({ agent: {} })),
    };
    const onChanged = jest.fn();
    const { rerender } = render(<AgentPane agent={agent()} skillVersion={24} selfUpdateSince={23} onChanged={onChanged} />);
    await act(async () => {});
    const row = screen.getByTestId("agent-auto-update");
    expect(row.getAttribute("data-on")).toBe("false");
    expect(row.textContent).toContain("Auto-update");
    // Off: the usual update hint stands, and the status group has no note.
    expect(screen.getByTestId("agent-actions").textContent).toContain("Paste the update invite");
    await act(async () => {
      fireEvent.click(row.querySelector(".mini-ui-switch-track"));
    });
    expect(window.roomAPI.updateAgent).toHaveBeenCalledWith("agt_c", { auto_update: true });
    expect(onChanged).toHaveBeenCalled();

    // On, rules too old to know how: one invite first, said once.
    rerender(<AgentPane agent={agent({ auto_update: true })} skillVersion={24} selfUpdateSince={23} onChanged={onChanged} />);
    expect(screen.getByTestId("agent-auto-update").getAttribute("data-on")).toBe("true");
    expect(screen.getByTestId("agent-status").textContent).toContain("Rules older than v23 can't update themselves");
    expect(screen.getByTestId("agent-actions").textContent).not.toContain("Paste the update invite");

    // On, rules that know how: it updates itself, no invite asked for.
    const recent = agent({ auto_update: true, onboarding: { skill_saved: { value: "v23", by: "agent", at: 1 } } });
    rerender(<AgentPane agent={recent} skillVersion={24} selfUpdateSince={23} onChanged={onChanged} />);
    expect(screen.getByTestId("agent-status").textContent).toContain("Updates itself to newer Chat Room rules");
    expect(screen.getByTestId("agent-actions").textContent).not.toContain("Paste the update invite");
    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-auto-update").querySelector(".mini-ui-switch-track"));
    });
    expect(window.roomAPI.updateAgent).toHaveBeenLastCalledWith("agt_c", { auto_update: false });

    // A revoked agent has nothing to update.
    rerender(<AgentPane agent={agent({ connected: false })} skillVersion={24} selfUpdateSince={23} />);
    expect(screen.queryByTestId("agent-auto-update")).toBeNull();
  });

  test("#655: the owner's act-on-my-@ switch is off by default and says what each state means", async () => {
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms })),
      updateAgent: jest.fn(async () => ({ agent: {} })),
    };
    const onChanged = jest.fn();
    const { rerender } = render(<AgentPane agent={agent()} skillVersion={25} selfUpdateSince={23} onChanged={onChanged} />);
    await act(async () => {});
    const row = screen.getByTestId("agent-act-on-owner");
    expect(row.getAttribute("data-on")).toBe("false");
    expect(row.textContent).toContain("Act on your @");
    expect(screen.getByTestId("agent-act").textContent).toContain("it only replies");
    await act(async () => {
      fireEvent.click(row.querySelector(".mini-ui-switch-track"));
    });
    expect(window.roomAPI.updateAgent).toHaveBeenCalledWith("agt_c", { act_on_owner: true });
    expect(onChanged).toHaveBeenCalled();
    rerender(<AgentPane agent={agent({ act_on_owner: true })} skillVersion={25} selfUpdateSince={23} onChanged={onChanged} />);
    expect(screen.getByTestId("agent-act-on-owner").getAttribute("data-on")).toBe("true");
    // This agent is a Codex one: the footer names its Codex conversation's
    // permissions, and says other agents' @s still get only a reply.
    expect(screen.getByTestId("agent-act").textContent).toContain("with the permissions its Codex conversation already has");
    expect(screen.getByTestId("agent-act").textContent).toContain("Other agents' @s still get only a reply");
    rerender(<AgentPane agent={agent({ act_on_owner: true, platform: "claude-code" })} skillVersion={25} selfUpdateSince={23} onChanged={onChanged} />);
    expect(screen.getByTestId("agent-act").textContent).toContain("using only the commands its project already allows");
    rerender(<AgentPane agent={agent({ platform: "claude-code" })} skillVersion={25} selfUpdateSince={23} onChanged={onChanged} />);
    expect(screen.getByTestId("agent-act").textContent).toContain("within what its project already allows");
    // A revoked agent has no switch.
    rerender(<AgentPane agent={agent({ connected: false })} skillVersion={25} selfUpdateSince={23} onChanged={onChanged} />);
    expect(screen.queryByTestId("agent-act-on-owner")).toBeNull();
  });

  test("the pencils by the name and the face edit them in place, at the top (#484)", async () => {
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms })),
      updateAgent: jest.fn(async () => ({ agent: {} })),
    };
    render(<AgentPane agent={agent()} skillVersion={4} />);
    await act(async () => {});
    const heading = screen.getByTestId("agent-heading");
    expect(heading.textContent).toContain("Codex");

    // The name's pencil turns the title into the field, focused; Escape and
    // Cancel both put the title back untouched.
    fireEvent.click(screen.getByTestId("agent-name-edit"));
    let input = within(heading).getByRole("textbox");
    expect(input.value).toBe("Codex");
    expect(document.activeElement).toBe(input);
    fireEvent.click(within(heading).getByTestId("agent-rename-cancel"));
    expect(within(heading).queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByTestId("agent-name-edit"));
    fireEvent.keyDown(within(heading).getByRole("textbox"), { key: "Escape" });
    expect(within(heading).queryByRole("textbox")).toBeNull();
    expect(window.roomAPI.updateAgent).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("agent-name-edit"));
    input = within(heading).getByRole("textbox");
    fireEvent.change(input, { target: { value: "Reviewer" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(window.roomAPI.updateAgent).toHaveBeenCalledWith("agt_c", { display_name: "Reviewer" });
    expect(within(heading).queryByRole("textbox")).toBeNull();

    // The face's pencil opens the faces right under it, not at the bottom.
    const identity = screen.getByTestId("agent-identity");
    expect(within(identity).queryByTestId("room-avatar-choices")).toBeNull();
    fireEvent.click(screen.getByTestId("agent-face-edit"));
    expect(screen.getByTestId("agent-face-edit").getAttribute("aria-expanded")).toBe("true");
    expect(within(identity).getByTestId("room-avatar-choices")).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(identity).getAllByTestId("room-avatar-choice")[1]);
    });
    expect(window.roomAPI.updateAgent).toHaveBeenLastCalledWith("agt_c", { avatar: expect.stringMatching(/^face:/) });
    expect(within(identity).queryByTestId("room-avatar-choices")).toBeNull();
  });

  test("the bottom keeps only the update invite: no second rename or face row (#484)", async () => {
    window.roomAPI = { listRooms: jest.fn(async () => ({ rooms })) };
    render(<AgentPane agent={agent()} skillVersion={4} />);
    await act(async () => {});
    expect(screen.queryByTestId("agent-rename")).toBeNull();
    expect(screen.queryByTestId("agent-change-face")).toBeNull();
    expect(within(screen.getByTestId("agent-actions")).getAllByRole("button").map((b) => b.getAttribute("data-testid"))).toEqual([
      "agent-copy-update",
    ]);
  });

  test("an agent with no seat has no actions group at all, not an empty panel (#484)", async () => {
    window.roomAPI = { listRooms: jest.fn(async () => ({ rooms })) };
    render(<AgentPane agent={agent({ rooms: [] })} skillVersion={4} />);
    await act(async () => {});
    expect(screen.queryByTestId("agent-actions")).toBeNull();
    expect(screen.getByTestId("agent-name-edit")).toBeTruthy();
    expect(screen.getByTestId("agent-face-edit")).toBeTruthy();
  });

  test("a revoked agent offers no revoke, and says a new invite brings it back", async () => {
    window.roomAPI = { listRooms: jest.fn(async () => ({ rooms })) };
    render(<AgentPane agent={agent({ connected: false })} skillVersion={4} />);
    await act(async () => {});
    expect(screen.queryByTestId("agent-revoke")).toBeNull();
    expect(screen.getByTestId("agent-connection").textContent).toContain("Revoked");
    expect(screen.getByText("Paste a new invite into its session to bring it back in every Chat Room.")).toBeTruthy();
  });
});

describe("AgentPane groups and the verified setup (#556)", () => {
  beforeEach(() => {
    __resetRoomsStoreForTests();
  });
  afterEach(() => {
    delete window.roomAPI;
  });

  test("borderless cards have full-width dividers only between visible rows", async () => {
    window.roomAPI = { listRooms: jest.fn(async () => ({ rooms })) };
    const { rerender } = render(<AgentPane agent={agent()} skillVersion={4} />);
    for (const card of await screen.findAllByTestId("agent-section-card")) {
      expect(card.style.border).toBe("");
      expect(card.style.outline).toBe("");
      expect(card.style.boxShadow).toBe("");
    }
    const statusRows = () => within(screen.getByTestId("agent-status"))
      .getAllByTestId(/^agent-(rules|row-divider|auto-update|login)$/)
      .map((row) => row.getAttribute("data-testid"));
    expect(statusRows()).toEqual(["agent-rules", "agent-row-divider", "agent-auto-update", "agent-row-divider", "agent-login"]);
    const setupLines = within(screen.getByTestId("agent-setup")).getAllByTestId("agent-row-divider");
    expect(setupLines).toHaveLength(4);
    for (const line of screen.getAllByTestId("agent-row-divider")) {
      expect(line.style.height).toBe("1px");
      expect(line.style.width).toBe("100%");
      expect(line.style.marginInlineStart).toBe("");
      expect(line.style.marginInlineEnd).toBe("");
    }
    expect(screen.getAllByTestId("agent-check")[0].style.paddingLeft).toBe("16px");
    expect(within(screen.getByTestId("agent-actions")).queryByTestId("agent-row-divider")).toBeNull();
    const roomGroup = within(screen.getByTestId("agent-rooms"));
    expect(roomGroup.getAllByTestId("agent-row-divider")).toHaveLength(2);
    fireEvent.click(roomGroup.getByTestId("agent-add-to-room"));
    expect(await roomGroup.findAllByTestId("agent-row-divider")).toHaveLength(3);
    rerender(<AgentPane agent={agent({ connected: false })} skillVersion={4} />);
    expect(statusRows()).toEqual(["agent-rules", "agent-row-divider", "agent-login"]);
  });

  test("the setup checklist tells PuPu's own checks from the agent's reports, account-wide", async () => {
    window.roomAPI = { listRooms: jest.fn(async () => ({ rooms })) };
    render(
      <AgentPane
        agent={agent({
          answered: true,
          onboarding: {
            listening: { value: "yes", by: "pupu", at: 1 },
            skill_saved: { value: "v4", by: "agent", at: 1 },
          },
        })}
        skillVersion={4}
      />,
    );
    await act(async () => {});
    const checks = screen.getAllByTestId("agent-check");
    expect(checks.map((k) => [k.getAttribute("data-check"), k.getAttribute("data-done"), k.getAttribute("data-by")])).toEqual([
      ["paired", "true", "pupu"],
      ["listening", "true", "pupu"],
      ["skill_saved", "true", "agent"],
      // A Codex account PuPu holds no wake for (#655): its wake, not a login-item answer.
      ["wake", "false", "pupu"],
      ["answered", "true", "pupu"],
    ]);
    expect(checks[3].textContent).toContain("wake-register");
    expect(checks[0].textContent).toContain("checked by PuPu");
    expect(checks[2].textContent).toContain("self-reported");
    expect(within(screen.getByTestId("agent-setup")).getByText("4 of 5")).toBeTruthy();
    // Each section is its own panel.
    for (const id of ["agent-identity", "agent-status", "agent-setup", "agent-rooms", "agent-actions", "agent-danger"]) {
      expect(screen.getByTestId(id).tagName).toBe("SECTION");
    }
  });

  test("a room it was added to but has not heard from says so, and why, while its rules are old", async () => {
    window.roomAPI = { listRooms: jest.fn(async () => ({ rooms })) };
    const a = agent({
      onboarding: { skill_saved: { value: "v3", by: "agent", at: 1 } },
      rooms: [
        { room_id: "room_1", name: "Review", member_id: "mem_c", presence: "offline", last_seen_at: 5 },
        { room_id: "room_3", name: "QA", member_id: "mem_c3", presence: "offline", last_seen_at: null },
      ],
    });
    render(<AgentPane agent={a} skillVersion={5} />);
    await act(async () => {});
    const rows = screen.getAllByTestId("agent-room");
    expect(rows[1].textContent).toContain("Not listening here yet");
    expect(rows[1].textContent).not.toContain("Not joined yet");
    expect(screen.getByTestId("agent-rooms").textContent).toContain("Chat Room rules v4 or later");
  });
});

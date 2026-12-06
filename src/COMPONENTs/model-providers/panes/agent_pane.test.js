import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { AgentPane } from "./agent_pane";
import { __resetRoomsStoreForTests } from "../../../SERVICEs/rooms_store";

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

  test("a revoked agent offers no revoke, and says a new invite brings it back", async () => {
    window.roomAPI = { listRooms: jest.fn(async () => ({ rooms })) };
    render(<AgentPane agent={agent({ connected: false })} skillVersion={4} />);
    await act(async () => {});
    expect(screen.queryByTestId("agent-revoke")).toBeNull();
    expect(screen.getByTestId("agent-connection").textContent).toContain("Revoked");
    expect(screen.getByText("Paste a new invite into its session to bring it back in every room.")).toBeTruthy();
  });
});

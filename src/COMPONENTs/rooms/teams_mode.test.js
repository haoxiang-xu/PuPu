import { render, screen } from "@testing-library/react";
import { ConfigContext, LocaleContext, NavigationContext } from "../../CONTAINERs/config/context";
import RoomWorkspaceHost, { ChatSurface } from "./room_workspace_host";
import { buildAgentExplorer } from "../side-menu/side_menu_teams_pane";
import { __resetRoomsStoreForTests } from "../../SERVICEs/rooms_store";

/* Teams (#484): rooms have a mode of their own and never share the chat's
   place or the chat list. */

const renderHost = (appMode) =>
  render(
    <ConfigContext.Provider value={{ theme: {}, onThemeMode: "light_mode" }}>
      <LocaleContext.Provider value={{ locale: "en", setLocale: jest.fn() }}>
        <NavigationContext.Provider value={{ appMode }}>
          <RoomWorkspaceHost />
        </NavigationContext.Provider>
      </LocaleContext.Provider>
    </ConfigContext.Provider>,
  );

describe("Teams mode", () => {
  beforeEach(() => __resetRoomsStoreForTests());

  test("with no room open, Teams shows its hint and chat mode shows nothing", () => {
    const { unmount } = renderHost("teams");
    const empty = screen.getByTestId("teams-empty-state");
    expect(empty).toHaveTextContent("Your agents, in one room");
    expect(empty).toHaveTextContent("Pick a room on the left");
    /* The headline is the point of rooms: agents people already use, pulled
       in with a pasted invite. */
    expect(screen.getByTestId("teams-guide-hero")).toHaveTextContent("Bring in the agents you already use");
    expect(screen.getByTestId("teams-guide-hero")).toHaveTextContent("Claude Code, Codex");
    /* The picture guide: four numbered steps, in the order they are done. */
    const steps = screen.getAllByTestId("teams-guide-step");
    expect(steps.map((s) => s.getAttribute("data-step"))).toEqual(["room", "agent", "invite", "mention"]);
    /* The drawings are hidden from assistive tech; the words carry each step. */
    for (const drawing of screen.getAllByTestId("teams-guide-drawing")) {
      expect(drawing.getAttribute("aria-hidden")).toBe("true");
    }
    const words = screen.getAllByTestId("teams-guide-words").map((w) => w.textContent);
    expect(words).toEqual([
      "1Make a roomPress + next to Rooms in the side menu.",
      "2Add an agentPress + at the top of the room, then Create and copy invite.",
      "3Paste it to your agentClaude Code, Codex or any agent app on this computer. It joins on its own.",
      "4@ itType @ and its name. It answers right here in the room.",
    ]);
    unmount();
    renderHost("chat");
    expect(screen.queryByTestId("teams-empty-state")).toBeNull();
  });

  test("the chat surface hides in Teams and in the Agent Builder, and shows in chat", () => {
    const { rerender } = render(<ChatSurface appMode="chat">chat</ChatSurface>);
    expect(screen.getByText("chat").getAttribute("aria-hidden")).toBeNull();
    for (const mode of ["teams", "agents"]) {
      rerender(<ChatSurface appMode={mode}>chat</ChatSurface>);
      expect(screen.getByText("chat").getAttribute("aria-hidden")).toBe("true");
    }
  });

  test("the Teams agent list: one row per account, filtered by name, opens its contact page", () => {
    const onOpen = jest.fn();
    const agents = [
      { agent_id: "agt_a", display_name: "Codex reviewer", rooms: [{ presence: "online" }] },
      { agent_id: "agt_b", display_name: "Claude builder", rooms: [] },
      { display_name: "no id" },
    ];
    const all = buildAgentExplorer({ agents, onOpen });
    expect(all.root).toEqual(["agent:agt_a", "agent:agt_b"]);
    expect(all.data["agent:agt_a"].label).toBe("Codex reviewer");
    all.data["agent:agt_b"].on_click();
    expect(onOpen).toHaveBeenCalledWith("agt_b");
    expect(buildAgentExplorer({ agents, query: "claude" }).root).toEqual(["agent:agt_b"]);
  });
});

describe("Teams agent contact page (#484)", () => {
  const { act, waitFor } = require("@testing-library/react");
  const { openAgent, getRoomsState } = require("../../SERVICEs/rooms_store");
  const agent = {
    agent_id: "agt_c",
    display_name: "Codex",
    avatar: null,
    platform: "codex",
    connected: true,
    onboarding: {},
    rooms: [{ room_id: "room_1", name: "Review", member_id: "mem_c", presence: "online", last_seen_at: 1 }],
  };
  beforeEach(() => __resetRoomsStoreForTests());
  afterEach(() => {
    delete window.roomAPI;
    __resetRoomsStoreForTests();
  });

  test("opening an agent shows its contact page in Teams", async () => {
    window.roomAPI = {
      listRooms: async () => ({ rooms: [] }),
      listAgents: jest.fn(async () => ({ agents: [agent], twins: [], skill_version: 9 })),
    };
    renderHost("teams");
    act(() => openAgent("agt_c"));
    expect(await screen.findByTestId("agent-pane")).toHaveAttribute("data-agent-id", "agt_c");
    const page = screen.getByTestId("teams-agent-page");
    expect(page).toHaveTextContent("Codex");
    /* The app's overlay scrollbar, its track below the title bar. */
    expect(page).toHaveClass("scrollable");
    expect(page).toHaveAttribute("data-sb-edge-top", "50");
  });

  test("an agent that is gone closes its page", async () => {
    window.roomAPI = {
      listRooms: async () => ({ rooms: [] }),
      listAgents: jest.fn(async () => ({ agents: [], twins: [], skill_version: 9 })),
    };
    renderHost("teams");
    act(() => openAgent("agt_gone"));
    await waitFor(() => expect(getRoomsState().activeAgentId).toBeNull());
    expect(screen.getByTestId("teams-empty-state")).toBeInTheDocument();
  });
});

describe("Teams side menu lists (#484)", () => {
  const SideMenuTeamsPane = require("../side-menu/side_menu_teams_pane").default;

  test("both lists keep the Explorer's own top and bottom padding, so the first and last rows' hover wash is not clipped", () => {
    render(
      <ConfigContext.Provider value={{ theme: {}, onThemeMode: "dark_mode" }}>
        <SideMenuTeamsPane
          theme={{}}
          isDark
          t={(key) => key}
          roomsAvailable
          roomData={{ "room:r1": { type: "file", label: "Board" } }}
          roomRoot={["room:r1"]}
          agents={[{ agent_id: "agt_a", display_name: "Codex", rooms: [] }]}
          onNewRoom={jest.fn()}
        />
      </ConfigContext.Provider>,
    );
    // The Explorer root has no test id; the pane's children are its blocks.
    // eslint-disable-next-line testing-library/no-node-access
    const lists = [...screen.getByTestId("side-menu-teams-pane").children].filter(
      (node) => !node.dataset.testid,
    );
    expect(lists).toHaveLength(2);
    lists.forEach((list) => expect(list).toHaveStyle({ paddingTop: "4px", paddingBottom: "4px" }));
  });
});

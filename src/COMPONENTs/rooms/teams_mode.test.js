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
    expect(empty).toHaveTextContent("Your agents, in one Chat Room");
    expect(empty).toHaveTextContent("Pick a Chat Room, or start one below.");
    /* The headline is the point of rooms: agents people already use, pulled
       in with a pasted invite. */
    expect(screen.getByTestId("teams-guide-hero")).toHaveTextContent("Bring in the agents you already use");
    expect(screen.getByTestId("teams-guide-hero")).toHaveTextContent("Claude Code or Codex");
    /* The picture guide: three numbered steps, in the order they are done. */
    const steps = screen.getAllByTestId("teams-guide-step");
    expect(steps.map((s) => s.getAttribute("data-step"))).toEqual(["copy", "invite", "mention"]);
    /* The drawings are hidden from assistive tech; the words carry each step. */
    for (const drawing of screen.getAllByTestId("teams-guide-drawing")) {
      expect(drawing.getAttribute("aria-hidden")).toBe("true");
    }
    const words = screen.getAllByTestId("teams-guide-words").map((w) => w.textContent);
    expect(words).toEqual([
      "1Copy the inviteName the agent and its Chat Room.",
      "2Paste it to your agentIt joins on its own.",
      "3@ itIt answers here.",
    ]);
    unmount();
    renderHost("chat");
    expect(screen.queryByTestId("teams-empty-state")).toBeNull();
  });

  test("the guide is drawn in filled shapes only: no line drawings (#621)", () => {
    renderHost("teams");
    // eslint-disable-next-line testing-library/no-node-access
    const shapes = Array.from(screen.getByTestId("teams-guide").querySelectorAll("svg *"));
    expect(shapes.length).toBeGreaterThan(0);
    const stroked = shapes.filter((el) => {
      const stroke = el.getAttribute("stroke");
      return (stroke && stroke !== "none") || el.getAttribute("fill") === "none";
    });
    expect(stroked).toEqual([]);
  });

  test("the chat surface hides in Teams and in the Agent Builder, and shows in chat", () => {
    const { rerender } = render(<ChatSurface appMode="chat">chat</ChatSurface>);
    expect(screen.getByText("chat").getAttribute("aria-hidden")).toBeNull();
    for (const mode of ["teams", "agents"]) {
      rerender(<ChatSurface appMode={mode}>chat</ChatSurface>);
      expect(screen.getByText("chat").getAttribute("aria-hidden")).toBe("true");
    }
  });

  test("nothing in the hidden chat shows through Teams, even a child that sets visibility itself", () => {
    const { rerender } = render(
      <ChatSurface appMode="chat"><span style={{ visibility: "visible" }}>chip</span></ChatSurface>,
    );
    const surface = screen.getByText("chip").parentElement;
    /* shown, it sets no visibility of its own: it inherits (#558) */
    expect(surface.style.visibility).toBe("");
    expect(surface.style.opacity).toBe("");
    rerender(
      <ChatSurface appMode="teams"><span style={{ visibility: "visible" }}>chip</span></ChatSurface>,
    );
    expect(surface.style.visibility).toBe("hidden");
    /* the child's own "visible" beats an ancestor's visibility:hidden, but
       not its opacity */
    expect(surface.style.opacity).toBe("0");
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
          onNewMenu={jest.fn()}
        />
      </ConfigContext.Provider>,
    );
    // Each list sits in its fold; the Explorer root is the fold's content.
    const lists = ["side-menu-teams-rooms-list", "side-menu-teams-agents-list"].map(
      // eslint-disable-next-line testing-library/no-node-access
      (id) => screen.getByTestId(id).firstChild.firstChild,
    );
    expect(lists).toHaveLength(2);
    lists.forEach((list) => expect(list).toHaveStyle({ paddingTop: "4px", paddingBottom: "4px" }));
  });
});

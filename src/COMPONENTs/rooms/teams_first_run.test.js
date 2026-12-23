import { act, render, screen, waitFor } from "@testing-library/react";
import { ConfigContext, LocaleContext, NavigationContext } from "../../CONTAINERs/config/context";
import RoomWorkspaceHost from "./room_workspace_host";
import { __resetRoomsStoreForTests, getRoomsState, openRoom } from "../../SERVICEs/rooms_store";
import { writeInitialStatePreview } from "../settings/dev/storage";

/* Teams' first visit (#484): the guide and its story are for a user with no
   room and no agent. With either, Teams opens one instead; the developer's
   Initial state switch shows the first visit over whatever exists. */

jest.mock("./room_view", () => ({
  __esModule: true,
  default: ({ room, active }) => (
    <div data-testid="room-view" data-room-id={room.room_id} data-active={String(active)} />
  ),
}));

jest.mock("./agent_contact_pane", () => ({
  __esModule: true,
  AgentPane: ({ agent }) => <div data-testid="agent-pane" data-agent-id={agent.agent_id} />,
}));

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

const renderHost = (appMode = "teams") =>
  render(
    <ConfigContext.Provider value={{ theme: {}, onThemeMode: "light_mode" }}>
      <LocaleContext.Provider value={{ locale: "en", setLocale: jest.fn() }}>
        <NavigationContext.Provider value={{ appMode }}>
          <RoomWorkspaceHost />
        </NavigationContext.Provider>
      </LocaleContext.Provider>
    </ConfigContext.Provider>,
  );

const ROOMS = [
  { room_id: "room_old", name: "Old", last_activity_at: 10 },
  { room_id: "room_new", name: "New", last_activity_at: 20 },
];
const AGENT = { agent_id: "agt_a", display_name: "Codex", rooms: [] };

const withRoomAPI = ({ rooms = [], agents = [] } = {}) => {
  window.roomAPI = {
    listRooms: jest.fn(async () => ({ rooms })),
    listMembers: jest.fn(async () => ({ members: [] })),
    listAgents: jest.fn(async () => ({ agents, twins: [], skill_version: 1 })),
  };
};

const devElectron = () => {
  process.env.NODE_ENV = "development";
  window.runtime = { isElectron: true };
};

beforeEach(() => {
  window.localStorage.clear();
  __resetRoomsStoreForTests();
});

afterEach(() => {
  delete window.roomAPI;
  delete window.runtime;
  process.env.NODE_ENV = ORIGINAL_NODE_ENV;
  __resetRoomsStoreForTests();
});

describe("Teams first visit (#484)", () => {
  test("with no room and no agent, Teams shows the guide once both are read", async () => {
    withRoomAPI();
    renderHost();
    expect(await screen.findByTestId("teams-empty-state")).toBeInTheDocument();
    expect(window.roomAPI.listRooms).toHaveBeenCalled();
    expect(window.roomAPI.listAgents).toHaveBeenCalled();
  });

  test("with rooms, Teams opens the newest one instead of the guide", async () => {
    withRoomAPI({ rooms: ROOMS, agents: [AGENT] });
    renderHost();
    expect(await screen.findByTestId("room-view")).toHaveAttribute("data-room-id", "room_new");
    expect(screen.queryByTestId("teams-empty-state")).toBeNull();
  });

  test("with an agent and no room, Teams opens the agent's page", async () => {
    withRoomAPI({ agents: [AGENT] });
    renderHost();
    expect(await screen.findByTestId("agent-pane")).toHaveAttribute("data-agent-id", "agt_a");
    expect(screen.queryByTestId("teams-empty-state")).toBeNull();
  });

  test("an agent opened this way that turns out gone is not opened again", async () => {
    /* Teams reads the agent; by the time its page reads, it is gone. */
    let reads = 0;
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms: [] })),
      listMembers: jest.fn(async () => ({ members: [] })),
      listAgents: jest.fn(async () => {
        reads += 1;
        return { agents: reads === 1 ? [AGENT] : [], twins: [], skill_version: 1 };
      }),
    };
    const { subscribeRooms } = require("../../SERVICEs/rooms_store");
    const opened = [];
    const unsubscribe = subscribeRooms(() => {
      const id = getRoomsState().activeAgentId;
      if (id) opened.push(id);
    });
    renderHost();
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(getRoomsState().activeAgentId).toBeNull());
    await act(async () => {});
    unsubscribe();
    expect(opened).toEqual(["agt_a"]);
  });

  test("where rooms are not available, it is the first visit at once", () => {
    renderHost();
    expect(screen.getByTestId("teams-empty-state")).toBeInTheDocument();
  });

  test("the guide and the open room stay out of chat mode", async () => {
    withRoomAPI();
    renderHost("chat");
    await act(async () => {});
    expect(screen.queryByTestId("teams-empty-state")).toBeNull();
    expect(window.roomAPI.listAgents).not.toHaveBeenCalled();
  });
});

describe("Teams initial state preview (#484)", () => {
  test("shows the first visit over an open room, and gives the room back when off", async () => {
    devElectron();
    withRoomAPI({ rooms: ROOMS, agents: [AGENT] });
    renderHost();
    expect(await screen.findByTestId("room-view")).toHaveAttribute("data-active", "true");

    act(() => {
      writeInitialStatePreview("teams", true);
    });
    expect(screen.getByTestId("teams-empty-state")).toBeInTheDocument();
    /* The room is kept, only hidden: nothing about it changes. */
    expect(screen.getByTestId("room-view")).toHaveAttribute("data-active", "false");
    expect(getRoomsState().activeRoomId).toBe("room_new");

    act(() => {
      writeInitialStatePreview("teams", false);
    });
    expect(screen.queryByTestId("teams-empty-state")).toBeNull();
    expect(screen.getByTestId("room-view")).toHaveAttribute("data-active", "true");
  });

  test("with nothing open, the preview does not open a room under the guide", async () => {
    devElectron();
    writeInitialStatePreview("teams", true);
    withRoomAPI({ rooms: ROOMS });
    renderHost();
    expect(screen.getByTestId("teams-empty-state")).toBeInTheDocument();
    await act(async () => {});
    expect(getRoomsState().activeRoomId).toBeNull();
    act(() => openRoom(null));
    expect(window.roomAPI.listAgents).not.toHaveBeenCalled();
  });

  test("is ignored outside development Electron", async () => {
    writeInitialStatePreview("teams", true);
    withRoomAPI({ rooms: ROOMS });
    renderHost();
    expect(await screen.findByTestId("room-view")).toBeInTheDocument();
    expect(screen.queryByTestId("teams-empty-state")).toBeNull();
  });
});

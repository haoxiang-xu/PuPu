import {
  __resetRoomsStoreForTests,
  consumeRoomsIntent,
  getRoomsState,
  openAgent,
  openRoom,
  refreshRooms,
  requestAddAgent,
} from "../../SERVICEs/rooms_store";
import { buildAgentExplorer, buildTeamsContextMenuItems } from "./side_menu_teams_pane";

/* #484: the Teams side menu's + menu, its empty-space menu and the agent
   rows' menu, and the asks they hand to the room and agent pages. */

const labels = (items) => items.map((item) => (item.type === "separator" ? "—" : item.label));

describe("buildTeamsContextMenuItems", () => {
  test("with no row it offers what Teams can make: a room, or an agent", () => {
    const onNewRoom = jest.fn();
    const onAddAgent = jest.fn();
    const items = buildTeamsContextMenuItems({ onNewRoom, onAddAgent });
    expect(labels(items)).toEqual(["context_menu.new_chat_room", "context_menu.add_agent"]);
    items[0].onClick();
    items[1].onClick();
    expect(onNewRoom).toHaveBeenCalledTimes(1);
    expect(onAddAgent).toHaveBeenCalledTimes(1);
  });

  test("both show disabled where rooms are unavailable", () => {
    const items = buildTeamsContextMenuItems({ roomsAvailable: false });
    expect(items.every((item) => item.disabled)).toBe(true);
  });

  test("an agent's row: open, rename and change face on its page", () => {
    const node = { id: "agent:ag_1", entity: "agent", agentId: "ag_1", label: "Scout", roomIds: [] };
    const onOpenAgent = jest.fn();
    const onEditAgent = jest.fn();
    const items = buildTeamsContextMenuItems({ node, onOpenAgent, onEditAgent });
    expect(labels(items)).toEqual(["rooms.open", "context_menu.rename", "rooms.members.change_face"]);
    items[0].onClick();
    items[1].onClick();
    items[2].onClick();
    expect(onOpenAgent).toHaveBeenCalledWith(node);
    expect(onEditAgent).toHaveBeenNthCalledWith(1, node, "name");
    expect(onEditAgent).toHaveBeenNthCalledWith(2, node, "face");
  });

  test("with a room open, an agent not in it can be seated there; one already in it cannot", () => {
    const room = { room_id: "room_a", name: "Release" };
    const onAddAgentToRoom = jest.fn();
    const t = (key, vars) => (vars?.room ? `${key}:${vars.room}` : key);
    const outside = { entity: "agent", agentId: "ag_1", roomIds: ["room_b"] };
    const items = buildTeamsContextMenuItems({ node: outside, activeRoom: room, onAddAgentToRoom, t });
    expect(labels(items).slice(-2)).toEqual(["—", "context_menu.add_to_room:Release"]);
    items[items.length - 1].onClick();
    expect(onAddAgentToRoom).toHaveBeenCalledWith(outside, room);

    const inside = { entity: "agent", agentId: "ag_2", roomIds: ["room_a"] };
    expect(labels(buildTeamsContextMenuItems({ node: inside, activeRoom: room, t }))).not.toContain(
      "context_menu.add_to_room:Release",
    );
  });
});

describe("buildAgentExplorer", () => {
  test("an agent's row hands its own menu node to onContextMenu", () => {
    const onContextMenu = jest.fn();
    const { data, root } = buildAgentExplorer({
      agents: [{ agent_id: "ag_1", display_name: "Scout", rooms: [{ room_id: "room_a" }] }],
      onContextMenu,
    });
    const event = { type: "contextmenu" };
    data[root[0]].on_context_menu(data[root[0]], event);
    expect(onContextMenu).toHaveBeenCalledWith(
      { id: "agent:ag_1", entity: "agent", agentId: "ag_1", label: "Scout", roomIds: ["room_a"] },
      event,
    );
  });
});

describe("rooms store intents", () => {
  afterEach(() => {
    delete window.roomAPI;
    __resetRoomsStoreForTests();
  });

  const install = (rooms = []) => {
    const created = { room: { room_id: "room_new", name: "New chat room", updated_at: 2 } };
    let list = rooms;
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms: list })),
      listMembers: async () => ({ members: [] }),
      createRoom: jest.fn(async () => {
        list = [...list, created.room];
        return created;
      }),
    };
    __resetRoomsStoreForTests();
    return window.roomAPI;
  };

  test("Add agent with a room open asks that room for its Add agent page", async () => {
    const api = install([{ room_id: "room_a", name: "Release", updated_at: 1 }]);
    await refreshRooms();
    openRoom("room_a");
    await expect(requestAddAgent()).resolves.toBe("room_a");
    expect(api.createRoom).not.toHaveBeenCalled();
    expect(getRoomsState().activeRoomId).toBe("room_a");
    expect(getRoomsState().intent).toEqual({ kind: "add_agent", roomId: "room_a" });
  });

  test("Add agent with no room open makes a room first: an agent joins through a room", async () => {
    const api = install([]);
    await refreshRooms();
    await expect(requestAddAgent({ newRoomName: "New chat room" })).resolves.toBe("room_new");
    expect(api.createRoom).toHaveBeenCalledWith({ name: "New chat room" });
    expect(getRoomsState().activeRoomId).toBe("room_new");
    expect(getRoomsState().intent).toEqual({ kind: "add_agent", roomId: "room_new" });
  });

  test("an agent opened to edit carries the edit once; consuming or opening anything else drops it", async () => {
    install([{ room_id: "room_a", name: "Release", updated_at: 1 }]);
    openAgent("ag_1", { edit: "face" });
    const intent = getRoomsState().intent;
    expect(intent).toEqual({ kind: "edit_agent", agentId: "ag_1", field: "face" });
    consumeRoomsIntent(intent);
    expect(getRoomsState().intent).toBeNull();

    openAgent("ag_1", { edit: "name" });
    openRoom("room_a");
    expect(getRoomsState().intent).toBeNull();

    openAgent("ag_1", { edit: "nonsense" });
    expect(getRoomsState().intent).toBeNull();
  });
});

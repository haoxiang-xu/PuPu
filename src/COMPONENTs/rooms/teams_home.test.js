import { fireEvent, render, screen } from "@testing-library/react";
import { ConfigContext, LocaleContext } from "../../CONTAINERs/config/context";
import TeamsHome, { agentFace } from "./teams_home";

/* Teams' home (#484): rooms and agents as tiles; an agent that is listening
   is a lit tile, the rest sit back; a tile opens, a shelf action makes. */

const renderHome = (props, mode = "light_mode") =>
  render(
    <ConfigContext.Provider value={{ theme: {}, onThemeMode: mode }}>
      <LocaleContext.Provider value={{ locale: "en", setLocale: jest.fn() }}>
        <TeamsHome {...props} />
      </LocaleContext.Provider>
    </ConfigContext.Provider>,
  );

const owner = { member_id: "mem_o", kind: "human", role: "owner", display_name: "Me" };
const live = { member_id: "mem_d", kind: "agent", role: "member", display_name: "Dev Claude", presence: "online", last_seen_at: 1 };
const gone = { member_id: "mem_r", kind: "agent", role: "member", display_name: "Release bot", presence: "offline", last_seen_at: 1 };

const ROOMS = [
  { room_id: "r_live", name: "Review", updated_at: Date.now(), unread_count: 3 },
  { room_id: "r_quiet", name: "Release", updated_at: Date.now(), unread_count: 0 },
  { room_id: "r_alone", name: "", updated_at: Date.now(), unread_count: 0 },
];
const PREVIEWS = { r_live: [live, owner], r_quiet: [gone, owner], r_alone: [owner] };
const AGENTS = [
  { agent_id: "a_off", display_name: "Release bot", platform: "codex", rooms: [{ room_id: "r_quiet", presence: "offline", last_seen_at: 1 }] },
  { agent_id: "a_on", display_name: "Dev Claude", platform: "claude-code", rooms: [{ room_id: "r_live", presence: "online", last_seen_at: 1 }] },
  { agent_id: "a_new", display_name: "Docs writer", platform: "other", rooms: [] },
];

test.each(["dark_mode", "light_mode"])("%s separates lit and quiet tiles by fill without an inset outline", (mode) => {
  renderHome({ rooms: ROOMS, memberPreviews: PREVIEWS, agents: AGENTS }, mode);
  const room = screen.getByTestId("teams-home-room-r_live");
  expect(room.style.boxShadow).toBe("none");
  expect(room.style.getPropertyValue("--tile-fill")).toBe("var(--pupu-surface)");
  expect(screen.getByTestId("teams-home-agent-a_off").style.getPropertyValue("--tile-fill")).toContain("var(--pupu-background)");
});

test("rooms with someone listening are lit, and show their unread and members", () => {
  renderHome({ rooms: ROOMS, memberPreviews: PREVIEWS, agents: AGENTS });
  expect(screen.getByTestId("teams-home-room-r_live")).toHaveAttribute("data-lit", "true");
  expect(screen.getByTestId("teams-home-room-r_quiet")).toHaveAttribute("data-lit", "false");
  expect(screen.getByTestId("teams-home-room-r_live")).toHaveTextContent("Dev Claude");
  expect(screen.getByTestId("teams-home-room-r_live")).toHaveTextContent("3");
  /* Nobody else in it: "Just you", the default name for a blank one. */
  expect(screen.getByTestId("teams-home-room-r_alone")).toHaveTextContent("Just you");
  expect(screen.getByTestId("teams-home-room-r_alone")).toHaveTextContent("New Chat Room");
});

test("agents: listening ones lit and first, each with its client and a short status", () => {
  renderHome({ rooms: [], agents: AGENTS });
  const tiles = screen.getAllByTestId(/^teams-home-agent-/);
  expect(tiles.map((tile) => tile.dataset.testid)).toEqual([
    "teams-home-agent-a_on",
    "teams-home-agent-a_new",
    "teams-home-agent-a_off",
  ]);
  expect(tiles[0]).toHaveAttribute("data-lit", "true");
  expect(tiles[0]).toHaveTextContent("Claude Code · Listening");
  expect(tiles[1]).toHaveTextContent("Not joined yet");
  expect(tiles[1]).not.toHaveTextContent("·");
  expect(tiles[2]).toHaveTextContent("Codex · Offline");
});

test("a tile opens; the shelf actions make a room or add an agent", () => {
  const onOpenRoom = jest.fn();
  const onOpenAgent = jest.fn();
  const onNewRoom = jest.fn();
  const onAddAgent = jest.fn();
  renderHome({ rooms: ROOMS, memberPreviews: PREVIEWS, agents: AGENTS, onOpenRoom, onOpenAgent, onNewRoom, onAddAgent });
  fireEvent.click(screen.getByTestId("teams-home-room-r_quiet"));
  expect(onOpenRoom).toHaveBeenCalledWith("r_quiet");
  fireEvent.keyDown(screen.getByTestId("teams-home-agent-a_on"), { key: "Enter" });
  expect(onOpenAgent).toHaveBeenCalledWith("a_on");
  fireEvent.click(screen.getByRole("button", { name: "New Chat Room" }));
  fireEvent.click(screen.getByText("Add Agent"));
  expect(onNewRoom).toHaveBeenCalledTimes(1);
  expect(onAddAgent).toHaveBeenCalledTimes(1);
});

test("an empty shelf says so in a line", () => {
  renderHome({ rooms: [], agents: AGENTS });
  expect(screen.getByTestId("teams-home-rooms")).toHaveTextContent("No Chat Rooms yet.");
});

test("an agent reads as reachable when any of its seats is", () => {
  const face = agentFace({
    agent_id: "a",
    display_name: "A",
    rooms: [
      { room_id: "1", presence: "offline", last_seen_at: 1 },
      { room_id: "2", presence: "idle", last_seen_at: 2 },
    ],
  });
  expect(face.presence).toBe("idle");
  expect(face.last_seen_at).toBe(2);
});

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfigContext, LocaleContext } from "../../CONTAINERs/config/context";
import { __resetRoomsStoreForTests, createRoom, refreshRooms, useRoomsState } from "../../SERVICEs/rooms_store";
import TeamsGuide from "./teams_guide";
import { invitePlacement } from "./teams_invite";
import de from "../../locales/de.json";
import en from "../../locales/en.json";
import es from "../../locales/es.json";
import fr from "../../locales/fr.json";
import it_ from "../../locales/it.json";
import ja from "../../locales/ja.json";
import ko from "../../locales/ko.json";
import ptBR from "../../locales/pt-BR.json";
import ru from "../../locales/ru.json";
import zhCN from "../../locales/zh-CN.json";
import zhTW from "../../locales/zh-TW.json";

/* The Teams guide's Copy invite button (#637, #484): a window to name the
   agent and its room, a real invite on the clipboard, then the room once the
   agent is in. */

const Active = () => <output data-testid="active-room">{useRoomsState().activeRoomId || "none"}</output>;
const tree = (live) => (
  <ConfigContext.Provider value={{ theme: {}, onThemeMode: "light_mode" }}>
    <LocaleContext.Provider value={{ locale: "en", setLocale: jest.fn() }}>
      <TeamsGuide live={live} />
      <Active />
    </LocaleContext.Provider>
  </ConfigContext.Provider>
);

/* Main, as far as this window asks it. */
const fakeMain = () => {
  const rooms = [];
  const members = new Map();
  let n = 0;
  return {
    listRooms: jest.fn(async () => ({ rooms: rooms.map((room) => ({ ...room })) })),
    createRoom: jest.fn(async ({ name }) => {
      const room = { room_id: `room_${(n += 1)}`, name, updated_at: n };
      rooms.push(room);
      members.set(room.room_id, []);
      return { room };
    }),
    renameRoom: jest.fn(async (id, name) => {
      rooms.find((room) => room.room_id === id).name = name;
      return {};
    }),
    deleteRoom: jest.fn(async (id) => rooms.splice(rooms.findIndex((room) => room.room_id === id), 1)),
    getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })),
    addMember: jest.fn(async (id, member) => {
      const made = { ...member, member_id: `mem_${(n += 1)}`, role: "member", status: "active", last_seen_at: null };
      members.get(id).push(made);
      return { member: made };
    }),
    issueInvite: jest.fn(async (id, memberId) => ({
      invite: { expires_at: Date.now() + 600000 },
      instruction: `JOIN ${id} ${memberId} ${(n += 1)}`,
    })),
    listMembers: jest.fn(async (id) => ({ members: (members.get(id) || []).map((m) => ({ ...m })) })),
    listInvites: jest.fn(async () => ({ invites: [] })),
    readEvents: jest.fn(async () => ({ events: [], next_after: 0, has_more: false })),
    listTyping: jest.fn(async () => ({ typing: [] })),
    join: (id) => members.get(id).forEach((m) => Object.assign(m, { last_seen_at: 1, platform: "claude-code" })),
  };
};

const guideButton = () => screen.getByTestId("teams-guide-copy-invite");
const panel = () => screen.getByTestId("teams-invite");
const copyButton = () => screen.getByTestId("room-member-create");
const fields = () => within(panel()).getAllByRole("textbox");
const openWindow = async () => {
  fireEvent.click(guideButton());
  await waitFor(() => expect(panel()).toHaveStyle({ visibility: "visible" }));
};
/* Then let what Main answers land. */
const settle = () =>
  act(async () => {
    await Promise.resolve();
  });
const press = async (button) => {
  fireEvent.click(button);
  await settle();
};

describe("the guide's Copy invite button", () => {
  let writeText;
  beforeEach(() => {
    __resetRoomsStoreForTests();
    window.localStorage.clear();
    window.roomAPI = fakeMain();
    writeText = jest.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });
  afterEach(() => {
    jest.useRealTimers();
    delete window.roomAPI;
  });

  test("opens a window; nothing is made until you copy", async () => {
    render(tree());
    expect(guideButton()).toHaveAttribute("aria-expanded", "false");
    await openWindow();
    expect(guideButton()).toHaveAttribute("aria-expanded", "true");
    expect(fields().map((field) => field.value)).toEqual(["", "New chat room"]);
    expect(copyButton()).toBeDisabled();
    fireEvent.click(within(panel()).getByRole("button", { name: "Claude Code" }));
    expect(fields()[0]).toHaveValue("Claude Code");
    await waitFor(() => expect(copyButton()).toBeEnabled());
    expect(window.roomAPI.createRoom).not.toHaveBeenCalled();
  });

  test("makes the room, seats the agent, copies its invite, and stays on the guide", async () => {
    render(tree());
    await openWindow();
    fireEvent.change(fields()[0], { target: { value: "Ada" } });
    fireEvent.change(fields()[1], { target: { value: "Docs sprint" } });
    await waitFor(() => expect(copyButton()).toBeEnabled());
    await press(copyButton());
    expect(window.roomAPI.createRoom).toHaveBeenCalledWith({ name: "Docs sprint" });
    expect(window.roomAPI.addMember).toHaveBeenCalledWith("room_1", expect.objectContaining({ kind: "agent", display_name: "Ada" }));
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^JOIN room_1 mem_2/));
    expect(screen.getByTestId("room-member-copy")).toHaveTextContent("Invite copied");
    expect(screen.getByTestId("room-members-waiting")).toHaveTextContent("Waiting for Ada to join · 10 min left");
    expect(screen.getByTestId("active-room")).toHaveTextContent("none");
    await press(screen.getByTestId("teams-invite-open-room"));
    expect(screen.getByTestId("active-room")).toHaveTextContent("room_1");
  });

  test("when the agent joins, it says so and the room opens; a closed window never moves you", async () => {
    render(tree());
    await openWindow();
    fireEvent.change(fields()[0], { target: { value: "Ada" } });
    await waitFor(() => expect(copyButton()).toBeEnabled());
    jest.useFakeTimers();
    await press(copyButton());
    const wait = (ms) => act(async () => jest.advanceTimersByTime(ms));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(panel()).toHaveAttribute("data-open", "false");
    window.roomAPI.join("room_1");
    await wait(5000);
    await wait(5000);
    expect(screen.getByTestId("active-room")).toHaveTextContent("none");
    fireEvent.click(guideButton());
    expect(screen.getByTestId("room-member-joined")).toHaveTextContent("Joined.");
    await wait(1700);
    expect(screen.getByTestId("active-room")).toHaveTextContent("room_1");
  });

  test("closing keeps what you typed; Escape gives the focus back; a press outside closes", async () => {
    render(tree());
    await openWindow();
    fireEvent.change(fields()[0], { target: { value: "Ada" } });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(panel()).toHaveAttribute("data-open", "false");
    expect(guideButton()).toHaveFocus();
    await openWindow();
    expect(fields()[0]).toHaveValue("Ada");
    fireEvent.mouseDown(panel());
    expect(panel()).toHaveAttribute("data-open", "true");
    fireEvent.mouseDown(document.body);
    expect(panel()).toHaveAttribute("data-open", "false");
  });

  test("a try that failed half way goes on with the same room and seat", async () => {
    render(tree());
    await openWindow();
    fireEvent.change(fields()[0], { target: { value: "Ada" } });
    await waitFor(() => expect(copyButton()).toBeEnabled());
    window.roomAPI.issueInvite.mockRejectedValueOnce(new Error("The bridge is busy"));
    await press(copyButton());
    expect(panel()).toHaveTextContent("The bridge is busy");
    fireEvent.change(fields()[1], { target: { value: "Docs sprint" } });
    await press(copyButton());
    expect(window.roomAPI.createRoom).toHaveBeenCalledTimes(1);
    expect(window.roomAPI.renameRoom).toHaveBeenCalledWith("room_1", "Docs sprint");
    expect(window.roomAPI.addMember).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("room-member-copy")).toHaveTextContent("Invite copied");
  });

  test("Enter copies from either field, but not the Enter that ends an input method's word", async () => {
    render(tree());
    await openWindow();
    fireEvent.change(fields()[0], { target: { value: "小克" } });
    await waitFor(() => expect(copyButton()).toBeEnabled());
    fireEvent.keyDown(fields()[0], { key: "Enter", isComposing: true });
    expect(window.roomAPI.createRoom).not.toHaveBeenCalled();
    fireEvent.keyDown(fields()[1], { key: "Enter" });
    await settle();
    expect(window.roomAPI.createRoom).toHaveBeenCalledTimes(1);
  });

  test("an invite that ran out is made anew for the same seat", async () => {
    render(tree());
    await openWindow();
    fireEvent.change(fields()[0], { target: { value: "Ada" } });
    await waitFor(() => expect(copyButton()).toBeEnabled());
    window.roomAPI.issueInvite.mockResolvedValueOnce({ invite: { expires_at: Date.now() - 1 }, instruction: "JOIN old" });
    await press(copyButton());
    expect(screen.getByTestId("room-member-copy")).toHaveTextContent("Copy a new invite");
    expect(screen.queryByTestId("room-members-waiting")).toBeNull();
    await press(screen.getByTestId("room-member-copy"));
    expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/^JOIN room_1 mem_2/));
    expect(window.roomAPI.addMember).toHaveBeenCalledTimes(1);
  });

  test("starts over when its room is deleted", async () => {
    render(tree());
    await openWindow();
    fireEvent.change(fields()[0], { target: { value: "Ada" } });
    await waitFor(() => expect(copyButton()).toBeEnabled());
    await press(copyButton());
    await act(async () => {
      await window.roomAPI.deleteRoom("room_1");
      await refreshRooms();
    });
    expect(copyButton()).toBeInTheDocument();
    expect(fields()[0]).toHaveValue("");
  });

  test("takes no focus while the story plays, and is only a picture where rooms are not available", () => {
    const { rerender } = render(tree(false));
    expect(guideButton()).toHaveAttribute("tabindex", "-1");
    rerender(tree(true));
    expect(guideButton()).not.toHaveAttribute("tabindex");
    delete window.roomAPI;
    rerender(tree(true));
    expect(screen.queryByTestId("teams-guide-copy-invite")).toBeNull();
    expect(screen.getByText("Copy invite")).toBeInTheDocument();
  });

  test("createRoom goes to the new room unless told not to", async () => {
    render(tree());
    await act(async () => {
      await createRoom({ name: "Quiet", open: false });
    });
    expect(screen.getByTestId("active-room")).toHaveTextContent("none");
    await act(async () => {
      await createRoom({ name: "Loud" });
    });
    expect(screen.getByTestId("active-room")).toHaveTextContent("room_2");
  });

  test("the window sits under the button, over it, or as low as it can, and always inside", () => {
    const button = { left: 620, right: 770, width: 150, top: 330, bottom: 376 };
    expect(invitePlacement(button, 310, { width: 1280, height: 800 })).toMatchObject({ left: 460, top: 390, width: 320 });
    expect(invitePlacement({ ...button, top: 500, bottom: 546 }, 310, { width: 1280, height: 700 })).toMatchObject({ top: 176 });
    expect(invitePlacement({ ...button, top: 200, bottom: 246 }, 310, { width: 1280, height: 500 })).toMatchObject({ top: 178 });
    expect(invitePlacement({ ...button, left: 20, right: 170 }, 900, { width: 300, height: 500 })).toMatchObject({ left: 12, top: 12, width: 276, maxHeight: 476 });
  });

  test("every language has its words", () => {
    const keys = Object.keys(en.teams.invite);
    for (const locale of [de, es, fr, it_, ja, ko, ptBR, ru, zhCN, zhTW]) {
      expect(Object.keys(locale.teams.invite)).toEqual(keys);
      for (const key of keys) expect(locale.teams.invite[key].trim()).not.toBe("");
    }
  });
});

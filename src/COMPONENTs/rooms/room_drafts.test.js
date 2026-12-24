import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { __resetRoomDraftsForTests, readRoomDraftQuotes, readRoomDraftText } from "../../SERVICEs/room_drafts";

/* Each room's composer keeps its own draft (#600). */

const owner = { member_id: "mem_o", kind: "human", role: "owner", display_name: "Hao", status: "active" };
const codex = { member_id: "mem_c", kind: "agent", role: "member", display_name: "Codex", platform: "codex", status: "active", presence: "online" };

const ev = (room, seq, type, payload, sender = "mem_o") => ({
  schema: "pupu.room.v1",
  room_id: room,
  seq,
  event_id: `evt_${room}_${seq}`,
  type,
  sender_member_id: sender,
  client_message_id: null,
  payload,
  created_at: 1000 * seq,
});
const msg = (room, seq, sender, text, extra = {}) =>
  ev(room, seq, "message.posted", { kind: "message", text, mentions: [], reply_to: null, ...extra }, sender);

const logs = {
  room_a: [ev("room_a", 1, "room.created", { name: "A" }), msg("room_a", 2, "mem_c", "Tests pass")],
  room_b: [ev("room_b", 1, "room.created", { name: "B" }), msg("room_b", 2, "mem_c", "Build green")],
  room_t: [
    ev("room_t", 1, "room.created", { name: "T" }),
    msg("room_t", 2, "mem_c", "Review done"),
    msg("room_t", 3, "mem_o", "which line?", { thread_root: 2 }),
  ],
};

const mockApi = (postMessage = jest.fn(async () => ({}))) => {
  window.roomAPI = {
    listRooms: jest.fn(async () => ({
      rooms: ["room_a", "room_b", "room_t"].map((room_id) => ({ room_id, name: room_id })),
    })),
    listMembers: jest.fn(async () => ({ members: [owner, codex], read_cursors: {} })),
    listInvites: jest.fn(async () => ({ invites: [] })),
    getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })),
    readEvents: jest.fn(async (room, { after }) => {
      const events = (logs[room] || []).filter((e) => e.seq > after);
      return { events, next_after: events.length ? events[events.length - 1].seq : after, has_more: false };
    }),
    postMessage,
  };
};

const composerText = (root = document) =>
  root.querySelector('[data-testid="room-composer"] textarea');

beforeEach(() => {
  if (typeof global.TextEncoder === "undefined") global.TextEncoder = require("util").TextEncoder;
  window.localStorage.clear();
  __resetRoomDraftsForTests();
});
afterEach(() => {
  delete window.roomAPI;
});

describe("room composer drafts (#600)", () => {
  test("SEQ: a draft stays in its room; another room shows its own", async () => {
    mockApi();
    const { default: RoomView } = await import("./room_view");
    const view = render(<RoomView room={{ room_id: "room_a", name: "A" }} active />);
    await screen.findByText("Tests pass");
    fireEvent.change(composerText(), { target: { value: "hello A" } });

    view.rerender(<RoomView room={{ room_id: "room_b", name: "B" }} active />);
    await screen.findByText("Build green");
    expect(composerText().value).toBe("");
    fireEvent.change(composerText(), { target: { value: "bye B" } });

    view.rerender(<RoomView room={{ room_id: "room_a", name: "A" }} active />);
    await screen.findByText("Tests pass");
    expect(composerText().value).toBe("hello A");

    view.unmount();
    const again = render(<RoomView room={{ room_id: "room_b", name: "B" }} active />);
    await screen.findByText("Build green");
    expect(composerText(again.container).value).toBe("bye B");
  });

  test("quotes waiting in the composer stay with their room", async () => {
    mockApi();
    const { default: RoomView } = await import("./room_view");
    const view = render(<RoomView room={{ room_id: "room_a", name: "A" }} active />);
    const row = await screen.findByTestId("room-message");
    fireEvent.mouseEnter(row);
    fireEvent.click(within(row).getByTestId("room-quote-add"));
    expect(screen.getByTestId("room-composer-quote").textContent).toContain("Tests pass");

    view.rerender(<RoomView room={{ room_id: "room_b", name: "B" }} active />);
    await screen.findByText("Build green");
    expect(screen.queryByTestId("room-composer-quote")).toBeNull();

    view.rerender(<RoomView room={{ room_id: "room_a", name: "A" }} active />);
    await screen.findByText("Tests pass");
    expect(screen.getByTestId("room-composer-quote").textContent).toContain("Tests pass");
  });

  test("a send that fails after you moved on goes back to its own room", async () => {
    let reject;
    const postMessage = jest.fn(
      () => new Promise((_resolve, rej) => { reject = rej; }),
    );
    mockApi(postMessage);
    const { default: RoomView } = await import("./room_view");
    const view = render(<RoomView room={{ room_id: "room_a", name: "A" }} active />);
    const row = await screen.findByTestId("room-message");
    fireEvent.mouseEnter(row);
    fireEvent.click(within(row).getByTestId("room-quote-add"));
    const textarea = composerText();
    fireEvent.change(textarea, { target: { value: "ship it" } });
    await act(async () => {
      fireEvent.keyDown(textarea, { key: "Enter", code: "Enter" });
    });
    expect(postMessage).toHaveBeenCalled();
    expect(composerText().value).toBe("");

    view.rerender(<RoomView room={{ room_id: "room_b", name: "B" }} active />);
    await screen.findByText("Build green");
    await act(async () => {
      reject(Object.assign(new Error("offline"), { code: "room_ipc_failed" }));
    });
    // B is untouched; A has its text and its quote back.
    expect(composerText().value).toBe("");
    expect(screen.queryByTestId("room-composer-quote")).toBeNull();
    expect(readRoomDraftText("room_a")).toBe("ship it");
    expect(readRoomDraftQuotes("room_a").map((q) => q.seq)).toEqual([2]);

    view.rerender(<RoomView room={{ room_id: "room_a", name: "A" }} active />);
    await screen.findByText("Tests pass");
    expect(composerText().value).toBe("ship it");
  });

  test("a thread's composer keeps its own draft, apart from the room's", async () => {
    mockApi();
    const { default: RoomView } = await import("./room_view");
    render(<RoomView room={{ room_id: "room_t", name: "T" }} active />);
    fireEvent.click(await screen.findByTestId("room-thread-inline-fold"));
    let thread = screen.getByTestId("room-thread-inline");
    fireEvent.change(composerText(thread), { target: { value: "in the thread" } });
    fireEvent.click(within(thread).getByTestId("room-thread-inline-collapse-end"));
    expect(screen.getByTestId("room-thread-inline").querySelector("textarea")).toBeNull();
    expect(composerText().value).toBe("");
    fireEvent.change(composerText(), { target: { value: "in the room" } });

    fireEvent.click(screen.getByTestId("room-thread-inline-fold"));
    thread = screen.getByTestId("room-thread-inline");
    expect(composerText(thread).value).toBe("in the thread");
    expect(readRoomDraftText("room_t")).toBe("in the room");
    expect(readRoomDraftText("room_t#t2")).toBe("in the thread");
  });

});

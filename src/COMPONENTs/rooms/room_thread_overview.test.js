import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { ACTIVE_WINDOW_MS, filterThreads, groupThreads, summarizeThreads, threadBadge } from "./room_thread_overview";
import {
  ROOM_THREAD_READS_STORAGE_KEY,
  __resetRoomThreadReadsForTests,
  readRoomThreadReads,
} from "../../SERVICEs/room_thread_reads";

/* Active threads in the room composer (#484): which threads are listed,
   in which group, what the badge counts, and what reads them. */

const OWNER = "mem_o";
const CODEX = "mem_c";
const GEMINI = "mem_g";
const owner = { member_id: OWNER, kind: "human", role: "owner", display_name: "Hao", status: "active" };
const codex = { member_id: CODEX, kind: "agent", role: "member", display_name: "Codex", platform: "codex", status: "active", presence: "online" };
const gemini = { member_id: GEMINI, kind: "agent", role: "member", display_name: "Gemini", platform: "gemini-cli", status: "active", presence: "online" };
const membersById = { [OWNER]: owner, [CODEX]: codex, [GEMINI]: gemini };

const NOW = 1_800_000_000_000;
const ev = (seq, type, payload, sender, at = NOW - 60_000) => ({
  schema: "pupu.room.v1",
  room_id: "room_t",
  seq,
  event_id: `evt_${seq}`,
  type,
  sender_member_id: sender,
  client_message_id: null,
  payload,
  created_at: at,
});
const msg = (seq, sender, text, extra = {}, at) =>
  ev(seq, "message.posted", { kind: "message", text, mentions: [], reply_to: null, ...extra }, sender, at);

const log = [
  ev(1, "room.created", { name: "T" }, OWNER),
  msg(2, CODEX, "Cursor paging is reusable"),
  msg(3, OWNER, "How do we tell the user it expired?", { thread_root: 2 }),
  msg(4, GEMINI, "Is this wording fine?", { thread_root: 2, reply_to: 3 }),
  msg(5, CODEX, "429 or 503?"),
  msg(6, GEMINI, "Retry on 429?", { thread_root: 5 }),
  msg(7, CODEX, "No, a countdown.", { thread_root: 5 }),
  msg(8, CODEX, "Old docs question", {}, NOW - 3 * ACTIVE_WINDOW_MS),
  msg(9, GEMINI, "docs/ it is", { thread_root: 8 }, NOW - 2 * ACTIVE_WINDOW_MS),
  msg(10, CODEX, "@Hao empty state copy: yours or mine?", { thread_root: 8, mentions: [OWNER] }, NOW - 2 * ACTIVE_WINDOW_MS),
];

describe("summarizeThreads", () => {
  test("before the room's floor is set nothing is new", () => {
    const threads = summarizeThreads({ events: log, ownerId: OWNER, membersById, reads: null, now: NOW });
    expect(threads.map((t) => [t.rootSeq, t.fresh, t.ask])).toEqual([
      [2, 0, null],
      [5, 0, null],
      [8, 0, null],
    ]);
  });

  test("new replies, an @ of the owner and a reply to the owner, after the read cursor", () => {
    const reads = { floor: 2, seen: { 5: 6 } };
    const byRoot = Object.fromEntries(
      summarizeThreads({ events: log, ownerId: OWNER, membersById, reads, now: NOW }).map((t) => [t.rootSeq, t]),
    );
    // The owner's own reply never counts; Gemini's answers the owner.
    expect(byRoot[2].fresh).toBe(1);
    expect(byRoot[2].ask).toEqual({ by: "Gemini", how: "reply" });
    expect(byRoot[2].landSeq).toBe(4);
    // Read up to 6 in its own cursor: only 7 is new.
    expect(byRoot[5].fresh).toBe(1);
    expect(byRoot[5].ask).toBeNull();
    expect(byRoot[5].landSeq).toBe(7);
    // Two days old, but it @s the owner after the floor: still active.
    expect(byRoot[8].ask).toEqual({ by: "Codex", how: "mention" });
    expect(byRoot[8].active).toBe(true);
    // The owner reads the line without their own @ in front.
    expect(byRoot[8].last.text).toBe("empty state copy: yours or mine?");
  });

  test("a thread that is read and older than a day is quiet", () => {
    const reads = { floor: 10, seen: {} };
    const threads = summarizeThreads({ events: log, ownerId: OWNER, membersById, reads, now: NOW });
    const groups = groupThreads(threads);
    expect(groups.needs).toEqual([]);
    expect(groups.fresh).toEqual([]);
    expect(groups.today.map((t) => t.rootSeq).sort()).toEqual([2, 5]);
    expect(groups.quiet.map((t) => t.rootSeq)).toEqual([8]);
    expect(threadBadge(groups)).toEqual({ count: 2, lit: false });
  });

  test("groups: what looks for the owner first, then new replies; the badge counts all active", () => {
    const reads = { floor: 2, seen: { 5: 6 } };
    const groups = groupThreads(summarizeThreads({ events: log, ownerId: OWNER, membersById, reads, now: NOW }));
    expect(groups.needs.map((t) => t.rootSeq).sort()).toEqual([2, 8]);
    expect(groups.fresh.map((t) => t.rootSeq)).toEqual([5]);
    expect(groups.today).toEqual([]);
    expect(threadBadge(groups)).toEqual({ count: 3, lit: true });
  });

  test("a thread's name is the latest thread_title a reply gave it", () => {
    const events = [
      ...log.slice(0, 3),
      msg(11, GEMINI, "renamed", { thread_root: 2, thread_title: "  Cursor paging " }),
      msg(12, CODEX, "untitled reply", { thread_root: 2 }),
      msg(13, CODEX, "bad title", { thread_root: 2, thread_title: "   " }),
    ];
    const [thread] = summarizeThreads({ events, ownerId: OWNER, membersById, reads: null, now: NOW });
    expect(thread.name).toBe("Cursor paging");
    const [plain] = summarizeThreads({ events: log.slice(0, 4), ownerId: OWNER, membersById, reads: null, now: NOW });
    expect(plain.name).toBeNull();
  });

  test("the asker is whoever looks for the owner last; tabs filter one list", () => {
    const reads = { floor: 2, seen: { 5: 6 } };
    const threads = summarizeThreads({ events: log, ownerId: OWNER, membersById, reads, now: NOW });
    const byRoot = Object.fromEntries(threads.map((t) => [t.rootSeq, t]));
    expect(byRoot[2].asker).toMatchObject({ id: GEMINI, name: "Gemini", wait: false });
    expect(byRoot[5].asker).toBeNull();
    const groups = groupThreads(threads);
    expect(filterThreads(groups, "you").map((t) => t.rootSeq).sort()).toEqual([2, 8]);
    expect(filterThreads(groups, "new").map((t) => t.rootSeq).sort()).toEqual([2, 5, 8]);
    expect(filterThreads(groups, "all").map((t) => t.rootSeq).sort()).toEqual([2, 5, 8]);
    const quietGroups = groupThreads(summarizeThreads({ events: log, ownerId: OWNER, membersById, reads: { floor: 10, seen: {} }, now: NOW }));
    // Quiet threads come last in All, and nowhere else.
    expect(filterThreads(quietGroups, "all").map((t) => t.rootSeq).pop()).toBe(8);
    expect(filterThreads(quietGroups, "you")).toEqual([]);
  });

  test("the owner's rename and a reply's thread_title: the latest by seq names the thread", () => {
    const base = [...log.slice(0, 3), msg(11, GEMINI, "x", { thread_root: 2, thread_title: "Paging" })];
    const named = (events) => summarizeThreads({ events, ownerId: OWNER, membersById, reads: null, now: NOW })[0].name;
    expect(named(base)).toBe("Paging");
    const renamed = [...base, ev(12, "thread.renamed", { thread_root: 2, title: " Cursor paging " }, OWNER)];
    expect(named(renamed)).toBe("Cursor paging");
    expect(named([...renamed, msg(13, CODEX, "y", { thread_root: 2, thread_title: "Cursors" })])).toBe("Cursors");
    // A rename of another root names nothing here.
    expect(named([...base, ev(12, "thread.renamed", { thread_root: 5, title: "Other" }, OWNER)])).toBe("Paging");
  });

  test("a reply waiting on the owner keeps its thread under Needs you even once read", () => {
    const events = [
      ...log.slice(0, 2),
      msg(3, GEMINI, "Write docs/export.md?", {
        thread_root: 2,
        kind: "waiting",
        blocks: [{ type: "wait", about: "permission", state: "waiting", tool: "Write" }],
      }),
    ];
    const reads = { floor: 3, seen: {} };
    const [thread] = summarizeThreads({ events, ownerId: OWNER, membersById, reads, now: NOW });
    expect(thread.fresh).toBe(0);
    expect(thread.waits).toBe(1);
    expect(groupThreads([thread]).needs).toHaveLength(1);
    expect(thread.asker).toMatchObject({ id: GEMINI, wait: true });
  });
});

/* The room view, end to end, with the store's real cursor service. */
const mockApi = (events) => {
  window.roomAPI = {
    listRooms: jest.fn(async () => ({ rooms: [{ room_id: "room_t", name: "T" }] })),
    listMembers: jest.fn(async () => ({ members: [owner, codex, gemini], read_cursors: {} })),
    listInvites: jest.fn(async () => ({ invites: [] })),
    getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })),
    readEvents: jest.fn(async (_room, { after }) => {
      const fresh = events.filter((e) => e.seq > after);
      return { events: fresh, next_after: fresh.length ? fresh[fresh.length - 1].seq : after, has_more: false };
    }),
    // A strict fake of Main's renameThread (BC-T4): the exact shape, and the event it appends.
    renameThread: jest.fn(async (roomId, thread) => {
      expect(Object.keys(thread).sort()).toEqual(["seq", "title"]);
      const seq = events.length ? events[events.length - 1].seq + 1 : 1;
      events.push(ev(seq, "thread.renamed", { thread_root: thread.seq, title: thread.title.trim() }, OWNER, Date.now()));
      return { changed: true, thread: { root_seq: thread.seq, title: thread.title.trim() } };
    }),
  };
};

describe("RoomView: the composer's active threads", () => {
  const recent = log.slice(0, 7).map((e) => ({ ...e, created_at: Date.now() - 60_000 }));

  beforeEach(() => {
    if (typeof global.TextEncoder === "undefined") global.TextEncoder = require("util").TextEncoder;
    window.localStorage.clear();
    __resetRoomThreadReadsForTests();
  });
  afterEach(() => {
    delete window.roomAPI;
  });

  test("first sight: the floor is the latest seq, so nothing is new and the badge is grey", async () => {
    mockApi(recent);
    const { default: RoomView } = await import("./room_view");
    render(<RoomView room={{ room_id: "room_t", name: "T" }} active />);
    const badge = await screen.findByTestId("room-threads-badge");
    expect(badge.textContent).toBe("2");
    expect(badge.getAttribute("data-lit")).toBe("false");
    expect(readRoomThreadReads("room_t")).toEqual({ floor: 7, seen: {} });
  });

  test("SEQ: a reply for the owner lights the badge; opening its thread from the list reads it", async () => {
    window.localStorage.setItem(
      ROOM_THREAD_READS_STORAGE_KEY,
      JSON.stringify({ version: 1, rooms: { room_t: { floor: 3, seen: {} } } }),
    );
    mockApi(recent);
    const { default: RoomView } = await import("./room_view");
    render(<RoomView room={{ room_id: "room_t", name: "T" }} active />);
    const badge = await screen.findByTestId("room-threads-badge");
    expect(badge.textContent).toBe("2");
    expect(badge.getAttribute("data-lit")).toBe("true");

    fireEvent.click(screen.getByTestId("room-threads-toggle"));
    const panel = await screen.findByTestId("room-threads-panel");
    const roots = () => within(panel).queryAllByTestId("room-threads-row").map((r) => r.getAttribute("data-root"));
    // All, what looks for the owner first.
    expect(within(panel).getByTestId("room-threads-tab-all").getAttribute("data-active")).toBe("true");
    expect(roots()).toEqual(["2", "5"]);
    fireEvent.click(within(panel).getByTestId("room-threads-tab-new"));
    expect(roots()).toEqual(["2", "5"]);
    fireEvent.click(within(panel).getByTestId("room-threads-tab-you"));
    expect(roots()).toEqual(["2"]);
    const row = within(panel).getByTestId("room-threads-row");
    expect(within(row).getByTestId("room-threads-count").getAttribute("data-tone")).toBe("new");
    // No thread_title yet: the root's first line stands in for the name.
    expect(row.getAttribute("data-named")).toBe("false");

    await act(async () => {
      fireEvent.click(row);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(readRoomThreadReads("room_t").seen[2]).toBe(4);
  });

  test("SEQ-484-T3: pressing a name edits it in place; Enter renames, Escape keeps the old one and the list", async () => {
    const events = [...recent];
    mockApi(events);
    const { default: RoomView } = await import("./room_view");
    render(<RoomView room={{ room_id: "room_t", name: "T" }} active />);
    fireEvent.click(await screen.findByTestId("room-threads-toggle"));
    const panel = await screen.findByTestId("room-threads-panel");
    const rowOf = (root) => within(panel).getAllByTestId("room-threads-row").find((r) => r.getAttribute("data-root") === root);
    // Escape leaves the edit, not the list; nothing is sent.
    fireEvent.click(within(rowOf("2")).getByTestId("room-threads-name"));
    fireEvent.keyDown(within(rowOf("2")).getByTestId("room-threads-name-input"), { key: "Escape" });
    expect(within(rowOf("2")).queryByTestId("room-threads-name-input")).toBeNull();
    expect(screen.getByTestId("room-threads-panel")).toBeTruthy();
    expect(window.roomAPI.renameThread).not.toHaveBeenCalled();
    // Pressing the name does not open the thread; Enter saves.
    fireEvent.click(within(rowOf("2")).getByTestId("room-threads-name"));
    const input = within(rowOf("2")).getByTestId("room-threads-name-input");
    fireEvent.change(input, { target: { value: "  Cursor paging " } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(window.roomAPI.renameThread).toHaveBeenCalledWith("room_t", { seq: 2, title: "Cursor paging" });
    expect(within(rowOf("2")).getByTestId("room-threads-name").textContent).toBe("Cursor paging");
    expect(rowOf("2").getAttribute("data-named")).toBe("true");
    expect(screen.getByTestId("room-threads-panel")).toBeTruthy();
  });

  test("Mark all read reads every thread and greys the badge", async () => {
    window.localStorage.setItem(
      ROOM_THREAD_READS_STORAGE_KEY,
      JSON.stringify({ version: 1, rooms: { room_t: { floor: 2, seen: {} } } }),
    );
    mockApi(recent);
    const { default: RoomView } = await import("./room_view");
    render(<RoomView room={{ room_id: "room_t", name: "T" }} active />);
    await screen.findByTestId("room-threads-badge");
    fireEvent.click(screen.getByTestId("room-threads-toggle"));
    await act(async () => {
      fireEvent.click(await screen.findByTestId("room-threads-mark-read"));
    });
    expect(readRoomThreadReads("room_t").seen).toEqual({ 2: 4, 5: 7 });
    expect(screen.getByTestId("room-threads-badge").getAttribute("data-lit")).toBe("false");
  });

  test("a room with no thread has no threads action", async () => {
    mockApi(log.slice(0, 2));
    const { default: RoomView } = await import("./room_view");
    render(<RoomView room={{ room_id: "room_t", name: "T" }} active />);
    await screen.findByText("Cursor paging is reusable");
    expect(screen.queryByTestId("room-threads-toggle")).toBeNull();
  });
});

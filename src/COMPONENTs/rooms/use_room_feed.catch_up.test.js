import { act, renderHook, waitFor } from "@testing-library/react";
import { useRoomFeed } from "./use_room_feed";

/* #655: opening a room reads its whole log before the transcript gets it,
   so a long room is drawn once, not a few pages a tick (400, 800, 1200,
   then 1500 messages, the view following the bottom each time). */

const PAGE = 100;
const makeLog = (n) =>
  Array.from({ length: n }, (_, i) => ({
    seq: i + 1,
    type: "message.posted",
    sender_member_id: "mem_c",
    payload: { kind: "message", text: `m${i + 1}`, mentions: [], reply_to: null },
  }));

const api = (log) => ({
  listRooms: jest.fn(async () => ({ rooms: [] })),
  listMembers: jest.fn(async () => ({ members: [], read_cursors: {} })),
  listInvites: jest.fn(async () => ({ invites: [] })),
  listTyping: jest.fn(async () => ({ typing: [] })),
  readEvents: jest.fn(async (_room, { after, limit }) => {
    const events = log.filter((e) => e.seq > after).slice(0, Math.min(limit, PAGE));
    const next = events.length ? events[events.length - 1].seq : after;
    return { events, next_after: next, has_more: log.some((e) => e.seq > next) };
  }),
});

afterEach(() => {
  delete window.roomAPI;
});

test("the first read takes every page, and the feed is loaded only with all of it", async () => {
  const log = makeLog(2500); // 25 pages: more than one tick's worth
  window.roomAPI = api(log);
  const seen = [];
  const { result } = renderHook(() => {
    const feed = useRoomFeed("room_1", true);
    seen.push({ loaded: feed.loaded, count: feed.events.length });
    return feed;
  });
  await waitFor(() => expect(result.current.loaded).toBe(true));
  expect(result.current.events).toHaveLength(2500);
  // never loaded with part of the log
  expect(seen.filter((s) => s.loaded).every((s) => s.count === 2500)).toBe(true);
  expect(window.roomAPI.readEvents).toHaveBeenCalledTimes(25);
});

test("after the first read, a tick reads what is new a few pages at most", async () => {
  const log = makeLog(150);
  window.roomAPI = api(log);
  const { result } = renderHook(() => useRoomFeed("room_1", true));
  await waitFor(() => expect(result.current.events).toHaveLength(150));
  log.push(...makeLog(2600).slice(150)); // 2450 new events, 25 pages
  window.roomAPI.readEvents.mockClear();
  // the next tick (EVENT_POLL_MS later) reads 20 pages and stops
  await waitFor(() => expect(result.current.events).toHaveLength(150 + 2000), { timeout: 3000 });
  expect(window.roomAPI.readEvents).toHaveBeenCalledTimes(20);
});

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/* The room transcript mounts a window of rows, not the whole log (#556),
   as a chat does: a long room stays as light as a short one. The window is
   [start, end) over the transcript items; `end: null` follows the latest
   item, which is where a reader at the bottom is.

   - Opening a room mounts the last INITIAL rows.
   - Reading up: when the top of the window comes within a screen and a half
     of the view, BATCH older rows mount above; the row in view stays exactly
     where it was (its offset is measured before and after the commit and the
     difference is scrolled away, which is a no-op if the browser's own
     scroll anchoring already did it).
   - The window never holds more than MAX rows: growing at one end drops rows
     at the far end, which is out of sight by then.
   - Reading down again mounts newer rows the same way, until the window
     reaches the latest item and follows it again.
   - At the bottom, once scrolling rests, rows more than KEEP_SCREENS_ABOVE
     screens above the view are let go (nothing the reader sees moves).

   Rows carry data-message-id={item.key}; that is how the anchor is found. */

export const ROOM_WINDOW_INITIAL = 40;
export const ROOM_WINDOW_BATCH = 30;
export const ROOM_WINDOW_MAX = 120;
const TRIM_REST_MS = 250;
/* Screens of rows kept mounted above the view at the bottom: more than the
   1.5 that make older rows load, so a trim never triggers a reload. */
const KEEP_SCREENS_ABOVE = 2.5;

const keyAt = (items, index) => (index >= 0 && index < items.length ? items[index].key : null);

/* The window as indices into the current items. Ends are stored as keys so
   a rebuilt transcript (a pending message settling, rows regrouping) keeps
   the same rows; a key that is gone falls back to the latest rows. */
export const resolveWindow = (items, win) => {
  const n = items.length;
  let end = n;
  let pinned = false;
  if (win.endKey !== null) {
    const i = items.findIndex((item) => item.key === win.endKey);
    pinned = i >= 0;
    end = pinned ? i + 1 : n;
  }
  let start = Math.max(0, end - ROOM_WINDOW_INITIAL);
  if (win.startKey !== null) {
    const i = items.findIndex((item) => item.key === win.startKey);
    if (i >= 0 && i < end) start = i;
  }
  return { start, end, follows: !pinned || end === n };
};

const latestWindow = () => ({ startKey: null, endKey: null });

export const useRoomWindow = ({ items, scrollRef, stickRef, resetKey }) => {
  const [win, setWin] = useState(latestWindow);
  const range = resolveWindow(items, win);
  const rangeRef = useRef(range);
  const itemsRef = useRef(items);
  const winRef = useRef(win);
  useLayoutEffect(() => {
    rangeRef.current = range;
    itemsRef.current = items;
    winRef.current = win;
  });
  /* A change asked for and not yet drawn: scroll events in between must
     not ask again from the stale range. */
  const pendingRef = useRef(false);

  /* The row the reader is looking at, before a change to the window. */
  const anchorRef = useRef(null);
  const captureAnchor = () => {
    const el = scrollRef.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    const rows = el.querySelectorAll("[data-message-id]");
    for (let i = 0; i < rows.length; i += 1) {
      const rect = rows[i].getBoundingClientRect();
      if (rect.bottom > top) {
        anchorRef.current = { key: rows[i].getAttribute("data-message-id"), offset: rect.top - top };
        return;
      }
    }
  };
  useLayoutEffect(() => {
    pendingRef.current = false;
    const anchor = anchorRef.current;
    anchorRef.current = null;
    const el = scrollRef.current;
    if (!anchor || !el || stickRef.current) return;
    const row = Array.from(el.querySelectorAll("[data-message-id]")).find(
      (node) => node.getAttribute("data-message-id") === anchor.key,
    );
    if (!row) return;
    const drift = row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset;
    if (Math.abs(drift) >= 0.5) el.scrollTop += drift;
  }, [win, scrollRef, stickRef]);

  const move = useCallback(
    (next) => {
      captureAnchor();
      pendingRef.current = true;
      setWin(next);
    },
    // captureAnchor only reads refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /* Called from the transcript's scroll handler (and after a commit, so a
     window that is still short of the view keeps filling). */
  const update = useCallback(() => {
    const el = scrollRef.current;
    if (!el || pendingRef.current) return;
    const list = itemsRef.current;
    const { start, end, follows } = rangeRef.current;
    const reach = el.clientHeight * 1.5;
    const below = el.scrollHeight - el.scrollTop - el.clientHeight;
    /* A reader who left the bottom keeps the rows they see: the window's
       top stops sliding with new messages. Nothing moves, so no anchor. */
    if (!stickRef.current && winRef.current.startKey === null) {
      winRef.current = { ...winRef.current, startKey: keyAt(list, start) };
      setWin(winRef.current);
    }
    /* Reading history while the room keeps talking: rows far below the
       view are let go (dropping rows below the view moves nothing). */
    if (end - start > ROOM_WINDOW_MAX + ROOM_WINDOW_BATCH && below > reach * 2) {
      winRef.current = { startKey: keyAt(list, start), endKey: keyAt(list, start + ROOM_WINDOW_MAX - 1) };
      setWin(winRef.current);
      return;
    }
    if (start > 0 && el.scrollTop < reach) {
      const nextStart = Math.max(0, start - ROOM_WINDOW_BATCH);
      const nextEnd = Math.min(end, nextStart + ROOM_WINDOW_MAX);
      move({
        startKey: keyAt(list, nextStart),
        endKey: nextEnd === list.length && follows ? null : keyAt(list, nextEnd - 1),
      });
      return;
    }
    if (!follows && below < reach) {
      const nextEnd = Math.min(list.length, end + ROOM_WINDOW_BATCH);
      const nextStart = Math.max(start, nextEnd - ROOM_WINDOW_MAX);
      move({
        startKey: keyAt(list, nextStart),
        endKey: nextEnd === list.length ? null : keyAt(list, nextEnd - 1),
      });
    }
  }, [move, scrollRef, stickRef]);

  /* Keep filling after a commit: a batch that did not yet reach past the
     edge of the view asks for the next one. */
  useEffect(() => {
    const frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  }, [win, update]);

  /* At the bottom, rows more than a few screens above the view are let go
     once scrolling rests, so the trim never lands mid-gesture and a
     reader who stays at the bottom while the room talks keeps a small
     window. Rows above the view going moves nothing the reader sees. */
  const trimTimerRef = useRef(null);
  const settle = useCallback(() => {
    clearTimeout(trimTimerRef.current);
    trimTimerRef.current = setTimeout(() => {
      const el = scrollRef.current;
      const list = itemsRef.current;
      const { start, end, follows } = rangeRef.current;
      if (!el || !follows || !stickRef.current || end - start <= ROOM_WINDOW_INITIAL) return;
      const top = el.getBoundingClientRect().top;
      const keepFrom = -el.clientHeight * KEEP_SCREENS_ABOVE;
      const rows = el.querySelectorAll("[data-message-id]");
      let firstKept = null;
      for (let i = 0; i < rows.length; i += 1) {
        if (rows[i].getBoundingClientRect().bottom - top > keepFrom) {
          firstKept = rows[i].getAttribute("data-message-id");
          break;
        }
      }
      const index = firstKept === null ? -1 : list.findIndex((item) => item.key === firstKept);
      const nextStart = Math.min(Math.max(index, start), end - ROOM_WINDOW_INITIAL);
      if (index < 0 || nextStart <= start) return;
      setWin({ startKey: keyAt(list, nextStart), endKey: null });
    }, TRIM_REST_MS);
  }, [scrollRef, stickRef]);
  useEffect(() => {
    if (range.follows && range.end - range.start > ROOM_WINDOW_INITIAL) settle();
  }, [range.follows, range.start, range.end, settle]);
  useEffect(() => () => clearTimeout(trimTimerRef.current), []);

  /* Sending, or anything else that returns the reader to the latest rows. */
  const toLatest = useCallback(() => {
    anchorRef.current = null;
    setWin((prev) => (rangeRef.current.follows ? prev : latestWindow()));
  }, []);

  /* The scrollbar's jump to a row that may not be mounted (#484): a window
     around it, a batch of rows above it. Nothing stays where it was, so no
     anchor; the caller lands on the row once it is drawn. Returns whether
     the window changes. */
  const jumpTo = useCallback((key) => {
    const list = itemsRef.current;
    const index = list.findIndex((item) => item.key === key);
    if (index < 0) return false;
    const { start, end } = rangeRef.current;
    const nextStart = Math.max(0, Math.min(index - ROOM_WINDOW_BATCH, list.length - ROOM_WINDOW_INITIAL));
    const nextEnd = Math.min(list.length, Math.max(index + 1, nextStart + ROOM_WINDOW_INITIAL));
    if (nextStart === start && nextEnd === end) return false;
    anchorRef.current = null;
    pendingRef.current = true;
    winRef.current = {
      startKey: keyAt(list, nextStart),
      endKey: nextEnd === list.length ? null : keyAt(list, nextEnd - 1),
    };
    setWin(winRef.current);
    return true;
  }, []);

  useEffect(() => {
    anchorRef.current = null;
    setWin(latestWindow());
  }, [resetKey]);

  return { start: range.start, end: range.end, follows: range.follows, update, settle, toLatest, jumpTo };
};

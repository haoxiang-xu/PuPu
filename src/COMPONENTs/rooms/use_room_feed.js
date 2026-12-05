import { useCallback, useEffect, useRef, useState } from "react";
import { newClientMessageId, refreshRooms, roomsClient } from "../../SERVICEs/rooms_store";

/* A room's transcript and members, kept current by polling Main: the room
   log has no push channel to the renderer in v1. Events are read after the
   last seen seq (gapless, so nothing is skipped); members are re-read when an
   event changes them, and every few seconds for presence and read cursors,
   which change without an event. Polling stops while the room is not shown. */

export const EVENT_POLL_MS = 1500;
export const MEMBER_POLL_MS = 5000;
const MAX_PAGES_PER_TICK = 20;

const MEMBER_EVENT_TYPES = new Set([
  "member.added",
  "member.updated",
  "member.removed",
  "member.credentials_revoked",
  "invite.redeemed",
  "presence.changed",
]);

const INVITE_EVENT_TYPES = new Set(["invite.issued", "invite.redeemed", "invite.revoked"]);

const initialFeed = () => ({
  events: [],
  lastSeq: 0,
  members: [],
  readCursors: {},
  invites: [],
  /* The owner's sends Main has not logged yet: [{ clientMessageId, text,
     mentions, createdAt }]. Drawn at once, dropped when their event lands. */
  pending: [],
  loaded: false,
  error: null,
});

export const useRoomFeed = (roomId, active) => {
  const [feed, setFeed] = useState(initialFeed);
  const lastSeqRef = useRef(0);
  const roomRef = useRef(roomId);
  const busyRef = useRef(false);
  const againRef = useRef(false);

  const loadMembers = useCallback(async () => {
    const id = roomRef.current;
    if (!id) return;
    try {
      const [{ members = [], read_cursors = {} } = {}, { invites = [] } = {}] =
        await Promise.all([roomsClient.listMembers(id), roomsClient.listInvites(id)]);
      if (roomRef.current !== id) return;
      setFeed((prev) => ({ ...prev, members, readCursors: read_cursors, invites }));
    } catch (error) {
      if (roomRef.current !== id) return;
      setFeed((prev) => ({ ...prev, error: { code: error?.code, message: error?.message } }));
    }
  }, []);

  const pollEvents = useCallback(async () => {
    const id = roomRef.current;
    if (!id) return;
    if (busyRef.current) {
      // A read is in flight: read once more when it ends, so a send shows
      // up without waiting for the next tick.
      againRef.current = true;
      return;
    }
    busyRef.current = true;
    try {
      const fresh = [];
      let after = lastSeqRef.current;
      for (let page = 0; page < MAX_PAGES_PER_TICK; page += 1) {
        const result = await roomsClient.readEvents(id, { after, limit: 100 });
        if (roomRef.current !== id) return;
        fresh.push(...(result?.events || []));
        after = result?.next_after ?? after;
        if (!result?.has_more) break;
      }
      lastSeqRef.current = after;
      const touchesMembers = fresh.some((e) => MEMBER_EVENT_TYPES.has(e.type) || INVITE_EVENT_TYPES.has(e.type));
      const landed = new Set(fresh.map((e) => e.client_message_id).filter(Boolean));
      setFeed((prev) => ({
        ...prev,
        events: fresh.length ? [...prev.events, ...fresh] : prev.events,
        pending: landed.size
          ? prev.pending.filter((p) => !landed.has(p.clientMessageId))
          : prev.pending,
        lastSeq: after,
        loaded: true,
        error: null,
      }));
      if (touchesMembers) loadMembers();
      if (fresh.length) refreshRooms();
    } catch (error) {
      if (roomRef.current !== id) return;
      setFeed((prev) => ({
        ...prev,
        loaded: true,
        error: { code: error?.code, message: error?.message },
      }));
    } finally {
      busyRef.current = false;
      if (againRef.current && roomRef.current === id) {
        againRef.current = false;
        pollEvents();
      }
    }
  }, [loadMembers]); // eslint-disable-line react-hooks/exhaustive-deps

  /* A different room starts from an empty transcript. */
  useEffect(() => {
    roomRef.current = roomId;
    lastSeqRef.current = 0;
    busyRef.current = false;
    againRef.current = false;
    setFeed(initialFeed());
  }, [roomId]);

  useEffect(() => {
    if (!roomId || !active) return undefined;
    pollEvents();
    loadMembers();
    const eventsTimer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      pollEvents();
    }, EVENT_POLL_MS);
    const membersTimer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      loadMembers();
    }, MEMBER_POLL_MS);
    return () => {
      window.clearInterval(eventsTimer);
      window.clearInterval(membersTimer);
    };
  }, [roomId, active, pollEvents, loadMembers]);

  /* Posts as the owner. The message shows at once as a pending row; the
     client id makes a retry of the same send land once, and ties the row to
     its event, which arrives through the next poll, read right away. A send
     Main refuses takes its row back out. */
  const send = useCallback(
    async ({ text, mentions = [], clientMessageId = newClientMessageId() }) => {
      const id = roomRef.current;
      const withdraw = () =>
        setFeed((prev) => ({
          ...prev,
          pending: prev.pending.filter((p) => p.clientMessageId !== clientMessageId),
        }));
      setFeed((prev) => ({
        ...prev,
        pending: [
          ...prev.pending.filter((p) => p.clientMessageId !== clientMessageId),
          { clientMessageId, text, mentions, createdAt: Date.now() },
        ],
      }));
      try {
        await roomsClient.postMessage(id, {
          client_message_id: clientMessageId,
          text,
          ...(mentions.length ? { mentions } : {}),
        });
      } catch (error) {
        if (roomRef.current === id) withdraw();
        throw error;
      }
      // A retry of a send Main had already logged and read: nothing new
      // will arrive for it.
      setFeed((prev) =>
        prev.events.some((e) => e.client_message_id === clientMessageId)
          ? {
              ...prev,
              pending: prev.pending.filter((p) => p.clientMessageId !== clientMessageId),
            }
          : prev,
      );
      await pollEvents();
    },
    [pollEvents],
  );

  return { ...feed, send, reloadMembers: loadMembers, reloadEvents: pollEvents };
};

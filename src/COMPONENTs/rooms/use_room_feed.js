import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { newClientMessageId, refreshRooms, roomsClient } from "../../SERVICEs/rooms_store";
import { answeredMentionsFromEvents, claimsFromEvents } from "./room_transcript";

/* A room's transcript and members, kept current by polling Main: the room
   log has no push channel to the renderer in v1. Events are read after the
   last seen seq (gapless, so nothing is skipped); members are re-read when an
   event changes them, and every few seconds for presence and read cursors,
   which change without an event. Polling stops while the room is not shown. */

export const EVENT_POLL_MS = 1500;
export const MEMBER_POLL_MS = 5000;
const MAX_PAGES_PER_TICK = 20;
/* Opening a room reads its whole log before the transcript shows it
   (#655): a long room drawn a few pages a tick showed its bottom over and
   over as each tick landed (400, 800, 1200, then 1500 messages). Later
   ticks only read what is new, a few pages at most. */

const MEMBER_EVENT_TYPES = new Set([
  "member.added",
  "member.updated",
  "member.removed",
  "member.credentials_revoked",
  "invite.redeemed",
  "presence.changed",
]);

const INVITE_EVENT_TYPES = new Set(["invite.issued", "invite.redeemed", "invite.revoked"]);

/* Current reactions, replayed from reaction.changed events in log order:
   { [target_seq]: [{ emoji, memberIds }] }, emoji in the order first added,
   members in the order they reacted. An emoji nobody holds any more drops
   out. Main stores the same state; the log is how the renderer learns it. */
export const reactionsFromEvents = (events) => {
  const byTarget = new Map();
  for (const event of events) {
    if (event?.type !== "reaction.changed") continue;
    const { target_seq: target, emoji, on } = event.payload || {};
    if (!Number.isInteger(target) || typeof emoji !== "string") continue;
    let emojis = byTarget.get(target);
    if (!emojis) byTarget.set(target, (emojis = new Map()));
    const holders = emojis.get(emoji) || [];
    const member = event.sender_member_id;
    const without = holders.filter((id) => id !== member);
    const next = on ? [...without, member] : without;
    if (next.length) emojis.set(emoji, next);
    else emojis.delete(emoji);
  }
  const out = {};
  for (const [target, emojis] of byTarget) {
    if (emojis.size === 0) continue;
    out[target] = [...emojis].map(([emoji, memberIds]) => ({ emoji, memberIds }));
  }
  return out;
};

/* Where each poll stands (#647), replayed from vote.changed and
   poll.closed events in log order: { [target_seq]: { votes: [{ memberId,
   choices }], closedBy, closedAt } }, votes in the order last cast. A vote
   taken back ([]) drops out. Main stores the same state; the log is how
   the renderer learns it. */
export const pollsFromEvents = (events) => {
  const byTarget = new Map();
  const entry = (target) => {
    let found = byTarget.get(target);
    if (!found) byTarget.set(target, (found = { votes: new Map(), closedBy: null, closedAt: null }));
    return found;
  };
  for (const event of events) {
    const target = event?.payload?.target_seq;
    if (!Number.isInteger(target)) continue;
    if (event.type === "vote.changed") {
      const choices = Array.isArray(event.payload.choices)
        ? event.payload.choices.filter((c) => Number.isInteger(c) && c >= 0)
        : [];
      const poll = entry(target);
      poll.votes.delete(event.sender_member_id);
      if (choices.length) poll.votes.set(event.sender_member_id, choices);
    } else if (event.type === "poll.closed") {
      const poll = entry(target);
      if (poll.closedBy === null) {
        poll.closedBy = event.sender_member_id;
        poll.closedAt = event.created_at ?? null;
      }
    }
  }
  const out = {};
  for (const [target, poll] of byTarget) {
    out[target] = {
      votes: [...poll.votes].map(([memberId, choices]) => ({ memberId, choices })),
      closedBy: poll.closedBy,
      closedAt: poll.closedAt,
    };
  }
  return out;
};

const initialFeed = () => ({
  events: [],
  lastSeq: 0,
  members: [],
  readCursors: {},
  /* Each agent's recorded onboarding steps (#556, BC-008). */
  onboarding: {},
  /* The room rules version agents should run (the current skill). */
  skillVersion: null,
  invites: [],
  /* Members writing a reply right now (ephemeral, polled from Main). */
  typing: [],
  /* The owner's sends Main has not logged yet: [{ clientMessageId, text,
     mentions, createdAt }]. Drawn at once, dropped when their event lands. */
  pending: [],
  loaded: false,
  error: null,
});

/* The previous value when the new one says the same, so a poll that read
   nothing new hands React the references it already has. Values here are
   small plain JSON from Main. */
const sameJson = (a, b) => {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
};
export const keepEqual = (prev, next) => (sameJson(prev, next) ? prev : next);
/* Per entry: an unchanged entry keeps its object, and the list keeps its
   array when every entry and the order are unchanged. */
export const keepEqualList = (prev, next, idOf) => {
  if (!Array.isArray(prev) || !Array.isArray(next)) return next;
  const before = new Map(prev.map((entry) => [idOf(entry), entry]));
  const merged = next.map((entry) => {
    const old = before.get(idOf(entry));
    return old !== undefined && sameJson(old, entry) ? old : entry;
  });
  return merged.length === prev.length && merged.every((entry, i) => entry === prev[i]) ? prev : merged;
};

export const useRoomFeed = (roomId, active) => {
  const [feed, setFeed] = useState(initialFeed);
  const lastSeqRef = useRef(0);
  const roomRef = useRef(roomId);
  const busyRef = useRef(false);
  const againRef = useRef(false);
  const caughtUpRef = useRef(false);

  const loadMembers = useCallback(async () => {
    const id = roomRef.current;
    if (!id) return;
    try {
      const [
        { members = [], read_cursors = {}, onboarding = {}, skill_version = null } = {},
        { invites = [] } = {},
      ] = await Promise.all([roomsClient.listMembers(id), roomsClient.listInvites(id)]);
      if (roomRef.current !== id) return;
      /* Polled every few seconds: a read that changed nothing keeps the
         state it had, so the transcript does not draw itself again. */
      setFeed((prev) => {
        const next = {
          members: keepEqualList(prev.members, members, (m) => m.member_id),
          readCursors: keepEqual(prev.readCursors, read_cursors),
          onboarding: keepEqual(prev.onboarding, onboarding),
          skillVersion: skill_version,
          invites: keepEqual(prev.invites, invites),
        };
        return Object.keys(next).every((k) => next[k] === prev[k]) ? prev : { ...prev, ...next };
      });
    } catch (error) {
      if (roomRef.current !== id) return;
      setFeed((prev) => ({ ...prev, error: { code: error?.code, message: error?.message } }));
    }
  }, []);

  const loadTyping = useCallback(async () => {
    const id = roomRef.current;
    if (!id) return;
    try {
      const { typing = [] } = (await roomsClient.listTyping(id)) || {};
      if (roomRef.current !== id) return;
      setFeed((prev) =>
        prev.typing.length === typing.length && prev.typing.every((m, i) => m === typing[i])
          ? prev
          : { ...prev, typing },
      );
    } catch {
      /* typing is decoration: a failed read just shows nobody typing */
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
      const pages = caughtUpRef.current ? MAX_PAGES_PER_TICK : Infinity;
      for (let page = 0; page < pages; page += 1) {
        const result = await roomsClient.readEvents(id, { after, limit: 100 });
        if (roomRef.current !== id) return;
        fresh.push(...(result?.events || []));
        after = result?.next_after ?? after;
        if (!result?.has_more) break;
      }
      lastSeqRef.current = after;
      caughtUpRef.current = true;
      const touchesMembers = fresh.some((e) => MEMBER_EVENT_TYPES.has(e.type) || INVITE_EVENT_TYPES.has(e.type));
      const landed = new Set(fresh.map((e) => e.client_message_id).filter(Boolean));
      setFeed((prev) => {
        if (!fresh.length && prev.loaded && !prev.error && prev.lastSeq === after) return prev;
        return {
          ...prev,
          events: fresh.length ? [...prev.events, ...fresh] : prev.events,
          pending: landed.size
            ? prev.pending.filter((p) => !landed.has(p.clientMessageId))
            : prev.pending,
          lastSeq: after,
          loaded: true,
          error: null,
        };
      });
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
    caughtUpRef.current = false;
    busyRef.current = false;
    againRef.current = false;
    setFeed(initialFeed());
  }, [roomId]);

  useEffect(() => {
    if (!roomId || !active) return undefined;
    pollEvents();
    loadMembers();
    loadTyping();
    const eventsTimer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      pollEvents();
      loadTyping();
    }, EVENT_POLL_MS);
    const membersTimer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      loadMembers();
    }, MEMBER_POLL_MS);
    return () => {
      window.clearInterval(eventsTimer);
      window.clearInterval(membersTimer);
    };
  }, [roomId, active, pollEvents, loadMembers, loadTyping]);

  /* Posts as the owner. The message shows at once as a pending row; the
     client id makes a retry of the same send land once, and ties the row to
     its event, which arrives through the next poll, read right away. A send
     Main refuses takes its row back out. */
  const send = useCallback(
    async ({
      text,
      mentions = [],
      replyTo = null,
      excerpt = null,
      quotes = [],
      threadRoot = null,
      attachments = [],
      clientMessageId = newClientMessageId(),
    }) => {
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
          {
            clientMessageId,
            text,
            mentions,
            replyTo,
            excerpt,
            ...(quotes.length ? { quotes } : {}),
            createdAt: Date.now(),
            ...(Number.isInteger(threadRoot) ? { threadRoot } : {}),
            ...(attachments.length ? { attachments } : {}),
          },
        ],
      }));
      try {
        await roomsClient.postMessage(id, {
          client_message_id: clientMessageId,
          text,
          ...(mentions.length ? { mentions } : {}),
          ...(Number.isInteger(replyTo) ? { reply_to: replyTo } : {}),
          ...(Number.isInteger(replyTo) && excerpt ? { excerpt } : {}),
          // Other messages it quotes (#593 BC-015), each { seq, excerpt? }.
          ...(quotes.length ? { quotes } : {}),
          ...(Number.isInteger(threadRoot) ? { thread_root: threadRoot } : {}),
          ...(attachments.length ? { attachments: attachments.map((a) => a.file_id) } : {}),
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

  /* The owner's emoji on message `seq`: on adds, off takes it back. The
     change arrives as a reaction.changed event, read right away. */
  const react = useCallback(
    async (seq, emoji, on = true) => {
      const id = roomRef.current;
      await roomsClient.react(id, { seq, emoji, on });
      await pollEvents();
    },
    [pollEvents],
  );

  /* The owner's vote on poll `seq` (#647): option indexes, [] takes it
     back. Closing ends the poll for everyone. Both arrive as events. */
  const vote = useCallback(
    async (seq, choices) => {
      await roomsClient.vote(roomRef.current, { seq, choices });
      await pollEvents();
    },
    [pollEvents],
  );
  const closePoll = useCallback(
    async (seq) => {
      await roomsClient.closePoll(roomRef.current, seq);
      await pollEvents();
    },
    [pollEvents],
  );

  /* The owner names a thread (#484 BC-T4), by its root's seq. Arrives as a
     thread.renamed event. */
  const renameThread = useCallback(
    async (seq, title) => {
      await roomsClient.renameThread(roomRef.current, { seq, title });
      await pollEvents();
    },
    [pollEvents],
  );

  const reactions = useMemo(() => reactionsFromEvents(feed.events), [feed.events]);
  const polls = useMemo(() => pollsFromEvents(feed.events), [feed.events]);
  const claims = useMemo(() => claimsFromEvents(feed.events), [feed.events]);
  const ownerId = feed.members.find((m) => m.role === "owner")?.member_id || null;
  const answeredMentions = useMemo(
    () => answeredMentionsFromEvents(feed.events, ownerId),
    [feed.events, ownerId],
  );

  return {
    ...feed,
    reactions,
    polls,
    claims,
    answeredMentions,
    send,
    react,
    vote,
    closePoll,
    renameThread,
    reloadMembers: loadMembers,
    reloadEvents: pollEvents,
  };
};

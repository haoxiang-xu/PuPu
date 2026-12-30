/* Turns a room's event log (#556, `pupu.room.event.v1`) into what the room
   view draws: messages, and a quiet line for the events a person would want
   to see (added, connected, removed, access revoked, an @ nobody answered). Presence, profile
   edits and invites stay out of the transcript; the header and the members
   panel show them. Pure, so the
   view and its test share it. */

export const GROUP_WINDOW_MS = 5 * 60 * 1000;

const SYSTEM_KEYS = {
  "room.created": "rooms.event.created",
  "room.renamed": "rooms.event.renamed",
  "member.added": "rooms.event.member_added",
  "member.removed": "rooms.event.member_removed",
  "member.credentials_revoked": "rooms.event.access_revoked",
  "invite.redeemed": "rooms.event.joined",
};

const UNANSWERED_REASONS = new Set([
  "not_registered",
  "no_binary",
  "cwd_missing",
  "rate_limited",
  "failed",
  "no_answer",
  "no_network",
  "queued", // written by an earlier build (#655), still shown
  "in_codex_app",
]);

/* Names for every member the log mentions, removed ones included: the
   member list first, then whatever an event carried. */
export const buildNameIndex = (members = [], events = []) => {
  const names = {};
  for (const event of events) {
    const m = event?.payload?.member;
    if (m?.member_id && m.display_name) names[m.member_id] = m.display_name;
    if (event?.type === "member.updated" && event.payload?.display_name) {
      names[event.payload.member_id] = event.payload.display_name;
    }
  }
  for (const m of members) {
    if (m?.member_id) names[m.member_id] = m.display_name;
  }
  return names;
};

/* A message's row key. A message the owner sent from this window carries
   its client id, so its optimistic row and the logged event share one key
   and the bubble stays the same node when the event arrives. */
const messageKey = (event) =>
  event.client_message_id
    ? `c-${event.sender_member_id}-${event.client_message_id}`
    : `m-${event.seq}`;

/* The owner's sends that Main has not logged yet, drawn as the owner's own
   messages after the log. One already in the log is not drawn twice. */
const pendingEvents = (pending, events, members) => {
  const owner = members.find((m) => m.role === "owner");
  if (!owner || !pending.length) return [];
  const logged = new Set(
    events
      .filter((e) => e.type === "message.posted" && e.client_message_id)
      .map((e) => messageKey(e)),
  );
  return pending
    .map((p) => ({
      type: "message.posted",
      seq: null,
      pending: true,
      sender_member_id: owner.member_id,
      client_message_id: p.clientMessageId,
      created_at: p.createdAt,
      payload: {
        kind: "message",
        text: p.text,
        mentions: p.mentions || [],
        reply_to: Number.isInteger(p.replyTo) ? p.replyTo : null,
        ...(p.excerpt ? { excerpt: p.excerpt } : {}),
        ...(Array.isArray(p.quotes) && p.quotes.length ? { quotes: p.quotes } : {}),
        ...(Number.isInteger(p.threadRoot) ? { thread_root: p.threadRoot } : {}),
        ...(Array.isArray(p.attachments) && p.attachments.length ? { attachments: p.attachments } : {}),
      },
    }))
    .filter((e) => !logged.has(messageKey(e)));
};

/* Every message of the log as it reads now (its latest edit), by seq,
   wherever it lives (room or thread): what a quote card shows (#593). */
const messagesBySeq = (events) => {
  const bySeq = new Map();
  for (const event of events) {
    const p = event?.payload || {};
    if (event?.type === "message.posted" && Number.isInteger(event.seq)) {
      bySeq.set(event.seq, {
        senderId: event.sender_member_id,
        text: String(p.text ?? ""),
        threadRoot: Number.isInteger(p.thread_root) ? p.thread_root : null,
      });
    } else if (event?.type === "message.edited" && typeof p.text === "string") {
      const target = bySeq.get(p.target_seq);
      if (target && target.senderId === event.sender_member_id) {
        bySeq.set(p.target_seq, { ...target, text: p.text });
      }
    }
  }
  return bySeq;
};

/* A task with one helper's lane put in (#645). A newer status message
   replaces the helper's lane; an edit counts only for the message the lane
   shows now, and keeps its text when it changed only the blocks. */
const withLane = (task, { memberId, seq, blocks, text, at, edit }) => {
  const lanes = task.lanes || [];
  const i = lanes.findIndex((lane) => lane.memberId === memberId);
  const prior = i < 0 ? null : lanes[i];
  if (edit && (!prior || prior.seq !== seq)) return task;
  if (!edit && prior && prior.seq > seq) return task;
  const lane = { memberId, seq, blocks, text: text === null ? prior?.text ?? "" : text, at };
  return { ...task, lanes: i < 0 ? [...lanes, lane] : lanes.map((l, k) => (k === i ? lane : l)) };
};

export const buildTranscript = ({
  events = [],
  pending = [],
  members = [],
  t = (k) => k,
  /* The whole log, when events is only part of it (a thread): quotes may
     point anywhere in the room. */
  quoteEvents = events,
}) => {
  const names = buildNameIndex(members, events);
  const byId = Object.fromEntries(members.map((m) => [m.member_id, m]));
  const nameOf = (id) => names[id] || t("rooms.unknown_member");
  const ownerId = members.find((m) => m.role === "owner")?.member_id || null;
  /* A room an agent opened (BC-011) names its account; the line shows the
     name that account goes by in this room now. */
  const agentNames = {};
  for (const event of events) {
    const m = event?.payload?.member;
    if (m?.agent_id && m.member_id) agentNames[m.agent_id] = m.member_id;
  }
  for (const m of members) if (m?.agent_id) agentNames[m.agent_id] = m.member_id;
  const items = [];
  const indexBySeq = new Map();
  /* Status messages in a task's thread (#645): seq → the task's index, so
     an edit of one moves that helper's lane on the task card. */
  const laneSeqs = new Map();
  let previous = null;

  for (const event of [...events, ...pendingEvents(pending, events, members)]) {
    const p = event.payload || {};
    /* An edit (BC-010) is the message's whole new state, from its sender:
       the latest one is what the row shows, marked as edited. It takes no
       row of its own. */
    if (event.type === "message.edited") {
      const laneAt = laneSeqs.get(p.target_seq);
      if (laneAt !== undefined) {
        items[laneAt] = withLane(items[laneAt], {
          memberId: event.sender_member_id,
          seq: p.target_seq,
          blocks: Array.isArray(p.blocks) && p.blocks.length ? p.blocks : null,
          text: typeof p.text === "string" ? p.text : null,
          at: event.created_at,
          edit: true,
        });
        continue;
      }
      const at = indexBySeq.get(p.target_seq);
      const target = at === undefined ? null : items[at];
      if (!target || target.senderId !== event.sender_member_id) continue;
      items[at] = {
        ...target,
        text: typeof p.text === "string" ? p.text : target.text,
        blocks: Array.isArray(p.blocks) && p.blocks.length ? p.blocks : null,
        edited: true,
        editedAt: event.created_at,
      };
      continue;
    }
    if (event.type === "message.posted") {
      const senderId = event.sender_member_id;
      /* A reply in a thread (thread_root) takes no row of the room's own:
         its root counts it, and the thread panel draws it. A root the log
         does not hold leaves it in the room, so nothing is lost. */
      const rootAt = Number.isInteger(p.thread_root) ? indexBySeq.get(p.thread_root) : undefined;
      if (rootAt !== undefined) {
        const root = items[rootAt];
        const prior = root.thread || { count: 0, lastAt: null, participantIds: [] };
        items[rootAt] = {
          ...root,
          thread: {
            count: prior.count + 1,
            lastAt: event.created_at,
            participantIds: prior.participantIds.includes(senderId)
              ? prior.participantIds
              : [...prior.participantIds, senderId],
          },
        };
        /* A helper's status in a task's thread (#645) is its lane on the
           task card: the latest one per helper, as last edited. The lead's
           own bar is the task itself. */
        if (
          root.kind === "task" &&
          p.kind === "status" &&
          senderId !== root.senderId &&
          Number.isInteger(event.seq)
        ) {
          laneSeqs.set(event.seq, rootAt);
          items[rootAt] = withLane(items[rootAt], {
            memberId: senderId,
            seq: event.seq,
            blocks: Array.isArray(p.blocks) && p.blocks.length ? p.blocks : null,
            text: String(p.text ?? ""),
            at: event.created_at,
            edit: false,
          });
        }
        continue;
      }
      const grouped =
        previous &&
        previous.type === "message" &&
        previous.senderId === senderId &&
        event.created_at - previous.createdAt <= GROUP_WINDOW_MS &&
        p.kind === "message" &&
        previous.kind === "message";
      const item = {
        type: "message",
        key: messageKey(event),
        seq: event.seq,
        pending: Boolean(event.pending),
        senderId,
        sender: byId[senderId] || { member_id: senderId, display_name: nameOf(senderId) },
        senderName: nameOf(senderId),
        isOwner: byId[senderId]?.role === "owner",
        kind: p.kind || "message",
        text: String(p.text ?? ""),
        mentions: Array.isArray(p.mentions) ? p.mentions : [],
        mentionNames: (Array.isArray(p.mentions) ? p.mentions : []).map(nameOf),
        replyTo: Number.isInteger(p.reply_to) ? p.reply_to : null,
        /* The part of the replied-to message the sender picked, if any. */
        excerpt: typeof p.excerpt === "string" && p.excerpt.trim() ? p.excerpt.trim() : null,
        /* What the row shows of the message it answers, filled in below
           once every edit has landed. Flat, so an unchanged row keeps its
           object between rebuilds. */
        quoteSeq: null,
        quoteName: null,
        quoteText: null,
        quoteShown: false,
        /* The other messages it quotes besides its reply (#593), as
           [{ seq, name, text, excerpt, threadRoot }], filled in below.
           Always shown: a sender adds one only to point at it. */
        quotes: [],
        /* Live blocks (progress, checklist) under the text, as sent. */
        blocks: Array.isArray(p.blocks) && p.blocks.length ? p.blocks : null,
        /* Files sent with the message (#588): name, size, mime, path. */
        attachments: Array.isArray(p.attachments) && p.attachments.length ? p.attachments : null,
        edited: false,
        editedAt: null,
        /* Replies in this message's thread: { count, lastAt, participantIds }. */
        thread: null,
        /* On a task (#645): each helper's latest status in its thread, as
           [{ memberId, seq, blocks, text, at }], in the order they joined. */
        lanes: null,
        /* The reader is the owner: an @ of them needs no "@Name" in front. */
        quietNames: ownerId ? [nameOf(ownerId)] : [],
        createdAt: event.created_at,
        grouped: Boolean(grouped),
      };
      if (Number.isInteger(event.seq)) indexBySeq.set(event.seq, items.length);
      items.push(item);
      previous = item;
      continue;
    }

    /* PuPu gave up on an @ (#629): who did not answer, and why. A reason
       this build does not know reads as the plain line. */
    if (event.type === "mention.unanswered") {
      items.push({
        type: "system",
        key: `s-${event.seq}`,
        seq: event.seq,
        createdAt: event.created_at,
        tone: "wait",
        text: t(
          UNANSWERED_REASONS.has(p.reason) ? `rooms.event.unanswered.${p.reason}` : "rooms.event.unanswered.other",
          { name: nameOf(p.member_id) },
        ),
      });
      previous = null;
      continue;
    }

    const key = SYSTEM_KEYS[event.type];
    if (!key) continue;
    const subjectId = p.member?.member_id || p.member_id || event.sender_member_id;
    // The owner's own seat is created with the room; it needs no line.
    if (event.type === "member.added" && p.member?.role === "owner") continue;
    items.push({
      type: "system",
      key: `s-${event.seq}`,
      seq: event.seq,
      createdAt: event.created_at,
      tone: event.type === "member.credentials_revoked" ? "wait" : null,
      text: t(event.type === "room.created" && p.opened_by ? "rooms.event.opened_by" : key, {
        name:
          event.type === "room.renamed"
            ? p.name
            : event.type === "room.created" && p.opened_by
              ? nameOf(agentNames[p.opened_by])
              : nameOf(subjectId),
        platform: p.connector?.platform || p.connector?.name || "",
      }),
    });
    previous = null;
  }
  const quoted = quoteEvents.length ? messagesBySeq(quoteEvents) : new Map();
  const rawQuotes = new Map();
  for (const event of [...quoteEvents, ...pendingEvents(pending, events, members)]) {
    const q = event?.payload?.quotes;
    if (event?.type === "message.posted" && Array.isArray(q) && q.length) rawQuotes.set(messageKey(event), q);
  }
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const asked = item.type === "message" ? rawQuotes.get(item.key) : null;
    if (asked) {
      const quotes = [];
      for (const q of asked) {
        const target = Number.isInteger(q?.seq) ? quoted.get(q.seq) : null;
        // One the log does not hold (yet) is left out, as a reply's is.
        if (!target) continue;
        const excerpt = typeof q.excerpt === "string" && q.excerpt.trim() ? q.excerpt.trim() : null;
        quotes.push({
          seq: q.seq,
          name: byId[target.senderId]?.role === "owner" ? t("rooms.quote.you") : nameOf(target.senderId),
          text: excerpt || target.text,
          excerpt: Boolean(excerpt),
          threadRoot: target.threadRoot,
        });
      }
      if (quotes.length) items[index] = { ...item, quotes };
    }
  }
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item.type !== "message" || item.replyTo == null) continue;
    const at = indexBySeq.get(item.replyTo);
    const target = at === undefined ? null : items[at];
    if (!target || target.type !== "message" || at >= index) continue;
    items[index] = {
      ...item,
      quoteSeq: target.seq,
      quoteName: target.isOwner ? t("rooms.quote.you") : target.senderName,
      quoteText: item.excerpt || target.text,
      quoteShown: quoteIsShown(items, at, index),
    };
  }
  return items;
};

/* Rows between an answer and what it answers before the link is drawn. */
export const QUOTE_NEAR_ROWS = 3;

/* Whether a reply shows what it answers. Agents answer with reply_to as a
   matter of protocol, so most of their messages reply to something; one
   that answers the latest message of its sender, a few rows up, needs no
   card: the reader sees what it answers. The owner's own replies, and
   any reply that picked a part of the message, always show it. */
export const quoteIsShown = (items, at, index) => {
  const item = items[index];
  const target = items[at];
  if (item.isOwner || item.excerpt) return true;
  let rows = 0;
  for (let i = at + 1; i < index; i += 1) {
    const row = items[i];
    if (row.type !== "message") continue;
    if (row.senderId === target.senderId) return true;
    rows += 1;
  }
  return rows > QUOTE_NEAR_ROWS;
};

/* One thread as the thread panel draws it: its root, then the replies
   under it, built by the same rules as the room (edits, grouping, the
   owner's pending sends), so a row in a thread looks like a row in the
   room. */
export const buildThread = ({ rootSeq, events = [], pending = [], members = [], t = (k) => k }) => {
  if (!Number.isInteger(rootSeq)) return [];
  const inThread = new Set([rootSeq]);
  const picked = [];
  for (const event of events) {
    const p = event?.payload || {};
    const isRoot = event?.seq === rootSeq && !Number.isInteger(p.thread_root);
    if (event?.type === "message.posted" && (isRoot || p.thread_root === rootSeq)) {
      inThread.add(event.seq);
      const { thread_root: _root, ...rest } = p;
      picked.push({ ...event, payload: rest });
    } else if (event?.type === "message.edited" && inThread.has(p.target_seq)) {
      picked.push(event);
    }
  }
  if (!picked.length || picked[0].seq !== rootSeq) return [];
  const threadPending = pending
    .filter((p) => p.threadRoot === rootSeq)
    .map(({ threadRoot: _root, ...rest }) => rest);
  const items = buildTranscript({ events: picked, pending: threadPending, members, t, quoteEvents: events });
  return items.map((item, i) => (i === 0 ? { ...item, grouped: false, isRoot: true } : item));
};

/* Each thread's replies as far as whether they wait on the owner, in one
   pass over the log, without drawing them (#484): { rootSeq: [reply] },
   a reply being { type, seq, kind, blocks } after its sender's edits. */
export const threadReplyStates = (events = []) => {
  const bySeq = new Map();
  for (const event of events) {
    const p = event?.payload || {};
    if (event?.type === "message.posted" && Number.isInteger(p.thread_root) && Number.isInteger(event.seq)) {
      bySeq.set(event.seq, {
        type: "message",
        seq: event.seq,
        root: p.thread_root,
        senderId: event.sender_member_id,
        kind: p.kind || "message",
        blocks: Array.isArray(p.blocks) && p.blocks.length ? p.blocks : null,
      });
    } else if (event?.type === "message.edited") {
      const reply = bySeq.get(p.target_seq);
      if (reply && reply.senderId === event.sender_member_id) {
        bySeq.set(p.target_seq, { ...reply, blocks: Array.isArray(p.blocks) && p.blocks.length ? p.blocks : null });
      }
    }
  }
  const byRoot = {};
  for (const reply of bySeq.values()) (byRoot[reply.root] ||= []).push(reply);
  return byRoot;
};

/* Mentions in a draft: each active member other than the owner whose
   "@Name" appears in the text. Longest names first, so "@Ann Lee" is not
   also counted as "@Ann". */
/* "@all" (or the localized word the menu offers) mentions every active
   member but the owner, up to the Bridge's cap on mentions per message. */
export const MENTION_LIMIT = 20;
export const mentionsInText = (text, members = [], allTokens = []) => {
  const body = String(text || "");
  const candidates = members
    .filter((m) => m.status === "active" && m.role !== "owner")
    .sort((a, b) => b.display_name.length - a.display_name.length);
  if (allTokens.some((token) => token && body.includes(token))) {
    return candidates.slice(0, MENTION_LIMIT).map((m) => m.member_id);
  }
  const found = [];
  let rest = body;
  for (const m of candidates) {
    const token = `@${m.display_name}`;
    if (rest.includes(token)) {
      found.push(m.member_id);
      rest = rest.split(token).join(" ");
    }
  }
  return found;
};

/* Who took on which owner message, replayed from the log as Main keeps it
   (#556 BC-007): { [seq]: { holderId, state } }, state "held" once claimed,
   "working" after the holder's start report (kind status) in reply,
   "done" after any other reply from the holder. A released or expired
   claim drops out. `answered` marks owner messages any other member has
   replied to, claimed or not. */
export const claimsFromEvents = (events = []) => {
  const claims = {};
  const answered = {};
  for (const event of events) {
    const p = event?.payload || {};
    if (event?.type === "claim.changed") {
      if (!Number.isInteger(p.target_seq)) continue;
      if (p.on) claims[p.target_seq] = { holderId: p.holder_member_id, state: "held" };
      else if (claims[p.target_seq]?.holderId === p.holder_member_id) delete claims[p.target_seq];
      continue;
    }
    if (event?.type !== "message.posted" || !Number.isInteger(p.reply_to)) continue;
    answered[p.reply_to] = true;
    const claim = claims[p.reply_to];
    if (claim && claim.holderId === event.sender_member_id && claim.state !== "done") {
      claim.state = p.kind === "status" ? "working" : "done";
    }
  }
  return { claims, answered };
};

/* An owner message agents settle by claiming: a plain message to nobody, or
   to every active agent (@all, two or more). One that names some agents is
   theirs to answer. */
export const isClaimableItem = (item, members = []) => {
  if (!item || item.type !== "message" || !item.isOwner || item.kind !== "message") return false;
  if (!item.mentions.length) return true;
  const agents = members.filter((m) => m.kind === "agent" && m.status === "active");
  return agents.length >= 2 && agents.every((m) => item.mentions.includes(m.member_id));
};

/* Agents that answered an owner's @ of them: a message of theirs replying
   to an owner message that mentions them. Onboarding's last check (#556,
   BC-008), read from the log, so PuPu sees it rather than being told. */
export const answeredMentionsFromEvents = (events = [], ownerId = null) => {
  const ownerMentions = new Map();
  const answered = {};
  for (const event of events) {
    if (event?.type !== "message.posted") continue;
    const p = event.payload || {};
    if (event.sender_member_id === ownerId) {
      ownerMentions.set(event.seq, Array.isArray(p.mentions) ? p.mentions : []);
      continue;
    }
    if (Number.isInteger(p.reply_to) && ownerMentions.get(p.reply_to)?.includes(event.sender_member_id)) {
      answered[event.sender_member_id] = true;
    }
  }
  return answered;
};

/* An agent's onboarding checklist, in order. `by` says who ticked it:
   "pupu" for what PuPu saw itself, "agent" for what the agent reported.
   `steps` are Main's recorded steps for this member; pairing is read from
   the member (it has been seen), answering an @ from the log. */
export const ONBOARDING_CHECKS = Object.freeze(["paired", "listening", "skill_saved", "wake", "login_item", "answered"]);
/* The clients PuPu can wake itself once they register (#601, #630). For
   them the wake check replaces the login-item question: a reported
   "declined" must not stand in for a wake PuPu no longer holds (#655). */
export const WAKEABLE_PLATFORMS = Object.freeze(["claude-code", "codex"]);
/* Which version of PuPu's room rules (the pupu-room skill) an agent runs,
   as it reported when it saved the skill, and whether that is behind the
   current one. An agent that joined before the skill existed has none. */
export const protocolOf = (steps = {}, current = null) => {
  const match = /^v(\d+)$/.exec(steps?.skill_saved?.value || "");
  const version = match ? Number(match[1]) : null;
  return { version, current, outdated: current != null && (version == null || version < current) };
};

export const onboardingChecks = ({ member, steps = {}, answered = false, current = null }) => {
  const paired = member?.last_seen_at != null;
  const protocol = protocolOf(steps, current);
  const wakeable = WAKEABLE_PLATFORMS.includes(member?.platform) || Boolean(steps?.wake);
  return [
    { id: "paired", by: "pupu", done: paired },
    { id: "listening", by: "pupu", done: Boolean(steps.listening) },
    {
      id: "skill_saved",
      by: "agent",
      done: Boolean(steps.skill_saved) && !protocol.outdated,
      value: steps.skill_saved?.value || null,
      outdated: Boolean(steps.skill_saved) && protocol.outdated,
    },
    wakeable
      ? { id: "wake", by: "pupu", done: Boolean(steps.wake), value: steps.wake?.value || null, warn: !steps.wake }
      : { id: "login_item", by: "agent", done: Boolean(steps.login_item), value: steps.login_item?.value || null },
    { id: "answered", by: "pupu", done: Boolean(answered) },
  ];
};

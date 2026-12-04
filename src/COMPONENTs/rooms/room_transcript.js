/* Turns a room's event log (#556, `pupu.room.event.v1`) into what the room
   view draws: messages, and a quiet line for the events a person would want
   to see (added, connected, removed, access revoked). Presence, profile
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

export const buildTranscript = ({ events = [], members = [], t = (k) => k }) => {
  const names = buildNameIndex(members, events);
  const byId = Object.fromEntries(members.map((m) => [m.member_id, m]));
  const nameOf = (id) => names[id] || t("rooms.unknown_member");
  const items = [];
  let previous = null;

  for (const event of events) {
    const p = event.payload || {};
    if (event.type === "message.posted") {
      const senderId = event.sender_member_id;
      const grouped =
        previous &&
        previous.type === "message" &&
        previous.senderId === senderId &&
        event.created_at - previous.createdAt <= GROUP_WINDOW_MS &&
        p.kind === "message" &&
        previous.kind === "message";
      const item = {
        type: "message",
        key: `m-${event.seq}`,
        seq: event.seq,
        senderId,
        sender: byId[senderId] || { member_id: senderId, display_name: nameOf(senderId) },
        senderName: nameOf(senderId),
        isOwner: byId[senderId]?.role === "owner",
        kind: p.kind || "message",
        text: String(p.text ?? ""),
        mentions: Array.isArray(p.mentions) ? p.mentions : [],
        mentionNames: (Array.isArray(p.mentions) ? p.mentions : []).map(nameOf),
        createdAt: event.created_at,
        grouped: Boolean(grouped),
      };
      items.push(item);
      previous = item;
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
      text: t(key, {
        name: event.type === "room.renamed" ? p.name : nameOf(subjectId),
        platform: p.connector?.platform || p.connector?.name || "",
      }),
    });
    previous = null;
  }
  return items;
};

/* For each member an owner's message mentions: has it read that far? A
   member reads by acking its cursor past the message's seq. */
export const mentionReadState = ({ item, readCursors = {}, membersById = {} }) =>
  item.mentions.map((memberId) => {
    const member = membersById[memberId];
    const read = (readCursors[memberId] || 0) >= item.seq;
    return {
      memberId,
      name: member?.display_name || "",
      state: read ? "read" : member?.status === "active" && member?.presence === "offline" ? "offline" : "unread",
    };
  });

/* Mentions in a draft: each active member other than the owner whose
   "@Name" appears in the text. Longest names first, so "@Ann Lee" is not
   also counted as "@Ann". */
export const mentionsInText = (text, members = []) => {
  const body = String(text || "");
  const candidates = members
    .filter((m) => m.status === "active" && m.role !== "owner")
    .sort((a, b) => b.display_name.length - a.display_name.length);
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

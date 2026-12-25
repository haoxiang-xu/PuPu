// Local Agent Bridge API v1 (#556 BC-002).
//
// A loopback-only HTTP server owned by Electron Main. External clients (an
// active Codex/Claude chat, a reference CLI, later a background connector)
// pair with a one-time invite code and then act ONLY as the member bound to
// their credential, in that one room, with the operations granted at pairing.
//
// Defences applied before any route runs:
// - bind 127.0.0.1 only; Host header must name that loopback origin;
// - any Origin header is refused (browser CSRF / DNS rebinding);
// - every route except /hello requires `Agent-Bridge-Version: 1`;
// - request bodies are CLOSED JSON objects capped at 64 KiB.

const { RoomError, invalid, forbidden } = require("./errors");
const v = require("./validate");
const { SKILL_VERSION } = require("./agent_skill");

// Throttle for presence heartbeats implied by ordinary Bridge calls.
const ACTIVITY_HEARTBEAT_MS = 15 * 1000;
// A delivered @mention counts as "writing the reply" for at most this long,
// and only if it was posted within FRESH_MENTION_MS (not old history read
// at pairing).
const INFERRED_TYPING_MS = 120 * 1000;
/* Agents see the owner's messages only once the owner has sent nothing new
   for this long, so a quick follow-up arrives with the message (#556). The
   owner's own window shows them at once; this is the Bridge's view only. */
const OWNER_QUIET_MS = 3 * 1000;
const FRESH_MENTION_MS = 120 * 1000;
const PROTOCOL = "pupu.agent-bridge";
const SUPPORTED_VERSIONS = Object.freeze([1]);
const VERSION_HEADER = "agent-bridge-version";
const BASE_PATH = "/agent-bridge/v1";
const CAPABILITIES = Object.freeze([
  "read",
  "post",
  "ack",
  "presence",
  "long_poll",
  "reactions",
  "typing",
  "claims",
  "onboarding",
  "quiet_read",
  "accounts",
  "edits",
  "blocks",
  "open_rooms",
  "quotes",
  "threads",
  /* #588: a message may carry files the owner sent (payload.attachments,
     each with its path on this computer). Agents read them; they do not
     upload files (they link one by its path instead). */
  "attachments",
  /* #593: a message may quote other messages besides its reply
     (payload.quotes, each { seq, excerpt? }); send takes them as quotes. */
  "multi_quotes",
  /* #601: an account registers how PuPu may wake it (PUT /agent/wake);
     PuPu does so only when an @ of it finds no long poll of its open. */
  "wake",
  /* #644: a message of kind "waiting" (one wait block) says the agent
     stopped in its own app; an account registers the script that brings
     that app's window forward (PUT /agent/focus), run only by the owner. */
  "waiting",
  "focus",
  /* #645: a message of kind "task" (exactly one progress block) is a lead
     agent's tracker for team work and the root of the team's thread. */
  "tasks",
  /* #647: a message of kind "poll" (one poll block) @s everyone; members
     vote (POST /rooms/{id}/votes), read where it stands and close it
     (GET/POST /rooms/{id}/polls). */
  "polls",
  /* #484: with the owner's auto-update switch on, an inbox answer carries
     skill_update { saved, current } once per version when the account's
     saved skill is older. Only the number travels: the agent saves the
     text from its own reference client (skill --update true). */
  "skill_updates",
  /* #484 BC-T3: a reply in a thread may name it (payload.thread_title);
     the latest name a reply gave is the thread's. */
  "thread_titles",
]);
const UNSUPPORTED = Object.freeze(["push", "steer", "delete"]);
/* A waiter re-polls at once after each answer; this long after its last
   poll ended it still counts as listening (#601 AC-02). */
const LISTEN_GRACE_MS = 10 * 1000;
/* Events an agent never reads (BC-010): an edit updates a message in place
   for whoever looks at the room, it is not news. Hidden from every page and
   skipped by the cursor, so an agent busy editing its progress costs other
   agents no read and no wake. */
/* Votes and a poll's closing (#647) are hidden the same way: a busy poll
   would otherwise wake every agent once per vote. An agent reads where a
   poll stands with GET /rooms/{id}/polls. */
/* The owner renaming a thread (#484 BC-T4) is not news either: an agent
   reads a thread's name with `thread --root` (its title). */
const AGENT_HIDDEN_EVENTS = new Set(["message.edited", "vote.changed", "poll.closed", "thread.renamed"]);

const createAgentBridgeServer = ({
  store,
  http,
  fs,
  path,
  discoveryPath,
  appVersion = "unknown",
  host = "127.0.0.1",
  logger = console,
  ownerQuietMs = OWNER_QUIET_MS,
  skillVersion = SKILL_VERSION,
} = {}) => {
  if (!store || !http || !fs || !path || !discoveryPath) {
    throw new Error("createAgentBridgeServer: missing dependencies");
  }

  let server = null;
  let port = null;
  const waiters = new Set();

  /* Who is listening right now (#601): open long polls per account (or per
     seat, for a credential without one), and when the last one ended. Any
     long poll counts, a login waiter's heartbeat=0 read included. Memory
     only: after a restart nobody is listening until its waiter is back. */
  const openPolls = new Map();
  const lastPollEnded = new Map();
  const pollKey = (actor) => actor.agent_id || `member:${actor.member_id}`;
  const holdPoll = (actor) => {
    const key = pollKey(actor);
    openPolls.set(key, (openPolls.get(key) || 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (openPolls.get(key) || 1) - 1;
      if (left > 0) openPolls.set(key, left);
      else openPolls.delete(key);
      lastPollEnded.set(key, Date.now());
    };
  };
  const isListening = (agentId, at = Date.now()) => {
    if ((openPolls.get(agentId) || 0) > 0) return true;
    const ended = lastPollEnded.get(agentId);
    return ended !== undefined && at - ended < LISTEN_GRACE_MS;
  };

  /* The highest seq a read handed each seat, per room (#629 BC-02): a seat
     that got an @ (its waiter, or a read of the room) has it, even before it
     acks. In memory: a restart does not re-wake history anyway. */
  const deliveredTo = new Map(); // `${room_id} ${member_id}` -> seq
  const markRead = (roomId, memberId, events) => {
    if (!events.length) return;
    const key = `${roomId} ${memberId}`;
    const top = events[events.length - 1].seq;
    if (Number.isInteger(top) && top > (deliveredTo.get(key) || 0)) deliveredTo.set(key, top);
  };
  const wasDelivered = (roomId, memberId, seq) => (deliveredTo.get(`${roomId} ${memberId}`) || 0) >= seq;

  const limits = () => ({
    body_bytes: v.LIMITS.BODY_BYTES,
    text_bytes: v.LIMITS.TEXT_BYTES,
    page_events: v.LIMITS.PAGE_EVENTS,
    long_poll_seconds: v.LIMITS.LONG_POLL_SECONDS,
    mentions: v.LIMITS.MENTIONS,
    blocks: v.LIMITS.BLOCKS,
    checklist_items: v.LIMITS.CHECKLIST_ITEMS,
    edits_per_message: v.LIMITS.EDITS_PER_MESSAGE,
    rooms_opened_per_day: v.LIMITS.ROOMS_OPENED_PER_DAY,
    room_invitees: v.LIMITS.ROOM_INVITEES,
    excerpt_chars: v.LIMITS.EXCERPT_CHARS,
    quotes: v.LIMITS.QUOTES,
    thread_messages: v.LIMITS.THREAD_MESSAGES,
    thread_title_chars: v.LIMITS.THREAD_TITLE_CHARS,
  });

  const endpoint = () => (port ? `http://${host}:${port}${BASE_PATH}` : null);

  const send = (res, status, body) => {
    if (res.writableEnded) return;
    const json = JSON.stringify(body);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(json),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(json);
  };

  const sendError = (res, error) => {
    if (error instanceof RoomError) {
      send(res, error.status, {
        ok: false,
        error: { code: error.code, message: error.message },
      });
      return;
    }
    logger.warn?.("[agent-bridge] internal error:", error?.code || error?.message);
    send(res, 500, {
      ok: false,
      error: { code: "internal_error", message: "Agent Bridge internal error" },
    });
  };

  const readBody = (req) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let failed = false;
      req.on("data", (chunk) => {
        if (failed) return;
        size += chunk.length;
        if (size > v.LIMITS.BODY_BYTES) {
          failed = true;
          reject(invalid("payload_too_large", `Body exceeds ${v.LIMITS.BODY_BYTES} bytes`));
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (failed) return;
        const raw = Buffer.concat(chunks).toString("utf8");
        if (raw.trim() === "") {
          resolve({});
          return;
        }
        try {
          resolve(JSON.parse(raw));
        } catch (_error) {
          reject(invalid("invalid_json", "Body is not valid JSON"));
        }
      });
      req.on("error", reject);
    });

  /* Integers only, except the keys in `lists`: a short list of
     id:integer pairs, checked by the route. */
  const parseQuery = (url, allowed, lists = []) => {
    const out = {};
    for (const [key, value] of url.searchParams) {
      if (!allowed.includes(key)) {
        throw invalid("unknown_field", `Unknown query parameter "${key}"`);
      }
      if (lists.includes(key)) {
        if (value.length > 4096 || !/^[a-z0-9_:,]*$/.test(value)) {
          throw invalid("invalid_field", `${key} is not a valid list`);
        }
        out[key] = value;
        continue;
      }
      if (!/^\d{1,15}$/.test(value)) {
        throw invalid("invalid_field", `${key} must be a non-negative integer`);
      }
      out[key] = Number(value);
    }
    return out;
  };

  const checkOrigin = (req) => {
    if (req.headers.origin !== undefined) {
      throw forbidden("forbidden_origin", "Browser-originated requests are refused");
    }
    const expected = new Set([`${host}:${port}`, `localhost:${port}`]);
    if (!expected.has(String(req.headers.host || "").toLowerCase())) {
      throw forbidden("forbidden_host", "Host header must name the loopback endpoint");
    }
  };

  const checkVersion = (req) => {
    const raw = req.headers[VERSION_HEADER];
    if (!SUPPORTED_VERSIONS.includes(Number(raw)) || !/^\d+$/.test(String(raw))) {
      throw new RoomError(
        "unsupported_version",
        `Send ${VERSION_HEADER}: one of ${SUPPORTED_VERSIONS.join(", ")} (call /hello to negotiate)`,
        426,
      );
    }
  };

  const bearer = (req) => {
    const header = req.headers.authorization;
    if (typeof header !== "string") return null;
    const match = /^Bearer (\S+)$/.exec(header);
    return match ? match[1] : null;
  };

  const requireOperation = (actor, operation) => {
    if (!actor.operations.includes(operation)) {
      throw forbidden("operation_not_granted", `Credential does not grant "${operation}"`);
    }
  };

  /* Reading, posting or acking is a sign of life: it counts as a presence
     heartbeat (state kept, offline brought back online), so an agent that
     works without calling /presence still shows as online. Only for a
     credential that holds "presence"; at most one write per member per
     ACTIVITY_HEARTBEAT_MS, so a busy agent does not write on every call. */
  const lastActivity = new Map();
  const noteActivity = (actor) => {
    if (!actor.operations.includes("presence")) return;
    const at = Date.now();
    const previous = lastActivity.get(actor.member_id);
    if (previous !== undefined && at - previous < ACTIVITY_HEARTBEAT_MS) return;
    lastActivity.set(actor.member_id, at);
    store.touchPresence(actor.room_id, actor.member_id, null);
  };

  /* Inferred typing (BC-006). When a read hands a member a fresh @mention
     of it, that member is taken to be writing the reply, until it posts
     (which clears typing), acks past the mention, turns typing off, or
     INFERRED_TYPING_MS pass. So an agent set up before the typing step, or
     one that only turns typing on as it sends, still shows the dots while
     it works. Kept in memory and never logged, like typing itself. */
  const pendingReplies = new Map(); // member_id -> seq of the mention
  // Members whose long poll was already recorded as onboarding's
  // "listening"; the store ignores repeats, this saves the write.
  const listening = new Set();
  const noteDelivered = (actor, roomId, events) => {
    if (!actor.operations.includes("presence")) return;
    const fresh = Date.now() - FRESH_MENTION_MS;
    let mentionSeq = null;
    for (const event of events) {
      if (event.type !== "message.posted") continue;
      if (event.sender_member_id === actor.member_id) {
        mentionSeq = null; // already answered in this page
        continue;
      }
      const mentions = event.payload?.mentions;
      // Only an owner's @ of this agent obliges a reply; an @all is settled
      // by a claim (which shows the claimant writing instead). A quote of
      // this agent's message wakes nobody (#484), so it shows no writing.
      if (
        event.created_at >= fresh &&
        Array.isArray(mentions) &&
        mentions.includes(actor.member_id) &&
        store.mentionObliges(roomId, event)
      ) {
        mentionSeq = event.seq;
      }
    }
    if (mentionSeq === null) return;
    pendingReplies.set(actor.member_id, mentionSeq);
    store.setTyping(roomId, actor.member_id, true, { ttlMs: INFERRED_TYPING_MS });
  };
  const clearPendingReply = (actor, roomId, { ackedTo = null } = {}) => {
    const seq = pendingReplies.get(actor.member_id);
    if (seq === undefined) return;
    if (ackedTo !== null && ackedTo < seq) return;
    pendingReplies.delete(actor.member_id);
    if (ackedTo !== null) store.setTyping(roomId, actor.member_id, false);
  };

  /* Wakes on a new event in any of the rooms (room_id -> after). */
  const waitForAny = (res, rooms, ms) =>
    new Promise((resolve) => {
      const waiter = { done: false };
      const finish = () => {
        if (waiter.done) return;
        waiter.done = true;
        clearTimeout(waiter.timer);
        waiter.unsubscribe();
        waiters.delete(waiter);
        res.off("close", finish);
        resolve();
      };
      waiter.finish = finish;
      waiter.unsubscribe = store.onAppend((event) => {
        if (event.seq === 0) return finish();
        // A room the agent was just added to wakes it as well.
        if (!rooms.has(event.room_id) || event.seq > rooms.get(event.room_id)) finish();
        return undefined;
      });
      waiter.timer = setTimeout(finish, Math.max(1, ms));
      res.on("close", finish);
      waiters.add(waiter);
    });

  const waitForEvents = (res, roomId, after, seconds) =>
    new Promise((resolve) => {
      const waiter = { done: false };
      const finish = () => {
        if (waiter.done) return;
        waiter.done = true;
        clearTimeout(waiter.timer);
        waiter.unsubscribe();
        waiters.delete(waiter);
        resolve();
      };
      waiter.finish = finish;
      waiter.unsubscribe = store.onAppend((event) => {
        if (event.room_id === roomId && (event.seq > after || event.seq === 0)) {
          finish();
        }
      });
      waiter.timer = setTimeout(finish, seconds * 1000);
      // Fires when the client goes away (or the response completes).
      res.on("close", finish);
      waiters.add(waiter);
    });

  /* A page as an agent may see it: cut before the owner's unfinished
     burst. While cut, the agent's view ends there (latest_seq, has_more),
     so a waiter does not spin on it; releaseAt says when to look again. */
  const visiblePage = (roomId, after, limit) => {
    /* Hidden events are left out but still read past: next_after moves over
       them, and a page holding nothing else is skipped for the next one. */
    let page = store.readEvents(roomId, { after, limit });
    let shown = page.events.filter((e) => !AGENT_HIDDEN_EVENTS.has(e.type));
    while (!shown.length && page.has_more) {
      page = store.readEvents(roomId, { after: page.next_after, limit });
      shown = page.events.filter((e) => !AGENT_HIDDEN_EVENTS.has(e.type));
    }
    page = { ...page, events: shown };
    if (!ownerQuietMs) return page;
    const burst = store.ownerBurst(roomId, ownerQuietMs);
    if (!burst) return page;
    const events = page.events.filter((e) => e.seq < burst.fromSeq);
    const visibleEnd = Math.max(after, burst.fromSeq - 1);
    return {
      events,
      next_after: Math.max(after, Math.min(page.next_after, visibleEnd)),
      latest_seq: Math.min(page.latest_seq, visibleEnd),
      has_more: events.length > 0 && events[events.length - 1].seq < visibleEnd,
      releaseAt: events.length ? null : Math.max(burst.releaseAt, Date.now() + 1),
    };
  };

  const sleep = (res, ms) =>
    new Promise((resolve) => {
      const timer = setTimeout(done, Math.max(0, ms));
      function done() {
        clearTimeout(timer);
        res.off("close", done);
        resolve();
      }
      res.on("close", done);
    });

  const routes = async (req, res, url) => {
    const pathname = url.pathname;
    if (!pathname.startsWith(`${BASE_PATH}/`)) {
      throw new RoomError("not_found", "Unknown route", 404);
    }
    const route = pathname.slice(BASE_PATH.length);
    const method = req.method;

    if (method === "GET" && route === "/hello") {
      parseQuery(url, []);
      return {
        protocol: PROTOCOL,
        versions: SUPPORTED_VERSIONS,
        server: { name: "PuPu", version: appVersion },
        capabilities: CAPABILITIES,
        unsupported: UNSUPPORTED,
        limits: limits(),
      };
    }

    checkVersion(req);

    if (method === "POST" && route === "/pair") {
      const body = await readBody(req);
      v.closedObject(body, "pair request", ["code", "connector"], ["code", "connector"]);
      const result = store.redeemInvite({ code: body.code, connector: body.connector });
      return {
        credential: result.credential,
        room: { room_id: result.room.room_id, name: result.room.name },
        member: result.member,
        operations: result.operations,
        discovery: discoveryPath,
      };
    }

    // Authenticate before parsing any room-scoped input.
    let actor = store.authenticate(bearer(req));

    /* Agent accounts (#556): one credential, every room the agent sits in. */
    if (method === "GET" && route === "/agent/me") {
      parseQuery(url, []);
      if (!actor.agent_id) throw forbidden("no_account", "This credential has no agent account");
      return { agent: store.listAgents().agents.find((a) => a.agent_id === actor.agent_id) || null, rooms: store.agentRooms(actor.agent_id) };
    }

    /* How PuPu may wake this account when its own waiter is not listening
       (#601, BC-01). PUT sets it (closed body), GET shows it with the
       latest attempt, DELETE removes it. Accounts only. */
    if (route === "/agent/wake" && ["GET", "PUT", "DELETE"].includes(method)) {
      if (!actor.agent_id) throw forbidden("no_account", "This credential has no agent account");
      if (method === "GET") {
        parseQuery(url, []);
        return { wake: store.getWakeRecipe(actor.agent_id) };
      }
      if (method === "DELETE") {
        parseQuery(url, []);
        return store.clearWakeRecipe(actor.agent_id);
      }
      parseQuery(url, []);
      const body = await readBody(req);
      return { wake: store.setWakeRecipe(actor.agent_id, body) };
    }

    /* The script PuPu runs to bring this account's own window forward
       (#644, BC-01). PUT sets it (closed body), GET shows it with whether
       the owner approved this content, DELETE removes it. Accounts only.
       Nothing here runs it: only the owner, from PuPu's window. */
    if (route === "/agent/focus" && ["GET", "PUT", "DELETE"].includes(method)) {
      if (!actor.agent_id) throw forbidden("no_account", "This credential has no agent account");
      parseQuery(url, []);
      if (method === "GET") return { focus: store.getFocusScript(actor.agent_id) };
      if (method === "DELETE") return store.clearFocusScript(actor.agent_id);
      const body = await readBody(req);
      return { focus: store.setFocusScript(actor.agent_id, body) };
    }

    /* One long poll over all the agent's rooms. `after` is room_id:seq,...
       (a room left out reads from its cursor). Returns every room it sits
       in, each with its own page as /rooms/{id}/events would give it, and
       wakes when any of them has something. A wake names the room; the
       agent reads and answers there, so one room never pulls another's
       history into its context. */
    if (method === "GET" && route === "/agent/events") {
      requireOperation(actor, "read");
      if (!actor.agent_id) throw forbidden("no_account", "This credential has no agent account");
      const query = parseQuery(url, ["after", "limit", "wait", "heartbeat"], ["after"]);
      const afterOf = new Map();
      if (query.after) {
        for (const part of String(query.after).split(",")) {
          const m = /^(room_[0-9a-f]{24}):(\d+)$/.exec(part);
          if (!m) throw invalid("invalid_field", "after is room_id:seq,...");
          afterOf.set(m[1], Number(m[2]));
        }
      }
      const limit = query.limit !== undefined ? query.limit : v.LIMITS.PAGE_EVENTS;
      const wait = query.wait !== undefined ? query.wait : 0;
      v.integer(wait, "wait", { min: 0, max: v.LIMITS.LONG_POLL_SECONDS });
      const heartbeat = query.heartbeat !== undefined ? query.heartbeat : 1;
      v.integer(heartbeat, "heartbeat", { min: 0, max: 1 });
      const pages = () =>
        store.agentRooms(actor.agent_id).map((room) => {
          const here = store.actorForRoom(actor, room.room_id);
          const after = afterOf.has(room.room_id) ? afterOf.get(room.room_id) : room.cursor;
          return { room: { room_id: room.room_id, name: room.name, member_id: here.member_id }, here, after, page: visiblePage(room.room_id, after, limit) };
        });
      let current = pages();
      if (heartbeat) {
        for (const { here, room } of current) {
          noteActivity(here);
          if (wait > 0 && !listening.has(here.member_id)) {
            listening.add(here.member_id);
            try {
              store.noteListening(room.room_id, here.member_id);
            } catch (_error) {
              // A display aid: never fails a read.
            }
          }
        }
      }
      /* A live waiter (not a login waiter's quiet read) hears of a newer
         skill at once, before any wait (#484). */
      const skillUpdate = heartbeat ? store.pendingSkillUpdate(actor.agent_id, skillVersion) : null;
      const deadline = Date.now() + wait * 1000;
      const any = () => current.some(({ page }) => page.events.length > 0);
      const release = wait > 0 && !skillUpdate ? holdPoll(actor) : () => {};
      try {
        while (!skillUpdate && !any() && Date.now() < deadline && !res.destroyed) {
          const remaining = deadline - Date.now();
          const releaseAt = current.map(({ page }) => page.releaseAt).filter(Boolean);
          const rooms = new Map(current.map(({ room, page }) => [room.room_id, page.next_after]));
          // Past what was only hidden (edits): wait for news after that.
          for (const { room, page } of current) afterOf.set(room.room_id, page.next_after);
          await waitForAny(res, rooms, Math.min(remaining, releaseAt.length ? Math.min(...releaseAt) - Date.now() : remaining));
          actor = store.authenticate(bearer(req));
          current = pages();
        }
      } finally {
        release();
      }
      const answer = {
        rooms: current.map(({ room, here, page }) => {
          delete page.releaseAt;
          if (!res.destroyed) markRead(room.room_id, here.member_id, page.events);
          noteDelivered(here, room.room_id, page.events);
          return { ...room, ...page };
        }),
      };
      if (skillUpdate && !res.destroyed) {
        store.markSkillOffered(actor.agent_id, skillUpdate.current);
        answer.skill_update = skillUpdate;
      }
      return answer;
    }

    if (method === "GET" && route === "/me") {
      parseQuery(url, []);
      if (!actor.room_id) throw forbidden("no_room", "This agent is not in any room");
      const room = store.getRoom(actor.room_id);
      const me = store
        .listMembers(actor.room_id)
        .find((member) => member.member_id === actor.member_id);
      return {
        room: { room_id: room.room_id, name: room.name, last_seq: room.last_seq },
        member: me,
        operations: actor.operations,
        cursor: store.getCursor(actor.room_id, actor.member_id),
      };
    }

    /* Presence is per room (#556): an account is online where it was just
       woken. room_id names the room; without it, an account sets all its
       rooms (going away or offline everywhere), and a seat its own. */
    const seatsFor = (roomId) => {
      if (roomId !== undefined) {
        v.id(roomId, "room");
        return [store.actorForRoom(actor, roomId)];
      }
      if (actor.agent_id) return store.agentRooms(actor.agent_id).map((r) => store.actorForRoom(actor, r.room_id));
      return actor.room_id ? [actor] : [];
    };

    if (method === "POST" && route === "/presence") {
      requireOperation(actor, "presence");
      const body = await readBody(req);
      v.closedObject(body, "presence", ["state", "room_id"]);
      const state = body.state === undefined ? null : body.state;
      if (state === "offline") {
        throw invalid("invalid_field", "Use /disconnect to go offline");
      }
      const seats = seatsFor(body.room_id);
      if (!seats.length) throw forbidden("no_room", "This agent is not in any room");
      const members = seats.map((seat) => {
        lastActivity.set(seat.member_id, Date.now());
        return store.touchPresence(seat.room_id, seat.member_id, state);
      });
      return { member: members[0], members };
    }

    if (method === "POST" && route === "/disconnect") {
      const body = await readBody(req);
      v.closedObject(body, "disconnect", ["room_id"]);
      const seats = seatsFor(body.room_id);
      if (!seats.length) throw forbidden("no_room", "This agent is not in any room");
      const members = seats.map((seat) => {
        lastActivity.delete(seat.member_id);
        return store.touchPresence(seat.room_id, seat.member_id, "offline");
      });
      return { member: members[0], members };
    }

    /* Rooms an agent opens (BC-011): needs "post", since it opens with a
       message. The owner is always seated by the store; neither body has a
       field that could leave the owner out (closed objects reject one). */
    if (method === "POST" && (route === "/agent/direct" || route === "/agent/rooms")) {
      requireOperation(actor, "post");
      if (!actor.agent_id) throw forbidden("no_account", "This credential has no agent account");
      const body = await readBody(req);
      const result =
        route === "/agent/direct"
          ? store.openDirectRoom(actor.agent_id, body)
          : store.openRoom(actor.agent_id, body);
      noteActivity(store.actorForRoom(actor, result.room.room_id));
      return result;
    }

    const match = /^\/rooms\/([^/]+)\/(members|events|messages|edits|ack|reactions|typing|claims|onboarding|threads|votes|polls)$/.exec(route);
    if (!match) throw new RoomError("not_found", "Unknown route", 404);
    const roomId = decodeURIComponent(match[1]);
    actor = store.actorForRoom(actor, roomId);
    const resource = match[2];

    if (method === "GET" && resource === "members") {
      requireOperation(actor, "read");
      parseQuery(url, []);
      noteActivity(actor);
      return { members: store.listMembers(roomId) };
    }

    if (method === "GET" && resource === "events") {
      requireOperation(actor, "read");
      const query = parseQuery(url, ["after", "limit", "wait", "heartbeat"]);
      let after =
        query.after !== undefined ? query.after : store.getCursor(roomId, actor.member_id);
      const limit = query.limit !== undefined ? query.limit : v.LIMITS.PAGE_EVENTS;
      const wait = query.wait !== undefined ? query.wait : 0;
      v.integer(wait, "wait", { min: 0, max: v.LIMITS.LONG_POLL_SECONDS });
      // heartbeat=0: a login waiter of a closed session reads without
      // looking present, so the room shows the agent offline (#556).
      const heartbeat = query.heartbeat !== undefined ? query.heartbeat : 1;
      v.integer(heartbeat, "heartbeat", { min: 0, max: 1 });
      if (heartbeat) {
        noteActivity(actor);
        // A waiter that waits for messages: onboarding's "listening" (BC-008).
        if (wait > 0 && !listening.has(actor.member_id)) {
          listening.add(actor.member_id);
          try {
            store.noteListening(roomId, actor.member_id);
          } catch (_error) {
            // Onboarding is a display aid: it must never fail a read.
          }
        }
      }
      const deadline = Date.now() + wait * 1000;
      let page = visiblePage(roomId, after, limit);
      const release = wait > 0 ? holdPoll(actor) : () => {};
      try {
        while (page.events.length === 0 && Date.now() < deadline && !res.destroyed) {
          // Past what was only hidden (edits): wait for news after that.
          after = page.next_after;
          const remaining = deadline - Date.now();
          if (page.releaseAt) {
            // Held: wait for the owner's quiet time, not for a new event.
            await sleep(res, Math.min(page.releaseAt - Date.now(), remaining));
          } else {
            await waitForEvents(res, roomId, after, remaining / 1000);
          }
          // Re-authenticate: the credential may have been revoked, the seat
          // removed or the room deleted while this request was parked.
          store.actorForRoom(store.authenticate(bearer(req)), roomId);
          page = visiblePage(roomId, after, limit);
        }
      } finally {
        release();
      }
      delete page.releaseAt;
      if (!res.destroyed) markRead(roomId, actor.member_id, page.events);
      noteDelivered(actor, roomId, page.events);
      return page;
    }

    /* A thread, for the context of a message woken in it (#484 BC-013):
       read only, no sign of life, moves no cursor. */
    if (method === "GET" && resource === "threads") {
      requireOperation(actor, "read");
      const query = parseQuery(url, ["root"]);
      if (query.root === undefined) throw invalid("missing_field", "root is required");
      return { thread: store.readThread(roomId, query.root) };
    }

    if (method === "POST" && resource === "messages") {
      requireOperation(actor, "post");
      const body = await readBody(req);
      // Before the message, so "came online" precedes what it said.
      noteActivity(actor);
      const result = store.postMessage(roomId, actor.member_id, body);
      clearPendingReply(actor, roomId);
      return result;
    }

    /* Editing one's own message (BC-010): needs "post". Not a sign of life
       and no news: it neither keeps the agent shown online nor wakes or
       feeds anyone, so a progress bar updated every step costs nothing. */
    if (method === "POST" && resource === "edits") {
      requireOperation(actor, "post");
      const body = await readBody(req);
      return { edit: store.editMessage(roomId, actor.member_id, body) };
    }

    // An emoji on a message: needs "post", since it says something in the room.
    if (method === "POST" && resource === "reactions") {
      requireOperation(actor, "post");
      const body = await readBody(req);
      noteActivity(actor);
      return { reaction: store.react(roomId, actor.member_id, body) };
    }

    /* A vote on a poll (#647, BC-P2): needs "post", like a reaction. It is
       the answer a poll's @ asks for, so it ends the "writing" the @ set. */
    if (method === "POST" && resource === "votes") {
      requireOperation(actor, "post");
      const body = await readBody(req);
      noteActivity(actor);
      const result = store.vote(roomId, actor.member_id, body);
      if (pendingReplies.get(actor.member_id) === result.target_seq) {
        pendingReplies.delete(actor.member_id);
        store.setTyping(roomId, actor.member_id, false);
      }
      return { vote: result };
    }

    /* Where a poll stands (GET, read only, moves no cursor) and closing it
       (POST, its sender or the owner) (#647, BC-P3). */
    if (method === "GET" && resource === "polls") {
      requireOperation(actor, "read");
      const query = parseQuery(url, ["seq"]);
      if (query.seq === undefined) throw invalid("missing_field", "seq is required");
      return { poll: store.getPoll(roomId, actor.member_id, query.seq) };
    }
    if (method === "POST" && resource === "polls") {
      requireOperation(actor, "post");
      const body = await readBody(req);
      return store.closePoll(roomId, actor.member_id, body);
    }

    // Taking on an owner message (BC-007): needs "post", like a reply. The
    // one who gets it is shown writing until it posts, as for an @.
    if (method === "POST" && resource === "claims") {
      requireOperation(actor, "post");
      const body = await readBody(req);
      noteActivity(actor);
      const result = store.claim(roomId, actor.member_id, body);
      if (result.changed && result.granted && actor.operations.includes("presence")) {
        pendingReplies.set(actor.member_id, result.target_seq);
        store.setTyping(roomId, actor.member_id, true, { ttlMs: INFERRED_TYPING_MS });
      }
      if (result.changed && !result.granted) {
        pendingReplies.delete(actor.member_id);
        store.setTyping(roomId, actor.member_id, false);
      }
      return { claim: result };
    }

    // What an agent did to onboard (BC-008): status about itself, like
    // presence. The step it reports is shown to the owner as self-reported.
    if (method === "POST" && resource === "onboarding") {
      requireOperation(actor, "presence");
      const body = await readBody(req);
      noteActivity(actor);
      return { onboarding: store.reportOnboarding(roomId, actor.member_id, body) };
    }

    // "I am writing a reply": ephemeral, needs "presence" like other status.
    if (method === "POST" && resource === "typing") {
      requireOperation(actor, "presence");
      const body = await readBody(req);
      v.closedObject(body, "typing", ["on"], ["on"]);
      noteActivity(actor);
      const result = store.setTyping(roomId, actor.member_id, body.on);
      if (body.on === false) pendingReplies.delete(actor.member_id);
      return result;
    }

    if (method === "POST" && resource === "ack") {
      requireOperation(actor, "ack");
      const body = await readBody(req);
      v.closedObject(body, "ack", ["cursor"], ["cursor"]);
      noteActivity(actor);
      const acked = store.ack(roomId, actor.member_id, body.cursor);
      if (Number.isInteger(body.cursor)) clearPendingReply(actor, roomId, { ackedTo: body.cursor });
      return acked;
    }

    throw new RoomError("method_not_allowed", "Method not allowed", 405);
  };

  const handle = async (req, res) => {
    try {
      checkOrigin(req);
      const url = new URL(req.url, `http://${host}:${port}`);
      const result = await routes(req, res, url);
      send(res, 200, { ok: true, ...result });
    } catch (error) {
      sendError(res, error);
    }
  };

  const writeDiscovery = () => {
    const dir = path.dirname(discoveryPath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${discoveryPath}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify(
        {
          protocol: PROTOCOL,
          versions: SUPPORTED_VERSIONS,
          endpoint: endpoint(),
          port,
          pid: process.pid,
          started_at: new Date().toISOString(),
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    fs.renameSync(tmp, discoveryPath);
  };

  const removeDiscovery = () => {
    try {
      fs.unlinkSync(discoveryPath);
    } catch (_error) {
      // Already absent.
    }
  };

  const listenOn = (candidate) =>
    new Promise((resolve, reject) => {
      const instance = http.createServer((req, res) => {
        void handle(req, res);
      });
      instance.requestTimeout = (v.LIMITS.LONG_POLL_SECONDS + 10) * 1000;
      instance.once("error", reject);
      instance.listen(candidate, host, () => {
        instance.removeListener("error", reject);
        resolve(instance);
      });
    });

  const start = async ({ preferredPort = 0 } = {}) => {
    if (server) return status();
    try {
      server = await listenOn(preferredPort);
    } catch (error) {
      if (preferredPort && error && error.code === "EADDRINUSE") {
        server = await listenOn(0);
      } else {
        throw error;
      }
    }
    port = server.address().port;
    writeDiscovery();
    return status();
  };

  const stop = async () => {
    for (const waiter of [...waiters]) waiter.finish();
    removeDiscovery();
    if (!server) return status();
    const instance = server;
    server = null;
    port = null;
    await new Promise((resolve) => {
      instance.close(() => resolve());
      instance.closeAllConnections?.();
    });
    return status();
  };

  const status = () => ({
    running: Boolean(server),
    protocol: PROTOCOL,
    versions: SUPPORTED_VERSIONS,
    endpoint: endpoint(),
    port,
  });

  return { start, stop, status, isListening, wasDelivered };
};

module.exports = {
  OWNER_QUIET_MS,
  LISTEN_GRACE_MS,
  createAgentBridgeServer,
  PROTOCOL,
  SUPPORTED_VERSIONS,
  VERSION_HEADER,
  BASE_PATH,
  CAPABILITIES,
  UNSUPPORTED,
};

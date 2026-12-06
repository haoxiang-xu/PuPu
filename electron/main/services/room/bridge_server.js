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
]);
const UNSUPPORTED = Object.freeze(["push", "steer", "wake", "attachments", "edit", "delete"]);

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
} = {}) => {
  if (!store || !http || !fs || !path || !discoveryPath) {
    throw new Error("createAgentBridgeServer: missing dependencies");
  }

  let server = null;
  let port = null;
  const waiters = new Set();

  const limits = () => ({
    body_bytes: v.LIMITS.BODY_BYTES,
    text_bytes: v.LIMITS.TEXT_BYTES,
    page_events: v.LIMITS.PAGE_EVENTS,
    long_poll_seconds: v.LIMITS.LONG_POLL_SECONDS,
    mentions: v.LIMITS.MENTIONS,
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

  const parseQuery = (url, allowed) => {
    const out = {};
    for (const [key, value] of url.searchParams) {
      if (!allowed.includes(key)) {
        throw invalid("unknown_field", `Unknown query parameter "${key}"`);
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
      // by a claim (which shows the claimant writing instead).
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

  const requireSameRoom = (actor, roomId) => {
    if (roomId !== actor.room_id) {
      throw forbidden("wrong_room", "Credential is not valid for this room");
    }
  };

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
    const page = store.readEvents(roomId, { after, limit });
    if (!ownerQuietMs) return page;
    const burst = store.ownerBurst(roomId, ownerQuietMs);
    if (!burst) return page;
    const events = page.events.filter((e) => e.seq < burst.fromSeq);
    const visibleEnd = Math.max(after, burst.fromSeq - 1);
    return {
      events,
      next_after: events.length ? events[events.length - 1].seq : after,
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
    const actor = store.authenticate(bearer(req));

    if (method === "GET" && route === "/me") {
      parseQuery(url, []);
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

    if (method === "POST" && route === "/presence") {
      requireOperation(actor, "presence");
      const body = await readBody(req);
      v.closedObject(body, "presence", ["state"]);
      lastActivity.set(actor.member_id, Date.now());
      const state = body.state === undefined ? null : body.state;
      if (state === "offline") {
        throw invalid("invalid_field", "Use /disconnect to go offline");
      }
      return { member: store.touchPresence(actor.room_id, actor.member_id, state) };
    }

    if (method === "POST" && route === "/disconnect") {
      const body = await readBody(req);
      v.closedObject(body, "disconnect", []);
      lastActivity.delete(actor.member_id);
      return {
        member: store.touchPresence(actor.room_id, actor.member_id, "offline"),
      };
    }

    const match = /^\/rooms\/([^/]+)\/(members|events|messages|ack|reactions|typing|claims|onboarding)$/.exec(route);
    if (!match) throw new RoomError("not_found", "Unknown route", 404);
    const roomId = decodeURIComponent(match[1]);
    requireSameRoom(actor, roomId);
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
      const after =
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
      while (page.events.length === 0 && Date.now() < deadline && !res.destroyed) {
        const remaining = deadline - Date.now();
        if (page.releaseAt) {
          // Held: wait for the owner's quiet time, not for a new event.
          await sleep(res, Math.min(page.releaseAt - Date.now(), remaining));
        } else {
          await waitForEvents(res, roomId, after, remaining / 1000);
        }
        // Re-authenticate: the credential may have been revoked (or the room
        // deleted) while this request was parked.
        store.authenticate(bearer(req));
        page = visiblePage(roomId, after, limit);
      }
      delete page.releaseAt;
      noteDelivered(actor, roomId, page.events);
      return page;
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

    // An emoji on a message: needs "post", since it says something in the room.
    if (method === "POST" && resource === "reactions") {
      requireOperation(actor, "post");
      const body = await readBody(req);
      noteActivity(actor);
      return { reaction: store.react(roomId, actor.member_id, body) };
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

  return { start, stop, status };
};

module.exports = {
  OWNER_QUIET_MS,
  createAgentBridgeServer,
  PROTOCOL,
  SUPPORTED_VERSIONS,
  VERSION_HEADER,
  BASE_PATH,
  CAPABILITIES,
  UNSUPPORTED,
};

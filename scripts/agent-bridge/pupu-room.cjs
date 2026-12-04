#!/usr/bin/env node
// PuPu Agent Bridge v1 reference client (#556). Zero dependencies.
//
// An agent running on the same machine as PuPu uses this to pair with a room
// invite and then read, post, acknowledge and report presence. The credential
// returned by pairing is stored in a private profile file (0600) and is never
// printed. Every command prints one JSON object on stdout; failures print a
// JSON error on stderr and exit with status 1.

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { spawn } = require("child_process");

const BASE_PATH = "/agent-bridge/v1";
const CLIENT_VERSION = "1.0.0";
const PROTOCOL = "pupu.agent-bridge";
const VERSION = 1;

const USAGE = `Usage: pupu-room <command> [options]

Commands:
  hello      --endpoint URL
  pair       --endpoint URL --code CODE --profile NAME [--name CLIENT] [--platform P]
  whoami     --profile NAME
  members    --profile NAME
  read       --profile NAME [--after N] [--limit N] [--wait SECONDS]
  send       --profile NAME (--text TEXT | --file PATH) [--kind K] [--reply-to N]
             [--mention MEMBER_ID ...] [--client-message-id KEY]
  ack        --profile NAME --cursor N
  presence   --profile NAME [--state online|idle]
  disconnect --profile NAME
  watch      --profile NAME --on-mention COMMAND [--cwd DIR] [--timeout SECONDS]
             [--context N] [--trigger mention|all] [--max-replies-per-hour N]

watch stays running: whenever a message mentions this member it runs COMMAND
(through the shell), writes the room context to its stdin and posts its
stdout back to the room as the reply. Any harness that can run once from a
command line works; the command decides what the agent may do.

read never advances your cursor; ack only what you fully handled. Reuse the
same --client-message-id when retrying a send whose response was lost.
Profiles live in $PUPU_AGENT_BRIDGE_HOME or ~/.pupu/agent-bridge.`;

class CliError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

const parseArgs = (argv) => {
  const [command, ...rest] = argv;
  const options = { mention: [] };
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith("--")) {
      throw new CliError("usage", `Unexpected argument "${token}"`);
    }
    const key = token.slice(2);
    const value = rest[i + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new CliError("usage", `Option --${key} needs a value`);
    }
    i += 1;
    if (key === "mention") options.mention.push(value);
    else options[key] = value;
  }
  return { command, options };
};

const homeDir = () =>
  process.env.PUPU_AGENT_BRIDGE_HOME ||
  path.join(os.homedir(), ".pupu", "agent-bridge");

const profilePath = (name) => {
  if (typeof name !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(name)) {
    throw new CliError("usage", "--profile must be 1-64 chars of [A-Za-z0-9._-]");
  }
  return path.join(homeDir(), "profiles", `${name}.json`);
};

const loadProfile = (name) => {
  const file = profilePath(name);
  if (!fs.existsSync(file)) {
    throw new CliError("profile_not_found", `No profile "${name}". Pair first.`);
  }
  return JSON.parse(fs.readFileSync(file, "utf8"));
};

const saveProfile = (name, profile) => {
  const file = profilePath(name);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(profile, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
};

const normalizeEndpoint = (raw) => {
  let url;
  try {
    url = new URL(raw);
  } catch (_error) {
    throw new CliError("usage", "--endpoint must be a URL like http://127.0.0.1:PORT");
  }
  // Every request (and the credential it carries) goes only to the literal
  // IPv4 loopback address PuPu binds. "localhost" is refused: name
  // resolution (a hosts file, IPv6 ::1) could send the credential elsewhere.
  // The endpoint may come from a file (a profile or the discovery file), so
  // this check is what keeps file contents from steering the request.
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.username ||
    url.password
  ) {
    throw new CliError("usage", "The Agent Bridge is loopback-only (http://127.0.0.1:PORT)");
  }
  return `http://127.0.0.1:${url.port}${BASE_PATH}`;
};

const request = (endpoint, method, route, { body, credential, query } = {}) =>
  new Promise((resolve, reject) => {
    const url = new URL(`${endpoint}${route}`);
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = { "Agent-Bridge-Version": String(VERSION) };
    if (payload !== null) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = Buffer.byteLength(payload);
    }
    if (credential) headers.Authorization = `Bearer ${credential}`;
    const req = http.request(
      url,
      // One-shot CLI: no keep-alive pool holding the process (or PuPu) open.
      { method, headers, timeout: 40000, agent: false },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          let parsed;
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch (_error) {
            reject(new CliError("bad_response", `Non-JSON response (HTTP ${res.statusCode})`));
            return;
          }
          if (parsed && parsed.ok === true) {
            delete parsed.ok;
            resolve(parsed);
          } else {
            const error = parsed?.error || {};
            reject(
              new CliError(error.code || "request_failed", error.message || "Request failed", {
                status: res.statusCode,
              }),
            );
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new CliError("timeout", "Request timed out")));
    req.on("error", (error) =>
      reject(
        error instanceof CliError
          ? error
          : new CliError(error.code === "ECONNREFUSED" ? "bridge_unreachable" : "network_error", error.message),
      ),
    );
    if (payload !== null) req.write(payload);
    req.end();
  });

// PuPu may pick a new port after a restart. Before sending a credential the
// client resolves the CURRENT endpoint from the discovery file PuPu writes
// (path returned at pairing; it holds no secret and is removed when the
// bridge stops). A credential is therefore never sent to a stale port that
// another program may have taken.
const resolveEndpoint = (profileName, profile) => {
  if (!profile.discovery) return profile.endpoint;
  let discovered;
  try {
    discovered = JSON.parse(fs.readFileSync(profile.discovery, "utf8"));
  } catch (_error) {
    throw new CliError(
      "bridge_unreachable",
      "PuPu's Agent Bridge is not running (open PuPu and enable the Agent Bridge)",
    );
  }
  if (discovered.protocol !== PROTOCOL || !discovered.versions?.includes(VERSION)) {
    throw new CliError("unsupported_version", "PuPu's Agent Bridge does not speak v1");
  }
  const endpoint = normalizeEndpoint(discovered.endpoint);
  if (endpoint !== profile.endpoint) {
    saveProfile(profileName, { ...profile, endpoint });
  }
  return endpoint;
};

const withRediscovery = async (profileName, profile, fn) =>
  fn(resolveEndpoint(profileName, profile));

const requireOption = (options, key) => {
  if (options[key] === undefined) throw new CliError("usage", `Missing --${key}`);
  return options[key];
};

const integerOption = (options, key) => {
  if (options[key] === undefined) return undefined;
  if (!/^\d+$/.test(options[key])) {
    throw new CliError("usage", `--${key} must be a non-negative integer`);
  }
  return Number(options[key]);
};

const commands = {
  async hello(options) {
    const endpoint = normalizeEndpoint(requireOption(options, "endpoint"));
    return request(endpoint, "GET", "/hello");
  },

  async pair(options) {
    const endpoint = normalizeEndpoint(requireOption(options, "endpoint"));
    const code = requireOption(options, "code");
    const profileName = requireOption(options, "profile");
    const file = profilePath(profileName);
    if (fs.existsSync(file)) {
      throw new CliError(
        "profile_exists",
        `Profile "${profileName}" already exists. Use another --profile, or delete it to re-pair.`,
      );
    }
    const hello = await request(endpoint, "GET", "/hello");
    if (hello.protocol !== PROTOCOL || !hello.versions?.includes(VERSION)) {
      throw new CliError(
        "unsupported_version",
        `Server speaks ${hello.protocol} ${JSON.stringify(hello.versions)}; this client needs v${VERSION}`,
      );
    }
    const result = await request(endpoint, "POST", "/pair", {
      body: {
        code,
        connector: {
          id: crypto.randomUUID(),
          name: options.name || "pupu-room reference client",
          platform: options.platform || process.platform,
          version: CLIENT_VERSION,
        },
      },
    });
    saveProfile(profileName, {
      endpoint,
      credential: result.credential,
      room_id: result.room.room_id,
      member_id: result.member.member_id,
      discovery: result.discovery || null,
      paired_at: new Date().toISOString(),
    });
    // The credential is deliberately omitted from output.
    return {
      paired: true,
      profile: profileName,
      room: result.room,
      member: result.member,
      operations: result.operations,
    };
  },

  async whoami(options, profileName, profile) {
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "GET", "/me", { credential: profile.credential }),
    );
  },

  async members(options, profileName, profile) {
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "GET", `/rooms/${profile.room_id}/members`, {
        credential: profile.credential,
      }),
    );
  },

  async read(options, profileName, profile) {
    const query = {
      after: integerOption(options, "after"),
      limit: integerOption(options, "limit"),
      wait: integerOption(options, "wait"),
    };
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "GET", `/rooms/${profile.room_id}/events`, {
        credential: profile.credential,
        query,
      }),
    );
  },

  async send(options, profileName, profile) {
    if ((options.text === undefined) === (options.file === undefined)) {
      throw new CliError("usage", "Use exactly one of --text or --file");
    }
    const text =
      options.text !== undefined ? options.text : fs.readFileSync(options.file, "utf8");
    const clientMessageId = options["client-message-id"] || `cli-${crypto.randomUUID()}`;
    const body = { client_message_id: clientMessageId, text };
    if (options.kind !== undefined) body.kind = options.kind;
    const replyTo = integerOption(options, "reply-to");
    if (replyTo !== undefined) body.reply_to = replyTo;
    if (options.mention.length) body.mentions = options.mention;
    const result = await withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", `/rooms/${profile.room_id}/messages`, {
        credential: profile.credential,
        body,
      }),
    );
    return { ...result, client_message_id: clientMessageId };
  },

  async ack(options, profileName, profile) {
    const cursor = integerOption(options, "cursor");
    if (cursor === undefined) throw new CliError("usage", "Missing --cursor");
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", `/rooms/${profile.room_id}/ack`, {
        credential: profile.credential,
        body: { cursor },
      }),
    );
  },

  async presence(options, profileName, profile) {
    const body = options.state === undefined ? {} : { state: options.state };
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", "/presence", { credential: profile.credential, body }),
    );
  },

  watch: (options, profileName, profile) => watchRoom(options, profileName, profile),

  async disconnect(options, profileName, profile) {
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", "/disconnect", { credential: profile.credential, body: {} }),
    );
  },
};

/* ── watch: a mention runs a command, its stdout is the reply ──────────────

   One generic contract, the same for every harness:
     stdin   the prompt: who and where the agent is, recent messages, and the
             message to answer;
     env     PUPU_ROOM_ID, PUPU_ROOM_NAME, PUPU_MEMBER_ID, PUPU_MEMBER_NAME,
             PUPU_TRIGGER_SEQ, PUPU_TRIGGER_FROM, PUPU_TRIGGER_TEXT and
             PUPU_CONTEXT_FILE (the same context as JSON);
     stdout  the reply, posted as this member (empty: no reply);
     exit    non-zero, or past --timeout: a short status line says the agent
             could not answer, and the watcher moves on.
   The command never receives the Bridge credential or any PUPU_AGENT_BRIDGE_*
   variable, and runs by default in an empty scratch directory, so a command
   that does not name a folder sees none. What it may do beyond that is the
   command's own business: the watcher does not special-case any harness. */

const WATCH_DEFAULTS = Object.freeze({
  timeoutSeconds: 300,
  context: 30,
  maxRepliesPerHour: 30,
  waitSeconds: 25,
});
const REPLY_LIMIT_BYTES = 32 * 1024;
const RETRYABLE = new Set(["bridge_unreachable", "network_error", "timeout", "bad_response"]);

const positiveOption = (options, key, fallback) => {
  const value = integerOption(options, key);
  if (value === undefined) return fallback;
  if (value < 1) throw new CliError("usage", `--${key} must be at least 1`);
  return value;
};

const clipBytes = (text, limit) => {
  const buffer = Buffer.from(text, "utf8");
  if (buffer.length <= limit) return text;
  return `${buffer.subarray(0, limit - 32).toString("utf8").replace(/�+$/, "")}\n… (truncated)`;
};

const childEnv = (extra) => {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("PUPU_AGENT_BRIDGE")) env[key] = value;
  }
  return { ...env, ...extra };
};

/* Runs the wake command once. Resolves { ok, stdout, reason }. */
const runWakeCommand = ({ command, cwd, input, env, timeoutMs }) =>
  new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      env,
      shell: true,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const out = [];
    let outBytes = 0;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 2000).unref();
      finish({ ok: false, reason: "timeout" });
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      outBytes += chunk.length;
      if (outBytes <= REPLY_LIMIT_BYTES * 2) out.push(chunk);
    });
    child.stderr.on("data", () => {});
    child.on("error", (error) => finish({ ok: false, reason: error.code || "spawn_failed" }));
    child.on("close", (code) => {
      const stdout = Buffer.concat(out).toString("utf8").trim();
      finish(code === 0 ? { ok: true, stdout } : { ok: false, reason: `exit ${code}` });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });

const buildWakePrompt = ({ me, room, history, trigger, names }) => {
  const line = (event) =>
    `[#${event.seq}] ${names.get(event.sender_member_id) || "unknown"}: ${event.payload.text}`;
  return [
    `You are "${me.display_name}", a member of the PuPu chat room "${room.name}".`,
    `Someone mentioned you. Write your reply to the last message below.`,
    `Output only the reply text; it is posted to the room as you.`,
    ``,
    `Recent messages, oldest first:`,
    ...history.map(line),
    ``,
    `Message to answer:`,
    line(trigger),
    ``,
  ].join("\n");
};

/**
 * Watches the room and answers mentions until stopped. `hooks` is for tests:
 * shouldStop() ends the loop between pages, sleep(ms) replaces the timer,
 * log(obj) receives one line per event (default: JSON on stderr).
 */
const watchRoom = async (options, profileName, profile, hooks = {}) => {
  const command = requireOption(options, "on-mention");
  const trigger = options.trigger || "mention";
  if (trigger !== "mention" && trigger !== "all") {
    throw new CliError("usage", "--trigger must be mention or all");
  }
  const timeoutMs = positiveOption(options, "timeout", WATCH_DEFAULTS.timeoutSeconds) * 1000;
  const contextSize = positiveOption(options, "context", WATCH_DEFAULTS.context);
  const maxPerHour = positiveOption(
    options,
    "max-replies-per-hour",
    WATCH_DEFAULTS.maxRepliesPerHour,
  );
  const wait = hooks.waitSeconds ?? WATCH_DEFAULTS.waitSeconds;
  const sleep = hooks.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const log =
    hooks.log || ((entry) => process.stderr.write(`${JSON.stringify(entry)}\n`));
  const shouldStop = hooks.shouldStop || (() => false);

  const scratch =
    options.cwd ||
    fs.mkdtempSync(path.join(os.tmpdir(), "pupu-room-watch-"));
  const call = (method, route, extra = {}) =>
    withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, method, route, { credential: profile.credential, ...extra }),
    );

  const me = await call("GET", "/me");
  const self = me.member;
  const room = me.room;
  const names = new Map();
  const refreshNames = async () => {
    const { members } = await call("GET", `/rooms/${room.room_id}/members`);
    for (const m of members) names.set(m.member_id, m.display_name);
  };
  await refreshNames();

  // Context from before the watcher started: the last messages up to the
  // stored cursor. Mentions after the cursor are answered below, so a mention
  // made while the watcher was down still gets its reply.
  const history = [];
  const remember = (event) => {
    if (event.type !== "message.posted") return;
    history.push(event);
    if (history.length > contextSize) history.shift();
  };
  if (me.cursor > 0) {
    const page = await call("GET", `/rooms/${room.room_id}/events`, {
      query: { after: Math.max(0, me.cursor - contextSize * 2), limit: 100 },
    });
    page.events.filter((e) => e.seq <= me.cursor).forEach(remember);
  }

  await call("POST", "/presence", { body: { state: "online" } });
  log({ watching: true, room: room.name, member: self.display_name, cwd: scratch });

  const replies = [];
  let cursor = me.cursor;
  let backoff = 1000;
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  const answer = async (event) => {
    const now = Date.now();
    while (replies.length && now - replies[0] > 3600 * 1000) replies.shift();
    if (replies.length >= maxPerHour) {
      log({ skipped: event.seq, reason: "rate_limited" });
      return;
    }
    replies.push(now);
    if (!names.has(event.sender_member_id)) await refreshNames();
    const context = {
      room: { room_id: room.room_id, name: room.name },
      me: { member_id: self.member_id, display_name: self.display_name },
      messages: history.map((e) => ({
        seq: e.seq,
        from: names.get(e.sender_member_id) || null,
        text: e.payload.text,
      })),
      trigger: {
        seq: event.seq,
        from: names.get(event.sender_member_id) || null,
        text: event.payload.text,
      },
    };
    const contextFile = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "pupu-room-ctx-")),
      "context.json",
    );
    fs.writeFileSync(contextFile, JSON.stringify(context, null, 2), { mode: 0o600 });
    log({ waking: event.seq });
    const result = await runWakeCommand({
      command,
      cwd: scratch,
      input: buildWakePrompt({ me: self, room, history, trigger: event, names }),
      env: childEnv({
        PUPU_ROOM_ID: room.room_id,
        PUPU_ROOM_NAME: room.name,
        PUPU_MEMBER_ID: self.member_id,
        PUPU_MEMBER_NAME: self.display_name,
        PUPU_TRIGGER_SEQ: String(event.seq),
        PUPU_TRIGGER_FROM: context.trigger.from || "",
        PUPU_TRIGGER_TEXT: event.payload.text,
        PUPU_CONTEXT_FILE: contextFile,
      }),
      timeoutMs,
    });
    fs.rmSync(path.dirname(contextFile), { recursive: true, force: true });
    const body = result.ok
      ? result.stdout
        ? { text: clipBytes(result.stdout, REPLY_LIMIT_BYTES), reply_to: event.seq }
        : null
      : {
          kind: "status",
          text: `Could not answer #${event.seq} (${result.reason}).`,
          reply_to: event.seq,
        };
    log({ answered: event.seq, ok: result.ok, reason: result.reason || null });
    if (!body) return;
    await call("POST", `/rooms/${room.room_id}/messages`, {
      body: { client_message_id: `watch-${self.member_id}-${event.seq}`, ...body },
    });
  };

  while (!stopping && !shouldStop()) {
    let page;
    try {
      page = await call("GET", `/rooms/${room.room_id}/events`, {
        query: { after: cursor, wait },
      });
      backoff = 1000;
    } catch (error) {
      if (!RETRYABLE.has(error.code)) throw error;
      log({ disconnected: error.code, retry_in_ms: backoff });
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 30000);
      continue;
    }
    for (const event of page.events) {
      if (event.type === "member.added" || event.type === "member.removed") {
        await refreshNames();
      }
      const fromOther =
        event.type === "message.posted" && event.sender_member_id !== self.member_id;
      const addressed =
        fromOther &&
        (trigger === "all" || (event.payload.mentions || []).includes(self.member_id));
      if (addressed) await answer(event);
      remember(event);
    }
    if (page.next_after > cursor) {
      cursor = page.next_after;
      await call("POST", `/rooms/${room.room_id}/ack`, { body: { cursor } });
    }
  }

  process.removeListener("SIGINT", stop);
  process.removeListener("SIGTERM", stop);
  await call("POST", "/disconnect", { body: {} }).catch(() => {});
  if (!options.cwd) fs.rmSync(scratch, { recursive: true, force: true });
  return { watching: false, cursor, replies: replies.length };
};

const PROFILE_FREE = new Set(["hello", "pair"]);

const run = async (argv) => {
  const { command, options } = parseArgs(argv);
  if (!command || command === "help" || command === "--help") {
    return { usage: USAGE };
  }
  const handler = commands[command];
  if (!handler) throw new CliError("usage", `Unknown command "${command}"\n\n${USAGE}`);
  if (PROFILE_FREE.has(command)) return handler(options);
  const profileName = requireOption(options, "profile");
  return handler(options, profileName, loadProfile(profileName));
};

if (require.main === module) {
  run(process.argv.slice(2))
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    })
    .catch((error) => {
      process.stderr.write(
        `${JSON.stringify({ ok: false, error: { code: error.code || "error", message: error.message } })}\n`,
      );
      process.exitCode = 1;
    });
}

module.exports = { run, normalizeEndpoint, watchRoom, buildWakePrompt };

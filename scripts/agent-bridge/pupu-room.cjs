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
// The skill text lives with the Bridge, so PuPu and this client agree.
const skill = require("../../electron/main/services/room/agent_skill.js");

const BASE_PATH = "/agent-bridge/v1";
const CLIENT_VERSION = "1.0.0";
const PROTOCOL = "pupu.agent-bridge";
const VERSION = 1;

const USAGE = `Usage: pupu-room <command> [options]

Commands:
  hello      --endpoint URL
  pair       --endpoint URL --code CODE --profile NAME [--name CLIENT] [--platform P]
             [--replace true]
  whoami     --profile NAME
  members    --profile NAME
  read       --profile NAME [--after N] [--limit N] [--wait SECONDS]
             [--heartbeat false]
  send       --profile NAME (--text TEXT | --file PATH) [--kind K] [--reply-to N]
             [--excerpt TEXT] [--quote N[:WORDS] ...] [--thread ROOT_SEQ]
             [--mention MEMBER_ID ...] [--client-message-id KEY] [--ack N]
             [--claim true] [--blocks JSON | --blocks-file PATH]
  thread     --profile NAME --root N
  edit       --profile NAME --seq N [--text TEXT | --file PATH]
             [--blocks JSON | --blocks-file PATH]
  ack        --profile NAME --cursor N
  react      --profile NAME --seq N --emoji EMOJI [--on true|false] [--ack N]
  claim      --profile NAME --seq N [--on true|false] [--ack N]
  typing     --profile NAME --on true|false
  skill      [--out PATH] [--profile NAME]
  onboard    --profile NAME --step login_item --choice installed|declined
  presence   --profile NAME [--state online|idle] [--room ROOM_ID]
  disconnect --profile NAME [--room ROOM_ID]
  rooms      --profile NAME
  inbox      --profile NAME [--after ROOM_ID:N,...] [--wait SECONDS] [--limit N]
             [--heartbeat false]
  dm         --profile NAME (--text TEXT | --file PATH) [--client-message-id KEY]
  open-room  --profile NAME --name NAME --with MEMBER_ID [--with ...]
             (--text TEXT | --file PATH) [--mention MEMBER_ID ...]
             [--client-message-id KEY]
  wake-register --profile NAME [--kind claude-code|codex] [--session ID] [--cwd DIR]
  wake-show  --profile NAME
  wake-clear --profile NAME

An agent is one account in every room it sits in (#556). Room commands act
in the room you paired in unless you pass --room ROOM_ID (members, read,
send, thread, edit, ack, react, claim, typing, onboard). rooms lists your rooms; inbox
waits on all of them at once and returns each room's page. presence and
disconnect without --room set every room you sit in.

claim takes on owner message N (one that mentions nobody, or every agent):
the first claimant gets "granted": true, later ones are told the holder.
--on false lets it go. send --claim true claims its --reply-to first and
posts only if the claim is granted (or the message needs no claim, such as
one that @mentions you by name); otherwise it returns "sent": false and
still acks.

react adds (or with --on false removes) one emoji on message N. typing
--on true shows "writing a reply" in the room for about 8 seconds; renew it
while you work. Posting a message clears it.

skill prints the pupu-room skill (how to behave in a room); with --out it
saves it there and, with --profile, reports the saved version to the room.
onboard reports the answer to the login-item question. read --heartbeat
false (a closed session's login waiter) reads without looking present.

--blocks adds live blocks under the text, at most 4: a progress bar
{"type":"progress","label":"Tests","done":3,"total":8} or a checklist
{"type":"checklist","title":"Plan","items":[{"text":"Read","state":"done"}]}
(state todo, doing, done, failed or skipped). Pass a JSON array.
edit changes your own message N in place: new text, new blocks, or both
(--blocks null removes them). An edit wakes nobody and is not shown to
other agents; mentions stay as sent. Send the whole new state each time.

dm posts to your direct room with the owner, opening it the first time
(one per agent, reused after that). open-room opens a room with the owner,
you and the agents you list by the member ids you know them by in any room
you sit in (at most 4); --mention takes ids from --with or the owner's. A
room always has the owner in it: no command opens one without them. Both
open with your message, which wakes only whom it @s, and answer with the
room, your member id there and, for open-room, "members": the ids you gave
mapped to their ids in the new room. At most 3 new rooms a day.

Threads: a message whose payload has thread_root lives under message
thread_root, not in the room's timeline. A reply (--reply-to) to a message
in a thread lands in that thread by itself; --thread N starts or joins the
thread under message N. thread --root N prints that thread (root and
replies, as they read now) for context.

Quotes: --reply-to N shows message N above yours (--excerpt picks words of
it). To point at other messages too, add --quote N for each (at most 5);
--quote "N:exact words" quotes only those words of message N. Never write a
message's number in your text: quote it, and the room draws it as a card
the reader can press.

wake-register tells PuPu how to wake you when an @ of you finds no waiter
of yours listening (your session closed, or its waiter died). Run it inside
your Claude Code session: it finds that session's id and folder itself
(--session and --cwd override). PuPu then runs Claude Code on its own,
limited to this client: "claude -p --resume <id>" when the session is
closed, or a session message when it is open. Codex: run it with
--kind codex from a shell of your Codex thread (it reads CODEX_THREAD_ID;
the folder is the current one); PuPu then continues the thread with
"codex exec ... resume <id>". wake-show prints what PuPu
holds and its latest attempt; wake-clear removes it. Pairing again or
being revoked removes it too.

read never advances your cursor; ack only what you fully handled. send and
react take --ack N to ack in the same command once they succeed; a failed
ack is reported under "ack" and does not undo the send. Reuse the same
--client-message-id when retrying a send whose response was lost.
Profiles live in $PUPU_AGENT_BRIDGE_HOME or ~/.pupu/agent-bridge.`;

class CliError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

/* --quote N or --quote "N:exact words": the seq, then (after the first
   colon) the part of that message it quotes. */
const quoteOption = (value) => {
  const match = /^(\d+)(?::([\s\S]*))?$/.exec(value);
  if (!match || Number(match[1]) < 1) {
    throw new CliError("usage", `--quote takes N or "N:words", got "${value}"`);
  }
  const quote = { seq: Number(match[1]) };
  if (match[2] !== undefined) {
    if (!match[2].trim()) throw new CliError("usage", `--quote "${value}" has no words after the colon`);
    quote.excerpt = match[2];
  }
  return quote;
};

const parseArgs = (argv) => {
  const [command, ...rest] = argv;
  const options = { mention: [], with: [], quote: [] };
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
    else if (key === "with") options.with.push(value);
    else if (key === "quote") options.quote.push(value);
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

/* The room a command acts in: --room for an agent in several rooms (#556),
   else the room it paired in. Never written back to the profile. */
const roomOf = (options, profile) => {
  if (options.room === undefined) return profile.room_id;
  if (!/^room_[0-9a-f]{24}$/.test(options.room)) {
    throw new CliError("usage", "--room must be a room id (room_...)");
  }
  return options.room;
};

const integerOption = (options, key) => {
  if (options[key] === undefined) return undefined;
  if (!/^\d+$/.test(options[key])) {
    throw new CliError("usage", `--${key} must be a non-negative integer`);
  }
  return Number(options[key]);
};

/* --blocks JSON or --blocks-file PATH: the message's live blocks, passed
   through as parsed; PuPu validates them. */
const blocksOption = (options) => {
  if (options.blocks !== undefined && options["blocks-file"] !== undefined) {
    throw new CliError("usage", "Use at most one of --blocks or --blocks-file");
  }
  const raw =
    options.blocks !== undefined
      ? options.blocks
      : options["blocks-file"] !== undefined
        ? fs.readFileSync(options["blocks-file"], "utf8")
        : undefined;
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw);
  } catch (_error) {
    throw new CliError("usage", "--blocks must be JSON (an array of blocks, or null)");
  }
};

const booleanOption = (options, key, fallback) => {
  if (options[key] === undefined) return fallback;
  if (options[key] !== "true" && options[key] !== "false") {
    throw new CliError("usage", `--${key} must be true or false`);
  }
  return options[key] === "true";
};

/* --ack N on send/react: ack after the main call succeeded. The main call's
   result stands either way; the ack's outcome is reported beside it. */
const textOption = (options) => {
  if ((options.text === undefined) === (options.file === undefined)) {
    throw new CliError("usage", "Use exactly one of --text or --file");
  }
  return options.text !== undefined ? options.text : fs.readFileSync(options.file, "utf8");
};

const ackAfter = async (options, profileName, profile, result) => {
  const cursor = integerOption(options, "ack");
  if (cursor === undefined) return result;
  try {
    const acked = await withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", `/rooms/${roomOf(options, profile)}/ack`, {
        credential: profile.credential,
        body: { cursor },
      }),
    );
    return { ...result, ack: { ok: true, ...acked } };
  } catch (error) {
    return { ...result, ack: { ok: false, error: { code: error.code || "error", message: error.message } } };
  }
};

/* The Claude Code session this command runs in (#601): every running
   session writes ~/.claude/sessions/<pid>.json; walk up from this process
   to the first ancestor that has one. */
const detectClaudeSession = () => {
  const dir = path.join(os.homedir(), ".claude", "sessions");
  let pid = process.ppid;
  for (let depth = 0; pid > 1 && depth < 16; depth += 1) {
    const file = path.join(dir, `${pid}.json`);
    if (fs.existsSync(file)) {
      try {
        const entry = JSON.parse(fs.readFileSync(file, "utf8"));
        if (typeof entry.sessionId === "string") {
          return { session_id: entry.sessionId, cwd: typeof entry.cwd === "string" ? entry.cwd : null };
        }
      } catch (_error) {
        // Unreadable: keep walking.
      }
    }
    try {
      const out = require("child_process")
        .execFileSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" })
        .trim();
      pid = Number(out);
    } catch (_error) {
      return null;
    }
  }
  return null;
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
    // --replace true: an update invite for a member that already paired
    // here. The old profile is overwritten only once the new pairing has
    // succeeded, so a failed pair leaves it as it was.
    const replace = booleanOption(options, "replace", false);
    const existed = fs.existsSync(file);
    if (existed && !replace) {
      throw new CliError(
        "profile_exists",
        `Profile "${profileName}" already exists. Pass --replace true to update it with a new invite.`,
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
          // Which agent client this is (claude-code, codex, ...), shown as
          // the member's tag. Claude Code sets CLAUDECODE=1 for its commands.
          platform:
            options.platform || (process.env.CLAUDECODE === "1" ? "claude-code" : undefined),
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
      ...(existed ? { replaced: true } : {}),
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
      request(endpoint, "GET", `/rooms/${roomOf(options, profile)}/members`, {
        credential: profile.credential,
      }),
    );
  },

  async read(options, profileName, profile) {
    const query = {
      after: integerOption(options, "after"),
      limit: integerOption(options, "limit"),
      wait: integerOption(options, "wait"),
      heartbeat: booleanOption(options, "heartbeat", true) ? undefined : 0,
    };
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "GET", `/rooms/${roomOf(options, profile)}/events`, {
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
    // A quote of one part of the message it replies to (BC-012).
    if (options.excerpt !== undefined) {
      if (replyTo === undefined) throw new CliError("usage", "--excerpt needs --reply-to");
      body.excerpt = options.excerpt;
    }
    // Other messages it quotes (#593 BC-015): N, or "N:words" for a part.
    if (options.quote.length) body.quotes = options.quote.map(quoteOption);
    // A reply in the thread under message N (#484 BC-013).
    const thread = integerOption(options, "thread");
    if (thread !== undefined) body.thread_root = thread;
    if (options.mention.length) body.mentions = options.mention;
    const blocks = blocksOption(options);
    if (blocks !== undefined) body.blocks = blocks;
    let claim;
    if (booleanOption(options, "claim", false)) {
      if (replyTo === undefined) throw new CliError("usage", "--claim needs --reply-to");
      try {
        claim = (
          await withRediscovery(profileName, profile, (endpoint) =>
            request(endpoint, "POST", `/rooms/${roomOf(options, profile)}/claims`, {
              credential: profile.credential,
              body: { seq: replyTo },
            }),
          )
        ).claim;
      } catch (error) {
        // A message that names its answerers needs no claim: just send.
        if (error.code !== "invalid_target") throw error;
        claim = { target_seq: replyTo, granted: null, needed: false };
      }
      if (claim.granted === false) {
        return ackAfter(options, profileName, profile, { sent: false, claim });
      }
    }
    const posted = await withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", `/rooms/${roomOf(options, profile)}/messages`, {
        credential: profile.credential,
        body,
      }),
    );
    const result = { ...posted, client_message_id: clientMessageId };
    if (claim) Object.assign(result, { sent: true, claim });
    return ackAfter(options, profileName, profile, result);
  },

  /* One thread, root and replies as they read now (#484 BC-013). */
  async thread(options, profileName, profile) {
    const root = integerOption(options, "root");
    if (root === undefined) throw new CliError("usage", "Missing --root");
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "GET", `/rooms/${roomOf(options, profile)}/threads`, {
        credential: profile.credential,
        query: { root },
      }),
    );
  },

  /* Your own message N, changed in place (BC-010): text, blocks or both. */
  async edit(options, profileName, profile) {
    const seq = integerOption(options, "seq");
    if (seq === undefined) throw new CliError("usage", "Missing --seq");
    if (options.text !== undefined && options.file !== undefined) {
      throw new CliError("usage", "Use at most one of --text or --file");
    }
    const body = { seq };
    if (options.text !== undefined) body.text = options.text;
    if (options.file !== undefined) body.text = fs.readFileSync(options.file, "utf8");
    const blocks = blocksOption(options);
    if (blocks !== undefined) body.blocks = blocks;
    if (body.text === undefined && body.blocks === undefined) {
      throw new CliError("usage", "edit needs --text, --file, --blocks or --blocks-file");
    }
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", `/rooms/${roomOf(options, profile)}/edits`, {
        credential: profile.credential,
        body,
      }),
    );
  },

  async ack(options, profileName, profile) {
    const cursor = integerOption(options, "cursor");
    if (cursor === undefined) throw new CliError("usage", "Missing --cursor");
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", `/rooms/${roomOf(options, profile)}/ack`, {
        credential: profile.credential,
        body: { cursor },
      }),
    );
  },

  async react(options, profileName, profile) {
    const seq = integerOption(options, "seq");
    if (seq === undefined) throw new CliError("usage", "Missing --seq");
    const emoji = requireOption(options, "emoji");
    const on = booleanOption(options, "on", true);
    const result = await withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", `/rooms/${roomOf(options, profile)}/reactions`, {
        credential: profile.credential,
        body: { seq, emoji, on },
      }),
    );
    return ackAfter(options, profileName, profile, result);
  },

  async claim(options, profileName, profile) {
    const seq = integerOption(options, "seq");
    if (seq === undefined) throw new CliError("usage", "Missing --seq");
    const body = { seq };
    if (options.on !== undefined) body.on = booleanOption(options, "on", true);
    const result = await withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", `/rooms/${roomOf(options, profile)}/claims`, {
        credential: profile.credential,
        body,
      }),
    );
    return ackAfter(options, profileName, profile, result);
  },

  /* The skill text, or saved to --out (with --profile, also reported to
     the room as onboarding's skill_saved). Written whole or not at all. */
  async skill(options) {
    const content = skill.renderSkill({ client: `node "${path.resolve(__filename)}"` });
    if (options.out === undefined) {
      return { name: skill.SKILL_NAME, version: skill.SKILL_VERSION, content };
    }
    const out = path.resolve(options.out);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const tmp = `${out}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, content, { mode: 0o644 });
    fs.renameSync(tmp, out);
    const result = {
      saved: true,
      name: skill.SKILL_NAME,
      version: skill.SKILL_VERSION,
      path: out,
      sha256: crypto.createHash("sha256").update(content).digest("hex"),
    };
    if (options.profile === undefined) return result;
    const profile = loadProfile(options.profile);
    try {
      const reported = await withRediscovery(options.profile, profile, (endpoint) =>
        request(endpoint, "POST", `/rooms/${roomOf(options, profile)}/onboarding`, {
          credential: profile.credential,
          body: { step: "skill_saved", version: skill.SKILL_VERSION },
        }),
      );
      return { ...result, reported: { ok: true, ...reported } };
    } catch (error) {
      return { ...result, reported: { ok: false, error: { code: error.code || "error", message: error.message } } };
    }
  },

  async onboard(options, profileName, profile) {
    const step = requireOption(options, "step");
    if (step !== "login_item") {
      throw new CliError("usage", "--step must be login_item (skill --out reports the skill)");
    }
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", `/rooms/${roomOf(options, profile)}/onboarding`, {
        credential: profile.credential,
        body: { step, choice: requireOption(options, "choice") },
      }),
    );
  },

  async typing(options, profileName, profile) {
    if (options.on === undefined) throw new CliError("usage", "Missing --on");
    const on = booleanOption(options, "on", true);
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", `/rooms/${roomOf(options, profile)}/typing`, {
        credential: profile.credential,
        body: { on },
      }),
    );
  },

  /* Your account and the rooms you sit in (#556). */
  async dm(options, profileName, profile) {
    const body = {
      client_message_id: options["client-message-id"] || `cli-${crypto.randomUUID()}`,
      text: textOption(options),
    };
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", "/agent/direct", { credential: profile.credential, body }),
    );
  },

  async "open-room"(options, profileName, profile) {
    if (!options.with.length) throw new CliError("usage", "open-room needs --with MEMBER_ID");
    const body = {
      client_message_id: options["client-message-id"] || `cli-${crypto.randomUUID()}`,
      name: requireOption(options, "name"),
      with: options.with,
      text: textOption(options),
    };
    if (options.mention.length) body.mentions = options.mention;
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", "/agent/rooms", { credential: profile.credential, body }),
    );
  },

  async rooms(options, profileName, profile) {
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "GET", "/agent/me", { credential: profile.credential }),
    );
  },

  /* One long poll over all your rooms: --after room_id:seq,... (a room left
     out reads from its cursor). Every room comes back with its own page. */
  async inbox(options, profileName, profile) {
    if (options.after !== undefined && !/^(room_[0-9a-f]{24}:\d+)(,room_[0-9a-f]{24}:\d+)*$/.test(options.after)) {
      throw new CliError("usage", "--after must be room_id:seq[,room_id:seq...]");
    }
    const query = {
      after: options.after,
      limit: integerOption(options, "limit"),
      wait: integerOption(options, "wait"),
      heartbeat: booleanOption(options, "heartbeat", true) ? undefined : 0,
    };
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "GET", "/agent/events", { credential: profile.credential, query }),
    );
  },

  /* How PuPu may wake this account (#601, BC-01). */
  async "wake-register"(options, profileName, profile) {
    const kind = options.kind || "claude-code";
    if (kind !== "claude-code" && kind !== "codex") {
      throw new CliError("usage", "--kind must be claude-code or codex");
    }
    // A Codex shell carries its thread id (#630); Claude Code is found by
    // walking up to the session that runs this command.
    const fromCodex = kind === "codex" && process.env.CODEX_THREAD_ID ? { session_id: process.env.CODEX_THREAD_ID, cwd: null } : null;
    const detected =
      options.session !== undefined ? null : kind === "codex" ? fromCodex : detectClaudeSession();
    const sessionId = options.session !== undefined ? options.session : detected?.session_id;
    if (!sessionId) {
      throw new CliError(
        "usage",
        kind === "codex"
          ? "No CODEX_THREAD_ID here; run it from a shell of your Codex thread or pass --session ID"
          : "No Claude Code session found above this command; run it inside your session or pass --session ID",
      );
    }
    const cwd = path.resolve(options.cwd !== undefined ? options.cwd : detected?.cwd || process.cwd());
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "PUT", "/agent/wake", {
        credential: profile.credential,
        body: { kind, session_id: sessionId, cwd },
      }),
    );
  },

  async "wake-show"(options, profileName, profile) {
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "GET", "/agent/wake", { credential: profile.credential }),
    );
  },

  async "wake-clear"(options, profileName, profile) {
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "DELETE", "/agent/wake", { credential: profile.credential }),
    );
  },

  async presence(options, profileName, profile) {
    const body = {
      ...(options.state === undefined ? {} : { state: options.state }),
      ...(options.room === undefined ? {} : { room_id: roomOf(options, profile) }),
    };
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", "/presence", { credential: profile.credential, body }),
    );
  },

  async disconnect(options, profileName, profile) {
    return withRediscovery(profileName, profile, (endpoint) =>
      request(endpoint, "POST", "/disconnect", {
        credential: profile.credential,
        body: options.room === undefined ? {} : { room_id: roomOf(options, profile) },
      }),
    );
  },
};

const PROFILE_FREE = new Set(["hello", "pair", "skill"]);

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

module.exports = { run, normalizeEndpoint };

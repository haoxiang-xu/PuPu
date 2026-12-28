// #655 / #484: hand a wake to the Codex App that already owns the thread:
// queue it, then open that conversation so the App starts the queued turn.
// BC-APP-01 / SEQ-APP-01: reserve the room delivery before running queue.
// A reserved delivery is never enqueued twice, including after a restart.
"use strict";

const nodeFs = require("fs");
const nodePath = require("path");
const childProcess = require("child_process");

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const RECORD_KEYS = ["created_at", "phase", "queue_id", "thread_id", "version"];
const META_PREFIX = "room.codex-app-delivery.v1:";
const MAX_MESSAGE_BYTES = 32768;

const validRecord = (record, thread) =>
  record !== null &&
  typeof record === "object" &&
  !Array.isArray(record) &&
  Object.keys(record).sort().join(",") === RECORD_KEYS.join(",") &&
  record.version === 1 &&
  record.thread_id === thread &&
  ["queuing", "queued", "uncertain"].includes(record.phase) &&
  (record.queue_id === null || (typeof record.queue_id === "string" && UUID.test(record.queue_id))) &&
  Number.isSafeInteger(record.created_at) &&
  record.created_at >= 0 &&
  (record.phase !== "queued" || record.queue_id !== null);

const createCodexAppDelivery = ({
  store,
  fs = nodeFs,
  path = nodePath,
  execFile = childProcess.execFile,
  platform = process.platform,
  now = () => Date.now(),
  isRunning = () => true,
} = {}) => {
  if (typeof store?.getMeta !== "function" || typeof store?.setMeta !== "function") {
    throw new Error("createCodexAppDelivery: missing metadata store");
  }
  const inFlight = new Map();
  const children = new Set();

  const execute = (file, args, cwd, timeout) =>
    new Promise((resolve) => {
      let child;
      let complete = false;
      const done = (error, stdout = "") => {
        complete = true;
        children.delete(child);
        resolve({ error, stdout: String(stdout) });
      };
      try {
        child = execFile(file, args, {
          cwd,
          encoding: "utf8",
          timeout,
          maxBuffer: 1024 * 1024,
          windowsHide: true,
        }, done);
        if (!complete && child) children.add(child);
      } catch (error) {
        done(error);
      }
    });

  const applicationFor = (binary) => {
    if (platform !== "darwin") return null;
    try {
      const resolved = fs.realpathSync(binary);
      const match = /^(.*\/(?:ChatGPT|Codex)\.app)\/Contents\/Resources\/codex-cli\/(?:bin\/codex|CodexCLI\.app\/Contents\/MacOS\/codex)$/.exec(resolved);
      if (!match || !fs.statSync(match[1]).isDirectory() || !fs.statSync(resolved).isFile()) return null;
      fs.accessSync(resolved, fs.constants.X_OK);
      return { app: match[1], binary: resolved };
    } catch (_error) {
      return null;
    }
  };

  const deliverOnce = async ({ key, recipe, binary, text }) => {
    const failed = { result: "failed", queue_id: null };
    if (
      typeof key !== "string" || !key || key.length > 1024 ||
      recipe?.kind !== "codex" || !UUID.test(recipe.session_id || "") ||
      typeof recipe.cwd !== "string" || !path.isAbsolute(recipe.cwd) ||
      typeof text !== "string" || !text.trim() || Buffer.byteLength(text) > MAX_MESSAGE_BYTES
    ) return failed;
    const target = applicationFor(binary);
    if (!target) return { result: "unsupported", queue_id: null };
    if (!isRunning()) return failed;

    const metaKey = META_PREFIX + key;
    let record;
    try {
      const raw = store.getMeta(metaKey);
      record = raw === null || raw === undefined ? null : JSON.parse(raw);
      if (record !== null && !validRecord(record, recipe.session_id)) return failed;
    } catch (_error) {
      return failed;
    }

    let journalSaved = true;
    if (record === null) {
      record = {
        version: 1,
        thread_id: recipe.session_id,
        phase: "queuing",
        queue_id: null,
        created_at: now(),
      };
      // If saving fails, nothing runs. A crash after this point is uncertain.
      try {
        store.setMeta(metaKey, JSON.stringify(record));
      } catch (_error) {
        return failed;
      }
      if (!isRunning()) return failed;
      const queued = await execute(target.binary, ["queue", "--thread", recipe.session_id, "--message", text], recipe.cwd, 20000);
      const receipt = new RegExp(`^Queued message ([0-9a-f-]{36}) for thread ${recipe.session_id}\\.\\s*$`, "i").exec(queued.stdout.trim());
      record.queue_id = receipt && UUID.test(receipt[1]) ? receipt[1] : null;
      record.phase = !queued.error && record.queue_id ? "queued" : "uncertain";
      try {
        store.setMeta(metaKey, JSON.stringify(record));
      } catch (_error) {
        // The earlier reservation remains, so a retry still cannot enqueue.
        journalSaved = false;
      }
      if (queued.error?.code === "ENOENT") return { result: "failed", queue_id: record.queue_id };
    }

    if (!isRunning()) return { result: "uncertain", queue_id: record.queue_id };
    // Open the conversation itself, not codex://threads/wake/<id>. In the App
    // (ChatGPT.app 26.1218) the wake route only sends thread/resume, which
    // does nothing for a thread the App already holds, and a queued message
    // is started (thread/queue/start) only by an open conversation view. So
    // the @ waited in the queue until the owner opened that chat (#655).
    const opened = await execute("/usr/bin/open", ["-g", "-a", target.app, `codex://threads/${recipe.session_id}`], recipe.cwd, 15000);
    // OS dispatch is a request. The wake service checks the room for a reply.
    return {
      result: !opened.error && journalSaved && record.phase === "queued" ? "queued" : "uncertain",
      queue_id: record.queue_id,
    };
  };

  const deliver = (input) => {
    const key = JSON.stringify([input?.key, input?.recipe?.session_id]);
    if (inFlight.has(key)) return inFlight.get(key);
    const running = deliverOnce(input || {}).finally(() => inFlight.delete(key));
    inFlight.set(key, running);
    return running;
  };

  const stop = () => {
    for (const child of children) child.kill?.("SIGTERM");
    children.clear();
  };

  return { deliver, stop };
};

module.exports = { createCodexAppDelivery };

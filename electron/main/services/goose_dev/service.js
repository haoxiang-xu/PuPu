// Goose dev mode (PuPu#522 S4) — Main service: admission, Host client, runs.
//
// Main is the only party that talks to the OpenBox Host. The renderer sends
// small closed commands (resource ID, the edit token it saved with, inputs, a
// request ID, an interaction decision); Main
//   * refuses everything while the dev switch is off (no Host start, no request);
//   * reads the saved Agent draft and its digest from the Skeleton store itself;
//   * writes the engine binding record for that draft;
//   * starts runs only in its own dev session and answers only runs it started;
//   * validates every Host reply with the strict S0 validators before using it;
//   * starts the Host only for status and a new run. Poll, answer and Stop go
//     to the Host instance that started the run; when that Host has exited,
//     Main does not start another one for them: the run is reported as
//     outcome_unknown, because nobody can say what Goose or a tool still did.
// The Host's dev-API token and endpoint never leave Main.

const crypto = require("crypto");
const path = require("path");
const { DEV_PROFILE_ID, readDevSwitch } = require("./config");
const { createHostProcess } = require("./host_process");
const { createBindingStore } = require("./bindings");
const { checkCapabilities, checkRun } = require("./validate");

const TERMINAL = new Set(["completed", "failed", "cancelled", "refused", "outcome_unknown"]);

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const REQUEST_TIMEOUT_MS = 30000;
const MAX_INPUT_BYTES = 65536;
const EXIT_NOTICE_WAIT_MS = 2000;

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const closed = (v, keys) =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(v, k));
const refuse = (code, message) => Object.assign(new Error(message), { code });
const invalid = () => refuse("goose_dev_invalid_request", "Invalid Goose dev request");
const randomId = (prefix) => `${prefix}-${crypto.randomBytes(12).toString("hex")}`;

/**
 * @param {object} deps
 *   readSkeletonResource(resourceId) -> the Skeleton store's `get` answer
 *   readSwitch, createHost, createBindingStore, fetchImpl: test seams
 */
const createGooseDevService = (deps = {}) => {
  const devSwitch = (deps.readSwitch || readDevSwitch)();
  const fetchImpl = deps.fetchImpl || ((...args) => fetch(...args));
  // run_id -> {resource_id, request_id, attempt_id, instance, last, lost}
  const runs = new Map();
  let host = null;
  let sessionId = null;
  let sessionInstance = 0; // the Host instance sessionId belongs to

  const hostLost = (info) => {
    const how = info.stopping
      ? "PuPu stopped the OpenBox Host"
      : `The OpenBox Host exited (${info.signal ? `signal ${info.signal}` : `code ${info.code}`})`;
    return {
      code: "goose_dev_host_lost",
      message: `${how} while this run was in progress. Goose was stopped with it, so the result is unknown: ` +
        "the run may or may not have finished, and a tool may or may not have taken effect. " +
        "Check the dev workspace before running again.",
      detail: info.reason ? `${info.reason} (log: ${info.log})` : `log: ${info.log}`,
    };
  };

  // Every run the exited Host held that had not ended becomes outcome_unknown.
  const markLost = (instance, lost) => {
    for (const own of runs.values()) {
      if (own.instance === instance && !own.lost && !TERMINAL.has(own.last.status)) own.lost = lost;
    }
  };

  // instance -> what Main heard when that Host exited (onExit), for runs read later.
  const exits = new Map();
  const lostFor = (instance) => exits.get(instance) ||
    hostLost({ stopping: false, code: null, signal: null, reason: "", log: path.join(devSwitch.config.profile_root, "host.stderr.log") });

  // Goose went down with the Host: its process state is unknown, not running.
  const lostRun = (own) => ({
    ...own.last,
    status: "outcome_unknown",
    pending: null,
    goose: own.last.goose && own.last.goose.process_state !== "not_started"
      ? { ...own.last.goose, process_state: "unknown" }
      : own.last.goose,
    host_lost: own.lost,
  });

  const enabled = () => devSwitch.enabled === true;
  const requireEnabled = () => {
    if (!enabled()) throw refuse("goose_dev_disabled", "Goose dev mode is off");
  };

  /** Only status and a new run may start the Host. */
  const ensureHost = async () => {
    requireEnabled();
    if (!host) {
      host = (deps.createHost || createHostProcess)(devSwitch.config);
      host.onExit((info) => {
        exits.set(info.instance, hostLost(info));
        markLost(info.instance, exits.get(info.instance));
      });
    }
    await host.start();
    // One dev session per Host instance (the Host serves one session).
    if (sessionInstance !== host.instance()) {
      sessionId = randomId("pupu-dev");
      sessionInstance = host.instance();
    }
    return host;
  };

  /** Tool calls a previous Host left with an unknown outcome (its bootstrap). */
  const recoveredUnknown = () => {
    const boot = host && host.boot();
    return boot && Array.isArray(boot.recovered_unknown) ? boot.recovered_unknown : [];
  };

  const post = async (route, body, h) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let response;
    try {
      response = await fetchImpl(`${h.endpoint()}/v1/dev/goose/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${h.token()}` },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch {
      throw refuse("goose_dev_unconfirmed", "The Goose dev Host did not answer; read the run before trying again");
    } finally {
      clearTimeout(timer);
    }
    let value;
    try {
      value = await response.json();
    } catch {
      throw refuse("goose_dev_protocol_error", "Goose dev Host reply is not JSON");
    }
    if (!response.ok) {
      const code = isRecord(value) && typeof value.code === "string" ? value.code : `http_${response.status}`;
      throw refuse(`goose_dev_host_${code}`.slice(0, 80), `Goose dev Host refused the request (${code})`);
    }
    return value;
  };

  /**
   * Dev mode only: the Builder's tool library with OpenBox's dev toolkit. The
   * ID `openbox.dev` is reserved for it: any other toolkit claiming that ID is
   * dropped (the OpenBox Host would serve its own tool under it).
   */
  const builderToolkitCatalog = (payload) => {
    requireEnabled();
    if (!isRecord(payload) || !Array.isArray(payload.toolkits)) {
      throw refuse("goose_dev_protocol_error", "Invalid runtime tool catalog");
    }
    const toolkits = [
      ...payload.toolkits.filter((row) => !(isRecord(row) && row.toolkitId === DEV_TOOLKIT.toolkitId)),
      DEV_TOOLKIT,
    ];
    return { ...payload, toolkits, ...(Object.prototype.hasOwnProperty.call(payload, "count") ? { count: toolkits.length } : {}) };
  };

  /** Never starts the Host while off; reads capabilities when on. */
  const status = async () => {
    if (!enabled()) return { enabled: false, reason: devSwitch.reason };
    const caps = checkCapabilities(await post("capabilities", {}, await ensureHost()));
    return {
      recovered_unknown: recoveredUnknown(),
      enabled: true,
      capabilities: {
        goose: caps.goose,
        host: caps.host,
        environments: caps.environments,
        matrix: caps.matrix,
        real_provider: caps.real_provider,
      },
    };
  };

  const pinnedGoose = async (h) => {
    const caps = checkCapabilities(await post("capabilities", {}, h));
    if (!caps.goose.verified) throw refuse("goose_dev_goose_unverified", "The Goose binary does not match the pinned digest");
    return caps.goose.binary_sha256;
  };

  const startBuilderRun = async (command) => {
    requireEnabled();
    if (!closed(command, ["resource_id", "expected_edit_token", "request_id", "inputs"]) || !ID.test(command.resource_id) ||
      typeof command.expected_edit_token !== "string" || !command.expected_edit_token || !ID.test(command.request_id) ||
      !isRecord(command.inputs) || Buffer.byteLength(JSON.stringify(command.inputs), "utf8") > MAX_INPUT_BYTES) throw invalid();
    const h = await ensureHost();
    const resource = await deps.readSkeletonResource(command.resource_id);
    if (!isRecord(resource) || resource.id !== command.resource_id || resource.kind !== "agent" || !isRecord(resource.document)) {
      throw refuse("goose_dev_not_agent", "Only a saved Agent can run on Goose in dev mode");
    }
    if (resource.edit_token !== command.expected_edit_token) {
      throw refuse("goose_dev_edit_conflict", "Save the Agent before running it on Goose; the saved draft changed");
    }
    // The record names the Goose artifact the Host verified (capabilities).
    const bindings = (deps.createBindingStore || createBindingStore)(devSwitch.config.profile_root, {
      gooseBinarySha256: await pinnedGoose(h),
    });
    const { record } = bindings.bindSavedDraft({
      resourceId: resource.id,
      draftDigest: resource.draft_digest,
      document: resource.document,
    });
    const runId = randomId("run");
    const instance = h.instance();
    const reply = await post("start", {
      schema: "openbox.goose_dev.start.v1",
      profile_id: DEV_PROFILE_ID,
      session_id: sessionId,
      run_id: runId,
      request_id: command.request_id,
      workspace_root: devSwitch.config.workspace_root,
      builder: {
        resource_id: resource.id,
        edit_token: resource.edit_token,
        definition_digest: resource.draft_digest,
        document: resource.document,
        engine_binding: record,
        inputs: command.inputs,
      },
    }, h);
    const run = checkRun(reply, { profile_id: DEV_PROFILE_ID, session_id: sessionId, run_id: runId, request_id: command.request_id });
    const own = { resource_id: resource.id, request_id: command.request_id, attempt_id: run.attempt_id, instance, last: run, lost: null };
    runs.set(runId, own);
    // The Host may have exited between its reply and now.
    if (h.instance() !== instance) markLost(instance, lostFor(instance));
    const recovered = recoveredUnknown();
    return own.lost ? lostRun(own) : recovered.length ? { ...run, host_recovered_unknown: recovered } : run;
  };

  const owned = (runId) => {
    if (!ID.test(runId) || !runs.has(runId)) throw refuse("goose_dev_unknown_run", "That run was not started by this PuPu");
    return runs.get(runId);
  };

  /**
   * The Host instance that started this run, or null when it is gone (the
   * run is then marked lost). Never starts a Host.
   */
  const runHost = (own) => {
    if (own.lost) return null;
    if (!host || host.instance() !== own.instance) {
      if (!TERMINAL.has(own.last.status)) {
        own.lost = lostFor(own.instance);
      }
      return null;
    }
    return host;
  };

  const settle = (own, runId, reply) => {
    const run = checkRun(reply, { profile_id: DEV_PROFILE_ID, session_id: sessionId, run_id: runId, request_id: own.request_id, attempt_id: own.attempt_id });
    own.last = run;
    return run;
  };

  /** A run whose Host is gone: its last state, as outcome_unknown if it had not ended. */
  const afterHost = (own) => (own.lost ? lostRun(own) : own.last);

  /**
   * A request to the run's Host. When the Host dies, a request in flight (or
   * sent right then) fails before Main has handled the exit: wait briefly for
   * the exit to be heard; if this run's Host is gone, the run is lost, not
   * "did not answer".
   */
  const viaHost = async (own, h, send) => {
    try {
      return await send(h);
    } catch (error) {
      if (error.code !== "goose_dev_unconfirmed") throw error;
      const deadline = Date.now() + EXIT_NOTICE_WAIT_MS;
      // Wait for the notice itself (it carries the Host's reason), not only
      // for the instance to change.
      while (!own.lost && !exits.has(own.instance) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      if (runHost(own)) throw error; // the Host is still there: it just did not answer
      return afterHost(own);
    }
  };

  const poll = async (command) => {
    requireEnabled();
    if (!closed(command, ["run_id"])) throw invalid();
    const own = owned(command.run_id);
    const h = runHost(own);
    if (!h) return afterHost(own);
    return viaHost(own, h, async (live) =>
      settle(own, command.run_id, await post("poll", { profile_id: DEV_PROFILE_ID, session_id: sessionId, run_id: command.run_id }, live)));
  };

  const respond = async (command) => {
    requireEnabled();
    if (!closed(command, ["run_id", "interaction_id", "decision"]) || !ID.test(command.interaction_id) ||
      !["approve", "deny"].includes(command.decision)) throw invalid();
    const own = owned(command.run_id);
    // Answer exactly the pending interaction Main just read for this run, with
    // the arguments digest the Host showed for it.
    const current = await poll({ run_id: command.run_id });
    const h = runHost(own);
    if (!h) return afterHost(own);
    if (!current.pending || current.pending.interaction_id !== command.interaction_id) {
      throw refuse("goose_dev_interaction_gone", "That approval is no longer pending");
    }
    return viaHost(own, h, async (live) => settle(own, command.run_id, await post("respond", {
      schema: "openbox.goose_dev.respond.v1",
      profile_id: DEV_PROFILE_ID,
      session_id: sessionId,
      run_id: command.run_id,
      attempt_id: own.attempt_id,
      interaction_id: command.interaction_id,
      arguments_sha256: current.pending.arguments_sha256,
      decision: command.decision,
    }, live)));
  };

  const cancel = async (command) => {
    requireEnabled();
    if (!closed(command, ["run_id"])) throw invalid();
    const own = owned(command.run_id);
    const h = runHost(own);
    if (!h) return afterHost(own); // nothing left to stop: that Host and its Goose are gone
    return viaHost(own, h, async (live) =>
      settle(own, command.run_id, await post("cancel", { profile_id: DEV_PROFILE_ID, session_id: sessionId, run_id: command.run_id }, live)));
  };

  /** Orderly Host stop (awaitable). A no-op when dev mode is off or never used. */
  const shutdown = async () => (host ? host.stop() : "not_running");
  /** App quit (will-quit does not await): SIGTERM the Host now. */
  const shutdownNow = () => (host ? host.signalStop() : "not_running");

  return {
    enabled,
    requireEnabled,
    builderToolkitCatalog,
    status,
    startBuilderRun,
    poll,
    respond,
    cancel,
    shutdown,
    shutdownNow,
    profileRoot: () => (enabled() ? path.resolve(devSwitch.config.profile_root) : null),
  };
};

// OpenBox's Rust tool, as the OpenBox Host gateway names it (toolkit
// `openbox.dev`, OpenBox PR 16). Listed only while dev mode is on.
const DEV_TOOLKIT = Object.freeze({
  toolkitId: "openbox.dev",
  toolkitName: "OpenBox dev tools",
  toolkitDescription: "Goose dev mode only: OpenBox's pinned Rust worker tools.",
  source: "goose_dev",
  tools: Object.freeze([
    Object.freeze({ name: "file_sha256", title: "File SHA-256", description: "SHA-256 of a file inside the dev workspace." }),
  ]),
});

module.exports = { DEV_TOOLKIT, createGooseDevService };

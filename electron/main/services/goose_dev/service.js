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
const fs = require("fs");
const os = require("os");
const path = require("path");
const { DEV_PROFILE_ID, readDevSwitch } = require("./config");
const { createHostProcess } = require("./host_process");
const { createBindingStore } = require("./bindings");
const { checkCapabilities, checkRun } = require("./validate");
const { createRedactor, limit, logLabel } = require("./redact");

const TERMINAL = new Set(["completed", "failed", "cancelled", "refused", "outcome_unknown"]);

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const REQUEST_TIMEOUT_MS = 30000;
const MAX_INPUT_BYTES = 65536;
const EXIT_NOTICE_WAIT_MS = 2000;

// Start refusals the Host gives before it admits anything (OpenBox
// devapi.rs `start`, `guard!` and `bad`): exactly a 401 with an empty body
// from the authorization guard, and exactly a 422 whose body is the single
// field {"refused":"invalid_request"} from the body checks, both ahead of the
// run table. Only these two exact responses release the run ID. Any other
// answer (another status, a 401 with a body, a 422 with more fields or
// another code, 409 run_exists, 404, a 5xx) may come after admission, so the
// run stays owned under its original ID and is read back, never resent.
const INVALID_REQUEST_BODY = Buffer.from('{"refused":"invalid_request"}', "utf8");
const preAdmissionRefusal = (error) => {
  if (error.hostRefused !== true || !Buffer.isBuffer(error.rawBody)) return false;
  if (error.httpStatus === 401) return error.rawBody.length === 0;
  // The exact bytes axum's Json writes for bad(422, "invalid_request"); no
  // parsing, so duplicate keys, whitespace or extra fields never match.
  return error.httpStatus === 422 && error.rawBody.equals(INVALID_REQUEST_BODY);
};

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
  const usedTokens = new Set(); // every dev-API token Main used, for redaction
  // Every value and message bound for the renderer goes through this.
  const homeDir = deps.homeDir === undefined ? os.homedir() : deps.homeDir;
  // The dev profile folder (configured anywhere, home or not) and its real
  // path: the Host writes these into start errors and recovery refusals
  // (children record, its kept copy). Shown as a label; the raw text stays
  // in the private Host log.
  const PROFILE_LABEL = "<Goose dev profile folder>";
  const profileAliases = new Map();
  const profileFolders = () => {
    const root = devSwitch.config && devSwitch.config.profile_root;
    if (typeof root !== "string" || !root) return [];
    if (!profileAliases.has(root)) {
      const aliases = new Set([root, path.resolve(root)]);
      try {
        aliases.add((deps.realpath || fs.realpathSync.native)(root));
        profileAliases.set(root, [...aliases]);
      } catch {
        return [...aliases].map((a) => [a, PROFILE_LABEL]); // not created yet: try again next time
      }
    }
    return profileAliases.get(root).map((a) => [a, PROFILE_LABEL]);
  };
  const redactor = createRedactor({
    folders: profileFolders,
    homeDir,
    secrets: () => {
      const provider = devSwitch.config && devSwitch.config.provider;
      return [provider && provider.api_key, host && host.token(), ...usedTokens];
    },
  });


  const hostLost = (info) => {
    const how = info.stopping
      ? "PuPu stopped the OpenBox Host"
      : `The OpenBox Host exited (${info.signal ? `signal ${info.signal}` : `code ${info.code}`})`;
    return {
      code: "goose_dev_host_lost",
      // Nobody saw Goose exit: its process state is recorded as unknown, and
      // the text says no more than that.
      message: `${how} while this run was in progress. PuPu could not confirm whether Goose stopped, so the result is unknown: ` +
        "the run may or may not have finished, and a tool may or may not have taken effect. " +
        "Check the dev workspace before running again.",
      // Redacted when it is recorded, while Main still knows every token.
      // Redacted whole, then limited.
      detail: limit(redactor.text(info.reason ? `${info.reason} (log: ${logLabel(info.log, homeDir)})` : `log: ${logLabel(info.log, homeDir)}`)),
    };
  };

  // Every run the exited Host held that had not ended becomes outcome_unknown.
  const markLost = (instance, lost) => {
    for (const own of runs.values()) {
      if (own.instance === instance && !own.lost && !ended(own)) own.lost = lost;
    }
  };

  // instance -> what Main heard when that Host exited (onExit), for runs read later.
  const exits = new Map();
  const lostFor = (instance) => exits.get(instance) ||
    hostLost({ stopping: false, code: null, signal: null, reason: "", log: path.join(devSwitch.config.profile_root, "host.stderr.log") });

  // Goose went down with the Host: its process state is unknown, not running.
  // Run snapshots Main checked (or built from checked ones); only these get
  // their protocol identifiers kept by the redactor.
  const checkedRuns = new WeakSet();
  const vouch = (run) => {
    if (run && typeof run === "object") checkedRuns.add(run);
    return run;
  };
  const lostRun = (own) => vouch(own.last === null ? {
    // A start whose reply never came: only Main's own identity is known.
    run_id: own.run_id, request_id: own.request_id, status: "outcome_unknown", refusal: null, pending: null,
    invocations: [], messages: [], output: null, goose: null, host_lost: own.lost,
  } : {
    ...own.last,
    status: "outcome_unknown",
    pending: null,
    goose: own.last.goose && own.last.goose.process_state !== "not_started"
      ? { ...own.last.goose, process_state: "unknown" }
      : own.last.goose,
    host_lost: own.lost,
  });

  const ended = (own) => own.last !== null && TERMINAL.has(own.last.status);

  const enabled = () => devSwitch.enabled === true;
  const requireEnabled = () => {
    if (!enabled()) throw refuse("goose_dev_disabled", "Goose dev mode is off");
  };

  /** Only status and a new run may start the Host. */
  const ensureHost = async () => {
    requireEnabled();
    if (!host) {
      host = (deps.createHost || createHostProcess)(devSwitch.config, { homeDir });
      host.onExit((info) => {
        exits.set(info.instance, hostLost(info));
        markLost(info.instance, exits.get(info.instance));
      });
    }
    await host.start();
    // The production Host clears its token before it reports an exit, so
    // every token Main has used is remembered for redaction.
    const token = host.token();
    if (typeof token === "string" && token) usedTokens.add(token);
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
    let bytes;
    let text;
    // The deadline covers the whole exchange, body included. A connection
    // that fails or is cut off at any point (before or after the headers) is
    // a transport failure: the request may or may not have taken effect.
    try {
      response = await fetchImpl(`${h.endpoint()}/v1/dev/goose/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${h.token()}` },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      // Read as bytes: the refusal shapes are matched on the exact bytes
      // (text() would drop a UTF-8 BOM). The text is decoded from them.
      bytes = Buffer.from(await response.arrayBuffer());
      text = bytes.toString("utf8");
    } catch {
      throw refuse("goose_dev_unconfirmed", "The Goose dev Host did not answer; read the run before trying again");
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      // The Host's refusal body is {"refused": "<code>"} (devapi.rs `bad`);
      // some refusals (401) have no body. Either way the Host answered and
      // refused: nothing was done.
      let refused = null;
      try {
        const body = JSON.parse(text);
        if (isRecord(body) && typeof body.refused === "string" && /^[a-z0-9_]{1,60}$/.test(body.refused)) refused = body.refused;
      } catch {
        /* no or non-JSON body: fall back to the status */
      }
      const code = refused || `http_${response.status}`;
      throw Object.assign(refuse(`goose_dev_host_${code}`, `Goose dev Host refused the request (${code})`), {
        hostRefused: true,
        httpStatus: response.status,
        rawBody: bytes,
      });
    }
    let value;
    try {
      value = JSON.parse(text); // a complete body that is not JSON stays a protocol error
    } catch {
      throw refuse("goose_dev_protocol_error", "Goose dev Host reply is not JSON");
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
    // Only one start whose outcome is not known yet: it must be read (or
    // found never accepted) before another run may start.
    for (const [id, other] of runs) {
      if (other.last === null && !other.lost) {
        // Only this Agent's own run is handed back to read; another Agent's
        // panel must not adopt it (its approvals and Stop would act on it).
        if (other.resource_id === resource.id) {
          throw Object.assign(refuse("goose_dev_start_unconfirmed",
            "The previous start was not confirmed; read that run before starting another"), { run_id: id });
        }
        throw refuse("goose_dev_other_start_unconfirmed",
          "Another Agent's Goose dev start is not confirmed yet; Run stays off until the Host reports it or stops. Open that Agent's Run panel to read it, or quit and reopen PuPu to clear it");
      }
    }
    const runId = randomId("run");
    const instance = h.instance();
    // Owned before dispatch: if the reply is lost, this run can still be read
    // and stopped by its original ID, and no replacement start is sent.
    // The run is pinned to the Host instance and dev session it was sent to:
    // every reply for it, early or late, is checked against those.
    const own = { run_id: runId, resource_id: resource.id, request_id: command.request_id, attempt_id: undefined, instance, session_id: sessionId, last: null, lost: null };
    runs.set(runId, own);
    const sent = (async () => post("start", {
      schema: "openbox.goose_dev.start.v1",
      profile_id: DEV_PROFILE_ID,
      session_id: own.session_id,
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
    }, h))();
    let run;
    try {
      // The start reply goes through the same arbitration as every later
      // reply: it never overrides a state Main already holds for this run.
      run = await viaHost(own, h, async () => settle(own, runId, await sent));
    } catch (error) {
      if (preAdmissionRefusal(error)) {
        runs.delete(runId); // refused before admission: nothing was started
        throw error;
      }
      // No reply, a cut-off or invalid reply, or a refusal that may come
      // after admission: the Host may have accepted the run. Keep it owned
      // and hand back its ID to read.
      throw Object.assign(refuse("goose_dev_start_unconfirmed",
        "The Host may have started this run; read it before starting another"), { run_id: runId });
    }
    if (own.lost) return lostRun(own);
    // The Host may have exited between its reply and now.
    if (h.instance() !== instance) markLost(instance, lostFor(instance));
    const recovered = recoveredUnknown();
    return own.lost ? lostRun(own) : recovered.length ? vouch({ ...run, host_recovered_unknown: recovered }) : run;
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
      if (!ended(own)) own.lost = lostFor(own.instance);
      return null;
    }
    return host;
  };

  /**
   * The one place a Host reply for a run is accepted (start, poll, answer,
   * Stop). It is checked against the session and Host the run was pinned to
   * (not the current ones, which may belong to a newer Host). A reply never
   * moves a run back: once its Host is known lost, or the run is terminal,
   * a reply that arrives later is not applied, and a run past "starting"
   * does not return to it.
   */
  const settle = (own, runId, reply) => {
    if (own.lost) return lostRun(own);
    const run = checkRun(reply, { profile_id: DEV_PROFILE_ID, session_id: own.session_id, run_id: runId, request_id: own.request_id, attempt_id: own.attempt_id });
    if (own.last !== null) {
      if (ended(own)) return own.last;
      if (run.status === "starting" && own.last.status !== "starting") return own.last;
    }
    own.attempt_id = run.attempt_id;
    own.last = vouch(run);
    return run;
  };

  /**
   * Reading a start that was never confirmed. The Host not knowing the run
   * is only what it knows now: the original start request may still be
   * queued or in preparation and register later. So Main keeps the run
   * owned and unconfirmed under its original ID (never declared "never
   * started"); the next read by that ID may find it. Main never releases it
   * on its own: only that Host instance ending (the run is then
   * outcome_unknown) does.
   */
  const notAccepted = (runId, error) => {
    const own = runs.get(runId);
    if (own && own.last === null && !own.lost && error.code === "goose_dev_host_unknown_run") {
      return Object.assign(refuse("goose_dev_start_unconfirmed",
        "The Host does not know this run yet; the start may still be in progress. Read it again before starting another"),
      { run_id: runId });
    }
    return error;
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
      // Any failure (a late 404 included) for a run whose Host Main already
      // heard exit is that run lost: answer it now by its original ID.
      if (own.lost || exits.has(own.instance)) {
        runHost(own);
        return afterHost(own);
      }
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
    try {
      return await pollOwned(command);
    } catch (error) {
      throw notAccepted(command.run_id, error);
    }
  };

  const pollOwned = async (command) => {
    if (!closed(command, ["run_id"])) throw invalid();
    const own = owned(command.run_id);
    const h = runHost(own);
    if (!h) return afterHost(own);
    return viaHost(own, h, async (live) =>
      settle(own, command.run_id, await post("poll", { profile_id: DEV_PROFILE_ID, session_id: own.session_id, run_id: command.run_id }, live)));
  };

  const respond = async (command) => {
    requireEnabled();
    try {
      return await respondOwned(command);
    } catch (error) {
      throw notAccepted(command.run_id, error);
    }
  };

  const respondOwned = async (command) => {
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
      session_id: own.session_id,
      run_id: command.run_id,
      attempt_id: own.attempt_id,
      interaction_id: command.interaction_id,
      arguments_sha256: current.pending.arguments_sha256,
      decision: command.decision,
    }, live)));
  };

  const cancel = async (command) => {
    requireEnabled();
    try {
      return await cancelOwned(command);
    } catch (error) {
      throw notAccepted(command.run_id, error);
    }
  };

  const cancelOwned = async (command) => {
    if (!closed(command, ["run_id"])) throw invalid();
    const own = owned(command.run_id);
    const h = runHost(own);
    if (!h) return afterHost(own); // nothing left to stop: that Host and its Goose are gone
    return viaHost(own, h, async (live) =>
      settle(own, command.run_id, await post("cancel", { profile_id: DEV_PROFILE_ID, session_id: own.session_id, run_id: command.run_id }, live)));
  };

  /** Orderly Host stop (awaitable). A no-op when dev mode is off or never used. */
  const shutdown = async () => (host ? host.stop() : "not_running");
  /** App quit (will-quit does not await): SIGTERM the Host now. */
  const shutdownNow = () => (host ? host.signalStop() : "not_running");

  return {
    enabled,
    requireEnabled,
    redact: (value) => redactor.deep(value, (v) => checkedRuns.has(v)),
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

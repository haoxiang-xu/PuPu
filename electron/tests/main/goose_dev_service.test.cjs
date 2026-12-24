// PuPu#522 S4 — Goose dev mode in Main.
//
// Real producer -> strict consumer: the Host replies below are snapshots and
// capabilities recorded from the actual OpenBox `--dev-goose` Host with the
// official Goose v1.61.1 (fixtures/goose_dev/host_samples.json, provenance
// inside). The validators must accept every one of them and refuse mutations.

const path = require("path");
const samples = require("../fixtures/goose_dev/host_samples.json");
const { checkBootstrap, checkCapabilities, checkRun } = require("../../main/services/goose_dev/validate");
const { checkDevConfig, hostConfigFor, readDevSwitch } = require("../../main/services/goose_dev/config");
const { createBindingStore, checkBinding } = require("../../main/services/goose_dev/bindings");
const { createGooseDevService, DEV_TOOLKIT } = require("../../main/services/goose_dev/service");
const { registerGooseDevHandlers } = require("../../main/services/goose_dev/register_handlers");
const { CHANNELS } = require("../../shared/channels");

const clone = (v) => JSON.parse(JSON.stringify(v));
// Fake fetch responses: text() is the body; json() reads the same body.
// Main reads the body as bytes (arrayBuffer), like a real fetch Response.
const withJson = (r) => ({ ...r, json: async () => JSON.parse(await r.text()), arrayBuffer: async () => Buffer.from(await r.text(), "utf8") });
const SHA = "a".repeat(64);
const devConfig = () => ({
  schema: "pupu.goose_dev.dev_config.v1",
  host_binary: "/opt/openbox/openbox-host",
  host_binary_sha256: SHA,
  goose_binary: "/opt/goose/goose",
  profile_root: "/tmp/pupu-goose-dev/profile",
  workspace_root: "/tmp/pupu-goose-dev/workspace",
  environments: [{ record: "/tmp/r/py.json", dir: "/tmp/e/py" }],
  policy: { revision: "policy-1", needs_approval: ["write", "file_sha256"] },
  provider: { name: "openai", model: "gpt-4o", host: "http://127.0.0.1:9000", base_path: "v1/chat/completions", api_key: "fixture-not-a-secret" },
  max_tokens: 512,
  context_limit: 8192,
});

describe("goose dev validators accept the actual Host's replies", () => {
  test("every recorded run snapshot, the capabilities and the bootstrap", () => {
    expect(samples.runs.length).toBeGreaterThan(50);
    for (const run of samples.runs) expect(() => checkRun(run)).not.toThrow();
    for (const caps of samples.capabilities) expect(() => checkCapabilities(caps)).not.toThrow();
    expect(() => checkBootstrap(samples.bootstrap)).not.toThrow();
  });

  test("the samples cover the states the panel draws", () => {
    const statuses = new Set(samples.runs.map((r) => r.status));
    for (const s of ["starting", "running", "waiting", "completed", "refused", "outcome_unknown"]) expect(statuses.has(s)).toBe(true);
    expect(samples.runs.some((r) => r.goose.process_state === "unknown")).toBe(true);
    expect(samples.runs.some((r) => r.pending)).toBe(true);
    expect(samples.runs.some((r) => r.invocations.length > 0)).toBe(true);
  });

  test("unknown or missing fields, wrong identity and wrong enums are refused", () => {
    const run = clone(samples.runs.find((r) => r.status === "waiting" && r.pending));
    const bad = [
      (r) => { r.extra = 1; },
      (r) => { delete r.output; },
      (r) => { r.status = "paused"; },
      (r) => { r.pending.extra = true; },
      (r) => { r.pending.arguments_sha256 = "x"; },
      (r) => { r.goose.process_state = "zombie"; },
      (r) => { r.output = { message: "x" }; }, // output only when completed
      (r) => { r.invocations.push({}); },
      (r) => { r.schema = "openbox.goose_dev.run.v2"; },
    ];
    for (const mutate of bad) {
      const v = clone(run);
      mutate(v);
      expect(() => checkRun(v)).toThrow(expect.objectContaining({ code: "goose_dev_protocol_error" }));
    }
    expect(() => checkRun(clone(run), { run_id: "another-run" })).toThrow(expect.objectContaining({ code: "goose_dev_protocol_error" }));
    const caps = clone(samples.capabilities[0]);
    caps.real_provider = true;
    expect(() => checkCapabilities(caps)).toThrow();
    const boot = clone(samples.bootstrap);
    boot.endpoint = "http://example.com:1";
    expect(() => checkBootstrap(boot)).toThrow();
  });
});

describe("goose dev switch", () => {
  const home = "/home/dev";
  const file = path.join(home, ".pupu", "goose-dev", "dev.json");

  const configs = (map) => (f) => {
    if (!(f in map)) throw Object.assign(new Error("missing"), { code: "ENOENT" });
    return { text: map[f] };
  };
  test("off unless PUPU_GOOSE_DEV=1 and a valid dev.json both exist", () => {
    const ok = JSON.stringify(devConfig());
    expect(readDevSwitch({ env: {}, homeDir: home, readConfig: configs({ [file]: ok }) })).toEqual({ enabled: false, reason: "switch_off" });
    expect(readDevSwitch({ env: { PUPU_GOOSE_DEV: "1" }, homeDir: home, readConfig: configs({}) }).enabled).toBe(false);
    expect(readDevSwitch({ env: { PUPU_GOOSE_DEV: "1" }, homeDir: home, readConfig: configs({ [file]: "{" }) }).enabled).toBe(false);
    expect(readDevSwitch({ env: { PUPU_GOOSE_DEV: "1" }, homeDir: home, readConfig: configs({ [file]: ok }) }).enabled).toBe(true);
  });

  test("S4-SEC-02: dev.json holds the provider key, so it is read only from a private regular file of this user (real files)", () => {
    if (process.platform === "win32") return;
    const fs = require("fs");
    const os = require("os");
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "goose-dev-cfg-"));
    try {
      const cfgDir = path.join(base, ".pupu", "goose-dev");
      fs.mkdirSync(cfgDir, { recursive: true });
      const cfg = path.join(cfgDir, "dev.json");
      const read = () => readDevSwitch({ env: { PUPU_GOOSE_DEV: "1" }, homeDir: base });
      fs.writeFileSync(cfg, JSON.stringify(devConfig()));
      fs.chmodSync(cfg, 0o600);
      expect(read().enabled).toBe(true);
      fs.chmodSync(cfg, 0o644);
      expect(read()).toEqual({ enabled: false, reason: "config_permissions_too_open" });
      fs.chmodSync(cfg, 0o620);
      expect(read()).toEqual({ enabled: false, reason: "config_permissions_too_open" });
      fs.chmodSync(cfg, 0o600);
      fs.linkSync(cfg, path.join(base, "second-name"));
      expect(read()).toEqual({ enabled: false, reason: "config_not_a_file" });
      fs.unlinkSync(path.join(base, "second-name"));
      const real = path.join(base, "elsewhere.json");
      fs.renameSync(cfg, real);
      fs.symlinkSync(real, cfg);
      expect(read()).toEqual({ enabled: false, reason: "config_is_a_link" });
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  test("the dev config admits only a loopback fixture provider and non-overlapping roots", () => {
    expect(checkDevConfig(devConfig()).ok).toBe(true);
    for (const host of ["https://api.openai.com", "http://localhost:9000", "http://127.0.0.1:0", "http://user@127.0.0.1:9000"]) {
      const c = devConfig();
      c.provider.host = host;
      expect(checkDevConfig(c).ok).toBe(false);
    }
    const overlap = devConfig();
    overlap.workspace_root = "/tmp/pupu-goose-dev/profile/ws";
    expect(checkDevConfig(overlap).ok).toBe(false);
    const extra = devConfig();
    extra.unexpected = 1;
    expect(checkDevConfig(extra).ok).toBe(false);
  });

  test("the Host config is exactly the Host's DevConfig shape", () => {
    expect(Object.keys(hostConfigFor(devConfig())).sort()).toEqual([
      "approval_ttl_ms", "cancel_grace_ms", "context_limit", "deny", "environments", "goose_binary", "max_tokens",
      "needs_approval", "policy_revision", "profile_id", "profile_root", "provider", "workspace_root",
    ]);
  });
});

describe("goose dev service", () => {
  const offService = () => {
    const created = [];
    const fetched = [];
    const service = createGooseDevService({
      readSwitch: () => ({ enabled: false, reason: "switch_off" }),
      createHost: () => { created.push(1); return {}; },
      fetchImpl: (...args) => { fetched.push(args); throw new Error("no request expected"); },
      readSkeletonResource: () => { throw new Error("no store read expected"); },
    });
    return { service, created, fetched };
  };

  test("switch off: no Host, no request, no toolkit, every command refused", async () => {
    const { service, created, fetched } = offService();
    await expect(service.status()).resolves.toEqual({ enabled: false, reason: "switch_off" });
    for (const call of [
      () => service.startBuilderRun({ resource_id: "a", expected_edit_token: "t", request_id: "r", inputs: {} }),
      () => service.poll({ run_id: "run-1" }),
      () => service.respond({ run_id: "run-1", interaction_id: "i", decision: "approve" }),
      () => service.cancel({ run_id: "run-1" }),
    ]) await expect(call()).rejects.toMatchObject({ code: "goose_dev_disabled" });
    expect(service.shutdownNow()).toBe("not_running");
    expect(created).toEqual([]);
    expect(fetched).toEqual([]);
  });

  const onService = (replies, resource) => {
    const requests = [];
    const host = {
      start: async () => ({}), endpoint: () => "http://127.0.0.1:5555", token: () => "t".repeat(32), signalStop: () => "signalled", stop: async () => "exited",
      instance: () => 1, boot: () => ({ recovered_unknown: [] }), onExit: () => () => {},
    };
    const bound = [];
    const service = createGooseDevService({
      readSwitch: () => ({ enabled: true, config: devConfig() }),
      createHost: () => host,
      createBindingStore: () => ({ bindSavedDraft: (arg) => { bound.push(arg); return { record: { schema: "pupu.goose_dev.engine_binding.v1" } }; } }),
      readSkeletonResource: async () => resource,
      fetchImpl: async (url, init) => {
        const route = url.split("/").pop();
        const body = JSON.parse(init.body);
        requests.push({ route, body, auth: init.headers.Authorization });
        const reply = replies[route](body);
        return withJson({ ok: true, status: 200, text: async () => JSON.stringify(reply) });
      },
    });
    return { service, requests, bound };
  };

  const completed = samples.runs.find((r) => r.status === "completed" && r.projection_sha256);
  const asRun = (template, body) => ({ ...clone(template), profile_id: body.profile_id, session_id: body.session_id, run_id: body.run_id, request_id: body.request_id || template.request_id });

  test("a Builder run is started from the store's saved draft, never from renderer data", async () => {
    const resource = { id: "goose-dev-copy", kind: "agent", edit_token: "tok-1", draft_digest: "b".repeat(64), document: { id: "goose-dev-copy", nodes: [] } };
    const { service, requests, bound } = onService({
      capabilities: () => samples.capabilities[0],
      start: (body) => asRun(completed, body),
    }, resource);
    const run = await service.startBuilderRun({ resource_id: "goose-dev-copy", expected_edit_token: "tok-1", request_id: "req-1", inputs: { text: "hi" } });
    expect(run.status).toBe("completed");
    const start = requests.find((r) => r.route === "start").body;
    expect(start.builder.document).toEqual(resource.document);
    expect(start.builder.definition_digest).toBe(resource.draft_digest);
    expect(start.builder.edit_token).toBe("tok-1");
    expect(start.profile_id).toBe("pupu-goose-dev");
    expect(bound).toEqual([{ resourceId: "goose-dev-copy", draftDigest: resource.draft_digest, document: resource.document }]);
    expect(requests.every((r) => r.auth === `Bearer ${"t".repeat(32)}`)).toBe(true);
  });

  test("an unsaved edit, a non-Agent or an unknown run is refused before the Host", async () => {
    const resource = { id: "x", kind: "agent", edit_token: "newer", draft_digest: "b".repeat(64), document: {} };
    const { service, requests } = onService({ capabilities: () => samples.capabilities[0] }, resource);
    await expect(service.startBuilderRun({ resource_id: "x", expected_edit_token: "older", request_id: "r", inputs: {} }))
      .rejects.toMatchObject({ code: "goose_dev_edit_conflict" });
    await expect(service.poll({ run_id: "run-not-mine" })).rejects.toMatchObject({ code: "goose_dev_unknown_run" });
    await expect(service.startBuilderRun({ resource_id: "x", expected_edit_token: "older", request_id: "r", inputs: {}, extra: 1 }))
      .rejects.toMatchObject({ code: "goose_dev_invalid_request" });
    expect(requests.filter((r) => r.route !== "capabilities")).toEqual([]);
  });

  test("respond answers the pending interaction Main just read, with the Host's digest", async () => {
    const waiting = samples.runs.find((r) => r.status === "waiting" && r.pending);
    const resource = { id: "goose-dev-copy", kind: "agent", edit_token: "tok-1", draft_digest: "b".repeat(64), document: {} };
    let attempt;
    const { service, requests } = onService({
      capabilities: () => samples.capabilities[0],
      start: (body) => { const r = asRun(waiting, body); attempt = r.attempt_id; return r; },
      poll: (body) => asRun({ ...waiting, request_id: "req-1" }, body),
      respond: (body) => asRun({ ...waiting, request_id: "req-1" }, body),
    }, resource);
    const run = await service.startBuilderRun({ resource_id: "goose-dev-copy", expected_edit_token: "tok-1", request_id: "req-1", inputs: {} });
    await service.respond({ run_id: run.run_id, interaction_id: waiting.pending.interaction_id, decision: "deny" });
    const sent = requests.find((r) => r.route === "respond").body;
    expect(sent).toMatchObject({ attempt_id: attempt, interaction_id: waiting.pending.interaction_id, arguments_sha256: waiting.pending.arguments_sha256, decision: "deny" });
    expect(Object.keys(sent).sort()).toEqual(["arguments_sha256", "attempt_id", "decision", "interaction_id", "profile_id", "run_id", "schema", "session_id"]);
    await expect(service.respond({ run_id: run.run_id, interaction_id: "not-pending", decision: "approve" }))
      .rejects.toMatchObject({ code: "goose_dev_interaction_gone" });
  });

  test("a Host reply that fails validation is never returned; the start stays owned as unconfirmed", async () => {
    const resource = { id: "goose-dev-copy", kind: "agent", edit_token: "tok-1", draft_digest: "b".repeat(64), document: {} };
    const { service } = onService({
      capabilities: () => samples.capabilities[0],
      start: (body) => ({ ...asRun(completed, body), surprise: true }),
    }, resource);
    const error = await service.startBuilderRun({ resource_id: "goose-dev-copy", expected_edit_token: "tok-1", request_id: "req-1", inputs: {} }).catch((e) => e);
    expect(error.code).toBe("goose_dev_start_unconfirmed");
    expect(error.run_id).toMatch(/^run-[a-f0-9]{24}$/);
  });
});

describe("goose dev service when the Host exits during a run", () => {
  // A Host fake with the real lifecycle surface: each start after an exit is a
  // new instance, and a running Host's exit is reported to onExit listeners.
  const lifecycle = (replies, resource, { recovered = [] } = {}) => {
    const requests = [];
    const starts = [];
    const listeners = new Set();
    let instance = 0;
    let running = false;
    const host = {
      start: async () => { if (!running) { running = true; instance += 1; starts.push(instance); } return {}; },
      endpoint: () => (running ? "http://127.0.0.1:5555" : null),
      token: () => (running ? "t".repeat(32) : null), // cleared before the exit notice, as in production
      instance: () => (running ? instance : 0),
      boot: () => (running ? { recovered_unknown: recovered } : null),
      onExit: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      signalStop: () => "signalled",
      stop: async () => "exited",
    };
    const exit = (info = {}) => {
      const was = instance;
      running = false;
      for (const fn of listeners) fn({ instance: was, code: 101, signal: null, stopping: false, reason: "thread 'main' panicked", log: "/p/host.stderr.log", ...info });
    };
    const service = createGooseDevService({
      readSwitch: () => ({ enabled: true, config: devConfig() }),
      createHost: () => host,
      createBindingStore: () => ({ bindSavedDraft: () => ({ record: { schema: "pupu.goose_dev.engine_binding.v1" } }) }),
      readSkeletonResource: async () => resource,
      fetchImpl: async (url, init) => {
        if (!running) throw new Error("connection refused");
        const route = url.split("/").pop();
        const body = JSON.parse(init.body);
        requests.push({ route, body });
        const reply = await replies[route](body); // a throw here is a failed connection; a promise is a slow answer
        if (reply && reply.__response) return reply.__response; // a real fetch Response
        if (reply && reply.__httpStatus) return withJson({ ok: false, status: reply.__httpStatus, text: async () => (reply.raw !== undefined ? reply.raw : JSON.stringify(reply.body)) });
        if (reply && reply.__bodyFails) return withJson({ ok: true, status: 200, text: async () => { await reply.__bodyFails(); throw new Error("socket hang up"); } });
        if (reply && reply.__raw !== undefined) return withJson({ ok: true, status: 200, text: async () => reply.__raw });
        return withJson({ ok: true, status: 200, text: async () => JSON.stringify(reply) });
      },
    });
    return { service, requests, starts, exit, crashQuietly: () => { running = false; } };
  };
  const resource = { id: "goose-dev-copy", kind: "agent", edit_token: "tok-1", draft_digest: "b".repeat(64), document: {} };
  const running = samples.runs.find((r) => r.status === "running");
  const waiting = samples.runs.find((r) => r.status === "waiting" && r.pending);
  const asRun = (template, body) => ({ ...clone(template), profile_id: body.profile_id, session_id: body.session_id, run_id: body.run_id, request_id: body.request_id || "req-1" });
  const startCmd = { resource_id: "goose-dev-copy", expected_edit_token: "tok-1", request_id: "req-1", inputs: { text: "hi" } };

  test("the run becomes outcome_unknown with the Host's reason; poll, answer and Stop start no new Host", async () => {
    const { service, requests, starts, exit } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: (body) => asRun(waiting, body),
      poll: (body) => asRun(waiting, body),
    }, resource);
    const run = await service.startBuilderRun(startCmd);
    expect(run.status).toBe("waiting");
    expect(starts).toEqual([1]);
    exit();
    const sent = requests.length;
    const polled = await service.poll({ run_id: run.run_id });
    expect(polled.status).toBe("outcome_unknown");
    expect(polled.pending).toBe(null);
    expect(polled.run_id).toBe(run.run_id);
    expect(polled.host_lost.code).toBe("goose_dev_host_lost");
    expect(polled.host_lost.message).toContain("result is unknown");
    expect(polled.host_lost.detail).toContain("panicked");
    // Outside the home directory only the file name is shown, never the path.
    expect(polled.host_lost.detail).toContain("host.stderr.log in the Goose dev profile folder");
    expect(polled.host_lost.detail).not.toContain("/p/");
    expect(polled.goose.process_state).toBe("unknown");
    await expect(service.respond({ run_id: run.run_id, interaction_id: waiting.pending.interaction_id, decision: "approve" }))
      .resolves.toMatchObject({ status: "outcome_unknown" });
    await expect(service.cancel({ run_id: run.run_id })).resolves.toMatchObject({ status: "outcome_unknown" });
    expect(starts).toEqual([1]);
    expect(requests.length).toBe(sent);
  });

  test("a poll in flight when the Host dies waits for the exit notice and reports the run lost, not unanswered", async () => {
    let dying = null;
    const { service, starts, exit, crashQuietly } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: (body) => asRun(running, body),
      poll: () => { crashQuietly(); setTimeout(() => dying(), 30); throw new Error("connection reset"); },
    }, resource);
    dying = () => exit();
    const run = await service.startBuilderRun(startCmd);
    const polled = await service.poll({ run_id: run.run_id });
    expect(polled.status).toBe("outcome_unknown");
    expect(polled.host_lost.detail).toContain("panicked");
    expect(starts).toEqual([1]);
  });

  test("a Host that is still running but does not answer stays an unconfirmed error", async () => {
    const { service } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: (body) => asRun(running, body),
      poll: () => { throw new Error("timeout"); },
    }, resource);
    const run = await service.startBuilderRun(startCmd);
    await expect(service.poll({ run_id: run.run_id })).rejects.toMatchObject({ code: "goose_dev_unconfirmed" });
  });

  test("S4-CO-01: a lost start reply keeps the run owned: it is read and stopped by its original ID, never started again", async () => {
    let accepted = null;
    const { service, requests } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: (body) => {
        if (accepted) return asRun(running, body);
        accepted = asRun(running, body);
        throw new Error("connection reset after the Host accepted");
      },
      poll: (body) => { expect(body.run_id).toBe(accepted.run_id); return asRun(running, body); },
      cancel: (body) => asRun({ ...running, status: "cancelled" }, body),
    }, resource);
    const error = await service.startBuilderRun(startCmd).catch((e) => e);
    expect(error.code).toBe("goose_dev_start_unconfirmed");
    expect(error.run_id).toBe(accepted.run_id);
    // No replacement: another start is refused while this one is unread.
    const again = await service.startBuilderRun({ ...startCmd, request_id: "req-2" }).catch((e) => e);
    expect(again).toMatchObject({ code: "goose_dev_start_unconfirmed", run_id: accepted.run_id });
    expect(requests.filter((r) => r.route === "start")).toHaveLength(1);
    await expect(service.poll({ run_id: accepted.run_id })).resolves.toMatchObject({ run_id: accepted.run_id, status: "running" });
    await expect(service.cancel({ run_id: accepted.run_id })).resolves.toMatchObject({ status: "cancelled" });
    // Read and ended: a new run may start.
    const next = await service.startBuilderRun({ ...startCmd, request_id: "req-3" });
    expect(next.run_id).not.toBe(accepted.run_id);
    expect(requests.filter((r) => r.route === "start")).toHaveLength(2);
  });

  test("S4-CO-01: the Host not knowing an unconfirmed start yet does not release it; the run registered later is read by its original ID", async () => {
    let registered = null; // the original start registers only after the first read
    const { service, requests } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: () => { throw new Error("connection reset"); },
      // The Host's own refusal body (devapi.rs `bad`): {"refused": "unknown_run"}.
      poll: (body) => (registered ? asRun(running, body) : { __httpStatus: 404, body: { refused: "unknown_run" } }),
      cancel: (body) => asRun({ ...running, status: "cancelled" }, body),
    }, resource);
    const error = await service.startBuilderRun(startCmd).catch((e) => e);
    expect(error.code).toBe("goose_dev_start_unconfirmed");
    const notYet = await service.poll({ run_id: error.run_id }).catch((e) => e);
    expect(notYet).toMatchObject({ code: "goose_dev_start_unconfirmed", run_id: error.run_id });
    // Still owned and still blocking a replacement start.
    await expect(service.startBuilderRun({ ...startCmd, request_id: "req-2" })).rejects.toMatchObject({ code: "goose_dev_start_unconfirmed", run_id: error.run_id });
    registered = true; // the queued original start registers now
    await expect(service.poll({ run_id: error.run_id })).resolves.toMatchObject({ run_id: error.run_id, status: "running" });
    await expect(service.cancel({ run_id: error.run_id })).resolves.toMatchObject({ status: "cancelled" });
    expect(requests.filter((r) => r.route === "start")).toHaveLength(1);
  });

  test("S4-CO-01: an unconfirmed start that the Host never registers stays owned until that Host ends, then is outcome_unknown", async () => {
    const { service, exit } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: () => { throw new Error("connection refused"); },
      poll: () => ({ __httpStatus: 404, body: { refused: "unknown_run" } }),
    }, resource);
    const error = await service.startBuilderRun(startCmd).catch((e) => e);
    for (let i = 0; i < 3; i += 1) {
      await expect(service.poll({ run_id: error.run_id })).rejects.toMatchObject({ code: "goose_dev_start_unconfirmed" });
    }
    exit();
    await expect(service.poll({ run_id: error.run_id })).resolves.toMatchObject({ run_id: error.run_id, status: "outcome_unknown", host_lost: { code: "goose_dev_host_lost" } });
  });

  test("S4-CO-01: another Agent cannot adopt an unconfirmed start; it is refused without that run's ID", async () => {
    let docId = "agent-a";
    const resourceFor = () => ({ ...resource, id: docId });
    const requests = [];
    const host = {
      start: async () => ({}), endpoint: () => "http://127.0.0.1:5555", token: () => "t".repeat(32),
      instance: () => 1, boot: () => ({ recovered_unknown: [] }), onExit: () => () => {}, signalStop: () => "signalled", stop: async () => "exited",
    };
    const service = createGooseDevService({
      readSwitch: () => ({ enabled: true, config: devConfig() }),
      createHost: () => host,
      createBindingStore: () => ({ bindSavedDraft: () => ({ record: { schema: "pupu.goose_dev.engine_binding.v1" } }) }),
      readSkeletonResource: async () => resourceFor(),
      fetchImpl: async (url, init) => {
        const route = url.split("/").pop();
        requests.push(route);
        if (route === "start") throw new Error("connection reset");
        return withJson({ ok: true, status: 200, text: async () => JSON.stringify(samples.capabilities[0]) });
      },
    });
    const a = await service.startBuilderRun({ ...startCmd, resource_id: "agent-a" }).catch((e) => e);
    expect(a).toMatchObject({ code: "goose_dev_start_unconfirmed", run_id: expect.stringMatching(/^run-/) });
    docId = "agent-b";
    const b = await service.startBuilderRun({ ...startCmd, resource_id: "agent-b", request_id: "req-b" }).catch((e) => e);
    expect(b.code).toBe("goose_dev_other_start_unconfirmed");
    expect(b.run_id).toBeUndefined();
    // The other Agent is told how long Run stays off and how to clear it.
    expect(b.message).toMatch(/until the Host reports it or stops/);
    expect(b.message).toMatch(/quit and reopen PuPu/);
    docId = "agent-a";
    const again = await service.startBuilderRun({ ...startCmd, resource_id: "agent-a", request_id: "req-a2" }).catch((e) => e);
    expect(again).toMatchObject({ code: "goose_dev_start_unconfirmed", run_id: a.run_id });
    expect(requests.filter((r) => r === "start")).toHaveLength(1);
  });

  test("a Host refusal without a body (401) is the Host refusing, not a protocol error", async () => {
    const { service } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: (body) => asRun(running, body),
      poll: () => ({ __httpStatus: 401, raw: "" }),
    }, resource);
    const run = await service.startBuilderRun(startCmd);
    await expect(service.poll({ run_id: run.run_id })).rejects.toMatchObject({ code: "goose_dev_host_http_401" });
  });

  test("S4-CO-03: only a refusal known to precede admission releases the start; any other HTTP answer keeps the original run ID", async () => {
    for (const [status, raw] of [[500, ""], [502, "bad gateway"], [409, JSON.stringify({ refused: "run_exists" })],
      [404, JSON.stringify({ refused: "unknown_run" })], [422, JSON.stringify({ refused: "run_busy" })], [401, JSON.stringify({ refused: "x" })],
      [401, "{}"], [401, " "], [422, JSON.stringify({ refused: "invalid_request", detail: "x" })], [422, ""], [422, "invalid_request"],
      [400, JSON.stringify({ refused: "invalid_request" })],
      [422, '{"refused":"run_busy","refused":"invalid_request"}'], [422, '{ "refused": "invalid_request" }'],
      [422, '{"refused":"invalid_request"}\n']]) {
      let first = null;
      const { service, requests } = lifecycle({
        capabilities: () => samples.capabilities[0],
        start: (body) => { first = first || body.run_id; return { __httpStatus: status, raw }; },
        poll: (body) => asRun(running, body),
      }, resource);
      const error = await service.startBuilderRun(startCmd).catch((e) => e);
      expect(error).toMatchObject({ code: "goose_dev_start_unconfirmed", run_id: first });
      const again = await service.startBuilderRun({ ...startCmd, request_id: "req-2" }).catch((e) => e);
      expect(again).toMatchObject({ code: "goose_dev_start_unconfirmed", run_id: first });
      expect(requests.filter((r) => r.route === "start")).toHaveLength(1);
      await expect(service.poll({ run_id: first })).resolves.toMatchObject({ run_id: first, status: "running" });
    }
    for (const [status, raw, code] of [[401, "", "goose_dev_host_http_401"], [422, JSON.stringify({ refused: "invalid_request" }), "goose_dev_host_invalid_request"]]) {
      let first = null;
      const { service, requests } = lifecycle({
        capabilities: () => samples.capabilities[0],
        start: (body) => {
          if (first) return asRun(running, body);
          first = body.run_id;
          return { __httpStatus: status, raw };
        },
      }, resource);
      const error = await service.startBuilderRun(startCmd).catch((e) => e);
      expect(error.code).toBe(code);
      expect(error.run_id).toBeUndefined();
      await expect(service.poll({ run_id: first })).rejects.toMatchObject({ code: "goose_dev_unknown_run" });
      const next = await service.startBuilderRun({ ...startCmd, request_id: "req-2" });
      expect(next.run_id).not.toBe(first);
      expect(requests.filter((r) => r.route === "start")).toHaveLength(2);
    }
  });

  test("S4-CO-03: a late reply for a run of a replaced Host is checked against that run's own session, not the new one", async () => {
    let releaseSlowPoll = null;
    let slow = false;
    const sessions = [];
    const { service, exit } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: (body) => { sessions.push(body.session_id); return asRun(running, body); },
      poll: (body) => (slow ? new Promise((resolve) => { releaseSlowPoll = () => resolve(asRun(running, body)); }) : asRun(running, body)),
      cancel: (body) => asRun({ ...running, status: "cancelled" }, body),
    }, resource);
    const first = await service.startBuilderRun(startCmd);
    slow = true;
    const late = service.poll({ run_id: first.run_id });
    await new Promise((r) => setTimeout(r, 10));
    slow = false;
    await expect(service.cancel({ run_id: first.run_id })).resolves.toMatchObject({ status: "cancelled" });
    exit(); // the first Host goes away; the next run starts a new Host and session
    const second = await service.startBuilderRun({ ...startCmd, request_id: "req-2" });
    expect(sessions[1]).not.toBe(sessions[0]);
    expect(second.session_id).toBe(sessions[1]);
    releaseSlowPoll(); // the first Host's late reply, in the first session
    await expect(late).resolves.toMatchObject({ run_id: first.run_id, session_id: sessions[0], status: "cancelled" });
    await expect(service.poll({ run_id: first.run_id })).resolves.toMatchObject({ status: "cancelled" });
  });

  test("S4-CO-03: a start reply arriving after its run ID was read as terminal does not overwrite it", async () => {
    let releaseStart = null;
    let startedId = null;
    const done = samples.runs.find((r) => r.status === "completed");
    const { service } = lifecycle({
      capabilities: () => samples.capabilities[0],
      // The start reply (non-terminal) for the same attempt, answered late.
      start: (body) => { startedId = body.run_id; return new Promise((resolve) => { releaseStart = () => resolve(asRun({ ...running, attempt_id: done.attempt_id }, body)); }); },
      poll: (body) => asRun(done, body),
    }, resource);
    const starting = service.startBuilderRun(startCmd);
    while (!startedId) await new Promise((r) => setTimeout(r, 5));
    await expect(service.poll({ run_id: startedId })).resolves.toMatchObject({ status: "completed" });
    releaseStart();
    await expect(starting).resolves.toMatchObject({ run_id: startedId, status: "completed" });
    await expect(service.poll({ run_id: startedId })).resolves.toMatchObject({ status: "completed" });
  });

  test("S4-CO-03: refusal shapes are matched on the bytes a real HTTP response carries (a UTF-8 BOM is not the exact body)", () => {
    // Jest's node environment has no fetch/Response, so this runs in a plain
    // Node child: the service's default fetch against a loopback server that
    // writes the exact bytes of each case.
    const { execFileSync } = require("child_process");
    const script = `
      const http = require("http");
      const { createGooseDevService } = require(${JSON.stringify(require.resolve("../../main/services/goose_dev/service"))});
      const samples = require(${JSON.stringify(require.resolve("../fixtures/goose_dev/host_samples.json"))});
      const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
      const exact = Buffer.from('{"refused":"invalid_request"}');
      const cases = [[422, Buffer.concat([BOM, exact]), false], [401, BOM, false], [422, Buffer.concat([exact, Buffer.from([0])]), false],
        [422, Buffer.from('{"refused":"invalid_request"}\\n'), false], [422, exact, true], [401, Buffer.alloc(0), true]];
      const running = samples.runs.find((r) => r.status === "running");
      (async () => {
        const out = [];
        for (const [status, bytes, releases] of cases) {
          let first = null;
          const server = http.createServer((req, res) => {
            let body = ""; req.on("data", (c) => { body += c; });
            req.on("end", () => {
              const b = JSON.parse(body);
              if (req.url.endsWith("/capabilities")) { res.end(JSON.stringify(samples.capabilities[0])); return; }
              if (!first) { first = b.run_id; res.writeHead(status); res.end(bytes); return; }
              res.end(JSON.stringify({ ...running, profile_id: b.profile_id, session_id: b.session_id, run_id: b.run_id, request_id: b.request_id }));
            });
          });
          await new Promise((r) => server.listen(0, "127.0.0.1", r));
          const port = server.address().port;
          const service = createGooseDevService({
            homeDir: "/nonexistent-home",
            readSwitch: () => ({ enabled: true, config: { profile_root: "/p", workspace_root: "/w", provider: { api_key: "k".repeat(16) } } }),
            createHost: () => ({ start: async () => ({}), endpoint: () => "http://127.0.0.1:" + port, token: () => "t".repeat(32), instance: () => 1,
              boot: () => ({ recovered_unknown: [] }), onExit: () => {}, signalStop: () => "s", stop: async () => "exited" }),
            createBindingStore: () => ({ bindSavedDraft: () => ({ record: {} }) }),
            readSkeletonResource: async () => ({ id: "a1", kind: "agent", edit_token: "e", draft_digest: "b".repeat(64), document: {} }),
          });
          const cmd = { resource_id: "a1", expected_edit_token: "e", request_id: "r1", inputs: {} };
          const error = await service.startBuilderRun(cmd).catch((e) => e);
          const again = await service.startBuilderRun({ ...cmd, request_id: "r2" }).catch((e) => e);
          out.push({ status, releases, code: error.code, kept: error.run_id === first, againCode: again.code || again.status });
          server.close();
        }
        process.stdout.write(JSON.stringify(out));
      })().catch((e) => { process.stderr.write(String(e && e.stack)); process.exit(1); });
    `;
    const results = JSON.parse(execFileSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 60000 }));
    // Only the exact bytes release the run ID (a fresh start then runs);
    // every other body keeps it, so the next start is refused.
    expect(results.map((r) => [r.status, r.releases, r.kept, r.againCode])).toEqual([
      [422, false, true, "goose_dev_start_unconfirmed"],
      [401, false, true, "goose_dev_start_unconfirmed"],
      [422, false, true, "goose_dev_start_unconfirmed"],
      [422, false, true, "goose_dev_start_unconfirmed"],
      [422, true, false, "running"],
      [401, true, false, "running"],
    ]);
    expect(results.filter((r) => !r.releases).every((r) => r.code === "goose_dev_start_unconfirmed")).toBe(true);
    expect(results.filter((r) => r.releases).some((r) => r.code === "goose_dev_start_unconfirmed")).toBe(false);
  });

  test("S4-CO-03: a complete late 404 from a Host Main already heard exit is the run lost, answered by the same Poll", async () => {
    let releaseSlowPoll = null;
    let slow = false;
    const { service, exit } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: (body) => asRun(running, body),
      poll: () => new Promise((resolve) => { releaseSlowPoll = () => resolve({ __httpStatus: 404, raw: JSON.stringify({ refused: "unknown_run" }) }); }),
    }, resource);
    const run = await service.startBuilderRun(startCmd);
    slow = true;
    const late = service.poll({ run_id: run.run_id });
    await new Promise((r) => setTimeout(r, 10));
    exit();
    releaseSlowPoll();
    await expect(late).resolves.toMatchObject({ run_id: run.run_id, status: "outcome_unknown", host_lost: { code: "goose_dev_host_lost" } });
    void slow;
  });

  test("S4-CO-03: a late non-terminal reply never overwrites a terminal state or a lost Host", async () => {
    let releaseSlowPoll = null;
    let slow = false;
    const { service, exit } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: (body) => asRun(running, body),
      poll: (body) => (slow ? new Promise((resolve) => { releaseSlowPoll = () => resolve(asRun(running, body)); }) : asRun(running, body)),
      cancel: (body) => asRun({ ...running, status: "cancelled" }, body),
    }, resource);
    const run = await service.startBuilderRun(startCmd);
    slow = true;
    const late = service.poll({ run_id: run.run_id }); // sent before Stop, answered after it
    await new Promise((r) => setTimeout(r, 10));
    slow = false;
    await expect(service.cancel({ run_id: run.run_id })).resolves.toMatchObject({ status: "cancelled" });
    releaseSlowPoll();
    await expect(late).resolves.toMatchObject({ status: "cancelled" });
    await expect(service.poll({ run_id: run.run_id })).resolves.toMatchObject({ status: "cancelled" });

    // The same with a Host that is lost while the slow reply is on its way.
    const second = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: (body) => asRun(running, body),
      poll: (body) => new Promise((resolve) => { releaseSlowPoll = () => resolve(asRun(running, body)); }),
    }, resource);
    const run2 = await second.service.startBuilderRun(startCmd);
    const late2 = second.service.poll({ run_id: run2.run_id });
    await new Promise((r) => setTimeout(r, 10));
    second.exit();
    releaseSlowPoll();
    await expect(late2).resolves.toMatchObject({ status: "outcome_unknown", host_lost: { code: "goose_dev_host_lost" } });
    void exit;
  });

  test("S4-CO-01: a lost start reply whose Host then dies is outcome_unknown by its original ID", async () => {
    let dying = null;
    let startedId = null;
    const { service, starts, exit, crashQuietly } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: (body) => { startedId = body.run_id; crashQuietly(); setTimeout(() => dying(), 30); throw new Error("connection reset"); },
    }, resource);
    dying = () => exit();
    const result = await service.startBuilderRun(startCmd);
    expect(result).toMatchObject({ run_id: startedId, request_id: "req-1", status: "outcome_unknown", pending: null, host_lost: { code: "goose_dev_host_lost" } });
    expect(result.host_lost.detail).toContain("panicked");
    await expect(service.poll({ run_id: startedId })).resolves.toMatchObject({ status: "outcome_unknown" });
    expect(starts).toEqual([1]);
  });

  test("S4-CO-02: a reply cut off after its headers, as the Host dies, is the run lost, not a JSON error", async () => {
    let exitNow = null;
    let polls = 0;
    const { service, exit, crashQuietly } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: (body) => asRun(running, body),
      poll: (body) => {
        polls += 1;
        if (polls === 1) return { __bodyFails: async () => { crashQuietly(); setTimeout(() => exitNow(), 30); } };
        return asRun(running, body);
      },
    }, resource);
    exitNow = () => exit();
    const run = await service.startBuilderRun(startCmd);
    const polled = await service.poll({ run_id: run.run_id });
    expect(polled).toMatchObject({ run_id: run.run_id, status: "outcome_unknown" });
    expect(polled.host_lost.detail).toContain("panicked");
  });

  test("S4-CO-02: a complete reply that is not JSON, from a live Host, stays a protocol error", async () => {
    const { service } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: (body) => asRun(running, body),
      poll: () => ({ __raw: "<html>not json</html>" }),
    }, resource);
    const run = await service.startBuilderRun(startCmd);
    await expect(service.poll({ run_id: run.run_id })).rejects.toMatchObject({ code: "goose_dev_protocol_error" });
  });

  test("a Host that is gone without an exit notice is not restarted for an old run", async () => {
    const { service, requests, starts, crashQuietly } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: (body) => asRun(running, body),
    }, resource);
    const run = await service.startBuilderRun(startCmd);
    crashQuietly();
    const sent = requests.length;
    await expect(service.poll({ run_id: run.run_id })).resolves.toMatchObject({ status: "outcome_unknown", host_lost: { code: "goose_dev_host_lost" } });
    expect(starts).toEqual([1]);
    expect(requests.length).toBe(sent);
  });

  test("a run that had ended keeps its result after the Host exits", async () => {
    const completed = samples.runs.find((r) => r.status === "completed");
    const { service, exit } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: (body) => asRun(completed, body),
    }, resource);
    const run = await service.startBuilderRun(startCmd);
    exit();
    const after = await service.poll({ run_id: run.run_id });
    expect(after.status).toBe("completed");
    expect(after.host_lost).toBeUndefined();
  });

  test("a new run starts a new Host and a new dev session, and shows what the old Host left unknown", async () => {
    const { service, requests, starts, exit } = lifecycle({
      capabilities: () => samples.capabilities[0],
      start: (body) => asRun(running, body),
    }, resource, { recovered: ["inv-left-1"] });
    const first = await service.startBuilderRun(startCmd);
    exit();
    const second = await service.startBuilderRun({ ...startCmd, request_id: "req-2" });
    expect(starts).toEqual([1, 2]);
    const sessions = requests.filter((r) => r.route === "start").map((r) => r.body.session_id);
    expect(sessions[0]).not.toBe(sessions[1]);
    expect(second.host_recovered_unknown).toEqual(["inv-left-1"]);
    await expect(service.poll({ run_id: first.run_id })).resolves.toMatchObject({ status: "outcome_unknown" });
    await expect(service.status()).resolves.toMatchObject({ enabled: true, recovered_unknown: ["inv-left-1"] });
  });
});

describe("goose dev Builder tool library (through the IPC handler)", () => {
  // The production entry point: the GOOSE_DEV.BUILDER_TOOLKIT_CATALOG handler
  // registered by registerGooseDevHandlers, reading the runtime tool catalog
  // the Builder's toolkit pool and tool picker read (LIST_TOOL_MODAL_CATALOG).
  const handlerFor = (switchState, runtimeCatalog) => {
    const handlers = new Map();
    const reads = [];
    const service = createGooseDevService({
      readSwitch: () => switchState,
      createHost: () => { throw new Error("no Host expected"); },
      fetchImpl: () => { throw new Error("no request expected"); },
      readSkeletonResource: () => { throw new Error("no store read expected"); },
    });
    registerGooseDevHandlers({
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      gooseDevService: service,
      readRuntimeToolCatalog: async () => { reads.push(1); return runtimeCatalog; },
      isTrustedSender: () => true,
    });
    return { invoke: () => handlers.get(CHANNELS.GOOSE_DEV.BUILDER_TOOLKIT_CATALOG)({}), reads };
  };
  const runtime = { toolkits: [{ toolkitId: "core", tools: [{ name: "read" }] }], count: 1 };
  const squatter = { toolkits: [...runtime.toolkits, { toolkitId: "openbox.dev", source: "local", tools: [{ name: "file_sha256" }] }], count: 2 };

  test("off: refused without reading anything, so the Builder reads the runtime catalog itself, unchanged", async () => {
    const { invoke, reads } = handlerFor({ enabled: false, reason: "switch_off" }, squatter);
    await expect(invoke()).resolves.toMatchObject({ ok: false, code: "goose_dev_disabled" });
    expect(reads).toEqual([]);
  });

  test("on: OpenBox's dev toolkit is listed with the ID the Host serves", async () => {
    const { invoke } = handlerFor({ enabled: true, config: devConfig() }, runtime);
    const reply = await invoke();
    expect(reply.ok).toBe(true);
    expect(reply.value.toolkits.map((r) => r.toolkitId)).toEqual(["core", "openbox.dev"]);
    expect(reply.value.toolkits[1]).toEqual(DEV_TOOLKIT); // a redacted copy crosses IPC
    expect(reply.value.count).toBe(2);
  });

  test("on: the openbox.dev ID is reserved, a local toolkit claiming it is not offered", async () => {
    const { invoke } = handlerFor({ enabled: true, config: devConfig() }, squatter);
    const reply = await invoke();
    expect(reply.value.toolkits.filter((r) => r.toolkitId === "openbox.dev")).toEqual([DEV_TOOLKIT]);
    expect(reply.value.toolkits.some((r) => r.source === "local")).toBe(false);
  });

  test("on: an unreadable runtime catalog is an error, not an empty library", async () => {
    const { invoke } = handlerFor({ enabled: true, config: devConfig() }, { nope: true });
    await expect(invoke()).resolves.toMatchObject({ ok: false, code: "goose_dev_protocol_error" });
  });
});

describe("goose dev IPC envelope", () => {
  test("S4-CO-01: an unconfirmed start crosses IPC with the run ID to read; other fields never do", async () => {
    const handlers = new Map();
    const run_id = `run-${"a".repeat(24)}`;
    registerGooseDevHandlers({
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      gooseDevService: {
        startBuilderRun: async () => { throw Object.assign(new Error("may have started"), { code: "goose_dev_start_unconfirmed", run_id, token: "secret" }); },
        poll: async () => { throw Object.assign(new Error("x"), { code: "goose_dev_unconfirmed", run_id: "not-a-run-id" }); },
      },
      readRuntimeToolCatalog: async () => ({ toolkits: [] }),
      isTrustedSender: () => true,
    });
    const start = await handlers.get(CHANNELS.GOOSE_DEV.START_BUILDER_RUN)({}, {});
    expect(start).toEqual({ ok: false, code: "goose_dev_start_unconfirmed", message: "may have started", run_id });
    const poll = await handlers.get(CHANNELS.GOOSE_DEV.POLL)({}, {});
    expect(Object.keys(poll).sort()).toEqual(["code", "message", "ok"]);
  });
});

describe("goose dev engine binding records", () => {
  test("written from the store's digest, reused while it matches, replaced when stale", () => {
    const fsMap = new Map();
    const store = createBindingStore("/p", { gooseBinarySha256: SHA }, {
      readFile: (f) => { if (!fsMap.has(f)) throw new Error("missing"); return fsMap.get(f); },
      writeAtomic: (f, data) => fsMap.set(f, data),
      mkdir: () => {},
    });
    const doc = { nodes: [{ type: "agent", config: { kernel: { profile: { provider: "openai" } } } }] };
    const first = store.bindSavedDraft({ resourceId: "agent-1", draftDigest: "c".repeat(64), document: doc });
    expect(first.written).toBe(true);
    expect(checkBinding(first.record)).toBe(true);
    expect(first.record).toMatchObject({ provider: "openai", draft_digest: "c".repeat(64), goose_artifact: { version: "1.61.1", binary_sha256: SHA } });
    expect(store.bindSavedDraft({ resourceId: "agent-1", draftDigest: "c".repeat(64), document: doc }).written).toBe(false);
    expect(store.bindSavedDraft({ resourceId: "agent-1", draftDigest: "d".repeat(64), document: doc }).written).toBe(true);
    expect(store.read("agent-1").draft_digest).toBe("d".repeat(64));
    expect(() => store.bindSavedDraft({ resourceId: "../x", draftDigest: "c".repeat(64), document: doc })).toThrow();
  });
});

const createHostProcessFor = ({ platform, touched }) => {
  const { createHostProcess } = require("../../main/services/goose_dev/host_process");
  const note = (what) => (...args) => { touched.push([what, args[0]]); };
  return createHostProcess(devConfig(), {
    platform,
    spawn: note("spawn"), readFile: note("readFile"), writeFile: note("writeFile"), writeHostBinary: note("writeHostBinary"),
    mkdir: note("mkdir"), openLog: note("openLog"),
  });
};

describe("goose dev Host start failure", () => {
  test("the Host's own reason and the log path reach the caller", async () => {
    const { EventEmitter } = require("events");
    const { createHostProcess } = require("../../main/services/goose_dev/host_process");
    const crypto = require("crypto");
    const binary = Buffer.from("host");
    const config = { ...devConfig(), host_binary_sha256: crypto.createHash("sha256").update(binary).digest("hex") };
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.pid = 424242;
    const log = "Error: Custom { kind: Other, error: \"cannot keep a copy of the unreadable children record /p/children.json as /p/children.json.unresolved (x). Manual step: ...\" }\n";
    const host = createHostProcess(config, {
      spawn: () => child,
      readFile: (f) => (f === config.host_binary ? binary : log),
      readLog: () => log,
      writeFile: () => {},
      writeHostBinary: () => {},
      mkdir: () => {},
      openLog: () => 99,
    });
    const started = host.start();
    child.emit("exit", 1);
    const error = await started.catch((e) => e);
    expect(error.code).toBe("goose_dev_host_unavailable");
    expect(error.message).toContain("Manual step");
    // The profile is outside the home directory here: the log is named, its path is not.
    expect(error.message).toContain("host.stderr.log in the Goose dev profile folder");
    expect(error.message).not.toContain(config.profile_root);
  });

  test("a log under the home directory is shown as ~/..., never with the account's path", () => {
    const { logLabel } = require("../../main/services/goose_dev/redact");
    expect(logLabel("/Users/marker/.pupu/goose-dev/profile/host.stderr.log", "/Users/marker")).toBe("~/.pupu/goose-dev/profile/host.stderr.log");
    expect(logLabel("/Volumes/Other/profile/host.stderr.log", "/Users/marker")).toBe("host.stderr.log in the Goose dev profile folder");
    expect(logLabel("/Users/markerx/profile/host.stderr.log", "/Users/marker")).toBe("host.stderr.log in the Goose dev profile folder");
  });

  test("on Windows the Host is never prepared or started (its dev entry is Unix only)", async () => {
    const touched = [];
    const host = createHostProcessFor({ platform: "win32", touched });
    await expect(host.start()).rejects.toMatchObject({ code: "goose_dev_unsupported_platform" });
    expect(touched).toEqual([]);
  });
});

describe("goose dev Host process exit", () => {
  const { EventEmitter } = require("events");
  const { createHostProcess } = require("../../main/services/goose_dev/host_process");
  const crypto = require("crypto");
  const make = () => {
    const binary = Buffer.from("host");
    const config = { ...devConfig(), host_binary_sha256: crypto.createHash("sha256").update(binary).digest("hex") };
    const children = [];
    const host = createHostProcess(config, {
      spawn: () => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stdout.setEncoding = () => {};
        child.pid = 424242 + children.length;
        child.kill = () => {};
        children.push(child);
        return child;
      },
      readFile: (f) => (f === config.host_binary ? binary : "Error: boom\n"),
      readLog: () => "Error: boom\n",
      writeFile: () => {},
      writeHostBinary: () => {},
      mkdir: () => {},
      openLog: () => 99,
    });
    const boot = () => {
      const b = clone(samples.bootstrap);
      b.token = "t".repeat(32);
      children[children.length - 1].stdout.emit("data", `${JSON.stringify(b)}\n`);
    };
    return { host, children, boot };
  };

  test("a running Host's exit reaches onExit once, with its instance; the next start is a new instance", async () => {
    const { host, children, boot } = make();
    const heard = [];
    host.onExit((info) => heard.push(info));
    const first = host.start();
    boot();
    await first;
    expect(host.instance()).toBe(1);
    children[0].emit("exit", null, "SIGKILL");
    expect(host.phase()).toBe("stopped");
    expect(host.instance()).toBe(0);
    expect(heard).toEqual([expect.objectContaining({ instance: 1, signal: "SIGKILL", stopping: false, reason: "Error: boom" })]);
    const second = host.start();
    boot();
    await second;
    expect(host.instance()).toBe(2);
  });

  test("an orderly stop is reported as stopping; a Host that never started reports nothing", async () => {
    const { host, children, boot } = make();
    const heard = [];
    host.onExit((info) => heard.push(info));
    const started = host.start();
    boot();
    await started;
    const stopped = host.stop();
    children[0].emit("exit", 0, null);
    await expect(stopped).resolves.toBe("exited");
    expect(heard).toEqual([expect.objectContaining({ instance: 1, stopping: true })]);
    const failed = host.start();
    children[1].emit("exit", 1, null);
    await expect(failed).rejects.toMatchObject({ code: "goose_dev_host_unavailable" });
    expect(heard).toHaveLength(1);
  });
});

describe("goose dev IPC caller isolation (S4-SEC-01)", () => {
  test("every channel refuses a caller that is not PuPu's main window main frame, before the service is touched", async () => {
    const handlers = new Map();
    const touched = [];
    const service = new Proxy({}, { get: (_t, name) => (name === "redact" ? undefined : (...args) => { touched.push(name); return args; }) });
    const main = { webContents: {} };
    main.webContents.mainFrame = { id: "main" };
    const trusted = (event) => event.sender === main.webContents && event.senderFrame === main.webContents.mainFrame;
    registerGooseDevHandlers({
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      gooseDevService: service,
      readRuntimeToolCatalog: async () => { touched.push("catalog"); return { toolkits: [] }; },
      isTrustedSender: trusted,
    });
    expect([...handlers.keys()].sort()).toEqual(Object.values(CHANNELS.GOOSE_DEV).sort());
    const foreign = [{}, { sender: {}, senderFrame: main.webContents.mainFrame }, { sender: main.webContents, senderFrame: { id: "iframe" } }];
    for (const fn of handlers.values()) {
      for (const event of foreign) {
        await expect(fn(event, {})).resolves.toEqual({ ok: false, code: "goose_dev_invalid_sender", message: expect.any(String) });
      }
    }
    expect(touched).toEqual([]);
    await handlers.get(CHANNELS.GOOSE_DEV.STATUS)({ sender: main.webContents, senderFrame: main.webContents.mainFrame });
    expect(touched).toEqual(["status"]);
  });

  test("registration without a sender check is refused", () => {
    expect(() => registerGooseDevHandlers({ ipcMain: { handle: () => {} }, gooseDevService: {}, readRuntimeToolCatalog: async () => ({}) })).toThrow();
  });
});

describe("goose dev renderer-facing diagnostics (S4-SEC-03)", () => {
  test("a lost Host run reaches the renderer without the home directory, the provider key or the Host token", async () => {
    const homeDir = "/Users/someone-marker";
    const key = "sk-provider-key-marker-123";
    const token = "t".repeat(32);
    const config = { ...devConfig(), profile_root: `${homeDir}/.pupu/goose-dev/profile`, provider: { ...devConfig().provider, api_key: key } };
    const listeners = new Set();
    let running = false;
    let instance = 0;
    const handlers = new Map();
    const running_ = samples.runs.find((r) => r.status === "running");
    const service = createGooseDevService({
      homeDir,
      readSwitch: () => ({ enabled: true, config }),
      createHost: () => ({
        start: async () => { if (!running) { running = true; instance += 1; } return {}; },
        endpoint: () => "http://127.0.0.1:5555",
        token: () => (running ? token : null), // production clears it before onExit
        instance: () => (running ? instance : 0),
        boot: () => ({ recovered_unknown: [] }),
        onExit: (fn) => listeners.add(fn),
        signalStop: () => "signalled",
        stop: async () => "exited",
      }),
      createBindingStore: () => ({ bindSavedDraft: () => ({ record: {} }) }),
      readSkeletonResource: async () => ({ id: "a1", kind: "agent", edit_token: "e", draft_digest: "b".repeat(64), document: {} }),
      fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body);
        const reply = url.endsWith("/capabilities") ? samples.capabilities[0]
          : { ...clone(running_), profile_id: body.profile_id, session_id: body.session_id, run_id: body.run_id, request_id: body.request_id || "r1" };
        return withJson({ ok: true, status: 200, text: async () => JSON.stringify(reply) });
      },
    });
    registerGooseDevHandlers({
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      gooseDevService: service,
      readRuntimeToolCatalog: async () => ({ toolkits: [] }),
      isTrustedSender: () => true,
    });
    const started = await handlers.get(CHANNELS.GOOSE_DEV.START_BUILDER_RUN)({}, { resource_id: "a1", expected_edit_token: "e", request_id: "r1", inputs: {} });
    expect(started.ok).toBe(true);
    running = false;
    for (const fn of listeners) {
      fn({ instance, code: 101, signal: null, stopping: false, log: `${homeDir}/.pupu/goose-dev/profile/host.stderr.log`,
        reason: `Error: provider rejected ${key} with token ${token} in ${homeDir}/x\u0007` });
    }
    const polled = await handlers.get(CHANNELS.GOOSE_DEV.POLL)({}, { run_id: started.value.run_id });
    expect(polled.ok).toBe(true);
    expect(polled.value.status).toBe("outcome_unknown");
    const seen = JSON.stringify(polled);
    for (const secret of [homeDir, key, token, "\\u0007"]) expect(seen).not.toContain(secret);
    expect(polled.value.host_lost.detail).toContain("~/.pupu/goose-dev/profile/host.stderr.log");
    expect(polled.value.host_lost.detail).toContain("[redacted]");
    // The text claims no more than the recorded state: Goose's exit is unconfirmed.
    expect(polled.value.host_lost.message).toMatch(/could not confirm whether Goose stopped/);
    expect(polled.value.host_lost.message).not.toMatch(/Goose was stopped/);
  });
});

describe("goose dev error messages over IPC (S4-SEC-03)", () => {
  test("a log whose last 64 KiB hold no line break shows no cut piece of it, only the generic message and the log pointer (real log read)", async () => {
    if (process.platform === "win32") return;
    const fs = require("fs");
    const os = require("os");
    const crypto = require("crypto");
    const { EventEmitter } = require("events");
    const { createHostProcess } = require("../../main/services/goose_dev/host_process");
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "goose-dev-noline-")));
    try {
      const profile = path.join(base, "profile");
      fs.mkdirSync(profile, { mode: 0o700 });
      // One line longer than the tail window, cut off without a final line
      // break (the Host died mid-write): the window starts inside it.
      const secret = "FAKEKEY" + "q".repeat(70 * 1024) + "TAILOFSECRET";
      fs.writeFileSync(path.join(profile, "host.stderr.log"), `Error: auth ${secret}`, { mode: 0o600 });
      const binary = Buffer.from("host");
      const config = { ...devConfig(), profile_root: profile, host_binary_sha256: crypto.createHash("sha256").update(binary).digest("hex") };
      const service = createGooseDevService({
        homeDir: "/Users/marker-home",
        readSwitch: () => ({ enabled: true, config }),
        createHost: (cfg, opts) => createHostProcess(cfg, { ...opts, readFile: () => binary,
          spawn: () => { const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {}; child.pid = 999997; setImmediate(() => child.emit("exit", 1)); return child; } }),
        createBindingStore: () => ({ bindSavedDraft: () => ({ record: {} }) }),
        readSkeletonResource: async () => ({ id: "a1", kind: "agent", edit_token: "e", draft_digest: "b".repeat(64), document: {} }),
        fetchImpl: () => { throw new Error("no request expected"); },
      });
      const handlers = new Map();
      registerGooseDevHandlers({ ipcMain: { handle: (c, fn) => handlers.set(c, fn) }, gooseDevService: service,
        readRuntimeToolCatalog: async () => ({ toolkits: [] }), isTrustedSender: () => true });
      const reply = await handlers.get(CHANNELS.GOOSE_DEV.START_BUILDER_RUN)({}, { resource_id: "a1", expected_edit_token: "e", request_id: "r1", inputs: {} });
      expect(reply.ok).toBe(false);
      expect(reply.message).not.toContain("TAILOFSECRET");
      expect(reply.message).not.toContain("qqqq");
      expect(reply.message).toMatch(/OpenBox Host exited during start \(log: host\.stderr\.log in the Goose dev profile folder\)/);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  test("a long Host start error is redacted whole before any limit: a path at the old cut point never leaks a prefix (real log read)", async () => {
    if (process.platform === "win32") return;
    const fs = require("fs");
    const os = require("os");
    const crypto = require("crypto");
    const { EventEmitter } = require("events");
    const { createHostProcess } = require("../../main/services/goose_dev/host_process");
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "goose-dev-cut-")));
    try {
      const profile = path.join(base, "profile");
      fs.mkdirSync(profile, { mode: 0o700 });
      const record = `${profile}/host/children.json`;
      // The old 600-character cut falls inside the first absolute path.
      const lead = "Error: Custom { kind: Other, error: \"cannot keep a copy of the unreadable children record ";
      const pad = "p".repeat(600 - lead.length - 10);
      const line = `${lead}${pad} ${record} as ${record}.unresolved (x). Manual step: confirm that no OpenBox Goose or worker process of this dev profile is still running, then move ${record} away; the Host starts again after that." }`;
      // Older lines first, so the tail read (not a whole-file read) is what finds it.
      fs.writeFileSync(path.join(profile, "host.stderr.log"), `${"old line\n".repeat(130000)}${line}\n`, { mode: 0o600 });
      const binary = Buffer.from("host");
      const config = { ...devConfig(), profile_root: profile, host_binary_sha256: crypto.createHash("sha256").update(binary).digest("hex") };
      const service = createGooseDevService({
        homeDir: "/Users/marker-home",
        readSwitch: () => ({ enabled: true, config }),
        createHost: (cfg, opts) => createHostProcess(cfg, { ...opts, readFile: () => binary,
          spawn: () => { const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {}; child.pid = 999998; setImmediate(() => child.emit("exit", 1)); return child; } }),
        createBindingStore: () => ({ bindSavedDraft: () => ({ record: {} }) }),
        readSkeletonResource: async () => ({ id: "a1", kind: "agent", edit_token: "e", draft_digest: "b".repeat(64), document: {} }),
        fetchImpl: () => { throw new Error("no request expected"); },
      });
      const handlers = new Map();
      registerGooseDevHandlers({ ipcMain: { handle: (c, fn) => handlers.set(c, fn) }, gooseDevService: service,
        readRuntimeToolCatalog: async () => ({ toolkits: [] }), isTrustedSender: () => true });
      const reply = await handlers.get(CHANNELS.GOOSE_DEV.START_BUILDER_RUN)({}, { resource_id: "a1", expected_edit_token: "e", request_id: "r1", inputs: {} });
      expect(reply.ok).toBe(false);
      expect(reply.message).not.toContain(base);
      expect(reply.message).not.toContain(base.slice(0, 12)); // no path prefix either
      expect(reply.message).toContain("<Goose dev profile folder>/host/children.json.unresolved");
      expect(reply.message).toMatch(/Manual step: .*then move <Goose dev profile folder>\/host\/children\.json away/);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  test("a profile outside the home directory never crosses IPC by its path or its real path, in start errors or recovery refusals", async () => {
    const fs = require("fs");
    const os = require("os");
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "goose-dev-alias-")));
    try {
      const real = path.join(base, "real-profile");
      fs.mkdirSync(real, { mode: 0o700 });
      const viaLink = path.join(base, "linked-profile");
      fs.symlinkSync(real, viaLink);
      const kept = (root) => `${root}/host/children.json.unresolved`;
      const config = { ...devConfig(), profile_root: viaLink };
      const handlersFor = (service) => {
        const handlers = new Map();
        registerGooseDevHandlers({ ipcMain: { handle: (c, fn) => handlers.set(c, fn) }, gooseDevService: service,
          readRuntimeToolCatalog: async () => ({ toolkits: [] }), isTrustedSender: () => true });
        return (channel, command) => handlers.get(channel)({}, command);
      };
      const common = {
        homeDir: "/Users/marker-home",
        readSwitch: () => ({ enabled: true, config }),
        createBindingStore: () => ({ bindSavedDraft: () => ({ record: {} }) }),
        readSkeletonResource: async () => ({ id: "a1", kind: "agent", edit_token: "e", draft_digest: "b".repeat(64), document: {} }),
      };
      const cmd = { resource_id: "a1", expected_edit_token: "e", request_id: "r1", inputs: {} };
      // 1. The Host refuses to start, naming the children record by its real path.
      const failing = createGooseDevService({ ...common,
        createHost: () => ({ start: async () => { throw Object.assign(new Error(`OpenBox Host stopped during start: Error: cannot keep a copy of the unreadable children record ${real}/host/children.json as ${kept(real)} (x). Manual step: confirm no process is running, then move ${real}/host/children.json away`), { code: "goose_dev_host_unavailable" }); },
          endpoint: () => "", token: () => null, instance: () => 0, boot: () => null, onExit: () => {}, signalStop: () => "none", stop: async () => "exited" }),
        fetchImpl: () => { throw new Error("no request expected"); },
      });
      const startReply = await handlersFor(failing)(CHANNELS.GOOSE_DEV.START_BUILDER_RUN, cmd);
      expect(startReply.ok).toBe(false);
      expect(startReply.message).not.toContain(base);
      expect(startReply.message).toContain("<Goose dev profile folder>/host/children.json.unresolved");
      expect(startReply.message).toContain("Manual step");
      // 2. A recovery refusal in a run snapshot names the kept copy by the configured (linked) path.
      const refusedSample = samples.runs.find((r) => r.status === "refused");
      const working = createGooseDevService({ ...common,
        createHost: () => ({ start: async () => ({}), endpoint: () => "http://127.0.0.1:5555", token: () => "t".repeat(32), instance: () => 1,
          boot: () => ({ recovered_unknown: [] }), onExit: () => {}, signalStop: () => "signalled", stop: async () => "exited" }),
        fetchImpl: async (url, init) => {
          const body = JSON.parse(init.body);
          const reply = url.endsWith("/capabilities") ? samples.capabilities[0]
            : { ...clone(refusedSample), profile_id: body.profile_id, session_id: body.session_id, run_id: body.run_id, request_id: body.request_id,
              refusal: { code: "goose_unavailable", detail: `The previous children record could not be read and was kept as ${kept(viaLink)}. Manual step: delete ${kept(real)}; Goose dev runs are refused until then.` } };
          return withJson({ ok: true, status: 200, text: async () => JSON.stringify(reply) });
        },
      });
      const run = await handlersFor(working)(CHANNELS.GOOSE_DEV.START_BUILDER_RUN, cmd);
      expect(run.ok).toBe(true);
      expect(JSON.stringify(run)).not.toContain(base);
      expect(run.value.refusal.detail).toBe("The previous children record could not be read and was kept as <Goose dev profile folder>/host/children.json.unresolved. " +
        "Manual step: delete <Goose dev profile folder>/host/children.json.unresolved; Goose dev runs are refused until then.");
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  test("a start failure naming the log path and the Host's stderr line is redacted in the envelope message", async () => {
    const handlers = new Map();
    const { createRedactor } = require("../../main/services/goose_dev/redact");
    const redact = createRedactor({ homeDir: "/home/marker", secrets: () => ["sk-marker-key-1234"] });
    registerGooseDevHandlers({
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      gooseDevService: {
        redact: redact.deep,
        status: async () => { throw Object.assign(new Error("OpenBox Host stopped during start: Error: bad key sk-marker-key-1234 (log: /home/marker/.pupu/goose-dev/profile/host.stderr.log)"), { code: "goose_dev_host_unavailable" }); },
      },
      readRuntimeToolCatalog: async () => ({ toolkits: [] }),
      isTrustedSender: () => true,
    });
    const reply = await handlers.get(CHANNELS.GOOSE_DEV.STATUS)({});
    expect(reply.code).toBe("goose_dev_host_unavailable");
    expect(reply.message).toBe("OpenBox Host stopped during start: Error: bad key [redacted] (log: ~/.pupu/goose-dev/profile/host.stderr.log)");
  });
});

describe("goose dev redaction by protocol path (S4-SEC-03)", () => {
  test("only the checked run identifiers cross unchanged; nested free fields, approval arguments included, are redacted", () => {
    const { createRedactor } = require("../../main/services/goose_dev/redact");
    const waiting = clone(samples.runs.find((r) => r.status === "waiting" && r.pending));
    const key = "sk-marker-key-1234";
    waiting.pending.arguments = { path: "/h/secret/file", nested: { run_id: key, interaction_id: "/h/x", deep: [key] } };
    waiting.messages = [{ role: "assistant", text: `using ${key} in /h/work` }];
    const r = createRedactor({ homeDir: "/h", secrets: () => [key, waiting.run_id, waiting.pending.interaction_id] });
    waiting.pending.arguments["/h/secret-key-name"] = "v";
    waiting.pending.arguments[key] = "v2";
    waiting.pending.expires_at = "/h/expiry";
    const out = r.deep(waiting, () => true);
    expect(out.run_id).toBe(waiting.run_id);
    expect(out.attempt_id).toBe(waiting.attempt_id);
    expect(out.session_id).toBe(waiting.session_id);
    expect(out.pending.interaction_id).toBe(waiting.pending.interaction_id);
    expect(out.pending.arguments_sha256).toBe(waiting.pending.arguments_sha256);
    // Keys that only look like identifiers, inside free data, are text.
    // Keys of free objects are redacted too; expires_at is display text.
    expect(out.pending.arguments).toEqual({ path: "~/secret/file", nested: { run_id: "[redacted]", interaction_id: "~/x", deep: ["[redacted]"] },
      "~/secret-key-name": "v", "[redacted]": "v2" });
    expect(out.pending.expires_at).toBe("~/expiry");
    expect(() => checkRun(out)).not.toThrow();
    expect(out.messages[0].text).toBe("using [redacted] in ~/work");
    // The same value not vouched for as a checked run is plain data:
    // claiming the run schema keeps nothing.
    const free = r.deep(waiting);
    expect(free.schema).toBe(waiting.schema);
    expect(free.run_id).toBe("[redacted]");
    expect(free.pending.interaction_id).toBe("[redacted]");
  });

  test("through the service: only runs Main checked keep identifiers; a non-run response claiming the run schema does not", () => {
    const key = "sk-marker-key-5678";
    const service = createGooseDevService({
      homeDir: "/h",
      readSwitch: () => ({ enabled: true, config: { ...devConfig(), provider: { ...devConfig().provider, api_key: key } } }),
      createHost: () => { throw new Error("no Host expected"); },
      fetchImpl: () => { throw new Error("no request expected"); },
      readSkeletonResource: () => { throw new Error("no store read expected"); },
    });
    const forged = { schema: "openbox.goose_dev.run.v1", run_id: key, pending: { interaction_id: `/h/${key}` } };
    expect(service.redact(forged)).toEqual({ schema: "openbox.goose_dev.run.v1", run_id: "[redacted]", pending: { interaction_id: "~/[redacted]" } });
  });
});

describe("goose dev Poll → Respond / Stop round trip over IPC (S4-SEC-03)", () => {
  test("the renderer answers and stops with the redacted values it was given; the Host gets the right identifiers", async () => {
    const homeDir = "/Users/marker-home";
    const key = "sk-provider-marker-999";
    const config = { ...devConfig(), provider: { ...devConfig().provider, api_key: key } };
    const waiting = clone(samples.runs.find((r) => r.status === "waiting" && r.pending));
    waiting.pending.arguments = { path: `${homeDir}/notes.txt`, token: key };
    const sent = [];
    const handlers = new Map();
    const as = (template, body) => ({ ...clone(template), profile_id: body.profile_id, session_id: body.session_id, run_id: body.run_id, request_id: body.request_id || "r1" });
    const service = createGooseDevService({
      homeDir,
      readSwitch: () => ({ enabled: true, config }),
      createHost: () => ({
        start: async () => ({}), endpoint: () => "http://127.0.0.1:5555", // A secret that happens to equal a protocol identifier: only the
        // checked-run path keeps it, so the answer still reaches the Host.
        token: () => waiting.pending.interaction_id, instance: () => 1,
        boot: () => ({ recovered_unknown: [] }), onExit: () => {}, signalStop: () => "signalled", stop: async () => "exited",
      }),
      createBindingStore: () => ({ bindSavedDraft: () => ({ record: {} }) }),
      readSkeletonResource: async () => ({ id: "a1", kind: "agent", edit_token: "e", draft_digest: "b".repeat(64), document: {} }),
      fetchImpl: async (url, init) => {
        const route = url.split("/").pop();
        const body = JSON.parse(init.body);
        sent.push({ route, body });
        const reply = route === "capabilities" ? samples.capabilities[0]
          : route === "cancel" ? as({ ...samples.runs.find((r) => r.status === "running"), status: "cancelled", attempt_id: waiting.attempt_id }, body)
            : as(waiting, body);
        return withJson({ ok: true, status: 200, text: async () => JSON.stringify(reply) });
      },
    });
    registerGooseDevHandlers({
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      gooseDevService: service,
      readRuntimeToolCatalog: async () => ({ toolkits: [] }),
      isTrustedSender: () => true,
    });
    const call = (channel, command) => handlers.get(channel)({}, command);
    const started = await call(CHANNELS.GOOSE_DEV.START_BUILDER_RUN, { resource_id: "a1", expected_edit_token: "e", request_id: "r1", inputs: {} });
    expect(started.ok).toBe(true);
    const polled = await call(CHANNELS.GOOSE_DEV.POLL, { run_id: started.value.run_id });
    expect(polled.value.pending.arguments).toEqual({ path: "~/notes.txt", token: "[redacted]" });
    expect(JSON.stringify(polled)).not.toContain(key);
    expect(JSON.stringify(polled)).not.toContain(homeDir);
    const answered = await call(CHANNELS.GOOSE_DEV.RESPOND, { run_id: polled.value.run_id, interaction_id: polled.value.pending.interaction_id, decision: "approve" });
    expect(answered.ok).toBe(true);
    const respond = sent.find((r) => r.route === "respond").body;
    expect(respond.interaction_id).toBe(waiting.pending.interaction_id);
    expect(respond.arguments_sha256).toBe(waiting.pending.arguments_sha256);
    expect(respond.run_id).toBe(started.value.run_id);
    const stopped = await call(CHANNELS.GOOSE_DEV.CANCEL, { run_id: polled.value.run_id });
    expect(stopped).toMatchObject({ ok: true, value: { status: "cancelled", run_id: started.value.run_id } });
    expect(sent.find((r) => r.route === "cancel").body.run_id).toBe(started.value.run_id);
  });
});

describe("goose dev switch on Windows", () => {
  test("the experiment is refused before dev.json is read; with the switch off nothing changes", () => {
    const { readDevSwitch } = require("../../main/services/goose_dev/config");
    const readConfig = jest.fn(() => ({ text: "{}" }));
    expect(readDevSwitch({ env: { PUPU_GOOSE_DEV: "1" }, homeDir: "C:\\Users\\m", readConfig, platform: "win32" }))
      .toEqual({ enabled: false, reason: "unsupported_platform" });
    expect(readConfig).not.toHaveBeenCalled();
    expect(readDevSwitch({ env: {}, homeDir: "C:\\Users\\m", readConfig, platform: "win32" })).toEqual({ enabled: false, reason: "switch_off" });
    expect(readConfig).not.toHaveBeenCalled();
  });
});

describe("goose dev private profile files (S4-SEC-02)", () => {
  const fs = require("fs");
  const os = require("os");
  const { ensurePrivateDir, openPrivateLog, writePrivateFile } = require("../../main/services/goose_dev/private_files");
  const mode = (p) => fs.statSync(p).mode & 0o777;

  test("the Host is verified and launched as one artifact: the hashed bytes are copied privately and that copy is started", async () => {
    if (process.platform === "win32") return;
    const { createHostProcess } = require("../../main/services/goose_dev/host_process");
    const { EventEmitter } = require("events");
    const crypto = require("crypto");
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "goose-dev-bin-")));
    try {
      const original = path.join(base, "openbox-host");
      const binary = Buffer.from("verified host bytes");
      fs.writeFileSync(original, binary, { mode: 0o755 });
      const config = { ...devConfig(), host_binary: original, profile_root: path.join(base, "profile"),
        host_binary_sha256: crypto.createHash("sha256").update(binary).digest("hex") };
      const spawned = [];
      const host = createHostProcess(config, {
        // The original is replaced right after it was read and hashed.
        readFile: (f) => { const b = fs.readFileSync(f); fs.writeFileSync(original, "swapped"); return b; },
        spawn: (file) => {
          spawned.push({ file, bytes: fs.readFileSync(file), mode: fs.statSync(file).mode & 0o777 });
          const child = new EventEmitter();
          child.stdout = new EventEmitter();
          child.stdout.setEncoding = () => {};
          child.pid = 999999;
          setImmediate(() => child.emit("exit", 1));
          return child;
        },
        bootTimeoutMs: 1000,
      });
      await host.start().catch(() => {});
      expect(spawned).toHaveLength(1);
      expect(spawned[0].file).toBe(path.join(base, "profile", "bin", "openbox-host"));
      expect(spawned[0].file).not.toBe(original);
      expect(spawned[0].bytes.equals(binary)).toBe(true);
      expect(spawned[0].mode).toBe(0o700);
      // The private copy swapped before the hand-off refuses the start, unspawned.
      const host2 = createHostProcess(config, {
        readFile: () => binary,
        writeHostBinary: (file, bytes) => {
          const identity = writePrivateFile(file, bytes, fs, 0o700);
          fs.renameSync(file, `${file}.moved`);
          fs.writeFileSync(file, "other", { mode: 0o700 });
          return identity;
        },
        spawn: () => { spawned.push("again"); throw new Error("must not spawn"); },
      });
      await expect(host2.start()).rejects.toMatchObject({ code: "goose_dev_profile_unsafe" });
      expect(spawned).toHaveLength(1);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  test("a private file is written to its last byte: short writes continue, a stalled write is refused before the rename", () => {
    if (process.platform === "win32") return;
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "goose-dev-short-")));
    try {
      const data = Buffer.from("0123456789abcdef".repeat(64));
      // At most 7 bytes per call.
      const short = { ...fs, writeSync: (fd, buf, off, len) => fs.writeSync(fd, buf, off, Math.min(len, 7)) };
      writePrivateFile(path.join(base, "bin", "host"), data, short, 0o700);
      expect(fs.readFileSync(path.join(base, "bin", "host")).equals(data)).toBe(true);
      // A write that stops making progress never leaves a partial file in place.
      let calls = 0;
      const stalled = { ...fs, writeSync: (fd, buf, off, len) => (calls++ === 0 ? fs.writeSync(fd, buf, off, Math.min(len, 5)) : 0) };
      expect(() => writePrivateFile(path.join(base, "bin", "host2"), data, stalled, 0o700)).toThrow(expect.objectContaining({ code: "goose_dev_profile_unsafe" }));
      expect(fs.existsSync(path.join(base, "bin", "host2"))).toBe(false);
      expect(fs.readdirSync(path.join(base, "bin")).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  test("the config handed to the Host must still be the file written: a swap before the hand-off refuses the start", async () => {
    if (process.platform === "win32") return;
    const { createHostProcess } = require("../../main/services/goose_dev/host_process");
    const crypto = require("crypto");
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "goose-dev-handoff-")));
    try {
      const binary = Buffer.from("host");
      const config = { ...devConfig(), profile_root: path.join(base, "profile"), host_binary_sha256: crypto.createHash("sha256").update(binary).digest("hex") };
      let spawned = 0;
      const host = createHostProcess(config, {
        spawn: () => { spawned += 1; throw new Error("must not spawn"); },
        readFile: () => binary,
        writeFile: (file, data) => {
          const identity = writePrivateFile(file, data);
          fs.renameSync(file, `${file}.moved`); // swapped after the write ...
          fs.writeFileSync(file, "{}", { mode: 0o600 }); // ... for another file
          return identity;
        },
      });
      await expect(host.start()).rejects.toMatchObject({ code: "goose_dev_profile_unsafe" });
      expect(spawned).toBe(0);
      // A folder above the profile that becomes changeable by others before
      // the hand-off also refuses it, even though the file is unchanged.
      const config2 = { ...config, profile_root: path.join(base, "outer", "profile") };
      const host2 = createHostProcess(config2, {
        spawn: () => { spawned += 1; throw new Error("must not spawn"); },
        readFile: () => binary,
        writeFile: (file, data) => {
          const identity = writePrivateFile(file, data);
          fs.chmodSync(path.join(base, "outer"), 0o777);
          return identity;
        },
      });
      await expect(host2.start()).rejects.toMatchObject({ code: "goose_dev_profile_unsafe" });
      expect(spawned).toBe(0);
      fs.chmodSync(path.join(base, "outer"), 0o700);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  test("paths that already exist with wider modes are made private; a symlinked folder is refused", () => {
    if (process.platform === "win32") return;
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "goose-dev-perm-"));
    try {
      const dir = path.join(base, "profile");
      fs.mkdirSync(dir, { mode: 0o755 });
      fs.chmodSync(dir, 0o755);
      const cfg = path.join(dir, "host-config.json");
      fs.writeFileSync(cfg, "old");
      fs.chmodSync(cfg, 0o644);
      const log = path.join(dir, "host.stderr.log");
      fs.writeFileSync(log, "");
      fs.chmodSync(log, 0o666);
      ensurePrivateDir(dir);
      writePrivateFile(cfg, "new");
      fs.closeSync(openPrivateLog(log));
      expect(mode(dir)).toBe(0o700);
      expect(mode(cfg)).toBe(0o600);
      expect(fs.readFileSync(cfg, "utf8")).toBe("new");
      expect(mode(log)).toBe(0o600);
      const link = path.join(base, "linked");
      fs.symlinkSync(dir, link);
      expect(() => ensurePrivateDir(link)).toThrow(expect.objectContaining({ code: "goose_dev_profile_unsafe" }));
      // A log that is a link to another file is refused, and the target keeps its mode.
      const target = path.join(base, "victim.txt");
      fs.writeFileSync(target, "x");
      fs.chmodSync(target, 0o644);
      const linkedLog = path.join(dir, "linked.log");
      fs.symlinkSync(target, linkedLog);
      expect(() => openPrivateLog(linkedLog)).toThrow(expect.objectContaining({ code: "goose_dev_profile_unsafe" }));
      expect(mode(target)).toBe(0o644);
      // A hard-linked log is not a private file either.
      const hard = path.join(dir, "hard.log");
      fs.linkSync(target, hard);
      expect(() => openPrivateLog(hard)).toThrow(expect.objectContaining({ code: "goose_dev_profile_unsafe" }));
      expect(mode(target)).toBe(0o644);
      // Writing over a symlinked config replaces the link; the target is untouched.
      const linkedCfg = path.join(dir, "linked-config.json");
      fs.symlinkSync(target, linkedCfg);
      writePrivateFile(linkedCfg, "secret");
      expect(fs.lstatSync(linkedCfg).isSymbolicLink()).toBe(false);
      expect(mode(linkedCfg)).toBe(0o600);
      expect(fs.readFileSync(target, "utf8")).toBe("x");
      // A binding store whose folder is a link to elsewhere is refused before any read.
      const { createBindingStore: store } = require("../../main/services/goose_dev/bindings");
      const elsewhere = path.join(base, "elsewhere");
      fs.mkdirSync(elsewhere);
      const root = path.join(base, "root2");
      fs.mkdirSync(root, { mode: 0o700 });
      fs.symlinkSync(elsewhere, path.join(root, "engine_bindings"));
      expect(() => store(root, { gooseBinarySha256: SHA }).read("agent-1")).toThrow(expect.objectContaining({ code: "goose_dev_profile_unsafe" }));
      expect(fs.readdirSync(base).filter((n) => n.endsWith(".tmp"))).toEqual([]);
      // Non-regular files never block Main: a FIFO as log or as dev.json is refused at once.
      const { execFileSync } = require("child_process");
      const fifo = path.join(dir, "fifo.log");
      execFileSync("mkfifo", [fifo]);
      expect(() => openPrivateLog(fifo)).toThrow(expect.objectContaining({ code: "goose_dev_profile_unsafe" }));
      const { readPrivateFile } = require("../../main/services/goose_dev/private_files");
      expect(readPrivateFile(fifo)).toEqual({ problem: "config_not_a_file" });
      // A folder on the path that other users can change, or a user's link
      // swapped in for a parent folder, is refused.
      const open = path.join(base, "open");
      fs.mkdirSync(path.join(open, "profile"), { recursive: true });
      fs.chmodSync(open, 0o777);
      expect(() => ensurePrivateDir(path.join(open, "profile"))).toThrow(expect.objectContaining({ code: "goose_dev_profile_unsafe" }));
      expect(() => writePrivateFile(path.join(open, "profile", "c.json"), "k")).toThrow(expect.objectContaining({ code: "goose_dev_profile_unsafe" }));
      fs.chmodSync(open, 0o700);
      const parent = path.join(base, "parent");
      fs.mkdirSync(path.join(base, "real-parent", "profile"), { recursive: true });
      fs.symlinkSync(path.join(base, "real-parent"), parent);
      expect(() => ensurePrivateDir(path.join(parent, "profile"))).toThrow(expect.objectContaining({ code: "goose_dev_profile_unsafe" }));
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("goose dev IPC as wired by the production registerIpcHandlers (S4-SEC-01)", () => {
  test("only PuPu's main window main frame reaches the service; another window, a subframe or no window is refused", async () => {
    const { registerIpcHandlers } = require("../../main/ipc/register_handlers");
    const handlers = new Map();
    const calls = [];
    const mainWindow = { webContents: { mainFrame: { name: "main" } } };
    let current = mainWindow;
    registerIpcHandlers({
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on: () => {} },
      app: { getVersion: () => "0.0.0" },
      services: {
        windowService: { getMainWindow: () => current },
        updateService: {},
        ollamaService: {},
        unchainService: { getMisoToolModalCatalogPayload: async () => ({ toolkits: [] }) },
        runtimeService: {},
        screenshotService: {},
        chatStorageService: {},
        settingsStorageService: {},
        memoryVaultService: {},
        bootReadinessService: { getReadiness: () => ({}), subscribe: () => () => {} },
        gooseDevService: {
          redact: (v) => v,
          status: async () => { calls.push("status"); return { enabled: false, reason: "switch_off" }; },
          poll: async () => { calls.push("poll"); return {}; },
        },
      },
    });
    const status = handlers.get(CHANNELS.GOOSE_DEV.STATUS);
    const poll = handlers.get(CHANNELS.GOOSE_DEV.POLL);
    const other = { webContents: { mainFrame: {} } };
    for (const event of [
      { sender: other.webContents, senderFrame: other.webContents.mainFrame },
      { sender: mainWindow.webContents, senderFrame: { name: "iframe" } },
      {},
    ]) {
      await expect(status(event)).resolves.toMatchObject({ ok: false, code: "goose_dev_invalid_sender" });
      await expect(poll(event, { run_id: "x" })).resolves.toMatchObject({ ok: false, code: "goose_dev_invalid_sender" });
    }
    current = null; // no main window: nothing is trusted
    await expect(status({ sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame }))
      .resolves.toMatchObject({ ok: false, code: "goose_dev_invalid_sender" });
    expect(calls).toEqual([]);
    current = mainWindow;
    await expect(status({ sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame }))
      .resolves.toEqual({ ok: true, value: { enabled: false, reason: "switch_off" } });
    expect(calls).toEqual(["status"]);
  });
});

// These isolated transport/legacy fixtures deliberately exercise internal off.
// Active startup and manifest checks live in memory_v2_startup_readiness.
const previousMemoryRolloutMode = process.env.PUPU_MEMORY_V2_MODE;
beforeEach(() => { process.env.PUPU_MEMORY_V2_MODE = "off"; });
afterEach(() => {
  if (previousMemoryRolloutMode === undefined) delete process.env.PUPU_MEMORY_V2_MODE;
  else process.env.PUPU_MEMORY_V2_MODE = previousMemoryRolloutMode;
});

const path = require("path");
const { EventEmitter } = require("events");
const { CHANNELS } = require("../../shared/channels");
const {
  createUnchainService,
} = require("../../main/services/unchain/service");

const runtimeContract = () => ({
  schema: "pupu.runtime-capabilities",
  version: 1,
  capabilities: {
    runtime_events_v4: true,
    execution_fencing: true,
    durable_interactions: true,
    exact_cancellation: true,
    durable_jobs: { version: "D4.1", available: true, reason: "" },
    automatic_wake_resume: false,
  },
  reasons: {},
});

const healthResponse = () => ({
  ok: true,
  json: async () => ({
    status: "ok",
    contract: runtimeContract(),
    session_guard_migration: {
      schema: "pupu.session-guard-migration",
      version: 1,
      status: "ready",
      protocol_version: 1,
    },
  }),
});

const jsonResponse = (payload) => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify(payload),
});

const createAvailableNet = () => ({
  createServer() {
    const listeners = new Map();
    return {
      unref() {},
      once(event, callback) {
        listeners.set(event, callback);
      },
      listen() {
        listeners.get("listening")?.();
      },
      close(callback) {
        callback?.();
      },
    };
  },
});

const createFakeProcess = ({ withBootstrapPipe = true } = {}) => {
  const processHandle = new EventEmitter();
  processHandle.stdout = new EventEmitter();
  processHandle.stderr = new EventEmitter();
  processHandle.pid = 5001;
  processHandle.killed = false;
  processHandle.kill = jest.fn(() => {
    processHandle.killed = true;
  });
  const bootstrapPipe = new EventEmitter();
  bootstrapPipe.end = jest.fn();
  processHandle.stdio = withBootstrapPipe
    ? [null, processHandle.stdout, processHandle.stderr, bootstrapPipe]
    : [null, processHandle.stdout, processHandle.stderr];
  return { processHandle, bootstrapPipe };
};

describe("Vault broker ↔ Unchain main-process bridge", () => {
  const originalFetch = global.fetch;
  const originalPython = process.env.UNCHAIN_PYTHON_BIN;
  const originalUrl = process.env.PUPU_VAULT_BROKER_URL;
  const originalKey = process.env.PUPU_VAULT_BROKER_KEY;
  const originalFd = process.env.PUPU_VAULT_BROKER_FD;
  const originalQa = process.env.PUPU_OPENBOX_TOOLS_BRIDGE_QA;
  const originalEffectsQa = process.env.PUPU_OPENBOX_EFFECTS_QA;

  afterEach(() => {
    global.fetch = originalFetch;
    const restore = (name, value) => {
      if (value == null) delete process.env[name];
      else process.env[name] = value;
    };
    restore("UNCHAIN_PYTHON_BIN", originalPython);
    restore("PUPU_VAULT_BROKER_URL", originalUrl);
    restore("PUPU_VAULT_BROKER_KEY", originalKey);
    restore("PUPU_VAULT_BROKER_FD", originalFd);
    restore("PUPU_OPENBOX_TOOLS_BRIDGE_QA", originalQa);
    restore("PUPU_OPENBOX_EFFECTS_QA", originalEffectsQa);
    jest.clearAllMocks();
  });

  const buildService = ({
    memoryVaultService,
    withBootstrapPipe = true,
    logTarget,
    cliProtocol = null,
    withCliPipe = true,
    includeBuilder = false,
  } = {}) => {
    process.env.UNCHAIN_PYTHON_BIN = "/usr/bin/python3.12";
    const { processHandle, bootstrapPipe } = createFakeProcess({
      withBootstrapPipe,
    });
    const cliPipe = new EventEmitter();
    cliPipe.end = jest.fn((_frame, callback) => callback?.());
    if (cliProtocol && withCliPipe) processHandle.stdio[4] = cliPipe;
    const spawn = jest.fn(() => processHandle);
    const service = createUnchainService({
      app: {
        isPackaged: false,
        getAppPath: jest.fn(() => "/app"),
        getPath: jest.fn(() => "/tmp/pupu"),
        getVersion: jest.fn(() => "0.1.1"),
      },
      fs: { existsSync: jest.fn(() => true) },
      path,
      spawn,
      spawnSync: jest.fn(() => ({
        status: 0,
        stdout: JSON.stringify({
          version: "3.12.2",
          major: 3,
          minor: 12,
          missing: [],
        }),
      })),
      crypto: {
        randomBytes: jest.fn(size => ({ toString: () => size === 32 ? 'c'.repeat(64) : 'auth-token-123' })),
      },
      ...((cliProtocol || includeBuilder) ? { builderComposition: () => ({ protocol: async () => cliProtocol }) } : {}),
      net: createAvailableNet(),
      webContents: {
        fromId: jest.fn(() => null),
        getAllWebContents: jest.fn(() => (logTarget ? [logTarget] : [])),
      },
      runtimeService: {},
      memoryVaultService,
      getAppIsQuitting: () => false,
    });
    return { service, spawn, processHandle, bootstrapPipe, cliPipe };
  };

  test("delivers the random key once on FD 3, never through inherited env or runtime logs", async () => {
    const brokerKey = "a".repeat(64);
    process.env.PUPU_VAULT_BROKER_URL = "http://attacker.invalid:1";
    process.env.PUPU_VAULT_BROKER_KEY = "ambient-secret";
    process.env.PUPU_VAULT_BROKER_FD = "99";
    const memoryVaultService = {
      getSinkBrokerBootstrap: jest.fn(() => ({
        url: "http://127.0.0.1:45678",
        key: brokerKey,
      })),
      stopSinkBroker: jest.fn(async () => {}),
    };
    const logTarget = {
      isDestroyed: jest.fn(() => false),
      getType: jest.fn(() => "window"),
      send: jest.fn(),
    };
    const { service, spawn, processHandle, bootstrapPipe } = buildService({
      memoryVaultService,
      logTarget,
    });
    global.fetch = jest.fn().mockResolvedValueOnce(healthResponse());
    await service.startMiso();

    const options = spawn.mock.calls[0][2];
    expect(options.stdio).toEqual(["ignore", "pipe", "pipe", "pipe"]);
    expect(options.env.PUPU_VAULT_BROKER_URL).toBe(
      "http://127.0.0.1:45678",
    );
    expect(options.env.PUPU_VAULT_BROKER_FD).toBe("3");
    expect(options.env.PUPU_VAULT_BROKER_KEY).toBeUndefined();
    expect(JSON.stringify(options.env)).not.toContain(brokerKey);
    expect(bootstrapPipe.end).toHaveBeenCalledTimes(1);
    expect(bootstrapPipe.end).toHaveBeenCalledWith(`${brokerKey}\n`);

    processHandle.stdout.emit("data", Buffer.from(`${brokerKey}\n`, "utf8"));
    const runtimeLog = logTarget.send.mock.calls.find(
      (call) => call[0] === CHANNELS.UNCHAIN.RUNTIME_LOG,
    );
    expect(runtimeLog[1].text).toBe("[REDACTED_VAULT_BROKER_KEY]");
    expect(JSON.stringify(logTarget.send.mock.calls)).not.toContain(brokerKey);
  });

  test("a bootstrap pipe error stops both sidecar and broker", async () => {
    const memoryVaultService = {
      getSinkBrokerBootstrap: jest.fn(() => ({
        url: "http://127.0.0.1:45678",
        key: "b".repeat(64),
      })),
      stopSinkBroker: jest.fn(async () => {}),
    };
    const { service, processHandle, bootstrapPipe } = buildService({
      memoryVaultService,
    });
    global.fetch = jest.fn().mockResolvedValueOnce(healthResponse());
    await service.startMiso();
    bootstrapPipe.emit("error", new Error("pipe failed"));
    expect(processHandle.kill).toHaveBeenCalledWith("SIGTERM");
    expect(memoryVaultService.stopSinkBroker).toHaveBeenCalledTimes(1);
  });

  test("missing FD 3 fails closed before health admission", async () => {
    const memoryVaultService = {
      getSinkBrokerBootstrap: jest.fn(() => ({
        url: "http://127.0.0.1:45678",
        key: "c".repeat(64),
      })),
      stopSinkBroker: jest.fn(async () => {}),
    };
    const { service, processHandle } = buildService({
      memoryVaultService,
      withBootstrapPipe: false,
    });
    global.fetch = jest.fn();
    await service.startMiso();
    expect(processHandle.kill).toHaveBeenCalledWith("SIGTERM");
    expect(memoryVaultService.stopSinkBroker).toHaveBeenCalledTimes(1);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("bound Vault confirmation rejects modified_arguments before native confirmation or sidecar forward", async () => {
    const memoryVaultService = {
      getSinkBrokerBootstrap: jest.fn(() => null),
      isBoundUseInteraction: jest.fn(() => true),
      confirmBoundUseIntent: jest.fn(async () => ({
        handled: true,
        approved: true,
      })),
    };
    const { service } = buildService({ memoryVaultService });
    global.fetch = jest.fn().mockResolvedValueOnce(healthResponse());
    await service.startMiso();
    await expect(
      service.submitMisoToolConfirmation({
        confirmation_id: "interaction-vault-1",
        approved: true,
        modified_arguments: { value: "forbidden" },
      }),
    ).rejects.toMatchObject({ code: "vault_modified_arguments_forbidden" });
    expect(memoryVaultService.confirmBoundUseIntent).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  test("native decision overrides renderer auto-approval and forwards no modified_arguments", async () => {
    const memoryVaultService = {
      getSinkBrokerBootstrap: jest.fn(() => null),
      isBoundUseInteraction: jest.fn(() => true),
      confirmBoundUseIntent: jest.fn(async () => ({
        handled: true,
        approved: false,
      })),
    };
    const { service } = buildService({ memoryVaultService });
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(healthResponse())
      .mockResolvedValueOnce(jsonResponse({ status: "ok" }));
    await service.startMiso();
    await service.submitMisoToolConfirmation({
      confirmation_id: "interaction-vault-2",
      approved: true,
      reason: "",
      session_id: "session-2",
    });
    const forwarded = JSON.parse(global.fetch.mock.calls[1][1].body);
    expect(forwarded).toEqual({
      confirmation_id: "interaction-vault-2",
      approved: false,
      reason: "vault_native_confirmation_denied",
      session_id: "session-2",
    });
  });

  test("pending-interaction recovery binds arguments.vault_use before returning", async () => {
    const vaultUse = {
      intent_id: `pvi1_${"d".repeat(32)}`,
      operation_id: "vault-operation-recovery",
      owner_chat_id: "chat-recovery",
      session_id: "session-recovery",
      attempt_id: "attempt-recovery",
      run_id: "run-recovery",
      call_id: "call-recovery",
    };
    const memoryVaultService = {
      getSinkBrokerBootstrap: jest.fn(() => null),
      bindPreparedUseIntent: jest.fn(() => ({ bound: true })),
    };
    const pending = {
      status: "pending",
      interaction_id: "interaction-recovery",
      presentation: {
        tool_call: {
          confirmation_id: "interaction-recovery",
          arguments: { vault_use: vaultUse },
        },
      },
    };
    const { service } = buildService({ memoryVaultService });
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(healthResponse())
      .mockResolvedValueOnce(jsonResponse(pending));
    await service.startMiso();
    await expect(
      service.getMisoPendingInteraction({ session_id: "session-recovery" }),
    ).resolves.toEqual(pending);
    expect(memoryVaultService.bindPreparedUseIntent).toHaveBeenCalledWith({
      ...vaultUse,
      interaction_id: "interaction-recovery",
    });
  });

  test("pending recovery binding failure returns only a static vault error", async () => {
    const memoryVaultService = {
      getSinkBrokerBootstrap: jest.fn(() => null),
      bindPreparedUseIntent: jest.fn(() => {
        throw new Error("SECRET SHOULD NOT CROSS");
      }),
    };
    const pending = {
      status: "pending",
      interaction_id: "interaction-recovery",
      presentation: {
        tool_call: {
          arguments: {
            vault_use: {
              intent_id: `pvi1_${"e".repeat(32)}`,
              operation_id: "vault-operation-recovery",
              owner_chat_id: "chat-recovery",
              session_id: "session-recovery",
              attempt_id: "attempt-recovery",
              run_id: "run-recovery",
              call_id: "call-recovery",
            },
          },
        },
      },
    };
    const { service } = buildService({ memoryVaultService });
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(healthResponse())
      .mockResolvedValueOnce(jsonResponse(pending));
    await service.startMiso();
    await expect(
      service.getMisoPendingInteraction({ session_id: "session-recovery" }),
    ).rejects.toMatchObject({
      code: "vault_intent_binding_failed",
      message:
        "[vault_intent_binding_failed] vault interaction binding failed",
    });
  });

  test('CLI authority uses only FD4 and a private acknowledged tool request', async () => {
    const protocol='sha256:'+'b'.repeat(64), authority='c'.repeat(64);
    process.env.PUPU_OPENBOX_TOOLS_BRIDGE_QA='1'; process.env.PUPU_OPENBOX_EFFECTS_QA='1';
    const target={isDestroyed:()=>false,getType:()=>"window",send:jest.fn()};
    const {service,spawn,processHandle,cliPipe}=buildService({cliProtocol:protocol,logTarget:target});
    global.fetch=jest.fn().mockResolvedValueOnce(healthResponse()).mockResolvedValueOnce({ok:true,headers:{get:()=>null},text:async()=>'{"ok":true}'}).mockResolvedValueOnce({ok:true,headers:{get:()=>"1"},text:async()=>'{"ok":true}'});
    await service.startMiso();
    const options=spawn.mock.calls[0][2];
    expect(options.stdio).toEqual(['ignore','pipe','pipe','pipe','pipe']);
    expect(options.env.PUPU_CLI_TOOLS_AUTH_FD).toBe('4');
    expect(options.env.PUPU_CLI_AUTH_RUNTIME_PROTOCOL).toBe(protocol);
    expect(options.env.PUPU_OPENBOX_EFFECTS_QA).toBeUndefined();
    await expect(service.openboxTools('prepare',{},2)).rejects.toThrow('disabled');
    for (const name of ['PUPU_BUILDER_RUNTIME_PROTOCOL','PUPU_CLI_CHAT_RUNTIME_PROTOCOL','PUPU_OPENBOX_TOOLS_BRIDGE_QA']) expect(options.env[name]).toBeUndefined();
    expect(JSON.stringify(options.env)).not.toContain(authority);
    expect(cliPipe.end).toHaveBeenCalledWith(`v1:${authority}\n`,expect.any(Function));
    processHandle.stdout.emit('data',Buffer.from(authority+'\n'));
    expect(JSON.stringify(target.send.mock.calls)).not.toContain(authority);
    await expect(service.openboxTools('prepare',{})).rejects.toThrow('authority is unconfirmed');
    await expect(service.openboxTools('prepare',{})).resolves.toEqual({ok:true});
    const requests=global.fetch.mock.calls.filter(([url])=>url.includes('/api/openbox/tools/v1/prepare'));
    expect(requests).toHaveLength(2);
    expect(requests[0][1].headers['x-pupu-cli-tools-auth']).toBe(authority);
    expect(requests[0][1].redirect).toBe('error');
    let finish; global.fetch.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const pending=service.openboxTools('poll',{});
    await new Promise(resolve=>setImmediate(resolve));
    processHandle.stderr.emit('data',Buffer.from('late '+authority));
    service.stopMiso();
    finish({ok:true,headers:{get:()=> '1'},text:async()=>'{\"ok\":true}'});
    await expect(pending).rejects.toThrow('authority is unconfirmed');
    processHandle.stderr.emit('data',Buffer.from('\n'));
    processHandle.stdout.emit('data',Buffer.from(authority+'\n'));
    expect(JSON.stringify(target.send.mock.calls)).not.toContain(authority);
    await expect(service.openboxTools('prepare',{})).rejects.toThrow();
  });

  test('missing CLI authority pipe stops the owned sidecar', async () => {
    const {service,processHandle}=buildService({cliProtocol:'sha256:'+'b'.repeat(64),withCliPipe:false});
    global.fetch=jest.fn().mockResolvedValue(healthResponse());
    await service.startMiso();
    expect(processHandle.kill).toHaveBeenCalled();
    expect(service.getMisoStatusPayload().ready).toBe(false);
  });


  test('explicit isolated QA v1 works when Builder factory has no admitted protocol', async () => {
    const prior=process.env.PUPU_OPENBOX_TOOLS_BRIDGE_QA; process.env.PUPU_OPENBOX_TOOLS_BRIDGE_QA='1';
    try {
      const {service,spawn}=buildService({includeBuilder:true});
      global.fetch=jest.fn().mockResolvedValueOnce(healthResponse()).mockResolvedValueOnce(jsonResponse({state:'closed'}));
      await service.startMiso();
      expect(spawn.mock.calls[0][2].stdio).toHaveLength(4);
      expect(await service.openboxTools('close',{})).toEqual({state:'closed'});
      expect(global.fetch.mock.calls.at(-1)[1].headers['x-pupu-cli-tools-auth']).toBeUndefined();
      service.stopMiso();
    } finally { if(prior===undefined) delete process.env.PUPU_OPENBOX_TOOLS_BRIDGE_QA; else process.env.PUPU_OPENBOX_TOOLS_BRIDGE_QA=prior; }
  });


  test('FD4 error during health check cannot later report ready', async () => {
    const {service,processHandle,cliPipe}=buildService({cliProtocol:'sha256:'+'b'.repeat(64)});
    let release; global.fetch=jest.fn(()=>new Promise(resolve=>{release=resolve;}));
    const starting=service.startMiso();
    for(let i=0;i<30 && !release;i++) await new Promise(resolve=>setImmediate(resolve));
    expect(release).toBeDefined(); cliPipe.emit('error',new Error('pipe failure'));
    release(healthResponse()); await starting;
    expect(processHandle.kill).toHaveBeenCalled();
    expect(service.getMisoStatusPayload().status).not.toBe('ready');
  });


  test('a synchronous spawn failure cannot expose a CLI authority', async () => {
    const {service,spawn}=buildService({cliProtocol:'sha256:'+'b'.repeat(64)});
    spawn.mockImplementation(()=>{throw new Error('spawn failed');});
    await expect(service.startMiso()).rejects.toThrow('spawn failed');
    await expect(service.openboxTools('prepare',{})).rejects.toThrow();
    expect(JSON.stringify(service.getMisoStatusPayload())).not.toContain('c'.repeat(64));
  });

});

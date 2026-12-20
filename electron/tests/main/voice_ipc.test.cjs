const {
  registerVoiceHandlers,
  VOICE_INVOKE_CHANNELS,
  VOICE_IPC_SCHEMA,
} = require("../../main/services/voice/register_handlers");
const { createVoiceBridge } = require("../../preload/bridges/voice_bridge");
const { CHANNELS } = require("../../shared/channels");

const setup = ({ trusted = true } = {}) => {
  const handlers = new Map();
  const ipcMain = { handle: jest.fn((channel, fn) => handlers.set(channel, fn)) };
  const ops = {
    getStatus: jest.fn(async () => ({ installed: true })),
    installModel: jest.fn(async () => ({ installed: true })),
    requestMicrophone: jest.fn(async () => ({ granted: true })),
    transcribe: jest.fn(async ({ samples }) => ({ text: `n=${samples.length}` })),
  };
  registerVoiceHandlers({ ipcMain, voiceService: { ops }, isTrustedSender: () => trusted });
  return { handlers, ops };
};

describe("voice IPC (pupu.voice.v1)", () => {
  beforeEach(() => jest.spyOn(console, "warn").mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  test("every VOICE invoke channel has exactly one handler and the bridge uses the same set", async () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual([...VOICE_INVOKE_CHANNELS].sort());
    const invoked = [];
    const ipcRenderer = {
      invoke: jest.fn(async (channel) => {
        invoked.push(channel);
        return { ok: true, value: null };
      }),
      on: jest.fn(),
      removeListener: jest.fn(),
    };
    const bridge = createVoiceBridge(ipcRenderer);
    await bridge.getStatus();
    await bridge.installModel();
    await bridge.requestMicrophone();
    await bridge.transcribe(new Float32Array(16000));
    expect(invoked.sort()).toEqual([...VOICE_INVOKE_CHANNELS].sort());
    expect(VOICE_INVOKE_CHANNELS).not.toContain(CHANNELS.VOICE.INSTALL_PROGRESS);
  });

  test("the bridge sends exactly the closed envelope the handler accepts", async () => {
    const { handlers, ops } = setup();
    const ipcRenderer = {
      invoke: (channel, payload) => handlers.get(channel)({}, payload),
      on: jest.fn(),
      removeListener: jest.fn(),
    };
    const bridge = createVoiceBridge(ipcRenderer);
    await expect(bridge.transcribe(new Float32Array(32000))).resolves.toEqual({ text: "n=32000" });
    await expect(bridge.getStatus()).resolves.toEqual({ installed: true });
    expect(ops.transcribe).toHaveBeenCalledTimes(1);
  });

  test("unknown keys, a wrong schema, wrong audio type, rate or length are refused before the service runs", async () => {
    const { handlers, ops } = setup();
    const transcribe = handlers.get(CHANNELS.VOICE.TRANSCRIBE);
    const ok = { schema: VOICE_IPC_SCHEMA, samples: new Float32Array(16000), sample_rate: 16000 };
    const bad = [
      undefined,
      [],
      { ...ok, schema: "pupu.voice.v0" },
      { ...ok, extra: 1 },
      { schema: VOICE_IPC_SCHEMA, samples: ok.samples },
      { ...ok, sample_rate: 44100 },
      { ...ok, samples: Array.from({ length: 16000 }, () => 0) },
      { ...ok, samples: new Float64Array(16000) },
      { ...ok, samples: new Float32Array(0) },
      { ...ok, samples: new Float32Array(16000 * 120 + 1) },
    ];
    for (const payload of bad) {
      // eslint-disable-next-line no-await-in-loop
      const response = await transcribe({}, payload);
      expect(response).toEqual({ ok: false, error: expect.objectContaining({ code: "voice_invalid_request" }) });
    }
    const status = await handlers.get(CHANNELS.VOICE.GET_STATUS)({}, { schema: VOICE_IPC_SCHEMA, path: "/etc" });
    expect(status.ok).toBe(false);
    expect(ops.transcribe).not.toHaveBeenCalled();
    expect(ops.getStatus).not.toHaveBeenCalled();
    await expect(transcribe({}, ok)).resolves.toEqual({ ok: true, value: { text: "n=16000" } });
  });

  test("a sender other than the main window's top frame is refused", async () => {
    const { handlers, ops } = setup({ trusted: false });
    const response = await handlers.get(CHANNELS.VOICE.GET_STATUS)({}, { schema: VOICE_IPC_SCHEMA });
    expect(response).toEqual({ ok: false, error: expect.objectContaining({ code: "voice_untrusted_sender" }) });
    expect(ops.getStatus).not.toHaveBeenCalled();
  });

  test("service errors keep their stable code across the boundary", async () => {
    const { handlers, ops } = setup();
    ops.installModel.mockRejectedValueOnce(Object.assign(new Error("HTTP 404"), { code: "voice_download_failed" }));
    const response = await handlers.get(CHANNELS.VOICE.INSTALL_MODEL)({}, { schema: VOICE_IPC_SCHEMA });
    expect(response).toEqual({ ok: false, error: { code: "voice_download_failed", message: "HTTP 404" } });
    const ipcRenderer = { invoke: async () => response, on: jest.fn(), removeListener: jest.fn() };
    await expect(createVoiceBridge(ipcRenderer).installModel()).rejects.toMatchObject({ code: "voice_download_failed" });
  });
});

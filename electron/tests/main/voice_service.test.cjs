const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { EventEmitter } = require("events");
const { createVoiceModelStore } = require("../../main/services/voice/model_store");
const { createVoiceService } = require("../../main/services/voice/service");
const { postprocessTranscript } = require("../../main/services/voice/text_postprocess");

const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");

const fakeModel = () => {
  const archive = Buffer.from("fake-archive-bytes");
  const onnx = Buffer.from("onnx");
  const tokens = Buffer.from("tokens");
  return {
    archive,
    onnx,
    tokens,
    manifest: {
      default: "m",
      models: {
        m: {
          label: "M",
          archive: { url: "https://example.invalid/m.tar.bz2", sha256: sha(archive), bytes: archive.length, root: "root" },
          files: [
            { path: "model.int8.onnx", sha256: sha(onnx), bytes: onnx.length },
            { path: "tokens.txt", sha256: sha(tokens), bytes: tokens.length },
          ],
        },
      },
    },
  };
};

const streamOf = (buffer) => ({
  ok: true,
  status: 200,
  body: {
    getReader: () => {
      let sent = false;
      return {
        read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: new Uint8Array(buffer) })),
        cancel: async () => {},
      };
    },
  },
});

describe("voice model store", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-voice-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test("installs only after the archive and every extracted file match their pinned sha256", async () => {
    const { archive, onnx, tokens, manifest } = fakeModel();
    const extract = jest.fn(async ({ targetDir, entries }) => {
      expect(entries).toEqual(["root/model.int8.onnx", "root/tokens.txt"]);
      fs.mkdirSync(path.join(targetDir, "root"));
      fs.writeFileSync(path.join(targetDir, "root", "model.int8.onnx"), onnx);
      fs.writeFileSync(path.join(targetDir, "root", "tokens.txt"), tokens);
    });
    const progress = [];
    const store = createVoiceModelStore({ userDataDir: dir, fetchImpl: async () => streamOf(archive), manifest, extract });
    expect((await store.status()).installed).toBe(false);
    const status = await store.install((p) => progress.push(p.phase));
    expect(status.installed).toBe(true);
    expect(progress).toEqual(expect.arrayContaining(["download", "extract"]));
    expect(fs.readFileSync(store.getModelPaths().tokens, "utf8")).toBe("tokens");
    // Nothing but the model folder is left behind.
    expect(fs.readdirSync(path.join(dir, "models", "asr"))).toEqual(["m"]);
  });

  test("a tampered archive is rejected before extraction and leaves nothing installed", async () => {
    const { manifest } = fakeModel();
    const extract = jest.fn();
    const store = createVoiceModelStore({
      userDataDir: dir,
      fetchImpl: async () => streamOf(Buffer.from("fake-archive-bytez")),
      manifest,
      extract,
    });
    await expect(store.install()).rejects.toMatchObject({ code: "voice_checksum_failed" });
    expect(extract).not.toHaveBeenCalled();
    expect((await store.status()).installed).toBe(false);
    expect(fs.readdirSync(path.join(dir, "models", "asr"))).toEqual([]);
  });

  test("a tampered extracted file is rejected", async () => {
    const { archive, onnx, manifest } = fakeModel();
    const extract = async ({ targetDir }) => {
      fs.mkdirSync(path.join(targetDir, "root"));
      fs.writeFileSync(path.join(targetDir, "root", "model.int8.onnx"), onnx);
      fs.writeFileSync(path.join(targetDir, "root", "tokens.txt"), Buffer.from("tokenz"));
    };
    const store = createVoiceModelStore({ userDataDir: dir, fetchImpl: async () => streamOf(archive), manifest, extract });
    await expect(store.install()).rejects.toMatchObject({ code: "voice_checksum_failed" });
    expect((await store.status()).installed).toBe(false);
  });

  test("an HTTP failure surfaces as voice_download_failed", async () => {
    const { manifest } = fakeModel();
    const store = createVoiceModelStore({
      userDataDir: dir,
      fetchImpl: async () => ({ ok: false, status: 404 }),
      manifest,
      extract: jest.fn(),
    });
    await expect(store.install()).rejects.toMatchObject({ code: "voice_download_failed" });
  });

  test("the shipped manifest pins https URLs and sha256 digests", () => {
    const manifest = require("../../main/services/voice/model_manifest.json");
    const model = manifest.models[manifest.default];
    expect(model.archive.url).toMatch(/^https:\/\//);
    for (const entry of [model.archive, ...model.files]) {
      expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(Number.isInteger(entry.bytes) && entry.bytes > 0).toBe(true);
    }
  });
});

describe("voice service", () => {
  const fakeUtility = (reply) => {
    const children = [];
    return {
      children,
      fork: jest.fn(() => {
        const child = new EventEmitter();
        child.kill = jest.fn(() => child.emit("exit", 0));
        child.postMessage = jest.fn((message) => setImmediate(() => child.emit("message", reply(message))));
        children.push(child);
        return child;
      }),
    };
  };
  const installedStore = (installed = true) => ({
    status: async () => ({ installed }),
    install: jest.fn(async () => ({ installed: true })),
    isInstalled: async () => installed,
    getModelPaths: () => ({ model: "/m/model.int8.onnx", tokens: "/m/tokens.txt" }),
  });
  const app = { getPath: () => "/tmp" };

  test("transcribe runs in one lazily forked worker and post-processes the text", async () => {
    const utilityProcess = fakeUtility((m) => ({ id: m.id, ok: true, text: "<|zh|>帮我 merge 一下 PR。", decode_ms: 5 }));
    const service = createVoiceService({ app, utilityProcess, modelStore: installedStore() });
    expect(utilityProcess.fork).not.toHaveBeenCalled();
    const samples = new Float32Array(16000);
    const first = await service.ops.transcribe({ samples });
    const second = await service.ops.transcribe({ samples });
    expect(first).toEqual({ text: "帮我 merge 一下 PR。", duration_ms: 1000, decode_ms: 5 });
    expect(second.text).toBe(first.text);
    expect(utilityProcess.fork).toHaveBeenCalledTimes(1);
    const sent = utilityProcess.children[0].postMessage.mock.calls[0][0];
    expect(Object.keys(sent).sort()).toEqual(["id", "model", "sample_rate", "samples", "tokens", "type"]);
    service.stop();
    expect(utilityProcess.children[0].kill).toHaveBeenCalled();
  });

  test("without the model, transcribe refuses and never starts a worker", async () => {
    const utilityProcess = fakeUtility(() => ({}));
    const service = createVoiceService({ app, utilityProcess, modelStore: installedStore(false) });
    await expect(service.ops.transcribe({ samples: new Float32Array(16000) })).rejects.toMatchObject({ code: "voice_model_missing" });
    expect(utilityProcess.fork).not.toHaveBeenCalled();
  });

  test("a worker error keeps its code; a worker crash fails the pending request", async () => {
    const utilityProcess = fakeUtility((m) => ({ id: m.id, ok: false, code: "voice_decode_failed", message: "bad" }));
    const service = createVoiceService({ app, utilityProcess, modelStore: installedStore() });
    await expect(service.ops.transcribe({ samples: new Float32Array(16000) })).rejects.toMatchObject({ code: "voice_decode_failed" });

    const crashing = {
      fork: () => {
        const child = new EventEmitter();
        child.kill = jest.fn();
        child.postMessage = () => setImmediate(() => child.emit("exit", 1));
        return child;
      },
    };
    const service2 = createVoiceService({ app, utilityProcess: crashing, modelStore: installedStore() });
    await expect(service2.ops.transcribe({ samples: new Float32Array(16000) })).rejects.toMatchObject({ code: "voice_worker_exited" });
  });

  test("audio shorter than 100 ms returns empty text without decoding", async () => {
    const utilityProcess = fakeUtility(() => ({}));
    const service = createVoiceService({ app, utilityProcess, modelStore: installedStore() });
    await expect(service.ops.transcribe({ samples: new Float32Array(800) })).resolves.toMatchObject({ text: "" });
    expect(utilityProcess.fork).not.toHaveBeenCalled();
  });

  test("macOS asks for microphone access; other platforms report granted", async () => {
    const systemPreferences = {
      getMediaAccessStatus: jest.fn(() => "not-determined"),
      askForMediaAccess: jest.fn(async () => false),
    };
    const mac = createVoiceService({ app, utilityProcess: fakeUtility(() => ({})), modelStore: installedStore(), systemPreferences, platform: "darwin" });
    expect((await mac.ops.getStatus()).microphone).toBe("not-determined");
    await expect(mac.ops.requestMicrophone()).resolves.toEqual({ granted: false });
    const win = createVoiceService({ app, utilityProcess: fakeUtility(() => ({})), modelStore: installedStore(), systemPreferences, platform: "win32" });
    await expect(win.ops.requestMicrophone()).resolves.toEqual({ granted: true });
  });
});

describe("transcript post-processing", () => {
  test.each([
    ["<|zh|><|NEUTRAL|>你好  世界", "你好 世界"],
    // Punctuation and case come from the model and are kept.
    ["明天的meeting改到下午3点，记得带上LDMP和 budget的 slides。", "明天的meeting改到下午3点，记得带上LDMP和 budget的 slides。"],
    ["", ""],
  ])("%s", (raw, expected) => {
    expect(postprocessTranscript(raw)).toBe(expected);
  });
  test("non-strings become empty", () => {
    expect(postprocessTranscript(null)).toBe("");
  });
});

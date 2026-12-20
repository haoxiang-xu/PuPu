const path = require("path");
const { createVoiceModelStore, voiceError } = require("./model_store");
const { postprocessTranscript } = require("./text_postprocess");

const SAMPLE_RATE = 16000;
const MAX_SECONDS = 120;
const MIN_SAMPLES = SAMPLE_RATE / 10;
const IDLE_EXIT_MS = 3 * 60 * 1000;
const DECODE_TIMEOUT_MS = 60 * 1000;

/* Local voice input (SenseVoice via sherpa-onnx). Main owns the model files
   and a lazily started utilityProcess; the renderer only ever sends PCM and
   gets text back. The worker exits after a few idle minutes so the ~250 MB
   model is not held in memory between dictations. */
const createVoiceService = ({
  app,
  utilityProcess,
  fetchImpl,
  systemPreferences = null,
  platform = process.platform,
  workerPath = path.join(__dirname, "worker.js"),
  modelStore = null,
  emitInstallProgress = () => {},
} = {}) => {
  if (!app || !utilityProcess) {
    throw new Error("createVoiceService: app and utilityProcess are required");
  }
  const store =
    modelStore ||
    createVoiceModelStore({ userDataDir: app.getPath("userData"), fetchImpl, platform });

  let worker = null;
  let idleTimer = null;
  let nextId = 1;
  const pending = new Map();

  const failPending = (code, message) => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(voiceError(code, message));
    }
    pending.clear();
  };

  const stopWorker = () => {
    clearTimeout(idleTimer);
    idleTimer = null;
    if (worker) {
      const current = worker;
      worker = null;
      failPending("voice_worker_stopped", "Voice worker stopped");
      try {
        current.kill();
      } catch (_error) {
        // Already gone.
      }
    }
  };

  const armIdleExit = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (pending.size === 0) stopWorker();
    }, IDLE_EXIT_MS);
    idleTimer.unref?.();
  };

  const ensureWorker = () => {
    if (worker) return worker;
    const child = utilityProcess.fork(workerPath, [], {
      serviceName: "PuPu Voice Input",
      stdio: "ignore",
    });
    child.on("message", (message) => {
      const entry = pending.get(message?.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.ok) entry.resolve(message);
      else entry.reject(voiceError(message.code || "voice_decode_failed", message.message || "Transcription failed"));
      if (pending.size === 0) armIdleExit();
    });
    child.on("exit", () => {
      if (worker === child) {
        worker = null;
        failPending("voice_worker_exited", "Voice worker exited");
      }
    });
    worker = child;
    return child;
  };

  const microphoneStatus = () => {
    if (platform !== "darwin" || !systemPreferences?.getMediaAccessStatus) return "granted";
    return systemPreferences.getMediaAccessStatus("microphone");
  };

  const ops = {
    getStatus: async () => ({
      ...(await store.status()),
      microphone: microphoneStatus(),
      sample_rate: SAMPLE_RATE,
      max_seconds: MAX_SECONDS,
    }),

    installModel: async () => store.install((progress) => emitInstallProgress(progress)),

    requestMicrophone: async () => {
      if (platform !== "darwin" || !systemPreferences?.askForMediaAccess) {
        return { granted: true };
      }
      return { granted: await systemPreferences.askForMediaAccess("microphone") };
    },

    transcribe: async ({ samples }) => {
      if (!(await store.isInstalled())) {
        throw voiceError("voice_model_missing", "The voice model is not installed");
      }
      const durationMs = Math.round((samples.length / SAMPLE_RATE) * 1000);
      if (samples.length < MIN_SAMPLES) return { text: "", duration_ms: durationMs, decode_ms: 0 };
      const { model, tokens } = store.getModelPaths();
      const child = ensureWorker();
      clearTimeout(idleTimer);
      const id = nextId++;
      const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(voiceError("voice_decode_timeout", "Transcription timed out"));
          stopWorker();
        }, DECODE_TIMEOUT_MS);
        pending.set(id, { resolve, reject, timer });
        child.postMessage({ type: "transcribe", id, model, tokens, samples, sample_rate: SAMPLE_RATE });
      });
      return {
        text: postprocessTranscript(result.text),
        duration_ms: durationMs,
        decode_ms: result.decode_ms,
      };
    },
  };

  return { ops, stop: stopWorker, limits: { SAMPLE_RATE, MAX_SECONDS } };
};

module.exports = { createVoiceService, SAMPLE_RATE, MAX_SECONDS };

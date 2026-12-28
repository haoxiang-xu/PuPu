const { CHANNELS } = require("../../../shared/channels");
const { SAMPLE_RATE, MAX_SECONDS } = require("./service");

const VOICE_IPC_SCHEMA = "pupu.voice.v1";

// channel -> [service op, allowed payload keys besides "schema"]. CLOSED:
// any other key, or a missing schema, is refused before the service runs.
const VOICE_CHANNEL_OPS = Object.freeze({
  [CHANNELS.VOICE.GET_STATUS]: ["getStatus", []],
  [CHANNELS.VOICE.INSTALL_MODEL]: ["installModel", []],
  [CHANNELS.VOICE.REQUEST_MICROPHONE]: ["requestMicrophone", []],
  [CHANNELS.VOICE.TRANSCRIBE]: ["transcribe", ["samples", "sample_rate"]],
});

const VOICE_INVOKE_CHANNELS = Object.freeze(Object.keys(VOICE_CHANNEL_OPS));
const VOICE_EVENT_CHANNELS = Object.freeze([CHANNELS.VOICE.INSTALL_PROGRESS]);

const invalid = (message) => {
  const error = new Error(message);
  error.code = "voice_invalid_request";
  return error;
};

const validatePayload = (channel, payload) => {
  const [, keys] = VOICE_CHANNEL_OPS[channel];
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw invalid("Voice request must be an object");
  }
  if (payload.schema !== VOICE_IPC_SCHEMA) throw invalid("Unknown voice schema");
  const expected = ["schema", ...keys].sort().join(",");
  if (Object.keys(payload).sort().join(",") !== expected) {
    throw invalid("Unexpected voice request fields");
  }
  if (channel !== CHANNELS.VOICE.TRANSCRIBE) return {};
  const { samples, sample_rate: sampleRate } = payload;
  if (sampleRate !== SAMPLE_RATE) throw invalid("Voice audio must be 16 kHz");
  if (!(samples instanceof Float32Array)) throw invalid("Voice audio must be a Float32Array");
  if (samples.length === 0 || samples.length > SAMPLE_RATE * MAX_SECONDS) {
    throw invalid("Voice audio length is out of range");
  }
  return { samples };
};

const serializeError = (error) => ({
  code: typeof error?.code === "string" && error.code ? error.code : "voice_failed",
  message:
    typeof error?.message === "string" && error.message
      ? error.message.slice(0, 500)
      : "Voice operation failed",
});

const registerVoiceHandlers = ({ ipcMain, voiceService, isTrustedSender } = {}) => {
  if (!ipcMain || !voiceService?.ops || typeof isTrustedSender !== "function") {
    throw new Error("registerVoiceHandlers: missing dependencies");
  }
  for (const [channel, [op]] of Object.entries(VOICE_CHANNEL_OPS)) {
    const fn = voiceService.ops[op];
    if (typeof fn !== "function") {
      throw new Error(`registerVoiceHandlers: service has no op "${op}"`);
    }
    ipcMain.handle(channel, async (event, payload) => {
      try {
        if (!isTrustedSender(event)) {
          const error = new Error("Voice input is only available to the main window");
          error.code = "voice_untrusted_sender";
          throw error;
        }
        return { ok: true, value: await fn(validatePayload(channel, payload)) };
      } catch (error) {
        const serialized = serializeError(error);
        console.warn("[voice] ipc op failed:", op, serialized.code);
        return { ok: false, error: serialized };
      }
    });
  }
};

module.exports = {
  registerVoiceHandlers,
  VOICE_CHANNEL_OPS,
  VOICE_INVOKE_CHANNELS,
  VOICE_EVENT_CHANNELS,
  VOICE_IPC_SCHEMA,
};

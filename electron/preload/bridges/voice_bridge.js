const { CHANNELS } = require("../../shared/channels");

const VOICE_IPC_SCHEMA = "pupu.voice.v1";

// window.voiceAPI — the renderer's only path to local speech recognition.
// Every call is a "pupu.voice.v1" envelope; Main validates it strictly and
// answers { ok, value } or { ok: false, error: { code, message } }.
const createVoiceBridge = (ipcRenderer) => {
  if (!ipcRenderer) {
    throw new Error("createVoiceBridge: ipcRenderer is required");
  }

  const call = (channel, args = {}) =>
    ipcRenderer
      .invoke(channel, { schema: VOICE_IPC_SCHEMA, ...args })
      .then((response) => {
        if (response && response.ok === true) return response.value;
        const error = new Error(response?.error?.message || "Voice operation failed");
        error.code = response?.error?.code || "voice_ipc_failed";
        throw error;
      });

  const V = CHANNELS.VOICE;
  return {
    getStatus: () => call(V.GET_STATUS),
    installModel: () => call(V.INSTALL_MODEL),
    requestMicrophone: () => call(V.REQUEST_MICROPHONE),
    transcribe: (samples) => call(V.TRANSCRIBE, { samples, sample_rate: 16000 }),
    onInstallProgress: (callback) => {
      if (typeof callback !== "function") return () => {};
      const listener = (_event, progress) => callback(progress);
      ipcRenderer.on(V.INSTALL_PROGRESS, listener);
      return () => ipcRenderer.removeListener(V.INSTALL_PROGRESS, listener);
    },
  };
};

module.exports = { createVoiceBridge, VOICE_IPC_SCHEMA };

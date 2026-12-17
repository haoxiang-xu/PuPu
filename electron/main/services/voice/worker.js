/* utilityProcess entry for local speech recognition. It holds one SenseVoice
   recognizer (sherpa-onnx, CPU) and answers one message shape:
     in : { type: "transcribe", id, model, tokens, samples: Float32Array, sample_rate }
     out: { id, ok: true, text, decode_ms } | { id, ok: false, code, message }
   Decoding is synchronous, which is why it runs here and not in Main. */

const os = require("os");

let sherpa = null;
let recognizer = null;
let loadedKey = "";

const threads = () => Math.max(1, Math.min(4, (os.cpus()?.length || 2) - 1));

const getRecognizer = (model, tokens) => {
  const key = `${model}\n${tokens}`;
  if (recognizer && loadedKey === key) return recognizer;
  if (!sherpa) sherpa = require("sherpa-onnx-node");
  recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      senseVoice: { model, language: "auto", useInverseTextNormalization: 1 },
      tokens,
      numThreads: threads(),
      provider: "cpu",
      debug: 0,
    },
  });
  loadedKey = key;
  return recognizer;
};

const handle = (message) => {
  const { id, model, tokens, samples, sample_rate: sampleRate } = message;
  try {
    const rec = getRecognizer(model, tokens);
    const stream = rec.createStream();
    stream.acceptWaveform({ samples, sampleRate });
    const started = Date.now();
    rec.decode(stream);
    const text = rec.getResult(stream)?.text || "";
    return { id, ok: true, text, decode_ms: Date.now() - started };
  } catch (error) {
    return {
      id,
      ok: false,
      code: "voice_decode_failed",
      message: String(error?.message || error).slice(0, 500),
    };
  }
};

const port = process.parentPort;
if (port) {
  port.on("message", (event) => {
    const message = event?.data;
    if (!message || message.type !== "transcribe") return;
    port.postMessage(handle(message));
  });
}

module.exports = { handle };

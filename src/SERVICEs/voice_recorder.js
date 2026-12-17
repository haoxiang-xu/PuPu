/* Microphone capture for voice input: mono Float32 PCM at 16 kHz, the rate
   SenseVoice expects. The AudioContext is created at 16 kHz so Chromium does
   the resampling. ScriptProcessorNode is deprecated but needs no separately
   served worklet file, and a 4096-sample block (256 ms) is plenty for
   dictation. */

export const VOICE_SAMPLE_RATE = 16000;

export const isVoiceInputAvailable = () =>
  typeof window !== "undefined" &&
  Boolean(window.voiceAPI) &&
  Boolean(navigator?.mediaDevices?.getUserMedia);

const concat = (chunks, length) => {
  const out = new Float32Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

export const startVoiceRecording = async ({
  maxSeconds = 120,
  onLevel = () => {},
  onLimit = () => {},
} = {}) => {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  const AudioContextImpl = window.AudioContext || window.webkitAudioContext;
  const context = new AudioContextImpl({ sampleRate: VOICE_SAMPLE_RATE });
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(4096, 1, 1);
  const mute = context.createGain();
  mute.gain.value = 0;
  const chunks = [];
  const maxSamples = maxSeconds * VOICE_SAMPLE_RATE;
  let length = 0;
  let stopped = false;

  processor.onaudioprocess = (event) => {
    if (stopped) return;
    const input = event.inputBuffer.getChannelData(0);
    const room = maxSamples - length;
    const block = input.length > room ? input.slice(0, room) : new Float32Array(input);
    chunks.push(block);
    length += block.length;
    let sum = 0;
    for (let i = 0; i < block.length; i += 1) sum += block[i] * block[i];
    onLevel(Math.min(1, Math.sqrt(sum / Math.max(1, block.length)) * 4));
    if (length >= maxSamples) onLimit();
  };
  source.connect(processor);
  // The processor only runs while connected to the destination; the zero
  // gain keeps the user from hearing themselves.
  processor.connect(mute);
  mute.connect(context.destination);

  const release = async () => {
    stopped = true;
    processor.onaudioprocess = null;
    try {
      source.disconnect();
      processor.disconnect();
      mute.disconnect();
    } catch (_error) {
      // Already disconnected.
    }
    stream.getTracks().forEach((track) => track.stop());
    try {
      await context.close();
    } catch (_error) {
      // Closing twice is harmless.
    }
  };

  return {
    stop: async () => {
      await release();
      return concat(chunks, length);
    },
    cancel: release,
  };
};

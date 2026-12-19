/* Microphone capture for voice input: mono Float32 PCM at 16 kHz, the rate
   SenseVoice expects. The AudioContext is created at 16 kHz so Chromium does
   the resampling. ScriptProcessorNode is deprecated but needs no separately
   served worklet file. Blocks are 1024 samples (64 ms): small enough for a
   live waveform and for finding the pauses that end a sentence. */

export const VOICE_SAMPLE_RATE = 16000;
const BLOCK = 1024;

export const isVoiceInputAvailable = () =>
  typeof window !== "undefined" &&
  Boolean(window.voiceAPI) &&
  Boolean(navigator?.mediaDevices?.getUserMedia);

/* A growing PCM buffer that can hand out any range without copying the
   whole recording each time. */
export const createPcmBuffer = (capacity) => {
  const data = new Float32Array(capacity);
  let length = 0;
  return {
    append: (block) => {
      const room = capacity - length;
      const take = Math.min(room, block.length);
      data.set(take === block.length ? block : block.subarray(0, take), length);
      length += take;
      return take;
    },
    read: (from = 0, to = length) => data.slice(Math.max(0, from), Math.min(to, length)),
    get length() {
      return length;
    },
    get full() {
      return length >= capacity;
    },
  };
};

/* onBlock(rms, endSample) runs once per 64 ms block with the block's RMS
   (0..1) and the sample count recorded so far. */
export const startVoiceRecording = async ({
  maxSeconds = 120,
  onBlock = () => {},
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
  const processor = context.createScriptProcessor(BLOCK, 1, 1);
  const mute = context.createGain();
  mute.gain.value = 0;
  const buffer = createPcmBuffer(maxSeconds * VOICE_SAMPLE_RATE);
  let stopped = false;

  processor.onaudioprocess = (event) => {
    if (stopped || buffer.full) return;
    const input = event.inputBuffer.getChannelData(0);
    const taken = buffer.append(input);
    let sum = 0;
    for (let i = 0; i < taken; i += 1) sum += input[i] * input[i];
    onBlock(Math.sqrt(sum / Math.max(1, taken)), buffer.length);
    if (buffer.full) onLimit();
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
    read: (from, to) => buffer.read(from, to),
    get length() {
      return buffer.length;
    },
    stop: async () => {
      await release();
      return buffer.length;
    },
    cancel: release,
  };
};

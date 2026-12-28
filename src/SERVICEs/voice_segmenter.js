/* Live dictation splits the recording into sentences at pauses. The sentence
   still being spoken is re-recognised every half second or so, so its words
   can change as more context arrives; once a pause ends it, it is recognised
   one last time and never changes again. This keeps every decode short, no
   matter how long the user talks.

   push(rms, end) takes one audio block's RMS and the sample count recorded so
   far, and returns the sample index where a sentence ended, or null. */

export const createVoiceSegmenter = ({
  sampleRate = 16000,
  silenceMs = 700,
  maxSegmentMs = 20000,
  leadInMs = 300,
  minThreshold = 0.012,
} = {}) => {
  const silenceSamples = (silenceMs / 1000) * sampleRate;
  const maxSamples = (maxSegmentMs / 1000) * sampleRate;
  const leadIn = (leadInMs / 1000) * sampleRate;
  let start = 0;
  let speech = false;
  let lastSpeechEnd = 0;
  let noiseFloor = 0.004;

  const isSpeech = (rms) => rms > Math.max(minThreshold, noiseFloor * 3);

  return {
    get start() {
      return start;
    },
    get hasSpeech() {
      return speech;
    },
    push(rms, end) {
      if (isSpeech(rms)) {
        speech = true;
        lastSpeechEnd = end;
      } else {
        // The floor follows quiet blocks only, slowly.
        noiseFloor = noiseFloor * 0.95 + Math.min(rms, minThreshold) * 0.05;
      }
      if (speech && (end - lastSpeechEnd >= silenceSamples || end - start >= maxSamples)) {
        const cut = end;
        start = cut;
        speech = false;
        return cut;
      }
      if (!speech && end - start > leadIn * 4) {
        // Drop leading silence, keeping a little lead-in before speech.
        start = end - leadIn;
      }
      return null;
    },
  };
};

/* Two recognised pieces join with a space only where two Latin words would
   otherwise run together. */
export const joinTranscript = (parts) =>
  parts.reduce((text, part) => {
    if (!part) return text;
    if (!text) return part;
    return /[A-Za-z0-9.,!?]$/.test(text) && /^[A-Za-z0-9]/.test(part)
      ? `${text} ${part}`
      : `${text}${part}`;
  }, "");

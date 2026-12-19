import { useCallback, useEffect, useRef, useState } from "react";
import { startVoiceRecording, VOICE_SAMPLE_RATE } from "../../../SERVICEs/voice_recorder";
import { createVoiceSegmenter, joinTranscript } from "../../../SERVICEs/voice_segmenter";

export const WAVE_BARS = 24;
const PARTIAL_EVERY_MS = 450;
const MIN_NEW_AUDIO = VOICE_SAMPLE_RATE * 0.25;
// The smallest clip the main process hands to the model (shorter is skipped).
const WARM_UP_SAMPLES = VOICE_SAMPLE_RATE / 10;

const silentWave = () => new Array(WAVE_BARS).fill(0);

const display = (s) => joinTranscript(s.segments.map((seg) => seg.text));

/* Hands the transcript over only when it actually changed. */
const emit = (s, onUpdate) => {
  const text = display(s);
  if (text !== s.shown) {
    s.shown = text;
    onUpdate?.(text);
  }
};

/* idle -> (downloading) -> starting -> recording -> transcribing -> idle.
   While recording, text arrives live: onStart() once, onUpdate(text) every
   time the transcript changes (earlier words of the current sentence may
   still change), onFinal(text) when the user stops. The first press
   downloads the local model if it is missing and then starts recording on
   its own. */
export const useVoiceInput = ({
  onStart,
  onUpdate,
  onFinal,
  onError,
  voiceAPI = typeof window !== "undefined" ? window.voiceAPI : null,
  startRecording = startVoiceRecording,
} = {}) => {
  const [phase, setPhase] = useState("idle");
  const [progress, setProgress] = useState(0);
  const [levels, setLevels] = useState(silentWave);
  const phaseRef = useRef("idle");
  const callbacks = useRef({});
  callbacks.current = { onStart, onUpdate, onFinal, onError };
  const session = useRef(null);

  const go = (next) => {
    phaseRef.current = next;
    setPhase(next);
  };

  /* One decode at a time: first any sentence a pause has closed, then a
     fresh look at the sentence still being spoken. */
  const pump = useCallback(
    async (s) => {
      if (s.busy || s.done) return;
      const closed = s.segments.find((seg) => seg.to !== null && !seg.final);
      const open = s.segments[s.segments.length - 1];
      let target = null;
      if (closed) target = closed;
      else if (
        open.to === null &&
        s.segmenter.hasSpeech &&
        s.recording.length - open.decodedTo >= MIN_NEW_AUDIO &&
        Date.now() - s.lastPartialAt >= PARTIAL_EVERY_MS
      ) {
        target = open;
      }
      if (!target) return;
      s.busy = true;
      const to = target.to ?? s.recording.length;
      try {
        if (target.to === null) s.lastPartialAt = Date.now();
        const result = await voiceAPI.transcribe(s.recording.read(target.from, to));
        if (s.cancelled) return;
        target.text = result?.text || "";
        target.decodedTo = to;
        if (target.to !== null) target.final = to === target.to;
        emit(s, callbacks.current.onUpdate);
      } catch (error) {
        // A failed live look keeps the last text; the final pass retries.
        console.warn("[voice] live decode failed", error?.code || error);
      } finally {
        s.busy = false;
      }
      if (!s.done && !s.cancelled) pump(s);
    },
    [voiceAPI],
  );

  const reset = () => {
    session.current = null;
    setLevels(silentWave());
  };

  const finish = useCallback(async () => {
    const s = session.current;
    if (!s || phaseRef.current !== "recording") return;
    go("transcribing");
    s.done = true;
    const end = await s.recording.stop();
    if (s.cancelled) return;
    const last = s.segments[s.segments.length - 1];
    last.to = end;
    // Silence after the last sentence: nothing to recognise, and decoding
    // pure silence can make the model guess at words. A recording with a
    // single piece is always decoded, in case the voice was too quiet for
    // the pause detector.
    if (s.segments.length > 1 && !s.segmenter.hasSpeech && !last.text) last.final = true;
    while (s.busy) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    let failure = null;
    for (const seg of s.segments) {
      if (s.cancelled) return;
      if (seg.final) continue;
      if (seg.to - seg.from < VOICE_SAMPLE_RATE / 10) {
        seg.final = true;
        continue;
      }
      try {
        // eslint-disable-next-line no-await-in-loop
        const result = await voiceAPI.transcribe(s.recording.read(seg.from, seg.to));
        seg.text = result?.text || "";
      } catch (error) {
        failure = failure || error; // keep this sentence's live text
      }
      seg.final = true;
    }
    if (s.cancelled) return;
    reset();
    go("idle");
    callbacks.current.onFinal?.(display(s));
    if (failure) callbacks.current.onError?.(failure?.code || "voice_failed", failure);
  }, [voiceAPI]);

  const fail = useCallback((code, error) => {
    const s = session.current;
    if (s) {
      s.cancelled = true;
      s.recording?.cancel();
    }
    reset();
    go("idle");
    if (s?.started) callbacks.current.onFinal?.(s.shown || "");
    callbacks.current.onError?.(code, error);
  }, []);

  const begin = useCallback(async () => {
    try {
      go("starting");
      const status = await voiceAPI.getStatus();
      if (!status.installed) {
        go("downloading");
        setProgress(0);
        const unsubscribe = voiceAPI.onInstallProgress((p) => {
          if (p?.total_bytes) setProgress(Math.min(1, p.received_bytes / p.total_bytes));
        });
        try {
          await voiceAPI.installModel();
        } finally {
          unsubscribe();
        }
        go("starting");
      }
      if (status.microphone !== "granted") {
        const { granted } = await voiceAPI.requestMicrophone();
        if (!granted) return fail("voice_microphone_denied");
      }
      const s = {
        segmenter: createVoiceSegmenter({ sampleRate: VOICE_SAMPLE_RATE }),
        segments: [{ from: 0, to: null, text: "", final: false, decodedTo: 0 }],
        recording: null,
        busy: false,
        done: false,
        cancelled: false,
        started: false,
        shown: "",
        lastPartialAt: 0,
      };
      session.current = s;
      // Load the model while the user starts talking, so the first words
      // are not held up by it. The result of this tiny silent clip is unused.
      voiceAPI.transcribe(new Float32Array(WARM_UP_SAMPLES)).catch(() => {});
      s.recording = await startRecording({
        maxSeconds: status.max_seconds || 120,
        onBlock: (rms, end) => {
          if (s.done || s.cancelled) return;
          setLevels((prev) => [...prev.slice(1), Math.min(1, rms * 6)]);
          const cut = s.segmenter.push(rms, end);
          const open = s.segments[s.segments.length - 1];
          if (cut !== null) {
            open.to = cut;
            s.segments.push({ from: cut, to: null, text: "", final: false, decodedTo: cut });
          } else if (!s.segmenter.hasSpeech && open.text === "" && s.segmenter.start > open.from) {
            // Nothing said yet in this sentence: skip the silence before it.
            open.from = s.segmenter.start;
            open.decodedTo = open.from;
          }
          if (s.started) pump(s);
        },
        onLimit: () => finish(),
      });
      if (s.cancelled) {
        s.recording.cancel();
        return;
      }
      s.started = true;
      callbacks.current.onStart?.();
      go("recording");
    } catch (error) {
      const code =
        error?.name === "NotAllowedError" ? "voice_microphone_denied" : error?.code || "voice_failed";
      fail(code, error);
    }
  }, [voiceAPI, startRecording, finish, fail, pump]);

  /* Drops the recording without handing any text over, e.g. when the
     message is sent while the mic is still on: what the composer showed went
     out with it. */
  const cancel = useCallback(() => {
    const s = session.current;
    if (!s) return;
    s.cancelled = true;
    s.done = true;
    s.recording?.cancel();
    reset();
    go("idle");
  }, []);

  const toggle = useCallback(() => {
    if (!voiceAPI) return;
    if (phaseRef.current === "idle") begin();
    else if (phaseRef.current === "recording") finish();
  }, [voiceAPI, begin, finish]);

  useEffect(
    () => () => {
      const s = session.current;
      if (s) {
        s.cancelled = true;
        s.recording?.cancel();
      }
    },
    [],
  );

  return {
    available:
      Boolean(voiceAPI) &&
      typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia),
    phase,
    progress,
    levels,
    toggle,
    cancel,
  };
};

export default useVoiceInput;

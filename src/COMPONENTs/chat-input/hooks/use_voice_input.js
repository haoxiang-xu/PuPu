import { useCallback, useEffect, useRef, useState } from "react";
import { startVoiceRecording } from "../../../SERVICEs/voice_recorder";

/* idle -> (downloading) -> recording -> transcribing -> idle.
   The first press downloads the local model if it is missing and then starts
   recording on its own, so the user never has to press twice. */
export const useVoiceInput = ({
  onText,
  onError,
  voiceAPI = typeof window !== "undefined" ? window.voiceAPI : null,
  startRecording = startVoiceRecording,
} = {}) => {
  const [phase, setPhase] = useState("idle");
  const [progress, setProgress] = useState(0);
  const [level, setLevel] = useState(0);
  const recordingRef = useRef(null);
  const phaseRef = useRef("idle");
  const onTextRef = useRef(onText);
  const onErrorRef = useRef(onError);
  onTextRef.current = onText;
  onErrorRef.current = onError;

  const go = (next) => {
    phaseRef.current = next;
    setPhase(next);
  };

  const fail = useCallback((code, error) => {
    recordingRef.current = null;
    setLevel(0);
    go("idle");
    onErrorRef.current?.(code, error);
  }, []);

  const finish = useCallback(async () => {
    const recording = recordingRef.current;
    if (!recording || phaseRef.current !== "recording") return;
    recordingRef.current = null;
    setLevel(0);
    go("transcribing");
    try {
      const samples = await recording.stop();
      const result = await voiceAPI.transcribe(samples);
      go("idle");
      if (result?.text) onTextRef.current?.(result.text);
    } catch (error) {
      fail(error?.code || "voice_failed", error);
    }
  }, [voiceAPI, fail]);

  const begin = useCallback(async () => {
    try {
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
      }
      if (status.microphone !== "granted") {
        const { granted } = await voiceAPI.requestMicrophone();
        if (!granted) return fail("voice_microphone_denied");
      }
      go("starting");
      recordingRef.current = await startRecording({
        maxSeconds: status.max_seconds || 120,
        onLevel: setLevel,
        onLimit: () => finish(),
      });
      go("recording");
    } catch (error) {
      const code =
        error?.name === "NotAllowedError" ? "voice_microphone_denied" : error?.code || "voice_failed";
      fail(code, error);
    }
  }, [voiceAPI, startRecording, finish, fail]);

  const toggle = useCallback(() => {
    if (!voiceAPI) return;
    if (phaseRef.current === "idle") begin();
    else if (phaseRef.current === "recording") finish();
  }, [voiceAPI, begin, finish]);

  const cancel = useCallback(() => {
    const recording = recordingRef.current;
    recordingRef.current = null;
    setLevel(0);
    if (recording) recording.cancel();
    if (phaseRef.current === "recording" || phaseRef.current === "starting") go("idle");
  }, []);

  useEffect(() => () => recordingRef.current?.cancel(), []);

  return {
    available:
      Boolean(voiceAPI) &&
      typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia),
    phase,
    progress,
    level,
    toggle,
    cancel,
  };
};

export default useVoiceInput;

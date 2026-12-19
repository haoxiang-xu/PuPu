import { useEffect } from "react";
import Button from "../../../BUILTIN_COMPONENTs/input/button";
import ArcSpinner from "../../../BUILTIN_COMPONENTs/spinner/arc_spinner";
import { useTranslation } from "../../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { toast } from "../../../SERVICEs/toast";
import { useVoiceInput } from "../hooks/use_voice_input";

const ERROR_KEYS = {
  voice_microphone_denied: "voice_input.error_microphone",
  voice_download_failed: "voice_input.error_download",
  voice_checksum_failed: "voice_input.error_download",
  voice_extract_failed: "voice_input.error_download",
};

/* Same hit box and radius tier as the Clear / Send buttons beside it. */
const BOX = 30;
const BAR_WIDTH = 2;
const BAR_GAP = 2;
const BAR_MAX = 16;

/* Live input level, newest sample on the right. It moves as soon as the
   microphone delivers audio, so the user can see recording has started. */
const VoiceWave = ({ levels, color }) => (
  <div
    data-testid="voice-input-wave"
    aria-hidden="true"
    style={{
      height: BOX,
      display: "flex",
      alignItems: "center",
      gap: BAR_GAP,
      paddingRight: 4,
    }}
  >
    {levels.map((level, index) => (
      <span
        key={index}
        style={{
          width: BAR_WIDTH,
          height: 2 + Math.round(level * BAR_MAX),
          borderRadius: BAR_WIDTH,
          background: color,
          opacity: 0.4, // one light grey for every bar; only height moves
          transition: "height 60ms linear",
        }}
      />
    ))}
  </div>
);

const VoiceInputButton = ({
  color,
  isDark,
  onStart,
  onUpdate,
  onFinal,
  /* Optional ref the composer can call to drop a running recording. */
  controlRef,
  voiceAPI,
  startRecording,
}) => {
  const { t } = useTranslation();
  const voice = useVoiceInput({
    onStart,
    onUpdate,
    onFinal,
    voiceAPI,
    startRecording,
    onError: (code, error) => {
      if (error) console.warn("[voice]", code, error?.message || error);
      toast.error(t(ERROR_KEYS[code] || "voice_input.error_generic"));
    },
  });

  const { cancel } = voice;
  useEffect(() => {
    if (!controlRef) return undefined;
    controlRef.current = cancel;
    return () => {
      if (controlRef.current === cancel) controlRef.current = null;
    };
  }, [controlRef, cancel]);

  if (!voice.available) return null;

  if (voice.phase === "downloading" || voice.phase === "transcribing" || voice.phase === "starting") {
    const label =
      voice.phase === "downloading"
        ? t("voice_input.downloading", { percent: Math.round(voice.progress * 100) })
        : t("voice_input.transcribing");
    return (
      <div
        data-testid="voice-input-busy"
        title={label}
        aria-label={label}
        role="status"
        style={{
          height: BOX,
          minWidth: BOX,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          color,
          fontSize: 11.5,
        }}
      >
        <ArcSpinner size={16} stroke_width={2} color={color} />
        {voice.phase === "downloading" && <span>{Math.round(voice.progress * 100)}%</span>}
      </div>
    );
  }

  const recording = voice.phase === "recording";
  const label = recording ? t("voice_input.stop") : t("voice_input.start");
  const red = isDark ? "rgba(255,120,120,0.95)" : "rgba(210,48,48,0.95)";
  return (
    <div style={{ display: "flex", alignItems: "center" }}>
      {recording && <VoiceWave levels={voice.levels} color={color} />}
      <Button
        prefix_icon={recording ? "stop_mini_filled" : "mic"}
        onClick={voice.toggle}
        title={label}
        ariaLabel={label}
        dom_props={{ "data-testid": "voice-input-button", "aria-pressed": recording }}
        style={{
          root: {
            color: recording ? red : color,
            background: recording ? "rgba(229,72,77,0.14)" : undefined,
            padding: 6,
            fontSize: 18,
            borderRadius: 22,
            iconOnlyPaddingVertical: 4,
            iconOnlyPaddingHorizontal: 4,
          },
        }}
      />
    </div>
  );
};

export default VoiceInputButton;

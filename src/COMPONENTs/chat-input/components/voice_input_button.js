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

const VoiceInputButton = ({ color, isDark, onText, voiceAPI, startRecording }) => {
  const { t } = useTranslation();
  const voice = useVoiceInput({
    onText,
    voiceAPI,
    startRecording,
    onError: (code, error) => {
      if (error) console.warn("[voice]", code, error?.message || error);
      toast.error(t(ERROR_KEYS[code] || "voice_input.error_generic"));
    },
  });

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
    <Button
      prefix_icon={recording ? "stop_mini_filled" : "mic"}
      onClick={voice.toggle}
      title={label}
      ariaLabel={label}
      dom_props={{ "data-testid": "voice-input-button", "aria-pressed": recording }}
      style={{
        root: {
          color: recording ? red : color,
          background: recording
            ? `rgba(229,72,77,${(0.12 + voice.level * 0.35).toFixed(3)})`
            : undefined,
          padding: 6,
          fontSize: 18,
          borderRadius: 22,
          iconOnlyPaddingVertical: 4,
          iconOnlyPaddingHorizontal: 4,
          transition: "background 120ms linear",
        },
      }}
    />
  );
};

export default VoiceInputButton;

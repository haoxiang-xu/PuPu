import { useEffect, useId, useState } from "react";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { REGION_RADIUS } from "../../COMPONENTs/agents/pages/recipes_page/detail_panel/panel_style";
import { DETAIL_RADIUS } from "../../COMPONENTs/agents/pages/recipes_page/canvas_chrome";
import { CLAUDE_MARK, OPENAI_MARK, Glow, Pointer } from "../../COMPONENTs/rooms/teams_guide";
import { dispatchOpenModelProviders } from "../../SERVICEs/open_model_providers";

/* New Chat with no model to talk to (#622, #484): the page says one thing,
   that every model can be used here, and offers one button instead of a
   composer nothing could answer. Ollama, Claude, OpenAI and Gemini wear
   their official marks on app tiles stacked together as one picture, on a
   soft glow of system colours, in the manner of the Rooms guide (#621). Every shape is filled; the words carry the meaning for
   assistive tech. Corners come from the shared tiers only. */

const CLI_ENGINES = ["codex", "claude"];
const hasModels = (list) => Array.isArray(list) && list.length > 0;

/* Whether anything on this computer can answer a chat: the same sources the
   model chip row lists (Ollama, the built-in providers that have a key, the
   Claude Code and Codex CLIs), plus enabled custom providers. An installed
   CLI counts while its sign-in is still being inspected, so the guide never
   shows to someone who is about to get models. */
export const hasChatModel = ({ catalog, configured, offline, selectedModelId, savedAgentCount } = {}) => {
  const providers = (catalog && catalog.providers) || {};
  /* A model this chat already has selected, that the catalog still lists,
     was usable before; the backend may also hold a key from its own
     environment, which the renderer cannot see. */
  if (typeof selectedModelId === "string") {
    const split = selectedModelId.indexOf(":");
    if (split > 0) {
      const list = providers[selectedModelId.slice(0, split)];
      if (Array.isArray(list) && list.includes(selectedModelId.slice(split + 1))) return true;
    }
  }
  /* A saved Agent can run with the model stored inside it, and is picked in
     the composer: whoever built one is past setting up. */
  if (savedAgentCount > 0) return true;
  if (hasModels(providers.ollama)) return true;
  if (configured?.hasOpenAI && hasModels(providers.openai)) return true;
  if (configured?.hasAnthropic && hasModels(providers.anthropic)) return true;
  if (configured?.hasGemini && hasModels(providers.gemini)) return true;
  if (Object.keys(providers).some((key) => key.startsWith("custom.") && hasModels(providers[key]))) return true;
  if (offline?.enabled) return true;
  if (
    offline?.managed &&
    Array.isArray(offline.engines) &&
    offline.engines.some((engine) => engine?.installed === true && CLI_ENGINES.includes(engine.id))
  ) {
    return true;
  }
  return false;
};

/* The guide only takes the page once we know: the runtime is up, the
   catalog has been read and the CLI check is done. Until then, and in a
   character chat, the usual composer stays. */
export const shouldShowConnectGuide = ({ ready, catalogRead, isCharacterChat, ...sources }) =>
  ready === true &&
  catalogRead === true &&
  isCharacterChat !== true &&
  sources.offline?.checking !== true &&
  !hasChatModel(sources);

/* Apple system colours: [top of the light, base], light then dark. */
const SYSTEM = {
  blue: { light: ["#3d9bff", "#007aff"], dark: ["#47a3ff", "#0a84ff"] },
  orange: { light: ["#ffae33", "#ff8a00"], dark: ["#ffb340", "#ff9f0a"] },
  purple: { light: ["#c77dff", "#a24bd6"], dark: ["#d17dff", "#bf5af2"] },
};
const solid = (name, isDark) => SYSTEM[name][isDark ? "dark" : "light"][1];
const gradient = (name, isDark) => {
  const [top, base] = SYSTEM[name][isDark ? "dark" : "light"];
  return `linear-gradient(180deg, ${top} 0%, ${base} 100%)`;
};

/* The official marks, as published in lobehub/icons (MIT). */
const OLLAMA_MARK =
  "M7.905 1.09c.216.085.411.225.588.41.295.306.544.744.734 1.263.191.522.315 1.1.362 1.68a5.054 5.054 0 012.049-.636l.051-.004c.87-.07 1.73.087 2.48.474.101.053.2.11.297.17.05-.569.172-1.134.36-1.644.19-.52.439-.957.733-1.264a1.67 1.67 0 01.589-.41c.257-.1.53-.118.796-.042.401.114.745.368 1.016.737.248.337.434.769.561 1.287.23.934.27 2.163.115 3.645l.053.04.026.019c.757.576 1.284 1.397 1.563 2.35.435 1.487.216 3.155-.534 4.088l-.018.021.002.003c.417.762.67 1.567.724 2.4l.002.03c.064 1.065-.2 2.137-.814 3.19l-.007.01.01.024c.472 1.157.62 2.322.438 3.486l-.006.039a.651.651 0 01-.747.536.648.648 0 01-.54-.742c.167-1.033.01-2.069-.48-3.123a.643.643 0 01.04-.617l.004-.006c.604-.924.854-1.83.8-2.72-.046-.779-.325-1.544-.8-2.273a.644.644 0 01.18-.886l.009-.006c.243-.159.467-.565.58-1.12a4.229 4.229 0 00-.095-1.974c-.205-.7-.58-1.284-1.105-1.683-.595-.454-1.383-.673-2.38-.61a.653.653 0 01-.632-.371c-.314-.665-.772-1.141-1.343-1.436a3.288 3.288 0 00-1.772-.332c-1.245.099-2.343.801-2.67 1.686a.652.652 0 01-.61.425c-1.067.002-1.893.252-2.497.703-.522.39-.878.935-1.066 1.588a4.07 4.07 0 00-.068 1.886c.112.558.331 1.02.582 1.269l.008.007c.212.207.257.53.109.785-.36.622-.629 1.549-.673 2.44-.05 1.018.186 1.902.719 2.536l.016.019a.643.643 0 01.095.69c-.576 1.236-.753 2.252-.562 3.052a.652.652 0 01-1.269.298c-.243-1.018-.078-2.184.473-3.498l.014-.035-.008-.012a4.339 4.339 0 01-.598-1.309l-.005-.019a5.764 5.764 0 01-.177-1.785c.044-.91.278-1.842.622-2.59l.012-.026-.002-.002c-.293-.418-.51-.953-.63-1.545l-.005-.024a5.352 5.352 0 01.093-2.49c.262-.915.777-1.701 1.536-2.269.06-.045.123-.09.186-.132-.159-1.493-.119-2.73.112-3.67.127-.518.314-.95.562-1.287.27-.368.614-.622 1.015-.737.266-.076.54-.059.797.042zm4.116 9.09c.936 0 1.8.313 2.446.855.63.527 1.005 1.235 1.005 1.94 0 .888-.406 1.58-1.133 2.022-.62.375-1.451.557-2.403.557-1.009 0-1.871-.259-2.493-.734-.617-.47-.963-1.13-.963-1.845 0-.707.398-1.417 1.056-1.946.668-.537 1.55-.849 2.485-.849zm0 .896a3.07 3.07 0 00-1.916.65c-.461.37-.722.835-.722 1.25 0 .428.21.829.61 1.134.455.347 1.124.548 1.943.548.799 0 1.473-.147 1.932-.426.463-.28.7-.686.7-1.257 0-.423-.246-.89-.683-1.256-.484-.405-1.14-.643-1.864-.643zm.662 1.21l.004.004c.12.151.095.37-.056.49l-.292.23v.446a.375.375 0 01-.376.373.375.375 0 01-.376-.373v-.46l-.271-.218a.347.347 0 01-.052-.49.353.353 0 01.494-.051l.215.172.22-.174a.353.353 0 01.49.051zm-5.04-1.919c.478 0 .867.39.867.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zm8.706 0c.48 0 .868.39.868.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zM7.44 2.3l-.003.002a.659.659 0 00-.285.238l-.005.006c-.138.189-.258.467-.348.832-.17.692-.216 1.631-.124 2.782.43-.128.899-.208 1.404-.237l.01-.001.019-.034c.046-.082.095-.161.148-.239.123-.771.022-1.692-.253-2.444-.134-.364-.297-.65-.453-.813a.628.628 0 00-.107-.09L7.44 2.3zm9.174.04l-.002.001a.628.628 0 00-.107.09c-.156.163-.32.45-.453.814-.29.794-.387 1.776-.23 2.572l.058.097.008.014h.03a5.184 5.184 0 011.466.212c.086-1.124.038-2.043-.128-2.722-.09-.365-.21-.643-.349-.832l-.004-.006a.659.659 0 00-.285-.239h-.004z";
const GEMINI_MARK =
  "M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z";

/* Gemini's colour mark: a blue star washed with green, red and yellow. */
const GeminiMark = () => {
  const id = useId().replace(/:/g, "");
  const washes = [
    { key: "g", color: "#08B962", x1: 7, x2: 11, y1: 15.5, y2: 12, end: 1 },
    { key: "r", color: "#F94543", x1: 8, x2: 11.5, y1: 5.5, y2: 11, end: 1 },
    { key: "y", color: "#FABC12", x1: 3.5, x2: 17.5, y1: 13.5, y2: 12, end: 0.46 },
  ];
  return (
    <>
      <defs>
        {washes.map((w) => (
          <linearGradient key={w.key} id={`${id}${w.key}`} gradientUnits="userSpaceOnUse" x1={w.x1} x2={w.x2} y1={w.y1} y2={w.y2}>
            <stop stopColor={w.color} />
            <stop offset={w.end} stopColor={w.color} stopOpacity="0" />
          </linearGradient>
        ))}
      </defs>
      <path d={GEMINI_MARK} fill="#3186FF" />
      {washes.map((w) => (
        <path key={w.key} d={GEMINI_MARK} fill={`url(#${id}${w.key})`} />
      ))}
    </>
  );
};

const WHITE_TILE = "linear-gradient(180deg, #ffffff 0%, #f1f1f3 100%)";
export const CONNECT_GUIDE_PROVIDERS = [
  { id: "ollama", name: "Ollama", tile: WHITE_TILE, mark: () => <path d={OLLAMA_MARK} fill="#000000" fillRule="evenodd" /> },
  { id: "claude", name: "Claude", tile: "linear-gradient(180deg, #fbfaf6 0%, #efede4 100%)", mark: () => <path d={CLAUDE_MARK} fill="#d97757" /> },
  { id: "openai", name: "OpenAI", tile: "linear-gradient(180deg, #2f2f33 0%, #0d0d0f 100%)", mark: () => <path d={OPENAI_MARK} fill="#ffffff" fillRule="evenodd" /> },
  { id: "gemini", name: "Gemini", tile: WHITE_TILE, mark: () => <GeminiMark /> },
];
/* The tiles overlap as one fanned stack: the outer ones tilt out and sit a
   little lower, the middle two on top. */
const FAN = [
  { rotate: -10, lift: 10, z: 1 },
  { rotate: -3, lift: 0, z: 3 },
  { rotate: 4, lift: 2, z: 4 },
  { rotate: 11, lift: 12, z: 2 },
];
const TILE = 84;
const OVERLAP = 16;

const ProviderTile = ({ provider, size, isDark }) => (
  <div
    style={{
      width: size,
      height: size,
      borderRadius: DETAIL_RADIUS,
      background: provider.tile,
      boxShadow: isDark
        ? "0 14px 30px rgba(0,0,0,0.5), inset 0 0 0 0.5px rgba(255,255,255,0.14)"
        : "0 14px 30px rgba(20,30,70,0.16), inset 0 0 0 0.5px rgba(0,0,0,0.06)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
    }}
  >
    <svg viewBox="0 0 24 24" width={size * 0.56} height={size * 0.56} aria-hidden="true" style={{ display: "block" }}>
      {provider.mark()}
    </svg>
  </div>
);

/* The picture: the four kinds of model, stacked together as one. */
const ConnectPicture = ({ isDark, shown, reduced }) => (
  <div
    data-testid="connect-guide-picture"
    aria-hidden="true"
    style={{
      position: "relative",
      display: "flex",
      justifyContent: "center",
      padding: "44px 0 40px",
      userSelect: "none",
    }}
  >
    <Glow color={solid("blue", isDark)} left="32%" top="52%" size={260} opacity={isDark ? 0.42 : 0.28} />
    <Glow color={solid("purple", isDark)} left="50%" top="44%" size={240} opacity={isDark ? 0.34 : 0.22} />
    <Glow color={solid("orange", isDark)} left="68%" top="56%" size={240} opacity={isDark ? 0.32 : 0.24} />
    <div style={{ position: "relative", display: "flex" }}>
      {CONNECT_GUIDE_PROVIDERS.map((provider, i) => {
        const fan = FAN[i];
        return (
          <div
            key={provider.id}
            style={{
              position: "relative",
              zIndex: fan.z,
              marginLeft: i === 0 ? 0 : -OVERLAP,
              opacity: shown ? 1 : 0,
              transform: shown
                ? `translateY(${fan.lift}px) rotate(${fan.rotate}deg)`
                : `translateY(${fan.lift + 10}px) rotate(0deg) scale(0.94)`,
              transition: reduced
                ? "none"
                : `opacity 480ms ease ${80 + i * 70}ms, transform 680ms cubic-bezier(0.2, 0.8, 0.2, 1) ${80 + i * 70}ms`,
            }}
          >
            <ProviderTile provider={provider} size={TILE} isDark={isDark} />
          </div>
        );
      })}
    </div>
  </div>
);

export default function ConnectModelGuide({ isDark, font }) {
  const { t } = useTranslation();
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(reduced);

  /* The picture settles in once, on the frame after the first paint; with
     reduced motion it is simply there. */
  useEffect(() => {
    if (reduced) {
      setShown(true);
      return undefined;
    }
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setShown(true));
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [reduced]);

  const secondary = isDark ? "rgba(235,235,245,0.6)" : "rgba(60,60,67,0.6)";
  const quiet = isDark ? "rgba(235,235,245,0.38)" : "rgba(60,60,67,0.42)";
  const headline = isDark
    ? "linear-gradient(90deg, #5eb0ff, #b98cff 55%, #ff9f6b)"
    : "linear-gradient(90deg, #007aff, #8e4bd6 55%, #e8743b)";

  return (
    <div
      data-testid="connect-model-guide"
      style={{
        position: "relative",
        width: "100%",
        maxWidth: 760,
        textAlign: "center",
        fontFamily: font,
        color: "var(--pupu-text)",
      }}
    >
      <h2
        style={{
          display: "inline-block",
          margin: 0,
          fontFamily: font,
          fontSize: 32,
          fontWeight: 700,
          letterSpacing: -0.6,
          lineHeight: 1.2,
          backgroundImage: headline,
          WebkitBackgroundClip: "text",
          backgroundClip: "text",
          color: "transparent",
        }}
      >
        {t("chat.connect_guide.title")}
      </h2>
      <ConnectPicture isDark={isDark} shown={shown} reduced={reduced} />
      <p
        style={{
          position: "relative",
          margin: "0 auto",
          maxWidth: 500,
          fontSize: 15,
          lineHeight: 1.5,
          color: secondary,
          textWrap: "balance",
        }}
      >
        {t("chat.connect_guide.body")}
      </p>
      <div style={{ position: "relative", display: "inline-block", marginTop: 24 }}>
        <button
          type="button"
          data-testid="connect-guide-action"
          onClick={() => dispatchOpenModelProviders()}
          style={{
            display: "block",
            padding: "12px 24px",
            border: "none",
            borderRadius: REGION_RADIUS,
            background: gradient("blue", isDark),
            boxShadow: isDark ? "0 10px 28px rgba(10,132,255,0.35)" : "0 10px 28px rgba(0,122,255,0.3)",
            color: "#ffffff",
            fontFamily: font,
            fontSize: 15,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          {t("chat.connect_guide.action")}
        </button>
        {/* The macOS pointer resting on the button, as in the Rooms guide. */}
        <Pointer style={{ right: 14, bottom: -15, pointerEvents: "none" }} />
      </div>
      <div style={{ position: "relative", marginTop: 40, fontSize: 12.5, color: quiet }}>
        {t("chat.connect_guide.note")}
      </div>
    </div>
  );
}

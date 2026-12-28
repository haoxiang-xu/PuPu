import { useEffect, useState } from "react";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { REGION_RADIUS } from "../../COMPONENTs/agents/pages/recipes_page/detail_panel/panel_style";
import { Glow, Pointer } from "../../COMPONENTs/rooms/teams_guide";
import AppIcon from "../../COMPONENTs/app-icon/app_icon";
import { dispatchOpenModelProviders } from "../../SERVICEs/open_model_providers";

/* New Chat with no model to talk to (#622, #484): the page says one thing,
   that every model can be used here, and offers one button instead of a
   composer nothing could answer. Ollama, Claude, OpenAI and Gemini appear
   as flat app icons with their official marks, scattered together
   as one picture on a soft glow of system colours, in the manner of the
   Rooms guide (#621). Every shape is filled; the words carry the meaning for
   assistive tech. UI corners come from the shared tiers; the app icons keep
   the macOS app icon shape. */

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

/* The four kinds of model, as flat app icons, scattered into one
   overlapping cluster: sizes, places and tilts all differ, as icons tossed
   together rather than set in a row. Positions are in a 300 x 196 box. */
export const CONNECT_GUIDE_PROVIDERS = [
  { id: "ollama", size: 74, left: 6, top: 92, rotate: -12, z: 2 },
  { id: "claude", size: 104, left: 58, top: 18, rotate: -6, z: 3 },
  { id: "openai", size: 90, left: 150, top: 76, rotate: 8, z: 4 },
  { id: "gemini", size: 66, left: 222, top: 38, rotate: 14, z: 1 },
];
const CLUSTER = { width: 300, height: 196 };

/* The picture: every kind of model, together in one place. */
/* The everyday New Chat page (#625): the same three system-colour washes,
   laid low and wide so they sit under the composer. Absolute and
   unstacked: the column it lives in is position: relative with no
   z-index, and every sibling after it is positioned, so they paint over
   it in DOM order without opening a new stacking context for the
   composer's own popovers. */
export const ComposerGlow = ({ isDark }) => (
  <div
    aria-hidden="true"
    data-testid="composer-glow"
    style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
  >
    <Glow color={solid("blue", isDark)} left="22%" top="58%" size={300} opacity={isDark ? 0.36 : 0.24} />
    <Glow color={solid("purple", isDark)} left="52%" top="62%" size={280} opacity={isDark ? 0.32 : 0.2} />
    <Glow color={solid("orange", isDark)} left="80%" top="56%" size={260} opacity={isDark ? 0.28 : 0.2} />
  </div>
);

const ConnectPicture = ({ isDark, shown, reduced }) => (
  <div
    data-testid="connect-guide-picture"
    aria-hidden="true"
    style={{
      position: "relative",
      display: "flex",
      justifyContent: "center",
      padding: "30px 0 34px",
      userSelect: "none",
    }}
  >
    <Glow color={solid("blue", isDark)} left="36%" top="56%" size={260} opacity={isDark ? 0.42 : 0.28} />
    <Glow color={solid("purple", isDark)} left="52%" top="40%" size={240} opacity={isDark ? 0.34 : 0.22} />
    <Glow color={solid("orange", isDark)} left="66%" top="60%" size={240} opacity={isDark ? 0.32 : 0.24} />
    <div style={{ position: "relative", width: CLUSTER.width, height: CLUSTER.height }}>
      {CONNECT_GUIDE_PROVIDERS.map((p, i) => (
        <div
          key={p.id}
          data-testid="connect-guide-icon"
          data-app={p.id}
          style={{
            position: "absolute",
            left: p.left,
            top: p.top,
            zIndex: p.z,
            opacity: shown ? 1 : 0,
            transform: shown ? `rotate(${p.rotate}deg)` : `translateY(10px) rotate(0deg) scale(0.92)`,
            transition: reduced
              ? "none"
              : `opacity 480ms ease ${80 + i * 70}ms, transform 720ms cubic-bezier(0.2, 0.8, 0.2, 1) ${80 + i * 70}ms`,
          }}
        >
          <AppIcon app={p.id} size={p.size} isDark={isDark} />
        </div>
      ))}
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

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { REGION_RADIUS } from "../agents/pages/recipes_page/detail_panel/panel_style";
import GlassAppIcon from "../app-icon/glass_app_icon";
import { PILL, useRoomPalette } from "./room_atoms";

/* Teams with no room open (#484, #621): a short guide in the Apple manner.
   One picture carries the point of rooms: copy a room's invite and paste
   it into the Claude Code or Codex someone already uses, nothing more. It
   sits on a soft glow of system colours, with one headline and one
   sentence under it; the four steps follow as a quiet numbered row. Every
   shape is filled, never a line drawing, and the words carry each step for
   assistive tech. Corners come from the shared tiers only. */

export const TEAMS_GUIDE_STEPS = ["room", "agent", "invite", "mention"];
/* The step the picture is about: pasting the invite into an agent. */
const KEY_STEP = "invite";

/* Below this width the steps go two by two: never three and one. */
const GUIDE_FOUR_UP = 600;

/* Apple system colours: [top of the tile's light, base], light then dark. */
const SYSTEM = {
  blue: { light: ["#3d9bff", "#007aff"], dark: ["#47a3ff", "#0a84ff"] },
  orange: { light: ["#ffae33", "#ff8a00"], dark: ["#ffb340", "#ff9f0a"] },
  purple: { light: ["#c77dff", "#a24bd6"], dark: ["#d17dff", "#bf5af2"] },
};
const tint = (name, isDark) => SYSTEM[name][isDark ? "dark" : "light"];
const solid = (name, isDark) => tint(name, isDark)[1];
const gradient = (name, isDark) => {
  const [top, base] = tint(name, isDark);
  return `linear-gradient(180deg, ${top} 0%, ${base} 100%)`;
};


/* Filled glyphs on a 24 box; `ink` is a mark's colour, or the colour under
   a white glyph for the shapes cut out of it. */
const GLYPHS = {
  invite: (ink) => (
    <>
      <rect x="4.5" y="4" width="15" height="18" rx="3.4" fill="#fff" />
      <rect x="8.5" y="2" width="7" height="4.4" rx="1.6" fill="#fff" />
      <rect x="8" y="10" width="8" height="1.8" rx="0.9" fill={ink} opacity="0.5" />
      <rect x="8" y="13.6" width="8" height="1.8" rx="0.9" fill={ink} opacity="0.5" />
      <rect x="8" y="17.2" width="5" height="1.8" rx="0.9" fill={ink} opacity="0.5" />
    </>
  ),
  chevron: () => <path d="M8.6 5.6L10.6 3.6L19 12L10.6 20.4L8.6 18.4L15 12Z" fill="currentColor" />,
};

const Glyph = ({ name, size, ink }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" style={{ display: "block", flexShrink: 0 }}>
    {GLYPHS[name](ink)}
  </svg>
);

/* The agent apps people already use, as Liquid Glass app icons wearing the
   official marks: Claude's spark for Claude Code, OpenAI's blossom for Codex. */
const AGENT_APPS = [
  { name: "Claude Code", icon: "claude" },
  { name: "Codex", icon: "openai" },
];

/* The macOS pointer resting on the button: a black arrow in a white rim
   with a soft shadow, the same in light and dark, as on a Mac. Two filled
   shapes, the rim under the arrow, so no stroke is drawn. */
export const Pointer = ({ style }) => (
  <svg
    viewBox="0 0 17 24"
    width={17}
    height={24}
    aria-hidden="true"
    style={{ position: "absolute", filter: "drop-shadow(0 1.5px 2px rgba(0,0,0,0.35))", ...style }}
  >
    <path d="M1 0.8V20.4L5.5 16.1L8.2 22.6L12.4 20.8L9.8 14.6H16Z" fill="#ffffff" />
    <path d="M2.5 4.2V16.9L5.9 13.6L8.9 20.6L10.5 19.9L7.6 13.1H12.4Z" fill="#000000" />
  </svg>
);

/* A blurred pool of colour behind the picture. */
export const Glow = ({ color, left, top, size, opacity }) => (
  <div
    aria-hidden="true"
    style={{
      position: "absolute",
      left,
      top,
      width: size,
      height: size,
      marginLeft: -size / 2,
      marginTop: -size / 2,
      borderRadius: PILL,
      background: color,
      opacity,
      filter: "blur(60px)",
      pointerEvents: "none",
    }}
  />
);

/* The picture: Copy invite, then the invite landing in the agent apps
   people already use, each wearing it as a badge. */
const CopyPastePicture = ({ isDark, t, shown, reduced }) => {
  const settle = (delay) => ({
    opacity: shown ? 1 : 0,
    transform: shown ? "none" : "translateY(8px)",
    transition: reduced
      ? "none"
      : `opacity 480ms ease ${delay}ms, transform 620ms cubic-bezier(0.2, 0.8, 0.2, 1) ${delay}ms`,
  });
  const ring = isDark ? "var(--pupu-background, #1c1c1e)" : "var(--pupu-background, #f5f5f7)";
  return (
    <div
      data-testid="teams-guide-drawing"
      aria-hidden="true"
      style={{
        position: "relative",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexWrap: "wrap",
        gap: "20px 26px",
        padding: "30px 0 26px",
        userSelect: "none",
      }}
    >
      <Glow color={solid("blue", isDark)} left="30%" top="50%" size={260} opacity={isDark ? 0.4 : 0.26} />
      <Glow color={solid("orange", isDark)} left="58%" top="56%" size={220} opacity={isDark ? 0.3 : 0.22} />
      <Glow color={solid("purple", isDark)} left="76%" top="42%" size={240} opacity={isDark ? 0.36 : 0.22} />
      <div style={{ position: "relative", ...settle(80) }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 9,
            padding: "13px 22px 13px 16px",
            borderRadius: REGION_RADIUS,
            background: gradient("blue", isDark),
            boxShadow: isDark ? "0 10px 28px rgba(10,132,255,0.35)" : "0 10px 28px rgba(0,122,255,0.3)",
            color: "#fff",
            fontSize: 15,
            fontWeight: 600,
            whiteSpace: "nowrap",
          }}
        >
          <Glyph name="invite" size={19} ink={solid("blue", isDark)} />
          {t("rooms.members.copy_invite")}
        </div>
        <Pointer style={{ right: 8, bottom: -16 }} />
      </div>
      <div style={{ position: "relative", color: isDark ? "rgba(235,235,245,0.45)" : "rgba(60,60,67,0.4)", ...settle(200) }}>
        <Glyph name="chevron" size={22} />
      </div>
      <div style={{ position: "relative", display: "flex", gap: 26, ...settle(320) }}>
        {AGENT_APPS.map((app) => (
          <div key={app.name} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
            <div style={{ position: "relative" }}>
              <GlassAppIcon app={app.icon} size={68} isDark={isDark} />
              {/* The invite, pasted in. */}
              <div
                style={{
                  position: "absolute",
                  right: -8,
                  top: -8,
                  width: 26,
                  height: 26,
                  borderRadius: PILL,
                  background: gradient("orange", isDark),
                  boxShadow: `0 0 0 3px ${ring}`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Glyph name="invite" size={15} ink={solid("orange", isDark)} />
              </div>
            </div>
            <div style={{ fontSize: 12.5, fontWeight: 600 }}>{app.name}</div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default function TeamsGuide() {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const reduced = useReducedMotion();
  const isDark = c.isDark;
  const rootRef = useRef(null);
  const [fourUp, setFourUp] = useState(true);
  const [shown, setShown] = useState(reduced);

  useEffect(() => {
    const node = rootRef.current;
    if (!node || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(([entry]) => setFourUp(entry.contentRect.width >= GUIDE_FOUR_UP));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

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
  const headline = isDark
    ? "linear-gradient(90deg, #5eb0ff, #b98cff 55%, #ff9f6b)"
    : "linear-gradient(90deg, #007aff, #8e4bd6 55%, #e8743b)";

  return (
    <div
      ref={rootRef}
      data-testid="teams-guide"
      style={{ width: "100%", maxWidth: 760, margin: "auto", fontFamily: c.font, color: c.text, textAlign: "center" }}
    >
      <div
        style={{
          display: "inline-block",
          fontSize: 32,
          fontWeight: 700,
          letterSpacing: -0.6,
          lineHeight: 1.2,
          backgroundImage: headline,
          WebkitBackgroundClip: "text",
          backgroundClip: "text",
          color: "transparent",
          marginBottom: 8,
        }}
      >
        {t("teams.empty_title")}
      </div>
      <div style={{ fontSize: 14, color: secondary }}>{t("teams.empty_hint")}</div>
      {/* The point of rooms: the agents people already use, brought in by
          pasting one invite. */}
      <div data-testid="teams-guide-hero" style={{ marginTop: 8 }}>
        <CopyPastePicture isDark={isDark} t={t} shown={shown} reduced={reduced} />
        <div style={{ position: "relative", fontSize: 21, fontWeight: 600, letterSpacing: -0.3, lineHeight: 1.3, marginBottom: 6 }}>
          {t("teams.guide.hero.title")}
        </div>
        <div style={{ position: "relative", fontSize: 15, lineHeight: 1.5, color: secondary, maxWidth: 520, margin: "0 auto", textWrap: "balance" }}>
          {t("teams.guide.hero.body")}
        </div>
      </div>
      <ol
        style={{
          listStyle: "none",
          margin: "44px 0 0",
          padding: 0,
          display: "grid",
          gridTemplateColumns: fourUp ? "repeat(4, minmax(0, 1fr))" : "repeat(2, minmax(0, 1fr))",
          gap: "22px 24px",
          textAlign: "left",
        }}
      >
        {TEAMS_GUIDE_STEPS.map((step, i) => {
          const key = step === KEY_STEP;
          return (
            <li key={step} data-testid="teams-guide-step" data-step={step} style={{ minWidth: 0 }}>
              <div data-testid="teams-guide-words">
                <span
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: PILL,
                    background: key ? gradient("blue", isDark) : isDark ? "rgba(255,255,255,0.1)" : "rgba(0,0,0,0.06)",
                    color: key ? "#fff" : secondary,
                    fontSize: 12,
                    fontWeight: 700,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    marginBottom: 10,
                  }}
                >
                  {i + 1}
                </span>
                <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 3 }}>{t(`teams.guide.${step}.title`)}</div>
                <div style={{ fontSize: 12.5, lineHeight: 1.5, color: secondary }}>{t(`teams.guide.${step}.body`)}</div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { REGION_RADIUS } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { DETAIL_RADIUS } from "../agents/pages/recipes_page/canvas_chrome";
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

export const CLAUDE_MARK =
  "M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z";
export const OPENAI_MARK =
  "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z";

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
  /* The official marks, as published in lobehub/icons (MIT): the Claude
     spark for Claude Code, the OpenAI blossom for Codex. */
  claude: (ink) => <path d={CLAUDE_MARK} fill={ink} />,
  openai: (ink) => <path d={OPENAI_MARK} fill={ink} fillRule="evenodd" />,
  chevron: () => <path d="M8.6 5.6L10.6 3.6L19 12L10.6 20.4L8.6 18.4L15 12Z" fill="currentColor" />,
};

const Glyph = ({ name, size, ink }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" style={{ display: "block", flexShrink: 0 }}>
    {GLYPHS[name](ink)}
  </svg>
);

/* An agent app's icon: its official mark on the app's own tile, Claude's
   coral spark on cream, OpenAI's blossom in white on black. */
const AGENT_APPS = [
  { name: "Claude Code", mark: "claude", tile: "linear-gradient(180deg, #fbfaf6 0%, #efede4 100%)", ink: "#d97757" },
  { name: "Codex", mark: "openai", tile: "linear-gradient(180deg, #2f2f33 0%, #0d0d0f 100%)", ink: "#ffffff" },
];

const AppIcon = ({ app, size, radius, isDark }) => (
  <div
    style={{
      width: size,
      height: size,
      borderRadius: radius,
      background: app.tile,
      boxShadow: isDark
        ? "0 10px 24px rgba(0,0,0,0.45), inset 0 0 0 0.5px rgba(255,255,255,0.12)"
        : "0 10px 24px rgba(0,0,0,0.14), inset 0 0 0 0.5px rgba(0,0,0,0.06)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
    }}
  >
    <Glyph name={app.mark} size={size * 0.58} ink={app.ink} />
  </div>
);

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
              <AppIcon app={app} size={64} radius={DETAIL_RADIUS} isDark={isDark} />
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

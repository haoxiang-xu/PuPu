import { useEffect, useRef, useState } from "react";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { CONTROL_RADIUS, REGION_RADIUS } from "../agents/pages/recipes_page/detail_panel/panel_style";
import {
  CHROME_BUTTON_RADIUS,
  CHROME_CARD_RADIUS,
  DETAIL_RADIUS,
} from "../agents/pages/recipes_page/canvas_chrome";
import { PILL, useRoomPalette } from "./room_atoms";

/* Teams with no room open (#484, #621): a short picture guide in the Apple
   manner. A soft glow of system colours sits behind frosted glass, and on
   it four small scenes show, left to right, the one control each step is
   about: the + beside Rooms, the room's + and its Copy invite button, the
   invite pasted into Claude Code (or Codex), and an @ that the agent
   answers. Everything is a filled shape, never a line drawing; the words
   under each scene carry the step for assistive tech. Corners come from
   the shared tiers only. */

export const TEAMS_GUIDE_STEPS = ["room", "agent", "invite", "mention"];

/* Below this width the scenes go two by two, without the arrows. */
const GUIDE_FOUR_UP = 756;

/* Apple system colours: [top of the tile's light, base], light then dark. */
const SYSTEM = {
  blue: { light: ["#3d9bff", "#007aff"], dark: ["#47a3ff", "#0a84ff"] },
  green: { light: ["#4cd964", "#28b84c"], dark: ["#4ee06c", "#30d158"] },
  orange: { light: ["#ffae33", "#ff8a00"], dark: ["#ffb340", "#ff9f0a"] },
  purple: { light: ["#c77dff", "#a24bd6"], dark: ["#d17dff", "#bf5af2"] },
  claude: { light: ["#e48a5e", "#c9643b"], dark: ["#e8936a", "#d4703f"] },
  graphite: { light: ["#5a5a60", "#2c2c30"], dark: ["#6a6a70", "#3a3a3e"] },
};
const STEP_COLOR = { room: "blue", agent: "green", invite: "orange", mention: "purple" };
const tint = (name, isDark) => SYSTEM[name][isDark ? "dark" : "light"];
const solid = (name, isDark) => tint(name, isDark)[1];
const gradient = (name, isDark) => {
  const [top, base] = tint(name, isDark);
  return `linear-gradient(180deg, ${top} 0%, ${base} 100%)`;
};

/* White filled glyphs on a 24 box; `ink` is the tile's colour, for the
   shapes cut out of the white. */
const GLYPHS = {
  room: () => (
    <>
      <rect x="2" y="3.5" width="13.5" height="10" rx="3.4" fill="#fff" opacity="0.55" />
      <path d="M4.5 12.5L3.6 16.2L7.6 13.2Z" fill="#fff" opacity="0.55" />
      <rect x="8" y="8.5" width="14" height="10.5" rx="3.6" fill="#fff" />
      <path d="M19 18L20.4 21.6L16 18.6Z" fill="#fff" />
    </>
  ),
  invite: (ink) => (
    <>
      <rect x="4.5" y="4" width="15" height="18" rx="3.4" fill="#fff" />
      <rect x="8.5" y="2" width="7" height="4.4" rx="1.6" fill="#fff" />
      <rect x="8" y="10" width="8" height="1.8" rx="0.9" fill={ink} opacity="0.5" />
      <rect x="8" y="13.6" width="8" height="1.8" rx="0.9" fill={ink} opacity="0.5" />
      <rect x="8" y="17.2" width="5" height="1.8" rx="0.9" fill={ink} opacity="0.5" />
    </>
  ),
  claude: () => (
    <g transform="translate(12 12)">
      {[0, 45, 90, 135].map((r) => (
        <rect key={r} x="-1.5" y="-8" width="3" height="16" rx="1.5" fill="#fff" transform={`rotate(${r})`} />
      ))}
    </g>
  ),
  codex: () => (
    <>
      <path d="M4.6 7.3L6.6 5.5L13.2 12L6.6 18.5L4.6 16.7L9.4 12Z" fill="#fff" />
      <rect x="12.5" y="15.2" width="7" height="2.6" rx="1.3" fill="#fff" />
    </>
  ),
  plus: () => (
    <>
      <rect x="5" y="10.6" width="14" height="2.8" rx="1.4" fill="#fff" />
      <rect x="10.6" y="5" width="2.8" height="14" rx="1.4" fill="#fff" />
    </>
  ),
  chevron: () => <path d="M8.6 5.6L10.6 3.6L19 12L10.6 20.4L8.6 18.4L15 12Z" fill="#fff" />,
};

/* An app-icon tile: a top-lit gradient under a filled white glyph. */
const Tile = ({ glyph, color, size, radius = CHROME_BUTTON_RADIUS, isDark }) => (
  <div
    style={{
      width: size,
      height: size,
      borderRadius: radius,
      flexShrink: 0,
      background: gradient(color, isDark),
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
    }}
  >
    <svg viewBox="0 0 24 24" width={size * 0.58} height={size * 0.58} aria-hidden="true">
      {GLYPHS[glyph](solid(color, isDark))}
    </svg>
  </div>
);

/* A grey stand-in for a line of text. */
const Bar = ({ w, color, h = 5 }) => (
  <div style={{ width: w, height: h, borderRadius: PILL, background: color, flexShrink: 0 }} />
);

/* The pointer, filled, resting on the control the step is about. */
const Pointer = ({ isDark, style }) => (
  <svg
    viewBox="0 0 16 22"
    width={13}
    height={18}
    aria-hidden="true"
    style={{
      position: "absolute",
      filter: isDark ? "drop-shadow(0 1px 2px rgba(0,0,0,0.6))" : "drop-shadow(0 1px 1.5px rgba(0,0,0,0.35))",
      ...style,
    }}
  >
    <path d="M1 1L1 18L5.4 14L8.4 20.6L11.4 19.2L8.5 12.8L14.4 12.6Z" fill={isDark ? "#ffffff" : "#1d1d1f"} />
  </svg>
);

/* The blue + a step is about, ringed so it reads as the thing to press. */
const PlusDot = ({ isDark, size = 20 }) => (
  <div
    style={{
      width: size,
      height: size,
      borderRadius: PILL,
      flexShrink: 0,
      background: gradient("blue", isDark),
      boxShadow: `0 0 0 5px ${isDark ? "rgba(10,132,255,0.22)" : "rgba(0,122,255,0.16)"}`,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
    }}
  >
    <svg viewBox="0 0 24 24" width={size * 0.7} height={size * 0.7} aria-hidden="true">
      {GLYPHS.plus()}
    </svg>
  </div>
);

/* The four scenes. `g` is the guide's palette. */
const SCENES = {
  /* The side menu's Rooms heading and the + beside it. */
  room: (g, t) => (
    <div style={{ width: "100%", maxWidth: 150, display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ position: "relative", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span style={{ fontSize: 11.5, fontWeight: 600, color: g.secondary }}>{t("side_menu.teams_rooms")}</span>
        <PlusDot isDark={g.isDark} />
        <Pointer isDark={g.isDark} style={{ right: -9, top: 10 }} />
      </div>
      {["70%", "52%"].map((w) => (
        <div key={w} style={{ display: "flex", alignItems: "center", gap: 8, opacity: 0.8 }}>
          <div style={{ width: 16, height: 16, borderRadius: CONTROL_RADIUS, background: g.bar }} />
          <Bar w={w} color={g.bar} />
        </div>
      ))}
    </div>
  ),
  /* A room: the + at its top opens the members card, whose button copies
     the invite. */
  agent: (g, t) => (
    <div style={{ width: "100%", maxWidth: 160, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
        <Tile glyph="room" color="blue" size={18} radius={CONTROL_RADIUS} isDark={g.isDark} />
        <Bar w={44} color={g.bar} />
        <div style={{ flex: 1 }} />
        <PlusDot isDark={g.isDark} size={18} />
      </div>
      <div
        style={{
          position: "relative",
          padding: 9,
          borderRadius: REGION_RADIUS,
          background: g.paper,
          boxShadow: g.isDark ? "0 6px 18px rgba(0,0,0,0.4)" : "0 4px 14px rgba(0,0,0,0.08)",
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <div style={{ width: 14, height: 14, borderRadius: PILL, background: g.bar }} />
          <Bar w="55%" color={g.bar} />
        </div>
        <div
          style={{
            padding: "5px 8px",
            borderRadius: CONTROL_RADIUS,
            background: solid("blue", g.isDark),
            color: "#fff",
            fontSize: 10.5,
            fontWeight: 600,
            textAlign: "center",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {t("rooms.members.copy_invite")}
        </div>
        <Pointer isDark={g.isDark} style={{ right: 14, bottom: -8 }} />
      </div>
    </div>
  ),
  /* The invite, pasted into the agent people already use: Claude Code in
     front, Codex behind it. */
  invite: (g) => (
    <div style={{ position: "relative", width: "100%", maxWidth: 160, paddingTop: 10 }}>
      <div
        style={{
          position: "absolute",
          right: -4,
          top: -4,
          display: "flex",
          alignItems: "center",
          gap: 5,
          padding: "4px 8px 4px 4px",
          borderRadius: CHROME_BUTTON_RADIUS,
          background: g.paper,
          opacity: 0.85,
          fontSize: 10,
          fontWeight: 600,
          color: g.text,
        }}
      >
        <Tile glyph="codex" color="graphite" size={14} radius={CONTROL_RADIUS} isDark={g.isDark} />
        Codex
      </div>
      <div
        style={{
          position: "relative",
          padding: 9,
          borderRadius: REGION_RADIUS,
          background: g.paper,
          boxShadow: g.isDark ? "0 6px 18px rgba(0,0,0,0.4)" : "0 4px 14px rgba(0,0,0,0.08)",
          marginTop: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 9 }}>
          <Tile glyph="claude" color="claude" size={16} radius={CONTROL_RADIUS} isDark={g.isDark} />
          <span style={{ fontSize: 10.5, fontWeight: 600, color: g.text }}>Claude Code</span>
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: 5,
            borderRadius: CONTROL_RADIUS,
            background: g.well,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 5,
              padding: "3px 7px 3px 3px",
              borderRadius: CONTROL_RADIUS,
              background: g.isDark ? "rgba(255,159,10,0.22)" : "rgba(255,138,0,0.14)",
            }}
          >
            <Tile glyph="invite" color="orange" size={14} radius={CONTROL_RADIUS} isDark={g.isDark} />
            <Bar w={30} color={g.isDark ? "rgba(255,179,64,0.6)" : "rgba(255,138,0,0.45)"} h={4} />
          </div>
        </div>
      </div>
    </div>
  ),
  /* Your message @-ing the agent, and its answer in the room. */
  mention: (g) => (
    <div style={{ width: "100%", maxWidth: 160, display: "flex", flexDirection: "column", gap: 9 }}>
      <div
        style={{
          alignSelf: "flex-end",
          padding: "6px 9px",
          borderRadius: REGION_RADIUS,
          background: solid("blue", g.isDark),
          color: "#fff",
          fontSize: 10.5,
          fontWeight: 600,
          whiteSpace: "nowrap",
        }}
      >
        @Claude Code
      </div>
      <div style={{ display: "flex", alignItems: "flex-end", gap: 6 }}>
        <Tile glyph="claude" color="claude" size={18} radius={PILL} isDark={g.isDark} />
        <div
          style={{
            flex: 1,
            padding: "8px 9px",
            borderRadius: REGION_RADIUS,
            background: g.paper,
            display: "flex",
            flexDirection: "column",
            gap: 5,
          }}
        >
          <Bar w="90%" color={g.bar} h={4} />
          <Bar w="60%" color={g.bar} h={4} />
        </div>
      </div>
    </div>
  ),
};

/* A blurred pool of colour under the glass. */
const Glow = ({ color, left, top, size, opacity }) => (
  <div
    aria-hidden="true"
    style={{
      position: "absolute",
      left,
      top,
      width: size,
      height: size,
      borderRadius: PILL,
      background: color,
      opacity,
      filter: "blur(56px)",
      pointerEvents: "none",
    }}
  />
);

export default function TeamsGuide() {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const reduced = useReducedMotion();
  const isDark = c.isDark;
  const rootRef = useRef(null);
  const [fourUp, setFourUp] = useState(true);
  const [shown, setShown] = useState(reduced);

  /* Four in a row, or two by two when that does not fit: never three and
     one. The arrows between scenes only make sense in one row. */
  useEffect(() => {
    const node = rootRef.current;
    if (!node || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(([entry]) => setFourUp(entry.contentRect.width >= GUIDE_FOUR_UP));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  /* The scenes settle in once, one after another, on the frame after the
     first paint; with reduced motion they are simply there. */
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

  const g = {
    isDark,
    text: c.text,
    secondary: isDark ? "rgba(235,235,245,0.6)" : "rgba(60,60,67,0.6)",
    bar: isDark ? "rgba(255,255,255,0.16)" : "rgba(0,0,0,0.1)",
    /* Frosted glass over the glow, and the paper of a card on the glass. */
    glass: isDark ? "rgba(44,44,46,0.6)" : "rgba(255,255,255,0.62)",
    paper: isDark ? "rgba(72,72,74,0.72)" : "rgba(255,255,255,0.92)",
    well: isDark ? "rgba(0,0,0,0.28)" : "rgba(0,0,0,0.05)",
  };
  const headline = isDark
    ? "linear-gradient(90deg, #5eb0ff, #b98cff 55%, #ff9f6b)"
    : "linear-gradient(90deg, #007aff, #8e4bd6 55%, #e8743b)";
  const GAP = 20;

  return (
    <div
      ref={rootRef}
      data-testid="teams-guide"
      style={{ width: "100%", maxWidth: 880, margin: "auto", fontFamily: c.font, color: c.text }}
    >
      <div style={{ textAlign: "center", marginBottom: 24 }}>
        <div
          style={{
            display: "inline-block",
            fontSize: 30,
            fontWeight: 700,
            letterSpacing: -0.5,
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
        <div style={{ fontSize: 13.5, color: g.secondary }}>{t("teams.empty_hint")}</div>
      </div>
      {/* What rooms are for, and how an agent gets into one, on one stage. */}
      <div
        data-testid="teams-guide-hero"
        style={{
          position: "relative",
          overflow: "hidden",
          borderRadius: DETAIL_RADIUS,
          background: isDark ? "rgba(0,0,0,0.22)" : "rgba(255,255,255,0.55)",
          padding: "26px 28px 28px",
          textAlign: "left",
        }}
      >
        <Glow color={solid("blue", isDark)} left="-6%" top="10%" size={300} opacity={isDark ? 0.42 : 0.3} />
        <Glow color={solid("green", isDark)} left="24%" top="50%" size={220} opacity={isDark ? 0.22 : 0.18} />
        <Glow color={solid("orange", isDark)} left="48%" top="25%" size={260} opacity={isDark ? 0.3 : 0.24} />
        <Glow color={solid("purple", isDark)} left="74%" top="8%" size={300} opacity={isDark ? 0.4 : 0.26} />
        <div style={{ position: "relative", marginBottom: 22 }}>
          <div style={{ fontSize: 20, fontWeight: 600, letterSpacing: -0.3, lineHeight: 1.25, marginBottom: 6 }}>
            {t("teams.guide.hero.title")}
          </div>
          <div style={{ fontSize: 13.5, lineHeight: 1.5, color: g.secondary }}>{t("teams.guide.hero.body")}</div>
        </div>
        <ol
          style={{
            position: "relative",
            listStyle: "none",
            margin: 0,
            padding: 0,
            display: "grid",
            gridTemplateColumns: fourUp ? "repeat(4, minmax(0, 1fr))" : "repeat(2, minmax(0, 1fr))",
            gap: `24px ${GAP}px`,
          }}
        >
          {TEAMS_GUIDE_STEPS.map((step, i) => (
            <li
              key={step}
              data-testid="teams-guide-step"
              data-step={step}
              style={{
                minWidth: 0,
                opacity: shown ? 1 : 0,
                transform: shown ? "none" : "translateY(6px)",
                transition: reduced
                  ? "none"
                  : `opacity 420ms ease ${120 + i * 90}ms, transform 520ms cubic-bezier(0.2, 0.8, 0.2, 1) ${120 + i * 90}ms`,
              }}
            >
              <div style={{ position: "relative", marginBottom: 14 }}>
                <div
                  data-testid="teams-guide-drawing"
                  aria-hidden="true"
                  style={{
                    height: 128,
                    padding: "12px 14px",
                    boxSizing: "border-box",
                    borderRadius: CHROME_CARD_RADIUS,
                    background: g.glass,
                    backdropFilter: "blur(20px) saturate(160%)",
                    WebkitBackdropFilter: "blur(20px) saturate(160%)",
                    boxShadow: isDark ? "0 8px 24px rgba(0,0,0,0.3)" : "0 8px 24px rgba(40,40,90,0.08)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    userSelect: "none",
                  }}
                >
                  {SCENES[step](g, t)}
                </div>
                {/* The next step follows from this one. */}
                {fourUp && i < TEAMS_GUIDE_STEPS.length - 1 && (
                  <div
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      top: "50%",
                      right: -GAP / 2 - 9,
                      width: 18,
                      height: 18,
                      marginTop: -9,
                      zIndex: 1,
                      borderRadius: PILL,
                      background: isDark ? "rgba(255,255,255,0.22)" : "rgba(0,0,0,0.22)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <svg viewBox="0 0 24 24" width={10} height={10}>
                      {GLYPHS.chevron()}
                    </svg>
                  </div>
                )}
              </div>
              <div data-testid="teams-guide-words">
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                  <span
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: PILL,
                      background: gradient(STEP_COLOR[step], isDark),
                      color: "#fff",
                      fontSize: 12,
                      fontWeight: 700,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    {i + 1}
                  </span>
                  <span style={{ fontSize: 14.5, fontWeight: 600 }}>{t(`teams.guide.${step}.title`)}</span>
                </div>
                <div style={{ fontSize: 12.5, lineHeight: 1.5, color: g.secondary, paddingLeft: 30 }}>
                  {t(`teams.guide.${step}.body`)}
                </div>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

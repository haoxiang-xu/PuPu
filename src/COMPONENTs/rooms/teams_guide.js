import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { REGION_RADIUS } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { isRoomsAvailable } from "../../SERVICEs/rooms_store";
import AppIcon from "../app-icon/app_icon";
import { PILL, useRoomPalette } from "./room_atoms";
import TeamsInvite from "./teams_invite";

/* Teams with no room open (#484, #621): a short guide in the Apple manner.
   One picture carries the point of rooms: copy a room's invite and paste
   it into the Claude Code or Codex someone already uses, nothing more. It
   sits on a soft glow of system colours, with one headline and one
   sentence under it; the three steps follow as a quiet numbered row. Every
   shape is filled, never a line drawing, and the words carry each step for
   assistive tech. Corners come from the shared tiers only. The Copy invite
   button in the picture is a real one (#637): it opens teams_invite.js.

   The Teams story (teams_story.js) plays over this page and turns into it,
   so the pieces it moves are handed out through `parts`: a ref whose map
   fills with this page's elements by name. While it plays (`live` false) the
   button takes no focus. On its own the guide is simply there. */

/* Copy invite makes the room and seats the agent (#638), so they are no steps
   of their own. */
export const TEAMS_GUIDE_STEPS = ["copy", "invite", "mention"];
/* Where to start: its number is as blue as the button it means. */
const KEY_STEP = "copy";

/* Below this width the steps go one under another: never two and one. */
const GUIDE_IN_A_ROW = 400;

/* Apple system colours, flat: light then dark. */
const SYSTEM = {
  blue: { light: "#007aff", dark: "#0a84ff" },
  orange: { light: "#ff8a00", dark: "#ff9f0a" },
  purple: { light: "#a24bd6", dark: "#bf5af2" },
};
export const solid = (name, isDark) => SYSTEM[name][isDark ? "dark" : "light"];

/* The headline, shared with the story's last line, which becomes it. */
export const HEADLINE_STYLE = { fontSize: 32, fontWeight: 700, letterSpacing: -0.6, lineHeight: 1.2 };
export const headlineGradient = (isDark) => ({
  backgroundImage: isDark
    ? "linear-gradient(90deg, #5eb0ff, #b98cff 55%, #ff9f6b)"
    : "linear-gradient(90deg, #007aff, #8e4bd6 55%, #e8743b)",
  WebkitBackgroundClip: "text",
  backgroundClip: "text",
  color: "transparent",
});

/* What is inside the Copy invite button; the story widens into it. */
export const COPY_BUTTON_INK = {
  display: "flex",
  alignItems: "center",
  gap: 9,
  padding: "13px 22px 13px 16px",
  color: "#fff",
  fontSize: 15,
  fontWeight: 600,
  whiteSpace: "nowrap",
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

export const Glyph = ({ name, size, ink }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" style={{ display: "block", flexShrink: 0 }}>
    {GLYPHS[name](ink)}
  </svg>
);

/* The agent apps people already use, as macOS-shaped app icons wearing the
   official marks: Claude's spark for Claude Code, OpenAI's blossom for Codex. */
const AGENT_APPS = [
  { name: "Claude Code", icon: "claude" },
  { name: "Codex", icon: "openai" },
];

/* A closed polygon with every corner rounded by `r` (less on a short edge),
   as a path of straight runs and quadratic turns. */
const roundedPolygon = (points, r) => {
  const n = points.length;
  const toward = (from, to, d) => {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const len = Math.hypot(dx, dy);
    const k = Math.min(d, len / 2) / len;
    return [from[0] + dx * k, from[1] + dy * k];
  };
  const fmt = ([x, y]) => `${+x.toFixed(2)} ${+y.toFixed(2)}`;
  let d = "";
  points.forEach((v, i) => {
    const prev = points[(i + n - 1) % n];
    const next = points[(i + 1) % n];
    const enter = toward(v, prev, r);
    const leave = toward(v, next, r);
    d += `${i === 0 ? "M" : "L"}${fmt(enter)}Q${fmt(v)} ${fmt(leave)}`;
  });
  return `${d}Z`;
};

/* The macOS pointer: a black arrow in a white rim with a soft shadow, the
   same in light and dark, its corners slightly rounded as on a Mac. Two
   filled shapes, the rim under the arrow, so no stroke is drawn. */
const POINTER_RIM = roundedPolygon(
  [[1, 0.8], [1, 20.4], [5.5, 16.1], [8.2, 22.6], [12.4, 20.8], [9.8, 14.6], [16, 14.6]],
  1.3,
);
const POINTER_ARROW = roundedPolygon(
  [[2.5, 4.2], [2.5, 16.9], [5.9, 13.6], [8.9, 20.6], [10.5, 19.9], [7.6, 13.1], [12.4, 13.1]],
  0.6,
);
export const Pointer = ({ style }) => (
  <svg
    viewBox="0 0 17 24"
    width={17}
    height={24}
    aria-hidden="true"
    style={{ position: "absolute", filter: "drop-shadow(0 1.5px 2px rgba(0,0,0,0.35))", ...style }}
  >
    <path d={POINTER_RIM} fill="#ffffff" />
    <path d={POINTER_ARROW} fill="#000000" />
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

/* Copy invite, the picture's one real control. Where rooms are not available
   (the web build) it is only a picture. */
const CopyInviteButton = ({ isDark, t, part, live, open, held, onHold, onPress }) => {
  const [down, setDown] = useState(false);
  const works = isRoomsAvailable();
  const look = {
    ...COPY_BUTTON_INK,
    borderRadius: REGION_RADIUS,
    /* Flat, like the app icons: one solid system blue. */
    background: solid("blue", isDark),
  };
  const ink = (
    <>
      <Glyph name="invite" size={19} ink={solid("blue", isDark)} />
      {t("rooms.members.copy_invite")}
    </>
  );
  if (!works) {
    return (
      <div ref={part("button")} aria-hidden="true" style={look}>
        {ink}
      </div>
    );
  }
  return (
    <button
      ref={part("button")}
      type="button"
      data-testid="teams-guide-copy-invite"
      aria-haspopup="dialog"
      aria-expanded={open}
      tabIndex={live ? undefined : -1}
      onClick={onPress}
      onPointerEnter={() => onHold(true)}
      onPointerLeave={() => {
        onHold(false);
        setDown(false);
      }}
      onPointerDown={() => setDown(true)}
      onPointerUp={() => setDown(false)}
      style={{
        ...look,
        margin: 0,
        border: "none",
        fontFamily: "inherit",
        cursor: "pointer",
        filter: held || open ? "brightness(1.08)" : "none",
        transform: down ? "scale(0.97)" : "none",
        transition: "filter 0.15s ease, transform 0.15s ease",
      }}
    >
      {ink}
    </button>
  );
};

/* The picture: Copy invite, then the invite landing in the agent apps
   people already use, each wearing it as a badge. */
const CopyPastePicture = ({ isDark, t, part, live }) => {
  const [held, setHeld] = useState(false);
  const [open, setOpen] = useState(false);
  /* Made on the first press, then kept, so closing it loses nothing. */
  const [made, setMade] = useState(false);
  const anchorRef = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  const press = (event) => {
    anchorRef.current = event.currentTarget;
    setMade(true);
    setOpen((now) => !now);
  };
  const ring = isDark ? "var(--pupu-background, #1c1c1e)" : "var(--pupu-background, #f5f5f7)";
  return (
    <div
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
      <div ref={part("glow")} data-testid="teams-guide-drawing" aria-hidden="true" style={{ position: "absolute", inset: 0 }}>
        <Glow color={solid("blue", isDark)} left="30%" top="50%" size={260} opacity={isDark ? 0.4 : 0.26} />
        <Glow color={solid("orange", isDark)} left="58%" top="56%" size={220} opacity={isDark ? 0.3 : 0.22} />
        <Glow color={solid("purple", isDark)} left="76%" top="42%" size={240} opacity={isDark ? 0.36 : 0.22} />
      </div>
      <div style={{ position: "relative" }}>
        <CopyInviteButton isDark={isDark} t={t} part={part} live={live} open={open} held={held} onHold={setHeld} onPress={press} />
        {made && <TeamsInvite open={open} anchor={anchorRef} apps={AGENT_APPS} onClose={close} />}
        {/* The drawn pointer makes way for the real one. */}
        <div
          ref={part("pointer")}
          data-testid="teams-guide-drawing"
          aria-hidden="true"
          style={{ position: "absolute", right: 8, bottom: -16, width: 17, height: 24, pointerEvents: "none" }}
        >
          <Pointer style={{ left: 0, top: 0, opacity: held || open ? 0 : 1, transition: "opacity 0.15s ease" }} />
        </div>
      </div>
      <div ref={part("chevron")} data-testid="teams-guide-drawing" aria-hidden="true" style={{ position: "relative", color: isDark ? "rgba(235,235,245,0.45)" : "rgba(60,60,67,0.4)" }}>
        <Glyph name="chevron" size={22} />
      </div>
      <div data-testid="teams-guide-drawing" aria-hidden="true" style={{ position: "relative", display: "flex", gap: 26 }}>
        {AGENT_APPS.map((app, n) => (
          <div key={app.name} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
            <div style={{ position: "relative" }}>
              <div ref={part(`icon${n}`)}>
                <AppIcon app={app.icon} size={68} isDark={isDark} />
              </div>
              {/* The invite, pasted in. */}
              <div
                ref={part(`badge${n}`)}
                style={{
                  position: "absolute",
                  right: -8,
                  top: -8,
                  width: 26,
                  height: 26,
                  borderRadius: PILL,
                  background: solid("orange", isDark),
                  boxShadow: `0 0 0 3px ${ring}`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Glyph name="invite" size={15} ink={solid("orange", isDark)} />
              </div>
            </div>
            <div ref={part(`label${n}`)} style={{ fontSize: 12.5, fontWeight: 600 }}>{app.name}</div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default function TeamsGuide({ parts, live = true }) {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const isDark = c.isDark;
  const rootRef = useRef(null);
  const root = useCallback(
    (node) => {
      rootRef.current = node;
      if (parts) parts.current.root = node;
    },
    [parts],
  );
  const [inARow, setInARow] = useState(true);
  const refs = useRef({});
  /* One stable callback per name, so a render never detaches a piece. */
  const part = useCallback(
    (name) =>
      (refs.current[name] ||= (node) => {
        if (parts) parts.current[name] = node;
      }),
    [parts],
  );

  useEffect(() => {
    const node = rootRef.current;
    if (!node || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(([entry]) => setInARow(entry.contentRect.width >= GUIDE_IN_A_ROW));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const secondary = isDark ? "rgba(235,235,245,0.6)" : "rgba(60,60,67,0.6)";

  return (
    <div
      ref={root}
      data-testid="teams-guide"
      style={{ width: "100%", maxWidth: 760, margin: "auto", fontFamily: c.font, color: c.text, textAlign: "center" }}
    >
      <div
        ref={part("headline")}
        style={{ display: "inline-block", ...HEADLINE_STYLE, ...headlineGradient(isDark), marginBottom: 8 }}
      >
        {t("teams.empty_title")}
      </div>
      <div ref={part("hint")} style={{ fontSize: 14, color: secondary }}>{t("teams.empty_hint")}</div>
      {/* The point of rooms: the agents people already use, brought in by
          pasting one invite. */}
      <div data-testid="teams-guide-hero" style={{ marginTop: 8 }}>
        <CopyPastePicture isDark={isDark} t={t} part={part} live={live} />
        <div ref={part("heroTitle")} style={{ position: "relative", fontSize: 21, fontWeight: 600, letterSpacing: -0.3, lineHeight: 1.3, marginBottom: 6 }}>
          {t("teams.guide.hero.title")}
        </div>
        <div ref={part("heroBody")} style={{ position: "relative", fontSize: 15, lineHeight: 1.5, color: secondary, maxWidth: 520, margin: "0 auto", textWrap: "balance" }}>
          {t("teams.guide.hero.body")}
        </div>
      </div>
      <ol
        style={{
          listStyle: "none",
          margin: "44px 0 0",
          padding: 0,
          display: "grid",
          gridTemplateColumns: inARow ? "repeat(3, minmax(0, 1fr))" : "minmax(0, 1fr)",
          gap: "22px 24px",
        }}
      >
        {TEAMS_GUIDE_STEPS.map((step, i) => {
          const key = step === KEY_STEP;
          return (
            <li key={step} data-testid="teams-guide-step" data-step={step} style={{ minWidth: 0 }}>
              <div ref={part(`step${i}`)} data-testid="teams-guide-words">
                <span
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: PILL,
                    background: key ? solid("blue", isDark) : isDark ? "rgba(255,255,255,0.1)" : "rgba(0,0,0,0.06)",
                    color: key ? "#fff" : secondary,
                    fontSize: 12,
                    fontWeight: 700,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    margin: "0 auto 10px",
                  }}
                >
                  {i + 1}
                </span>
                <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 3 }}>{t(`teams.guide.${step}.title`)}</div>
                <div style={{ fontSize: 12.5, lineHeight: 1.5, color: secondary, textWrap: "balance" }}>{t(`teams.guide.${step}.body`)}</div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

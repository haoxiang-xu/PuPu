import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import usePresentationPlatform from "../../BUILTIN_COMPONENTs/mini_react/use_presentation_platform";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { TITLE_BAR_COVER, TOP_BAR_HEIGHT } from "../../BUILTIN_COMPONENTs/electron/title_bar";
import { SHELL_INSET } from "../../CONTAINERs/config/shell_inset";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import { CONTROL_RADIUS } from "../agents/pages/recipes_page/detail_panel/panel_style";
import AppIcon, { CLAUDE_MARK, OPENAI_MARK } from "../app-icon/app_icon";
import { PILL, useRoomPalette } from "./room_atoms";
import { COPY_BUTTON_INK, Glyph, HEADLINE_STYLE, Pointer, headlineGradient, solid } from "./teams_guide";
import {
  AGENTS,
  BOX,
  BUBBLE,
  CAPTIONS,
  DISC,
  FIT,
  FONT,
  GLYPH,
  HOME,
  RADII,
  SKIP_MS,
  STAGE,
  STORY_END,
  STORY_OUT,
  WIN,
  drawSkip,
  drawStory,
  fitStage,
  hideGuide,
  measureGuide,
  releaseGuide,
} from "./teams_story_motion";

/* The Teams story (#484): with no room open, Teams first shows how an agent
   gets into a room, once per visit, and the last picture opens up into the
   guide underneath. You ask Claude Code something, its seat is empty, you
   copy its invite, paste it into Claude Code's own window, and it comes and
   answers; then Codex the same way.

   The elements are drawn here once; teams_story_motion.js moves them, frame
   by frame, without React. The whole story is hidden from assistive tech:
   the guide's words say the same and are there from the start. */

const colors = (c) =>
  c.isDark
    ? {
        "--story-win": "var(--pupu-surface, #2c2c2e)",
        "--story-ink": c.text,
        "--story-mute": "rgba(235,235,245,0.5)",
        "--story-dots": "rgba(235,235,245,0.18)",
        "--story-seat": "rgba(235,235,245,0.32)",
        "--story-you": "#17304e",
        "--story-you-ink": "#7dbbff",
        "--story-c0": "#f3905f",
        "--story-c1": "#93a2ff",
        "--story-t0": "#4c2e20",
        "--story-t1": "#2c3672",
        "--story-f0": "#4a2a1d",
        "--story-f1": "#232b63",
        "--story-w0": "#170f0c",
        "--story-w1": "#0b0e20",
      }
    : {
        "--story-win": "var(--pupu-surface, #ffffff)",
        "--story-ink": c.text,
        "--story-mute": "rgba(60,60,67,0.55)",
        "--story-dots": "rgba(60,60,67,0.16)",
        "--story-seat": "rgba(60,60,67,0.28)",
        "--story-you": "#dcebff",
        "--story-you-ink": "#0a6be0",
        "--story-c0": "#cc5325",
        "--story-c1": "#4458e6",
        "--story-t0": "#fbe9df",
        "--story-t1": "#e7ebff",
        "--story-f0": "#f2d5c3",
        "--story-f1": "#ced6ff",
        "--story-w0": "#241915",
        "--story-w1": "#141933",
      };

const AT = { position: "absolute", left: 0, top: 0 };
const LINE = { ...AT, whiteSpace: "pre", lineHeight: 1.2 };
const TWO = [0, 1];

/* The world only shows above the caption's line. */
const VIEW_MASK = "linear-gradient(#000 calc(100% - 22px), transparent)";
const VIEW = {
  position: "absolute",
  left: -1200,
  top: -2400,
  width: 3360,
  height: 2906,
  overflow: "hidden",
  WebkitMaskImage: VIEW_MASK,
  maskImage: VIEW_MASK,
};
const WORLD = { position: "absolute", left: 1200, top: 2400, width: STAGE.w, height: STAGE.h };

/* A line with an agent's name in it, the name in that agent's colour. */
const Named = ({ t, k, agent, at = "" }) => {
  const [before, after] = t(`teams.story.${k}`, { name: "\u0000" }).split("\u0000");
  return (
    <>
      {before}
      {after != null && <span style={{ color: `var(--story-c${agent})` }}>{`${at}${AGENTS[agent].name}`}</span>}
      {after}
    </>
  );
};

const TrafficDots = ({ color }) => (
  <div style={{ position: "absolute", left: 24, top: (WIN.bar - 12) / 2, display: "flex", gap: 8 }}>
    {[0, 1, 2].map((n) => (
      <span key={n} style={{ width: 12, height: 12, borderRadius: PILL, background: color }} />
    ))}
  </div>
);

const BAR = {
  position: "absolute",
  left: 0,
  right: 0,
  top: 0,
  height: WIN.bar,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 10,
  fontSize: 22,
  fontWeight: 600,
};

const DISC_STYLE = { ...AT, width: DISC, height: DISC, borderRadius: PILL };
const YOU_STYLE = {
  ...DISC_STYLE,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  color: "var(--story-you-ink)",
  fontSize: 28,
  fontWeight: 500,
};

export default function TeamsStory({ guide, onDone }) {
  const c = useRoomPalette();
  const { t, locale } = useTranslation();
  const isMac = usePresentationPlatform() === "darwin";
  const rootRef = useRef(null);
  const el = useRef({});
  const skipRef = useRef(null);
  /* Skip shows once the pointer moves, and goes when the ending starts. */
  const [awake, setAwake] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  const refs = useRef({});
  const r = (name) =>
    (refs.current[name] ||= (node) => {
      el.current[name] = node;
    });

  /* The widths the motion needs, in stage units, as laid out. */
  const layoutRef = useRef(null);
  const measure = useCallback(() => {
    const root = rootRef.current;
    const e = el.current;
    const fit = fitStage({ width: root.clientWidth, height: root.clientHeight, top: SHELL_INSET.top + TOP_BAR_HEIGHT, bottom: 16 });
    e.frame.style.transform = `translate(${fit.cx}px, ${fit.cy}px) scale(${fit.k}) translate(${-STAGE.w / 2}px, ${-STAGE.h / 2}px)`;
    const copyWord = e.copyWord.offsetWidth;
    const inviteWord = e.inviteWord.offsetWidth;
    const split = e.copyWord.dataset.split === "true";
    const gap = 11;
    const buttonInk = GLYPH + gap + copyWord + (split ? inviteWord : 0);
    const chipInk = GLYPH + gap + inviteWord;
    layoutRef.current = {
      el: e,
      guide: guide.current,
      fit,
      W: {
        gap,
        split,
        copyWord,
        buttonInk,
        chipInk,
        button: buttonInk + 50,
        chip: chipInk + 40,
        who: TWO.map((n) => e[`who${n}`].offsetWidth),
        answer: TWO.map((n) => e[`said${n}`].offsetWidth + 48),
        /* A translation may run long: shrink the line, never cut it. */
        ask: TWO.map((n) => Math.min(1, FIT.ask / (e[`ask${n}`].offsetWidth || 1))),
        /* The last line is set at the headline's own size on screen, so it
           only has to rise. */
        headline: e.headline.offsetWidth / fit.k,
        headlineH: e.headline.offsetHeight / fit.k,
        caption: CAPTIONS.map((_, n) => {
          const node = e[`caption${n}`];
          return { w: node.offsetWidth, h: node.offsetHeight, s: Math.min(1, FIT.caption / (node.offsetWidth || 1)) };
        }),
      },
    };
    layoutRef.current.to = measureGuide(guide.current, root, fit);
  }, [guide]);

  /* A new language or window size is a new layout, not a new story. */
  useLayoutEffect(() => {
    measure();
  }, [measure, locale, c.font]);

  useLayoutEffect(() => {
    const parts = guide.current;
    hideGuide(parts);
    measure();
    let time = 0;
    let last = 0;
    let skippedAt = null;
    let raf = 0;
    let finished = false;
    let left = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      releaseGuide(parts);
      doneRef.current?.();
    };
    const leave = () => {
      left = true;
      setLeaving(true);
    };
    const draw = () => {
      if (skippedAt == null) drawStory(layoutRef.current, time);
      else drawSkip(layoutRef.current, time - skippedAt);
    };
    const tick = (now) => {
      /* A hidden or stalled window picks up where it was. */
      time += last ? Math.min(now - last, 50) : 0;
      last = now;
      if (skippedAt == null ? time >= STORY_END : time - skippedAt >= SKIP_MS) {
        finish();
        return;
      }
      if (!left && time >= STORY_OUT) leave();
      draw();
      raf = requestAnimationFrame(tick);
    };
    skipRef.current = () => {
      if (left) return;
      skippedAt = time;
      leave();
    };
    draw();
    raf = requestAnimationFrame(tick);
    let observer = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        measure();
        draw();
      });
      observer.observe(rootRef.current);
      /* The guide settles its own columns after it is first laid out. */
      if (parts.root) observer.observe(parts.root);
    }
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      releaseGuide(parts);
    };
  }, [guide, measure]);

  /* The picture runs under the title bar: the bar's own fade steps aside. */
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty(TITLE_BAR_COVER, "0");
    return () => root.style.removeProperty(TITLE_BAR_COVER);
  }, []);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === "Escape") skipRef.current?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* "Copy invite" loses its verb when you pick it up, where the language
     lets it: the invite is the last word. Elsewhere the words change over. */
  const phrase = t("rooms.members.copy_invite");
  const word = t("teams.story.invite");
  const split = phrase.length > word.length && phrase.endsWith(word);

  return (
    <div
      ref={rootRef}
      data-testid="teams-story"
      onClick={() => skipRef.current?.()}
      onPointerMove={() => setAwake(true)}
      style={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        zIndex: Z.CONTENT_RAISED,
        cursor: "default",
        userSelect: "none",
        fontFamily: c.font,
        fontWeight: 500,
        color: c.text,
        "--story-blue": solid("blue", c.isDark),
        ...colors(c),
      }}
    >
      <div ref={r("scene")} aria-hidden="true" style={{ position: "absolute", inset: 0 }}>
        <div ref={r("field")} style={{ position: "absolute", inset: 0, opacity: 0 }} />
        <div ref={r("frame")} style={{ ...AT, width: STAGE.w, height: STAGE.h, transformOrigin: "0 0" }}>
          <div style={VIEW}>
            <div ref={r("world")} style={WORLD}>
              {/* the agent's own window */}
              <div
                ref={r("home")}
                style={{ ...AT, width: WIN.w, height: HOME.h, borderRadius: RADII.win, boxShadow: c.shadow, overflow: "hidden", color: "#fff" }}
              >
                <TrafficDots color="rgba(255,255,255,0.2)" />
                {TWO.map((n) => (
                  <div key={n} ref={r(`title${n}`)} style={BAR}>
                    <svg viewBox="0 0 24 24" width={23} height={23}>
                      <path d={n ? OPENAI_MARK : CLAUDE_MARK} fill={n ? "#ffffff" : "#e8784c"} fillRule="evenodd" />
                    </svg>
                    {AGENTS[n].name}
                  </div>
                ))}
              </div>
              <div
                ref={r("box")}
                style={{ ...AT, width: BOX.w, height: BOX.h, boxSizing: "border-box", border: "2px solid", borderRadius: RADII.box }}
              />
              <div ref={r("caret")} style={{ ...AT, width: 3, height: 34, borderRadius: PILL, background: "#fff" }} />
              {[isMac ? "⌘" : "Ctrl", "V"].map((label, n) => (
                <div
                  key={n}
                  ref={r(`cap${n}`)}
                  style={{
                    ...AT,
                    width: 46,
                    height: 46,
                    borderRadius: RADII.key,
                    color: "#fff",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: label.length > 1 ? 17 : 23,
                  }}
                >
                  {label}
                </div>
              ))}
              {/* your room */}
              <div
                ref={r("room")}
                style={{
                  ...AT,
                  width: WIN.w,
                  height: WIN.h,
                  borderRadius: RADII.win,
                  overflow: "hidden",
                  background: "var(--story-win)",
                  boxShadow: `0 0 0 1px ${c.border}, ${c.shadow}`,
                }}
              >
                {TWO.map((n) => (
                  <div key={n} ref={r(`wave${n}`)} style={{ ...DISC_STYLE, background: AGENTS[n].ball }} />
                ))}
                {TWO.map((n) => (
                  <div key={n}>
                    <div ref={r(`you${n}`)} style={{ ...YOU_STYLE, background: "var(--story-you)" }}>
                      {t("teams.story.you")}
                    </div>
                    <div
                      ref={r(`ask${n}`)}
                      style={{
                        ...LINE,
                        height: BUBBLE,
                        lineHeight: `${BUBBLE}px`,
                        padding: "0 24px",
                        borderRadius: RADII.bubble,
                        background: c.bubble,
                        fontSize: FONT.say,
                        transformOrigin: "0 50%",
                      }}
                    >
                      <Named t={t} k={n ? "ask_review" : "ask_fix"} agent={n} at="@" />
                    </div>
                    <svg ref={r(`seat${n}`)} viewBox="0 0 92 92" style={DISC_STYLE}>
                      <circle
                        cx="46"
                        cy="46"
                        r="44"
                        fill="none"
                        stroke="var(--story-seat)"
                        strokeWidth="3"
                        strokeLinecap="round"
                        strokeDasharray="8 9.28"
                      />
                    </svg>
                    <div ref={r(`who${n}`)} style={{ ...LINE, fontSize: FONT.who }}>
                      {AGENTS[n].name}
                    </div>
                    <div ref={r(`joined${n}`)} style={{ ...LINE, fontSize: FONT.who, color: "var(--story-mute)" }}>
                      {t("teams.story.joined")}
                    </div>
                    <div
                      ref={r(`answer${n}`)}
                      style={{ ...AT, overflow: "hidden", background: `var(--story-t${n})`, transformOrigin: "0 50%" }}
                    >
                      {[0, 1, 2].map((j) => (
                        <span
                          key={j}
                          ref={r(`dot${n}${j}`)}
                          style={{ ...AT, width: 9, height: 9, borderRadius: PILL, background: AGENTS[n].ball }}
                        />
                      ))}
                      <span ref={r(`said${n}`)} style={{ ...LINE, lineHeight: `${BUBBLE}px`, fontSize: FONT.say }}>
                        {t(`teams.story.${n ? "answer_review" : "answer_fix"}`)}
                      </span>
                    </div>
                  </div>
                ))}
                <div style={BAR}>
                  <TrafficDots color="var(--story-dots)" />
                  <svg viewBox="0 0 24 24" width={25} height={25}>
                    <path
                      d="M12 3C6.500 3 2 6.800 2 11.500c0 2.600 1.400 4.900 3.500 6.500l-.7 3.100c-.1.600.5 1 1 .8l3.700-1.900c.8.200 1.700.3 2.500.3 5.500 0 10-3.900 10-8.700S17.500 3 12 3z"
                      fill="var(--story-blue)"
                    />
                  </svg>
                  {t("teams.story.room")}
                </div>
              </div>
            </div>
          </div>
          {/* the captions; the last one is the guide's headline */}
          {CAPTIONS.map((line, n) => (
            <div key={line.key} ref={r(`caption${n}`)} style={{ ...LINE, fontSize: FONT.caption, fontWeight: 600 }}>
              <Named t={t} k={line.key} agent={line.agent} />
            </div>
          ))}
          <div ref={r("headline")} style={{ ...LINE, ...HEADLINE_STYLE, transformOrigin: "0 0" }}>
            <span style={headlineGradient(c.isDark)}>{t("teams.empty_title")}</span>
            <span ref={r("headlineInk")} style={{ ...AT, color: c.text }}>
              {t("teams.empty_title")}
            </span>
          </div>
          {/* what moves between the windows */}
          <div style={VIEW}>
            <div ref={r("actors")} style={WORLD}>
              <div ref={r("chip")} style={{ ...AT, overflow: "hidden", background: "var(--story-blue)", color: "#fff", fontSize: FONT.say }}>
                <div ref={r("glyph")} style={AT}>
                  <Glyph name="invite" size={GLYPH} ink={solid("blue", c.isDark)} />
                </div>
                <span ref={r("copyWord")} data-split={split} style={LINE}>
                  {split ? phrase.slice(0, -word.length) : phrase}
                </span>
                <span ref={r("inviteWord")} style={LINE}>
                  {word}
                </span>
              </div>
              {TWO.map((n) => (
                <div key={n} ref={r(`ball${n}`)} style={{ ...DISC_STYLE, overflow: "hidden", background: AGENTS[n].ball }}>
                  {TWO.map((j) => (
                    <span
                      key={j}
                      ref={r(`eye${n}${j}`)}
                      style={{
                        position: "absolute",
                        left: "50%",
                        top: "50%",
                        width: 10,
                        height: 26,
                        margin: "-13px -5px",
                        borderRadius: PILL,
                        background: "#fff",
                      }}
                    />
                  ))}
                </div>
              ))}
            </div>
          </div>
          {/* the ending: what they turn into */}
          <div ref={r("key")} style={{ ...AT, overflow: "hidden", visibility: "hidden" }}>
            <div ref={r("keyYou")} style={YOU_STYLE}>
              {t("teams.story.you")}
            </div>
            <div ref={r("keyCopy")} style={{ ...AT, transformOrigin: "0 0", ...COPY_BUTTON_INK }}>
              <Glyph name="invite" size={19} ink={solid("blue", c.isDark)} />
              {phrase}
            </div>
          </div>
          {TWO.map((n) => (
            <div key={n} ref={r(`tile${n}`)} style={{ ...AT, transformOrigin: "0 0", visibility: "hidden" }}>
              <AppIcon app={AGENTS[n].icon} size={68} isDark={c.isDark} />
            </div>
          ))}
          <div ref={r("hand")} style={{ ...AT, width: 0, height: 0 }}>
            <Pointer style={{ left: -3, top: -2, width: 38, height: 54 }} />
          </div>
        </div>
      </div>
      <button
        type="button"
        data-testid="teams-story-skip"
        onFocus={() => setAwake(true)}
        style={{
          position: "absolute",
          right: 20,
          bottom: 18,
          border: "none",
          borderRadius: CONTROL_RADIUS,
          padding: "7px 14px",
          background: c.isDark ? "rgba(255,255,255,0.1)" : "rgba(0,0,0,0.06)",
          color: c.text,
          font: "inherit",
          fontSize: 12.5,
          cursor: "pointer",
          opacity: awake && !leaving ? 0.8 : 0,
          transition: "opacity 200ms ease",
        }}
      >
        {t("teams.story.skip")}
      </button>
    </div>
  );
}

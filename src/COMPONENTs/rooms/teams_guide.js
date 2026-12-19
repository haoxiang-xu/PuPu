import { useEffect, useId, useState } from "react";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { CONTROL_RADIUS, REGION_RADIUS } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { useRoomPalette } from "./room_atoms";

/* Teams with no room open (#484): a short picture guide, four steps from
   nothing to an agent answering in a room. Each step is a line drawing in
   the text's own ink, with the one control it is about marked in the
   room's accent. The lines draw themselves in once, step after step; with
   reduced motion they are simply there. Corners come from the shared tiers
   only: a step is a region, its number a tag. */

export const TEAMS_GUIDE_STEPS = ["room", "agent", "invite", "mention"];

/* Shapes as path data, so every line can draw itself in the same way. */
const circle = (cx, cy, r) =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
const box = (x1, y1, x2, y2, r) =>
  `M${x1 + r} ${y1}H${x2 - r}Q${x2} ${y1} ${x2} ${y1 + r}V${y2 - r}Q${x2} ${y2} ${x2 - r} ${y2}` +
  `H${x1 + r}Q${x1} ${y2} ${x1} ${y2 - r}V${y1 + r}Q${x1} ${y1} ${x1 + r} ${y1}Z`;
const plus = (cx, cy, s) => `M${cx - s} ${cy}H${cx + s}M${cx} ${cy - s}V${cy + s}`;
const CURSOR = "M70 30L71.5 46L75.5 42.5L79.5 50.5L82.5 49L78.5 41L84 40Z";

/* One stroke. `shown` runs the draw-in; `order` staggers it inside a step. */
const Ink = ({ d, shown, motion, delay, accent, fill = "none", width = 1.6 }) => (
  <path
    d={d}
    pathLength={1}
    fill={fill}
    stroke={accent ? "var(--guide-accent)" : "currentColor"}
    strokeWidth={width}
    strokeLinecap="round"
    strokeLinejoin="round"
    style={
      motion
        ? {
            strokeDasharray: 1,
            strokeDashoffset: shown ? 0 : 1,
            fillOpacity: shown ? 1 : 0,
            transition: `stroke-dashoffset 620ms cubic-bezier(0.4, 0, 0.2, 1) ${delay}ms, fill-opacity 240ms ease ${delay + 420}ms`,
          }
        : undefined
    }
  />
);

/* A soft accent patch under the control a step is about. */
const Mark = ({ d, shown, motion, delay }) => (
  <path
    d={d}
    fill="var(--guide-mark)"
    stroke="none"
    style={motion ? { opacity: shown ? 1 : 0, transition: `opacity 360ms ease ${delay}ms` } : undefined}
  />
);

/* Each step's drawing, in a 160 × 100 box: marks first, then the lines in
   the order a hand would draw them. `paper` is an opaque fill for a shape
   that lies on top of another. */
const DRAWINGS = {
  /* The side menu, its Rooms heading and the + beside it, under the pointer. */
  room: (paper) => ({
    marks: [circle(66, 26, 8)],
    lines: [
      { d: box(20, 12, 76, 88, 7) },
      { d: "M28 26H50" },
      { d: plus(66, 26, 3.6), accent: true, width: 1.8 },
      { d: `${circle(31, 42, 2.2)}M37 42H62` },
      { d: `${circle(31, 54, 2.2)}M37 54H56` },
      { d: `${circle(31, 66, 2.2)}M37 66H60` },
      { d: CURSOR, fill: paper },
      { d: `${box(96, 30, 144, 70, 7)}M106 44H130M106 54H122`, faint: true },
    ],
  }),
  /* A room: the + at its top opens the members card, whose button copies
     the invite. The agent waits, dashed, to join. */
  agent: (paper) => ({
    marks: [circle(28, 21, 7.5), box(30, 61, 92, 73, CONTROL_RADIUS / 2)],
    lines: [
      { d: box(14, 10, 146, 90, 7) },
      { d: "M14 32H146" },
      { d: plus(28, 21, 3.4), accent: true, width: 1.8 },
      { d: box(24, 38, 98, 80, 6), fill: paper },
      { d: "M31 47H72M31 54H58" },
      { d: `${box(35, 64, 41, 70, 1.5)}M38 64V62.5Q38 61.5 39 61.5H43Q44 61.5 44 62.5V66.5Q44 67.5 43 67.5H41.5`, accent: true, width: 1.4 },
      { d: "M50 67H84", accent: true },
      { d: `${box(112, 46, 136, 70, 6)}`, faint: true },
      { d: `${circle(120, 56, 0.9)}${circle(128, 56, 0.9)}M119.5 62Q124 65 128.5 62`, faint: true },
    ],
  }),
  /* The invite, a note, goes over to an agent's terminal on this computer. */
  invite: (paper) => ({
    marks: ["M14 30L46 30L54 38L54 74L14 74Z"],
    lines: [
      { d: "M14 30L46 30L54 38L54 74L14 74Z", accent: true },
      { d: "M46 30V38H54", accent: true },
      { d: "M21 45H44M21 53H40M21 61H46", accent: true, width: 1.4 },
      { d: "M58 46Q68 30 80 42", width: 1.5 },
      { d: "M74.5 41.5L80 42L80.5 36.5", width: 1.5 },
      { d: box(86, 20, 148, 84, 7), fill: paper },
      { d: `M86 31H148${circle(93, 25.5, 1.1)}${circle(99, 25.5, 1.1)}` },
      { d: "M94 42L100 46.5L94 51M104 51H112" },
      { d: "M94 62H136M94 71H124", accent: true, width: 1.4 },
    ],
  }),
  /* Your message @-ing the agent, and its answer in the room. */
  mention: () => ({
    marks: [box(64, 14, 146, 40, 10)],
    lines: [
      { d: box(64, 14, 146, 40, 10), accent: true },
      { d: "M86 27H134", accent: true },
      { d: box(14, 50, 34, 70, 6) },
      { d: `${circle(20.5, 58, 0.9)}${circle(27.5, 58, 0.9)}M20 63Q24 66.5 28 63` },
      { d: box(40, 48, 124, 84, 10) },
      { d: "M49 60H113M49 71H96" },
    ],
    at: { x: 72, y: 32 },
  }),
};

/* Below this width the steps go two by two. */
const GUIDE_FOUR_UP = 756;
const STEP_GAP = 160;
const LINE_GAP = 70;

const Drawing = ({ step, index, shown, motion, paper }) => {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const { marks, lines, at } = DRAWINGS[step](paper);
  const start = index * STEP_GAP * 2;
  return (
    <svg
      data-testid="teams-guide-drawing"
      viewBox="0 0 160 100"
      aria-hidden="true"
      style={{ display: "block", width: "100%", height: "auto", overflow: "visible" }}
    >
      {/* A slight wobble, so the lines read as drawn by hand. */}
      <filter id={`${id}-hand`} x="-5%" y="-5%" width="110%" height="110%">
        <feTurbulence type="fractalNoise" baseFrequency="0.03" numOctaves="1" seed={index + 3} />
        <feDisplacementMap in="SourceGraphic" scale="1.8" />
      </filter>
      <g filter={`url(#${id}-hand)`}>
        {marks.map((d, i) => (
          <Mark key={`m${i}`} d={d} shown={shown} motion={motion} delay={start} />
        ))}
        {lines.map((line, i) => (
          <g key={`l${i}`} opacity={line.faint ? 0.45 : 1}>
            <Ink
              d={line.d}
              accent={line.accent}
              fill={line.fill}
              width={line.width}
              shown={shown}
              motion={motion}
              delay={start + i * LINE_GAP}
            />
          </g>
        ))}
        {at && (
          <text
            x={at.x}
            y={at.y}
            fontSize="15"
            fontWeight="500"
            fill="var(--guide-accent)"
            style={
              motion
                ? { opacity: shown ? 1 : 0, transition: `opacity 300ms ease ${start + lines.length * LINE_GAP}ms` }
                : undefined
            }
          >
            @
          </text>
        )}
      </g>
    </svg>
  );
};

export default function TeamsGuide() {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const reduced = useReducedMotion();
  const motion = !reduced;
  const [shown, setShown] = useState(!motion);
  /* Draw in on the frame after the first paint, so the start state shows. */
  useEffect(() => {
    if (!motion) return undefined;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setShown(true));
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [motion]);

  return (
    <div
      data-testid="teams-guide"
      style={{
        width: "100%",
        maxWidth: 880,
        margin: "auto",
        textAlign: "center",
        fontFamily: c.font,
        color: c.text,
        "--guide-accent": c.accent,
        "--guide-mark": c.mention,
      }}
    >
      <div style={{ fontSize: 16, marginBottom: 6 }}>{t("teams.empty_title")}</div>
      <div style={{ fontSize: 12.5, color: c.muted, marginBottom: 24 }}>{t("teams.empty_hint")}</div>
      <ol
        style={{
          listStyle: "none",
          margin: 0,
          padding: 0,
          display: "grid",
          /* Four in a row, or two by two when that does not fit: never
             three and one. */
          gridTemplateColumns: `repeat(auto-fill, minmax(clamp(calc(25% - 9px), calc((${GUIDE_FOUR_UP}px - 100%) * 999), calc(50% - 6px)), 1fr))`,
          gap: 12,
          textAlign: "left",
        }}
      >
        {TEAMS_GUIDE_STEPS.map((step, i) => (
          <li
            key={step}
            data-testid="teams-guide-step"
            data-step={step}
            style={{
              display: "flex",
              flexDirection: "column",
              padding: "14px 14px 16px",
              borderRadius: REGION_RADIUS,
              background: c.region,
              border: `1px solid ${c.border}`,
            }}
          >
            <div style={{ color: c.text, opacity: 0.78, padding: "4px 6px 14px" }}>
              <Drawing step={step} index={i} shown={shown} motion={motion} paper={c.card} />
            </div>
            <div data-testid="teams-guide-words">
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                <span
                  style={{
                    minWidth: 18,
                    height: 18,
                    borderRadius: CONTROL_RADIUS,
                    background: c.mention,
                    color: c.accent,
                    fontSize: 11,
                    fontWeight: 500,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  {i + 1}
                </span>
                <span style={{ fontSize: 13.5, fontWeight: 500 }}>{t(`teams.guide.${step}.title`)}</span>
              </div>
              <div style={{ fontSize: 12, lineHeight: 1.55, color: c.muted }}>{t(`teams.guide.${step}.body`)}</div>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

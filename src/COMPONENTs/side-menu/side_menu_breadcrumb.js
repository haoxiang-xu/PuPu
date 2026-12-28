import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import BreadcrumbAncestors from "./breadcrumb_ancestors";
import { ConfigContext } from "../../CONTAINERs/config/context";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import AgentAvatar from "../agents/agent_avatar";
import Tooltip from "../../BUILTIN_COMPONENTs/tooltip/tooltip";

/* Each crumb is an arrow-shaped block: square on its left when it opens the
   trail, notched when a crumb comes before it; pointed on its right when a
   crumb follows, square when it ends the trail. Neighbours nest, the point
   of one in the notch of the next. */
const HEIGHT = 26;
/* The angle at the tip of a point (and at the bottom of a notch): a little
   blunter than a right angle. */
const TIP_ANGLE = 110;
/* How far a point sticks out / a notch cuts in for that angle. */
const depthFor = (height) => height / 2 / Math.tan(((TIP_ANGLE / 2) * Math.PI) / 180);
const DEPTH = depthFor(HEIGHT);
const GAP = 3; // between a point and the notch it sits in
const ICON = 16;
/* A crumb that carries its name:
   the gap between its icon and the name, and how wide the name may grow
   before it ends in an ellipsis. */
const LABEL_GAP = 5;
const LABEL_MAX = 140;
const HOVER_ONLY = ["hover"];
/* Button's own pressed inset. */
const PRESSED_INSET = 2;
const OVERFLOW = "__breadcrumb-ancestors";
const LABEL_STYLE = {
  whiteSpace: "nowrap",
  fontFamily: "inherit",
  fontSize: 12.5,
  fontWeight: 500,
};

/* Corner radii, per kind of corner, so they read alike: a square corner, the
   sharp corners on either side of a notch, and the blunt ones (the tip of a
   point, the bottom of a notch). A single round-joined stroke made the sharp
   ones look heavy and the blunt ones look square. */
/* The notch's inner corner is cut into the block, so the same radius reads
   smaller there than on a corner that sticks out: it gets more. */
const RADIUS = { square: 4, sharp: 1.5, blunt: 6, notch: 6 };

/* A polygon with each vertex filleted: cut back along both edges by the
   tangent length for its radius, and joined with a curve through the
   vertex. */
const roundedPolygon = (points) => {
  const n = points.length;
  const parts = [];
  for (let i = 0; i < n; i += 1) {
    const [x, y, radius] = points[i];
    const [px, py] = points[(i - 1 + n) % n];
    const [nx, ny] = points[(i + 1) % n];
    const ax = px - x;
    const ay = py - y;
    const bx = nx - x;
    const by = ny - y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    const angle = Math.acos(
      Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb))),
    );
    const cut = Math.min(radius / Math.tan(angle / 2), la / 2, lb / 2);
    const fmt = (v) => Math.round(v * 100) / 100;
    const sx = fmt(x + (ax / la) * cut);
    const sy = fmt(y + (ay / la) * cut);
    const ex = fmt(x + (bx / lb) * cut);
    const ey = fmt(y + (by / lb) * cut);
    parts.push(`${i === 0 ? "M" : "L"}${sx} ${sy}`, `Q${fmt(x)} ${fmt(y)} ${ex} ${ey}`);
  }
  return `${parts.join(" ")} Z`;
};

/* `point` is true/false, or how far grown in, 0 to 1, while a square end
   turns into a point or back: the tip comes out from the middle of the
   flat edge. */
export const crumbPath = (width, { notch, point, height = HEIGHT }) => {
  const mid = height / 2;
  const depth = depthFor(height);
  const amount = point === true ? 1 : Math.max(0, Math.min(1, Number(point) || 0));
  const shoulder = width - depth * amount;
  const leftCorner = notch ? RADIUS.sharp : RADIUS.square;
  const rightCorner = RADIUS.square;
  const points = [
    [0, 0, leftCorner],
    [shoulder, 0, rightCorner],
    ...(amount > 0 ? [[width, mid, RADIUS.blunt]] : []),
    [shoulder, height, rightCorner],
    [0, height, leftCorner],
    ...(notch ? [[depth, mid, RADIUS.notch]] : []),
  ];
  return roundedPolygon(points);
};

/**
 * The arrow-shaped hover block, behaving like a plain Button's: nothing at
 * rest, grows in from the centre on hover, tightens and darkens while
 * pressed. Same colours and timing as Button, from the theme.
 */
export function ArrowHoverShape({ width, height, notch, point, hovered, pressed, isDark, testId }) {
  const { theme } = useContext(ConfigContext) || {};
  const bg = theme?.button?.background || {};
  const hoverColor = bg.hoverBackgroundColor || (isDark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)");
  const activeColor = bg.activeBackgroundColor || (isDark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.10)");
  const shown = hovered || pressed;
  if (!(width > 0 && height > 0)) return null;
  return (
    <svg
      aria-hidden="true"
      data-testid={testId}
      data-shown={shown ? "true" : "false"}
      width={width}
      height={height}
      style={{
        position: "absolute",
        inset: 0,
        transformOrigin: "center",
        /* Pressed, it pulls in 2px on every side, as a Button's block
           does: a fixed inset, not a ratio, so a wide entry tightens as
           visibly as a small crumb. */
        transform: pressed
          ? `scale(${1 - (2 * PRESSED_INSET) / width}, ${1 - (2 * PRESSED_INSET) / height})`
          : shown
            ? "scale(1)"
            : "scale(0.5, 0)",
        opacity: shown ? 1 : 0,
        transition: shown
          ? "transform 0.25s cubic-bezier(0.2, 0.9, 0.3, 1.0), opacity 0.18s ease"
          : "transform 0.2s cubic-bezier(0.4, 0, 1, 1), opacity 0.15s ease",
        pointerEvents: "none",
      }}
    >
      <path
        d={crumbPath(width, { notch, point, height })}
        fill={pressed ? activeColor : hoverColor}
        style={{ transition: "fill 0.15s ease" }}
      />
    </svg>
  );
}

/* A crumb that joins the trail slides in from the right while it fades in,
   and snaps onto the one before it like a magnet: the curve overshoots a
   touch and settles. One that leaves goes back the way it came. */
const ENTER_FROM = 18;
export const CRUMB_MOTION = Object.freeze({
  enter:
    "transform 0.42s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.22s ease-out",
  exit: "transform 0.18s cubic-bezier(0.4, 0, 1, 1), opacity 0.16s ease-in",
  exitMs: 180,
});

const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const NOTHING_ENTERING = new Set();

/* What is drawn: the trail as it is, plus any crumb still on its way out,
   kept in the place it left.

   Worked out while rendering, not in an effect after it (#620): an effect
   only runs once the commit has already taken the leaving crumb's node out
   of the page, so the copy it put back was a new node, drawn straight away
   at its end state. Its slide never played (it blinked out), and it still
   held its place for the length of the slide, so a crumb that came in where
   it had been landed a whole crumb too far right and then jumped back.
   Decided here, the leaving crumb keeps its node and slides out from where
   it is, and an entering one is first painted where its slide starts.

   `whereIs(key)` reads where a crumb's slot sits right now, so a leaving one
   can be lifted out of the row in that very spot: the trail closes up under
   it at once, and whatever takes its place lands where it should. */
const useTrailPresence = (crumbs, whereIs) => {
  /* Keyed on the trail itself, not on the array: a parent may hand over a
     fresh array with the same crumbs on every render. */
  const trail = crumbs.map((crumb) => crumb.key).join("/");
  /* What is there on first paint is simply there. */
  const [state, setState] = useState(() => ({
    trail,
    leaving: [],
    entering: NOTHING_ENTERING,
  }));
  /* The crumbs as last put on screen: a leaving copy keeps the name and icon
     it had, even if they changed since the trail last did. */
  const shown = useRef(crumbs);
  useLayoutEffect(() => {
    shown.current = crumbs;
  });

  let { leaving, entering } = state;
  if (state.trail !== trail) {
    const before = shown.current;
    const keys = new Set(crumbs.map((crumb) => crumb.key));
    const oldKeys = new Set(before.map((crumb) => crumb.key));
    leaving = [];
    entering = NOTHING_ENTERING;
    if (!prefersReducedMotion()) {
      const gone = before
        .map((crumb, index) => ({
          crumb,
          index,
          left: whereIs(crumb.key),
          /* It goes with the shape it had. */
          point: index < before.length - 1,
        }))
        .filter(({ crumb }) => !keys.has(crumb.key));
      /* A crumb that comes back while still leaving just comes back. */
      leaving = [
        ...state.leaving.filter((item) => !keys.has(item.crumb.key)),
        ...gone.filter(({ crumb }) => !state.leaving.some((item) => item.crumb.key === crumb.key)),
      ];
      const added = crumbs.filter((crumb) => !oldKeys.has(crumb.key)).map((crumb) => crumb.key);
      if (added.length) entering = new Set(added);
    }
    /* React's own way to follow a prop: the render is redone with this
       before anything is committed. */
    setState({ trail, leaving, entering });
  }

  /* Entering crumbs are drawn once where they start, then let go. */
  useEffect(() => {
    if (!entering.size) return undefined;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() =>
        setState((prev) =>
          prev.entering === entering ? { ...prev, entering: NOTHING_ENTERING } : prev,
        ),
      );
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [entering]);

  useEffect(() => {
    if (!leaving.length) return undefined;
    const timer = setTimeout(
      () => setState((prev) => (prev.leaving === leaving ? { ...prev, leaving: [] } : prev)),
      CRUMB_MOTION.exitMs,
    );
    return () => clearTimeout(timer);
  }, [leaving]);

  const drawn = crumbs.map((crumb) => ({
    crumb,
    phase: entering.has(crumb.key) ? "enter" : "idle",
  }));
  /* A crumb whose key is in the trail again is simply there: drawing its
     leaving copy too would give two children one key, and React then keeps
     orphaned copies on screen that nothing removes (an invisible run of
     crumbs pushing the trail to the right). */
  const present = new Set(crumbs.map((crumb) => crumb.key));
  leaving
    .filter(({ crumb }) => !present.has(crumb.key))
    .sort((a, b) => a.index - b.index)
    .forEach(({ crumb, index, left, point }) => {
      drawn.splice(Math.min(index, drawn.length), 0, { crumb, phase: "exit", left, point });
    });
  return drawn;
};

/* Measure unabridged names independently of the visible buttons. Measuring
   only what's still visible makes a collapsed trail unable to expand. */
function useTrailSize(navRef, rulerRef, crumbs) {
  const labels = JSON.stringify(crumbs.map((crumb) => crumb.label));
  const [widths, setWidths] = useState([]);
  const [available, setAvailable] = useState(0);
  useLayoutEffect(() => {
    const nav = navRef.current;
    const ruler = rulerRef.current;
    const names = JSON.parse(labels);
    const measureLabels = () => {
      const widths = names.map((name) => {
        ruler.textContent = name;
        return Math.min(LABEL_MAX, Math.ceil(ruler.getBoundingClientRect().width));
      });
      ruler.textContent = "";
      setWidths(widths);
    };
    const resize = () => setAvailable(Math.floor(nav.getBoundingClientRect().width));
    resize();
    measureLabels();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;
    observer?.observe(nav);
    document.fonts?.addEventListener?.("loadingdone", measureLabels);
    return () => {
      observer?.disconnect();
      document.fonts?.removeEventListener?.("loadingdone", measureLabels);
    };
  }, [labels, navRef, rulerRef]);
  return { available, widths };
}

/* Each additional segment adds one point, one notch, and one negative
   margin. Fit the settled geometry, independent of any in-flight points. */
function fitTrail(crumbs, { available, widths }) {
  const trail = crumbs.map((crumb, i) => ({
    ...crumb,
    showLabel: Boolean(crumb.label) && (crumb.key !== "home" || crumbs.length === 1),
    labelWidth: widths[i] || 0,
  }));
  if (!available || trail.length < 2) return trail;
  const current = trail[trail.length - 1];
  const app = trail[1];
  const hidden = [];
  const more = { key: OVERFLOW, ancestors: hidden };
  const overflow = () => ICON + 12 + (trail.length - 1) * (ICON + DEPTH + GAP + 8)
    + trail.reduce((sum, item) => sum + (item.showLabel ? LABEL_GAP + item.labelWidth : 0), 0)
    - available;

  // Keep the nearest parent visible until even a compact app icon won't fit.
  const foldNext = () => {
    if (!hidden.length) trail.splice(2, 0, more);
    hidden.push(...trail.splice(3, 1));
  };
  while (trail.length > (hidden.length ? 5 : 4) && overflow() > 0) foldNext();
  if (overflow() > 0 && app !== current) app.showLabel = false;
  if (overflow() > 0 && trail.length > 3) foldNext();
  if (overflow() > 0 && hidden.length) hidden.unshift(...trail.splice(1, 1));
  if (overflow() > 0) {
    current.labelLimit = Math.max(0, current.labelWidth - Math.ceil(overflow()));
    current.labelWidth = current.labelLimit;
    current.showLabel = current.labelLimit >= 12;
  }
  more.label = hidden.map((crumb) => crumb.label).join(" › ");
  return trail;
}

export default function SideMenuBreadcrumb({ crumbs, isDark }) {
  /* Each slot's node, by crumb key, to know where a leaving one sat. */
  const slots = useRef(new Map());
  const whereIs = (key) => {
    const node = slots.current.get(key);
    return node ? node.offsetLeft : 0;
  };
  const navRef = useRef(null);
  const rulerRef = useRef(null);
  const size = useTrailSize(navRef, rulerRef, crumbs);
  const visible = fitTrail(crumbs, size);
  const lastKey = visible[visible.length - 1]?.key;
  const drawn = useTrailPresence(visible, whereIs).filter(({ crumb, phase }) =>
    phase !== "exit" || (crumb.key !== OVERFLOW && !crumbs.some((c) => c.key === crumb.key)),
  );
  return (
    <nav
      ref={navRef}
      data-testid="side-menu-breadcrumb"
      aria-label="Breadcrumb"
      style={{
        display: "flex",
        alignItems: "center",
        height: HEIGHT,
        flexShrink: 0,
        minWidth: 0,
        width: "100%",
        overflow: "hidden",
        /* What a leaving crumb is lifted out against. */
        position: "relative",
      }}
    >
      <span
        ref={rulerRef}
        aria-hidden="true"
        data-crumb-ruler=""
        style={{ ...LABEL_STYLE, position: "absolute", visibility: "hidden", width: "max-content" }}
      />
      {drawn.map(({ crumb, phase, left, point: hadPoint }, index) => {
        const away = phase !== "idle";
        const leavingNow = phase === "exit";
        return (
          <div
            /* The same key as it had in the trail, so a crumb that leaves
               keeps its node and slides out from where it is (#620). It
               never shares the key with a crumb in the trail: one that came
               back is not drawn as leaving. */
            key={crumb.key}
            ref={(node) => {
              slots.current.set(crumb.key, node);
              return () => {
                if (slots.current.get(crumb.key) === node) slots.current.delete(crumb.key);
              };
            }}
            data-testid={`side-menu-crumb-${crumb.key}-slot`}
            data-phase={phase}
            aria-hidden={leavingNow ? true : undefined}
            style={{
              display: "flex",
              flexShrink: 0,
              marginLeft: !leavingNow && index > 0 ? GAP - DEPTH : 0,
              /* Later crumbs sit under earlier ones, so one sliding in
                 tucks its notch under the point it snaps onto. A leaving
                 one is lifted out of the row where it sat: the trail closes
                 up under it at once, and a crumb taking its place lands
                 there rather than a crumb further on. */
              ...(leavingNow
                ? { position: "absolute", top: 0, left: left || 0 }
                : { position: "relative" }),
              zIndex: drawn.length - index,
              transform: away ? `translateX(${ENTER_FROM}px)` : "translateX(0)",
              opacity: away ? 0 : 1,
              transition:
                phase === "enter" ? "none" : leavingNow ? CRUMB_MOTION.exit : CRUMB_MOTION.enter,
              pointerEvents: leavingNow ? "none" : "auto",
            }}
          >
            <Tooltip
              label={crumb.label}
              tooltip_component={
                crumb.hint ? (
                  <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span>{crumb.label}</span>
                    <span style={{ opacity: 0.6 }}>{crumb.hint}</span>
                  </span>
                ) : undefined
              }
              position="bottom"
              trigger={HOVER_ONLY}
              /* Gone as the pointer leaves: no grace period to cross into it. */
              close_delay={0}
              /* The whole crumb answers the pointer; the bubble centres on
                 the icon. */
              anchor_selector="[data-crumb-icon]"
              style={{ whiteSpace: "nowrap" }}
            >
              <Crumb
                key={crumb.ancestors ? JSON.stringify([size.available, crumb.label, lastKey]) : crumb.key}
                crumb={crumb}
                notch={index > 0}
                /* Whether a crumb follows in the trail as it now is, so the
                   one before a leaving crumb squares off as it goes. */
                point={leavingNow ? Boolean(hadPoint) : crumb.key !== lastKey}
                current={leavingNow || crumb.key === lastKey}
                isDark={isDark}
              />
            </Tooltip>
          </div>
        );
      })}
    </nav>
  );
}

/* A square end turning into a point (a crumb joined after it) or back (the
   one after it left): the tip grows out of the flat edge, in step with the
   crumb sliding in or out. */
export const POINT_MORPH_MS = 260;
const usePointAmount = (point) => {
  const target = point ? 1 : 0;
  const [amount, setAmount] = useState(target);
  const current = useRef(target);
  useEffect(() => {
    const from = current.current;
    if (from === target) return undefined;
    if (prefersReducedMotion()) {
      current.current = target;
      setAmount(target);
      return undefined;
    }
    let frame = 0;
    let start = null;
    const step = (now) => {
      if (start === null) start = now;
      const k = Math.min(1, (now - start) / POINT_MORPH_MS);
      const eased = 1 - (1 - k) ** 3;
      const value = from + (target - from) * eased;
      current.current = value;
      setAmount(value);
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return amount;
};

function Crumb({ crumb, notch, point: pointed, current, isDark }) {
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const point = usePointAmount(pointed);
  const [menu, setMenu] = useState(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const more = !!crumb.ancestors;
  const interactive = !current && (more || typeof crumb.onClick === "function");
  const fg = current || hovered
    ? `var(--pupu-text, ${isDark ? "#F4F4F6" : "#12131A"})`
    : `var(--pupu-text-muted, ${isDark ? "#ABABB3" : "#525564"})`;
  const { showLabel, labelWidth } = crumb;
  const sidebar = `var(--pupu-sidebar, ${isDark ? "#050505" : "#E5E6EA"})`;
  const mix = (amount) => `color-mix(in srgb, var(--pupu-text, ${isDark ? "white" : "black"}) ${amount}%, ${sidebar})`;
  const rest = current
    ? `var(--pupu-crumb-current, ${isDark ? mix(21) : "var(--pupu-surface, white)"})`
    : `var(--pupu-crumb, ${mix(isDark ? 12 : 8)})`;
  const padLeft = notch ? DEPTH + 4 : 6;
  const padRight = 6 + (DEPTH - 2) * point;
  const content = showLabel ? ICON + LABEL_GAP + labelWidth : ICON;
  const width = padLeft + content + padRight;
  const button = (
    <button
      type="button"
      data-testid={`side-menu-crumb-${crumb.key}`}
      data-notch={notch ? "true" : "false"}
      data-point={pointed ? "true" : "false"}
      aria-label={crumb.ariaLabel || crumb.label}
      aria-current={current ? "page" : undefined}
      /* Not `disabled`: a disabled button swallows the hover that shows its
         tooltip. */
      aria-disabled={interactive ? undefined : true}
      tabIndex={interactive ? undefined : -1}
      aria-haspopup={more ? "menu" : undefined}
      aria-expanded={more ? !!menu : undefined}
      onClick={more
        ? (event) => setMenu(menu ? null : { anchor: event.currentTarget })
        : interactive ? crumb.onClick : undefined}
      onKeyDown={more ? (event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        setMenu({ anchor: event.currentTarget, startAtEnd: event.key === "ArrowUp" });
      } : undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false);
        setPressed(false);
      }}
      onMouseDown={() => setPressed(true)}
      onMouseUp={() => setPressed(false)}
      style={{
        position: "relative",
        display: "flex",
        alignItems: "center",
        flexShrink: 0,
        width,
        height: HEIGHT,
        padding: `0 ${padRight}px 0 ${padLeft}px`,
        border: "none",
        background: "transparent",
        color: fg,
        fontFamily: "inherit",
        outlineOffset: -2,
        cursor: interactive ? "pointer" : "default",
        WebkitAppRegion: "no-drag",
      }}
    >
      <svg
        aria-hidden="true"
        data-testid={`side-menu-crumb-${crumb.key}-rest`}
        width={width}
        height={HEIGHT}
        style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
      >
        <path
          d={crumbPath(width, { notch, point })}
          fill={interactive && (hovered || menu) ? `var(--pupu-crumb-hover, ${mix(17)})` : rest}
        />
      </svg>
      {/* On top, like any button: only one that leads somewhere, and only
          under the pointer. Where you are never reacts. */}
      {interactive && (
        <ArrowHoverShape
          width={width}
          height={HEIGHT}
          notch={notch}
          point={point}
          hovered={hovered}
          pressed={pressed}
          isDark={isDark}
          testId={`side-menu-crumb-${crumb.key}-shape`}
        />
      )}
      {/* What the tooltip points at: the crumb is wider than its icon on the
          side of a notch or a point, so its own middle is not the icon's. */}
      <span data-crumb-icon="" style={{ position: "relative", display: "flex", width: ICON, height: ICON, flexShrink: 0 }}>
        {more ? (
          <span aria-hidden="true" style={{ fontSize: 13, lineHeight: "16px", letterSpacing: 1 }}>•••</span>
        ) : crumb.presentation !== undefined ? (
          /* An Agent's own icon, bare, in the crumb's colour — as in the
             lists. */
          <AgentAvatar
            variant="glyph"
            presentation={crumb.presentation}
            size={ICON}
            glyphScale={1}
            testid={`side-menu-crumb-${crumb.key}-avatar`}
            style={{
              position: "relative",
              color: fg,
            }}
          />
        ) : (
          <Icon
            src={crumb.icon}
            color={fg}
            style={{
              position: "relative",
              width: ICON,
              height: ICON,
              color: fg,
            }}
          />
        )}
      </span>
      {showLabel && (
        <span
          data-testid={`side-menu-crumb-${crumb.key}-label`}
          style={{
            position: "relative",
            marginLeft: LABEL_GAP,
            maxWidth: crumb.labelLimit ?? LABEL_MAX,
            overflow: "hidden",
            textOverflow: "ellipsis",
            ...LABEL_STYLE,
            lineHeight: `${HEIGHT}px`,
            flexShrink: 0,
          }}
        >
          {crumb.label}
        </span>
      )}
    </button>
  );
  if (!menu) return button;
  return (
    <>
      {button}
      <BreadcrumbAncestors {...menu} ancestors={crumb.ancestors} onClose={closeMenu} />
    </>
  );
}

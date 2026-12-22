/* The motion of the Teams story (#484): how an agent you already use ends up
   in your room. Every frame is a pure function of the time T in ms, so any
   moment can be drawn, tested or filmed on its own. teams_story.js owns the
   elements and the clock; this file only says where things are.

   ask     you call an agent by name, and its seat is empty
   click   you copy its invite and carry it down, out of the room
   paste   into that agent's own window
   read    it wakes up, reads the invite and takes it
   jump    up, out of its window and into your room
   say     it sits in the empty seat and answers what you asked
   out     the room opens up into the Teams guide underneath            */

import { REGION_RADIUS } from "../agents/pages/recipes_page/detail_panel/panel_style";

/* ---------- math ---------- */
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, p) => a + (b - a) * p;
const span = (t, a, b) => clamp((t - a) / (b - a));
const outCubic = (p) => 1 - (1 - p) ** 3;
const outQuint = (p) => 1 - (1 - p) ** 5;
const inCubic = (p) => p ** 3;
const inQuad = (p) => p * p;
const inOutSine = (p) => 0.5 - Math.cos(Math.PI * p) / 2;
const bump = (p) => Math.sin(Math.PI * p);
const curve = (p, a, b, c) => (1 - p) ** 2 * a + 2 * p * (1 - p) * b + p * p * c;

/* cubic-bezier(x1, y1, x2, y2) at p */
const bezierAt = (a, b, s) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
const bezier = (x1, y1, x2, y2) => (p) => {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  let lo = 0;
  let hi = 1;
  let s = p;
  for (let i = 0; i < 22; i += 1) {
    if (bezierAt(x1, x2, s) < p) lo = s;
    else hi = s;
    s = (lo + hi) / 2;
  }
  return bezierAt(y1, y2, s);
};
const EASE = {
  dive: bezier(0.6, 0, 0.16, 1),
  rise: bezier(0.3, 0, 0.2, 1),
  leap: bezier(0.38, 0.06, 0.36, 1),
  carryX: bezier(0.5, 0, 0.2, 1),
  carryY: bezier(0.7, 0, 0.2, 1),
  carryDip: bezier(0.3, 0.2, 0.5, 1),
  leave: bezier(0.6, 0, 0.5, 1),
  settle: bezier(0.5, 0, 0.12, 1),
  land: bezier(0.2, 0.8, 0.2, 1),
};

/* A damped spring from 0 to 1 that has settled after `d` ms. */
const spring = (t, at, d, z = 0.6) => {
  const p = span(t, at, at + d);
  if (p <= 0 || p >= 1) return p;
  const w = Math.sqrt(1 - z * z);
  const k = (p * 6) / z;
  return 1 - Math.exp(-z * k) * (Math.cos(w * k) + (z / w) * Math.sin(w * k));
};
const ring = (t, at, amp, tau, w) =>
  t <= at ? 0 : amp * Math.exp(-(t - at) / tau) * Math.sin((t - at) / w);
const press = (t, at, depth) => {
  if (t < at) return 1;
  if (t < at + 90) return lerp(1, depth, outCubic(span(t, at, at + 90)));
  return lerp(depth, 1, spring(t, at + 90, 430, 0.42));
};
const blink = (t, at) => 1 - 0.9 * bump(span(t, at, at + 160));

/* ---------- score ---------- */
const SCORE = [
  { ask: 60, seat: 620, btn: 900, enter: 1450, click: 2250, dive: 2680, keys: 3430, paste: 3930, wake: 4250, read: 4400, eat: 5040, jump: 5600, sit: 6420, type: 6760, say: 7300, end: 8800 },
  { ask: 120, seat: 460, btn: 620, enter: 760, click: 1400, dive: 1780, keys: 2430, paste: 2820, wake: 3100, read: 3190, eat: 3640, jump: 4160, sit: 4970, type: 5280, say: 5780, end: 7400 },
];
const START = [0, SCORE[0].end];
/* When the room starts to open into the guide, and when it is all guide. */
export const STORY_OUT = SCORE[0].end + SCORE[1].end;
export const STORY_END = STORY_OUT + 2500;
/* A skip leaves from wherever the story is, straight into the guide. */
export const SKIP_MS = 1880;

/* ---------- places, on a 960 x 600 stage ---------- */
export const STAGE = { w: 960, h: 600 };
const WIN = { x: 138, y: 40, w: 684, h: 440, bar: 56 };
const HOME = { y: 132, h: 250, row: 285 };
const BOX = { x: 282, w: 508, h: 80 };
const DISC = 92;
const PITCH = 126;
const COL = { avatar: 214, text: 282 };
const ROW = { first: 221, seat: [347, 412] };
const BUBBLE = 64;
/* What fits on a line of the room, and on the caption line. */
export const FIT = { ask: 520, caption: 700 };
export const FONT = { say: 30, who: 21, caption: 33 };
const GLYPH = 29;
const CAPTION_Y = 538;
/* The story draws the guide's own controls enlarged, so their corners are
   the shared region tier at the same enlargement. */
const R = REGION_RADIUS * (BUBBLE / 45);
export const RADII = { win: REGION_RADIUS * 2, bubble: R, box: R * 1.25, key: REGION_RADIUS };
export { WIN, HOME, BOX, DISC, BUBBLE, GLYPH };

export const AGENTS = [
  { name: "Claude Code", icon: "claude", ball: "#e0683a" },
  { name: "Codex", icon: "openai", ball: "#4a63f0" },
];

/* How much of the surface the stage gets: never larger than the guide it
   turns into, never cut by a small window. */
export const fitStage = ({ width, height, top = 0, bottom = 0 }) => {
  const w = width || STAGE.w;
  const h = Math.max(1, (height || STAGE.h) - top - bottom);
  const k = Math.min(1.1, w / 730, h / 556);
  /* The way down is always longer than the view is tall, so the room and
     the agent's window are never both on screen at rest. */
  return { k, cx: w / 2, cy: top + h / 2, drop: Math.max(520, (height || STAGE.h) / k / 2 + 240) };
};

/* ---------- drawing ---------- */
const memo = new WeakMap();
const css = (el, key, value) => {
  let seen = memo.get(el);
  if (!seen) memo.set(el, (seen = {}));
  if (seen[key] !== value) {
    seen[key] = value;
    el.style[key] = value;
  }
};
const f2 = (x) => x.toFixed(2);
const place = (el, x, y, rest = "") => css(el, "transform", `translate(${f2(x)}px,${f2(y)}px) ${rest}`);
const show = (el, v) => {
  css(el, "opacity", clamp(v).toFixed(3));
  css(el, "visibility", v > 0.002 ? "visible" : "hidden");
};
/* The guide's own pieces only fade: they stay readable to assistive tech. */
const fade = (el, v) => css(el, "opacity", clamp(v).toFixed(3));
const size = (el, w, h, r) => {
  css(el, "width", `${f2(w)}px`);
  css(el, "height", `${f2(h)}px`);
  css(el, "borderRadius", `${f2(r)}px`);
};
const stretch = (vx, vy, k, cap) => {
  const s = Math.hypot(vx, vy);
  if (s < 0.01) return "";
  const a = 1 + Math.min(s * k, cap);
  const b = 1 / a;
  const x = vx / s;
  const y = vy / s;
  const m = [a * x * x + b * y * y, (a - b) * x * y, (a - b) * x * y, a * y * y + b * x * x];
  return `matrix(${m.map((n) => n.toFixed(4)).join(",")},0,0)`;
};

/* ---------- where things are ---------- */
const camera = (t, s, drop) =>
  drop * (EASE.dive(span(t, s.dive + 60, s.dive + 1000)) - EASE.rise(span(t, s.jump - 40, s.jump + 800)));
/* Rows 0 to 3: you, Claude Code, you, Codex. */
const scrolled = (T) => 187 * spring(T, START[1] + 40, 760, 0.8);
const thud = (T) => ring(T, START[0] + SCORE[0].sit, 9, 130, 55) + ring(T, START[1] + SCORE[1].sit, 9, 130, 55);
const rowY = (row, T) => ROW.first + row * PITCH - scrolled(T) + thud(T);
const recoil = (t, s) => ring(t, s.paste + 170, 7, 110, 48) + ring(t, s.jump, 12, 120, 55);

/* The pointer lives on the screen; the invite hangs on it until pasted. */
const pointerAt = (t, s, i, W) => {
  const bx = COL.text + W.button / 2 + 34;
  const by = ROW.seat[i] + 24;
  const hx = BOX.x + 12 + W.chip / 2 + 64;
  const hy = HOME.row - 14;
  if (t < s.dive - 60) {
    const p = outQuint(span(t, s.enter, s.click - 60));
    const lift = 14 * inOutSine(span(t, s.click + 130, s.dive - 60));
    return [curve(p, 1000, 760, bx), curve(p, 330, by + 70, by) - lift];
  }
  if (t < s.paste + 120) {
    const p = span(t, s.dive - 60, s.dive + 1000);
    return [
      lerp(bx, hx, EASE.carryX(p)),
      lerp(by - 14, hy, EASE.carryY(p)) + 62 * bump(EASE.carryDip(p)),
    ];
  }
  const p = EASE.leave(span(t, s.paste + 120, s.paste + 720));
  return [curve(p, hx, 640, 960), curve(p, hy, 330, 420)];
};
const inviteAt = (t, s, i, W, drop) => {
  const cam = camera(t, s, drop);
  const from = [COL.text + W.button / 2, ROW.seat[i] + 14 + cam];
  if (t < s.click + 60) return from;
  if (t < s.paste) {
    const [x, y] = pointerAt(t - 34, s, i, W);
    const g = spring(t, s.click + 60, 420, 0.6);
    return [lerp(from[0], x - 30, g), lerp(from[1], y - 4 + cam, g)];
  }
  const [hx, hy] = pointerAt(s.paste - 34, s, i, W);
  const g = spring(t, s.paste, 380, 0.62);
  let x = lerp(hx - 30, BOX.x + 12 + W.chip / 2, g);
  const y = lerp(hy - 4 + drop, drop + HOME.row, g) + recoil(t, s);
  x += 12 * bump(span(t, s.eat - 330, s.eat - 90));
  x = lerp(x, COL.avatar + 4, inQuad(span(t, s.eat - 200, s.eat)));
  return [x, y];
};
const ballAt = (i, T, drop) => {
  const t = T - START[i];
  const s = SCORE[i];
  const home = drop + HOME.row;
  const seat = ROW.seat[i];
  if (t < s.jump) return [COL.avatar, home + recoil(t, s)];
  if (t < s.sit) {
    const apex = s.sit - 130;
    const y =
      t < apex
        ? lerp(home, seat - 36, EASE.leap(span(t, s.jump, apex)))
        : lerp(seat - 36, seat, inQuad(span(t, apex, s.sit)));
    return [COL.avatar + 26 * bump(span(t, s.jump, s.sit)), y];
  }
  return [COL.avatar, rowY(2 * i + 1, T)];
};
/* Eyes go first: they look at a place before the body moves there. */
const gazeAt = (i, T) => {
  const s = SCORE[i];
  const o = START[i];
  let x = 0;
  let y = 0;
  const look = (a, b, dx, dy) => {
    const q = outCubic(span(T, a, a + 180)) * (1 - outCubic(span(T, b, b + 180)));
    x += dx * q;
    y += dy * q;
  };
  const sweep = (span(T, o + s.read + 60, o + s.eat - 230) * 2) % 1.0001;
  look(o + s.wake + 60, o + s.eat - 60, 8 + 7 * inOutSine(sweep), 1); // reads it, twice over
  look(o + s.eat + 170, o + s.sit - 160, 0, -15); // up at the room
  look(o + s.sit - 160, o + s.sit + 60, 0, 8); // down at the seat
  look(o + s.sit + 180, o + s.type + 60, 9, -13); // hello, you
  look(o + s.type + 60, o + s.say + 240, 14, 4); // minds its answer
  if (i === 0) {
    const n = START[1];
    const next = SCORE[1];
    look(n + next.ask + 100, n + next.seat + 300, 11, 13);
    look(n + next.seat + 300, n + next.dive, 0, 15);
    look(n + next.sit - 300, n + next.type, 0, 15);
    look(n + next.type + 80, n + next.say + 500, 11, 13);
  }
  look(STORY_OUT - 260, STORY_END, 15, i === 0 ? 7 : -7); // where they are going
  return [x, y];
};

/* The captions: which line, whose name it says, in and out. The last one is the guide's
   own headline, which the ending carries up to its place. */
export const CAPTIONS = [
  { key: "away", agent: 0, from: SCORE[0].ask + 60, to: SCORE[0].enter + 300 },
  { key: "copy", agent: 0, from: SCORE[0].enter + 400, to: SCORE[0].dive + 60 },
  { key: "paste", agent: 0, from: SCORE[0].dive + 480, to: SCORE[0].jump - 180 },
  { key: "joins", agent: 0, from: SCORE[0].sit - 60, to: SCORE[0].end - 60 },
  { key: "more", agent: 1, from: START[1] + SCORE[1].ask + 60, to: START[1] + SCORE[1].dive - 150 },
  { key: "again", agent: 1, from: START[1] + SCORE[1].dive + 480, to: START[1] + SCORE[1].jump - 180 },
];
const HEADLINE_IN = START[1] + SCORE[1].sit - 60;

/* ---------- the ending ----------
   Nothing is swapped out: your disc widens into the guide's Copy invite
   button, each agent flips over into its app icon, and the last line rises
   to become the headline. `to` holds where the
   guide has them, in stage units. */
/* The line goes first, then the three of them, the farthest leading, so no
   path crosses another. */
const FLIGHT = {
  headline: [40, 860],
  codex: [360, 1100],
  claude: [540, 1220],
  you: [660, 1320],
};
const SECONDARY = [
  ["hint", 820],
  ["label1", 960],
  ["label0", 1040],
  ["chevron", 1060],
  ["heroTitle", 1060],
  ["heroBody", 1130],
  ["step0", 1220],
  ["step1", 1280],
  ["step2", 1340],
  ["step3", 1400],
];
const HEROES = ["headline", "button", "icon0", "icon1"];
const PARTS = [...HEROES, ...SECONDARY.map(([name]) => name), "glow", "pointer", "badge0", "badge1"];

const drawSecondary = (guide, u, lag = 0) => {
  for (const [name, at] of SECONDARY) {
    if (!guide[name]) continue;
    const p = span(u, at - lag, at - lag + 640);
    fade(guide[name], span(u, at - lag, at - lag + 420));
    css(guide[name], "transform", p >= 1 ? "" : `translateY(${f2(14 * (1 - EASE.land(p)))}px)`);
  }
  if (guide.glow) {
    const p = span(u, 420 - lag / 2, 1800 - lag / 2);
    fade(guide.glow, inOutSine(p));
    css(guide.glow, "transform", p >= 1 ? "" : `scale(${f2(lerp(0.55, 1, EASE.land(p)))})`);
  }
  /* The guide retells it in one beat: a click, and the invite is in both. */
  const click = 1840 - lag;
  if (guide.pointer) {
    const p = EASE.land(span(u, click - 620, click - 60));
    fade(guide.pointer, span(u, click - 620, click - 460));
    css(
      guide.pointer,
      "transform",
      u > click + 520 ? "" : `translate(${f2(70 * (1 - p))}px,${f2(46 * (1 - p))}px) scale(${f2(press(u, click, 0.86))})`,
    );
  }
  if (guide.button) css(guide.button, "transform", u < click || u > click + 520 ? "" : `scale(${f2(press(u, click, 0.95))})`);
  [0, 1].forEach((n) => {
    const badge = guide[`badge${n}`];
    if (!badge) return;
    const at = click + 110 + n * 110;
    fade(badge, span(u, at, at + 60));
    css(badge, "transform", u > at + 420 ? "" : `scale(${f2(lerp(0.2, 1, spring(u, at, 420, 0.45)))})`);
  });
};

/* Where the guide's own pieces are, in stage units. */
export const measureGuide = (guide, root, fit) => {
  const base = root.getBoundingClientRect();
  const to = {};
  for (const name of HEROES) {
    const el = guide[name];
    if (!el) continue;
    const b = el.getBoundingClientRect();
    to[name] = {
      x: (b.left + b.width / 2 - base.left - fit.cx) / fit.k + STAGE.w / 2,
      y: (b.top + b.height / 2 - base.top - fit.cy) / fit.k + STAGE.h / 2,
      w: b.width / fit.k,
      h: b.height / fit.k,
    };
  }
  return to;
};

const drawEnding = ({ el, W, guide, to, fit }, T) => {
  const u = T - STORY_OUT;
  const flying = u >= 0;
  show(el.room, 1 - inOutSine(span(u, 60, 380)));

  /* the last line becomes the headline */
  const head = to.headline;
  {
    const g = spring(T, HEADLINE_IN, 560, 0.78);
    const p = EASE.settle(span(u, ...FLIGHT.headline));
    const x = head ? lerp(STAGE.w / 2, head.x, p) : STAGE.w / 2;
    const y = head ? lerp(CAPTION_Y, head.y, p) : CAPTION_Y;
    const done = u >= FLIGHT.headline[1];
    show(el.headline, done ? 0 : span(T, HEADLINE_IN, HEADLINE_IN + 200));
    place(el.headline, x - W.headline / 2, y - W.headlineH / 2 + 20 * (1 - g), `scale(${(1 / fit.k).toFixed(4)})`);
    show(el.headlineInk, 1 - span(u, 260, 820));
    if (guide.headline) fade(guide.headline, done ? 1 : 0);
  }

  /* you, into Copy invite */
  {
    const target = to.button;
    const p = EASE.settle(span(u, ...FLIGHT.you));
    const done = u >= FLIGHT.you[1];
    if (flying) show(el.you1, 0);
    show(el.key, flying && !done ? 1 : 0);
    if (flying && !done && target) {
      const w = lerp(DISC, target.w, EASE.settle(span(u, FLIGHT.you[0] + 120, FLIGHT.you[1])));
      const h = lerp(DISC, target.h, p);
      const x = lerp(COL.avatar, target.x, p);
      const y = lerp(rowY(2, T), target.y, p) + 12 * bump(p);
      size(el.key, w, h, lerp(DISC / 2, REGION_RADIUS / fit.k, inQuad(p)));
      place(el.key, x - w / 2, y - h / 2);
      css(el.key, "backgroundColor", `color-mix(in srgb, var(--story-blue) ${Math.round(100 * span(p, 0.1, 0.7))}%, var(--story-you))`);
      show(el.keyYou, 1 - span(p, 0.05, 0.35));
      place(el.keyYou, w / 2 - DISC / 2, h / 2 - DISC / 2);
      show(el.keyCopy, span(p, 0.6, 0.92));
      place(el.keyCopy, (w - target.w) / 2, (h - target.h) / 2, `scale(${(1 / fit.k).toFixed(4)})`);
    }
    if (guide.button) fade(guide.button, done ? 1 : 0);
  }

  /* each agent flips over into its app icon */
  [0, 1].forEach((n) => {
    const target = to[`icon${n}`];
    const [a, b] = n ? FLIGHT.codex : FLIGHT.claude;
    const q = span(u, a, b);
    const p = EASE.settle(q);
    const done = u >= b;
    const tile = el[`tile${n}`];
    if (flying && !done && target) {
      /* Both swing in from below, clear of the headline. Claude Code also has
         to pass between the headline and your disc, so it drops first,
         shrinks at once, and is edge-on when it goes through. */
      const x = lerp(COL.avatar, target.x, p);
      const y = lerp(rowY(2 * n + 1, T), target.y, n ? p : EASE.settle(clamp(q * 1.3))) + (n ? 30 : 22) * bump(p);
      const s = lerp(DISC, target.w, n ? p : EASE.settle(clamp(q * 2)));
      const turn = n ? span(p, 0.12, 0.88) : span(p, 0, 0.3);
      const face = Math.cos(Math.PI * turn);
      const crouch = 1 - 0.1 * bump(span(u, a - 110, a + 60));
      const edge = Math.max(0.02, Math.abs(face));
      show(el[`ball${n}`], face > 0 ? 1 : 0);
      size(el[`ball${n}`], DISC, DISC, DISC / 2);
      place(el[`ball${n}`], x - DISC / 2, y - DISC / 2, `scale(${((s / DISC) * edge * (2 - crouch)).toFixed(4)},${((s / DISC) * crouch).toFixed(4)})`);
      show(tile, face > 0 ? 0 : 1);
      place(tile, x, y, `scale(${((s / target.w / fit.k) * edge).toFixed(4)},${(s / target.w / fit.k).toFixed(4)}) translate(-50%,-50%)`);
    } else {
      show(tile, 0);
      if (done) show(el[`ball${n}`], 0);
    }
    if (guide[`icon${n}`]) fade(guide[`icon${n}`], done ? 1 : 0);
  });
  drawSecondary(guide, u);
};

/* ---------- one frame ---------- */
export const drawStory = (view, T) => {
  const { el, W, fit } = view;
  const { drop } = fit;
  const i = T < START[1] ? 0 : 1;
  const t = T - START[i];
  const s = SCORE[i];
  const cam = camera(t, s, drop);
  place(el.world, 0, -cam);
  place(el.actors, 0, -cam);
  css(el.field, "backgroundColor", `var(--story-f${i})`);
  show(el.field, inOutSine(span(cam / drop, 0.12, 0.88)));

  /* --- the room --- */
  const shake = thud(T);
  place(el.room, WIN.x, WIN.y + shake);
  [0, 1].forEach((n) => {
    const u = T - START[n];
    const e = SCORE[n];
    const on = u > 0;
    const ry = rowY(2 * n, T) - WIN.y - shake;
    const sy = ry + PITCH;
    const ax = COL.avatar - WIN.x;
    const tx = COL.text - WIN.x;
    const near = ry > 8;
    /* in the end the words go first, and leave the three of them */
    const kept = 1 - span(T - STORY_OUT, n * 40, 190 + n * 40);
    /* you ask */
    show(el[`you${n}`], on && near ? span(u, e.ask, e.ask + 90) : 0);
    place(el[`you${n}`], ax - DISC / 2, ry - DISC / 2, `scale(${f2(lerp(0.4, 1, spring(u, e.ask, 480, 0.55)))})`);
    show(el[`ask${n}`], on && near ? span(u, e.ask + 130, e.ask + 230) * kept : 0);
    place(el[`ask${n}`], tx, ry - BUBBLE / 2, `scale(${f2(lerp(0.55, 1, spring(u, e.ask + 130, 520, 0.62)) * W.ask[n])})`);
    /* the seat is empty */
    const taken = span(u, e.sit - 10, e.sit + 180);
    const opens = 0.08 * outCubic(span(u, e.sit - 340, e.sit - 60));
    show(el[`seat${n}`], on ? span(u, e.seat, e.seat + 120) * (1 - taken) : 0);
    place(
      el[`seat${n}`],
      ax - DISC / 2,
      sy - DISC / 2,
      `rotate(${f2(u / 90)}deg) scale(${f2(lerp(0.5, 1, spring(u, e.seat, 520, 0.5)) + opens + 0.25 * outCubic(taken))})`,
    );
    const here = Math.round(100 * span(u, e.sit, e.sit + 160));
    show(el[`who${n}`], on && sy > 78 ? span(u, e.seat + 80, e.seat + 260) * kept : 0);
    css(el[`who${n}`], "color", here ? `color-mix(in srgb, var(--story-c${n}) ${here}%, var(--story-mute))` : "var(--story-mute)");
    place(el[`who${n}`], tx + 2 + 10 * (1 - outCubic(span(u, e.seat + 80, e.seat + 380))), sy - 47);
    show(el[`joined${n}`], span(u, e.sit + 60, e.sit + 220) * (1 - span(u, e.say, e.say + 220)));
    place(el[`joined${n}`], tx + 2 + W.who[n] + 7 + 12 * (1 - spring(u, e.sit + 60, 420, 0.6)), sy - 47);
    /* it lands */
    const wave = span(u, e.sit, e.sit + 820);
    show(el[`wave${n}`], wave > 0 && wave < 1 ? 0.2 * (1 - wave) : 0);
    place(el[`wave${n}`], ax - DISC / 2, sy - DISC / 2, `scale(${f2(lerp(0.9, 3.5, outQuint(wave)))})`);
    /* it answers */
    const answer = el[`answer${n}`];
    show(answer, sy > 8 ? span(u, e.type, e.type + 90) * kept : 0);
    size(answer, lerp(86, W.answer[n], spring(u, e.say, 560, 0.68)), BUBBLE, RADII.bubble);
    place(answer, tx, sy - 18, `scale(${f2(lerp(0.45, 1, spring(u, e.type, 420, 0.58)) * lerp(0.7, 1, kept))})`);
    for (let j = 0; j < 3; j += 1) {
      show(el[`dot${n}${j}`], 1 - span(u, e.say - 60, e.say + 60));
      place(el[`dot${n}${j}`], 22 + j * 16, 27 - 7 * Math.max(0, Math.sin((u - e.type) / 105 - j * 0.9)));
    }
    show(el[`said${n}`], span(u, e.say + 50, e.say + 210));
    place(el[`said${n}`], 24 + 14 * (1 - outCubic(span(u, e.say + 50, e.say + 400))), 0);
  });

  /* --- the agent's own window --- */
  const rc = recoil(t, s);
  const hy = drop + HOME.row + rc;
  show(el.title0, i ? 0 : 1);
  show(el.title1, i);
  css(el.home, "backgroundColor", `var(--story-w${i})`);
  place(el.home, WIN.x, drop + HOME.y + rc);
  place(el.box, BOX.x, hy - BOX.h / 2);
  css(el.box, "borderColor", t > s.keys && t < s.eat ? AGENTS[i].ball : "rgba(255,255,255,0.16)");
  {
    const full = outCubic(span(t, s.paste, s.paste + 140)) * (1 - outCubic(span(t, s.eat - 160, s.eat + 40)));
    const lit = Math.abs(t - s.paste) < 260 || Math.floor(t / 460) % 2 === 0;
    show(el.caret, lit && t < s.jump + 900 ? 0.9 : 0);
    place(el.caret, BOX.x + 24 + full * W.chip, hy - 17);
    [0, 1].forEach((n) => {
      const down0 = s.paste - 110 + n * 60;
      let down = 0;
      if (t >= down0) down = t < s.paste + 40 ? outCubic(span(t, down0, s.paste + n * 20)) : 1 - spring(t, s.paste + 90, 260, 0.6);
      const gone = span(t, s.paste + 260 + n * 40, s.paste + 420 + n * 40);
      const at = s.keys + n * 60;
      const cap = el[`cap${n}`];
      show(cap, span(t, at, at + 90) * (1 - gone));
      css(cap, "backgroundColor", `rgba(255,255,255,${f2(0.15 + 0.3 * down)})`);
      place(
        cap,
        BOX.x + BOX.w - 15 - 98 + n * 52,
        hy - 23,
        `scale(${f2(lerp(0.5, 1, spring(t, at, 420, 0.5)) * (1 - 0.15 * down) * (1 - 0.3 * gone))})`,
      );
    });
  }

  /* --- the invite: a button, then something you carry --- */
  {
    const m = spring(t, s.click + 80, 440, 0.55);
    const into = inCubic(span(t, s.eat - 170, s.eat));
    const [x, y1] = inviteAt(t, s, i, W, drop);
    const [x0] = inviteAt(t - 40, s, i, W, drop);
    const w = lerp(lerp(W.button, W.chip, m), 34, into);
    const h = lerp(lerp(BUBBLE, 56, m), 32, into);
    const held = outCubic(span(t, s.click + 120, s.click + 380)) * (1 - outCubic(span(t, s.paste, s.paste + 200)));
    const tilt = -6 * held + (t > s.click + 200 && t < s.paste ? clamp((x - x0) * 0.5, -9, 9) : 0);
    const y = t < s.click ? rowY(2 * i + 1, T) + 14 : y1;
    show(el.chip, t < s.eat ? span(t, s.btn, s.btn + 90) : 0);
    size(el.chip, w, h, lerp(R, R * 0.88, m));
    place(
      el.chip,
      x - w / 2,
      y - h / 2,
      `rotate(${f2(tilt)}deg) scale(${f2(lerp(0.5, 1, spring(t, s.btn, 480, 0.5)) * press(t, s.click, 0.92) * (1 + 0.05 * held))})`,
    );
    css(el.chip, "boxShadow", held > 0.01 ? `0 ${f2(18 * held)}px ${f2(26 * held)}px -8px rgba(0,50,140,${f2(0.42 * held)})` : "none");
    /* "Copy" leaves and the clipboard slides over; "invite" stays */
    const ink = 1 - into * 1.6;
    const left = lerp((w - W.buttonInk) / 2, (w - W.chipInk) / 2, m);
    show(el.glyph, ink);
    place(el.glyph, left, h / 2 - GLYPH / 2);
    const off = span(t, s.click + 70, s.click + 180);
    const text = left + GLYPH + W.gap;
    show(el.copyWord, 1 - off);
    place(el.copyWord, text, h / 2 - FONT.say * 0.6 - 20 * outCubic(off));
    show(el.inviteWord, ink * (W.split ? 1 : span(t, s.click + 130, s.click + 300)));
    place(el.inviteWord, text + (W.split ? W.copyWord * (1 - m) : 0), h / 2 - FONT.say * 0.6 + (W.split ? 0 : 20 * (1 - spring(t, s.click + 130, 420, 0.6))));
  }

  /* --- the agents --- */
  [0, 1].forEach((n) => {
    const ball = el[`ball${n}`];
    const u = T - START[n];
    const e = SCORE[n];
    if (u < 0) {
      show(ball, 0);
      return;
    }
    show(ball, 1);
    const [x, y] = ballAt(n, T, drop);
    const [x0, y0] = ballAt(n, T - 16, drop);
    const nap = 1 - span(u, e.wake, e.wake + 200);
    const breath = Math.sin(u / 420) * nap;
    let sx = 1 + 0.012 * breath + 0.03 * nap;
    let sy = 1 - 0.03 * breath - 0.05 * nap;
    const start = ring(u, e.wake, 0.1, 160, 60); // startled awake
    sy += start;
    sx -= start * 0.6;
    const gulp = ring(u, e.eat - 40, 0.2, 150, 62);
    sx += gulp;
    sy -= gulp * 0.8;
    const crouch = inOutSine(span(u, e.jump - 230, e.jump - 30));
    if (u < e.jump) {
      sx += 0.17 * crouch;
      sy -= 0.2 * crouch;
    } else if (u < e.jump + 130) {
      const q = span(u, e.jump, e.jump + 130);
      sx = lerp(1.17, 1, q);
      sy = lerp(0.8, 1, q);
    }
    let hit = 0;
    if (u >= e.sit) hit = u < e.sit + 60 ? outCubic(span(u, e.sit, e.sit + 60)) : 1 - spring(u, e.sit + 60, 580, 0.32);
    sx += 0.2 * hit;
    sy -= 0.2 * hit;
    const pull = u > e.jump && u < e.sit ? stretch(x - x0, y - y0, 0.012, 0.26) : "";
    size(ball, DISC, DISC, DISC / 2);
    place(ball, x - DISC / 2, y - DISC / 2 + ((1 - sy) * DISC) / 2, `${pull} scale(${sx.toFixed(4)},${sy.toFixed(4)})`);
    let lid = lerp(0.13, 1, spring(u, e.wake, 340, 0.5));
    const blinks = [e.eat + 60, e.sit + 420, e.say + 700];
    if (n === 0) blinks.push(START[1] + SCORE[1].btn, START[1] + SCORE[1].sit + 500);
    blinks.push(STORY_OUT - START[n] - 330);
    for (const at of blinks) lid *= blink(u, at);
    const [gx, gy] = gazeAt(n, T);
    [0, 1].forEach((j) => {
      css(
        el[`eye${n}${j}`],
        "transform",
        `translate(${f2((j ? 11.5 : -11.5) + gx)}px,${f2(gy - 1 + 5 * nap)}px) scale(${f2(1 + 0.35 * nap)},${lid.toFixed(3)})`,
      );
    });
  });

  /* --- one line that says what is going on --- */
  CAPTIONS.forEach((line, n) => {
    const out = span(T, line.to, line.to + 170);
    show(el[`caption${n}`], span(T, line.from, line.from + 200) * (1 - out));
    place(
      el[`caption${n}`],
      STAGE.w / 2 - W.caption[n].w / 2,
      CAPTION_Y - W.caption[n].h / 2 + 20 * (1 - spring(T, line.from, 560, 0.78)) - 10 * inQuad(out),
      `scale(${W.caption[n].s})`,
    );
  });

  /* --- your hand --- */
  {
    const [x, y] = pointerAt(t, s, i, W);
    const [x0, y0] = pointerAt(t - 24, s, i, W);
    const lean = clamp((x - x0) * 1.3 + (y - y0) * 0.4, -22, 22);
    show(el.hand, span(t, s.enter, s.enter + 160) * (1 - span(t, s.paste + 480, s.paste + 700)));
    place(el.hand, x, y, `rotate(${f2(lean)}deg) scale(${f2(press(t, s.click, 0.84))})`);
  }

  drawEnding(view, T);
};

/* Leaving early: the story fades where it stands and the guide comes in. */
export const drawSkip = ({ el, guide }, u) => {
  show(el.scene, 1 - span(u, 0, 240));
  HEROES.forEach((name) => {
    if (guide[name]) fade(guide[name], span(u, 220, 600));
  });
  drawSecondary(guide, u, 640);
};

/* The guide under the story: out of sight while it plays, and handed back
   without a trace of it. */
export const hideGuide = (guide) => PARTS.forEach((name) => guide[name] && fade(guide[name], 0));
export const releaseGuide = (guide) =>
  PARTS.forEach((name) => {
    const el = guide[name];
    if (!el) return;
    memo.delete(el);
    el.style.opacity = "";
    el.style.transform = "";
  });

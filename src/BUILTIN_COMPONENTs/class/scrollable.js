import { useEffect, useContext } from "react";
import { ConfigContext } from "../../CONTAINERs/config/context";
import { Z } from "../layer/z_layers";
import { getHostPlatform } from "../../SERVICEs/platform_presentation";

/**
 * Pure-overlay custom scrollbar — sibling-overlay approach.
 *
 * Thumbs live in a non-scrolling sibling div that floats over the scroll
 * container. They never become part of the scrollable content, so they
 * stay pinned to the visual edges at all times.
 *
 * Per-element config:
 *   data-sb-edge="N" — track margin at both ends (top/bottom for V, left/right for H).
 *   data-sb-edge-top/bottom/left/right="N" — optional per-side track margins.
 *   data-sb-wall="N" — distance from the outer wall (right for V, bottom for H).
 *                      Defaults to the element's edge if not set.
 */
/* An axis whose computed overflow clips cannot be scrolled by the user at all,
   so it must never grow a thumb — content overflowing that axis is a layout
   fact there, not a scroll range. */
const isClipped = (value) => value === "hidden" || value === "clip";

/* The overlay thumb's thickness, the same in every state. Exported so a
   layout can keep its content clear of the thumb's column. */
export const SCROLLBAR_THICKNESS = 6;

/* ── Corner clearance ─────────────────────────────────────────────────────
   A thumb must never slide into a rounded corner. The track of each end
   stops where the straight side of the surface framing it begins, so a
   container never has to hand-tune data-sb-edge to its parent's radius.
   Two kinds of corner frame a scroll container:
     1. a CSS border-radius on the container or any ancestor near it;
     2. the native window's own corner, which the OS rounds outside the DOM
        and getComputedStyle cannot see — declared per host here. macOS
        rounds 10–16pt depending on version and chrome, Windows 11 rounds 8. */
export const WINDOW_CORNER_RADIUS = Object.freeze({ darwin: 16, win32: 8 });
/* Breathing room between the thumb's end and the start of a curve. */
export const CORNER_GAP = 2;
/* Ancestors farther than this from the container on every side cannot round
   any corner the thumb reaches, so the walk stops there. */
const CORNER_REACH = 48;
const CORNER_WALK_DEPTH = 12;

const radiusPart = (value, size) => {
  if (!value) return 0;
  const n = parseFloat(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return value.endsWith("%") ? (n / 100) * size : n;
};

/* "12px" | "12px 8px" | "50%" → [rx, ry], clamped like CSS does. */
export const parseCornerRadius = (value, width, height) => {
  const [a, b = a] = String(value || "").trim().split(/\s+/);
  return [
    Math.min(radiusPart(a, width), width / 2),
    Math.min(radiusPart(b, height), height / 2),
  ];
};

/* Every rounded rect that can frame the container: the container itself,
   its nearby ancestors, and the window. Corners are [rx, ry] pairs. */
const collectRoundedFrames = (container, windowRadius) => {
  const frames = [];
  const c = container.getBoundingClientRect();
  let el = container;
  for (
    let depth = 0;
    el && el !== document.documentElement && depth < CORNER_WALK_DEPTH;
    depth += 1, el = el.parentElement
  ) {
    const r = el.getBoundingClientRect();
    if (
      depth > 0 &&
      r.top < c.top - CORNER_REACH &&
      r.bottom > c.bottom + CORNER_REACH &&
      r.left < c.left - CORNER_REACH &&
      r.right > c.right + CORNER_REACH
    ) {
      break;
    }
    if (r.width <= 0 || r.height <= 0) continue;
    const cs = getComputedStyle(el);
    const corners = {
      tl: parseCornerRadius(cs.borderTopLeftRadius, r.width, r.height),
      tr: parseCornerRadius(cs.borderTopRightRadius, r.width, r.height),
      br: parseCornerRadius(cs.borderBottomRightRadius, r.width, r.height),
      bl: parseCornerRadius(cs.borderBottomLeftRadius, r.width, r.height),
    };
    if (Object.values(corners).some(([rx, ry]) => rx > 0 && ry > 0)) {
      frames.push({ r, corners });
    }
  }
  if (windowRadius > 0 && typeof window !== "undefined") {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const round = [windowRadius, windowRadius];
    /* `wholeEdge`: a pane that runs to the window's bottom (or top) edge
       stops its thumb at the corner's height across that entire edge, not
       only in the corner's own columns — otherwise a thumb a few pixels in
       from the side still sinks to the very rim the window rounds off, and
       neighbouring panes end their thumbs at different heights. */
    frames.push({
      r: { left: 0, top: 0, right: w, bottom: h, width: w, height: h },
      corners: { tl: round, tr: round, br: round, bl: round },
      wholeEdge: true,
    });
  }
  return frames;
};

/* For a thumb whose cross-axis band is [band0, band1] and whose track runs
   [start, end] along the scroll axis (viewport coordinates), how far must
   each end pull in so it stops before every rounded corner it would enter?
   axis "v": band = x span, track = y span. axis "h": the transpose. */
export const cornerClearance = (frames, axis, band0, band1, start, end) => {
  let pullStart = 0;
  let pullEnd = 0;
  for (const { r, corners, wholeEdge } of frames) {
    const lo = axis === "v" ? r.left : r.top;
    const hi = axis === "v" ? r.right : r.bottom;
    const near = axis === "v" ? r.top : r.left;
    const far = axis === "v" ? r.bottom : r.right;
    /* the thumb's band must lie inside this frame across the axis */
    if (band0 < lo - 1 || band1 > hi + 1) continue;
    /* corners at the start end (top for v, left for h) and the far end */
    const startCorners = axis === "v" ? [corners.tl, corners.tr] : [corners.tl, corners.bl];
    const endCorners = axis === "v" ? [corners.bl, corners.br] : [corners.tr, corners.br];
    /* index 0 hugs `lo`, index 1 hugs `hi`; [along-band radius, along-axis radius] */
    const reach = ([rx, ry], hugsLo) => {
      const across = axis === "v" ? rx : ry;
      const along = axis === "v" ? ry : rx;
      if (across <= 0 || along <= 0) return 0;
      const enters =
        wholeEdge || (hugsLo ? band0 < lo + across : band1 > hi - across);
      return enters ? along : 0;
    };
    const startReach = Math.max(reach(startCorners[0], true), reach(startCorners[1], false));
    const endReach = Math.max(reach(endCorners[0], true), reach(endCorners[1], false));
    if (startReach > 0 && start >= near - 1) {
      pullStart = Math.max(pullStart, near + startReach + CORNER_GAP - start);
    }
    if (endReach > 0 && end <= far + 1) {
      pullEnd = Math.max(pullEnd, end - (far - endReach - CORNER_GAP));
    }
  }
  return { start: Math.max(0, pullStart), end: Math.max(0, pullEnd) };
};

const Scrollable = () => {
  const { theme, onThemeMode } = useContext(ConfigContext);

  useEffect(() => {
    const sb = theme?.scrollable || {};
    const isDark = onThemeMode === "dark_mode";

    const COLOR_IDLE =
      sb.backgroundColor?.default ||
      (isDark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.12)");
    const COLOR_ACTIVE =
      sb.backgroundColor?.active ||
      (isDark ? "rgba(255,255,255,0.38)" : "rgba(0,0,0,0.3)");
    const DEFAULT_EDGE = sb.edge ?? 2;
    const THICK = SCROLLBAR_THICKNESS;
    const MIN_THUMB = 24;
    const FADE_DELAY = 1000;
    const WINDOW_RADIUS = WINDOW_CORNER_RADIUS[getHostPlatform()] || 0;

    /* ---- 1. Hide native scrollbars ---- */
    const styleEl = document.createElement("style");
    styleEl.textContent = `
      .scrollable {
        scrollbar-width: none !important;
        -ms-overflow-style: none !important;
      }
      .scrollable::-webkit-scrollbar {
        width: 0 !important;
        height: 0 !important;
        display: none !important;
      }
    `;
    document.head.appendChild(styleEl);

    /* ---- 2. Per-element management ---- */
    const managed = new Map();

    /* 共享 ResizeObserver(2026-07 C 批性能):全模块 1 个实例,回调按 target 分发。
       此前每个容器各建 1 个(observe container+parent),几十个滚动容器 = 几十个
       observer。target → Set<fn>,同一 target 可被多个订阅者共享(如共享 parent)。 */
    const resizeSubscribers = new Map();
    const sharedResizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver((entries) => {
            for (const entry of entries) {
              const subs = resizeSubscribers.get(entry.target);
              if (subs) subs.forEach((fn) => fn());
            }
          })
        : null;
    const observeResize = (target, fn) => {
      if (!sharedResizeObserver || !target) return;
      let subs = resizeSubscribers.get(target);
      if (!subs) {
        subs = new Set();
        resizeSubscribers.set(target, subs);
        sharedResizeObserver.observe(target);
      }
      subs.add(fn);
    };
    const unobserveResize = (target, fn) => {
      if (!sharedResizeObserver || !target) return;
      const subs = resizeSubscribers.get(target);
      if (!subs) return;
      subs.delete(fn);
      if (subs.size === 0) {
        resizeSubscribers.delete(target);
        sharedResizeObserver.unobserve(target);
      }
    };

    function getEdge(el) {
      const attr = el.getAttribute("data-sb-edge");
      return attr != null ? Number(attr) : DEFAULT_EDGE;
    }

    function getEdgeSide(el, side, fallback) {
      const attr = el.getAttribute(`data-sb-edge-${side}`);
      return attr != null ? Number(attr) : fallback;
    }

    function getWall(el, edge) {
      const attr = el.getAttribute("data-sb-wall");
      return attr != null ? Number(attr) : edge;
    }

    function makeThumb() {
      const el = document.createElement("div");
      Object.assign(el.style, {
        position: "absolute",
        borderRadius: "100px",
        backgroundColor: COLOR_IDLE,
        opacity: "0",
        pointerEvents: "auto",
        cursor: "grab",
        transition:
          "opacity 0.25s ease, " +
          "background-color 0.35s ease, " +
          "width 0.2s ease, " +
          "height 0.2s ease",
      });
      return el;
    }

    function attach(container) {
      if (managed.has(container)) return;

      const parent = container.parentElement;
      if (!parent) return;

      /* Ensure parent is a positioning context */
      const pcs = getComputedStyle(parent);
      if (pcs.position === "static") parent.style.position = "relative";

      /* Geometry attributes are re-read on every sync() so React can update
       * data-sb-* after mount (e.g. reserving space for a functional panel
       * whose height is only measured post-attach). */
      let edge = getEdge(container);
      let edgeTop = getEdgeSide(container, "top", edge);
      let edgeBottom = getEdgeSide(container, "bottom", edge);
      let edgeLeft = getEdgeSide(container, "left", edge);
      let edgeRight = getEdgeSide(container, "right", edge);
      let wall = getWall(container, edge);
      /* Track ends actually used — the data-sb-* edges pulled in further
         wherever a rounded corner would otherwise swallow the thumb. */
      let vStart = edgeTop;
      let vEnd = edgeBottom;
      let hStart = edgeLeft;
      let hEnd = edgeRight;
      let cornerKey = "";
      /* data-sb-persist — keep the scrollbar permanently visible (never fade). */
      const persist = container.getAttribute("data-sb-persist") != null;
      const restOpacity = persist ? "1" : "0";

      /* Create overlay — a non-scrolling sibling that sits on top */
      const overlay = document.createElement("div");
      Object.assign(overlay.style, {
        position: "absolute",
        top: "0",
        left: "0",
        width: "0",
        height: "0",
        overflow: "visible",
        pointerEvents: "none",
        /* 就地 append 到 parent 的命令式 overlay(不是 portal),必须盖过该
           容器内的一切内容,但不参与跨层竞争 —— 低于 APP_CHROME。迁移前的
           9999 与 modal 同值纯属巧合。 */
        zIndex: String(Z.SCROLL_OVERLAY),
      });
      parent.appendChild(overlay);

      /* Thumbs live inside overlay (outside the scroll container) */
      const vThumb = makeThumb();
      const hThumb = makeThumb();
      overlay.appendChild(vThumb);
      overlay.appendChild(hThumb);

      /* Persistent scrollbars start visible and never fade back to 0. */
      if (persist) {
        vThumb.style.opacity = restOpacity;
        hThumb.style.opacity = restOpacity;
      }

      let fadeTimer = null;
      let rafId = null;
      let settleTimerA = null;
      let settleTimerB = null;
      let hoveringV = false;
      let hoveringH = false;
      let scrolling = false;
      let mouseInside = false;

      /* ---- Positioning ---- */
      function sync() {
        /* refresh geometry attrs — cheap, and keeps late attribute updates live */
        edge = getEdge(container);
        edgeTop = getEdgeSide(container, "top", edge);
        edgeBottom = getEdgeSide(container, "bottom", edge);
        edgeLeft = getEdgeSide(container, "left", edge);
        edgeRight = getEdgeSide(container, "right", edge);
        wall = getWall(container, edge);

        /* Get container bounds relative to parent */
        const pRect = parent.getBoundingClientRect();
        const cRect = container.getBoundingClientRect();
        const ox = cRect.left - pRect.left;
        const oy = cRect.top - pRect.top;
        const cw = cRect.width;
        const ch = cRect.height;

        const sw = container.scrollWidth;
        const sh = container.scrollHeight;
        const clientW = container.clientWidth;
        const clientH = container.clientHeight;
        const st = container.scrollTop;
        const sl = container.scrollLeft;

        /* A container that deliberately clips an oversized child — e.g. a
           200%-wide slide track under overflowX:hidden — still reports
           scrollWidth > clientWidth. Drawing a thumb for it would be worse
           than merely dead: scrollLeft still moves a clipped axis
           programmatically, so dragging that thumb shoves the content out of
           place with no user-facing way to scroll it back. getComputedStyle
           runs only when a thumb would actually be drawn, so the common case
           (neither axis overflowing) stays free. */
        const overflowsV = sh > clientH + 1;
        const overflowsH = sw > clientW + 1;
        const flow =
          overflowsV || overflowsH ? getComputedStyle(container) : null;
        const hasV = overflowsV && !isClipped(flow.overflowY);
        const hasH = overflowsH && !isClipped(flow.overflowX);
        /* Constant thickness in every state. A hover/active size change shifts
           the thumb edges, so near a boundary the pointer crosses in and out →
           enter/leave flicker. Visual feedback comes from colour only. */
        const vThick = THICK;
        const hThick = THICK;

        /* Corner clearance depends only on where the container sits, never
           on its scroll offset, so it is re-measured only when that moves. */
        const key = [
          cRect.left, cRect.top, cw, ch, window.innerWidth, window.innerHeight,
          edgeTop, edgeBottom, edgeLeft, edgeRight, wall, hasV, hasH,
        ].join(",");
        if (key !== cornerKey) {
          cornerKey = key;
          vStart = edgeTop;
          vEnd = edgeBottom;
          hStart = edgeLeft;
          hEnd = edgeRight;
          if (hasV || hasH) {
            const frames = collectRoundedFrames(container, WINDOW_RADIUS);
            if (hasV) {
              const x1 = cRect.left + cw - wall;
              const pull = cornerClearance(
                frames, "v", x1 - vThick, x1,
                cRect.top + edgeTop, cRect.top + ch - edgeBottom,
              );
              /* never squeeze the track below one thumb — a short field
                 keeps its declared edges rather than lose its thumb */
              if (ch - edgeTop - edgeBottom - pull.start - pull.end >= MIN_THUMB) {
                vStart = edgeTop + pull.start;
                vEnd = edgeBottom + pull.end;
              }
            }
            if (hasH) {
              const y1 = cRect.top + ch - wall;
              const pull = cornerClearance(
                frames, "h", y1 - hThick, y1,
                cRect.left + edgeLeft, cRect.left + cw - edgeRight,
              );
              if (cw - edgeLeft - edgeRight - pull.start - pull.end >= MIN_THUMB) {
                hStart = edgeLeft + pull.start;
                hEnd = edgeRight + pull.end;
              }
            }
          }
        }

        /* Vertical thumb */
        if (hasV) {
          const trackH = ch - vStart - vEnd;
          const ratio = clientH / sh;
          const thumbH = Math.max(MIN_THUMB, ratio * trackH);
          const maxScroll = sh - clientH;
          const pct = maxScroll > 0 ? st / maxScroll : 0;
          Object.assign(vThumb.style, {
            display: "",
            top: oy + vStart + pct * (trackH - thumbH) + "px",
            left: ox + cw - wall - vThick + "px",
            height: thumbH + "px",
            width: vThick + "px",
          });
        } else {
          vThumb.style.display = "none";
        }

        /* Horizontal thumb */
        if (hasH) {
          const trackW = cw - hStart - hEnd;
          const ratio = clientW / sw;
          const thumbW = Math.max(MIN_THUMB, ratio * trackW);
          const maxScroll = sw - clientW;
          const pct = maxScroll > 0 ? sl / maxScroll : 0;
          Object.assign(hThumb.style, {
            display: "",
            top: oy + ch - wall - hThick + "px",
            left: ox + hStart + pct * (trackW - thumbW) + "px",
            width: thumbW + "px",
            height: hThick + "px",
          });
        } else {
          hThumb.style.display = "none";
        }
      }

      function scheduleSync() {
        cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(sync);
      }

      function showActive() {
        scrolling = true;
        vThumb.style.opacity = "1";
        vThumb.style.backgroundColor = COLOR_ACTIVE;
        hThumb.style.opacity = "1";
        hThumb.style.backgroundColor = COLOR_ACTIVE;
      }

      function scheduleHide() {
        clearTimeout(fadeTimer);
        fadeTimer = setTimeout(() => {
          scrolling = false;
          sync();
          if (!hoveringV && !hoveringH && !mouseInside) {
            vThumb.style.opacity = restOpacity;
            hThumb.style.opacity = restOpacity;
          }
          vThumb.style.backgroundColor = COLOR_IDLE;
          hThumb.style.backgroundColor = COLOR_IDLE;
        }, FADE_DELAY);
      }

      /* ---- Event handlers ---- */
      function onScroll() {
        cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => {
          sync();
          showActive();
          scheduleHide();
        });
      }

      function onContainerEnter() {
        mouseInside = true;
        scheduleSync();
        rafId = requestAnimationFrame(() => {
          sync();
          vThumb.style.opacity = "0.45";
          hThumb.style.opacity = "0.45";
          vThumb.style.backgroundColor = COLOR_IDLE;
          hThumb.style.backgroundColor = COLOR_IDLE;
        });
      }

      function onContainerLeave() {
        mouseInside = false;
        if (!scrolling && !hoveringV && !hoveringH) {
          vThumb.style.opacity = restOpacity;
          hThumb.style.opacity = restOpacity;
        }
      }

      function onVEnter() {
        hoveringV = true;
        sync();
        vThumb.style.opacity = "1";
        vThumb.style.backgroundColor = COLOR_ACTIVE;
      }
      function onVLeave() {
        hoveringV = false;
        if (!scrolling) {
          sync();
          vThumb.style.backgroundColor = COLOR_IDLE;
          if (!mouseInside) vThumb.style.opacity = restOpacity;
          else vThumb.style.opacity = "0.45";
        }
      }
      function onHEnter() {
        hoveringH = true;
        sync();
        hThumb.style.opacity = "1";
        hThumb.style.backgroundColor = COLOR_ACTIVE;
      }
      function onHLeave() {
        hoveringH = false;
        if (!scrolling) {
          sync();
          hThumb.style.backgroundColor = COLOR_IDLE;
          if (!mouseInside) hThumb.style.opacity = restOpacity;
          else hThumb.style.opacity = "0.45";
        }
      }

      /* ---- Drag support ---- */
      function makeDragger(thumb, axis) {
        let startPos = 0;
        let startScroll = 0;

        function onDown(e) {
          e.preventDefault();
          e.stopPropagation();
          startPos = axis === "v" ? e.clientY : e.clientX;
          startScroll =
            axis === "v" ? container.scrollTop : container.scrollLeft;
          thumb.style.cursor = "grabbing";
          document.body.style.cursor = "grabbing";
          document.addEventListener("mousemove", onMove);
          document.addEventListener("mouseup", onUp);
        }

        function onMove(e) {
          const delta = (axis === "v" ? e.clientY : e.clientX) - startPos;
          const cSize =
            axis === "v" ? container.clientHeight : container.clientWidth;
          const sSize =
            axis === "v" ? container.scrollHeight : container.scrollWidth;
          const startEdge = axis === "v" ? vStart : hStart;
          const endEdge = axis === "v" ? vEnd : hEnd;
          const trackLen = cSize - startEdge - endEdge;
          const thumbLen = Math.max(MIN_THUMB, (cSize / sSize) * trackLen);
          const ratio = (sSize - cSize) / (trackLen - thumbLen);
          if (axis === "v") container.scrollTop = startScroll + delta * ratio;
          else container.scrollLeft = startScroll + delta * ratio;
        }

        function onUp() {
          thumb.style.cursor = "grab";
          document.body.style.cursor = "";
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
        }

        thumb.addEventListener("mousedown", onDown);
        return () => {
          thumb.removeEventListener("mousedown", onDown);
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          document.body.style.cursor = "";
        };
      }

      const cleanDragV = makeDragger(vThumb, "v");
      const cleanDragH = makeDragger(hThumb, "h");

      container.addEventListener("scroll", onScroll, { passive: true });
      container.addEventListener("input", onScroll, { passive: true });
      container.addEventListener("mouseenter", onContainerEnter);
      container.addEventListener("mouseleave", onContainerLeave);
      vThumb.addEventListener("mouseenter", onVEnter);
      vThumb.addEventListener("mouseleave", onVLeave);
      hThumb.addEventListener("mouseenter", onHEnter);
      hThumb.addEventListener("mouseleave", onHLeave);

      sync();
      /* Layout can settle after first paint (fonts/content/parent sizing), so re-sync shortly after mount. */
      scheduleSync();
      settleTimerA = setTimeout(scheduleSync, 64);
      settleTimerB = setTimeout(scheduleSync, 180);

      /* resize 监听走模块级共享 ResizeObserver(按 target 分发) */
      observeResize(container, scheduleSync);
      observeResize(parent, scheduleSync);

      /* 内容变更 → scheduleSync:cancelAnimationFrame + rAF 天然把同一帧内的
         多次 MutationObserver 回调合并成 1 次 sync(契约由 scrollable.test.js 锁死) */
      const contentMo = new MutationObserver(() => {
        scheduleSync();
      });
      contentMo.observe(container, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["style", "class"],
      });

      window.addEventListener("resize", scheduleSync, { passive: true });

      managed.set(container, {
        cleanup() {
          container.removeEventListener("scroll", onScroll);
          container.removeEventListener("input", onScroll);
          container.removeEventListener("mouseenter", onContainerEnter);
          container.removeEventListener("mouseleave", onContainerLeave);
          vThumb.removeEventListener("mouseenter", onVEnter);
          vThumb.removeEventListener("mouseleave", onVLeave);
          hThumb.removeEventListener("mouseenter", onHEnter);
          hThumb.removeEventListener("mouseleave", onHLeave);
          cleanDragV();
          cleanDragH();
          clearTimeout(fadeTimer);
          clearTimeout(settleTimerA);
          clearTimeout(settleTimerB);
          cancelAnimationFrame(rafId);
          unobserveResize(container, scheduleSync);
          unobserveResize(parent, scheduleSync);
          contentMo.disconnect();
          window.removeEventListener("resize", scheduleSync);
          overlay.remove();
        },
      });
    }

    function detach(el) {
      const e = managed.get(el);
      if (e) {
        e.cleanup();
        managed.delete(el);
      }
    }

    /* ---- 3. Auto-attach ---- */
    document.querySelectorAll(".scrollable").forEach(attach);

    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        /* Attribute change — class added/removed on existing node */
        if (m.type === "attributes" && m.target.nodeType === 1) {
          const el = m.target;
          if (el.classList?.contains("scrollable")) attach(el);
          else detach(el);
          continue;
        }
        /* Child list changes */
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          if (n.classList?.contains("scrollable")) attach(n);
          n.querySelectorAll?.(".scrollable").forEach(attach);
        }
        for (const n of m.removedNodes) {
          if (n.nodeType !== 1) continue;
          if (n.classList?.contains("scrollable")) detach(n);
          n.querySelectorAll?.(".scrollable").forEach(detach);
        }
      }
    });
    mo.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class"],
    });

    return () => {
      document.head.removeChild(styleEl);
      mo.disconnect();
      managed.forEach((e) => e.cleanup());
      managed.clear();
      if (sharedResizeObserver) sharedResizeObserver.disconnect();
      resizeSubscribers.clear();
    };
  }, [theme, onThemeMode]);
};

export default Scrollable;

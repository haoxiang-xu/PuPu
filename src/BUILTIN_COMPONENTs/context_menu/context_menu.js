import ShadowSurface from "../material/shadow_surface";
import { useSurfaceComposite } from "../material/surface_composite";
import { SURFACE_DITHER_STYLE } from "../material/surface_dither";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "../icon/icon";
import { Z } from "../layer/z_layers";
import SlidingHighlight from "../class/sliding_highlight";

/**
 * ContextMenu — right-click menu. Original compact geometry (radius 8,
 * 4px inset, 28px rows at radius 6), with the palette family's frosted
 * surface (translucent themed color + blur) and entrance animation (panel
 * scales in from the pointer corner, rows cascade briefly).
 */

const MENU_W = 200;
const ROW_H = 28;
/* A separator is a 1px rule with 4px above and below. */
const SEPARATOR_H = 9;
/* The panel's own padding, 4px top and bottom. */
const PANEL_PADDING_Y = 8;
const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";

/* Height the menu will actually occupy.
 *
 * This used to be `items.length * 32`, which counted a 9px separator as a 32px
 * row. Every menu containing separators — the side menu's conversation menu and
 * the recipe list's, today — therefore overstated its height and flipped upward
 * earlier and further than it needed to near the bottom of the window. */
export function measureMenuHeight(items) {
  const list = items || [];
  const separators = list.filter((it) => it && it.type === "separator").length;
  const rows = list.length - separators;
  return rows * ROW_H + separators * SEPARATOR_H + PANEL_PADDING_Y;
}

export default function ContextMenu({
  visible, x, y, items, onClose, isDark, selectionKey, onEnterWithoutSelection, scrollable = false,
}) {
  const surfaceColor = isDark
    ? "color-mix(in srgb, var(--pupu-surface, rgb(30, 30, 30)) 85%, transparent)"
    : "color-mix(in srgb, var(--pupu-surface, rgb(255, 255, 255)) 90%, transparent)";
  const surface = useSurfaceComposite({
    backgroundColor: surfaceColor,
    backdropFilter: "blur(20px) saturate(130%)",
    enabled: visible,
  });
  const ref = useRef(null);
  const rowRefs = useRef([]);
  const [hoverIndex, setHoverIndex] = useState(-1);
  useEffect(() => { setHoverIndex(-1); }, [selectionKey]);

  /* double-rAF latch so the entrance animates on mount */
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    if (!visible) {
      setEntered(false);
      setHoverIndex(-1);
      return undefined;
    }
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setEntered(true));
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [visible]);

  /* items/hoverIndex snapshot for the keyboard handler */
  const kbRef = useRef({ items, hoverIndex });
  kbRef.current = { items, hoverIndex };

  useEffect(() => {
    if (!visible) return;
    const onMouseDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) onClose();
    };
    const isRowSelectable = (item) =>
      item && item.type !== "separator" && !item.disabled;
    const onKey = (e) => {
      if (e.key === "Escape") {
        /* The menu is the topmost surface but not a Modal, so it is not on
         * the modal stack — without stopping here, the same keypress reaches
         * the Modal's window listener and closes the whole modal underneath
         * the menu too. */
        e.stopPropagation();
        onClose();
        return;
      }
      const { items: its, hoverIndex: idx } = kbRef.current;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const delta = e.key === "ArrowDown" ? 1 : -1;
        const total = its.length;
        if (!total) return;
        let next = idx;
        for (let step = 0; step < total; step += 1) {
          next =
            next < 0
              ? delta > 0
                ? 0
                : total - 1
              : (next + delta + total) % total;
          if (isRowSelectable(its[next])) {
            setHoverIndex(next);
            if (scrollable) rowRefs.current[next]?.scrollIntoView?.({ block: "nearest" });
            return;
          }
        }
        return;
      }
      if (e.key === "Enter") {
        const item = its[idx];
        if (isRowSelectable(item)) {
          e.preventDefault();
          item.onClick?.();
          onClose();
        } else if (onEnterWithoutSelection) {
          e.preventDefault();
          onEnterWithoutSelection();
        }
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [visible, onClose, onEnterWithoutSelection, scrollable]);

  if (!visible) return null;

  const border = "1px solid var(--pupu-border-mid)";
  const shadow = isDark
    ? "0 8px 32px rgba(0,0,0,0.65), 0 2px 8px rgba(0,0,0,0.4)"
    : "0 8px 32px rgba(0,0,0,0.12), 0 2px 8px rgba(0,0,0,0.08)";

  const screenW = window.innerWidth;
  const screenH = window.innerHeight;
  const menuH = measureMenuHeight(items);
  const maxHeight = Math.max(0, screenH - 16);
  const needsScroll = scrollable && menuH > maxHeight;
  const left = Math.min(x, screenW - MENU_W - 8);
  const top = Math.min(y, screenH - (needsScroll ? maxHeight : menuH) - 8);
  /* grow away from the pointer: origin follows which corner we open from */
  const originX = left < x ? "right" : "left";
  const originY = top < y ? "bottom" : "top";

  return createPortal(
    <ShadowSurface
      ref={ref}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: "fixed",
        top,
        left,
        zIndex: Z.POPOVER,
        backgroundColor: surfaceColor,
        ...SURFACE_DITHER_STYLE,
        backdropFilter: "blur(20px) saturate(130%)",
        WebkitBackdropFilter: "blur(20px) saturate(130%)",
        ...surface.style,
        border,
        borderRadius: 8,
        boxShadow: shadow,
        padding: 4,
        minWidth: MENU_W,
        ...(needsScroll ? { maxHeight, overflowY: "auto", boxSizing: "border-box" } : {}),
        userSelect: "none",
        opacity: entered ? 1 : 0,
        transform: entered ? "none" : "scale(0.96)",
        transformOrigin: `${originY} ${originX}`,
        transition: `opacity 140ms ease, transform 180ms ${EASE_OUT}`,
      }}
      onMouseLeave={() => setHoverIndex(-1)}
    >
      {surface.definition}
      {/* one hover pill gliding between rows (red over danger rows) */}
      <SlidingHighlight
        refs={rowRefs}
        index={hoverIndex}
        color={
          items[hoverIndex]?.danger
            ? isDark
              ? "rgba(220,50,50,0.15)"
              : "rgba(220,50,50,0.08)"
            : isDark
              ? "rgba(255,255,255,0.07)"
              : "rgba(0,0,0,0.05)"
        }
        borderRadius={6}
        measureKey={items.length}
      />
      {items.map((item, i) => {
        if (item.type === "separator") {
          return (
            <div
              key={`sep-${i}`}
              style={{
                height: 1,
                margin: "4px 0",
                backgroundColor: isDark
                  ? "rgba(255,255,255,0.06)"
                  : "rgba(0,0,0,0.06)",
              }}
            />
          );
        }
        return (
          <MenuRow
            key={`item-${i}`}
            item={item}
            isDark={isDark}
            onClose={onClose}
            entered={entered}
            delayMs={30 + i * 22}
            refCallback={(el) => {
              rowRefs.current[i] = el;
            }}
            onHover={() => {
              if (!item.disabled) setHoverIndex(i);
            }}
          />
        );
      })}
    </ShadowSurface>,
    document.body,
  );
}

function MenuRow({ item, isDark, onClose, entered, delayMs, refCallback, onHover }) {
  const textColor = item.danger
    ? isDark
      ? "rgba(255,100,100,0.9)"
      : "rgba(180,30,30,0.9)"
    : isDark
      ? "rgba(255,255,255,0.85)"
      : "rgba(0,0,0,0.80)";

  return (
    <div
      ref={refCallback}
      onMouseEnter={onHover}
      onClick={() => {
        if (item.disabled) return;
        item.onClick?.();
        onClose();
      }}
      style={{
        position: "relative",
        display: "flex",
        alignItems: "center",
        gap: 10,
        height: ROW_H,
        padding: "0 10px",
        borderRadius: 6,
        color: textColor,
        fontSize: 13,
        cursor: item.disabled ? "not-allowed" : "pointer",
        opacity: item.disabled ? 0.5 : entered ? 1 : 0,
        transform: entered ? "translateY(0)" : "translateY(-6px)",
        transition: `transform 160ms cubic-bezier(0.22,1,0.36,1) ${delayMs}ms, opacity 150ms linear ${delayMs}ms`,
      }}
    >
      {item.prefix_icon && (
        <Icon
          src={item.prefix_icon}
          color={textColor}
          style={{
            position: "relative",
            zIndex: 1,
            width: 12,
            height: 12,
            opacity: 0.6,
          }}
        />
      )}
      {/* Context menus carry no leading icons (Apple-style menus are text
          only), so `item.icon` is ignored. A small `prefix_icon` marker and the
          trailing chevron / shortcut still draw, because they carry meaning. */}
      <span
        style={{
          position: "relative",
          zIndex: 1,
          flex: 1,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {item.label}
      </span>
      {(item.trail || item.trail_icon) && (
        <span
          style={{
            position: "relative",
            zIndex: 1,
            flexShrink: 0,
            marginLeft: 10,
            display: "inline-flex",
            alignItems: "center",
            gap: 2,
            fontSize: 11,
            opacity: 0.55,
            fontFamily: "ui-monospace, Menlo, monospace",
            whiteSpace: "nowrap",
          }}
        >
          {item.trail_icon && (
            <Icon
              src={item.trail_icon}
              color={textColor}
              style={{ width: 11, height: 11 }}
            />
          )}
          {item.trail}
        </span>
      )}
    </div>
  );
}

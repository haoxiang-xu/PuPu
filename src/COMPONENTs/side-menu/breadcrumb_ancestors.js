import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";

/* The sidebar clips its contents and the titlebar is draggable. Anchor
   to the trigger in viewport coordinates, outside both stacking contexts. */
export default function BreadcrumbAncestors({ anchor, ancestors, startAtEnd, onClose }) {
  const menu = useRef(null);
  const [active, setActive] = useState(startAtEnd ? ancestors.length - 1 : 0);

  useLayoutEffect(() => {
    const panel = menu.current;
    const rect = anchor.getBoundingClientRect();
    panel.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - panel.offsetWidth - 8))}px`;
    panel.style.top = `${Math.max(8, Math.min(rect.bottom + 5, window.innerHeight - panel.offsetHeight - 8))}px`;
    const outside = (event) => {
      if (!panel.contains(event.target) && !anchor.contains(event.target)) onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("resize", onClose);
    };
  }, [anchor, onClose]);

  useLayoutEffect(() => {
    menu.current.children[active]?.focus();
  }, [active]);

  const onKeyDown = (event) => {
    const { key } = event;
    if (key === "Tab") {
      onClose();
      anchor.focus();
      return;
    }
    if (!["Escape", "Enter", "ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "Escape") {
      onClose();
      anchor.focus();
    } else if (key === "Enter") {
      menu.current.children[active]?.click();
    } else if (key === "Home" || key === "End") {
      setActive(key === "Home" ? 0 : ancestors.length - 1);
    } else {
      const delta = key === "ArrowUp" ? -1 : 1;
      setActive((active + delta + ancestors.length) % ancestors.length);
    }
  };

  return createPortal(
    <div
      ref={menu}
      role="menu"
      aria-label={anchor.getAttribute("aria-label")}
      onKeyDown={onKeyDown}
      style={{
        position: "fixed",
        zIndex: Z.POPOVER,
        WebkitAppRegion: "no-drag",
        background: "var(--pupu-surface)",
        color: "var(--pupu-text)",
        boxShadow: "0 4px 18px rgba(0,0,0,0.2), 0 1px 4px rgba(0,0,0,0.08)",
        borderRadius: 10,
        padding: 4,
        width: "max-content",
        minWidth: 154,
        maxWidth: "min(310px, 90vw)",
        maxHeight: "calc(100vh - 16px)",
        boxSizing: "border-box",
        overflowY: "auto",
      }}
    >
      {ancestors.map((item, index) => (
        <button
          key={item.key}
          type="button"
          role="menuitem"
          tabIndex={-1}
          aria-label={item.ariaLabel || item.label}
          aria-disabled={!item.onClick || undefined}
          title={item.label}
          onMouseEnter={() => setActive(index)}
          onClick={() => {
            if (!item.onClick) return;
            onClose();
            anchor.focus();
            item.onClick();
          }}
          style={{
            display: "block",
            textAlign: "left",
            width: "100%",
            padding: "7px 10px",
            font: "inherit",
            fontSize: 13,
            color: "inherit",
            border: 0,
            borderRadius: 6,
            outline: "none",
            background: active === index ? "color-mix(in srgb, var(--pupu-text) 12%, transparent)" : "transparent",
            cursor: item.onClick ? "pointer" : "default",
            opacity: item.onClick ? 1 : 0.55,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {item.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}

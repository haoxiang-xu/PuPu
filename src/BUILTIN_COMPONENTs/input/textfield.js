import ShadowSurface from "../material/shadow_surface";
import { useSurfaceComposite } from "../material/surface_composite";
import { SURFACE_DITHER_STYLE } from "../material/surface_dither";
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

/* { Contexts } -------------------------------------------------------------------------------------------------------------- */
import { ConfigContext } from "../../CONTAINERs/config/context";
/* { Contexts } -------------------------------------------------------------------------------------------------------------- */

/**
 * FloatingTextField — auto-expanding multi-line input.
 *
 * Props:
 *   value / set_value      – controlled text
 *   min_rows               – initial visible rows (default 1)
 *   max_display_rows       – rows before scroll kicks in (default Infinity → no cap)
 *   style                  – override fontSize, lineHeight, borderRadius, backgroundColor, padding, width, …
 *   placeholder            – placeholder text shown when empty
 *   disabled               – disables the field
 *   content_section        – React node rendered at left (floats up like a label when text is entered)
 *   above_section          – optional in-flow node capping the field box (e.g. a docked
 *                            notice banner); the floated content section rises above it
 *   functional_section     – React node rendered at bottom-right (e.g. send button)
 *   on_focus / on_blur     – callbacks
 *   on_key_down            – keyDown handler (e.g. Shift+Enter)
 *   textarea_ref           – optional external ref for the <textarea>
 *   aria_label             – stable accessible name for automation/screen readers
 */
const FloatingTextField = ({
  value,
  set_value = () => {},
  min_rows = 1,
  max_display_rows = Infinity,
  style,
  placeholder,
  disabled = false,
  content_section,
  above_section = null,
  functional_section,
  force_content_active = false,
  /* Optional text-mirror overlay: when provided, the textarea's own text is
   * rendered transparent (caret/selection stay native) and a pixel-synced
   * mirror div renders `overlay_render(value)` instead — letting callers dye
   * arbitrary inline ranges (e.g. slash-command tokens) as pills without
   * giving up the native textarea (IME, undo, selection, auto-height).
   * During IME composition the mirror hides and the textarea text is
   * restored, so composing text is always natively visible. */
  overlay_render = null,
  on_focus = () => {},
  on_blur = () => {},
  on_key_down = () => {},
  textarea_ref,
  aria_label,
}) => {
  const { theme, onThemeMode } = useContext(ConfigContext);
  const isDark = onThemeMode === "dark_mode";
  const tf = theme?.textfield || {};

  /* ---- resolved design tokens ---- */
  const fontSize = style?.fontSize || tf.fontSize || 16;
  const lineHeight = style?.lineHeight || tf.lineHeight || 1.5;
  const fontFamily =
    style?.fontFamily || theme?.font?.fontFamily || "Jost, sans-serif";
  const borderRadius = style?.borderRadius ?? tf.borderRadius ?? 7;
  /* borderRadius may be a per-corner CSS string; the scrollbar track only
     needs one numeric inset, so it takes the largest corner. */
  const scrollbarEdgeRadius = Math.max(
    6,
    ...(typeof borderRadius === "number"
      ? [borderRadius]
      : (String(borderRadius).match(/\d+(?:\.\d+)?/g) || [7]).map(Number)),
  );
  const bg =
    style?.backgroundColor ??
    tf.backgroundColor ??
    (isDark ? "rgba(30,30,30,0.95)" : "rgba(255,255,255,0.95)");
  const border =
    style?.border || tf.border || "1px solid var(--pupu-border-mid)";
  const shadow =
    style?.boxShadow ||
    tf.boxShadow ||
    (isDark
      ? "0 4px 24px rgba(0,0,0,0.5), 0 1px 3px rgba(0,0,0,0.3)"
      : "0 4px 24px rgba(0,0,0,0.08), 0 1px 3px rgba(0,0,0,0.06)");
  const shadowFocus =
    style?.boxShadowFocus ||
    tf.boxShadowFocus ||
    (isDark
      ? "0 12px 36px rgba(0,0,0,0.55), 0 3px 8px rgba(0,0,0,0.35)"
      : "0 12px 36px rgba(0,0,0,0.10), 0 3px 8px rgba(0,0,0,0.06)");
  const padding = style?.padding ?? tf.padding ?? 12;
  const baseColor = style?.color || theme?.color || (isDark ? "#CCC" : "#222");
  const backdropFilter = style?.backdropFilter || tf.backdropFilter || null;

  const surface = useSurfaceComposite({ backgroundColor: bg, backdropFilter });

  /* ---- parse border width so we can flush the scrollbar to the outer edge ---- */
  const borderWidth = parseInt(border, 10) || 1;

  const lineHeightPx = Math.round(fontSize * lineHeight);

  /* ---- state ---- */
  const [internalValue, setInternalValue] = useState("");
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [composing, setComposing] = useState(false);
  const defaultRef = useRef(null);
  const taRef = textarea_ref || defaultRef;
  const overlayRef = useRef(null);
  const funcRef = useRef(null);
  const [funcWidth, setFuncWidth] = useState(0);
  const [funcHeight, setFuncHeight] = useState(0);
  const contentRef = useRef(null);
  const [contentSectionH, setContentSectionH] = useState(0);

  const isControlled = value !== undefined;
  const currentValue = isControlled ? String(value ?? "") : internalValue;
  const hasValue = currentValue.length > 0;

  /* ---- measure functional section width & height ---- */
  useEffect(() => {
    if (!funcRef.current) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        setFuncWidth(Math.ceil(e.contentRect.width));
        setFuncHeight(Math.ceil(e.contentRect.height));
      }
    });
    ro.observe(funcRef.current);
    return () => ro.disconnect();
  }, [functional_section]);

  /* ---- measure content section height ---- */
  useEffect(() => {
    if (!contentRef.current) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries)
        setContentSectionH(Math.ceil(e.contentRect.height));
    });
    ro.observe(contentRef.current);
    return () => ro.disconnect();
  }, [content_section]);

  /* ---- above-section presence as an explicit ON/OFF state ----
     ON is immediate; OFF is debounced so a cap that closes and is replaced
     right away never flickers the layout off. While ON, the cap height is
     tracked live: the rest position is wrapper-anchored, and the wrapper's
     top edge rises exactly as the cap grows, so only a live offset keeps
     the resting content section visually stationary through the cap's
     enter/exit animation. The floated position is a constant above the
     wrapper top and never depends on this offset. Once the cap settles the
     value stops changing, so clicking or focusing the field never
     re-derives anything. */
  const aboveRef = useRef(null);
  const [aboveOn, setAboveOn] = useState(false);
  const [aboveOffsetH, setAboveOffsetH] = useState(0);
  const abovePresent = above_section != null;
  useEffect(() => {
    if (abovePresent) {
      setAboveOn(true);
      return undefined;
    }
    const timer = setTimeout(() => {
      setAboveOn(false);
      setAboveOffsetH(0);
    }, 400);
    return () => clearTimeout(timer);
  }, [abovePresent]);
  useEffect(() => {
    if (!aboveOn || !aboveRef.current) return undefined;
    const el = aboveRef.current;
    setAboveOffsetH(Math.ceil(el.getBoundingClientRect().height));
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) setAboveOffsetH(Math.ceil(e.contentRect.height));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [aboveOn]);

  /* ---- compute height ---- */
  const minH = min_rows * lineHeightPx + padding * 2;
  const maxH =
    max_display_rows < Infinity
      ? max_display_rows * lineHeightPx + padding * 2
      : Infinity;

  /* Use a hidden measurement div to get the actual content height */
  const measureRef = useRef(null);
  const [contentHeight, setContentHeight] = useState(minH);
  const currentValueRef = useRef(currentValue);
  currentValueRef.current = currentValue;

  const measure = useCallback(() => {
    if (!measureRef.current) return;
    /* The measure div mirrors the textarea exactly */
    measureRef.current.style.width = taRef.current?.clientWidth
      ? taRef.current.clientWidth + "px"
      : "100%";
    measureRef.current.textContent =
      currentValueRef.current + "\n"; /* trailing newline to account for last empty line */
    const raw = measureRef.current.scrollHeight;
    const clamped = Math.max(
      minH,
      Math.min(raw, maxH === Infinity ? raw : maxH),
    );
    setContentHeight(clamped);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [minH, maxH]);

  const measureFnRef = useRef(measure);
  measureFnRef.current = measure;

  /* Re-measure when value or dimension constraints change, before paint, so
     an emptied field never shows a frame at its old height. Emptying (a sent
     draft) snaps the height instead of easing it: easing a single-line field
     down leaves its text riding the shrinking box for a moment. */
  const prevValueRef = useRef(currentValue);
  const [snapHeight, setSnapHeight] = useState(false);
  useLayoutEffect(() => {
    const cleared = currentValue === "" && prevValueRef.current !== "";
    prevValueRef.current = currentValue;
    setSnapHeight(cleared);
    measure();
  }, [currentValue, measure]);

  /* Re-measure on resize — observer created once, reads latest measure via ref */
  useEffect(() => {
    if (!taRef.current) return;
    const ro = new ResizeObserver(() => measureFnRef.current());
    ro.observe(taRef.current);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shouldScroll = maxH !== Infinity && contentHeight >= maxH;

  /* ---- content section "active" = floated above the input ---- */
  const contentActive = force_content_active || hasValue || focused;

  /* If min_rows > 1, the content section rests at the first-line center, else vertically centered.
     Positions are relative to the field-box sub-wrapper, so the rest
     position is a constant that any in-flow above_section can never
     disturb; the floated position lifts past the cap's live height so the
     content section always rises above it. */
  const contentRestTop = min_rows > 1 ? padding + lineHeightPx / 2 : minH / 2;
  const contentFloatedTop =
    -(contentSectionH + padding) - (aboveOn ? aboveOffsetH : 0);
  /* left offset that matches the vertical gap (top edge of content section to container top) */
  const contentRestLeft =
    contentSectionH > 0 ? contentRestTop - contentSectionH / 2 : padding;

  const overlayActive = typeof overlay_render === "function" && !composing;
  /* The mirror follows the textarea's scroll after every render, not only
     on scroll events: it remounts when an IME composition ends, and a
     remounted mirror would otherwise sit at the top while the caret is at
     the bottom of a long draft. */
  useLayoutEffect(() => {
    if (overlayRef.current && taRef.current) {
      overlayRef.current.scrollTop = taRef.current.scrollTop;
    }
  });

  /* `padding` in `style` is meant for the textarea's inner padding (already applied
   * via the resolved `padding` token below). Strip it from the outer-wrapper spread
   * so it doesn't double-up as an outer indent that pushes the visible field inward. */
  /* strip tokens that are consumed by inner elements: `padding` becomes the
   * textarea's inner padding, and `backdropFilter` belongs to the main
   * container only — leaking it onto this outer wrapper would make it a
   * backdrop root, silently breaking backdrop-filter on anything rendered
   * in content_section (e.g. the frosted attach pill). */
  const {
    padding: _outer_padding_ignored,
    backdropFilter: _outer_backdrop_ignored,
    boxShadow: _outer_shadow_ignored,
    boxShadowFocus: _outer_shadow_focus_ignored,
    /* backgroundColor is the main container's surface (`bg` token); painting
       it on the wrapper too was invisible while the box filled the wrapper,
       but an in-flow above_section would sit on a double-tinted ground. */
    backgroundColor: _outer_background_ignored,
    ...outer_style
  } = style || {};

  return (
    <div
      style={{
        position: "relative",
        width: outer_style?.width || "100%",
        opacity: disabled ? 0.5 : 1,
        cursor: disabled ? "not-allowed" : "text",
        ...outer_style,
      }}
      onClick={() => {
        if (disabled) return;
        if (taRef.current) taRef.current.focus();
      }}
    >
      {/* ── Above section (in-flow cap, e.g. a docked notice banner) ── */}
      {above_section && (
        <div ref={aboveRef} style={{ position: "relative", zIndex: 2 }}>
          {above_section}
        </div>
      )}

      {/* ── Field box sub-wrapper: the positioning context for the floated
             content section, so its rest coordinates stay box-relative and
             immune to the cap's in-flow height. ── */}
      <div style={{ position: "relative" }}>

      {/* ── Main container ── */}
      <ShadowSurface
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          position: "relative",
          boxSizing: "border-box",
          backgroundColor: bg,
          ...SURFACE_DITHER_STYLE,
          ...(backdropFilter
            ? {
                backdropFilter,
                WebkitBackdropFilter: backdropFilter,
              }
            : {}),
          ...surface.style,
          border,
          borderRadius,
          boxShadow: hovered || focused ? shadowFocus : shadow,
          transition: snapHeight
            ? "box-shadow 0.3s ease, border-radius 0.26s cubic-bezier(0.32, 0.72, 0, 1)"
            : "box-shadow 0.3s ease, border-radius 0.26s cubic-bezier(0.32, 0.72, 0, 1), height 0.25s cubic-bezier(0.4, 0, 0.2, 1)",
          height: contentHeight,
          overflow: "hidden",
        }}
      >
        {surface.definition}
        {/* ── Hidden measurement div ── */}
        <div
          ref={measureRef}
          aria-hidden="true"
          style={{
            position: "absolute",
            visibility: "hidden",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            boxSizing: "border-box",
            fontFamily,
            fontSize,
            lineHeight,
            padding,
            paddingRight: padding + funcWidth + 8,
            width: "100%",
            pointerEvents: "none",
          }}
        />

        {/* ── Textarea ── */}
        <textarea
          ref={taRef}
          aria-label={aria_label}
          disabled={disabled}
          value={currentValue}
          placeholder={
            !content_section || contentActive ? placeholder : undefined
          }
          onChange={(e) => {
            const v = e.target.value;
            if (isControlled) set_value(v, e);
            else setInternalValue(v);
          }}
          onFocus={() => {
            setFocused(true);
            on_focus();
          }}
          onBlur={() => {
            setFocused(false);
            on_blur();
          }}
          onKeyDown={on_key_down}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onScroll={(e) => {
            if (overlayRef.current)
              overlayRef.current.scrollTop = e.target.scrollTop;
          }}
          className={shouldScroll ? "scrollable" : undefined}
          data-sb-edge={scrollbarEdgeRadius}
          data-sb-wall={4}
          data-sb-edge-top={scrollbarEdgeRadius}
          data-sb-edge-bottom={Math.max(
            scrollbarEdgeRadius,
            funcHeight > 0 ? funcHeight + padding + 12 : 0,
          )}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: shouldScroll ? -borderWidth : 0,
            /* No bottom reserve in EITHER state: paddingRight already keeps
             * every text line clear of the functional section horizontally,
             * so lifting the textarea above it when scrollable (as this used
             * to do) only created an inconsistent bottom padding (#161). */
            bottom: 0,
            boxSizing: "border-box",
            fontFamily,
            fontSize,
            lineHeight:
              contentHeight <= minH && min_rows === 1
                ? contentHeight - 2 + "px"
                : lineHeight,
            color: overlayActive ? "transparent" : baseColor,
            caretColor: baseColor,
            background: "transparent",
            border: "none",
            outline: "none",
            resize: "none",
            paddingTop: contentHeight <= minH && min_rows === 1 ? 0 : padding,
            paddingBottom:
              contentHeight <= minH && min_rows === 1 ? 0 : padding,
            paddingLeft: padding,
            paddingRight: padding + funcWidth + 8,
            margin: 0,
            overflow: shouldScroll ? "auto" : "hidden",
            /* keep the caret/selection layer above the mirror */
            zIndex: 1,
          }}
        />

        {/* ── Text-mirror overlay (dyed inline ranges; behind the textarea) ── */}
        {overlayActive && (
          <div
            ref={overlayRef}
            aria-hidden="true"
            data-textfield-overlay=""
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: shouldScroll ? -borderWidth : 0,
              bottom: 0,
              boxSizing: "border-box",
              /* pixel-sync with the textarea — same tokens, same box */
              fontFamily,
              fontSize,
              lineHeight:
                contentHeight <= minH && min_rows === 1
                  ? contentHeight - 2 + "px"
                  : lineHeight,
              color: baseColor,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              overflowWrap: "break-word",
              paddingTop:
                contentHeight <= minH && min_rows === 1 ? 0 : padding,
              paddingBottom:
                contentHeight <= minH && min_rows === 1 ? 0 : padding,
              paddingLeft: padding,
              paddingRight: padding + funcWidth + 8,
              margin: 0,
              overflow: "hidden",
              pointerEvents: "none",
              zIndex: 0,
            }}
          >
            {overlay_render(currentValue)}
            {/* A textarea gives a draft ending in a newline its empty last
                line; pre-wrap text does not, which left the mirror one line
                short of the textarea's scroll range. */}
            {"\n"}
          </div>
        )}

        {/* ── Functional section (bottom-right) ── */}
        {functional_section && (
          <div
            ref={funcRef}
            style={{
              position: "absolute",
              right:
                min_rows === 1 && contentHeight <= minH && funcHeight > 0
                  ? (contentHeight - funcHeight) / 2 - 1
                  : padding,
              bottom:
                min_rows === 1 && contentHeight <= minH && funcHeight > 0
                  ? (contentHeight - funcHeight) / 2 - 1
                  : padding,
              display: "flex",
              alignItems: "center",
              gap: 4,
              pointerEvents: "auto",
              zIndex: 2,
              transition:
                "bottom 0.25s cubic-bezier(0.4, 0, 0.2, 1), right 0.25s cubic-bezier(0.4, 0, 0.2, 1)",
            }}
          >
            {functional_section}
          </div>
        )}
      </ShadowSurface>

      {/* ── Content section (floating label-like) ── */}
      {content_section && (
        <div
          ref={contentRef}
          onMouseDown={(e) => {
            e.stopPropagation();
            if (e.target === e.currentTarget) {
              e.preventDefault();
            }
          }}
          onClick={(e) => e.stopPropagation()}
          onFocus={(e) => e.stopPropagation()}
          onBlur={(e) => e.stopPropagation()}
          style={{
            position: "absolute",
            left: contentActive ? 0 : contentRestLeft,
            top: contentActive ? contentFloatedTop : contentRestTop,
            transform: contentActive ? "translateY(0)" : "translateY(-50%)",
            opacity: 1,
            pointerEvents: "auto",
            userSelect: "none",
            WebkitUserSelect: "none",
            transition: "all 0.22s cubic-bezier(0.4, 0, 0.2, 1)",
            zIndex: 3,
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          {content_section}
        </div>
      )}
      </div>
    </div>
  );
};

/* ── TextField ───────────────────────────────────────────────────────────────── */
/**
 * Ghost-style multi-line input — transparent background, faint border.
 * On hover / focus the background scales from center (same animation as Button)
 * and the border disappears.  Same props as FloatingTextField.
 */
const TextField = ({
  value,
  set_value = () => {},
  min_rows = 1,
  max_display_rows = Infinity,
  style,
  placeholder,
  disabled = false,
  content_section,
  functional_section,
  on_focus = () => {},
  on_blur = () => {},
  on_key_down = () => {},
  textarea_ref,
  aria_label,
}) => {
  const { theme, onThemeMode } = useContext(ConfigContext);
  const isDark = onThemeMode === "dark_mode";
  const tf = theme?.textfield || {};

  /* ── design tokens ── */
  const fontSize = style?.fontSize || tf.fontSize || 16;
  const lineHeight = style?.lineHeight || tf.lineHeight || 1.5;
  const fontFamily =
    style?.fontFamily || theme?.font?.fontFamily || "Jost, sans-serif";
  const borderRadius = style?.borderRadius || tf.borderRadius || 7;
  /* borderRadius may be a per-corner CSS string; the scrollbar track only
     needs one numeric inset, so it takes the largest corner. */
  const scrollbarEdgeRadius = Math.max(
    6,
    ...(typeof borderRadius === "number"
      ? [borderRadius]
      : (String(borderRadius).match(/\d+(?:\.\d+)?/g) || [7]).map(Number)),
  );
  const baseColor = style?.color || theme?.color || (isDark ? "#CCC" : "#222");
  const padding = style?.padding ?? tf.padding ?? 12;

  /* ghost-specific tokens */
  const hoverBg = isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.05)";
  const activeBg = isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.05)";
  const faintBorder = isDark
    ? "1px solid rgba(255,255,255,0.08)"
    : "1px solid rgba(0,0,0,0.12)";
  /* Opt-in: a caller that fills the field itself can ask for no resting
     outline. Kept off the wrapper, which takes the rest of `style`.
     `restFill` gives the field a solid background and keeps it still: no
     fill and no border change on hover or focus (the caret marks focus). */
  /* `padding` is the textarea's inner padding (read into `padding` below), as
     in FloatingTextField: on the wrapper too it inset the field and pushed a
     full-width field past its container's right edge by twice the padding. */
  const { restBorder, restFill, padding: _outer_padding_ignored, ...outerStyle } = style || {};

  const lineHeightPx = Math.round(fontSize * lineHeight);

  /* ── state ── */
  const [internalValue, setInternalValue] = useState("");
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const defaultRef = useRef(null);
  const taRef = textarea_ref || defaultRef;
  const funcRef = useRef(null);
  const [funcWidth, setFuncWidth] = useState(0);
  const [funcHeight, setFuncHeight] = useState(0);
  const contentRef = useRef(null);
  const [contentSectionH, setContentSectionH] = useState(0);

  const isControlled = value !== undefined;
  const currentValue = isControlled ? String(value ?? "") : internalValue;
  const hasValue = currentValue.length > 0;

  const showBg = hovered || focused;
  const showFill = restFill === undefined ? showBg : false;

  /* ── measure functional section ── */
  useEffect(() => {
    if (!funcRef.current) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        setFuncWidth(Math.ceil(e.contentRect.width));
        setFuncHeight(Math.ceil(e.contentRect.height));
      }
    });
    ro.observe(funcRef.current);
    return () => ro.disconnect();
  }, [functional_section]);

  /* ── measure content section ── */
  useEffect(() => {
    if (!contentRef.current) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries)
        setContentSectionH(Math.ceil(e.contentRect.height));
    });
    ro.observe(contentRef.current);
    return () => ro.disconnect();
  }, [content_section]);

  /* ── compute height ── */
  const minH = min_rows * lineHeightPx + padding * 2;
  const maxH =
    max_display_rows < Infinity
      ? max_display_rows * lineHeightPx + padding * 2
      : Infinity;

  const measureRef = useRef(null);
  const [contentHeight, setContentHeight] = useState(minH);
  const currentValueRef = useRef(currentValue);
  currentValueRef.current = currentValue;

  const measure = useCallback(() => {
    if (!measureRef.current) return;
    measureRef.current.style.width = taRef.current?.clientWidth
      ? taRef.current.clientWidth + "px"
      : "100%";
    measureRef.current.textContent = currentValueRef.current + "\n";
    const raw = measureRef.current.scrollHeight;
    const clamped = Math.max(
      minH,
      Math.min(raw, maxH === Infinity ? raw : maxH),
    );
    setContentHeight(clamped);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [minH, maxH]);

  const measureFnRef = useRef(measure);
  measureFnRef.current = measure;

  /* Same as FloatingTextField: measure before paint, snap when emptied. */
  const prevValueRef = useRef(currentValue);
  const [snapHeight, setSnapHeight] = useState(false);
  useLayoutEffect(() => {
    const cleared = currentValue === "" && prevValueRef.current !== "";
    prevValueRef.current = currentValue;
    setSnapHeight(cleared);
    measure();
  }, [currentValue, measure]);

  /* Re-measure on resize — observer created once, reads latest measure via ref */
  useEffect(() => {
    if (!taRef.current) return;
    const ro = new ResizeObserver(() => measureFnRef.current());
    ro.observe(taRef.current);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shouldScroll = maxH !== Infinity && contentHeight >= maxH;

  const contentActive = hasValue || focused;
  const contentRestTop = min_rows > 1 ? padding + lineHeightPx / 2 : minH / 2;
  const contentFloatedTop = -(contentSectionH + padding);
  const contentRestLeft =
    contentSectionH > 0 ? contentRestTop - contentSectionH / 2 : padding;

  return (
    <div
      style={{
        position: "relative",
        width: style?.width || "100%",
        opacity: disabled ? 0.5 : 1,
        cursor: disabled ? "not-allowed" : "text",
        ...outerStyle,
      }}
      onClick={() => {
        if (disabled) return;
        if (taRef.current) taRef.current.focus();
      }}
    >
      {/* ── Main container ── */}
      <div
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          position: "relative",
          boxSizing: "border-box",
          backgroundColor: restFill ?? "transparent",
          border: showBg && restFill === undefined ? "1px solid transparent" : (restBorder ?? faintBorder),
          borderRadius,
          transition:
            snapHeight
              ? "border 0.2s ease"
              : "border 0.2s ease, height 0.25s cubic-bezier(0.4, 0, 0.2, 1)",
          height: contentHeight,
          overflow: "hidden",
        }}
      >
        {/* ── Hover / focus background (scales from center) ── */}
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            inset: 0,
            borderRadius,
            backgroundColor: focused ? activeBg : hoverBg,
            transform: showFill ? "scale(1)" : "scale(0.5, 0)",
            opacity: showFill ? 1 : 0,
            transition: showFill
              ? "transform 0.25s cubic-bezier(0.2, 0.9, 0.3, 1.0), opacity 0.18s ease"
              : "transform 0.2s cubic-bezier(0.4, 0, 1, 1), opacity 0.15s ease",
            pointerEvents: "none",
            zIndex: 0,
          }}
        />

        {/* ── Hidden measurement div ── */}
        <div
          ref={measureRef}
          aria-hidden="true"
          style={{
            position: "absolute",
            visibility: "hidden",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            boxSizing: "border-box",
            fontFamily,
            fontSize,
            lineHeight,
            padding,
            paddingRight: padding + funcWidth + 8,
            width: "100%",
            pointerEvents: "none",
          }}
        />

        {/* ── Textarea ── */}
        <textarea
          ref={taRef}
          aria-label={aria_label}
          disabled={disabled}
          value={currentValue}
          placeholder={
            !content_section || contentActive ? placeholder : undefined
          }
          onChange={(e) => {
            const v = e.target.value;
            if (isControlled) set_value(v, e);
            else setInternalValue(v);
          }}
          onFocus={() => {
            setFocused(true);
            on_focus();
          }}
          onBlur={() => {
            setFocused(false);
            on_blur();
          }}
          onKeyDown={on_key_down}
          className={shouldScroll ? "scrollable" : undefined}
          data-sb-edge={scrollbarEdgeRadius}
          data-sb-wall={4}
          data-sb-edge-top={scrollbarEdgeRadius}
          data-sb-edge-bottom={Math.max(
            scrollbarEdgeRadius,
            funcHeight > 0 ? funcHeight + padding + 12 : 0,
          )}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            /* Same as FloatingTextField: paddingRight already clears the
             * functional section on every line, so no bottom reserve when
             * scrollable — a reserve here made the two states' bottom
             * padding inconsistent (#161). */
            bottom: 0,
            boxSizing: "border-box",
            fontFamily,
            fontSize,
            lineHeight:
              contentHeight <= minH && min_rows === 1
                ? contentHeight - 2 + "px"
                : lineHeight,
            color: baseColor,
            caretColor: baseColor,
            background: "transparent",
            border: "none",
            outline: "none",
            resize: "none",
            paddingTop: contentHeight <= minH && min_rows === 1 ? 0 : padding,
            paddingBottom:
              contentHeight <= minH && min_rows === 1 ? 0 : padding,
            paddingLeft: padding,
            paddingRight: padding + funcWidth + 8,
            margin: 0,
            overflow: shouldScroll ? "auto" : "hidden",
            zIndex: 1,
          }}
        />

        {/* ── Functional section (bottom-right) ── */}
        {functional_section && (
          <div
            ref={funcRef}
            style={{
              position: "absolute",
              right:
                min_rows === 1 && contentHeight <= minH && funcHeight > 0
                  ? (contentHeight - funcHeight) / 2 - 1
                  : padding,
              bottom:
                min_rows === 1 && contentHeight <= minH && funcHeight > 0
                  ? (contentHeight - funcHeight) / 2 - 1
                  : padding,
              display: "flex",
              alignItems: "center",
              gap: 4,
              pointerEvents: "auto",
              zIndex: 2,
              transition:
                "bottom 0.25s cubic-bezier(0.4, 0, 0.2, 1), right 0.25s cubic-bezier(0.4, 0, 0.2, 1)",
            }}
          >
            {functional_section}
          </div>
        )}
      </div>

      {/* ── Content section (floating label-like) ── */}
      {content_section && (
        <div
          ref={contentRef}
          onMouseDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
          }}
          onClick={(e) => e.stopPropagation()}
          onFocus={(e) => e.stopPropagation()}
          onBlur={(e) => e.stopPropagation()}
          style={{
            position: "absolute",
            left: contentActive ? 0 : contentRestLeft,
            top: contentActive ? contentFloatedTop : contentRestTop,
            transform: contentActive ? "translateY(0)" : "translateY(-50%)",
            opacity: 1,
            pointerEvents: "auto",
            userSelect: "none",
            WebkitUserSelect: "none",
            transition: "all 0.22s cubic-bezier(0.4, 0, 0.2, 1)",
            zIndex: 3,
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          {content_section}
        </div>
      )}
    </div>
  );
};

export { TextField as default, FloatingTextField, TextField };

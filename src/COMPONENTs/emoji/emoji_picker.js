import { memo, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ConfigContext } from "../../CONTAINERs/config/context";
import { themeHighlightColor } from "../../CONTAINERs/config/theme_highlight";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import { SURFACE_DITHER_STYLE } from "../../BUILTIN_COMPONENTs/material/surface_dither";
import ScaleHighlight from "../../BUILTIN_COMPONENTs/class/scale_highlight";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { FLUENT_EMOJI, FLUENT_EMOJI_GROUPS, fluentEmojiByKey, fluentEmojiSrc } from "./fluent_emoji";
import {
  getEmojiPrefs,
  recordRecentEmoji,
  toggleFavoriteEmoji,
  useEmojiPrefs,
} from "../../SERVICEs/emoji_prefs";

/* The Fluent emoji picker (#556), laid out like the model palette in the
   attach panel: a rail of category icons on the left, the chosen category's
   emoji on the right, the search in the palette's bottom header. A pick
   inserts and keeps the panel open for the next one. Geometry and corners
   are the palette's own (panel 22, rail item 12, rail 40 wide, 322 high).
   The rail's first entry (#598) is Favorites and Recent: the emoji you
   starred, then the ones you picked lately. */

const PANEL_RADIUS = 22;
/* Other panels that rise from the room composer (#484) take the same corner. */
export const COMPOSER_PANEL_RADIUS = PANEL_RADIUS;
const ITEM_RADIUS = 12;
const PANEL_HEIGHT = 322;
const RAIL_WIDTH = 40;
/* Favorites/Recent and the nine categories fit the rail without scrolling:
   10 x 27 is the 270 the nine categories took at 30. */
const RAIL_ITEM_HEIGHT = 27;
const COLUMNS = 8;
const CELL = 34;
const EMOJI_SIZE = 24;
/* panel padding 8 + rail 40 + its 7px gutter + the grid + 8 */
const PANEL_WIDTH = 8 + RAIL_WIDTH + 7 + COLUMNS * CELL + 8;

const GROUP_KEYS = ["smileys", "people", "animals", "food", "travel", "activities", "objects", "symbols", "flags"];
const GROUP_ICONS = ["emotion", "hand", "bear_smile", "restaurant", "plane", "basketball", "lightbulb", "heart_3", "flag"];
/* The rail entry before the categories: Favorites, then Recent. */
export const FREQUENT = -1;
/* Recent shows two rows; what is already a favorite is not repeated. */
const RECENT_SHOWN = 2 * COLUMNS;

/* The Favorites/Recent page: favorites in the order they were starred, then
   the recent picks that are not favorites. Keys the emoji set no longer has
   are skipped. */
export const frequentSections = ({ favorites, recent }) => {
  const fav = favorites.map(fluentEmojiByKey).filter(Boolean);
  const favKeys = new Set(fav.map((e) => e.key));
  const rec = recent
    .filter((k) => !favKeys.has(k))
    .map(fluentEmojiByKey)
    .filter(Boolean)
    .slice(0, RECENT_SHOWN);
  return [
    { id: "favorites", items: fav },
    { id: "recent", items: rec },
  ].filter((section) => section.items.length > 0);
};

const EmojiImage = ({ emojiKey, size }) => (
  <img
    src={fluentEmojiSrc(emojiKey)}
    alt=""
    draggable={false}
    loading="lazy"
    style={{ width: size, height: size, display: "block", pointerEvents: "none" }}
  />
);

const RailItem = ({ icon, label, active, dimmed, accent, color, highlight, onPick }) => {
  const [hovered, setHovered] = useState(false);
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        position: "relative",
        flexShrink: 0,
        width: 34,
        height: RAIL_ITEM_HEIGHT,
        padding: 0,
        border: "none",
        background: "transparent",
        borderRadius: ITEM_RADIUS,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
        color,
        opacity: dimmed ? 0.35 : active || hovered ? 1 : 0.6,
        transition: "opacity 0.15s ease",
      }}
    >
      <ScaleHighlight visible={active || (hovered && !dimmed)} color={highlight} borderRadius={ITEM_RADIUS} />
      <span style={{ position: "relative", zIndex: 1, width: 16, height: 16, display: "flex" }}>
        <Icon src={icon} color={color} style={{ width: 16, height: 16 }} />
      </span>
      {active && (
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            left: -8,
            top: "50%",
            transform: "translateY(-50%)",
            width: 3,
            height: 14,
            borderRadius: 2,
            backgroundColor: accent,
            zIndex: 1,
          }}
        />
      )}
    </button>
  );
};

/* One emoji: click picks it, right-click stars or unstars it. Hovering shows
   the star in the cell's corner (filled in the theme colour when starred),
   which does the same without picking. */
const STAR_SIZE = 15;
const EmojiCell = ({ emoji, favorite, highlight, starColor, starSurface, labels, onPick, onToggleFavorite, onHover }) => {
  const [hovered, setHovered] = useState(false);
  const [starFocused, setStarFocused] = useState(false);
  const starShown = hovered || starFocused;
  return (
    <div
      data-testid="emoji-cell-wrap"
      onMouseEnter={() => {
        setHovered(true);
        onHover(emoji);
      }}
      onMouseLeave={() => {
        setHovered(false);
        onHover(null);
      }}
      style={{ position: "relative", width: CELL, height: CELL }}
    >
      <button
        type="button"
        data-testid="emoji-cell"
        data-emoji-key={emoji.key}
        data-favorite={favorite ? "true" : "false"}
        aria-label={emoji.name}
        title={emoji.name}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onPick(emoji)}
        onContextMenu={(e) => {
          e.preventDefault();
          onToggleFavorite(emoji);
        }}
        style={{
          position: "relative",
          width: CELL,
          height: CELL,
          padding: 0,
          border: "none",
          background: "transparent",
          borderRadius: ITEM_RADIUS,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
        }}
      >
        <ScaleHighlight visible={hovered} color={highlight} borderRadius={ITEM_RADIUS} />
        <span
          style={{
            position: "relative",
            zIndex: 1,
            transform: hovered ? "scale(1.12)" : "none",
            transition: "transform 0.15s ease",
          }}
        >
          <EmojiImage emojiKey={emoji.key} size={EMOJI_SIZE} />
        </span>
      </button>
      <button
        type="button"
        data-testid="emoji-favorite"
        aria-label={favorite ? labels.remove : labels.add}
        aria-pressed={favorite}
        title={favorite ? labels.remove : labels.add}
        tabIndex={-1}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onToggleFavorite(emoji)}
        onFocus={() => setStarFocused(true)}
        onBlur={() => setStarFocused(false)}
        style={{
          position: "absolute",
          top: 1,
          right: 1,
          zIndex: 2,
          width: STAR_SIZE,
          height: STAR_SIZE,
          padding: 0,
          border: "none",
          borderRadius: "50%",
          backgroundColor: starSurface,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
          opacity: starShown ? 1 : 0,
          transform: starShown ? "none" : "scale(0.6)",
          pointerEvents: starShown ? "auto" : "none",
          transition: "opacity 0.12s ease, transform 0.12s ease",
        }}
      >
        <Icon
          src={favorite ? "star_fill" : "star_line"}
          color={favorite ? starColor.on : starColor.off}
          style={{ width: 10, height: 10 }}
        />
      </button>
    </div>
  );
};

/* The palette's own entrance (the Tooltip that hosts the model palette):
   fade in over 120ms while scaling up from 0.9 with a slight overshoot,
   grown from the corner over the emoji button. Leaving reverses it, quicker
   and without the overshoot, before the panel unmounts. */
const ENTER_MS = 220;
const EXIT_MS = 140;

/* Where a panel opened from a point in a scrolling list goes: a body
   portal at the popover layer, above the anchor when it fits and below it
   otherwise, its `align` edge on the anchor's, kept inside the window. */
const GAP = 8;
const MARGIN = 12;
export const anchoredPanelPlacement = (rect, align = "right", view = {}) => {
  const vw = view.width ?? (typeof window !== "undefined" ? window.innerWidth : 1024);
  const vh = view.height ?? (typeof window !== "undefined" ? window.innerHeight : 768);
  const above = rect.top - GAP - PANEL_HEIGHT >= MARGIN;
  const width = Math.min(PANEL_WIDTH, vw - 2 * MARGIN);
  const rawLeft = align === "left" ? rect.left : rect.right - width;
  const left = Math.max(MARGIN, Math.min(rawLeft, vw - MARGIN - width));
  return {
    position: "fixed",
    left,
    ...(above ? { bottom: vh - rect.top + GAP } : { top: rect.bottom + GAP }),
    right: "auto",
    zIndex: Z.POPOVER,
    transformOrigin: `${align === "left" ? "left" : "right"} ${above ? "bottom" : "top"}`,
  };
};

const EmojiPickerPanel = ({ open = true, onPick, onClose, onExited, anchor = null }) => {
  const reducedMotion = useReducedMotion();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (open) {
      const frame = requestAnimationFrame(() => setShown(true));
      return () => cancelAnimationFrame(frame);
    }
    setShown(false);
    const timer = setTimeout(() => onExited?.(), reducedMotion ? 0 : EXIT_MS);
    return () => clearTimeout(timer);
  }, [open, reducedMotion, onExited]);
  const { theme, onThemeMode } = useContext(ConfigContext) || {};
  const isDark = onThemeMode === "dark_mode";
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const prefs = useEmojiPrefs();
  /* Recent is read once per opening: a pick reorders it in storage, but the
     open grid stays put so the next click lands where the pointer aims. */
  const [recentShown] = useState(() => getEmojiPrefs().recent);
  const frequent = useMemo(
    () => frequentSections({ favorites: prefs.favorites, recent: recentShown }),
    [prefs.favorites, recentShown],
  );
  /* Opens on Favorites/Recent once there is something in it. */
  const [group, setGroup] = useState(() => {
    const { favorites, recent } = getEmojiPrefs();
    return frequentSections({ favorites, recent }).length ? FREQUENT : 0;
  });
  const favoriteKeys = useMemo(() => new Set(prefs.favorites), [prefs.favorites]);
  const [hovered, setHovered] = useState(null);
  const panelRef = useRef(null);
  const gridRef = useRef(null);
  const searchRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    searchRef.current?.focus();
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const onDown = (e) => {
      if (panelRef.current && !panelRef.current.contains(e.target) && !e.target.closest?.("[data-emoji-toggle]")) {
        onClose();
      }
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown, true);
    };
  }, [open, onClose]);

  const q = query.trim().toLowerCase();
  const searching = q.length > 0;
  const showFrequent = !searching && group === FREQUENT;
  const listed = useMemo(
    () =>
      searching
        ? FLUENT_EMOJI.filter((e) => e.search.includes(q))
        : group === FREQUENT
          ? []
          : FLUENT_EMOJI.filter((e) => e.group === group),
    [searching, q, group],
  );
  const pick = (emoji) => {
    recordRecentEmoji(emoji.key);
    onPick(emoji.glyph);
  };
  const toggleFavorite = (emoji) => toggleFavoriteEmoji(emoji.key);

  useEffect(() => {
    if (gridRef.current) gridRef.current.scrollTop = 0;
  }, [group, q]);

  const baseColor = theme?.color || (isDark ? "#CCC" : "#222");
  const muted = isDark ? "rgba(var(--pupu-text-rgb),0.45)" : "rgba(var(--pupu-text-rgb),0.45)";
  const highlight = isDark ? "rgba(var(--pupu-text-rgb),0.10)" : "rgba(var(--pupu-text-rgb),0.06)";
  const accent = themeHighlightColor(theme);
  const title = searching
    ? t("emoji.results", { count: listed.length })
    : group === FREQUENT
      ? null
      : t(`emoji.group.${GROUP_KEYS[group]}`);
  const starColor = { on: accent, off: muted };
  const starSurface = isDark ? "rgba(var(--pupu-surface-rgb),0.92)" : "rgba(var(--pupu-surface-rgb),0.96)";
  const favoriteLabels = { add: t("emoji.favorite_add"), remove: t("emoji.favorite_remove") };
  const sectionTitleStyle = { fontSize: 11, color: muted, padding: "4px 6px 6px", userSelect: "none" };
  const renderGrid = (items) => (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(${COLUMNS}, ${CELL}px)` }}>
      {items.map((e) => (
        <EmojiCell
          key={e.key}
          emoji={e}
          favorite={favoriteKeys.has(e.key)}
          highlight={highlight}
          starColor={starColor}
          starSurface={starSurface}
          labels={favoriteLabels}
          onPick={pick}
          onToggleFavorite={toggleFavorite}
          onHover={setHovered}
        />
      ))}
    </div>
  );

  const placed = anchor ? anchoredPanelPlacement(anchor.rect, anchor.align) : null;
  const panel = (
    <div
      ref={panelRef}
      data-testid="emoji-picker"
      data-open={open ? "true" : "false"}
      role="dialog"
      aria-label={t("emoji.picker")}
      style={{
        position: "absolute",
        right: 0,
        bottom: "calc(100% + 10px)",
        zIndex: Z.CONTENT_RAISED,
        boxSizing: "border-box",
        width: PANEL_WIDTH,
        maxWidth: "calc(100vw - 40px)",
        height: PANEL_HEIGHT,
        padding: 8,
        display: "flex",
        flexDirection: "column",
        backgroundColor: isDark ? "rgba(var(--pupu-surface-rgb),0.85)" : "rgba(var(--pupu-surface-rgb),0.9)",
        border: isDark ? "1px solid rgba(var(--pupu-text-rgb),0.10)" : "1px solid rgba(var(--pupu-text-rgb),0.09)",
        borderRadius: PANEL_RADIUS,
        ...SURFACE_DITHER_STYLE,
        backdropFilter: "blur(20px) saturate(130%)",
        WebkitBackdropFilter: "blur(20px) saturate(130%)",
        boxShadow: isDark ? "0 10px 34px rgba(0,0,0,0.5)" : "0 10px 34px rgba(0,0,0,0.12)",
        color: baseColor,
        transformOrigin: "right bottom",
        opacity: shown ? 1 : 0,
        transform: shown ? "none" : "scale(0.9)",
        pointerEvents: open ? "auto" : "none",
        transition: reducedMotion
          ? "none"
          : shown
            ? `opacity 120ms ease, transform ${ENTER_MS}ms cubic-bezier(0.34, 1.56, 0.64, 1)`
            : `opacity ${EXIT_MS}ms ease, transform ${EXIT_MS}ms cubic-bezier(0.4, 0, 1, 1)`,
        ...placed,
      }}
    >
      <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
        <div
          data-testid="emoji-rail"
          style={{
            width: RAIL_WIDTH,
            flexShrink: 0,
            display: "flex",
            flexDirection: "column",
            gap: 0,
            minHeight: 0,
            overflowY: "auto",
            scrollbarWidth: "none",
            paddingRight: 5,
            marginRight: 7,
            boxSizing: "border-box",
            borderRight: "1px solid rgba(var(--pupu-text-rgb),0.06)",
          }}
        >
          <RailItem
            key="frequent"
            icon="time"
            label={t("emoji.group.frequent")}
            active={showFrequent}
            dimmed={searching}
            accent={accent}
            color={baseColor}
            highlight={highlight}
            onPick={() => {
              setQuery("");
              setGroup(FREQUENT);
            }}
          />
          {FLUENT_EMOJI_GROUPS.map((_, gi) => (
            <RailItem
              key={GROUP_KEYS[gi]}
              icon={GROUP_ICONS[gi]}
              label={t(`emoji.group.${GROUP_KEYS[gi]}`)}
              active={!searching && group === gi}
              dimmed={searching}
              accent={accent}
              color={baseColor}
              highlight={highlight}
              onPick={() => {
                setQuery("");
                setGroup(gi);
              }}
            />
          ))}
        </div>
        <div
          ref={gridRef}
          className="scrollable"
          data-sb-wall={2}
          data-sb-edge={12}
          style={{ position: "relative", flex: 1, minWidth: 0, overflowX: "hidden", overflowY: "auto", overscrollBehavior: "contain" }}
        >
          {showFrequent ? (
            frequent.length ? (
              frequent.map((section) => (
                <div key={section.id} data-testid={`emoji-section-${section.id}`}>
                  <div style={sectionTitleStyle}>{t(`emoji.section.${section.id}`)}</div>
                  {renderGrid(section.items)}
                </div>
              ))
            ) : (
              <>
                <div style={sectionTitleStyle}>{t("emoji.group.frequent")}</div>
                <div data-testid="emoji-frequent-empty" style={{ padding: "4px 6px", color: muted, fontSize: 11, lineHeight: 1.5 }}>
                  {t("emoji.frequent_empty")}
                </div>
              </>
            )
          ) : (
            <>
              <div style={sectionTitleStyle}>{title}</div>
              {listed.length ? (
                renderGrid(listed)
              ) : (
                <div style={{ padding: "10px 6px", color: muted, fontSize: 11 }}>{t("emoji.no_results")}</div>
              )}
            </>
          )}
        </div>
      </div>
      {/* the palette's bottom header: search, and the name of what is under
          the pointer */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 6px 5px 5px", flexShrink: 0 }}>
        <input
          ref={searchRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("emoji.search")}
          aria-label={t("emoji.search")}
          style={{
            flex: 1,
            minWidth: 40,
            border: "none",
            outline: "none",
            backgroundColor: "transparent",
            fontFamily: "inherit",
            fontSize: 11.5,
            color: baseColor,
            padding: 0,
          }}
        />
        {hovered && (
          <span
            data-testid="emoji-hover-name"
            style={{ fontSize: 11, color: muted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 160 }}
          >
            {hovered.name}
          </span>
        )}
      </div>
    </div>
  );
  if (placed && typeof document !== "undefined") return createPortal(panel, document.body);
  return panel;
};

/* The composer's emoji button: Remix Icon's sticker face, quiet at rest like the
   composer's other glyphs, full strength on hover or while open. */
export const EmojiPickerToggle = memo(({ open, onToggle, label, color, style }) => {
  const [hover, setHover] = useState(false);
  const { onThemeMode } = useContext(ConfigContext) || {};
  const isDark = onThemeMode === "dark_mode";
  const lit = open || hover;
  return (
    <button
      type="button"
      data-emoji-toggle=""
      data-testid="emoji-toggle"
      aria-label={label}
      aria-expanded={open}
      title={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onToggle}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        position: "relative",
        width: 30,
        height: 30,
        padding: 0,
        border: "none",
        background: "transparent",
        borderRadius: "50%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
        // Full strength like the mic and clear buttons beside it; hover and
        // open show through the highlight behind the icon.
        color,
        ...style,
      }}
    >
      <ScaleHighlight
        visible={lit}
        color={isDark ? "rgba(var(--pupu-text-rgb),0.10)" : "rgba(var(--pupu-text-rgb),0.06)"}
        borderRadius="50%"
      />
      <span style={{ position: "relative", zIndex: 1, width: 20, height: 20, display: "flex" }}>
        <Icon src="emoji_sticker" color={color} style={{ width: 20, height: 20 }} />
      </span>
    </button>
  );
});

export default EmojiPickerPanel;

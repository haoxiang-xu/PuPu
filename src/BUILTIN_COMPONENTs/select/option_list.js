import { isValidElement, useContext, useState } from "react";
import { ConfigContext } from "../../CONTAINERs/config/context";
import { themeHighlightColor } from "../../CONTAINERs/config/theme_highlight";
import AnimatedChildren from "../class/animated_children";
import { get_option_text, render_icon } from "./use_select";
import Icon from "../icon/icon";
import { useTranslation } from "../mini_react/use_translation";

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 *  Checkbox — teal checkbox for multi-select mode
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

const Checkbox = ({ checked, isDark, checkColor }) => (
  <div
    style={{
      width: 14,
      height: 14,
      borderRadius: 4,
      border: checked
        ? `2px solid ${checkColor}`
        : `2px solid ${isDark ? "rgba(255,255,255,0.28)" : "rgba(0,0,0,0.22)"}`,
      background: checked ? checkColor : "transparent",
      flexShrink: 0,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      transition: "all 0.12s",
      boxSizing: "border-box",
    }}
  >
    {checked && (
      <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
        <path
          d="M1.5 4L3.5 6L6.5 2"
          stroke="white"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )}
  </div>
);

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 *  OptionItem — single selectable option
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

export const OptionItem = ({
  option,
  flatIndex,
  isSelected,
  isHighlighted,
  multi,
  isDark,
  onMouseEnter,
  onMouseDown,
  onClick,
  refCallback,
  fontSize,
  fontFamily,
  baseColor,
  placeholderColor,
  option_theme,
  option_style,
  checkColor,
  extra_style,
  group_tag,
}) => {
  const isDisabled = !!option?.disabled;
  const optionColor = isDisabled
    ? (option_theme?.disabledColor ?? "rgba(0, 0, 0, 0.35)")
    : baseColor;
  const iconValue = option?.icon;
  const showIcon =
    iconValue &&
    (typeof iconValue === "string" || isValidElement(iconValue));

  const hasDescription =
    option?.description &&
    typeof option.description === "string" &&
    option.description.trim();
  const itemHeight = hasDescription ? "auto" : (option_theme?.height ?? 28);
  const itemPadding = hasDescription
    ? (option_theme?.paddingWithDesc ?? "5px 10px")
    : (option_theme?.padding ?? "0 10px");

  /* With option_theme.externalHighlight the hover layer is drawn by the
     host (a SlidingHighlight gliding between rows) — the row itself only
     paints the persistent single-select tint. Without it, classic per-row
     hover/selected backgrounds. */
  const isSelectedSingle = isSelected && !multi;
  const backgroundColor = option_theme?.externalHighlight
    ? isSelectedSingle
      ? (option_theme?.selectedBackgroundColor ?? "rgba(10, 133, 255, 0.14)")
      : "transparent"
    : isHighlighted
      ? isSelectedSingle
        ? (option_theme?.selectedHighlightedBackgroundColor ??
          option_theme?.hoverBackgroundColor ??
          "rgba(0, 0, 0, 0.06)")
        : (option_theme?.hoverBackgroundColor ?? "rgba(0, 0, 0, 0.06)")
      : isSelectedSingle
        ? (option_theme?.selectedBackgroundColor ?? "rgba(10, 133, 255, 0.14)")
        : "transparent";

  return (
    <div
      key={`${option?.value ?? flatIndex}`}
      ref={refCallback}
      role="option"
      aria-selected={isSelected}
      onMouseEnter={onMouseEnter}
      onMouseDown={onMouseDown}
      onClick={onClick}
      style={{
        display: "flex",
        alignItems: "center",
        position: "relative",
        /* never let the flex column compress rows when the list scrolls —
           without this, N rows taller than the panel shrink to fit (a
           24px row rendered as ~19px once the list overflows). */
        flexShrink: 0,
        height: itemHeight,
        padding: itemPadding,
        borderRadius: option_theme?.borderRadius ?? 5,
        cursor: isDisabled ? "not-allowed" : "pointer",
        color: optionColor,
        backgroundColor,
        ...option_style,
        gap: showIcon ? (option_theme?.gap ?? 6) : multi ? 8 : 0,
        ...extra_style,
      }}
    >
      {/* checkbox for multi-select */}
      {multi && (
        <span style={{ position: "relative", zIndex: 1, display: "flex" }}>
          <Checkbox
            checked={isSelected}
            isDark={isDark}
            checkColor={checkColor}
          />
        </span>
      )}

      {/* icon */}
      {showIcon ? (
        <span style={{ position: "relative", zIndex: 1, display: "flex" }}>
          {render_icon(iconValue, fontSize, optionColor)}
        </span>
      ) : null}

      {/* label + optional description */}
      <div style={{ minWidth: 0, flex: 1, position: "relative", zIndex: 1 }}>
        <span
          style={{
            position: "relative",
            fontFamily,
            fontSize,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            display: "block",
          }}
        >
          {option?.label ?? get_option_text(option)}
        </span>
        {hasDescription && (
          <span
            title={option.descriptionTitle}
            style={{
              display: "block",
              fontFamily,
              fontSize: Math.round(fontSize * 0.8),
              color: placeholderColor ?? "rgba(0,0,0,0.38)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              marginTop: 1,
            }}
          >
            {option.description}
          </span>
        )}
      </div>

      {/* faint trailing group tag (e.g. provider during cross-group search) */}
      {group_tag ? (
        <span
          style={{
            position: "relative",
            zIndex: 1,
            flexShrink: 0,
            fontFamily,
            fontSize: 9,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            color: isDark ? "rgba(255,255,255,0.32)" : "rgba(0,0,0,0.32)",
          }}
        >
          {group_tag}
        </span>
      ) : null}
    </div>
  );
};

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 *  GroupHeader — clickable header that toggles collapse
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

const GroupHeader = ({
  group,
  collapsed,
  onToggle,
  fontSize,
  fontFamily,
  baseColor,
  group_theme,
  isDark,
  count,
}) => {
  const [hovered, setHovered] = useState(false);

  const headerFontSize =
    group_theme?.headerFontSize ?? Math.round(fontSize * 0.72);
  const headerColor =
    group_theme?.headerColor ??
    (isDark ? "rgba(255, 255, 255, 0.45)" : "rgba(0, 0, 0, 0.45)");
  const headerFontWeight = group_theme?.headerFontWeight ?? 600;
  const headerHeight = group_theme?.headerHeight ?? 36;
  const headerPadding = group_theme?.headerPadding ?? "0 10px";
  const expandIconSize = group_theme?.expandIconSize ?? 12;
  const iconSize = group_theme?.iconSize ?? 13;
  const iconGap = group_theme?.iconGap ?? 4;
  const hoverBg =
    group_theme?.headerHoverBackgroundColor ??
    (isDark ? "rgba(255, 255, 255, 0.05)" : "rgba(0, 0, 0, 0.04)");

  const groupIcon = group.icon;
  const showGroupIcon =
    groupIcon && (typeof groupIcon === "string" || isValidElement(groupIcon));

  return (
    <div
      role="button"
      aria-expanded={!collapsed}
      tabIndex={-1}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() =>
        onToggle(
          typeof group.group_key === "string" && group.group_key
            ? group.group_key
            : group.group,
        )
      }
      style={{
        position: "relative",
        display: "flex",
        alignItems: "center",
        gap: showGroupIcon ? iconGap : 2,
        height: headerHeight,
        padding: headerPadding,
        borderRadius: group_theme?.headerBorderRadius ?? 5,
        cursor: "pointer",
        backgroundColor: hovered ? hoverBg : "transparent",
        transition: "background-color 0.15s ease",
        userSelect: "none",
        WebkitUserSelect: "none",
      }}
    >
      {/* expand/collapse chevron */}
      <Icon
        src="arrow_down"
        color={headerColor}
        style={{
          position: "relative",
          zIndex: 1,
          width: expandIconSize,
          height: expandIconSize,
          transition:
            group_theme?.expandIconTransition ??
            "transform 0.2s cubic-bezier(0.32, 1, 0.32, 1)",
          transform: collapsed ? "rotate(-90deg)" : "rotate(0deg)",
          flex: "none",
          opacity: 0.7,
        }}
      />

      {/* group icon */}
      {showGroupIcon && (
        <div
          style={{
            position: "relative",
            zIndex: 1,
            display: "flex",
            alignItems: "center",
            height: "100%",
            flex: "none",
          }}
        >
          {render_icon(groupIcon, iconSize, headerColor)}
        </div>
      )}

      {/* group label */}
      <span
        style={{
          position: "relative",
          zIndex: 1,
          fontFamily,
          fontSize: headerFontSize,
          fontWeight: headerFontWeight,
          color: headerColor,
          letterSpacing: "0.03em",
          textTransform: "uppercase",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          flex: 1,
        }}
      >
        {group.group}
      </span>

      {/* option count — dyed when collapsed to hint "N items live here" */}
      {group_theme?.showCount && typeof count === "number" ? (
        <span
          style={{
            position: "relative",
            zIndex: 1,
            flex: "none",
            fontFamily,
            fontSize: headerFontSize,
            color: collapsed
              ? (group_theme?.countCollapsedColor ??
                (isDark ? "#9ad9a0" : "rgba(25,125,65,0.95)"))
              : (group_theme?.countColor ??
                (isDark ? "rgba(255,255,255,0.25)" : "rgba(0,0,0,0.25)")),
            transition: "color 200ms ease",
          }}
        >
          {count}
        </span>
      ) : null}
    </div>
  );
};

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 *  OptionList — the dropdown content (groups + options)
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

/**
 * Renders the listbox content — either flat or grouped.
 *
 * When `hasGroups` is true, iterates `filteredGroups`, rendering a
 * GroupHeader + AnimatedChildren wrapper for each group, plus any
 * ungrouped items at the end.
 *
 * `flatSelectable` is the flat array used by the hook for keyboard nav;
 * each option's position in that array is its `flatIndex`, which must
 * match `highlightedIndex`.
 */
const OptionList = ({
  // grouped data from useSelect
  hasGroups,
  filteredGroups,
  filteredUngrouped,
  flatSelectable,
  // state
  selectedValue,
  selectedValuesSet,
  multi,
  highlightedIndex,
  setHighlightedIndex,
  setHighlightedIndexFromHover = setHighlightedIndex,
  select_option,
  on_group_toggle,
  // refs
  optionRefs,
  // styling
  fontSize,
  fontFamily,
  baseColor,
  placeholderColor,
  option_theme,
  group_theme,
  option_style,
  isDark,
}) => {
  const { theme } = useContext(ConfigContext);
  const { t } = useTranslation();
  const checkColor = themeHighlightColor(theme);
  const is_selected = (option) =>
    multi
      ? selectedValuesSet?.has(option?.value)
      : option?.value === selectedValue;
  if (!hasGroups) {
    /* ── flat mode (backward compatible) ── */
    if (filteredUngrouped.length === 0) {
      return (
        <div
          style={{
            padding: "8px 10px",
            color: placeholderColor,
            fontFamily,
            fontSize: fontSize * 0.9,
          }}
        >
          {t("common.no_results")}
        </div>
      );
    }
    return filteredUngrouped.map((option, index) => (
      <OptionItem
        key={`${option?.value ?? index}`}
        option={option}
        flatIndex={index}
        isSelected={is_selected(option)}
        isHighlighted={index === highlightedIndex}
        multi={multi}
        isDark={isDark}
        onMouseEnter={() => {
          if (!option?.disabled) setHighlightedIndexFromHover(index);
        }}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => select_option(option)}
        refCallback={(el) => {
          optionRefs.current[index] = el;
        }}
        fontSize={fontSize}
        fontFamily={fontFamily}
        baseColor={baseColor}
        placeholderColor={placeholderColor}
        option_theme={option_theme}
        option_style={option_style}
        checkColor={checkColor}
      />
    ));
  }

  /* ── grouped mode ── */
  // Build a mapping: option ⇒ flatIndex
  // flatSelectable comes from the hook; we need to figure out each option's
  // position there to match highlightedIndex.
  const optionToFlatIndex = new Map();
  flatSelectable.forEach((opt, i) => {
    // Use object identity — each option object should be unique
    if (!optionToFlatIndex.has(opt)) optionToFlatIndex.set(opt, i);
  });

  const totalGroups = filteredGroups.length;
  const hasUngrouped = filteredUngrouped.length > 0;
  const noResults = totalGroups === 0 && !hasUngrouped;

  if (noResults) {
    return (
      <div
        style={{
          padding: "8px 10px",
          color: placeholderColor,
          fontFamily,
          fontSize: fontSize * 0.9,
        }}
      >
        {t("common.no_results")}
      </div>
    );
  }

  return (
    <>
      {filteredGroups.map((g, gi) => {
        const isCollapsed = g.collapsed && !g.forceOpen;
        const separatorMargin = group_theme?.separatorMargin ?? "3px 10px";
        return (
          <div key={`group-${g.group}`}>
            {/* separator above group (except first) */}
            {gi > 0 ? (
              <div
                style={{
                  height: 1,
                  margin: separatorMargin,
                  backgroundColor:
                    group_theme?.separatorColor ??
                    (isDark
                      ? "rgba(255, 255, 255, 0.06)"
                      : "rgba(0, 0, 0, 0.06)"),
                }}
              />
            ) : null}
            <GroupHeader
              group={g}
              collapsed={isCollapsed}
              onToggle={on_group_toggle}
              fontSize={fontSize}
              fontFamily={fontFamily}
              baseColor={baseColor}
              group_theme={group_theme}
              isDark={isDark}
              count={g.options.length}
            />
            <AnimatedChildren open={!isCollapsed}>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 1,
                  marginLeft: group_theme?.childIndent ?? 15,
                  borderLeft: `${group_theme?.accentBarWidth ?? 2}px solid ${
                    group_theme?.accentBarColor ??
                    (isDark
                      ? "rgba(255, 255, 255, 0.07)"
                      : "rgba(0, 0, 0, 0.07)")
                  }`,
                  paddingLeft: group_theme?.childBarGap ?? 6,
                  paddingTop: group_theme?.childPaddingTop ?? 3,
                  paddingBottom: 0,
                }}
              >
                {g.options.map((option, oi) => {
                  const fi = optionToFlatIndex.get(option) ?? -1;
                  /* rowStagger: rows cascade in top-down on expand (the
                     height morph is AnimatedChildren's), slip up + fade
                     together on collapse */
                  const entranceStyle = group_theme?.rowStagger
                    ? isCollapsed
                      ? {
                          opacity: 0,
                          transform: "translateY(-8px)",
                          transition:
                            "transform 160ms cubic-bezier(0.4,0,1,1), opacity 130ms cubic-bezier(0.4,0,1,1)",
                        }
                      : {
                          opacity: 1,
                          transform: "translateY(0)",
                          transition: `transform 200ms cubic-bezier(0.22,1,0.36,1) ${60 + oi * 30}ms, opacity 180ms linear ${60 + oi * 30}ms, background-color 0.13s ease`,
                        }
                    : null;
                  return (
                    <OptionItem
                      key={`${option?.value ?? fi}`}
                      option={option}
                      flatIndex={fi}
                      isSelected={is_selected(option)}
                      isHighlighted={fi === highlightedIndex}
                      multi={multi}
                      isDark={isDark}
                      extra_style={entranceStyle}
                      onMouseEnter={() => {
                        if (!option?.disabled && fi >= 0)
                          setHighlightedIndexFromHover(fi);
                      }}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => select_option(option)}
                      refCallback={(el) => {
                        if (fi >= 0) optionRefs.current[fi] = el;
                      }}
                      fontSize={fontSize}
                      fontFamily={fontFamily}
                      baseColor={baseColor}
                      placeholderColor={placeholderColor}
                      option_theme={option_theme}
                      option_style={option_style}
                      checkColor={checkColor}
                    />
                  );
                })}
              </div>
            </AnimatedChildren>
          </div>
        );
      })}

      {/* separator before ungrouped items */}
      {hasUngrouped && totalGroups > 0 ? (
        <div
          style={{
            height: 1,
            margin: group_theme?.separatorMargin ?? "3px 10px",
            backgroundColor:
              group_theme?.separatorColor ??
              (isDark ? "rgba(255, 255, 255, 0.06)" : "rgba(0, 0, 0, 0.06)"),
          }}
        />
      ) : null}

      {/* ungrouped items at the end */}
      {filteredUngrouped.map((option) => {
        const fi = optionToFlatIndex.get(option) ?? -1;
        return (
          <OptionItem
            key={`${option?.value ?? fi}`}
            option={option}
            flatIndex={fi}
            isSelected={is_selected(option)}
            isHighlighted={fi === highlightedIndex}
            multi={multi}
            isDark={isDark}
            onMouseEnter={() => {
              if (!option?.disabled && fi >= 0)
                setHighlightedIndexFromHover(fi);
            }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => select_option(option)}
            refCallback={(el) => {
              if (fi >= 0) optionRefs.current[fi] = el;
            }}
            fontSize={fontSize}
            fontFamily={fontFamily}
            baseColor={baseColor}
            placeholderColor={placeholderColor}
            option_theme={option_theme}
            option_style={option_style}
            checkColor={checkColor}
          />
        );
      })}
    </>
  );
};

export default OptionList;

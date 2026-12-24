import { useState } from "react";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { CHROME_BUTTON_RADIUS, CHROME_CARD_RADIUS } from "../agents/pages/recipes_page/canvas_chrome";
import { useRoomPalette } from "./room_atoms";
import { RoomHint } from "./room_hints";

/* A message's hover actions (#484): quote, react, reply in a thread, as one
   small card that floats over the row instead of a line of its own, so the
   actions take no room between messages. The card and its buttons take the
   chrome's corners (a glass card and the buttons inside it). */
export const ACTION_BUTTON_SIZE = 28;
export const ACTION_ICON_SIZE = 18;
const MENU_BORDER = 1;
/* Concentric corners: a button's corner is the card's less the ring
   between them (border + padding), 12 - 1 - 4 = 7, so both stay on the
   chrome's own tiers and the two curves run side by side. */
const MENU_PADDING = CHROME_CARD_RADIUS - MENU_BORDER - CHROME_BUTTON_RADIUS;

export const MessageActionButton = ({
  testId,
  label,
  icon,
  shown,
  active = false,
  hintHidden = false,
  disabled = false,
  iconSize = ACTION_ICON_SIZE,
  onClick,
  buttonProps = null,
}) => {
  const c = useRoomPalette();
  const [hover, setHover] = useState(false);
  const lit = !disabled && (active || (hover && shown));
  return (
    <RoomHint label={label} hidden={!shown || hintHidden}>
      <button
        type="button"
        data-testid={testId}
        aria-label={label}
        onClick={onClick}
        disabled={disabled}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        tabIndex={shown ? 0 : -1}
        {...buttonProps}
        style={{
          width: ACTION_BUTTON_SIZE,
          height: ACTION_BUTTON_SIZE,
          flexShrink: 0,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          boxSizing: "border-box",
          padding: 0,
          border: "none",
          borderRadius: CHROME_BUTTON_RADIUS,
          background: lit ? c.bubble : "transparent",
          cursor: disabled ? "default" : "pointer",
          opacity: disabled ? 0.4 : 1,
          pointerEvents: shown ? "auto" : "none",
          transition: "background 120ms ease",
        }}
      >
        <Icon
          src={icon}
          style={{ width: iconSize, height: iconSize }}
          color={lit ? c.text : c.muted}
        />
      </button>
    </RoomHint>
  );
};

/* A worded action at the head of the card, then a rule: "Collapse ⌃" on a
   message in an open thread (#484). Words, not a fourth icon, so the
   thread's own action reads apart from the message's. */
export const MessageActionTextButton = ({ testId, label, icon, shown, onClick }) => {
  const c = useRoomPalette();
  const [hover, setHover] = useState(false);
  const lit = hover && shown;
  return (
    <>
      <button
        type="button"
        data-testid={testId}
        onClick={onClick}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        tabIndex={shown ? 0 : -1}
        style={{
          height: ACTION_BUTTON_SIZE,
          flexShrink: 0,
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          padding: "0 8px 0 9px",
          boxSizing: "border-box",
          border: "none",
          borderRadius: CHROME_BUTTON_RADIUS,
          background: lit ? c.bubble : "transparent",
          color: lit ? c.text : c.muted,
          fontFamily: c.font,
          fontSize: 12.5,
          cursor: "pointer",
          pointerEvents: shown ? "auto" : "none",
          transition: "background 120ms ease",
        }}
      >
        {label}
        {icon && <Icon src={icon} style={{ width: 12, height: 12 }} color={lit ? c.text : c.muted} />}
      </button>
      <span aria-hidden style={{ width: 1, height: 16, margin: "0 3px", background: c.hairline, flexShrink: 0 }} />
    </>
  );
};

/* `side` says where the card floats: "end" at the top right of the row (a
   member's message, whose right side is open), "start" just left of your
   own bubble, level with its top (the left of it is open).

   The card rides a rail as tall as the message, and sticks to the top of
   the view along it: on a long message read from its middle the card is
   still in sight, and it leaves with the message's end. It sticks at the
   scroller's top padding (`top: 0` counts from there): in the room that
   padding already clears the app's top bar the transcript scrolls under,
   and the thread panel's list starts below its own header. The rail stays
   inside the row, so the row's paint containment does not clip it, and it
   lets the pointer through to the message. */
export const MessageActionMenu = ({ shown, side = "end", children }) => {
  const c = useRoomPalette();
  const reducedMotion = useReducedMotion();
  const rail = side === "start" ? { right: "calc(100% + 8px)" } : { right: 0 };
  return (
    <div
      data-testid="room-message-actions-rail"
      style={{
        position: "absolute",
        top: 0,
        bottom: 0,
        ...rail,
        zIndex: Z.CONTENT_RAISED,
        pointerEvents: "none",
      }}
    >
      <div
        data-testid="room-message-actions"
        data-side={side}
        style={{
          position: "sticky",
          top: 0,
          display: "flex",
          alignItems: "center",
          gap: 2,
          padding: MENU_PADDING,
          boxSizing: "border-box",
          borderRadius: CHROME_CARD_RADIUS,
          border: `${MENU_BORDER}px solid ${c.border}`,
          background: c.card,
          boxShadow: c.isDark ? "0 4px 16px rgba(0,0,0,0.4)" : "0 4px 16px rgba(0,0,0,0.08)",
          whiteSpace: "nowrap",
          opacity: shown ? 1 : 0,
          transform: shown ? "none" : "translateY(2px)",
          pointerEvents: shown ? "auto" : "none",
          transition: reducedMotion ? "none" : "opacity 120ms ease, transform 120ms ease",
        }}
      >
        {children}
      </div>
    </div>
  );
};

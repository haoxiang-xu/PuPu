import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import { useSurfaceComposite } from "../../BUILTIN_COMPONENTs/material/surface_composite";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { CONTROL_RADIUS } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { PILL, useRoomPalette } from "./room_atoms";
import { RoomHint } from "./room_hints";
import { MessageActionButton } from "./room_message_actions";

/* Quoting in a room (#484): a reply that shows what it answers. It is the
   room's reply_to drawn, not a field of its own: an agent already answers
   with reply_to, so its answers and the owner's quotes are one link, read
   the same way by both. A quote may carry the part of the message its
   sender picked (excerpt). Radii are the shared tiers: the card is a tag
   (CONTROL_RADIUS), its bar a pill. */

/* The longest part a quote may carry, as Main takes it (BC-012). */
export const EXCERPT_CHARS = 500;

/* Quotes on one message (#593, BC-015): the reply and at most 5 more, as
   Main takes them (validate.js LIMITS.QUOTES). */
export const QUOTE_LIMIT = 6;

/* A quote the draft already holds: the same message, the same part. */
export const sameQuote = (a, b) => a.seq === b.seq && (a.excerpt || null) === (b.excerpt || null);

/* Whether a part comes from a message, by the rule Main checks a quote
   with (electron/main/services/room/validate.js quoteKey): the words as
   rendered, so whitespace, Markdown marks, list markers and link targets
   drop out. A selection that fails it is not offered as a quote. */
export const quoteKey = (value) =>
  String(value || "")
    .normalize("NFC")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/gm, "")
    .replace(/[*_`~#>|]/g, "")
    .replace(/\s+/g, "");

export const excerptOf = (selected, messageText) => {
  const part = [...String(selected || "").trim()].slice(0, EXCERPT_CHARS).join("").trim();
  const key = quoteKey(part);
  return key && quoteKey(messageText).includes(key) ? part : null;
};

/* Markdown marks read as noise in a two-line preview. */
export const quotePreview = (text) =>
  String(text || "")
    .replace(/```[\s\S]*?```/g, " ⋯ ")
    .replace(/[*_`#>~]|\[(.*?)\]\(.*?\)/g, (m, label) => label ?? "")
    .replace(/\s+/g, " ")
    .trim();

const Bar = ({ color }) => (
  <span
    aria-hidden="true"
    style={{ width: 2, alignSelf: "stretch", flexShrink: 0, borderRadius: PILL, background: color }}
  />
);

/* The card at the head of a reply. Inside the owner's bubble it sits on
   the card colour; under an agent's name, on the bubble colour. Pressing
   it takes the reader to the message it quotes. */
/* On a message with more than one, each card keeps to one line, so a
   stack of them stays shorter than the answer under it. */
export const RoomQuote = ({ name, text, excerpt = false, inBubble = false, lines = 2, onJump }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-testid="room-quote"
      onClick={onJump}
      title={t("rooms.quote.jump")}
      style={{
        display: "flex",
        gap: 8,
        width: "100%",
        boxSizing: "border-box",
        padding: "5px 10px 5px 7px",
        margin: inBubble ? "1px 0 6px" : "0 0 5px",
        border: "none",
        borderRadius: CONTROL_RADIUS,
        background: c.bubble,
        color: c.text,
        fontFamily: c.font,
        textAlign: "left",
        cursor: "pointer",
      }}
    >
      <Bar color={excerpt ? c.accent : c.muted} />
      <span style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 1 }}>
        <span style={{ fontSize: 12, fontWeight: 500, lineHeight: "17px" }}>{name}</span>
        <span
          style={{
            fontSize: 12,
            lineHeight: "17px",
            color: c.muted,
            display: "-webkit-box",
            WebkitLineClamp: lines,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
            fontStyle: excerpt ? "italic" : "normal",
          }}
        >
          {excerpt ? `“${quotePreview(text)}”` : quotePreview(text)}
        </span>
      </span>
    </button>
  );
};

/* What the next message will quote, docked on the composer's top edge;
   × lets one go, Esc all of them. The first is what it answers; any more
   are "also quoting". */
/* The card floats over the transcript, above where the band's fade turns
   solid, so the words scrolling under it are frosted out the way the
   composer's own glass does it: the same surface, the same blur, with the
   quote's grey laid on top. */
export const COMPOSER_QUOTE_FILTER = "blur(20px) saturate(130%)";
const composerQuoteGlass = (isDark) =>
  isDark
    ? "color-mix(in srgb, var(--pupu-surface, rgb(30, 30, 30)) 60%, transparent)"
    : "color-mix(in srgb, var(--pupu-surface, rgb(255, 255, 255)) 72%, transparent)";

export const ComposerQuote = ({ name, text, excerpt = false, also = false, onCancel }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const glass = composerQuoteGlass(c.isDark);
  const surface = useSurfaceComposite({ backgroundColor: glass, backdropFilter: COMPOSER_QUOTE_FILTER });
  return (
    <div
      data-testid="room-composer-quote"
      style={{
        /* Over the gap frost RoomComposer lays behind the cards. */
        position: "relative",
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "6px 8px 6px 10px",
        borderRadius: CONTROL_RADIUS,
        backgroundColor: glass,
        backdropFilter: COMPOSER_QUOTE_FILTER,
        WebkitBackdropFilter: COMPOSER_QUOTE_FILTER,
        ...surface.style,
        /* The grey a quote reads as, painted over the glass. */
        boxShadow: `inset 0 0 0 999px ${c.bubble}`,
        fontFamily: c.font,
        fontSize: 12,
        lineHeight: "17px",
      }}
    >
      {surface.definition}
      <Icon
        src="corner_down_left"
        style={{ width: 14, height: 14, flexShrink: 0, visibility: also ? "hidden" : "visible" }}
        color={c.muted}
      />
      <Bar color={excerpt ? c.accent : c.muted} />
      <span style={{ minWidth: 0, flex: 1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", color: c.muted }}>
        <span style={{ color: c.text, fontWeight: 500 }}>
          {t(also ? "rooms.quote.also_quoting" : "rooms.quote.replying_to", { name })}
        </span>
        {"  "}
        <span style={{ fontStyle: excerpt ? "italic" : "normal" }}>
          {excerpt ? `“${quotePreview(text)}”` : quotePreview(text)}
        </span>
      </span>
      <RoomHint label={t("rooms.quote.cancel")}>
      <button
        type="button"
        data-testid="room-composer-quote-cancel"
        aria-label={t("rooms.quote.cancel")}
        onClick={onCancel}
        style={{
          width: 22,
          height: 22,
          flexShrink: 0,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          border: "none",
          borderRadius: CONTROL_RADIUS,
          background: "transparent",
          cursor: "pointer",
          padding: 0,
        }}
      >
        <Icon src="close" style={{ width: 13, height: 13 }} color={c.muted} />
      </button>
      </RoomHint>
    </div>
  );
};

/* The hover action that quotes a message: a chip the size of the
   reaction action, before it. */
export const QuoteButton = ({ visible, onQuote }) => {
  const { t } = useTranslation();
  return (
    <MessageActionButton
      testId="room-quote-add"
      label={t("rooms.quote.add")}
      icon="corner_down_left"
      shown={visible}
      onClick={onQuote}
    />
  );
};

/* A floating "Quote" pill over a selection inside one message: quoting a
   part of it rather than the whole. */
export const SelectionQuotePill = ({ rect, onQuote }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  if (!rect) return null;
  return (
    <button
      type="button"
      data-testid="room-quote-selection"
      onMouseDown={(e) => e.preventDefault()}
      onClick={onQuote}
      style={{
        position: "fixed",
        zIndex: Z.POPOVER,
        left: rect.left + rect.width / 2,
        top: rect.top - 34,
        transform: "translateX(-50%)",
        height: 26,
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        padding: "0 10px",
        borderRadius: CONTROL_RADIUS,
        border: `1px solid ${c.border}`,
        background: c.card,
        boxShadow: c.shadow,
        color: c.text,
        fontFamily: c.font,
        fontSize: 12,
        cursor: "pointer",
        whiteSpace: "nowrap",
      }}
    >
      <Icon src="corner_down_left" style={{ width: 13, height: 13 }} color={c.text} />
      {t("rooms.quote.add_part")}
    </button>
  );
};

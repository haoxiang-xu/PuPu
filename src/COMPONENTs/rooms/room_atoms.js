import { useContext, useMemo } from "react";
import Markdown from "../../BUILTIN_COMPONENTs/markdown/markdown";
import { ConfigContext } from "../../CONTAINERs/config/context";
import { messageMarkColor } from "../../CONTAINERs/config/theme_highlight";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { LocalFileLink } from "../local-file-link/local_file_link";
import {
  CONTROL_RADIUS,
  fill,
  hairline,
  muted,
  statusColor,
  text as textColor,
} from "../agents/pages/recipes_page/detail_panel/panel_style";
import { renderFluentEmoji } from "../emoji/fluent_emoji";
import { LineFace } from "./room_line_face";

/* Shared pieces of the chat room view (#556, layout A "conversation"). Radii
   come from the shared tiers only: controls and tags CONTROL_RADIUS; every
   avatar, agent or person, and a dot a pill (#484: all avatars are round). */

export const PILL = 999;

export const useRoomPalette = () => {
  const { onThemeMode, theme } = useContext(ConfigContext) || {};
  const isDark = onThemeMode === "dark_mode";
  return {
    isDark,
    font: theme?.font?.fontFamily || "Jost, sans-serif",
    text: textColor(isDark),
    muted: muted(isDark),
    hairline: hairline(isDark),
    region: fill(isDark),
    bubble: isDark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.045)",
    card: isDark ? "var(--pupu-surface, #2c2c2e)" : "var(--pupu-surface, #ffffff)",
    border: isDark ? "rgba(255,255,255,0.07)" : "rgba(0,0,0,0.06)",
    shadow: isDark ? "0 8px 28px rgba(0,0,0,0.45)" : "0 8px 28px rgba(0,0,0,0.06)",
    /* The system blue of the default palette (#484). */
    accent: isDark ? "#0a84ff" : "#007aff",
    mention: isDark ? "rgba(10,132,255,0.18)" : "rgba(0,122,255,0.10)",
    /* Where a jump lands (a quote, a search result): the minimap's own
       landing line, in the theme's highlight. */
    mark: messageMarkColor(theme, isDark),
    /* The room's own ground, so a cut-out ring vanishes into it. */
    ring: isDark ? "var(--pupu-background, #1c1c1e)" : "var(--pupu-background, #f5f5f7)",
  };
};

/* A slug's display name; an unknown platform shows as it was declared. */
const PLATFORM_LABELS = {
  codex: "Codex",
  "claude-code": "Claude Code",
  claude: "Claude",
  goose: "Goose",
  cursor: "Cursor",
  gemini: "Gemini",
  "gemini-cli": "Gemini CLI",
  aider: "Aider",
  opencode: "OpenCode",
};
/* "other" is the tag of an agent that has not said which client it is yet:
   it has no label. */
export const platformLabel = (slug) =>
  slug && slug !== "other" ? PLATFORM_LABELS[slug] || slug : "";

/* A steady tint per agent, from its id, so one agent keeps one colour. */
const AGENT_TINTS = ["#4f6bed", "#d97745", "#2f9e6e", "#9b5de5", "#c2417a", "#2f8fb3", "#b08a1e"];
const idHash = (memberId = "") => {
  let h = 0;
  for (let i = 0; i < memberId.length; i += 1) h = (h * 31 + memberId.charCodeAt(i)) >>> 0;
  return h;
};
export const agentTint = (memberId = "") => AGENT_TINTS[idHash(memberId) % AGENT_TINTS.length];

/* A member's face is a line face drawn from a seed. The stored avatar is
   "face:<seed>" ("beam:<seed>" from the earlier beam faces reads the same);
   an agent that has not chosen one gets the face of its id, a person shows
   their initial until they choose. Anything else stored (an older emoji
   pick) falls back to that default. */
export const AVATAR_PREFIX = "face:";
const AVATAR_PREFIXES = [AVATAR_PREFIX, "beam:"];
export const AVATAR_CHOICE_COUNT = 18;
/* A set of faces for a member to choose from; set 0 starts with the
   default face, each later set ("shuffle") is new. */
export const avatarChoices = (member, batch = 0) => {
  const id = member?.member_id || "";
  return Array.from({ length: AVATAR_CHOICE_COUNT }, (_, i) => {
    if (!batch) return i === 0 ? id : `${id}#${i}`;
    return `${id}#${batch}.${i}`;
  });
};
export const memberAvatar = (member) => {
  const stored = member?.avatar;
  const prefix =
    typeof stored === "string" ? AVATAR_PREFIXES.find((p) => stored.startsWith(p)) : null;
  if (prefix) return stored.slice(prefix.length) || null;
  if (member?.kind === "agent") return member.member_id || null;
  return null;
};

/* How an agent can be reached, from what the member list already carries
   (no Bridge call), in the three tiers of #556:
   - "live" (online): its session hears every message;
   - "idle" (away): its session is open; an @ wakes it at once, other
     messages only if its cheap check says they need it;
   - "away" (offline): nothing listens with a heartbeat. An @ brings it back
     only if it set up a login waiter (which reads quietly), slowly;
   - "unjoined": it never paired (the invite was not used, or expired).
   People, the owner included, have no reach. */
export const agentReach = (member) => {
  if (member?.kind !== "agent") return null;
  if (member.presence === "online") return "live";
  // Away (#556): its session is open and listening, but only an @, or a
  // message its cheap check says needs it, wakes it.
  if (member.presence === "idle") return "idle";
  if (member.last_seen_at == null) return "unjoined";
  return "away";
};

/* An agent whose session is listening right now: online or away. */
export const isListening = (reach) => reach === "live" || reach === "idle";

/* Colour for a reach: online is green, away yellow; offline and never
   joined have no tone (the quiet grey). */
export const reachTone = (reach) => ({ live: "good", idle: "wait" }[reach] || null);

const initial = (name) => {
  const s = String(name || "").trim();
  return s ? Array.from(s)[0].toUpperCase() : "?";
};

export const RoomAvatar = ({ member, size = 28, dot = true }) => {
  const c = useRoomPalette();
  const isAgent = member?.kind === "agent";
  const reach = agentReach(member);
  const avatar = memberAvatar(member);
  const glyph = avatar ? <LineFace seed={avatar} size={size} /> : initial(member?.display_name);
  return (
    <div style={{ position: "relative", width: size, height: size, flexShrink: 0 }}>
      <div
        aria-hidden="true"
        style={{
          width: size,
          height: size,
          borderRadius: PILL,
          background: isAgent
            ? agentTint(member?.member_id)
            : c.isDark
              ? "#3a3a40"
              : "#e4e4e8",
          color: isAgent ? "#fff" : c.text,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          fontSize: size * 0.45,
          lineHeight: 1,
          fontFamily: c.font,
          fontWeight: 500,
          userSelect: "none",
        }}
      >
        {glyph}
      </div>
      {isAgent && dot && (
        /* Presence, readable at a glance: a solid green dot while it
           is online, a solid yellow one while it is away, a hollow grey
           ring otherwise. The avatar
           itself never greys out. */
        <div
          data-testid="room-avatar-reach"
          data-reach={reach}
          style={{
            position: "absolute",
            right: -2,
            bottom: -2,
            width: Math.max(9, Math.round(size * 0.36)),
            height: Math.max(9, Math.round(size * 0.36)),
            boxSizing: "border-box",
            borderRadius: PILL,
            background: isListening(reach) ? statusColor(reachTone(reach), c.isDark) : c.ring,
            border: isListening(reach) ? "none" : `2px solid ${c.isDark ? "#8a8a92" : "#9a9aa2"}`,
            boxShadow: `0 0 0 2px ${c.ring}`,
          }}
        />
      )}
    </div>
  );
};

/* A room's mark in the Chats list: its members' avatars at the row's icon
   size. One member besides the owner shows whole; two or more show the first
   two as an overlapping pair, the front one cut out of the row by a ring in
   the sidebar colour. The preview lists the owner last, so a room with only
   its owner shows the owner. */
export const RoomIconMark = ({ members = [], size = 15 }) => {
  const others = members.filter((m) => m.role !== "owner");
  const shown = (others.length ? others : members).slice(0, 2);
  if (!shown.length) return null;
  if (shown.length === 1) {
    return <RoomAvatar member={shown[0]} size={size} dot={false} />;
  }
  const small = Math.round(size * 0.74);
  return (
    <div
      data-testid="room-icon-mark"
      style={{ position: "relative", width: size, height: size, flexShrink: 0 }}
    >
      <div style={{ position: "absolute", left: 0, top: 0 }}>
        <RoomAvatar member={shown[0]} size={small} dot={false} />
      </div>
      <div
        style={{
          position: "absolute",
          right: -1,
          bottom: -1,
          padding: 1,
          borderRadius: PILL,
          background: "var(--pupu-sidebar)",
        }}
      >
        <RoomAvatar member={shown[1]} size={small} dot={false} />
      </div>
    </div>
  );
};

export const RoomTag = ({ children, tone }) => {
  const c = useRoomPalette();
  return (
    <span
      style={{
        fontSize: 11,
        lineHeight: "16px",
        padding: "0 6px",
        borderRadius: CONTROL_RADIUS,
        background: c.bubble,
        color: tone ? statusColor(tone, c.isDark) : c.muted,
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </span>
  );
};

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* A message's text with each "@Name" of a mentioned member highlighted,
   and "@all" (in English or the user's language) when it mentions anyone.
   Agents often address someone by name without the "@", or not by name at
   all, though the message did notify them (#556): a mentioned member the
   text names without "@" is highlighted where it is named; one the text
   does not name at all gets an "@Name" in front. An "@Name" of someone the
   message did not mention stays plain: it notified nobody. Names in
   `quietNames` (the reader's own) get no "@Name" in front. */
/* Which names a message's text highlights (`tokens`) and which mentioned
   members it does not name at all (`missing`, drawn as "@Name" in front). */
const useMentionPlan = (body, mentionNames, quietNames) => {
  const { t } = useTranslation();
  const names = Array.from(new Set(mentionNames.filter(Boolean)));
  const allTokens = names.length ? ["@all", `@${t("rooms.mention.all")}`] : [];
  const coversAll = allTokens.some((token) => body.includes(token));
  const bare = names.filter((n) => !body.includes(`@${n}`) && body.includes(n));
  const missing = coversAll
    ? []
    : names.filter((n) => !body.includes(n) && !quietNames.includes(n));
  const tokens = Array.from(new Set([...names.map((n) => `@${n}`), ...bare, ...allTokens]))
    .sort((a, b) => b.length - a.length);
  return { tokens, missing };
};

const MentionChip = ({ label, lead = false }) => {
  const c = useRoomPalette();
  return (
    <span
      data-mention-lead={lead ? "true" : undefined}
      style={{
        color: c.accent,
        background: c.mention,
        borderRadius: CONTROL_RADIUS,
        padding: "0 3px",
        ...(lead ? { marginRight: 4 } : null),
      }}
    >
      {label}
    </span>
  );
};

/* A run of plain text with its tokens as chips and its emoji as Fluent. */
const renderMentionRun = (text, tokens, keyPrefix) => {
  if (!tokens.length) return renderFluentEmoji(text, keyPrefix);
  const parts = text.split(new RegExp(`(${tokens.map(escapeRegExp).join("|")})`));
  return parts.map((part, i) =>
    tokens.includes(part) ? (
      <MentionChip key={`${keyPrefix}-${i}`} label={part} />
    ) : (
      <span key={`${keyPrefix}-${i}`}>{renderFluentEmoji(part, `${keyPrefix}-p${i}`)}</span>
    ),
  );
};

/* A message's text with each "@Name" of a mentioned member highlighted,
   and "@all" (in English or the user's language) when it mentions anyone.
   Agents often address someone by name without the "@", or not by name at
   all, though the message did notify them (#556): a mentioned member the
   text names without "@" is highlighted where it is named; one the text
   does not name at all gets an "@Name" in front. An "@Name" of someone the
   message did not mention stays plain: it notified nobody. Names in
   `quietNames` (the reader's own) get no "@Name" in front. */
export const RoomRichText = ({ text, mentionNames = [], quietNames = [] }) => {
  const body = String(text ?? "");
  const { tokens, missing } = useMentionPlan(body, mentionNames, quietNames);
  const lead = missing.map((n, i) => <MentionChip key={`lead-${i}`} label={`@${n}`} lead />);
  if (!tokens.length) return renderFluentEmoji(body);
  return [...lead, ...renderMentionRun(body, tokens, "p")];
};

/* Room messages are Markdown, drawn by the same renderer as chat answers
   (tables, lists, code), with the mention chips and Fluent emoji of
   RoomRichText on the text outside code. Single newlines stay line breaks,
   as people type them in a room. */
const ROOM_MARKDOWN_OPTIONS = Object.freeze({ simpleLineBreaks: true });
const MARKDOWN_ESCAPE = /[\\`*_{}[\]()#+\-.!|<>~]/g;
const BLOCK_START = /^\s*(?:#{1,6}\s|>|[-*+]\s|\d+[.)]\s|\||```|~~~)/;

/* A link in a room message never navigates the app window: web and mail
   links open outside (the window's open handler sends http(s) and mailto to
   the browser and the mail app); a local file an agent cites opens in the
   system's default app through LocalFileLink, which keeps a relative path as
   text with its target as the tooltip. Anything else stays text too. A
   same-origin path would otherwise load the app itself at that path and
   break its relative assets. */
const EXTERNAL_LINK = /^(?:https?:|mailto:)/i;
const RoomLink = ({ href, children, className, title, "data-local-href": localHref }) => {
  const c = useRoomPalette();
  if (localHref) {
    return (
      <LocalFileLink target={localHref} className={className} inertColor={c.accent}>
        {children}
      </LocalFileLink>
    );
  }
  if (typeof href === "string" && EXTERNAL_LINK.test(href.trim())) {
    return (
      <a href={href} className={className} title={title || href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  }
  return (
    <span data-room-link="inert" className={className} title={href || title} style={{ color: c.accent }}>
      {children}
    </span>
  );
};
const ROOM_MARKDOWN_COMPONENTS = Object.freeze({ a: RoomLink });

export const RoomMarkdown = ({ text, mentionNames = [], quietNames = [], fontSize = 14.5, lineHeight = 1.55, color }) => {
  const c = useRoomPalette();
  const body = String(text ?? "");
  const { tokens, missing } = useMentionPlan(body, mentionNames, quietNames);
  /* Unnamed mentioned members lead the text as "@Name", on the first line
     unless that line starts a block (a table, list or heading). */
  const leadText = missing.map((n) => `@${n.replace(MARKDOWN_ESCAPE, "\\$&")}`).join(" ");
  const markdown = !leadText ? body : BLOCK_START.test(body) ? `${leadText}\n\n${body}` : `${leadText} ${body}`;
  const tokenKey = tokens.join("\u0000");
  const renderText = useMemo(
    () => (value, key) => renderMentionRun(value, tokenKey ? tokenKey.split("\u0000") : [], `t${key}`),
    [tokenKey],
  );
  const style = useMemo(
    () => ({
      fontSize,
      lineHeight,
      color: color || c.text,
      blockGap: 8,
      whiteSpace: "normal",
      overflowWrap: "break-word",
      overflowX: "auto",
      minWidth: 0,
    }),
    [c.text, color, fontSize, lineHeight],
  );
  return (
    <Markdown
      className="room-markdown"
      markdown={markdown}
      options={ROOM_MARKDOWN_OPTIONS}
      components={ROOM_MARKDOWN_COMPONENTS}
      renderText={renderText}
      style={style}
    />
  );
};

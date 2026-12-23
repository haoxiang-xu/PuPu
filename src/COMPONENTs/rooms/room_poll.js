import { memo, useState } from "react";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { CONTROL_RADIUS, REGION_RADIUS, fieldBorder, statusColor } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { PILL, RoomAvatar, RoomMarkdown, RoomTag, useRoomPalette } from "./room_atoms";

/* A poll in a room (#647, BC-P1/P2/P3): a message of kind "poll" whose
   text is the question and whose one poll block lists the options. Posting
   it @s everyone; every member votes, agents with `pupu-room vote`, the
   owner here by pressing an option. Who started it, or the owner, closes
   it. Votes and the closing arrive as vote.changed / poll.closed events
   (pollsFromEvents); the card only draws them. Corners come from the
   shared tiers: REGION_RADIUS for the card, CONTROL_RADIUS for an option,
   a pill for marks and avatars. */

const MAX_FACES = 4;

/* The poll block of a message, from data the renderer did not validate
   itself; null when there is none it understands. */
export const pollOf = (item) => {
  if (!item || item.kind !== "poll" || !Array.isArray(item.blocks)) return null;
  const block = item.blocks.find((b) => b && b.type === "poll");
  if (!block || !Array.isArray(block.options)) return null;
  const options = block.options.filter((o) => typeof o === "string");
  if (options.length < 2) return null;
  return { options, multiple: block.multiple === true };
};

/* What pressing option `index` makes of `mine`: one pick replaces the
   other, pressing your pick again takes it back; with several allowed,
   each press toggles that one. */
export const nextChoices = (mine, index, multiple) => {
  const held = mine.includes(index);
  if (!multiple) return held ? [] : [index];
  return (held ? mine.filter((c) => c !== index) : [...mine, index]).sort((a, b) => a - b);
};

/* Counts per option, the owner's picks, who voted for each option, and
   whom the poll still waits on (the members it @ed that are in the room
   and have not voted). */
export const tallyPoll = ({ poll, state, ownerId, mentions = [], membersById = {} }) => {
  const votes = state?.votes || [];
  const voters = poll.options.map(() => []);
  for (const vote of votes) {
    for (const choice of vote.choices) if (voters[choice]) voters[choice].push(vote.memberId);
  }
  const voted = new Set(votes.map((v) => v.memberId));
  const counts = voters.map((ids) => ids.length);
  const top = Math.max(0, ...counts);
  return {
    counts,
    voters,
    total: votes.length,
    top,
    mine: votes.find((v) => v.memberId === ownerId)?.choices || [],
    waitingOn: mentions.filter((id) => !voted.has(id) && membersById[id]?.status !== "removed" && membersById[id]),
  };
};

const Mark = ({ picked, multiple, c, accent }) => (
  <span
    aria-hidden="true"
    style={{
      width: 14,
      height: 14,
      flexShrink: 0,
      borderRadius: multiple ? CONTROL_RADIUS : PILL,
      boxShadow: picked ? "none" : `inset 0 0 0 1.5px ${c.muted}`,
      background: picked ? accent : "transparent",
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      opacity: picked ? 1 : 0.7,
    }}
  >
    {picked && (
      <svg width="10" height="10" viewBox="0 0 12 12" style={{ display: "block" }}>
        <path d="M3 6.2 5 8.2 9 4" fill="none" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )}
  </span>
);

const Faces = ({ ids, membersById, c }) => {
  if (!ids.length) return null;
  const shown = ids.slice(0, MAX_FACES);
  return (
    <span style={{ display: "inline-flex", alignItems: "center", flexShrink: 0 }}>
      {shown.map((id, i) => (
        <span
          key={id}
          title={membersById[id]?.display_name || undefined}
          style={{ marginLeft: i ? -5 : 0, borderRadius: PILL, boxShadow: `0 0 0 1.5px ${c.ring}`, display: "inline-flex" }}
        >
          <RoomAvatar member={membersById[id] || { member_id: id }} size={16} dot={false} />
        </span>
      ))}
    </span>
  );
};

const OptionRow = ({ label, index, count, total, ids, picked, leading, multiple, closed, canVote, busy, onPress, membersById, c, accent }) => {
  const reducedMotion = useReducedMotion();
  const [hover, setHover] = useState(false);
  const share = total > 0 ? count / total : 0;
  const pressable = canVote && !closed && !busy;
  const strong = closed ? leading : picked;
  return (
    <button
      type="button"
      data-testid="room-poll-option"
      data-index={index}
      data-picked={picked ? "true" : undefined}
      aria-pressed={canVote ? picked : undefined}
      disabled={!pressable}
      onClick={pressable ? () => onPress(index) : undefined}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        font: "inherit",
        position: "relative",
        display: "flex",
        alignItems: "center",
        gap: 8,
        width: "100%",
        minHeight: 32,
        padding: "6px 10px",
        border: "none",
        borderRadius: CONTROL_RADIUS,
        background: c.isDark ? "rgba(255,255,255,0.045)" : "rgba(0,0,0,0.035)",
        /* Hover draws an edge, so the share behind the row stays readable. */
        boxShadow: picked
          ? `inset 0 0 0 1px ${accent}`
          : hover && pressable
            ? `inset 0 0 0 1px ${fieldBorder(c.isDark)}`
            : "none",
        cursor: pressable ? "pointer" : "default",
        textAlign: "left",
        overflow: "hidden",
        transition: reducedMotion ? "none" : "background-color 120ms ease, box-shadow 120ms ease",
      }}
    >
      {/* The share of votes, as a wash behind the row. */}
      <span
        aria-hidden="true"
        data-testid="room-poll-share"
        style={{
          position: "absolute",
          inset: 0,
          width: `${share * 100}%`,
          background: strong ? accent : c.isDark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.055)",
          opacity: strong ? 0.16 : 1,
          borderRadius: CONTROL_RADIUS,
          transition: reducedMotion ? "none" : "width 320ms cubic-bezier(0.2, 0, 0, 1)",
          pointerEvents: "none",
        }}
      />
      <span style={{ position: "relative", display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
        {canVote && !closed ? <Mark picked={picked} multiple={multiple} c={c} accent={accent} /> : null}
        <span
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 13,
            lineHeight: "18px",
            color: c.text,
            fontWeight: strong ? 500 : 400,
            overflowWrap: "anywhere",
          }}
        >
          {label}
        </span>
        <Faces ids={ids} membersById={membersById} c={c} />
        <span style={{ fontSize: 12, color: c.muted, fontVariantNumeric: "tabular-nums", minWidth: 14, textAlign: "right" }}>{count}</span>
      </span>
    </button>
  );
};

export const PollCard = memo(({ item, state, ownerId, membersById = {}, onVote, onClose }) => {
  const { t } = useTranslation();
  const c = useRoomPalette();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const poll = pollOf(item);
  if (!poll) return <RoomMarkdown text={item.text} mentionNames={item.mentionNames} quietNames={item.quietNames} />;
  const closed = Boolean(state?.closedBy);
  const tally = tallyPoll({ poll, state, ownerId, mentions: item.mentions, membersById });
  const canVote = Boolean(ownerId && onVote);
  const accent = c.accent;
  const act = async (fn) => {
    setBusy(true);
    setFailed(false);
    try {
      await fn();
    } catch (_error) {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const press = (index) => act(() => onVote(item.seq, nextChoices(tally.mine, index, poll.multiple)));
  /* The reader is the owner: they read "you", first. */
  const names = [...tally.waitingOn]
    .sort((a, b) => (a === ownerId ? -1 : b === ownerId ? 1 : 0))
    .map((id) => (id === ownerId ? t("rooms.poll.you") : membersById[id]?.display_name))
    .filter(Boolean);
  return (
    <div
      data-testid="room-poll-card"
      data-state={closed ? "closed" : "open"}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 8,
        width: 420,
        maxWidth: "100%",
        padding: "10px 12px 10px",
        borderRadius: REGION_RADIUS,
        backgroundColor: c.isDark ? "rgba(255,255,255,0.035)" : "rgba(0,0,0,0.025)",
        border: `1px solid ${c.hairline}`,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <Icon src="bar_chart" style={{ width: 13, height: 13 }} color={c.muted} />
        <span style={{ fontSize: 11.5, color: c.muted }}>
          {t(poll.multiple ? "rooms.poll.pick_any" : "rooms.poll.pick_one")}
        </span>
        <span style={{ flex: 1 }} />
        {closed && <RoomTag>{t("rooms.poll.closed")}</RoomTag>}
      </div>
      <div
        data-testid="room-poll-question"
        style={{ fontSize: 14, lineHeight: 1.45, fontWeight: 500, color: c.text, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
      >
        {item.text}
      </div>
      <div role="group" aria-label={item.text} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {poll.options.map((label, i) => (
          <OptionRow
            key={i}
            label={label}
            index={i}
            count={tally.counts[i]}
            total={tally.total}
            ids={tally.voters[i]}
            picked={tally.mine.includes(i)}
            leading={tally.top > 0 && tally.counts[i] === tally.top}
            multiple={poll.multiple}
            closed={closed}
            canVote={canVote}
            busy={busy}
            onPress={press}
            membersById={membersById}
            c={c}
            accent={accent}
          />
        ))}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 20, flexWrap: "wrap" }}>
        <span data-testid="room-poll-summary" style={{ fontSize: 11.5, color: c.muted, flex: 1, minWidth: 0 }}>
          {t("rooms.poll.voted", { count: tally.total })}
          {!closed && names.length > 0 ? ` · ${t("rooms.poll.waiting_on", { names: names.join(", ") })}` : ""}
          {closed && membersById[state.closedBy]
            ? ` · ${t("rooms.poll.closed_by", { name: membersById[state.closedBy].display_name })}`
            : ""}
        </span>
        {failed && (
          <span data-testid="room-poll-failed" style={{ fontSize: 11.5, color: statusColor("bad", c.isDark) }}>
            {t("rooms.poll.failed")}
          </span>
        )}
        {!closed && onClose && (
          <button
            type="button"
            data-testid="room-poll-close"
            disabled={busy}
            onClick={busy ? undefined : () => act(() => onClose(item.seq))}
            style={{
              border: "none",
              background: "transparent",
              font: "inherit",
              padding: "2px 4px",
              borderRadius: CONTROL_RADIUS,
              fontSize: 11.5,
              color: accent,
              cursor: busy ? "default" : "pointer",
            }}
          >
            {t("rooms.poll.close")}
          </button>
        )}
      </div>
    </div>
  );
});

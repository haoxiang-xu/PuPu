import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import ArcSpinner from "../../BUILTIN_COMPONENTs/spinner/arc_spinner";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import PanelInput from "../agents/pages/recipes_page/detail_panel/panel_input";
import { CONTROL_RADIUS, statusColor } from "../agents/pages/recipes_page/detail_panel/panel_style";
import AppIcon from "../app-icon/app_icon";
import { DETAIL_RADIUS } from "../agents/pages/recipes_page/canvas_chrome";
import { openAgent, roomsClient } from "../../SERVICEs/rooms_store";
import useAgentAccounts from "./use_agent_accounts";
import {
  AVATAR_PREFIX,
  PILL,
  RoomAvatar,
  RoomTag,
  agentReach,
  isListening,
  avatarChoices,
  memberAvatar,
  platformLabel,
  reachTone,
  useRoomPalette,
} from "./room_atoms";
import { LineFace } from "./room_line_face";
import { onboardingChecks, protocolOf } from "./room_transcript";

/* Who is in a room and how an agent gets in (#556, design B): the faces in
   the top bar open this small list, under them. A row opens that member's
   own page; "Add an agent" opens a page that goes top to bottom: a face, a
   name, copy the invite, then it waits, live, until the agent joins. One
   page at a time, so nothing jumps between blocks. The owner is the one
   looking: never listed. The invite text is for the agent, not for reading:
   only a button copies it. The Agent Bridge shows only when it is down. */

const WIDTH = 320;
const GAP = 8;
const MARGIN = 12;
const ENTER_MS = 200;
const EXIT_MS = 130;
const FACE = 34;
/* The add page offers one row of faces; a member's own page the full set. */
const FACES_IN_A_ROW = 6;
const TICK_MS = 30 * 1000;

const minutesLeft = (expiresAt, now) => Math.max(0, Math.ceil((expiresAt - now) / 60000));

const formatTime = (ms) => {
  if (!Number.isFinite(ms)) return "";
  try {
    return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
};

/* A minute clock for the "min left" lines, only while something waits. */
const useNow = (running) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [running]);
  return now;
};

const copyText = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
};

/* The page's one filled button: the step that moves things forward. */
export const PrimaryButton = ({ icon, label, onClick, disabled, testId }) => {
  const c = useRoomPalette();
  const ink = c.isDark ? "#151517" : "#ffffff";
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      disabled={disabled}
      style={{
        width: "100%",
        height: 32,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        border: "none",
        borderRadius: CONTROL_RADIUS,
        background: c.isDark ? "#e9e9ee" : "#1f1f24",
        color: ink,
        opacity: disabled ? 0.4 : 1,
        fontFamily: c.font,
        fontSize: 12.5,
        cursor: disabled ? "default" : "pointer",
      }}
    >
      {icon && <Icon src={icon} style={{ width: 14, height: 14 }} color={ink} />}
      {label}
    </button>
  );
};

/* A quiet full-width row: list entries and a member's rarer actions. */
export const RowButton = ({ children, onClick, testId, danger, disabled, padding = "7px 8px", ...rest }) => {
  const c = useRoomPalette();
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      disabled={disabled}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        width: "100%",
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding,
        border: "none",
        borderRadius: CONTROL_RADIUS,
        background: hover && !disabled ? c.region : "transparent",
        color: danger ? statusColor("bad", c.isDark) : c.text,
        fontFamily: c.font,
        fontSize: 13,
        textAlign: "left",
        cursor: disabled ? "default" : "pointer",
      }}
      {...rest}
    >
      {children}
    </button>
  );
};

/* A compact filled or quiet button inside a row: "Add". */
export const SmallButton = ({ icon, label, onClick, disabled, primary, testId }) => {
  const c = useRoomPalette();
  const ink = primary ? (c.isDark ? "#151517" : "#ffffff") : c.text;
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      disabled={disabled}
      style={{
        height: 26,
        padding: "0 10px",
        display: "flex",
        alignItems: "center",
        gap: 4,
        flexShrink: 0,
        border: primary ? "none" : `1px solid ${c.border}`,
        borderRadius: CONTROL_RADIUS,
        background: primary ? (c.isDark ? "#e9e9ee" : "#1f1f24") : "transparent",
        color: ink,
        opacity: disabled ? 0.4 : 1,
        fontFamily: c.font,
        fontSize: 12,
        cursor: disabled ? "default" : "pointer",
      }}
    >
      {icon && <Icon src={icon} style={{ width: 12, height: 12 }} color={ink} />}
      {label}
    </button>
  );
};

const Waiting = ({ text }) => {
  const c = useRoomPalette();
  return (
    <div data-testid="room-members-waiting" style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
      <ArcSpinner size={13} stroke_width={2} color={c.muted} />
      <span style={{ fontSize: 11.5, color: c.muted }}>{text}</span>
    </div>
  );
};

/* Faces to choose from, the chosen one ringed; the arrows draw a new set.
   A person can go back to their initial. */
export const FacePicker = ({ seedOf, selected, onPick, disabled, count, initial = false }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const [batch, setBatch] = useState(0);
  const seeds = count ? seedOf(batch).slice(0, count) : seedOf(batch);
  return (
    <div data-testid="room-avatar-choices" role="group" aria-label={t("rooms.members.change_face")} style={{ display: "flex", flexWrap: "wrap", gap: 5, alignItems: "center" }}>
      {initial && (
        <button
          type="button"
          data-testid="room-avatar-choice"
          data-avatar=""
          aria-pressed={!selected}
          disabled={disabled}
          onClick={() => onPick(null)}
          style={{
            width: FACE,
            height: FACE,
            padding: 0,
            border: "none",
            borderRadius: FACE,
            background: c.region,
            color: c.text,
            fontFamily: c.font,
            fontSize: 12,
            boxShadow: !selected ? `0 0 0 2px ${c.accent}` : "none",
            cursor: disabled ? "default" : "pointer",
          }}
        >
          Aa
        </button>
      )}
      {seeds.map((seed) => (
        <button
          key={seed}
          type="button"
          data-testid="room-avatar-choice"
          data-avatar={seed}
          aria-pressed={selected === seed}
          disabled={disabled}
          onClick={() => onPick(seed)}
          style={{
            width: FACE,
            height: FACE,
            padding: 0,
            border: "none",
            borderRadius: FACE,
            overflow: "hidden",
            boxShadow: selected === seed ? `0 0 0 2px ${c.accent}` : "none",
            cursor: disabled ? "default" : "pointer",
            flexShrink: 0,
          }}
        >
          <LineFace seed={seed} size={FACE} />
        </button>
      ))}
      <button
        type="button"
        data-testid="room-avatar-shuffle"
        aria-label={t("rooms.members.avatar_shuffle")}
        title={t("rooms.members.avatar_shuffle")}
        disabled={disabled}
        onClick={() => setBatch((b) => b + 1)}
        style={{ width: 28, height: FACE, padding: 0, border: "none", background: "transparent", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}
      >
        <Icon src="refresh" style={{ width: 15, height: 15 }} color={c.muted} />
      </button>
    </div>
  );
};

/* The face, pressable, with a small pencil on its corner: the way a
   contact's photo says it can be changed. */
export const FaceButton = ({ face, label, expanded, onClick, testId = "agent-face-edit" }) => {
  const c = useRoomPalette();
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={label}
      title={label}
      aria-expanded={expanded}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{ position: "relative", flexShrink: 0, padding: 0, border: "none", background: "transparent", borderRadius: PILL, cursor: "pointer" }}
    >
      <div style={{ opacity: hover ? 0.85 : 1, transition: "opacity 0.15s ease" }}>
        <RoomAvatar member={face} size={44} dot={false} />
      </div>
      <span
        aria-hidden="true"
        style={{
          position: "absolute",
          right: -4,
          bottom: -4,
          width: 20,
          height: 20,
          boxSizing: "border-box",
          borderRadius: PILL,
          background: c.card,
          border: `1px solid ${c.border}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Icon src="edit_pen" style={{ width: 11, height: 11 }} color={hover ? c.text : c.muted} />
      </span>
    </button>
  );
};

const PageHeader = ({ title, onBack }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4, padding: onBack ? "2px 0 10px" : "5px 8px 12px" }}>
      {onBack && (
        <button
          type="button"
          data-testid="room-members-back"
          aria-label={t("rooms.members.back")}
          onClick={onBack}
          style={{ width: 24, height: 24, padding: 0, border: "none", background: "transparent", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: CONTROL_RADIUS, cursor: "pointer" }}
        >
          <Icon src="arrow_left" style={{ width: 15, height: 15 }} color={c.muted} />
        </button>
      )}
      <span style={{ fontSize: 13.5, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</span>
    </div>
  );
};

export const FieldLabel = ({ children }) => {
  const c = useRoomPalette();
  return <div style={{ fontSize: 11.5, color: c.muted, marginBottom: 4 }}>{children}</div>;
};

/* A usual agent's name in one press, with its app icon. */
const NameChip = ({ app, picked, disabled, onPick }) => {
  const c = useRoomPalette();
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      data-testid="room-member-name-chip"
      aria-pressed={picked}
      disabled={disabled}
      onClick={onPick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        height: 26,
        padding: "0 9px 0 5px",
        display: "flex",
        alignItems: "center",
        gap: 6,
        border: `1px solid ${picked ? c.accent : c.border}`,
        borderRadius: CONTROL_RADIUS,
        background: hover && !disabled ? c.region : "transparent",
        color: c.text,
        fontFamily: c.font,
        fontSize: 12,
        cursor: disabled ? "default" : "pointer",
      }}
    >
      <AppIcon app={app.icon} size={17} isDark={c.isDark} />
      {app.name}
    </button>
  );
};

/* One line on how a member stands, in the tone of its reach. */
export const memberStatusLine = ({ member, pendingInvite, t, paired = false, short = false }) => {
  const reach = agentReach(member);
  if (!reach) return { text: "", tone: null };
  /* An account paired in another room, seated here, not heard from here
     yet (#556): it is not "not joined", it is not listening here. */
  if (reach === "unjoined" && paired && !pendingInvite) return { text: t("rooms.agents.not_listening_here"), tone: "wait" };
  if (reach === "away" && member.last_seen_at) {
    return { text: t("rooms.members.offline_since", { time: formatTime(member.last_seen_at) }), tone: null };
  }
  if (reach === "unjoined" && pendingInvite) return { text: t("rooms.members.invited"), tone: null, waiting: true };
  return { text: t(`rooms.${short ? "reach_short" : "reach"}.${reach}`), tone: short ? null : reachTone(reach) };
};

const ListPage = ({ members, invites, bridge, onOpen, onAdd, progressOf = () => null, pairedOf = () => false }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  /* Every agent behind on the room rules: one line, not a tag on each. */
  const todos = members.map((m) => progressOf(m));
  const behind = todos.filter((x) => x?.update).length;
  const joined = members.filter((m) => m.kind === "agent" && agentReach(m) !== "unjoined").length;
  const allBehind = behind > 1 && behind === joined;
  return (
    <div>
      {allBehind && (
        <div data-testid="room-members-all-update" style={{ padding: "2px 8px 6px", fontSize: 11.5, color: statusColor("wait", c.isDark) }}>
          {t("rooms.protocol.all_need_update", { count: behind })}
        </div>
      )}
      {members.map((m, index) => {
        const pending = invites.find((i) => i.state === "pending" && i.member_id === m.member_id);
        const status = memberStatusLine({ member: m, pendingInvite: pending, t, paired: pairedOf(m), short: true });
        const todo = allBehind ? null : todos[index];
        return (
          <RowButton key={m.member_id} testId="room-member-row" data-member-id={m.member_id} onClick={() => onOpen(m.member_id)}>
            <RoomAvatar member={m} size={28} />
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.display_name}</span>
              {status.text && (
                <span
                  data-testid="room-member-reach"
                  data-reach={agentReach(m) || ""}
                  style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11.5, color: status.tone ? statusColor(status.tone, c.isDark) : c.muted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                >
                  {status.waiting && <ArcSpinner size={10} stroke_width={2} color={c.muted} />}
                  {status.text}
                </span>
              )}
            </span>
            {todo && (
              <span data-testid="room-member-onboarding" data-tone={todo.tone || ""} style={{ flexShrink: 0 }}>
                <RoomTag tone={todo.tone}>{t(todo.key, todo.vars)}</RoomTag>
              </span>
            )}
            <Icon src="arrow_left" style={{ width: 12, height: 12, transform: "rotate(180deg)", opacity: 0.6 }} color={c.muted} />
          </RowButton>
        );
      })}
      {members.length > 0 && <div style={{ height: 1, background: c.hairline, margin: "6px 8px" }} />}
      <RowButton testId="room-member-add" onClick={onAdd}>
        <span style={{ width: 28, display: "flex", justifyContent: "center" }}>
          <Icon src="add" style={{ width: 16, height: 16 }} color={c.muted} />
        </span>
        {t("rooms.members.add_agent")}
      </RowButton>
      {bridge && !bridge.running && (
        <div data-testid="room-bridge-off" style={{ display: "flex", gap: 8, padding: "8px 8px 2px", fontSize: 11.5, lineHeight: 1.5, color: statusColor("wait", c.isDark) }}>
          {t("rooms.bridge.off_hint")}
        </div>
      )}
    </div>
  );
};

/* Pairing a new agent. The Teams guide's Copy invite window (#637) is this
   page too, with a room of its own to make first: `ensureRoom` then answers
   with the room's id, `renderRoomField` draws its name field, and `apps`
   offers the usual agents' names in one press. `active` is false while that
   window is closed. */
export const PairPage = ({
  roomId,
  ensureRoom,
  renderRoomField,
  apps = null,
  active = true,
  members,
  bridge,
  run,
  busy,
  onBack,
  onCreated,
  onDone,
  title,
  nameLabel,
  createLabel,
  doneLabel,
  children,
}) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  // Seeds for a member that does not exist yet: a key of this page's own.
  const draftKey = useMemo(() => `new_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, []);
  const [name, setName] = useState("");
  const [face, setFace] = useState(draftKey);
  const nameRef = useRef(null);
  useEffect(() => {
    if (!active) return undefined;
    const timer = setTimeout(() => nameRef.current?.focus?.(), 0);
    return () => clearTimeout(timer);
  }, [active]);
  const [created, setCreated] = useState(null);
  /* The seat already made, when only its invite failed: a retry reuses it. */
  const seatRef = useRef(null);
  const member = created ? members.find((m) => m.member_id === created.memberId) : null;
  const joined = Boolean(member?.last_seen_at);
  const now = useNow(Boolean(created) && !joined);
  const bridgeOn = Boolean(bridge?.running);
  /* Not down until Main has said so: it is started as this page opens. */
  const bridgeDown = Boolean(bridge) && !bridgeOn;
  const expired = Boolean(created) && !joined && now >= created.expiresAt;

  const issue = async (room, seat) => {
    const invite = await roomsClient.issueInvite(room, seat.memberId);
    const copied = await copyText(invite.instruction);
    setCreated({ ...seat, roomId: room, instruction: invite.instruction, expiresAt: invite.invite?.expires_at, copied });
  };

  const create = () =>
    run(async () => {
      const display = name.trim();
      if (!display) throw new Error(t("rooms.members.name_required"));
      const room = ensureRoom ? await ensureRoom() : roomId;
      if (seatRef.current?.name !== display) {
        // The tag stays "other" until the agent names its client at pairing.
        const { member: made } = await roomsClient.addMember(room, {
          kind: "agent",
          display_name: display,
          platform: "other",
          management: "external",
          avatar: `${AVATAR_PREFIX}${face}`,
        });
        seatRef.current = { memberId: made.member_id, name: display };
      }
      await issue(room, seatRef.current);
      onCreated?.({ roomId: room, memberId: seatRef.current.memberId });
    });
  const submitOnEnter = (e) => {
    /* Enter that only ends an input method's composition is not a send. */
    if (e.key !== "Enter" || e.nativeEvent?.isComposing) return;
    if (name.trim() && bridgeOn && !busy) create();
  };

  /* The same invite again, or a new one once it has run out. */
  const copyAgain = () => {
    if (expired) return run(() => issue(created.roomId, { memberId: created.memberId, name: created.name }));
    return copyText(created.instruction).then((copied) => setCreated((prev) => ({ ...prev, copied })));
  };

  return (
    <div data-testid="room-members-add">
      <PageHeader title={title || t("rooms.members.add_agent")} onBack={onBack} />
      <div style={{ padding: "0 8px 6px" }}>
        {!created ? (
          <>
            <FacePicker
              seedOf={(batch) => avatarChoices({ member_id: draftKey }, batch)}
              count={FACES_IN_A_ROW}
              selected={face}
              onPick={setFace}
              disabled={busy}
            />
            <div style={{ marginTop: 10 }}>
              {nameLabel && <FieldLabel>{nameLabel}</FieldLabel>}
              <PanelInput
                value={name}
                set_value={setName}
                placeholder={t("rooms.members.name_placeholder")}
                max_length={80}
                input_ref={nameRef}
                on_key_down={submitOnEnter}
                style={{ width: "100%", fontSize: 13, border: `1px solid ${c.border}` }}
              />
              {apps && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                  {apps.map((app) => (
                    <NameChip key={app.name} app={app} picked={name.trim() === app.name} disabled={busy} onPick={() => setName(app.name)} />
                  ))}
                </div>
              )}
            </div>
            {renderRoomField?.({ onKeyDown: submitOnEnter })}
            <div style={{ fontSize: 11.5, color: bridgeDown ? statusColor("wait", c.isDark) : c.muted, lineHeight: 1.5, margin: "10px 0" }}>
              {bridgeDown ? t("rooms.members.agent_hint_bridge_off") : t("rooms.members.invite_hint")}
            </div>
            <PrimaryButton
              testId="room-member-create"
              icon="copy"
              label={createLabel || t("rooms.members.create_invite")}
              disabled={busy || !name.trim() || !bridgeOn}
              onClick={create}
            />
          </>
        ) : (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
              <RoomAvatar member={member || { kind: "agent", member_id: created.memberId, avatar: `${AVATAR_PREFIX}${face}` }} size={FACE} />
              <span style={{ fontSize: 13.5 }}>{created.name}</span>
            </div>
            {joined ? (
              <>
                <div data-testid="room-member-joined" style={{ fontSize: 12.5, lineHeight: 1.5, marginBottom: 12 }}>
                  <span style={{ color: statusColor("good", c.isDark) }}>{t("rooms.members.joined")}</span>
                  {platformLabel(member.platform) ? ` · ${platformLabel(member.platform)}` : ""}
                </div>
                <PrimaryButton testId="room-member-done" label={doneLabel || t("rooms.members.done")} onClick={onDone} />
              </>
            ) : (
              <>
                <div style={{ fontSize: 11.5, color: c.muted, lineHeight: 1.5, marginBottom: 10 }}>{t("rooms.members.invite_hint")}</div>
                <PrimaryButton
                  testId="room-member-copy"
                  icon={created.copied && !expired ? "check" : "copy"}
                  label={t(`rooms.members.${expired ? "copy_new_invite" : created.copied ? "invite_copied" : "copy_invite"}`)}
                  disabled={busy}
                  onClick={copyAgain}
                />
                {!expired && (
                  <Waiting text={t("rooms.members.waiting", { name: created.name, minutes: minutesLeft(created.expiresAt, now) })} />
                )}
                {children}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
};

/* Rooms an account sits in, by name: "in Docs sprint, Release QA". */
const roomNames = (agent) => (agent.rooms || []).map((r) => r.name).join(", ");

/* Add an agent (#556 BC-009): agents you already paired come first, one
   press each, no invite; pairing a new one is the last row. With no agent
   to offer, it is the pairing page straight away. */
const AddPage = ({ roomId, members, bridge, run, busy, onBack, onDone, onClose, agents, skillVersion }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const [pairing, setPairing] = useState(false);
  /* Not offered: agents already here, and a twin whose name a member here
     already uses (names are unique in a room; merging is in Contacts). */
  const taken = new Set(
    members.filter((m) => m.status === "active").map((m) => String(m.display_name || "").trim().toLowerCase()),
  );
  const others = agents.filter(
    (a) =>
      !(a.rooms || []).some((r) => r.room_id === roomId) &&
      !taken.has(String(a.display_name || "").trim().toLowerCase()),
  );
  if (pairing || others.length === 0) {
    return (
      <PairPage
        roomId={roomId}
        members={members}
        bridge={bridge}
        run={run}
        busy={busy}
        onBack={others.length ? () => setPairing(false) : onBack}
        onDone={onDone}
        title={others.length ? t("rooms.agents.pair_new") : null}
      />
    );
  }
  return (
    <div data-testid="room-members-add">
      <PageHeader title={t("rooms.members.add_agent")} onBack={onBack} />
      <div style={{ padding: "0 8px 6px", fontSize: 11.5, color: c.muted }}>{t("rooms.agents.yours")}</div>
      {others.map((agent) => {
        const outdated = protocolOf(agent.onboarding, skillVersion).outdated;
        const where = roomNames(agent);
        return (
          <div
            key={agent.agent_id}
            data-testid="room-agent-option"
            data-agent-id={agent.agent_id}
            style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 8px" }}
          >
            <RoomAvatar member={{ kind: "agent", member_id: agent.agent_id, avatar: agent.avatar }} size={28} dot={false} />
            <span style={{ flex: 1, minWidth: 0, fontSize: 13 }}>
              <span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{agent.display_name}</span>
              <span style={{ display: "block", fontSize: 11.5, color: c.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {[platformLabel(agent.platform), where ? t("rooms.agents.in_rooms", { rooms: where }) : t("rooms.agents.no_rooms")]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              {(outdated || !agent.connected) && (
                <span style={{ display: "block", fontSize: 11.5, color: statusColor("wait", c.isDark) }}>
                  {t(agent.connected ? "rooms.agents.needs_update" : "rooms.agents.revoked")}
                </span>
              )}
            </span>
            <SmallButton
              testId="room-agent-add"
              icon="add"
              label={t("rooms.agents.add")}
              disabled={busy}
              onClick={() => run(() => roomsClient.addAgentToRoom(roomId, agent.agent_id)).then((r) => r && onDone())}
            />
          </div>
        );
      })}
      <div style={{ height: 1, background: c.hairline, margin: "6px 8px" }} />
      <RowButton testId="room-agent-pair-new" onClick={() => setPairing(true)}>
        <span
          style={{
            width: 28,
            height: 28,
            borderRadius: 999,
            border: `1.5px dashed ${c.muted}`,
            boxSizing: "border-box",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <Icon src="add" style={{ width: 14, height: 14 }} color={c.muted} />
        </span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "block" }}>{t("rooms.agents.pair_new")}</span>
          <span style={{ display: "block", fontSize: 11.5, color: c.muted }}>{t("rooms.agents.pair_new_hint")}</span>
        </span>
      </RowButton>
      <RowButton
        testId="room-agent-all"
        onClick={() => {
          onClose?.();
          openAgent(others[0].agent_id);
        }}
      >
        <span style={{ width: 28, display: "flex", justifyContent: "center", flexShrink: 0 }}>
          <Icon src="user" style={{ width: 15, height: 15 }} color={c.muted} />
        </span>
        <span style={{ color: c.muted }}>{t("rooms.agents.all")}</span>
      </RowButton>
    </div>
  );
};

/* An agent's onboarding (#556, BC-008): each check in order, ticked by
   PuPu when it saw it, or by the agent's own report, marked as such: an
   agent's word is weaker evidence than what PuPu saw. */
export const checkLabel = (k) => {
  if (k.outdated) return "skill_saved_outdated";
  if (!k.done) return k.id;
  if (k.id === "skill_saved") return "skill_saved_value";
  if (k.id === "login_item") return `login_item_${k.value}`;
  if (k.id === "answered") return "answered_done";
  if (k.id === "wake") return "wake_done";
  return k.id;
};

const OnboardingList = ({ checks }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const done = checks.filter((k) => k.done).length;
  return (
    <div data-testid="room-onboarding" data-done={done} data-total={checks.length} style={{ padding: "0 0 2px" }}>
      <RowButton testId="room-onboarding-toggle" padding="7px 0" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span style={{ flex: 1 }}>{t("rooms.onboarding.title")}</span>
        <span style={{ fontSize: 12, color: c.muted }}>
          {done === checks.length ? t("rooms.onboarding.complete") : `${done}/${checks.length}`}
        </span>
        <Icon
          src="arrow_left"
          style={{ width: 11, height: 11, transform: open ? "rotate(-90deg)" : "rotate(180deg)", transition: "transform 120ms ease" }}
          color={c.muted}
        />
      </RowButton>
      {open && checks.map((k) => (
        <div
          key={k.id}
          data-testid="room-onboarding-check"
          data-check={k.id}
          data-done={k.done ? "true" : "false"}
          data-by={k.by}
          data-warn={k.warn ? "true" : undefined}
          style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, lineHeight: "22px", color: k.warn ? statusColor("wait", c.isDark) : k.done ? c.text : c.muted }}
        >
          <span aria-hidden="true" style={{ width: 14, textAlign: "center", color: k.done ? statusColor("good", c.isDark) : k.warn ? statusColor("wait", c.isDark) : c.muted }}>
            {k.done ? "✓" : "○"}
          </span>
          <span style={{ flex: 1, minWidth: 0 }}>
            {t(`rooms.onboarding.step.${checkLabel(k)}`, { value: k.value || "" })}
          </span>
          {k.done && k.by !== "pupu" && <RoomTag>{t(`rooms.onboarding.by.${k.by}`)}</RoomTag>}
        </div>
      ))}
    </div>
  );
};

/* The rooms one account sits in, and how it stands in each (#556): an
   account is online only where it was just woken. */
const AccountRooms = ({ account, roomId }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  return (
    <div data-testid="room-member-rooms" style={{ padding: "4px 0 2px" }}>
      <div title={t("rooms.agents.one_connection")} style={{ fontSize: 11.5, color: c.muted, padding: "2px 0 2px" }}>
        {t("rooms.agents.rooms_count", { count: account.rooms.length })}
      </div>
      {account.rooms.map((r, i) => {
        const reach = agentReach({ kind: "agent", presence: r.presence, last_seen_at: r.last_seen_at });
        const tone = reachTone(reach);
        return (
          <div
            key={r.room_id}
            data-testid="room-member-room"
            data-room-id={r.room_id}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "6px 0",
              borderBottom: i === account.rooms.length - 1 ? "none" : `1px solid ${c.hairline}`,
              fontSize: 12.5,
            }}
          >
            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {r.name}
              {r.room_id === roomId && <span style={{ color: c.muted }}>{` · ${t("rooms.agents.this_room")}`}</span>}
            </span>
            <span style={{ fontSize: 11.5, color: tone ? statusColor(tone, c.isDark) : c.muted }}>{t(`rooms.reach_short.${reach}`)}</span>
          </div>
        );
      })}
    </div>
  );
};

const MemberPage = ({ roomId, member, invites, bridge, run, busy, onBack, onRemoved, checks, protocol, account }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const reach = agentReach(member);
  const [faces, setFaces] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  /* An account seat (#556): its face and its access are the account's, in
     every room; removing it still leaves only this room. */
  const agentId = member.agent_id || null;
  const elsewhere = account ? account.rooms.filter((r) => r.room_id !== roomId).length : 0;
  // A fresh invite copied from this page: waits for the agent to (re)join.
  const [issued, setIssued] = useState(null);
  const pending = invites.find((i) => i.state === "pending" && i.member_id === member.member_id);
  const waiting = Boolean(issued) && !isListening(reach);
  const now = useNow(waiting || Boolean(pending));
  const status = memberStatusLine({ member, pendingInvite: pending, t, paired: Boolean(account?.connected) });
  const bridgeOn = Boolean(bridge?.running);

  useEffect(() => {
    if (isListening(reach)) setIssued(null);
  }, [reach]);

  const copyInvite = () =>
    run(async () => {
      const invite = await roomsClient.issueInvite(roomId, member.member_id);
      const copied = await copyText(invite.instruction);
      setIssued({ copied, expiresAt: invite.invite?.expires_at });
    });

  const pickFace = (seed) => {
    const avatar = seed ? `${AVATAR_PREFIX}${seed}` : null;
    return run(() =>
      agentId ? roomsClient.updateAgent(agentId, { avatar }) : roomsClient.updateMember(roomId, member.member_id, { avatar }),
    ).then(() => setFaces(false));
  };

  /* An agent behind on the room rules gets the same invite again: it
     updates the member in place (#556). */
  /* Seated from Contacts: it paired elsewhere, so the invite to send is
     the update one (rules before v4 hear one room only). */
  const pairedElsewhere = reach === "unjoined" && Boolean(account?.connected);
  const outdated = Boolean(protocol?.outdated) && (reach !== "unjoined" || pairedElsewhere);
  const primary = pairedElsewhere
    ? outdated
      ? t("rooms.protocol.copy_update")
      : null
    : reach === "unjoined"
      ? t("rooms.members.copy_invite")
      : reach === "away"
        ? t("rooms.members.copy_new_invite")
        : outdated
          ? t("rooms.protocol.copy_update")
          : null;

  return (
    <div data-testid="room-member-page" data-member-id={member.member_id}>
      <PageHeader title={member.display_name} onBack={onBack} />
      <div style={{ padding: "0 8px 4px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
          <FaceButton
            face={member}
            testId="room-member-change-face"
            label={t("rooms.members.change_face")}
            expanded={faces}
            onClick={() => setFaces((v) => !v)}
          />
          <div style={{ minWidth: 0, fontSize: 12.5, lineHeight: 1.45 }}>
            <div
              data-testid="room-member-reach"
              data-reach={reach || ""}
              title={reach === "away" ? t("rooms.members.wont_answer") : undefined}
              style={{ color: c.muted }}
            >
              {[platformLabel(member.platform), status.text].filter(Boolean).join(" · ")}
            </div>
            {protocol && reach !== "unjoined" && outdated && (
              <div data-testid="room-member-protocol" data-outdated="true" style={{ color: statusColor("wait", c.isDark) }}>
                {t(protocol.version == null ? "rooms.protocol.none" : "rooms.protocol.outdated", {
                  version: protocol.version,
                  current: protocol.current,
                })}
              </div>
            )}
          </div>
        </div>
        {faces && (
          <div style={{ padding: "0 0 12px" }}>
            <FacePicker
              seedOf={(batch) => avatarChoices(member, batch)}
              selected={memberAvatar(member)}
              onPick={pickFace}
              disabled={busy}
              initial={member.kind !== "agent"}
            />
          </div>
        )}
        {primary && (
          <>
            <PrimaryButton
              testId="room-member-invite"
              icon={issued?.copied ? "check" : "copy"}
              label={issued?.copied ? t("rooms.members.invite_copied") : primary}
              disabled={busy || !bridgeOn}
              onClick={copyInvite}
            />
            {waiting && (
              <Waiting
                text={t(reach === "away" ? "rooms.members.waiting_back" : "rooms.members.waiting", {
                  name: member.display_name,
                  minutes: minutesLeft(issued.expiresAt, now),
                })}
              />
            )}
            {!bridgeOn && bridge && (
              <div style={{ fontSize: 11.5, color: statusColor("wait", c.isDark), lineHeight: 1.5, marginTop: 8 }}>
                {t("rooms.members.agent_hint_bridge_off")}
              </div>
            )}
          </>
        )}
        {account && account.rooms.length > 1 && (
          <>
            <div style={{ height: 1, background: c.hairline, margin: primary ? "12px 0 4px" : "0 0 4px" }} />
            <AccountRooms account={account} roomId={roomId} />
          </>
        )}
        {checks && (
          <>
            <div style={{ height: 1, background: c.hairline, margin: primary || elsewhere ? "12px 0 4px" : "0 0 4px" }} />
            <OnboardingList checks={checks} />
          </>
        )}
        <div style={{ height: 1, background: c.hairline, margin: primary || checks ? "4px 0 4px" : "0 0 4px" }} />
        {pending && !issued && (
          <RowButton
            testId="room-invite-revoke"
            padding="7px 0"
            disabled={busy}
            onClick={() => run(() => roomsClient.revokeInvite(roomId, pending.invite_id))}
          >
            <Icon src="close" style={{ width: 14, height: 14 }} color={c.muted} />
            <span style={{ flex: 1 }}>{t("rooms.members.cancel_invite")}</span>
            <span style={{ fontSize: 11, color: c.muted }}>{t("rooms.invite.expires", { minutes: minutesLeft(pending.expires_at, now) })}</span>
          </RowButton>
        )}
        {member.last_seen_at && !agentId && (
          <RowButton
            testId="room-member-revoke"
            padding="7px 0"
            disabled={busy}
            onClick={() => run(() => roomsClient.revokeMemberAccess(roomId, member.member_id))}
          >
            <Icon src="logout" style={{ width: 14, height: 14 }} color={c.muted} />
            {t("rooms.members.revoke")}
          </RowButton>
        )}
        {member.last_seen_at && agentId && (!account || account.connected) && (
          <RowButton
            testId="room-member-revoke"
            data-scope="everywhere"
            padding="7px 0"
            disabled={busy}
            onMouseLeave={() => setConfirmRevoke(false)}
            onClick={() => {
              // Every room at once: the first press asks.
              if (!confirmRevoke) {
                setConfirmRevoke(true);
                return;
              }
              setConfirmRevoke(false);
              run(() => roomsClient.revokeAgent(agentId));
            }}
          >
            <Icon src="logout" style={{ width: 14, height: 14 }} color={c.muted} />
            {confirmRevoke
              ? t("rooms.agents.revoke_confirm", { name: member.display_name })
              : t("rooms.agents.revoke_everywhere")}
          </RowButton>
        )}
        <RowButton
          testId="room-member-remove"
          padding="7px 0"
          danger
          disabled={busy}
          onMouseLeave={() => setConfirmRemove(false)}
          onClick={() => {
            // Removing is final: the first press asks, the second removes.
            if (!confirmRemove) {
              setConfirmRemove(true);
              return;
            }
            run(() => roomsClient.removeMember(roomId, member.member_id)).then(onRemoved);
          }}
        >
          <Icon src="delete" style={{ width: 14, height: 14 }} color={statusColor("bad", c.isDark)} />
          {confirmRemove
            ? t("rooms.members.remove_confirm", { name: member.display_name })
            : t(elsewhere > 0 ? "rooms.agents.remove_here" : "rooms.members.remove_from_room")}
        </RowButton>
      </div>
    </div>
  );
};

/* Placed under the members button, its left edge on the button's, inside
   the window; it scrolls inside when the window is short. */
export const membersPopoverPlacement = (rect, view = {}) => {
  const vw = view.width ?? (typeof window !== "undefined" ? window.innerWidth : 1024);
  const vh = view.height ?? (typeof window !== "undefined" ? window.innerHeight : 768);
  const width = Math.min(WIDTH, vw - 2 * MARGIN);
  const left = Math.max(MARGIN, Math.min(rect.left, vw - MARGIN - width));
  const top = rect.bottom + GAP;
  return { left, top, width, maxHeight: Math.max(160, vh - top - MARGIN) };
};

const ANCHOR = '[data-testid="room-members-button"]';

const RoomMembersPopover = ({
  open,
  onClose,
  onExited,
  room,
  members = [],
  invites = [],
  onboarding = {},
  answeredMentions = {},
  skillVersion = null,
  intent,
  onChanged,
}) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const reducedMotion = useReducedMotion();
  const roomId = room?.room_id;
  const [shown, setShown] = useState(false);
  const [page, setPage] = useState(intent === "add" ? "add" : "list");
  const [bridge, setBridge] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [place, setPlace] = useState(null);
  const panelRef = useRef(null);
  const accounts = useAgentAccounts(open);
  const reloadAccounts = accounts.reload;
  /* A member added, removed or seen in this room changes the accounts too. */
  useEffect(() => {
    if (open) reloadAccounts();
  }, [open, members, reloadAccounts]);

  /* The owner is the one looking at this list: they are not in it. */
  const listed = members.filter((m) => m.status === "active" && m.role !== "owner");

  useEffect(() => {
    if (open) {
      const frame = requestAnimationFrame(() => setShown(true));
      return () => cancelAnimationFrame(frame);
    }
    setShown(false);
    const timer = setTimeout(() => onExited?.(), reducedMotion ? 0 : EXIT_MS);
    return () => clearTimeout(timer);
  }, [open, reducedMotion, onExited]);

  useEffect(() => {
    if (!open) return;
    setPage(intent === "add" ? "add" : "list");
    setError("");
    roomsClient
      .ensureBridge()
      .then(setBridge)
      .catch((err) => setError(err?.message || ""));
  }, [open, intent]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const measure = () => {
      const anchor = document.querySelector(ANCHOR);
      if (anchor) setPlace(membersPopoverPlacement(anchor.getBoundingClientRect()));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const onDown = (e) => {
      if (panelRef.current?.contains(e.target) || e.target.closest?.(ANCHOR)) return;
      onClose();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown, true);
    };
  }, [open, onClose]);

  const run = useCallback(
    async (fn) => {
      setBusy(true);
      setError("");
      try {
        const result = await fn();
        onChanged?.();
        reloadAccounts();
        return result;
      } catch (err) {
        setError(err?.message || t("rooms.error.generic"));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [onChanged, reloadAccounts, t],
  );

  if (typeof document === "undefined") return null;
  const member = page !== "list" && page !== "add" ? listed.find((m) => m.member_id === page) : null;
  const toList = () => setPage("list");

  return createPortal(
    <div
      ref={panelRef}
      data-testid="room-members-popover"
      data-open={open ? "true" : "false"}
      role="dialog"
      aria-label={t("rooms.members.title")}
      className="scrollable"
      style={{
        position: "fixed",
        left: place?.left ?? MARGIN,
        top: place?.top ?? 48,
        width: place?.width ?? WIDTH,
        maxHeight: place?.maxHeight,
        overflowY: "auto",
        boxSizing: "border-box",
        padding: 8,
        zIndex: Z.POPOVER,
        borderRadius: DETAIL_RADIUS,
        background: c.card,
        border: `1px solid ${c.border}`,
        boxShadow: c.shadow,
        color: c.text,
        fontFamily: c.font,
        transformOrigin: "left top",
        opacity: shown ? 1 : 0,
        transform: shown ? "none" : "translateY(-4px) scale(0.97)",
        pointerEvents: open ? "auto" : "none",
        transition: reducedMotion
          ? "none"
          : shown
            ? `opacity 120ms ease, transform ${ENTER_MS}ms cubic-bezier(0.2, 0.9, 0.3, 1)`
            : `opacity ${EXIT_MS}ms ease, transform ${EXIT_MS}ms ease-in`,
      }}
    >
      {page === "add" ? (
        <AddPage
          roomId={roomId}
          members={members}
          bridge={bridge}
          run={run}
          busy={busy}
          onBack={toList}
          onDone={toList}
          onClose={onClose}
          agents={accounts.agents}
          skillVersion={skillVersion}
        />
      ) : member ? (
        <MemberPage
          key={member.member_id}
          roomId={roomId}
          member={member}
          invites={invites}
          bridge={bridge}
          run={run}
          busy={busy}
          onBack={toList}
          onRemoved={toList}
          checks={
            member.kind === "agent"
              ? onboardingChecks({
                  member,
                  steps: onboarding[member.member_id],
                  answered: answeredMentions[member.member_id],
                  current: skillVersion,
                })
              : null
          }
          protocol={member.kind === "agent" ? protocolOf(onboarding[member.member_id], skillVersion) : null}
          account={member.agent_id ? accounts.agents.find((a) => a.agent_id === member.agent_id) || null : null}
        />
      ) : (
        <ListPage
          members={listed}
          invites={invites}
          bridge={bridge}
          onOpen={setPage}
          onAdd={() => setPage("add")}
          pairedOf={(m) => Boolean(m.agent_id && accounts.agents.find((a) => a.agent_id === m.agent_id)?.connected)}
          progressOf={(m) => {
            if (m.kind !== "agent" || agentReach(m) === "unjoined") return null;
            // Behind on the room rules: that is the one thing to fix first.
            const protocol = protocolOf(onboarding[m.member_id], skillVersion);
            if (protocol.outdated) {
              return { key: "rooms.protocol.needs_update", vars: {}, tone: "wait", update: true };
            }
            const checks = onboardingChecks({
              member: m,
              steps: onboarding[m.member_id],
              answered: answeredMentions[m.member_id],
              current: skillVersion,
            });
            /* No wake registered (#655): once its waiter stops, an @ of it
               reaches nobody. Shown whatever its presence: offline is when
               it matters most. */
            if (checks.some((k) => k.id === "wake" && !k.done)) {
              return { key: "rooms.onboarding.needs_wake", vars: {}, tone: "wait" };
            }
            const done = checks.filter((k) => k.done).length;
            /* Not listening while offline is what the status line says
               already: a tag only for a step still left to do. */
            const offline = !isListening(agentReach(m));
            const left = checks.filter((k) => !k.done && !(offline && k.id === "listening")).length;
            return left > 0
              ? { key: "rooms.onboarding.progress", vars: { done, total: checks.length }, tone: null }
              : null;
          }}
        />
      )}
      {error && <div style={{ fontSize: 12, padding: "6px 8px 2px", color: statusColor("bad", c.isDark) }}>{error}</div>}
    </div>,
    document.body,
  );
};

export default RoomMembersPopover;

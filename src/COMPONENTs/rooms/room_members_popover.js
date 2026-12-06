import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import ArcSpinner from "../../BUILTIN_COMPONENTs/spinner/arc_spinner";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import PanelInput from "../agents/pages/recipes_page/detail_panel/panel_input";
import { CONTROL_RADIUS, statusColor } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { DETAIL_RADIUS } from "../agents/pages/recipes_page/canvas_chrome";
import { NODE_ICON_RADIUS } from "../agents/pages/recipes_page/nodes/node_metrics";
import { roomsClient } from "../../SERVICEs/rooms_store";
import {
  AVATAR_PREFIX,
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
const PrimaryButton = ({ icon, label, onClick, disabled, testId }) => {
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
const RowButton = ({ children, onClick, testId, danger, disabled, padding = "7px 8px", ...rest }) => {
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
const FacePicker = ({ seedOf, selected, onPick, disabled, count, initial = false }) => {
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
            borderRadius: NODE_ICON_RADIUS,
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

const PageHeader = ({ title, onBack }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4, padding: "2px 0 10px" }}>
      <button
        type="button"
        data-testid="room-members-back"
        aria-label={t("rooms.members.back")}
        onClick={onBack}
        style={{ width: 24, height: 24, padding: 0, border: "none", background: "transparent", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: CONTROL_RADIUS, cursor: "pointer" }}
      >
        <Icon src="arrow_left" style={{ width: 15, height: 15 }} color={c.muted} />
      </button>
      <span style={{ fontSize: 13.5, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</span>
    </div>
  );
};

/* One line on how a member stands, in the tone of its reach. */
export const memberStatusLine = ({ member, pendingInvite, t }) => {
  const reach = agentReach(member);
  if (!reach) return { text: "", tone: null };
  if (reach === "away" && member.last_seen_at) {
    return { text: t("rooms.members.offline_since", { time: formatTime(member.last_seen_at) }), tone: "wait" };
  }
  if (reach === "unjoined" && pendingInvite) return { text: t("rooms.members.invited"), tone: null, waiting: true };
  return { text: t(`rooms.reach.${reach}`), tone: reachTone(reach) };
};

const ListPage = ({ members, invites, bridge, onOpen, onAdd, progressOf = () => null }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const live = members.filter((m) => isListening(agentReach(m))).length;
  return (
    <div>
      {members.length > 0 && (
        <div style={{ padding: "2px 8px 8px", fontSize: 11.5, color: c.muted }}>
          {t("rooms.members.summary", { count: members.length, live })}
        </div>
      )}
      {members.map((m) => {
        const pending = invites.find((i) => i.state === "pending" && i.member_id === m.member_id);
        const status = memberStatusLine({ member: m, pendingInvite: pending, t });
        return (
          <RowButton key={m.member_id} testId="room-member-row" data-member-id={m.member_id} onClick={() => onOpen(m.member_id)}>
            <RoomAvatar member={m} size={28} />
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.display_name}</span>
              {status.text && (
                <span
                  data-testid="room-member-reach"
                  data-reach={agentReach(m) || ""}
                  style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11.5, color: status.tone ? statusColor(status.tone, c.isDark) : c.muted }}
                >
                  {status.waiting && <ArcSpinner size={10} stroke_width={2} color={c.muted} />}
                  {status.text}
                </span>
              )}
              {progressOf(m) && (
                <span data-testid="room-member-onboarding" style={{ display: "block", fontSize: 11.5, color: statusColor("wait", c.isDark) }}>
                  {t(progressOf(m).key, progressOf(m).vars)}
                </span>
              )}
            </span>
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

const AddPage = ({ roomId, members, bridge, run, busy, onBack, onDone }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  // Seeds for a member that does not exist yet: a key of this page's own.
  const draftKey = useMemo(() => `new_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, []);
  const [name, setName] = useState("");
  const [face, setFace] = useState(draftKey);
  const nameRef = useRef(null);
  useEffect(() => {
    const timer = setTimeout(() => nameRef.current?.focus?.(), 0);
    return () => clearTimeout(timer);
  }, []);
  const [created, setCreated] = useState(null);
  const member = created ? members.find((m) => m.member_id === created.memberId) : null;
  const joined = Boolean(member?.last_seen_at);
  const now = useNow(Boolean(created) && !joined);
  const bridgeOn = Boolean(bridge?.running);

  const create = () =>
    run(async () => {
      const display = name.trim();
      if (!display) throw new Error(t("rooms.members.name_required"));
      // The tag stays "other" until the agent names its client at pairing.
      const { member: made } = await roomsClient.addMember(roomId, {
        kind: "agent",
        display_name: display,
        platform: "other",
        management: "external",
        avatar: `${AVATAR_PREFIX}${face}`,
      });
      const invite = await roomsClient.issueInvite(roomId, made.member_id);
      const copied = await copyText(invite.instruction);
      setCreated({ memberId: made.member_id, name: display, instruction: invite.instruction, expiresAt: invite.invite?.expires_at, copied });
    });

  const copyAgain = async () => {
    const copied = await copyText(created.instruction);
    setCreated((prev) => ({ ...prev, copied }));
  };

  return (
    <div data-testid="room-members-add">
      <PageHeader title={t("rooms.members.add_agent")} onBack={onBack} />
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
              <PanelInput
                value={name}
                set_value={setName}
                placeholder={t("rooms.members.name_placeholder")}
                max_length={80}
                input_ref={nameRef}
                on_key_down={(e) => {
                  if (e.key === "Enter" && name.trim() && bridgeOn && !busy) create();
                }}
                style={{ width: "100%", fontSize: 13, border: `1px solid ${c.border}` }}
              />
            </div>
            <div style={{ fontSize: 11.5, color: bridgeOn ? c.muted : statusColor("wait", c.isDark), lineHeight: 1.5, margin: "10px 0" }}>
              {bridgeOn ? t("rooms.members.invite_hint") : t("rooms.members.agent_hint_bridge_off")}
            </div>
            <PrimaryButton
              testId="room-member-create"
              icon="copy"
              label={t("rooms.members.create_invite")}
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
                <PrimaryButton testId="room-member-done" label={t("rooms.members.done")} onClick={onDone} />
              </>
            ) : (
              <>
                <div style={{ fontSize: 11.5, color: c.muted, lineHeight: 1.5, marginBottom: 10 }}>{t("rooms.members.invite_hint")}</div>
                <PrimaryButton
                  testId="room-member-copy"
                  icon={created.copied ? "check" : "copy"}
                  label={created.copied ? t("rooms.members.invite_copied") : t("rooms.members.copy_invite")}
                  onClick={copyAgain}
                />
                <Waiting text={t("rooms.members.waiting", { name: created.name, minutes: minutesLeft(created.expiresAt, now) })} />
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
};

/* An agent's onboarding (#556, BC-008): each check in order, ticked by
   PuPu when it saw it, or by the agent's own report, marked as such: an
   agent's word is weaker evidence than what PuPu saw. */
const checkLabel = (k) => {
  if (k.outdated) return "skill_saved_outdated";
  if (!k.done) return k.id;
  if (k.id === "skill_saved") return "skill_saved_value";
  if (k.id === "login_item") return `login_item_${k.value}`;
  if (k.id === "answered") return "answered_done";
  return k.id;
};

const OnboardingList = ({ checks }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const done = checks.filter((k) => k.done).length;
  return (
    <div data-testid="room-onboarding" data-done={done} data-total={checks.length} style={{ padding: "2px 0 8px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: c.muted, padding: "4px 0 6px" }}>
        <span>{t("rooms.onboarding.title")}</span>
        <span style={{ color: done === checks.length ? statusColor("good", c.isDark) : c.muted }}>
          {done === checks.length ? t("rooms.onboarding.complete") : t("rooms.onboarding.progress", { done, total: checks.length })}
        </span>
      </div>
      {checks.map((k) => (
        <div
          key={k.id}
          data-testid="room-onboarding-check"
          data-check={k.id}
          data-done={k.done ? "true" : "false"}
          data-by={k.by}
          style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, lineHeight: "22px", color: k.done ? c.text : c.muted }}
        >
          <span aria-hidden="true" style={{ width: 14, textAlign: "center", color: k.done ? statusColor("good", c.isDark) : c.muted }}>
            {k.done ? "✓" : "○"}
          </span>
          <span style={{ flex: 1, minWidth: 0 }}>
            {t(`rooms.onboarding.step.${checkLabel(k)}`, { value: k.value || "" })}
          </span>
          {k.done && <RoomTag tone={k.by === "pupu" ? "good" : null}>{t(`rooms.onboarding.by.${k.by}`)}</RoomTag>}
        </div>
      ))}
    </div>
  );
};

const MemberPage = ({ roomId, member, invites, bridge, run, busy, onBack, onRemoved, checks, protocol }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const reach = agentReach(member);
  const [faces, setFaces] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  // A fresh invite copied from this page: waits for the agent to (re)join.
  const [issued, setIssued] = useState(null);
  const pending = invites.find((i) => i.state === "pending" && i.member_id === member.member_id);
  const waiting = Boolean(issued) && !isListening(reach);
  const now = useNow(waiting || Boolean(pending));
  const status = memberStatusLine({ member, pendingInvite: pending, t });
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

  const pickFace = (seed) =>
    run(() => roomsClient.updateMember(roomId, member.member_id, { avatar: seed ? `${AVATAR_PREFIX}${seed}` : null })).then(() =>
      setFaces(false),
    );

  /* An agent behind on the room rules gets the same invite again: it
     updates the member in place (#556). */
  const outdated = Boolean(protocol?.outdated) && reach !== "unjoined";
  const primary =
    reach === "unjoined"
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
          <RoomAvatar member={member} size={44} />
          <div style={{ minWidth: 0 }}>
            {platformLabel(member.platform) && <div style={{ fontSize: 12, color: c.muted }}>{platformLabel(member.platform)}</div>}
            {status.text && (
              <div data-testid="room-member-reach" data-reach={reach || ""} style={{ fontSize: 12.5, color: status.tone ? statusColor(status.tone, c.isDark) : c.muted }}>
                {status.text}
              </div>
            )}
            {reach === "away" && <div style={{ fontSize: 12, color: c.muted }}>{t("rooms.members.wont_answer")}</div>}
            {protocol && reach !== "unjoined" && (
              <div
                data-testid="room-member-protocol"
                data-outdated={outdated ? "true" : "false"}
                style={{ fontSize: 12, color: outdated ? statusColor("wait", c.isDark) : c.muted }}
              >
                {outdated
                  ? t(protocol.version == null ? "rooms.protocol.none" : "rooms.protocol.outdated", {
                      version: protocol.version,
                      current: protocol.current,
                    })
                  : t("rooms.protocol.current", { version: protocol.version })}
              </div>
            )}
          </div>
        </div>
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
        {checks && (
          <>
            <div style={{ height: 1, background: c.hairline, margin: primary ? "12px 0 4px" : "0 0 4px" }} />
            <OnboardingList checks={checks} />
          </>
        )}
        <div style={{ height: 1, background: c.hairline, margin: primary || checks ? "4px 0 4px" : "0 0 4px" }} />
        <RowButton testId="room-member-change-face" padding="7px 0" onClick={() => setFaces((v) => !v)} aria-expanded={faces}>
          <Icon src="refresh" style={{ width: 14, height: 14 }} color={c.muted} />
          {t("rooms.members.change_face")}
        </RowButton>
        {faces && (
          <div style={{ padding: "4px 0 8px" }}>
            <FacePicker
              seedOf={(batch) => avatarChoices(member, batch)}
              selected={memberAvatar(member)}
              onPick={pickFace}
              disabled={busy}
              initial={member.kind !== "agent"}
            />
          </div>
        )}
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
        {member.last_seen_at && (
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
          {confirmRemove ? t("rooms.members.remove_confirm", { name: member.display_name }) : t("rooms.members.remove_from_room")}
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
        return result;
      } catch (err) {
        setError(err?.message || t("rooms.error.generic"));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [onChanged, t],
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
        />
      ) : (
        <ListPage
          members={listed}
          invites={invites}
          bridge={bridge}
          onOpen={setPage}
          onAdd={() => setPage("add")}
          progressOf={(m) => {
            if (m.kind !== "agent" || agentReach(m) === "unjoined") return null;
            // Behind on the room rules: that is the one thing to fix first.
            const protocol = protocolOf(onboarding[m.member_id], skillVersion);
            if (protocol.outdated) {
              return {
                key: protocol.version == null ? "rooms.protocol.none_short" : "rooms.protocol.outdated_short",
                vars: { version: protocol.version, current: protocol.current },
              };
            }
            const checks = onboardingChecks({
              member: m,
              steps: onboarding[m.member_id],
              answered: answeredMentions[m.member_id],
              current: skillVersion,
            });
            const done = checks.filter((k) => k.done).length;
            return done < checks.length
              ? { key: "rooms.onboarding.progress", vars: { done, total: checks.length } }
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

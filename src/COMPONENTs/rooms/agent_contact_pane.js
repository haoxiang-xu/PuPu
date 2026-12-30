import { Children, Fragment, useCallback, useEffect, useRef, useState } from "react";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { consumeRoomsIntent, refreshRooms, roomsClient, useRoomsState } from "../../SERVICEs/rooms_store";
import {
  AVATAR_PREFIX,
  PILL,
  RoomAvatar,
  agentReach,
  avatarChoices,
  memberAvatar,
  platformLabel,
  reachTone,
  useRoomPalette,
} from "./room_atoms";
import { onboardingChecks, protocolOf } from "./room_transcript";
import { FaceButton, FacePicker, SmallButton, checkLabel } from "./room_members_popover";
import PanelInput from "../agents/pages/recipes_page/detail_panel/panel_input";
import { CONTROL_RADIUS, PANEL_SWITCH } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { SemiSwitch } from "../../BUILTIN_COMPONENTs/input/switch";

/**
 * AgentPane — one paired agent's contact page (#556 BC-009) in Teams.
 * Each agent pairs once. The owner can add the account to any room from
 * this page or the room's Members. It stays out of the model picker.
 *
 * Name, face and live connection share a single header. Each group has
 * its own surface, with full-width rules between rows. The setup checklist keeps
 * PuPu's own checks distinct from the agent's reports. The rooms, merge
 * offer, update invite and revoke action follow. Credentials never reach
 * this page: the list comes from the owner's IPC, which carries none.
 */

const TEXT = "var(--pupu-text)";
const MUTED = "var(--pupu-text-muted)";
const WARNING = "var(--pupu-warning)";
const DANGER = "var(--pupu-danger)";
const ROW = {
  boxSizing: "border-box",
  display: "flex",
  alignItems: "center",
  gap: 11,
  minHeight: 42,
  padding: "6px 16px",
  fontSize: 13.5,
  lineHeight: 1.42,
  overflowWrap: "anywhere",
};
const TONES = { good: "var(--pupu-success)", wait: WARNING, busy: "var(--pupu-info)", bad: DANGER };

const ToneDot = ({ tone }) => tone ? (
  <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: PILL, background: TONES[tone] || MUTED, flexShrink: 0 }} />
) : null;

const copyText = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
};

/* One section: caption, the rounded panel, the note under it. */
const Group = ({ title, aside, footer, footerTone, testId, children }) => (
  <section data-testid={testId} style={{ marginTop: 22 }}>
    {(title || aside) && (
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, fontSize: 12.5, fontWeight: 590, color: MUTED, margin: "0 1px 9px" }}>
        <span style={{ flex: 1, minWidth: 0 }}>{title}</span>
        {aside}
      </div>
    )}
    <div data-testid="agent-section-card" style={{ borderRadius: 13, background: "var(--pupu-surface)", padding: "6px 0", overflow: "hidden" }}>
      {Children.toArray(children).map((row, index) => (
        <Fragment key={row.key ?? index}>
          {index > 0 && (
            <div
              aria-hidden="true"
              data-testid="agent-row-divider"
              style={{ width: "100%", height: 1, background: "var(--pupu-border-strong)" }}
            />
          )}
          {row}
        </Fragment>
      ))}
    </div>
    {footer && (
      <div style={{ fontSize: 12, lineHeight: 1.5, margin: "8px 3px 0", color: TONES[footerTone] || MUTED }}>
        {footer}
      </div>
    )}
  </section>
);

/* A label on the left, a value on the right. */
const ValueRow = ({ label, value, tone, testId }) => (
  <div data-testid={testId} style={ROW}>
    <span style={{ flex: 1, minWidth: 0 }}>{label}</span>
    <span
      style={{
        maxWidth: "65%",
        textAlign: "right",
        color: MUTED,
        fontSize: 13,
        ...(tone === "wait" && {
          background: "var(--pupu-warning-tint)",
          color: WARNING,
          padding: "4px 8px",
          fontSize: 12,
          fontWeight: 540,
          borderRadius: CONTROL_RADIUS,
        }),
      }}
    >
      {value}
    </span>
  </div>
);

/* A label on the left, a switch on the right. */
const SwitchRow = ({ label, on, onChange, disabled, testId }) => (
  <div
    data-testid={testId}
    data-on={on ? "true" : "false"}
    style={{ ...ROW, opacity: disabled ? 0.45 : 1 }}
  >
    <span style={{ flex: 1, minWidth: 0 }}>{label}</span>
    <span style={{ display: "inline-flex", pointerEvents: disabled ? "none" : "auto" }}>
      <SemiSwitch on={on} set_on={(next) => onChange(next)} style={PANEL_SWITCH} />
    </span>
  </div>
);

/* A pressable row: icon, label, an optional value at the right. */
const ActionRow = ({ icon, label, value, onClick, disabled, danger, tint, testId, expanded, onMouseLeave }) => {
  const [hover, setHover] = useState(false);
  const ink = danger ? DANGER : tint || TEXT;
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      disabled={disabled}
      aria-expanded={expanded}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => {
        setHover(false);
        onMouseLeave?.();
      }}
      style={{
        ...ROW,
        width: "100%",
        border: "none",
        background: hover && !disabled ? "var(--pupu-overlay-hover)" : "transparent",
        color: ink,
        opacity: disabled ? 0.45 : 1,
        fontFamily: "inherit",
        textAlign: "left",
        cursor: disabled ? "default" : "pointer",
      }}
    >
      <Icon src={icon} style={{ width: 16, height: 16, flexShrink: 0 }} color={danger || tint ? ink : MUTED} />
      <span style={{ flex: 1, minWidth: 0 }}>{label}</span>
      {value && <span style={{ fontSize: 12, color: MUTED }}>{value}</span>}
    </button>
  );
};

/* The pencil beside the name: quiet until pointed at. */
const EditButton = ({ label, onClick, testId }) => {
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={label}
      title={label}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        width: 26,
        height: 26,
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 0,
        border: "none",
        borderRadius: CONTROL_RADIUS,
        background: hover ? "var(--pupu-overlay-hover)" : "transparent",
        cursor: "pointer",
      }}
    >
      <Icon src="edit_pen" style={{ width: 15, height: 15 }} color={hover ? TEXT : MUTED} />
    </button>
  );
};

export const AgentPane = ({ agent, twins = [], agents = [], skillVersion = null, selfUpdateSince = null, onChanged }) => {
  const { font } = useRoomPalette();
  const { t } = useTranslation();
  const rooms = useRoomsState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /* The face choices, open under the face. */
  const [faces, setFaces] = useState(false);
  /* The name being typed, while renaming (null when not). */
  const [naming, setNaming] = useState(null);
  const nameInputRef = useRef(null);
  const [picking, setPicking] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!rooms.loaded) refreshRooms();
  }, [rooms.loaded]);

  // A new agent selected: nothing half-done carries over.
  useEffect(() => {
    setFaces(false);
    setNaming(null);
    setPicking(false);
    setConfirm(null);
    setCopied(false);
    setError("");
  }, [agent.agent_id]);

  /* Rename or Change Face picked on the agent's row in the side menu
     (#484): the page opens with that edit started. After the reset above,
     so a newly opened agent keeps it. */
  const roomsIntent = rooms.intent;
  useEffect(() => {
    if (roomsIntent?.kind !== "edit_agent" || roomsIntent.agentId !== agent.agent_id) return;
    consumeRoomsIntent(roomsIntent);
    if (roomsIntent.field === "face") setFaces(true);
    else setNaming(agent.display_name || "");
  }, [roomsIntent, agent.agent_id, agent.display_name]);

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

  const face = { kind: "agent", member_id: agent.agent_id, avatar: agent.avatar };
  const listening = agent.rooms.some((r) => r.presence === "online" || r.presence === "idle");
  const protocol = protocolOf(agent.onboarding, skillVersion);
  const login = agent.onboarding?.login_item?.value || null;
  const here = new Set(agent.rooms.map((r) => r.room_id));
  const addable = (rooms.rooms || []).filter((room) => !here.has(room.room_id));
  const twin = (twins.find((ids) => ids.includes(agent.agent_id)) || []).filter((id) => id !== agent.agent_id);
  const twinAgents = twin.map((id) => agents.find((a) => a.agent_id === id)).filter(Boolean);
  const seat = agent.rooms[0] || null;
  /* Paired once is paired: a seat added later has simply not been heard
     from yet (rules older than v4 listen to one room only). */
  const paired = agent.connected || agent.last_seen_at != null;
  const checks = onboardingChecks({
    member: { last_seen_at: paired ? agent.last_seen_at ?? 0 : null, platform: agent.platform },
    steps: agent.onboarding || {},
    answered: agent.answered,
    current: skillVersion,
  });
  const done = checks.filter((k) => k.done).length;
  const quietSeats = agent.rooms.filter((r) => r.last_seen_at == null).length;
  const oldRules = protocol.version == null || protocol.version < 4;
  /* One warning at a time: the rooms note already says to update. */
  const roomsNote = quietSeats > 0 && oldRules;
  /* Auto-update (#484): with it on, an agent whose saved rules know how
     updates itself the next time it listens; an older one needs the
     update invite once to learn how. */
  const autoUpdate = Boolean(agent.auto_update);
  const selfUpdates = selfUpdateSince == null || (protocol.version != null && protocol.version >= selfUpdateSince);
  const autoNote = !autoUpdate
    ? null
    : selfUpdates
      ? { text: t("model_providers.agents.auto_update_on"), tone: null }
      : { text: t("model_providers.agents.auto_update_needs_invite", { version: selfUpdateSince }), tone: "wait" };

  const connection = !agent.connected
    ? { text: t("model_providers.agents.revoked"), tone: "wait" }
    : listening
      ? { text: t("model_providers.agents.listening"), tone: "good" }
      : { text: t("model_providers.agents.connected"), tone: null };

  const copyUpdate = () =>
    run(async () => {
      await roomsClient.ensureBridge();
      const invite = await roomsClient.issueInvite(seat.room_id, seat.member_id);
      setCopied(await copyText(invite.instruction));
    });

  const saveName = () => {
    const name = String(naming ?? "").trim();
    if (!name || name === agent.display_name) return;
    run(() => roomsClient.updateAgent(agent.agent_id, { display_name: name })).then((result) => {
      if (result) setNaming(null);
    });
  };

  /* The field takes the caret as it opens. */
  const renaming = naming !== null;
  useEffect(() => {
    if (renaming) nameInputRef.current?.focus?.();
  }, [renaming]);

  /* Only the name changes: the agent keeps its id, its seats, its history
     and every @ of it, which PuPu keys by id. */
  const nameEditor = () => (
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <div style={{ flex: 1, minWidth: 0 }} data-testid="agent-rename-input">
        <PanelInput
          aria_label={t("model_providers.agents.rename")}
          value={naming}
          placeholder=""
          max_length={80}
          input_ref={nameInputRef}
          set_value={(next) => setNaming(next)}
          on_key_down={(e) => {
            if (e.key === "Escape") setNaming(null);
            if (e.key === "Enter") saveName();
          }}
          style={{ width: "100%", fontSize: 13 }}
        />
      </div>
      <SmallButton testId="agent-rename-cancel" label={t("common.cancel")} disabled={busy} onClick={() => setNaming(null)} />
      <SmallButton
        testId="agent-rename-save"
        primary
        label={t("model_providers.agents.rename_save")}
        disabled={busy || !naming.trim() || naming.trim() === agent.display_name}
        onClick={() => saveName()}
      />
    </div>
  );

  const facePicker = (
    <FacePicker
      seedOf={(batch) => avatarChoices({ member_id: memberAvatar(face) }, batch)}
      selected={memberAvatar(face)}
      onPick={(seed) =>
        run(() => roomsClient.updateAgent(agent.agent_id, { avatar: `${AVATAR_PREFIX}${seed}` })).then(() => setFaces(false))
      }
      disabled={busy}
    />
  );

  /* Destructive steps ask once: the first press arms, the second acts. */
  const armed = (key, act) => () => {
    if (confirm !== key) {
      setConfirm(key);
      return;
    }
    setConfirm(null);
    act();
  };

  return (
    <div data-testid="agent-pane" data-agent-id={agent.agent_id} style={{ color: TEXT, fontFamily: font, paddingBottom: 8 }}>
      <section data-testid="agent-identity" style={{ padding: "1px 0 7px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          <FaceButton face={face} label={t("rooms.members.change_face")} expanded={faces} onClick={() => setFaces((v) => !v)} />
          <div data-testid="agent-heading" style={{ flex: renaming ? "1 1 300px" : "1 1 160px", minWidth: 0 }}>
            {renaming ? nameEditor() : (
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <h2
                  title={agent.display_name}
                  style={{
                    margin: 0,
                    fontSize: 23,
                    fontWeight: 680,
                    letterSpacing: "-0.45px",
                    lineHeight: 1.33,
                    minWidth: 0,
                    whiteSpace: "nowrap",
                    textOverflow: "ellipsis",
                    overflow: "hidden",
                  }}
                >
                  {agent.display_name}
                </h2>
                <EditButton testId="agent-name-edit" label={t("model_providers.agents.rename")} onClick={() => setNaming(agent.display_name)} />
              </div>
            )}
            <div style={{ color: MUTED, fontSize: 12.5, marginTop: 4, overflowWrap: "anywhere" }}>
              {platformLabel(agent.platform) || t("model_providers.agents.kind")}
              {Number.isFinite(agent.created_at) && (
                <> · {t("model_providers.agents.paired_on", { date: new Date(agent.created_at).toLocaleDateString() })}</>
              )}
            </div>
          </div>
          <span
            data-testid="agent-connection"
            title={t("model_providers.agents.connection")}
            style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 13, fontWeight: 510, marginLeft: "auto" }}
          >
            <ToneDot tone={connection.tone} />
            {connection.text}
          </span>
        </div>
        {faces && <div style={{ marginTop: 14 }}>{facePicker}</div>}
      </section>

      <Group
        testId="agent-status"
        title={t("model_providers.agents.status")}
        footer={autoNote?.text}
        footerTone={autoNote?.tone}
      >
        <ValueRow
          testId="agent-rules"
          label={t("model_providers.agents.rules")}
          value={
            protocol.version == null
              ? t("model_providers.agents.rules_none")
              : protocol.outdated
                ? t("model_providers.agents.rules_outdated", { version: protocol.version, current: protocol.current })
                : t("model_providers.agents.rules_current", { version: protocol.version })
          }
          tone={protocol.outdated ? "wait" : null}
        />
        {agent.connected && (
          <SwitchRow
            key="auto-update"
            testId="agent-auto-update"
            label={t("model_providers.agents.auto_update")}
            on={autoUpdate}
            disabled={busy}
            onChange={(next) => run(() => roomsClient.updateAgent(agent.agent_id, { auto_update: next }))}
          />
        )}
        <ValueRow testId="agent-login" label={t("model_providers.agents.login")} value={t(`model_providers.agents.login_${login || "unknown"}`)} />
      </Group>

      {/* #655 (B): when PuPu wakes it for the owner's own @, may it act? */}
      {agent.connected && (
        <Group
          testId="agent-act"
          footer={t(
            `model_providers.agents.act_on_owner_${agent.act_on_owner ? "on" : "off"}${agent.platform === "codex" ? "_codex" : ""}`,
          )}
        >
          <SwitchRow
            key="act-on-owner"
            testId="agent-act-on-owner"
            label={t("model_providers.agents.act_on_owner")}
            on={Boolean(agent.act_on_owner)}
            disabled={busy}
            onChange={(next) => run(() => roomsClient.updateAgent(agent.agent_id, { act_on_owner: next }))}
          />
        </Group>
      )}

      <Group
        testId="agent-setup"
        title={t("model_providers.agents.setup")}
        aside={t("model_providers.agents.setup_progress", { done, total: checks.length })}
        footer={t("model_providers.agents.setup_footer")}
      >
        {checks.map((k) => (
          <div
            key={k.id}
            data-testid="agent-check"
            data-check={k.id}
            data-done={k.done ? "true" : "false"}
            data-by={k.by}
            style={{ ...ROW, color: k.outdated || k.warn ? WARNING : k.done ? TEXT : MUTED }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 16,
                textAlign: "center",
                flexShrink: 0,
                color: k.outdated || k.warn ? WARNING : MUTED,
              }}
            >
              {k.done ? "✓" : "○"}
            </span>
            <span style={{ flex: 1, minWidth: 0 }}>{t(`rooms.onboarding.step.${checkLabel(k)}`, { value: k.value || "" })}</span>
            {k.done && <span style={{ fontSize: 12, color: MUTED, maxWidth: "45%", textAlign: "right" }}>{t(`rooms.onboarding.by.${k.by}`)}</span>}
          </div>
        ))}
      </Group>

      <Group
        testId="agent-rooms"
        title={t("rooms.agents.rooms_count", { count: agent.rooms.length })}
        footer={roomsNote ? t("model_providers.agents.rooms_footer_old") : null}
        footerTone="wait"
      >
        {agent.rooms.map((r) => {
          const quiet = r.last_seen_at == null && paired;
          const reach = agentReach({ kind: "agent", presence: r.presence, last_seen_at: r.last_seen_at });
          const tone = quiet ? "wait" : reachTone(reach);
          return (
            <div
              key={r.room_id}
              data-testid="agent-room"
              data-room-id={r.room_id}
              style={ROW}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 12, color: MUTED }}>
                <ToneDot tone={tone} />
                {quiet ? t("rooms.agents.not_listening_here") : t(`rooms.reach_short.${reach}`)}
              </span>
            </div>
          );
        })}
        <ActionRow
          key="add"
          testId="agent-add-to-room"
          icon="add"
          tint={addable.length ? "var(--pupu-accent)" : null}
          label={t("model_providers.agents.add_to_room")}
          value={addable.length === 0 ? t("model_providers.agents.in_every_room") : null}
          disabled={busy || addable.length === 0}
          expanded={picking}
          onClick={() => setPicking((v) => !v)}
        />
        {picking &&
          addable.map((room) => (
            <div
              key={`add:${room.room_id}`}
              data-testid="agent-room-option"
              data-room-id={room.room_id}
              style={{ ...ROW, paddingLeft: 43 }}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{room.name}</span>
              <SmallButton
                testId="agent-room-add"
                icon="add"
                label={t("rooms.agents.add")}
                disabled={busy}
                onClick={() => run(() => roomsClient.addAgentToRoom(room.room_id, agent.agent_id)).then((ok) => ok && setPicking(false))}
              />
            </div>
          ))}
      </Group>

      {twinAgents.length > 0 && (
        <Group
          testId="agent-twin"
          title={t("model_providers.agents.twin_title")}
          footer={t("model_providers.agents.twin", { name: agent.display_name })}
        >
          {twinAgents.map((other) => (
            <div key={other.agent_id} style={ROW}>
              <RoomAvatar member={{ kind: "agent", member_id: other.agent_id, avatar: other.avatar }} size={24} dot={false} />
              <span style={{ flex: 1, minWidth: 0, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {other.display_name}
                <span style={{ color: MUTED }}>{` · ${other.rooms.map((r) => r.name).join(", ") || t("rooms.agents.no_rooms")}`}</span>
              </span>
              <SmallButton
                testId="agent-merge"
                primary={confirm === `merge:${other.agent_id}`}
                label={confirm === `merge:${other.agent_id}` ? t("model_providers.agents.merge_confirm") : t("model_providers.agents.merge")}
                disabled={busy}
                onClick={armed(`merge:${other.agent_id}`, () => run(() => roomsClient.mergeAgents(agent.agent_id, other.agent_id)))}
              />
            </div>
          ))}
        </Group>
      )}

      {seat && (
        <Group
          testId="agent-actions"
          footer={
            (protocol.outdated || !agent.connected) &&
            !copied &&
            !(roomsNote && agent.connected) &&
            !(autoUpdate && agent.connected)
              ? t(agent.connected ? "model_providers.agents.update_hint" : "model_providers.agents.revoked_hint")
              : null
          }
          footerTone="wait"
        >
          <ActionRow
            key="update"
            testId="agent-copy-update"
            icon={copied ? "check" : "copy"}
            label={copied ? t("rooms.members.invite_copied") : t("model_providers.agents.copy_update")}
            disabled={busy}
            onClick={copyUpdate}
          />
        </Group>
      )}

      {agent.connected && (
        <Group testId="agent-danger" footer={t("model_providers.agents.revoke_footer")}>
          <ActionRow
            key="revoke"
            testId="agent-revoke"
            icon="logout"
            danger
            disabled={busy}
            onMouseLeave={() => confirm === "revoke" && setConfirm(null)}
            onClick={armed("revoke", () => run(() => roomsClient.revokeAgent(agent.agent_id)))}
            label={confirm === "revoke" ? t("rooms.agents.revoke_confirm", { name: agent.display_name }) : t("rooms.agents.revoke_everywhere")}
          />
        </Group>
      )}
      {error && <div style={{ fontSize: 12, padding: "8px 14px 0", color: DANGER }}>{error}</div>}
    </div>
  );
};

export default AgentPane;

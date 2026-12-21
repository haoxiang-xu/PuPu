import { Children, Fragment, useCallback, useEffect, useRef, useState } from "react";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { REGION_RADIUS, statusColor } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { refreshRooms, roomsClient, useRoomsState } from "../../SERVICEs/rooms_store";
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
import { FacePicker, SmallButton, checkLabel } from "./room_members_popover";
import PanelInput from "../agents/pages/recipes_page/detail_panel/panel_input";
import { CONTROL_RADIUS } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { PaneHeading } from "../settings/model_providers/components/pane_heading";

/**
 * AgentPane — one paired agent's contact page (#556 BC-009), in the Model
 * Providers "Contacts" group. An agent is an account, not a provider: it
 * pairs once and the owner seats it in any room from here or from a room's
 * Members. It never appears in the model picker (project owner's choice).
 *
 * Laid out as inset groups, the way iOS Settings draws them: each section
 * is a rounded panel on its own fill, rows inside split by an inset
 * hairline, a small caption above and a note below. Top to bottom: its
 * name and who it is, each with a pencil that edits it in place (#484), so
 * renaming or a new face does not mean scrolling to the end; how it stands (connection, room rules, auto-start); its setup,
 * checked step by step (PuPu's own checks and the agent's reports told
 * apart); the rooms it sits in, with adding to another as the group's last
 * row; a merge offer for a twin account; the face and the update invite;
 * revoking everywhere, alone at the bottom. Credentials never reach this
 * page: the list comes from the owner's IPC, which carries none.
 */

const ROW_PAD = "10px 14px";
/* A row's hairline starts where its text does, past a leading icon. */
const ICON_INSET = 14 + 16 + 12;

/* A panel's fill: one quiet step off the page, not a slab. */
const panelFill = (isDark) => (isDark ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.028)");

/* A state reads as a small dot beside plain muted text, not as coloured
   words: the page stays calm and the dot still says good, waiting or off. */
const ToneDot = ({ tone }) => {
  const c = useRoomPalette();
  if (!tone) return null;
  return (
    <span
      aria-hidden="true"
      style={{ width: 6, height: 6, borderRadius: PILL, background: statusColor(tone, c.isDark), flexShrink: 0, opacity: 0.85 }}
    />
  );
};

const copyText = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
};

/* One section: caption, the rounded panel, the note under it. */
const Group = ({ title, aside, footer, footerTone, testId, inset = 14, children }) => {
  const c = useRoomPalette();
  const rows = Children.toArray(children).filter(Boolean);
  return (
    <section data-testid={testId} style={{ marginTop: 22 }}>
      {(title || aside) && (
        <div style={{ display: "flex", alignItems: "baseline", fontSize: 11.5, color: c.muted, padding: "0 14px 6px" }}>
          <span style={{ flex: 1, minWidth: 0 }}>{title}</span>
          {aside}
        </div>
      )}
      {/* The panel's own fill, a quiet step apart from the page in both themes. */}
      <div style={{ borderRadius: REGION_RADIUS, background: panelFill(c.isDark), overflow: "hidden" }}>
        {rows.map((row, i) => (
          <Fragment key={row.key ?? i}>
            {i > 0 && <div aria-hidden="true" style={{ height: 1, background: c.hairline, marginLeft: inset }} />}
            {row}
          </Fragment>
        ))}
      </div>
      {footer && (
        <div
          style={{
            fontSize: 11.5,
            lineHeight: 1.5,
            padding: "6px 14px 0",
            color: footerTone ? statusColor(footerTone, c.isDark) : c.muted,
          }}
        >
          {footer}
        </div>
      )}
    </section>
  );
};

/* A label on the left, a value on the right. */
const ValueRow = ({ label, value, tone, testId }) => {
  const c = useRoomPalette();
  return (
    <div data-testid={testId} style={{ display: "flex", alignItems: "center", gap: 12, padding: ROW_PAD, fontSize: 13 }}>
      <span style={{ flex: 1, minWidth: 0 }}>{label}</span>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 7, textAlign: "right", color: c.muted }}>
        <ToneDot tone={tone} />
        {value}
      </span>
    </div>
  );
};

/* A pressable row: icon, label, an optional value at the right. */
const ActionRow = ({ icon, label, value, onClick, disabled, danger, tint, testId, expanded, onMouseLeave }) => {
  const c = useRoomPalette();
  const [hover, setHover] = useState(false);
  const ink = danger ? statusColor("bad", c.isDark) : tint || c.text;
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
        width: "100%",
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: ROW_PAD,
        border: "none",
        background: hover && !disabled ? "var(--pupu-overlay-hover)" : "transparent",
        color: ink,
        opacity: disabled ? 0.45 : 1,
        fontFamily: c.font,
        fontSize: 13,
        textAlign: "left",
        cursor: disabled ? "default" : "pointer",
      }}
    >
      <Icon src={icon} style={{ width: 16, height: 16, flexShrink: 0 }} color={danger || tint ? ink : c.muted} />
      <span style={{ flex: 1, minWidth: 0 }}>{label}</span>
      {value && <span style={{ fontSize: 12, color: c.muted }}>{value}</span>}
    </button>
  );
};

/* The pencil beside the name: quiet until pointed at. */
const EditButton = ({ label, onClick, testId }) => {
  const c = useRoomPalette();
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
      <Icon src="edit_pen" style={{ width: 15, height: 15 }} color={hover ? c.text : c.muted} />
    </button>
  );
};

/* The face, pressable, with a small pencil on its corner: the way a
   contact's photo says it can be changed. */
const FaceButton = ({ face, label, expanded, onClick }) => {
  const c = useRoomPalette();
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      data-testid="agent-face-edit"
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

export const AgentPane = ({ agent, twins = [], agents = [], skillVersion = null, onChanged }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const rooms = useRoomsState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /* Where the face picker is open: "top" (from the face) or "bottom"
     (from the row), or null. */
  const [faces, setFaces] = useState(null);
  /* The name being typed, while renaming (null when not), and where. */
  const [naming, setNaming] = useState(null);
  const [namingAt, setNamingAt] = useState(null);
  const nameInputRef = useRef(null);
  const [picking, setPicking] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!rooms.loaded) refreshRooms();
  }, [rooms.loaded]);

  // A new agent selected: nothing half-done carries over.
  useEffect(() => {
    setFaces(null);
    setNaming(null);
    setPicking(false);
    setConfirm(null);
    setCopied(false);
    setError("");
  }, [agent.agent_id]);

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
    member: { last_seen_at: paired ? agent.last_seen_at ?? 0 : null },
    steps: agent.onboarding || {},
    answered: agent.answered,
    current: skillVersion,
  });
  const done = checks.filter((k) => k.done).length;
  const quietSeats = agent.rooms.filter((r) => r.last_seen_at == null).length;
  const oldRules = protocol.version == null || protocol.version < 4;
  /* One warning at a time: the rooms note already says to update. */
  const roomsNote = quietSeats > 0 && oldRules;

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

  /* The field takes the caret as it opens, wherever it opened. */
  const renaming = naming !== null;
  useEffect(() => {
    if (renaming) nameInputRef.current?.focus?.();
  }, [renaming, namingAt]);

  /* One rename at a time: opening it in one place closes the other. */
  const toggleNaming = (at) => {
    if (naming !== null && namingAt === at) {
      setNaming(null);
      return;
    }
    setNaming(agent.display_name);
    setNamingAt(at);
  };
  const toggleFaces = (at) => setFaces((v) => (v === at ? null : at));
  const renamingAt = (at) => naming !== null && namingAt === at;

  /* Only the name changes: the agent keeps its id, its seats, its history
     and every @ of it, which PuPu keys by id. */
  const nameEditor = (cancel) => (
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
      {cancel && (
        <SmallButton testId="agent-rename-cancel" label={t("common.cancel")} disabled={busy} onClick={() => setNaming(null)} />
      )}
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
        run(() => roomsClient.updateAgent(agent.agent_id, { avatar: `${AVATAR_PREFIX}${seed}` })).then(() => setFaces(null))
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
    <div data-testid="agent-pane" data-agent-id={agent.agent_id} style={{ color: c.text, fontFamily: c.font, paddingBottom: 8 }}>
      <div data-testid="agent-heading" style={{ paddingBottom: 12 }}>
        <PaneHeading
          title={agent.display_name}
          titleAction={
            <EditButton testId="agent-name-edit" label={t("model_providers.agents.rename")} onClick={() => toggleNaming("top")} />
          }
          editor={renamingAt("top") ? nameEditor(true) : null}
        />
      </div>

      <Group testId="agent-identity">
        <div key="who" style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 14px" }}>
          <FaceButton face={face} label={t("rooms.members.change_face")} expanded={faces === "top"} onClick={() => toggleFaces("top")} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 14 }}>{platformLabel(agent.platform) || t("model_providers.agents.kind")}</div>
            {Number.isFinite(agent.created_at) && (
              <div style={{ fontSize: 12, marginTop: 2, color: c.muted }}>
                {t("model_providers.agents.paired_on", { date: new Date(agent.created_at).toLocaleDateString() })}
              </div>
            )}
          </div>
        </div>
        {faces === "top" && (
          <div key="faces-top" style={{ padding: "10px 14px 12px" }}>
            {facePicker}
          </div>
        )}
      </Group>

      <Group testId="agent-status" title={t("model_providers.agents.status")}>
        <ValueRow testId="agent-connection" label={t("model_providers.agents.connection")} value={connection.text} tone={connection.tone} />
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
        <ValueRow testId="agent-login" label={t("model_providers.agents.login")} value={t(`model_providers.agents.login_${login || "unknown"}`)} />
      </Group>

      <Group
        testId="agent-setup"
        title={t("model_providers.agents.setup")}
        aside={
          <span style={{ color: c.muted }}>
            {t("model_providers.agents.setup_progress", { done, total: checks.length })}
          </span>
        }
        footer={t("model_providers.agents.setup_footer")}
        inset={ICON_INSET}
      >
        {checks.map((k) => (
          <div
            key={k.id}
            data-testid="agent-check"
            data-check={k.id}
            data-done={k.done ? "true" : "false"}
            data-by={k.by}
            style={{ display: "flex", alignItems: "center", gap: 12, padding: ROW_PAD, fontSize: 13, color: k.done ? c.text : c.muted }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 16,
                textAlign: "center",
                flexShrink: 0,
                color: k.outdated ? statusColor("wait", c.isDark) : c.muted,
              }}
            >
              {k.done ? "✓" : "○"}
            </span>
            <span style={{ flex: 1, minWidth: 0 }}>{t(`rooms.onboarding.step.${checkLabel(k)}`, { value: k.value || "" })}</span>
            {k.done && <span style={{ fontSize: 11.5, color: c.muted, flexShrink: 0 }}>{t(`rooms.onboarding.by.${k.by}`)}</span>}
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
              style={{ display: "flex", alignItems: "center", gap: 12, padding: ROW_PAD, fontSize: 13 }}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 12, color: c.muted }}>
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
          tint={addable.length ? c.accent : null}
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
              style={{ display: "flex", alignItems: "center", gap: 12, padding: `8px 14px 8px ${ICON_INSET}px`, fontSize: 13 }}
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
        <Group testId="agent-twin" title={t("model_providers.agents.twin_title")} footer={t("model_providers.agents.twin", { name: agent.display_name })}>
          {twinAgents.map((other) => (
            <div key={other.agent_id} style={{ display: "flex", alignItems: "center", gap: 12, padding: ROW_PAD }}>
              <RoomAvatar member={{ kind: "agent", member_id: other.agent_id, avatar: other.avatar }} size={24} dot={false} />
              <span style={{ flex: 1, minWidth: 0, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {other.display_name}
                <span style={{ color: c.muted }}>{` · ${other.rooms.map((r) => r.name).join(", ") || t("rooms.agents.no_rooms")}`}</span>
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

      <Group
        testId="agent-actions"
        inset={ICON_INSET}
        footer={
          seat && (protocol.outdated || !agent.connected) && !copied && !(roomsNote && agent.connected)
            ? t(agent.connected ? "model_providers.agents.update_hint" : "model_providers.agents.revoked_hint")
            : null
        }
        footerTone="wait"
      >
        {seat && (
          <ActionRow
            key="update"
            testId="agent-copy-update"
            icon={copied ? "check" : "copy"}
            label={copied ? t("rooms.members.invite_copied") : t("model_providers.agents.copy_update")}
            disabled={busy}
            onClick={copyUpdate}
          />
        )}
        <ActionRow
          key="rename"
          testId="agent-rename"
          icon="rename"
          label={t("model_providers.agents.rename")}
          value={renamingAt("bottom") ? null : agent.display_name}
          expanded={renamingAt("bottom")}
          onClick={() => toggleNaming("bottom")}
        />
        {renamingAt("bottom") && (
          <div key="naming" style={{ padding: `6px 14px 10px ${ICON_INSET}px` }}>
            {nameEditor(false)}
          </div>
        )}
        <ActionRow
          key="face"
          testId="agent-change-face"
          icon="refresh"
          label={t("rooms.members.change_face")}
          expanded={faces === "bottom"}
          onClick={() => toggleFaces("bottom")}
        />
        {faces === "bottom" && (
          <div key="faces" style={{ padding: `8px 14px 12px ${ICON_INSET}px` }}>
            {facePicker}
          </div>
        )}
      </Group>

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
      {error && <div style={{ fontSize: 12, padding: "8px 14px 0", color: statusColor("bad", c.isDark) }}>{error}</div>}
    </div>
  );
};

export default AgentPane;

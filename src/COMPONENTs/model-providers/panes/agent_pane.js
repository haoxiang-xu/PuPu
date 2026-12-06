import { useCallback, useEffect, useState } from "react";
import Icon from "../../../BUILTIN_COMPONENTs/icon/icon";
import { useTranslation } from "../../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { REGION_RADIUS, statusColor } from "../../agents/pages/recipes_page/detail_panel/panel_style";
import { refreshRooms, roomsClient, useRoomsState } from "../../../SERVICEs/rooms_store";
import {
  AVATAR_PREFIX,
  RoomAvatar,
  agentReach,
  avatarChoices,
  memberAvatar,
  platformLabel,
  reachTone,
  useRoomPalette,
} from "../../rooms/room_atoms";
import { protocolOf } from "../../rooms/room_transcript";
import { FacePicker, RowButton, SmallButton } from "../../rooms/room_members_popover";

/**
 * AgentPane — one paired agent's contact page (#556 BC-009), in the Model
 * Providers "Contacts" group. An agent is an account, not a provider: it
 * pairs once and the owner seats it in any room from here or from a room's
 * Members. It never appears in the model picker (project owner's choice).
 *
 * Top to bottom: who it is and how it stands (connection, room rules
 * version, auto-start), a merge offer when older per-room pairings left a
 * twin account, the rooms it sits in with its presence in each, then the
 * actions: add to a room, copy an update invite, change face, revoke
 * everywhere. Credentials never reach this page: the list comes from the
 * owner's IPC, which carries none.
 */

const copyText = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
};

const Fact = ({ label, value, tone, testId }) => {
  const c = useRoomPalette();
  return (
    <div data-testid={testId} style={{ minWidth: 0 }}>
      <div style={{ fontSize: 11.5, color: c.muted }}>{label}</div>
      <div style={{ fontSize: 12.5, marginTop: 2, color: tone ? statusColor(tone, c.isDark) : c.text }}>{value}</div>
    </div>
  );
};

const Caption = ({ children }) => {
  const c = useRoomPalette();
  return <div style={{ fontSize: 11.5, color: c.muted, margin: "18px 0 4px" }}>{children}</div>;
};

export const AgentPane = ({ agent, twins = [], agents = [], skillVersion = null, onChanged }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const rooms = useRoomsState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [faces, setFaces] = useState(false);
  const [picking, setPicking] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!rooms.loaded) refreshRooms();
  }, [rooms.loaded]);

  // A new agent selected: nothing half-done carries over.
  useEffect(() => {
    setFaces(false);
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
    <div data-testid="agent-pane" data-agent-id={agent.agent_id} style={{ color: c.text, fontFamily: c.font, paddingTop: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <RoomAvatar member={face} size={44} dot={false} />
        <div style={{ minWidth: 0, fontSize: 12.5, color: c.muted }}>
          {platformLabel(agent.platform) || t("model_providers.agents.kind")}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 12, marginTop: 16 }}>
        <Fact testId="agent-connection" label={t("model_providers.agents.connection")} value={connection.text} tone={connection.tone} />
        <Fact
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
        <Fact
          testId="agent-login"
          label={t("model_providers.agents.login")}
          value={t(`model_providers.agents.login_${login || "unknown"}`)}
        />
      </div>

      {twinAgents.length > 0 && (
        <div
          data-testid="agent-twin"
          style={{
            marginTop: 16,
            padding: "10px 12px",
            borderRadius: REGION_RADIUS,
            background: c.region,
            fontSize: 12.5,
            lineHeight: 1.5,
          }}
        >
          <div>{t("model_providers.agents.twin", { name: agent.display_name })}</div>
          {twinAgents.map((other) => (
            <div key={other.agent_id} style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
              <RoomAvatar member={{ kind: "agent", member_id: other.agent_id, avatar: other.avatar }} size={22} dot={false} />
              <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: c.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {other.rooms.map((r) => r.name).join(", ") || t("rooms.agents.no_rooms")}
              </span>
              <SmallButton
                testId="agent-merge"
                primary={confirm === `merge:${other.agent_id}`}
                label={
                  confirm === `merge:${other.agent_id}`
                    ? t("model_providers.agents.merge_confirm")
                    : t("model_providers.agents.merge")
                }
                disabled={busy}
                onClick={armed(`merge:${other.agent_id}`, () =>
                  run(() => roomsClient.mergeAgents(agent.agent_id, other.agent_id)),
                )}
              />
            </div>
          ))}
        </div>
      )}

      <Caption>{t("rooms.agents.rooms_count", { count: agent.rooms.length })}</Caption>
      {agent.rooms.length === 0 && (
        <div style={{ fontSize: 12.5, color: c.muted }}>{t("model_providers.agents.no_rooms")}</div>
      )}
      {agent.rooms.map((r, i) => {
        const reach = agentReach({ kind: "agent", presence: r.presence, last_seen_at: r.last_seen_at });
        const tone = reachTone(reach);
        return (
          <div
            key={r.room_id}
            data-testid="agent-room"
            data-room-id={r.room_id}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "7px 0",
              borderBottom: i === agent.rooms.length - 1 ? "none" : `1px solid ${c.hairline}`,
              fontSize: 13,
            }}
          >
            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</span>
            <span style={{ fontSize: 11.5, color: tone ? statusColor(tone, c.isDark) : c.muted }}>{t(`rooms.reach_short.${reach}`)}</span>
          </div>
        );
      })}

      <div style={{ height: 1, background: c.hairline, margin: "12px 0 4px" }} />
      <RowButton testId="agent-add-to-room" padding="7px 0" disabled={busy || addable.length === 0} onClick={() => setPicking((v) => !v)} aria-expanded={picking}>
        <Icon src="add" style={{ width: 14, height: 14 }} color={c.muted} />
        <span style={{ flex: 1 }}>{t("model_providers.agents.add_to_room")}</span>
        {addable.length === 0 && <span style={{ fontSize: 11.5, color: c.muted }}>{t("model_providers.agents.in_every_room")}</span>}
      </RowButton>
      {picking &&
        addable.map((room) => (
          <div key={room.room_id} data-testid="agent-room-option" data-room-id={room.room_id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 0 4px 24px", fontSize: 12.5 }}>
            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{room.name}</span>
            <SmallButton
              testId="agent-room-add"
              icon="add"
              label={t("rooms.agents.add")}
              disabled={busy}
              onClick={() => run(() => roomsClient.addAgentToRoom(room.room_id, agent.agent_id)).then((r) => r && setPicking(false))}
            />
          </div>
        ))}
      {seat && (
        <RowButton testId="agent-copy-update" padding="7px 0" disabled={busy} onClick={copyUpdate}>
          <Icon src={copied ? "check" : "copy"} style={{ width: 14, height: 14 }} color={c.muted} />
          <span style={{ flex: 1 }}>{copied ? t("rooms.members.invite_copied") : t("model_providers.agents.copy_update")}</span>
        </RowButton>
      )}
      {seat && (protocol.outdated || !agent.connected) && !copied && (
        <div style={{ fontSize: 11.5, color: statusColor("wait", c.isDark), lineHeight: 1.5, padding: "0 0 4px 24px" }}>
          {t(agent.connected ? "model_providers.agents.update_hint" : "model_providers.agents.revoked_hint")}
        </div>
      )}
      <RowButton testId="agent-change-face" padding="7px 0" onClick={() => setFaces((v) => !v)} aria-expanded={faces}>
        <Icon src="refresh" style={{ width: 14, height: 14 }} color={c.muted} />
        {t("rooms.members.change_face")}
      </RowButton>
      {faces && (
        <div style={{ padding: "4px 0 8px" }}>
          <FacePicker
            seedOf={(batch) => avatarChoices({ member_id: memberAvatar(face) }, batch)}
            selected={memberAvatar(face)}
            onPick={(seed) =>
              run(() => roomsClient.updateAgent(agent.agent_id, { avatar: `${AVATAR_PREFIX}${seed}` })).then(() => setFaces(false))
            }
            disabled={busy}
          />
        </div>
      )}
      {agent.connected && (
        <RowButton
          testId="agent-revoke"
          padding="7px 0"
          danger
          disabled={busy}
          onMouseLeave={() => confirm === "revoke" && setConfirm(null)}
          onClick={armed("revoke", () => run(() => roomsClient.revokeAgent(agent.agent_id)))}
        >
          <Icon src="logout" style={{ width: 14, height: 14 }} color={statusColor("bad", c.isDark)} />
          {confirm === "revoke"
            ? t("rooms.agents.revoke_confirm", { name: agent.display_name })
            : t("rooms.agents.revoke_everywhere")}
        </RowButton>
      )}
      {error && <div style={{ fontSize: 12, paddingTop: 6, color: statusColor("bad", c.isDark) }}>{error}</div>}
    </div>
  );
};

export default AgentPane;

import { useCallback, useEffect, useState } from "react";
import Modal from "../../BUILTIN_COMPONENTs/modal/modal";
import Button from "../../BUILTIN_COMPONENTs/input/button";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import { useModalLifecycle } from "../../BUILTIN_COMPONENTs/mini_react/use_modal_lifecycle";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import PanelInput from "../agents/pages/recipes_page/detail_panel/panel_input";
import PanelSelect from "../agents/pages/recipes_page/detail_panel/panel_select";
import {
  CONTROL_RADIUS,
  REGION_RADIUS,
  statusColor,
} from "../agents/pages/recipes_page/detail_panel/panel_style";
import { roomsClient } from "../../SERVICEs/rooms_store";
import {
  AVATAR_PREFIX,
  avatarChoices,
  PILL,
  RoomAvatar,
  agentReach,
  memberAvatar,
  platformLabel,
  reachTone,
  useRoomPalette,
} from "./room_atoms";
import { NODE_ICON_RADIUS } from "../agents/pages/recipes_page/nodes/node_metrics";
import { BeamFace } from "./room_beam_avatar";

/* Who is in a room (#556), and how an agent gets in: add it, then hand it a
   single-use invite through the local Agent Bridge. Agents added here are
   "external": they run in their own app and connect themselves; PuPu cannot
   start or wake them in v1. */

const PLATFORMS = ["codex", "claude-code", "goose", "cursor", "gemini-cli", "other"];

const CLOSE_BUTTON_STYLE = {
  position: "absolute",
  top: 12,
  right: 12,
  paddingVertical: 6,
  paddingHorizontal: 6,
  borderRadius: CONTROL_RADIUS,
  opacity: 0.45,
  zIndex: 2,
  content: {
    prefixIconWrap: { display: "flex", alignItems: "center", justifyContent: "center", lineHeight: 0 },
    icon: { width: 14, height: 14 },
  },
};

/* The modal panel's corner radius (default mini theme). */
const MODAL_CORNER = 14;

const SMALL_BUTTON = { fontSize: 12, padding: "3px 8px", borderRadius: CONTROL_RADIUS };

const minutesLeft = (expiresAt) => Math.max(0, Math.ceil((expiresAt - Date.now()) / 60000));

const Section = ({ title, children, action }) => {
  const c = useRoomPalette();
  return (
    <div style={{ marginBottom: 18 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          fontSize: 11,
          letterSpacing: 1.5,
          textTransform: "uppercase",
          color: c.muted,
          marginBottom: 8,
        }}
      >
        <span>{title}</span>
        {action}
      </div>
      <div
        style={{
          borderRadius: REGION_RADIUS,
          background: c.region,
          border: c.isDark ? "none" : `1px solid ${c.border}`,
          overflow: "hidden",
        }}
      >
        {children}
      </div>
    </div>
  );
};

const Row = ({ children, last, testId }) => {
  const c = useRoomPalette();
  return (
    <div
      data-testid={testId}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "9px 12px",
        borderBottom: last ? "none" : `1px solid ${c.hairline}`,
      }}
    >
      {children}
    </div>
  );
};

/* The faces to choose from, under the member's row; a person can go
   back to their initial. */
const AvatarChoices = ({ member, disabled, onPick }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const current = memberAvatar(member);
  // Each shuffle draws a fresh set of faces; the first set holds the default.
  const [batch, setBatch] = useState(0);
  const isAgent = member.kind === "agent";
  const cell = (selected) => ({
    width: 34,
    height: 34,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 0,
    borderRadius: CONTROL_RADIUS,
    border: `1px solid ${selected ? c.accent : "transparent"}`,
    background: selected ? c.mention : "transparent",
    color: c.text,
    cursor: disabled ? "default" : "pointer",
    fontSize: 13,
    lineHeight: 1,
  });
  const face = {
    width: 26,
    height: 26,
    borderRadius: isAgent ? NODE_ICON_RADIUS : PILL,
    overflow: "hidden",
  };
  return (
    <div
      data-testid="room-avatar-choices"
      role="group"
      aria-label={t("rooms.members.avatar_pick", { name: member.display_name })}
      style={{ display: "flex", flexWrap: "wrap", gap: 4, padding: "4px 12px 10px 50px" }}
    >
      {!isAgent && (
        <button
          type="button"
          data-testid="room-avatar-choice"
          data-avatar=""
          aria-pressed={!current}
          title={t("rooms.members.avatar_initial")}
          disabled={disabled}
          onClick={() => onPick(null)}
          style={cell(!current)}
        >
          Aa
        </button>
      )}
      {avatarChoices(member, batch).map((seed) => (
        <button
          key={seed}
          type="button"
          data-testid="room-avatar-choice"
          data-avatar={seed}
          aria-pressed={current === seed}
          disabled={disabled}
          onClick={() => onPick(`${AVATAR_PREFIX}${seed}`)}
          style={cell(current === seed)}
        >
          <div style={face}>
            <BeamFace seed={seed} size={26} />
          </div>
        </button>
      ))}
      <button
        type="button"
        data-testid="room-avatar-shuffle"
        title={t("rooms.members.avatar_shuffle")}
        aria-label={t("rooms.members.avatar_shuffle")}
        disabled={disabled}
        onClick={() => setBatch((b) => b + 1)}
        style={{ ...cell(false), color: c.muted }}
      >
        <Icon src="refresh" style={{ width: 15, height: 15 }} color={c.muted} />
      </button>
    </div>
  );
};

const RoomMembersModal = ({ open, onClose, room, members = [], invites = [], intent, onChanged }) => {
  useModalLifecycle("room-members-modal", open);
  const c = useRoomPalette();
  const { t } = useTranslation();
  const [bridge, setBridge] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [issued, setIssued] = useState(null);
  const [copied, setCopied] = useState(false);
  const [draft, setDraft] = useState({ kind: "agent", name: "", platform: "codex" });
  // Whose avatar choices are open under their row.
  const [picking, setPicking] = useState(null);
  // The new-member row at the end of the list.
  const [adding, setAdding] = useState(false);

  const roomId = room?.room_id;

  const loadBridge = useCallback(async () => {
    try {
      setBridge(await roomsClient.ensureBridge());
    } catch (err) {
      setError(err?.message || "");
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setError("");
    setCopied(false);
    loadBridge();
  }, [open, loadBridge]);

  useEffect(() => {
    if (!open) {
      setIssued(null);
      setPicking(null);
    }
    setAdding(Boolean(open && intent === "add"));
  }, [open, intent]);

  const run = async (fn) => {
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
  };

  const issueInvite = (member) =>
    run(async () => {
      const result = await roomsClient.issueInvite(roomId, member.member_id);
      setCopied(false);
      setIssued({ memberId: member.member_id, instruction: result.instruction, expiresAt: result.invite?.expires_at });
      return result;
    });

  const addMember = () =>
    run(async () => {
      const name = draft.name.trim();
      if (!name) throw new Error(t("rooms.members.name_required"));
      const member =
        draft.kind === "agent"
          ? { kind: "agent", display_name: name, platform: draft.platform, management: "external" }
          : { kind: "human", display_name: name };
      const { member: created } = await roomsClient.addMember(roomId, member);
      setDraft((d) => ({ ...d, name: "" }));
      setAdding(false);
      if (created?.kind === "agent" && bridge?.running) {
        const result = await roomsClient.issueInvite(roomId, created.member_id);
        setCopied(false);
        setIssued({ memberId: created.member_id, instruction: result.instruction, expiresAt: result.invite?.expires_at });
      }
      return created;
    });

  const copyInstruction = async () => {
    try {
      await navigator.clipboard.writeText(issued.instruction);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  /* The owner is the one looking at this list: they are not in it. */
  const active = members.filter((m) => m.status === "active" && m.role !== "owner");
  const pendingFor = (memberId) =>
    invites.find((i) => i.state === "pending" && i.member_id === memberId) || null;
  const bridgeOn = Boolean(bridge?.running);
  /* An agent that has joined before gets "Re-pair": a new invite replaces
     its current access. */
  const paired = (m) =>
    Boolean(m.last_seen_at) ||
    invites.some((i) => i.member_id === m.member_id && i.state === "redeemed");

  const subtitle = (m) => {
    if (m.kind === "human") return t("rooms.members.person");
    return `${platformLabel(m.platform)} · ${t("rooms.members.external")}`;
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      style={{
        width: 560,
        maxWidth: "92vw",
        maxHeight: "84vh",
        padding: 0,
        color: "var(--pupu-text)",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      <Button prefix_icon="close" onClick={onClose} ariaLabel={t("common.close")} style={CLOSE_BUTTON_STYLE} />
      <div
        data-testid="room-members-modal"
        className="scrollable"
        style={{
          // The modal's corners are rounded: keep the scroll track on the
          // straight part of the edge by insetting the scroller top and bottom.
          margin: `${MODAL_CORNER}px 0`,
          padding: `${22 - MODAL_CORNER}px 24px ${20 - MODAL_CORNER}px`,
          overflowY: "auto",
          fontFamily: c.font,
        }}
      >
        <div style={{ fontSize: 22, fontWeight: 600, fontFamily: "NunitoSans, sans-serif", marginBottom: 4 }}>
          {t("rooms.members.title")}
        </div>
        <div style={{ fontSize: 12, color: c.muted, marginBottom: 18 }}>{room?.name}</div>

        <Section title={t("rooms.members.section", { count: active.length })}>
          {active.map((m) => {
            const reach = agentReach(m);
            const tone = reachTone(reach);
            const invite = issued?.memberId === m.member_id ? issued : null;
            const pending = invite ? null : pendingFor(m.member_id);
            return (
              <div key={m.member_id} data-testid="room-member-item" style={{ borderBottom: `1px solid ${c.hairline}` }}>
              <Row last testId="room-member-row">
                <button
                  type="button"
                  data-testid="room-avatar-edit"
                  aria-label={t("rooms.members.avatar_pick", { name: m.display_name })}
                  title={t("rooms.members.avatar_pick", { name: m.display_name })}
                  aria-expanded={picking === m.member_id}
                  onClick={() => setPicking((prev) => (prev === m.member_id ? null : m.member_id))}
                  style={{ padding: 0, border: "none", background: "transparent", cursor: "pointer", display: "flex" }}
                >
                  <RoomAvatar member={m} size={28} />
                </button>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.display_name}</div>
                  <div style={{ fontSize: 11, color: c.muted }}>{subtitle(m)}</div>
                </div>
                {reach && (
                  <span
                    data-testid="room-member-reach"
                    data-reach={reach}
                    style={{ fontSize: 11, color: tone ? statusColor(tone, c.isDark) : c.muted, marginRight: 4, whiteSpace: "nowrap" }}
                  >
                    {t(`rooms.reach.${reach}`)}
                  </span>
                )}
                {m.kind === "agent" && (
                  <Button
                    label={paired(m) ? t("rooms.members.repair") : t("rooms.members.invite")}
                    disabled={busy || !bridgeOn}
                    onClick={() => issueInvite(m)}
                    style={SMALL_BUTTON}
                  />
                )}
                {m.kind === "agent" && (
                  <Button
                    label={t("rooms.members.revoke")}
                    disabled={busy}
                    onClick={() => run(() => roomsClient.revokeMemberAccess(roomId, m.member_id))}
                    style={SMALL_BUTTON}
                  />
                )}
                <Button
                  prefix_icon="delete"
                  ariaLabel={t("rooms.members.remove")}
                  disabled={busy}
                  onClick={() => run(() => roomsClient.removeMember(roomId, m.member_id))}
                  style={{ ...SMALL_BUTTON, padding: "4px 6px", iconSize: 13, opacity: 0.6 }}
                />
              </Row>
              {picking === m.member_id && (
                <AvatarChoices
                  member={m}
                  disabled={busy}
                  onPick={(avatar) =>
                    run(() => roomsClient.updateMember(roomId, m.member_id, { avatar })).then(() => setPicking(null))
                  }
                />
              )}
              {invite && (
                <div data-testid="room-invite-instruction" style={{ padding: "0 12px 12px 50px" }}>
                  <div style={{ fontSize: 11.5, color: c.muted, marginBottom: 6, lineHeight: 1.5 }}>
                    {t("rooms.invite.hint", { minutes: minutesLeft(invite.expiresAt) })}
                  </div>
                  {/* The instruction is for the agent, not for reading:
                      a short scrolling block, and one button to copy it. */}
                  <div
                    className="scrollable"
                    style={{
                      maxHeight: 54,
                      overflowY: "auto",
                      fontSize: 11,
                      lineHeight: 1.5,
                      color: c.muted,
                      opacity: 0.8,
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-all",
                      userSelect: "text",
                      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                    }}
                  >
                    {invite.instruction}
                  </div>
                  <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
                    <Button
                      prefix_icon={copied ? "check" : "copy"}
                      label={copied ? t("rooms.invite.copied") : t("rooms.invite.copy")}
                      onClick={copyInstruction}
                      style={SMALL_BUTTON}
                    />
                  </div>
                </div>
              )}
              {pending && (
                <div
                  data-testid="room-invite-row"
                  style={{ display: "flex", alignItems: "center", gap: 8, padding: "0 12px 10px 50px" }}
                >
                  <div style={{ flex: 1, fontSize: 11, color: c.muted }}>
                    {t("rooms.invite.expires", { minutes: minutesLeft(pending.expires_at) })}
                  </div>
                  <Button
                    label={t("rooms.invite.revoke")}
                    disabled={busy}
                    onClick={() => run(() => roomsClient.revokeInvite(roomId, pending.invite_id))}
                    style={SMALL_BUTTON}
                  />
                </div>
              )}
              </div>
            );
          })}

          {adding ? (
            <div data-testid="room-member-draft" style={{ padding: "12px", display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", gap: 8 }}>
                <PanelSelect
                  options={[
                    { value: "agent", label: t("rooms.members.kind_agent") },
                    { value: "human", label: t("rooms.members.kind_person") },
                  ]}
                  value={draft.kind}
                  set_value={(kind) => setDraft((d) => ({ ...d, kind }))}
                  align="left"
                  style={{ width: 110, flexShrink: 0 }}
                />
                <PanelInput
                  value={draft.name}
                  set_value={(name) => setDraft((d) => ({ ...d, name }))}
                  placeholder={t("rooms.members.name_placeholder")}
                  max_length={80}
                  on_key_down={(e) => {
                    if (e.key === "Enter") addMember();
                    if (e.key === "Escape") setAdding(false);
                  }}
                  style={{ flex: 1, minWidth: 0, fontSize: 13 }}
                />
                {draft.kind === "agent" && (
                  <PanelSelect
                    options={PLATFORMS.map((p) => ({
                      value: p,
                      label: p === "other" ? t("rooms.members.platform_other") : platformLabel(p),
                    }))}
                    value={draft.platform}
                    set_value={(platform) => setDraft((d) => ({ ...d, platform }))}
                    align="left"
                    style={{ width: 130, flexShrink: 0 }}
                  />
                )}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div style={{ flex: 1, fontSize: 11, color: c.muted, lineHeight: 1.5 }}>
                  {draft.kind === "agent"
                    ? bridgeOn
                      ? t("rooms.members.agent_hint")
                      : t("rooms.members.agent_hint_bridge_off")
                    : t("rooms.members.person_hint")}
                </div>
                <Button
                  label={t("common.cancel")}
                  disabled={busy}
                  onClick={() => setAdding(false)}
                  style={SMALL_BUTTON}
                />
                <Button
                  prefix_icon="add"
                  label={draft.kind === "agent" && bridgeOn ? t("rooms.members.add_and_invite") : t("rooms.members.add_button")}
                  disabled={busy || !draft.name.trim()}
                  onClick={addMember}
                  style={{ ...SMALL_BUTTON, padding: "4px 10px" }}
                />
              </div>
            </div>
          ) : (
            <button
              type="button"
              data-testid="room-member-add"
              aria-label={t("rooms.members.add")}
              title={t("rooms.members.add")}
              onClick={() => setAdding(true)}
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "9px 12px",
                border: "none",
                background: "transparent",
                color: c.muted,
                cursor: "pointer",
              }}
            >
              <Icon src="add" style={{ width: 16, height: 16 }} color={c.muted} />
            </button>
          )}
        </Section>

        <Section title={t("rooms.bridge.title")}>
          <Row last>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: PILL,
                background: bridgeOn ? statusColor("good", c.isDark) : c.muted,
                flexShrink: 0,
              }}
            />
            <div style={{ flex: 1, minWidth: 0 }}>
              {/* Nothing to say until the first status arrives: it is
                  turned on as the window opens, so "not running" would
                  flash for a moment on every open. */}
              <div style={{ fontSize: 13 }}>
                {bridge ? (bridgeOn ? t("rooms.bridge.on") : t("rooms.bridge.off")) : "\u00A0"}
              </div>
              <div style={{ fontSize: 11, color: c.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {bridge ? (bridgeOn ? `${bridge.endpoint} · v1` : t("rooms.bridge.off_hint")) : "\u00A0"}
              </div>
            </div>
          </Row>
        </Section>

        {error && <div style={{ fontSize: 12, color: statusColor("bad", c.isDark) }}>{error}</div>}
      </div>
    </Modal>
  );
};

export default RoomMembersModal;

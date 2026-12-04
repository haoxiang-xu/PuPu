import { useCallback, useEffect, useState } from "react";
import Modal from "../../BUILTIN_COMPONENTs/modal/modal";
import Button from "../../BUILTIN_COMPONENTs/input/button";
import { SemiSwitch } from "../../BUILTIN_COMPONENTs/input/switch";
import { useModalLifecycle } from "../../BUILTIN_COMPONENTs/mini_react/use_modal_lifecycle";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import PanelInput from "../agents/pages/recipes_page/detail_panel/panel_input";
import PanelSelect from "../agents/pages/recipes_page/detail_panel/panel_select";
import {
  CONTROL_RADIUS,
  PANEL_SWITCH,
  REGION_RADIUS,
  statusColor,
} from "../agents/pages/recipes_page/detail_panel/panel_style";
import { roomsClient } from "../../SERVICEs/rooms_store";
import { PILL, RoomAvatar, platformLabel, presenceTone, useRoomPalette } from "./room_atoms";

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
  borderRadius: 6,
  opacity: 0.45,
  zIndex: 2,
  content: {
    prefixIconWrap: { display: "flex", alignItems: "center", justifyContent: "center", lineHeight: 0 },
    icon: { width: 14, height: 14 },
  },
};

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

  const roomId = room?.room_id;

  const loadBridge = useCallback(async () => {
    try {
      setBridge(await roomsClient.getBridgeStatus());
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
    if (!open) setIssued(null);
  }, [open]);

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
      setIssued({ memberName: member.display_name, instruction: result.instruction, expiresAt: result.invite?.expires_at });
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
      if (created?.kind === "agent" && bridge?.running) {
        const result = await roomsClient.issueInvite(roomId, created.member_id);
        setCopied(false);
        setIssued({ memberName: created.display_name, instruction: result.instruction, expiresAt: result.invite?.expires_at });
      }
      return created;
    });

  const toggleBridge = (enabled) =>
    run(async () => {
      setBridge(await roomsClient.setBridgeEnabled(enabled));
    });

  const copyInstruction = async () => {
    try {
      await navigator.clipboard.writeText(issued.instruction);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const active = members.filter((m) => m.status === "active");
  const nameById = Object.fromEntries(members.map((m) => [m.member_id, m.display_name]));
  const pending = invites.filter((i) => i.state === "pending");
  const bridgeOn = Boolean(bridge?.running);
  /* An agent that has joined before gets "Re-pair": a new invite replaces
     its current access. */
  const paired = (m) =>
    Boolean(m.last_seen_at) ||
    invites.some((i) => i.member_id === m.member_id && i.state === "redeemed");

  const subtitle = (m) => {
    if (m.role === "owner") return t("rooms.members.owner_you");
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
      <div data-testid="room-members-modal" className="scrollable" style={{ padding: "22px 24px 20px", overflowY: "auto", fontFamily: c.font }}>
        <div style={{ fontSize: 22, fontWeight: 600, fontFamily: "NunitoSans, sans-serif", marginBottom: 4 }}>
          {t("rooms.members.title")}
        </div>
        <div style={{ fontSize: 12, color: c.muted, marginBottom: 18 }}>{room?.name}</div>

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
              <div style={{ fontSize: 13 }}>{bridgeOn ? t("rooms.bridge.on") : t("rooms.bridge.off")}</div>
              <div style={{ fontSize: 11, color: c.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {bridgeOn ? `${bridge.endpoint} · v1` : t("rooms.bridge.off_hint")}
              </div>
            </div>
            <SemiSwitch
              on={bridgeOn}
              set_on={() => !busy && toggleBridge(!bridgeOn)}
              style={{ width: PANEL_SWITCH.width, height: PANEL_SWITCH.height }}
            />
          </Row>
        </Section>

        {issued && (
          <Section title={t("rooms.invite.title", { name: issued.memberName })}>
            <div data-testid="room-invite-instruction" style={{ padding: "10px 12px" }}>
              <div style={{ fontSize: 12, color: c.muted, marginBottom: 8, lineHeight: 1.5 }}>
                {t("rooms.invite.hint", { minutes: minutesLeft(issued.expiresAt) })}
              </div>
              <pre
                style={{
                  margin: 0,
                  padding: "8px 10px",
                  maxHeight: 160,
                  overflow: "auto",
                  borderRadius: CONTROL_RADIUS,
                  background: c.bubble,
                  fontSize: 11.5,
                  lineHeight: 1.5,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-all",
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                }}
              >
                {issued.instruction}
              </pre>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
                <Button
                  prefix_icon={copied ? "check" : "copy"}
                  label={copied ? t("rooms.invite.copied") : t("rooms.invite.copy")}
                  onClick={copyInstruction}
                  style={SMALL_BUTTON}
                />
              </div>
            </div>
          </Section>
        )}

        <Section title={t("rooms.members.section", { count: active.length })}>
          {active.map((m, i) => {
            const tone = m.kind === "agent" ? presenceTone(m.presence) : null;
            return (
              <Row key={m.member_id} last={i === active.length - 1} testId="room-member-row">
                <RoomAvatar member={m} size={28} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.display_name}</div>
                  <div style={{ fontSize: 11, color: c.muted }}>{subtitle(m)}</div>
                </div>
                {m.kind === "agent" && (
                  <span style={{ fontSize: 11, color: tone ? statusColor(tone, c.isDark) : c.muted, marginRight: 4 }}>
                    {t(`rooms.presence.${m.presence || "offline"}`)}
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
                {m.role !== "owner" && (
                  <Button
                    prefix_icon="delete"
                    ariaLabel={t("rooms.members.remove")}
                    disabled={busy}
                    onClick={() => run(() => roomsClient.removeMember(roomId, m.member_id))}
                    style={{ ...SMALL_BUTTON, padding: "4px 6px", iconSize: 13, opacity: 0.6 }}
                  />
                )}
              </Row>
            );
          })}
        </Section>

        {pending.length > 0 && (
          <Section title={t("rooms.invite.pending")}>
            {pending.map((inv, i) => (
              <Row key={inv.invite_id} last={i === pending.length - 1} testId="room-invite-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13 }}>{nameById[inv.member_id] || ""}</div>
                  <div style={{ fontSize: 11, color: c.muted }}>
                    {t("rooms.invite.expires", { minutes: minutesLeft(inv.expires_at) })}
                  </div>
                </div>
                <Button
                  label={t("rooms.invite.revoke")}
                  disabled={busy}
                  onClick={() => run(() => roomsClient.revokeInvite(roomId, inv.invite_id))}
                  style={SMALL_BUTTON}
                />
              </Row>
            ))}
          </Section>
        )}

        <Section title={intent === "add" ? t("rooms.members.add_agent") : t("rooms.members.add")}>
          <div style={{ padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8 }}>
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
                prefix_icon="add"
                label={draft.kind === "agent" && bridgeOn ? t("rooms.members.add_and_invite") : t("rooms.members.add_button")}
                disabled={busy || !draft.name.trim()}
                onClick={addMember}
                style={{ ...SMALL_BUTTON, padding: "4px 10px" }}
              />
            </div>
          </div>
        </Section>

        {error && <div style={{ fontSize: 12, color: statusColor("bad", c.isDark) }}>{error}</div>}
      </div>
    </Modal>
  );
};

export default RoomMembersModal;

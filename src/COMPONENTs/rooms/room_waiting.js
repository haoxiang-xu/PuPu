import { memo, useCallback, useEffect, useRef, useState } from "react";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import Button from "../../BUILTIN_COMPONENTs/input/button";
import Modal from "../../BUILTIN_COMPONENTs/modal/modal";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import {
  CONTROL_RADIUS,
  REGION_RADIUS,
  primaryButtonStyle,
  statusColor,
} from "../agents/pages/recipes_page/detail_panel/panel_style";
import { CHROME_CARD_RADIUS } from "../agents/pages/recipes_page/canvas_chrome";
import { RoomMarkdown, RoomTag, useRoomPalette } from "./room_atoms";
import { roomsClient } from "../../SERVICEs/rooms_store";
import { getHostPlatform } from "../../SERVICEs/platform_presentation";

/* An agent stopped in its own app (#644, BC-03): a message of kind
   "waiting" with one wait block { about, state, tool? }. The card says what
   waits and lets the owner jump to the agent's window: PuPu runs the
   agent's own focus script, after the owner has read and approved that
   exact script once (BC-02). */

/* "session" (#655, A): a run PuPu started could not finish what it was
   asked; the card reopens the agent's own session instead of jumping. */
export const WAIT_ABOUT = Object.freeze(["permission", "question", "plan", "input", "session"]);

/* The wait block of a message, from data the renderer did not validate
   itself; null when there is none it understands. */
export const waitOf = (item) => {
  if (!item || item.kind !== "waiting" || !Array.isArray(item.blocks)) return null;
  const block = item.blocks.find((b) => b && b.type === "wait");
  if (!block) return null;
  return {
    about: WAIT_ABOUT.includes(block.about) ? block.about : "input",
    answered: block.state === "answered",
    tool: typeof block.tool === "string" && block.tool.trim() ? block.tool.trim() : null,
  };
};

const RESULT_KEYS = {
  app: "rooms.waiting.result.app",
  not_found: "rooms.waiting.result.not_found",
  failed: "rooms.waiting.result.failed",
  busy: "rooms.waiting.result.busy",
};
const NOTE_MS = 6000;

/* The jump, as a little state machine the card and its review share:
   read the script; run it when approved; otherwise ask the owner first. */
export const useAgentJump = (agentId, client = roomsClient) => {
  const [review, setReview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const show = useCallback((value) => {
    clearTimeout(timer.current);
    setNote(value);
    if (value) timer.current = setTimeout(() => setNote(null), NOTE_MS);
  }, []);

  const run = useCallback(
    async (focus, approve) => {
      setBusy(true);
      try {
        const { run: result } = await client.runAgentFocus(agentId, focus.sha256, approve ? { approve: true } : undefined);
        setReview(null);
        show(result?.result && RESULT_KEYS[result.result] ? { key: RESULT_KEYS[result.result], tone: result.result === "app" ? null : "bad" } : null);
      } catch (error) {
        if (error?.code === "focus_needs_approval" || error?.code === "focus_changed") {
          // Read it again: the owner approves only what they were shown.
          const { focus: latest } = await client.getAgentFocus(agentId);
          setReview(latest || null);
          if (!latest) show({ key: "rooms.waiting.no_focus", tone: null });
        } else {
          setReview(null);
          show({ key: "rooms.waiting.result.failed", tone: "bad" });
        }
      } finally {
        setBusy(false);
      }
    },
    [agentId, client, show],
  );

  const jump = useCallback(async () => {
    if (!agentId || busy) return;
    setBusy(true);
    let focus = null;
    try {
      ({ focus } = await client.getAgentFocus(agentId));
    } catch (_error) {
      setBusy(false);
      show({ key: "rooms.waiting.result.failed", tone: "bad" });
      return;
    }
    setBusy(false);
    if (!focus) {
      show({ key: "rooms.waiting.no_focus", tone: null });
      return;
    }
    if (!focus.approved) {
      setReview(focus);
      return;
    }
    await run(focus, false);
  }, [agentId, busy, client, run, show]);

  return {
    jump,
    busy,
    note,
    review,
    approve: () => review && run(review, true),
    cancel: () => setReview(null),
  };
};

const REOPEN_KEYS = {
  unsupported: "rooms.waiting.reopen_result.unsupported",
  no_app: "rooms.waiting.reopen_result.no_app",
  no_binary: "rooms.waiting.reopen_result.no_binary",
  cwd_missing: "rooms.waiting.reopen_result.cwd_missing",
  failed: "rooms.waiting.reopen_result.failed",
};

/* Reopening the agent's own session from its "session" card (#655, A).
   A session that is open already is brought forward with the jump. A
   Codex agent's conversation opens in the Codex app (opened_app); where
   PuPu cannot open it, the note says to open it in Codex. */
export const useReopenSession = (roomId, seq, jump, client = roomsClient, codex = false) => {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = useCallback((value) => {
    clearTimeout(timer.current);
    setNote(value);
    if (value) timer.current = setTimeout(() => setNote(null), NOTE_MS);
  }, []);
  const reopen = useCallback(async () => {
    if (!roomId || !seq || busy) return;
    setBusy(true);
    let result = null;
    try {
      ({ run: { result } = {} } = await client.reopenAgentSession(roomId, seq));
    } catch (error) {
      result = error?.code === "no_wake_recipe" ? "no_recipe" : "failed";
    } finally {
      setBusy(false);
    }
    if (result === "opened") show({ key: "rooms.waiting.reopen_result.opened", tone: null });
    else if (result === "opened_app") show({ key: "rooms.waiting.reopen_result.opened_app", tone: null });
    else if (codex && result === "unsupported") show({ key: "rooms.waiting.codex_continue", tone: null });
    else if (result === "running") await jump();
    else if (result === "no_recipe") show({ key: "rooms.waiting.reopen_result.no_recipe", tone: "bad" });
    else show({ key: REOPEN_KEYS[result] || REOPEN_KEYS.failed, tone: "bad" });
  }, [roomId, seq, busy, client, jump, show, codex]);
  return { reopen, busy, note };
};

/* The script, shown whole before it ever runs. */
export const FocusReviewModal = ({ focus, agentName, busy, onApprove, onCancel }) => {
  const { t } = useTranslation();
  const c = useRoomPalette();
  return (
    <Modal
      open={Boolean(focus)}
      onClose={onCancel}
      ariaLabel={t("rooms.focus.review_title")}
      style={{
        width: 520,
        maxWidth: "calc(100vw - 48px)",
        padding: "24px 24px 18px",
        backgroundColor: "var(--pupu-background)",
        display: "flex",
        flexDirection: "column",
        gap: 12,
        borderRadius: CHROME_CARD_RADIUS,
      }}
    >
      {focus && (
        <>
          <div style={{ fontSize: 15, fontWeight: 600, color: c.text, lineHeight: 1.3 }}>
            {t("rooms.focus.review_title")}
          </div>
          <div style={{ fontSize: 12.5, lineHeight: 1.5, color: c.muted }}>
            {t("rooms.focus.review_body", { name: agentName })}
          </div>
          {focus.last_run && (
            <div data-testid="room-focus-changed" style={{ fontSize: 12, color: statusColor("wait", c.isDark) }}>
              {t("rooms.focus.review_changed")}
            </div>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: c.muted }}>
            <Icon src="terminal" style={{ width: 13, height: 13 }} color={c.muted} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{focus.label}</span>
          </div>
          <pre
            data-testid="room-focus-script"
            style={{
              margin: 0,
              maxHeight: 280,
              overflow: "auto",
              padding: "10px 12px",
              borderRadius: REGION_RADIUS,
              fontSize: 11.5,
              lineHeight: 1.5,
              fontFamily: "'SF Mono', 'Fira Code', monospace",
              color: c.text,
              backgroundColor: c.isDark ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.04)",
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
            }}
          >
            {focus.script}
          </pre>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
            <Button
              label={t("common.cancel")}
              onClick={onCancel}
              style={{ fontSize: 12.5, paddingVertical: 7, paddingHorizontal: 14, borderRadius: CONTROL_RADIUS, opacity: 0.7 }}
            />
            <Button
              label={t("rooms.focus.approve")}
              onClick={busy ? undefined : onApprove}
              disabled={busy}
              style={primaryButtonStyle(c.isDark)}
            />
          </div>
        </>
      )}
    </Modal>
  );
};

const ABOUT_ICON = { permission: "lock", question: "hand", plan: "check_list", input: "hand", session: "terminal" };

export const WaitingCard = memo(({ item, roomId, client }) => {
  const { t } = useTranslation();
  const c = useRoomPalette();
  const wait = waitOf(item);
  const agentId = item?.sender?.agent_id || null;
  const jumper = useAgentJump(agentId, client);
  const { review, approve, cancel } = jumper;
  const isSession = wait?.about === "session";
  /* A Codex agent's session card opens its conversation in the Codex app,
     which PuPu can do on macOS only; elsewhere the card says so instead of
     showing a button that cannot work. */
  const isCodex = item?.sender?.platform === "codex";
  const codexElsewhere = isSession && isCodex && getHostPlatform() !== "darwin";
  const reopener = useReopenSession(roomId, item?.seq, jumper.jump, client, isCodex);
  const busy = jumper.busy || reopener.busy;
  const note = reopener.note || jumper.note;
  const press = isSession ? reopener.reopen : jumper.jump;
  if (!wait) return <RoomMarkdown text={item.text} mentionNames={item.mentionNames} quietNames={item.quietNames} />;
  const tone = wait.answered ? null : "wait";
  const accent = statusColor(tone, c.isDark);
  return (
    <div
      data-testid="room-waiting-card"
      data-state={wait.answered ? "answered" : "waiting"}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 8,
        padding: "10px 12px",
        borderRadius: REGION_RADIUS,
        border: `1px solid ${wait.answered ? c.hairline : accent}`,
        backgroundColor: c.isDark ? "rgba(255,255,255,0.035)" : "rgba(0,0,0,0.025)",
        opacity: wait.answered ? 0.72 : 1,
        maxWidth: 520,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
        <Icon src={wait.answered ? "check" : ABOUT_ICON[wait.about]} style={{ width: 14, height: 14 }} color={accent} />
        <span style={{ fontSize: 13, fontWeight: 500, color: c.text }}>{t(`rooms.waiting.about.${wait.about}`)}</span>
        {wait.tool && <RoomTag>{wait.tool}</RoomTag>}
        {wait.answered && <span style={{ fontSize: 11.5, color: c.muted }}>{t("rooms.waiting.answered")}</span>}
      </div>
      {item.text && (
        <div style={{ fontSize: 13 }}>
          <RoomMarkdown text={item.text} mentionNames={item.mentionNames} quietNames={item.quietNames} />
        </div>
      )}
      {codexElsewhere && !wait.answered && (
        <div data-testid="room-waiting-codex" style={{ fontSize: 12, color: c.muted }}>
          {t("rooms.waiting.codex_continue")}
        </div>
      )}
      {agentId && !wait.answered && (!isSession || roomId) && !codexElsewhere && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <Button
            prefix_icon={isSession && !isCodex ? "terminal" : "external_link"}
            label={t(isSession ? (isCodex ? "rooms.waiting.open_in_codex" : "rooms.waiting.reopen") : "rooms.waiting.jump")}
            onClick={busy ? undefined : press}
            disabled={busy}
            style={{ ...primaryButtonStyle(c.isDark), fontSize: 12, paddingVertical: 6, paddingHorizontal: 12 }}
          />
          {note && (
            <span data-testid="room-waiting-note" style={{ fontSize: 11.5, color: note.tone ? statusColor(note.tone, c.isDark) : c.muted }}>
              {t(note.key)}
            </span>
          )}
        </div>
      )}
      <FocusReviewModal focus={review} agentName={item.senderName} busy={busy} onApprove={approve} onCancel={cancel} />
    </div>
  );
});

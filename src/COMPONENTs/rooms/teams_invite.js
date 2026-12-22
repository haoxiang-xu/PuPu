import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { createRoom, openRoom, renameRoom, roomsClient, useRoomsState } from "../../SERVICEs/rooms_store";
import { DETAIL_RADIUS } from "../agents/pages/recipes_page/canvas_chrome";
import PanelInput from "../agents/pages/recipes_page/detail_panel/panel_input";
import { statusColor } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { useRoomPalette } from "./room_atoms";
import { FieldLabel, PairPage, RowButton } from "./room_members_popover";
import { useRoomFeed } from "./use_room_feed";

/* The Teams guide's Copy invite button, working (#637, #484): a small window
   under the button where you name the agent and its room, then copy the
   invite. It is the room's own pairing page, with the room made on the way:
   an invite is a seat in a room, so nothing exists until you copy it. The
   window then waits with you; when the agent joins, its room opens. Closing
   the window keeps what it holds, so the button brings it back. */

const WIDTH = 320;
const GAP = 14;
const MARGIN = 12;
const PAST = 10;
const ENTER_MS = 240;
const EXIT_MS = 130;
/* Long enough to read "Joined" before its room opens. */
const JOINED_MS = 1600;

/* Under the button, ending just past its right edge, so the agent apps the
   arrow points at stay in view beside it; over the button when only that
   fits; else as low as the window allows. `from` is the point it grows out
   of. */
export const invitePlacement = (rect, height, view) => {
  const width = Math.min(WIDTH, view.width - 2 * MARGIN);
  const middle = rect.left + rect.width / 2;
  const left = Math.max(MARGIN, Math.min(rect.right + PAST - width, view.width - MARGIN - width));
  const lowest = view.height - MARGIN - height;
  const under = rect.bottom + GAP;
  const over = rect.top - GAP - height;
  const top = under <= lowest ? under : over >= MARGIN ? over : Math.max(MARGIN, lowest);
  return {
    left,
    top,
    width,
    maxHeight: view.height - top - MARGIN,
    from: `${Math.round(middle - left)}px ${top === over ? "100%" : "0%"}`,
  };
};

export default function TeamsInvite({ open, anchor, apps, onClose }) {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const reducedMotion = useReducedMotion();
  const { rooms, loaded } = useRoomsState();
  const panelRef = useRef(null);
  const [shown, setShown] = useState(false);
  const [place, setPlace] = useState(null);
  const [bridge, setBridge] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [roomName, setRoomName] = useState(() => t("rooms.default_name"));
  /* The room made here, and the seat in it once its invite is out. */
  const madeRef = useRef(null);
  const [seat, setSeat] = useState(null);
  const [round, setRound] = useState(0);
  const feed = useRoomFeed(seat?.roomId || null, Boolean(seat));
  const joined = Boolean(seat && feed.members.find((m) => m.member_id === seat.memberId)?.last_seen_at);

  /* Its room was deleted from the side menu: start over. */
  const gone = Boolean(seat) && loaded && !rooms.some((room) => room.room_id === seat.roomId);
  useEffect(() => {
    if (!gone) return;
    madeRef.current = null;
    setSeat(null);
    setRound((n) => n + 1);
  }, [gone]);

  useEffect(() => {
    if (!open) {
      setShown(false);
      return undefined;
    }
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setError("");
    roomsClient
      .ensureBridge()
      .then(setBridge)
      .catch((err) => setError(err?.message || ""));
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const panel = panelRef.current;
    const measure = () => {
      if (!anchor.current || !panel) return;
      setPlace(
        invitePlacement(anchor.current.getBoundingClientRect(), panel.scrollHeight + 2, {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      );
    };
    measure();
    window.addEventListener("resize", measure);
    /* The guide may scroll under it in a short window. */
    document.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      document.removeEventListener("scroll", measure, true);
    };
  }, [open, anchor, seat, joined, error]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
      anchor.current?.focus?.();
    };
    const onDown = (e) => {
      if (panelRef.current?.contains(e.target) || anchor.current?.contains(e.target)) return;
      onClose();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown, true);
    };
  }, [open, anchor, onClose]);

  const goToRoom = useCallback(() => openRoom(seat?.roomId), [seat]);
  /* Only while the window is up: a closed one never moves you. */
  useEffect(() => {
    if (!open || !joined) return undefined;
    const timer = setTimeout(goToRoom, JOINED_MS);
    return () => clearTimeout(timer);
  }, [open, joined, goToRoom]);

  const run = useCallback(
    async (fn) => {
      setBusy(true);
      setError("");
      try {
        return await fn();
      } catch (err) {
        setError(err?.message || t("rooms.error.generic"));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [t],
  );

  /* A second try after a failure goes on with the same room. */
  const ensureRoom = async () => {
    const name = roomName.trim() || t("rooms.default_name");
    const made = madeRef.current;
    if (made && rooms.some((room) => room.room_id === made.id)) {
      if (made.name !== name) {
        await renameRoom(made.id, name);
        made.name = name;
      }
      return made.id;
    }
    const { room } = await createRoom({ name, open: false });
    madeRef.current = { id: room.room_id, name };
    return room.room_id;
  };

  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={panelRef}
      data-testid="teams-invite"
      data-open={open ? "true" : "false"}
      role="dialog"
      aria-label={t("rooms.members.add_agent")}
      inert={open ? undefined : true}
      className="scrollable"
      style={{
        position: "fixed",
        left: place?.left ?? MARGIN,
        top: place?.top ?? MARGIN,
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
        transformOrigin: place?.from,
        opacity: shown ? 1 : 0,
        transform: shown ? "none" : "scale(0.86)",
        visibility: shown ? "visible" : "hidden",
        pointerEvents: open ? "auto" : "none",
        transition: reducedMotion
          ? "none"
          : shown
            ? `opacity 120ms ease, transform ${ENTER_MS}ms cubic-bezier(0.2, 1.15, 0.3, 1)`
            : `opacity ${EXIT_MS}ms ease, transform ${EXIT_MS}ms ease-in, visibility 0s ${EXIT_MS}ms`,
      }}
    >
      <PairPage
        key={round}
        ensureRoom={ensureRoom}
        apps={apps}
        active={open}
        members={feed.members}
        bridge={bridge}
        run={run}
        busy={busy}
        onCreated={setSeat}
        onDone={goToRoom}
        nameLabel={t("teams.invite.agent_name")}
        createLabel={t("rooms.members.copy_invite")}
        doneLabel={t("teams.invite.open_room")}
        renderRoomField={({ onKeyDown }) => (
          <div style={{ marginTop: 10 }}>
            <FieldLabel>{t("teams.invite.room_name")}</FieldLabel>
            <PanelInput
              value={roomName}
              set_value={setRoomName}
              placeholder={t("rooms.default_name")}
              max_length={80}
              on_key_down={onKeyDown}
              style={{ width: "100%", fontSize: 13, border: `1px solid ${c.border}` }}
            />
          </div>
        )}
      >
        <div style={{ margin: "8px -8px -4px" }}>
          <RowButton testId="teams-invite-open-room" onClick={goToRoom}>
            {t("teams.invite.open_room")}
          </RowButton>
        </div>
      </PairPage>
      {error && <div style={{ fontSize: 12, padding: "2px 8px 6px", color: statusColor("bad", c.isDark) }}>{error}</div>}
    </div>,
    document.body,
  );
}

import { memo, useContext } from "react";
import { ConfigContext } from "../../CONTAINERs/config/context";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { normalizeBlocks } from "../message-blocks/message_blocks";
import {
  CONTROL_RADIUS,
  REGION_RADIUS,
  fillStrong,
  statusColor,
} from "../agents/pages/recipes_page/detail_panel/panel_style";
import { RoomAvatar, useRoomPalette } from "./room_atoms";

/* A team task (#645, BC-01): a lead agent's message of kind "task". Its
   own blocks are the overall bar (and the plan), kept by the lead; the
   team talks in its thread. Under the bar the card shows one lane per
   helper, from that helper's latest status message in the thread, so the
   owner sees where everyone is without opening the thread. Corners are the
   shared tiers: REGION_RADIUS for the surface, CONTROL_RADIUS for a lane
   row, a pill for the bars. */

const PILL = 999;
const MAX_LANES = 6;

/* Where one helper stands, from the blocks of its status message: its
   first progress bar, else its first checklist (done of the counted
   items, and the item being done now), else no count at all. */
export const laneSummary = (lane) => {
  const blocks = normalizeBlocks(lane?.blocks);
  const progress = blocks.find((b) => b.type === "progress");
  const checklist = blocks.find((b) => b.type === "checklist");
  const doing = checklist?.items.find((item) => item.state === "doing")?.text || "";
  const firstLine = String(lane?.text || "").split("\n")[0].trim();
  if (progress) {
    return { done: progress.done, total: progress.total, note: doing || progress.label || firstLine };
  }
  if (checklist) {
    const counted = checklist.items.filter((item) => item.state !== "skipped");
    return {
      done: counted.filter((item) => item.state === "done").length,
      total: counted.length,
      note: doing || checklist.title || firstLine,
    };
  }
  return { done: null, total: null, note: firstLine };
};

const LaneBar = ({ done, total }) => {
  const { onThemeMode } = useContext(ConfigContext) || {};
  const isDark = onThemeMode === "dark_mode";
  const reducedMotion = useReducedMotion();
  const ratio = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  const complete = total > 0 && done >= total;
  return (
    <span
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
      style={{ width: 64, height: 4, flexShrink: 0, borderRadius: PILL, background: fillStrong(isDark), overflow: "hidden" }}
    >
      <span
        data-testid="room-task-lane-fill"
        style={{
          display: "block",
          width: `${ratio * 100}%`,
          height: "100%",
          borderRadius: PILL,
          background: complete ? statusColor("good", isDark) : statusColor("busy", isDark),
          transition: reducedMotion ? "none" : "width 320ms cubic-bezier(0.2, 0, 0, 1)",
        }}
      />
    </span>
  );
};

/* The helpers' lanes on a task card. A lane opens the thread. */
export const TaskLanes = memo(({ lanes, membersById = {}, onOpen }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  if (!Array.isArray(lanes) || !lanes.length) return null;
  const shown = lanes.slice(0, MAX_LANES);
  const more = lanes.length - shown.length;
  return (
    <div
      data-testid="room-task-lanes"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 2,
        width: 420,
        maxWidth: "100%",
        marginTop: 6,
        padding: 4,
        boxSizing: "border-box",
        borderRadius: REGION_RADIUS,
        background: c.isDark ? "rgba(255,255,255,0.055)" : "rgba(0,0,0,0.035)",
      }}
    >
      {shown.map((lane) => {
        const member = membersById[lane.memberId] || { member_id: lane.memberId, display_name: "" };
        const { done, total, note } = laneSummary(lane);
        return (
          <button
            key={lane.memberId}
            type="button"
            data-testid="room-task-lane"
            data-member-id={lane.memberId}
            title={t("rooms.task.open_thread")}
            onClick={onOpen}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              minHeight: 30,
              padding: "4px 8px",
              border: "none",
              borderRadius: CONTROL_RADIUS,
              background: "transparent",
              color: c.text,
              fontFamily: c.font,
              fontSize: 12,
              textAlign: "left",
              cursor: onOpen ? "pointer" : "default",
            }}
            onMouseEnter={(e) => {
              if (onOpen) e.currentTarget.style.background = c.bubble;
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = "transparent";
            }}
          >
            <RoomAvatar member={member} size={18} dot={false} />
            <span style={{ fontWeight: 500, flexShrink: 0, maxWidth: 120, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {member.display_name}
            </span>
            <span style={{ flex: 1, minWidth: 0, color: c.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {note}
            </span>
            {total ? (
              <>
                <LaneBar done={done} total={total} />
                <span style={{ color: c.muted, fontVariantNumeric: "tabular-nums", flexShrink: 0, minWidth: 34, textAlign: "right" }}>
                  {done} / {total}
                </span>
              </>
            ) : null}
          </button>
        );
      })}
      {more > 0 ? (
        <span style={{ padding: "2px 8px 4px", fontSize: 12, color: c.muted }}>{t("rooms.task.more", { count: more })}</span>
      ) : null}
    </div>
  );
});

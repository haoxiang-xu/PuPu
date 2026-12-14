import { memo, useContext } from "react";
import { ConfigContext } from "../../CONTAINERs/config/context";
import ArcSpinner from "../../BUILTIN_COMPONENTs/spinner/arc_spinner";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import {
  REGION_RADIUS,
  fillStrong,
  muted as mutedColor,
  statusColor,
  text as textColor,
} from "../agents/pages/recipes_page/detail_panel/panel_style";

/* Live blocks inside a message (#556, BC-010): a progress bar and a task
   checklist that whoever sent the message keeps current by editing it. Not
   tied to rooms: a block is plain data ({ type, ... }), so a normal chat
   message can carry the same blocks later. Corners come from the shared
   tiers only: REGION_RADIUS for the block's surface, a pill for the bar
   and the round check marks. */

const PILL = 999;
export const CHECK_STATES = Object.freeze(["todo", "doing", "done", "failed", "skipped"]);

/* What a renderer may draw, from data it did not validate itself: known
   types with sane numbers and strings; anything else is left out. Main
   already rejects bad blocks; this keeps a stray one from breaking a row. */
export const normalizeBlocks = (blocks) => {
  if (!Array.isArray(blocks)) return [];
  const out = [];
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "progress") {
      const total = Number.isFinite(block.total) && block.total > 0 ? Math.floor(block.total) : null;
      if (total === null || !Number.isFinite(block.done)) continue;
      const done = Math.min(Math.max(0, Math.floor(block.done)), total);
      out.push({ type: "progress", done, total, label: typeof block.label === "string" ? block.label : "" });
      continue;
    }
    if (block.type === "checklist" && Array.isArray(block.items)) {
      const items = block.items
        .filter((item) => item && typeof item.text === "string")
        .map((item) => ({ text: item.text, state: CHECK_STATES.includes(item.state) ? item.state : "todo" }));
      if (!items.length) continue;
      out.push({ type: "checklist", items, title: typeof block.title === "string" ? block.title : "" });
    }
  }
  return out;
};

const usePalette = () => {
  const { onThemeMode } = useContext(ConfigContext) || {};
  const isDark = onThemeMode === "dark_mode";
  return {
    isDark,
    text: textColor(isDark),
    muted: mutedColor(isDark),
    /* A tint, not the panel's white: the block sits on the room or chat
       background, where a white region would vanish in the light. */
    surface: isDark ? "rgba(255,255,255,0.055)" : "rgba(0,0,0,0.035)",
    track: fillStrong(isDark),
    accent: statusColor("busy", isDark),
    good: statusColor("good", isDark),
    bad: statusColor("bad", isDark),
  };
};

const Count = ({ children, c }) => (
  <span style={{ fontSize: 12, color: c.muted, fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>{children}</span>
);

/* A bar for work that can be counted: label, "done / total", the bar. Full
   turns it green. */
export const ProgressBar = memo(({ label = "", done, total }) => {
  const c = usePalette();
  const reducedMotion = useReducedMotion();
  const ratio = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  const complete = total > 0 && done >= total;
  return (
    <div data-testid="message-block-progress" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: c.text, overflowWrap: "anywhere" }}>{label}</span>
        <Count c={c}>
          {done} / {total}
        </Count>
      </div>
      <div
        role="progressbar"
        aria-label={label || undefined}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        style={{ height: 6, borderRadius: PILL, background: c.track, overflow: "hidden" }}
      >
        <div
          data-testid="message-block-progress-fill"
          style={{
            width: `${ratio * 100}%`,
            height: "100%",
            borderRadius: PILL,
            background: complete ? c.good : c.accent,
            transition: reducedMotion ? "none" : "width 320ms cubic-bezier(0.2, 0, 0, 1), background-color 200ms ease",
          }}
        />
      </div>
    </div>
  );
});

/* One state's mark, 16px: an empty ring to do, a spinner while doing, a
   filled check when done, a cross when it failed, a dash when skipped. */
const CheckMark = ({ state, c }) => {
  const box = { width: 16, height: 16, flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center" };
  if (state === "doing") {
    return (
      <span style={box}>
        <ArcSpinner size={13} stroke_width={2} color={c.accent} />
      </span>
    );
  }
  if (state === "todo") {
    return (
      <span style={box}>
        <span style={{ width: 12, height: 12, borderRadius: PILL, boxShadow: `inset 0 0 0 1.5px ${c.muted}`, opacity: 0.7 }} />
      </span>
    );
  }
  const tone = state === "done" ? c.good : state === "failed" ? c.bad : c.muted;
  const path =
    state === "done" ? "M3.5 6.2 5.3 8 8.6 4.2" : state === "failed" ? "M4 4l4 4M8 4 4 8" : "M3.6 6h4.8";
  return (
    <span style={box}>
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" style={{ display: "block", borderRadius: PILL, background: tone, opacity: state === "skipped" ? 0.55 : 1 }}>
        <path d={path} fill="none" stroke="#ffffff" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
};

/* A task list: an optional title with "done / all", then one row per task.
   What is being done now reads strongest; what is done or skipped steps
   back. */
export const TaskChecklist = memo(({ title = "", items = [] }) => {
  const c = usePalette();
  const { t } = useTranslation();
  const finished = items.filter((item) => item.state === "done").length;
  const counted = items.filter((item) => item.state !== "skipped").length;
  return (
    <div data-testid="message-block-checklist" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {title ? (
        <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 500, color: c.text, overflowWrap: "anywhere" }}>{title}</span>
          <Count c={c}>
            {finished} / {counted}
          </Count>
        </div>
      ) : null}
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 5 }}>
        {items.map((item, i) => (
          <li
            key={i}
            data-testid="message-block-check"
            data-state={item.state}
            style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 13, lineHeight: "18px" }}
          >
            <span style={{ paddingTop: 1 }}>
              <CheckMark state={item.state} c={c} />
            </span>
            <span
              style={{
                flex: 1,
                minWidth: 0,
                overflowWrap: "anywhere",
                color: item.state === "done" || item.state === "skipped" ? c.muted : item.state === "failed" ? c.bad : c.text,
                fontWeight: item.state === "doing" ? 500 : 400,
                textDecoration: item.state === "skipped" ? "line-through" : "none",
              }}
            >
              {item.text}
              <span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" }}>
                {` (${t(`message_blocks.state.${item.state}`)})`}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
});

/* A message's blocks, each on its own soft surface, under the message's
   text. Unknown or malformed blocks are skipped. */
const MessageBlocks = ({ blocks, style }) => {
  const c = usePalette();
  const shown = normalizeBlocks(blocks);
  if (!shown.length) return null;
  return (
    <div data-testid="message-blocks" style={{ display: "flex", flexDirection: "column", gap: 6, width: 420, maxWidth: "100%", ...style }}>
      {shown.map((block, i) => (
        <div key={i} style={{ background: c.surface, borderRadius: REGION_RADIUS, padding: "10px 12px" }}>
          {block.type === "progress" ? (
            <ProgressBar label={block.label} done={block.done} total={block.total} />
          ) : (
            <TaskChecklist title={block.title} items={block.items} />
          )}
        </div>
      ))}
    </div>
  );
};

export default memo(MessageBlocks);

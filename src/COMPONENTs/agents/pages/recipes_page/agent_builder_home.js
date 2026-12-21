import { useContext, useState } from "react";
import { ConfigContext } from "../../../../CONTAINERs/config/context";
import { useTranslation } from "../../../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { TOP_BAR_HEIGHT } from "../../../../BUILTIN_COMPONENTs/electron/title_bar";
import { SIDE_MENU_WIDTH, sideMenuWidthCss } from "../../../../SERVICEs/side_menu_width";
import { UISVGs } from "../../../../BUILTIN_COMPONENTs/icon/icon_manifest";
import { avatar_glyph_color } from "../../agent_avatar";
import { render_agent_icon } from "../../agent_icons";
import { resolve_presentation } from "../../../../SERVICEs/agent_resource_icons";
import AppIcon from "../../../app-icon/app_icon";
import StorePill from "../../../toolkit/components/store_pill";
import { storeHairline, storeSecondary } from "../../../toolkit/components/store_detail_header";
import {
  STORE_PAGE_MAX_WIDTH,
  StoreAppGrid,
  StoreLargeTitle,
  StoreShelfHeader,
} from "../../../toolkit/components/store_layout";
import { DETAIL_RADIUS } from "./canvas_chrome";

/* The Agent Builder's home page (#484), in the store's Apple language: a
   large title, the two ways to make something as the one big thing on the
   page, then the library as App Store rows, Agents then Workflows. The list
   in the side menu stays the library's working view (folders, rename,
   archive); here a row only opens.

   Every mark here is a flat app icon (AppIcon's squircle), as the project
   owner chose: an Agent's own icon on its colour, a Workflow's on one
   colour shared by all of them. */
const WORKFLOW_TILE = "#ff9500";

const glyph = (Glyph) => () => (
  <g style={{ color: "#fff" }} fill="#fff">
    <Glyph />
  </g>
);
/* An Agent's presentation as an app icon: its chosen glyph in the colour
   that reads on its tile. */
export const agentAppIcon = (presentation) => {
  const { icon, color } = resolve_presentation(presentation);
  const ink = avatar_glyph_color(color);
  return {
    fill: color,
    mark: () => <g style={{ color: ink }}>{render_agent_icon(icon, 24)}</g>,
  };
};
const NEW_AGENT_APP = agentAppIcon(null);
export const WORKFLOW_APP = { fill: WORKFLOW_TILE, mark: glyph(UISVGs.workflow) };

const useHomeShell = () => {
  const {
    onThemeMode,
    onFragment,
    sideMenuWidth = SIDE_MENU_WIDTH.DEFAULT,
    sideMenuResizing = false,
    theme,
  } = useContext(ConfigContext) || {};
  return {
    isDark: onThemeMode === "dark_mode",
    left: onFragment === "side_menu" ? sideMenuWidthCss(sideMenuWidth) : 0,
    resizing: sideMenuResizing,
    fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
  };
};

/* One of the two ways in: a flat card with the kind's app icon large, what
   it is in a line, and a Create capsule. The whole card creates. */
const CreateCard = ({ testId, app, title, body, actionLabel, isDark, onClick }) => {
  const [hover, setHover] = useState(false);
  const base = isDark ? "rgba(255,255,255,0.055)" : "#ffffff";
  const hovered = isDark ? "rgba(255,255,255,0.085)" : "rgba(255,255,255,0.7)";
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={testId}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") onClick?.();
      }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
        padding: "26px 26px 24px",
        borderRadius: DETAIL_RADIUS,
        background: hover ? hovered : base,
        boxShadow: `inset 0 0 0 1px ${storeHairline(isDark)}`,
        cursor: "pointer",
        transition: "background 0.15s ease",
        minWidth: 0,
      }}
    >
      <AppIcon app={app} size={64} isDark={isDark} cutout={false} markScale={0.5} />
      <div style={{ fontSize: 20, fontWeight: 700, letterSpacing: -0.3, marginTop: 18 }}>{title}</div>
      <div
        style={{
          fontSize: 14,
          lineHeight: 1.45,
          color: storeSecondary(isDark),
          marginTop: 4,
          marginBottom: 18,
        }}
      >
        {body}
      </div>
      <StorePill label={actionLabel} isDark={isDark} onClick={onClick} />
    </div>
  );
};

/* One library row, the store's App Store row with the item's own mark. */
const LibraryRow = ({ item, last, isDark, onOpen }) => {
  const workflow = item.kind === "workflow";
  /* Only what the item says about itself: under an "Agents" shelf, "Agent"
     says nothing. */
  const subtitle = typeof item.description === "string" ? item.description.trim() : "";
  return (
    <div
      data-testid={`agent-builder-home-card-${item.id}`}
      role="button"
      onClick={() => onOpen?.(item.id)}
      style={{ display: "flex", alignItems: "center", gap: 14, minWidth: 0, cursor: "pointer" }}
    >
      <div style={{ padding: "10px 0", flexShrink: 0, lineHeight: 0 }}>
        <AppIcon
          app={workflow ? WORKFLOW_APP : agentAppIcon(item.presentation || null)}
          size={48}
          isDark={isDark}
          cutout={false}
          markScale={0.5}
        />
      </div>
      <div
        style={{
          flex: 1,
          minWidth: 0,
          alignSelf: "stretch",
          display: "flex",
          alignItems: "center",
          gap: 12,
          borderBottom: last ? "none" : `1px solid ${storeHairline(isDark)}`,
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontSize: 14.5,
              fontWeight: 600,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {item.name}
          </div>
          {subtitle && (
            <div
              style={{
                fontSize: 13,
                color: storeSecondary(isDark),
                marginTop: 2,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {subtitle}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

const Shelf = ({ testId, title, items, isDark, onOpen }) =>
  items.length === 0 ? null : (
    <div data-testid={testId}>
      <StoreShelfHeader title={title} isDark={isDark} />
      <StoreAppGrid
        items={items}
        renderRow={(item, { last }) => (
          <LibraryRow key={item.id} item={item} last={last} isDark={isDark} onOpen={onOpen} />
        )}
      />
    </div>
  );

export default function AgentBuilderHome({ items = [], canCreate = true, onOpen, onCreate }) {
  const shell = useHomeShell();
  const { isDark } = shell;
  const { t } = useTranslation();
  const live = (Array.isArray(items) ? items : []).filter(
    (item) => item && typeof item.id === "string" && !item.archived,
  );
  const agents = live.filter((item) => item.kind !== "workflow");
  const workflows = live.filter((item) => item.kind === "workflow");

  return (
    <div
      data-testid="agent-builder-home"
      className="scrollable"
      style={{
        position: "absolute",
        /* Starts under the title bar: a no-drag region anywhere over the
           title bar wins over its drag region in Electron, whatever the
           z-order, so covering it would stop the window from being moved. */
        top: TOP_BAR_HEIGHT,
        bottom: 0,
        right: 0,
        left: shell.left,
        overflowY: "auto",
        /* The home is a page, not the canvas: no dot grid behind it. */
        background: "var(--pupu-background)",
        color: "var(--pupu-text)",
        WebkitAppRegion: "no-drag",
        transition: shell.resizing ? "none" : "left 0.3s ease",
      }}
    >
      <div
        style={{
          maxWidth: STORE_PAGE_MAX_WIDTH,
          margin: "0 auto",
          padding: "40px 44px 56px",
          boxSizing: "border-box",
          fontFamily: shell.fontFamily,
        }}
      >
        <StoreLargeTitle isDark={isDark} subtitle={t("agents.home.subtitle")}>
          {t("side_menu.agents")}
        </StoreLargeTitle>
        {canCreate && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 20 }}>
            <CreateCard
              testId="agent-builder-home-new-agent"
              app={NEW_AGENT_APP}
              isDark={isDark}
              title={t("agents.explorer.new_agent")}
              body={t("agents.home.new_agent_body")}
              actionLabel={t("agents.home.create")}
              onClick={() => onCreate?.("agent")}
            />
            <CreateCard
              testId="agent-builder-home-new-workflow"
              app={WORKFLOW_APP}
              isDark={isDark}
              title={t("agents.explorer.new_workflow")}
              body={t("agents.home.new_workflow_body")}
              actionLabel={t("agents.home.create")}
              onClick={() => onCreate?.("workflow")}
            />
          </div>
        )}
        <Shelf
          testId="agent-builder-home-agents"
          title={t("agents.explorer.agents")}
          items={agents}
          isDark={isDark}
          onOpen={onOpen}
        />
        <Shelf
          testId="agent-builder-home-workflows"
          title={t("agents.home.workflows")}
          items={workflows}
          isDark={isDark}
          onOpen={onOpen}
        />
      </div>
    </div>
  );
}

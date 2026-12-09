import { useContext, useState } from "react";
import { ConfigContext } from "../../../../CONTAINERs/config/context";
import Icon from "../../../../BUILTIN_COMPONENTs/icon/icon";
import { useTranslation } from "../../../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { TOP_BAR_HEIGHT } from "../../../../BUILTIN_COMPONENTs/electron/title_bar";
import { SIDE_MENU_WIDTH, sideMenuWidthCss } from "../../../../SERVICEs/side_menu_width";
import AgentAvatar from "../../agent_avatar";
import { REGION_RADIUS } from "./detail_panel/panel_style";
import { CHROME_CARD_RADIUS } from "./canvas_chrome";
import { NODE_ICON_RADIUS } from "./nodes/node_metrics";

/* The Agent Builder's home page (#484): what the builder shows with no Agent
   or Workflow open, and where its breadcrumb crumb leads. A title, the two
   ways to make something, and the library as cards, Agents then Workflows.
   The list in the side menu stays the library's working view (folders,
   rename, archive); here a card only opens. */

const usePalette = () => {
  const {
    onThemeMode,
    onFragment,
    sideMenuWidth = SIDE_MENU_WIDTH.DEFAULT,
    sideMenuResizing = false,
  } = useContext(ConfigContext) || {};
  const isDark = onThemeMode === "dark_mode";
  return {
    isDark,
    left: onFragment === "side_menu" ? sideMenuWidthCss(sideMenuWidth) : 0,
    resizing: sideMenuResizing,
    muted: isDark ? "rgba(255,255,255,0.5)" : "rgba(0,0,0,0.5)",
    faint: isDark ? "rgba(255,255,255,0.32)" : "rgba(0,0,0,0.35)",
    card: isDark ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.025)",
    cardHover: isDark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.05)",
    tileInk: isDark ? "#151517" : "#ffffff",
    border: "1px solid var(--pupu-border-subtle)",
  };
};

const WorkflowMark = ({ size }) => (
  <div
    style={{
      width: size,
      height: size,
      borderRadius: NODE_ICON_RADIUS,
      background: "rgba(120,120,128,0.16)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
    }}
  >
    <Icon src="workflow" style={{ width: size * 0.55, height: size * 0.55 }} />
  </div>
);

const Pressable = ({ testId, c, radius, style, onClick, ariaLabel, children }) => {
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={ariaLabel}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        display: "flex",
        textAlign: "left",
        font: "inherit",
        color: "inherit",
        borderRadius: radius,
        border: c.border,
        background: hover ? c.cardHover : c.card,
        cursor: "pointer",
        minWidth: 0,
        transition: "background 0.12s ease",
        ...style,
      }}
    >
      {children}
    </button>
  );
};

const ResourceCard = ({ item, c, t, onOpen }) => {
  const workflow = item.kind === "workflow";
  return (
    <Pressable
      testId={`agent-builder-home-card-${item.id}`}
      c={c}
      radius={REGION_RADIUS}
      onClick={() => onOpen?.(item.id)}
      style={{ alignItems: "center", gap: 12, padding: "12px 14px" }}
    >
      {workflow ? (
        <WorkflowMark size={32} />
      ) : (
        <AgentAvatar presentation={item.presentation || null} size={32} radius={NODE_ICON_RADIUS} />
      )}
      <span style={{ minWidth: 0, display: "block" }}>
        <span
          style={{
            display: "block",
            fontSize: 14,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {item.name}
        </span>
        <span style={{ display: "block", fontSize: 11.5, color: c.muted }}>
          {workflow ? t("agents.home.kind_workflow") : t("agents.home.kind_agent")}
        </span>
      </span>
    </Pressable>
  );
};

const CreateTile = ({ testId, icon, title, body, c, onClick }) => (
  <Pressable
    testId={testId}
    c={c}
    radius={CHROME_CARD_RADIUS}
    onClick={onClick}
    style={{ flex: 1, alignItems: "flex-start", gap: 12, padding: 16 }}
  >
    <span
      style={{
        width: 32,
        height: 32,
        borderRadius: NODE_ICON_RADIUS,
        background: "var(--pupu-text)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <Icon src={icon} style={{ width: 16, height: 16 }} color={c.tileInk} />
    </span>
    <span style={{ display: "block" }}>
      <span style={{ display: "block", fontSize: 14, marginBottom: 3 }}>{title}</span>
      <span style={{ display: "block", fontSize: 12, color: c.muted, lineHeight: 1.45 }}>{body}</span>
    </span>
  </Pressable>
);

const Section = ({ testId, title, items, c, t, onOpen }) =>
  items.length === 0 ? null : (
    <div data-testid={testId} style={{ marginTop: 28 }}>
      <div
        style={{
          fontSize: 11,
          textTransform: "uppercase",
          letterSpacing: "1.5px",
          color: c.faint,
          marginBottom: 10,
          userSelect: "none",
        }}
      >
        {title} · {items.length}
      </div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
          gap: 10,
        }}
      >
        {items.map((item) => (
          <ResourceCard key={item.id} item={item} c={c} t={t} onOpen={onOpen} />
        ))}
      </div>
    </div>
  );

export default function AgentBuilderHome({ items = [], canCreate = true, onOpen, onCreate }) {
  const c = usePalette();
  const { t } = useTranslation();
  const live = (Array.isArray(items) ? items : []).filter(
    (item) => item && typeof item.id === "string" && !item.archived,
  );
  const agents = live.filter((item) => item.kind !== "workflow");
  const workflows = live.filter((item) => item.kind === "workflow");

  return (
    <div
      data-testid="agent-builder-home"
      style={{
        position: "absolute",
        /* Starts under the title bar: a no-drag region anywhere over the
           title bar wins over its drag region in Electron, whatever the
           z-order, so covering it would stop the window from being moved. */
        top: TOP_BAR_HEIGHT,
        bottom: 0,
        right: 0,
        left: c.left,
        overflow: "auto",
        color: "var(--pupu-text)",
        WebkitAppRegion: "no-drag",
        transition: c.resizing ? "none" : "left 0.3s ease",
      }}
    >
      <div style={{ maxWidth: 760, margin: "0 auto", padding: "40px 40px 40px" }}>
        <div
          style={{
            fontSize: 24,
            fontFamily: "var(--pupu-title-font-family)",
            marginBottom: 6,
            userSelect: "none",
          }}
        >
          {t("side_menu.agents")}
        </div>
        <div style={{ fontSize: 13, color: c.muted, marginBottom: 22 }}>{t("agents.home.subtitle")}</div>
        {canCreate && (
          <div style={{ display: "flex", gap: 10 }}>
            <CreateTile
              testId="agent-builder-home-new-agent"
              c={c}
              icon="bot"
              title={t("agents.explorer.new_agent")}
              body={t("agents.home.new_agent_body")}
              onClick={() => onCreate?.("agent")}
            />
            <CreateTile
              testId="agent-builder-home-new-workflow"
              c={c}
              icon="workflow"
              title={t("agents.explorer.new_workflow")}
              body={t("agents.home.new_workflow_body")}
              onClick={() => onCreate?.("workflow")}
            />
          </div>
        )}
        <Section
          testId="agent-builder-home-agents"
          title={t("agents.explorer.agents")}
          items={agents}
          c={c}
          t={t}
          onOpen={onOpen}
        />
        <Section
          testId="agent-builder-home-workflows"
          title={t("agents.home.workflows")}
          items={workflows}
          c={c}
          t={t}
          onOpen={onOpen}
        />
      </div>
    </div>
  );
}

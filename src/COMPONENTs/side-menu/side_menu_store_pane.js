import { useContext } from "react";
import Button from "../../BUILTIN_COMPONENTs/input/button";
import { ConfigContext } from "../../CONTAINERs/config/context";
import { SIDE_MENU_ROW_RADIUS, sideMenuNavButtonStyle, sideMenuSectionTitleStyle } from "./side_menu_metrics";
import {
  categoryPageId,
  goToStorePage,
  parseStorePage,
  requestStoreDetailClose,
  useStoreNavigation,
} from "../../SERVICEs/store_navigation";
import { STORE_CATEGORIES, getStoreCategory } from "../toolkit/store_categories";
import { requestStoreAction, useInstalledPluginCount } from "../toolkit/store_actions";
import { loadStoreCuration } from "../../SERVICEs/plugin_presentation";

/* The Plugins store's pane of the side menu (#207, #484): the store's own
   sections, the way a macOS App Store sidebar lists them. Discover and
   Installed, the categories, then the two ways to add your own. The pages
   themselves show in the main area. */

const rowFill = (isDark) => isDark
  ? "rgba(120,120,128,0.32)"
  : "var(--pupu-sidebar-selection, rgba(120,120,128,0.16))";

function StoreNavRow({ icon, label, active, onClick, badge, testId, isDark }) {
  const lightSelection = active && !isDark;
  const ink = "var(--pupu-sidebar-selection-text, var(--pupu-text))";
  return (
    <div style={{ position: "relative", flexShrink: 0 }} data-testid={testId} data-active={active ? "true" : undefined}>
      <Button
        prefix_icon={icon}
        label={label}
        onClick={onClick}
        dom_props={active ? { "aria-current": "page" } : undefined}
        style={{
          ...sideMenuNavButtonStyle,
          borderRadius: SIDE_MENU_ROW_RADIUS,
          ...(active ? { root: { backgroundColor: rowFill(isDark) } } : {}),
          ...(lightSelection ? { color: ink, content: { icon: { color: ink } } } : {}),
        }}
      />
      {badge ? (
        <span
          style={{
            position: "absolute",
            right: 10,
            top: "50%",
            transform: "translateY(-50%)",
            fontSize: 12.5,
            color: lightSelection
              ? "var(--pupu-sidebar-selection-text, var(--pupu-text-muted))"
              : "var(--pupu-text-muted)",
            fontVariantNumeric: "tabular-nums",
            pointerEvents: "none",
          }}
        >
          {badge}
        </span>
      ) : null}
    </div>
  );
}

export default function SideMenuStorePane({ theme, isDark, t }) {
  const nav = useStoreNavigation();
  const { appMode } = useContext(ConfigContext) || {};
  const installedCount = useInstalledPluginCount(appMode === "store");
  const page = parseStorePage(nav.page);
  const searching = appMode === "store" && Boolean(nav.query.trim());
  const isActive = (kind, id = null) => !searching && page.kind === kind && page.id === id;
  const section = (label) => (
    <div style={{ padding: "14px 0 4px 9px", flexShrink: 0, ...sideMenuSectionTitleStyle(theme) }}>{label}</div>
  );
  return (
    <div data-testid="side-menu-store-pane" style={{ display: "flex", flexDirection: "column", minHeight: "100%", WebkitAppRegion: "no-drag" }}>
      <StoreNavRow
        icon="discover"
        label={t("toolkit.nav_discover")}
        active={isActive("discover")}
        onClick={() => goToStorePage("discover")}
        testId="store-nav-discover"
        isDark={isDark}
      />
      <StoreNavRow
        icon="download"
        label={t("toolkit.nav_installed")}
        badge={installedCount || null}
        active={isActive("installed")}
        onClick={() => goToStorePage("installed")}
        testId="store-nav-installed"
        isDark={isDark}
      />
      {section(t("toolkit.store_categories"))}
      {STORE_CATEGORIES.map((category) => (
        <StoreNavRow
          key={category.id}
          icon={category.icon}
          label={t(category.labelKey)}
          active={isActive("category", category.id)}
          onClick={() => goToStorePage(categoryPageId(category.id))}
          testId={`store-nav-${category.id}`}
          isDark={isDark}
        />
      ))}
      {section(t("toolkit.store_add_your_own"))}
      <StoreNavRow
        icon="server"
        label={t("toolkit.store_custom_mcp_server")}
        onClick={() => requestStoreAction("custom_mcp")}
        testId="store-nav-custom-mcp"
        isDark={isDark}
      />
      <StoreNavRow
        icon="import_tray"
        label={t("toolkit.import_skills_title")}
        onClick={() => requestStoreAction("import_skills")}
        testId="store-nav-import-skills"
        isDark={isDark}
      />
    </div>
  );
}

/* The breadcrumb after Home: Plugins, the page, and the plugin open on it.
   Each crumb but the last goes back to where it names. */
export const storeBreadcrumbCrumbs = ({ nav, t }) => {
  const page = parseStorePage(nav.page);
  const searching = Boolean(nav.query.trim());
  const crumbs = [
    {
      key: "store",
      icon: "tool",
      label: t("side_menu.tools"),
      onClick: page.kind !== "discover" || nav.detail || searching ? () => goToStorePage("discover") : undefined,
    },
  ];
  let pageCrumb = null;
  if (searching) {
    pageCrumb = { key: "search", icon: "search", label: t("toolkit.store_results") };
  } else if (page.kind === "installed") {
    pageCrumb = { key: "installed", icon: "download", label: t("toolkit.nav_installed") };
  } else if (page.kind === "category") {
    const category = getStoreCategory(page.id);
    if (category) pageCrumb = { key: `category-${category.id}`, icon: category.icon, label: t(category.labelKey) };
  } else if (page.kind === "collection") {
    pageCrumb = { key: `collection-${page.id}`, icon: "list_settings", label: (loadStoreCuration().collections || []).find((c) => c.id === page.id)?.title || t("toolkit.section_collections") };
  }
  if (pageCrumb) {
    crumbs.push({
      ...pageCrumb,
      showLabel: !nav.detail,
      onClick: nav.detail ? () => requestStoreDetailClose() : undefined,
    });
  }
  if (nav.detail) {
    crumbs.push({ key: "detail", icon: nav.detail.icon || "tool", label: nav.detail.label, showLabel: true });
  }
  return crumbs;
};

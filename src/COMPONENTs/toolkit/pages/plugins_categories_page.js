import { useCallback, useEffect, useMemo, useState } from "react";
import Button from "../../../BUILTIN_COMPONENTs/input/button";
import ArcSpinner from "../../../BUILTIN_COMPONENTs/spinner/arc_spinner";
import { useTranslation } from "../../../BUILTIN_COMPONENTs/mini_react/use_translation";
import api from "../../../SERVICEs/api";
import {
  listMcpStoreEntries,
  searchMcpStoreEntries,
  resolveMcpIcon,
  withMcpStoreIcon,
} from "../../../SERVICEs/mcp_toolkit_store";
import { loadStoreCuration, toPluginPresentation } from "../../../SERVICEs/plugin_presentation";
import {
  subscribeToolkitCatalogRefresh,
  emitToolkitCatalogRefresh,
} from "../../../SERVICEs/toolkit_catalog_refresh";
import { toast } from "../../../SERVICEs/toast";
import { isBaseToolkitId } from "../utils/plugin_actions";
import {
  listStoreSkillPacks,
  installStoreSkillPack,
} from "../utils/skill_pack_store_install";
import useAsyncAction from "../../../BUILTIN_COMPONENTs/mini_react/use_async_action";
import PlaceholderBlock from "../components/placeholder_block";
import PluginInstallPill from "../components/plugin_install_pill";
import { isFirstPartyStoreItem } from "../components/store_app_icon";
import StorePill from "../components/store_pill";
import { storeSecondary, storeTertiary } from "../components/store_detail_header";
import { StoreAppGrid, StoreAppRow, StoreCommandChip, StoreLargeTitle, StorePage } from "../components/store_layout";
import { SKILLS_CATEGORY_ID, getStoreCategory, storeCategoryForRegistry } from "../store_categories";
import { CONTROL_RADIUS } from "../../agents/pages/recipes_page/detail_panel/panel_style";


/* The r1.2 error-code enum from the S6a download channel — each code has its
   own i18n key; anything outside the enum (facade timeouts, scan failures)
   falls back to the generic line. */
const SKILL_PACK_ERROR_CODES = new Set([
  "invalid_payload",
  "network",
  "timeout",
  "not_found",
  "too_large",
  "malformed",
  "integrity",
  "fs",
]);

/* PluginsCategoriesPage — a page of the store listing plugins (#207, #484):
   one store category (by what a plugin is for), one curated collection, or
   the side menu search's results across the whole store. Rows are the App
   Store's, two columns of icon, name, one line and Get/Open.

   The list is the UNION of (1) the MCP store registry (static registry +
   any external-registry merge the shell loaded + the metadata overlay) and
   (2) the installed/builtin catalog (listToolModalCatalog, same visibility
   filter as the Installed page), deduped down to the registry entry when a
   toolkitId is in both, plus the curated skill packs not yet installed.
   A registry entry's category places it; a catalog-only plugin has none,
   so it shows under Skills when it ships a command and otherwise only on
   Installed and in search. */
const PluginsCategoriesPage = ({
  isDark,
  onOpenDetail,
  installedIds,
  onInstall,
  onOAuthConnect,
  onCancelOAuth,
  installingIds,
  installError,
  metadataRefreshing = false,
  metadataError = null,
  onRefreshMetadata,
  categoryId = null,
  collectionId = null,
  search = "",
}) => {
  const { t, locale } = useTranslation();
  const category = categoryId ? getStoreCategory(categoryId) : null;
  const isSkills = categoryId === SKILLS_CATEGORY_ID;
  const collection = useMemo(
    () => (collectionId ? (loadStoreCuration().collections || []).find((c) => c.id === collectionId) || null : null),
    [collectionId],
  );
  const collectionIds = useMemo(() => new Set(collection?.pluginIds || []), [collection]);
  const isSearch = !category && !collection;
  const inScope = (toolkitId, registryCategory, hasCommands) => {
    if (collection) return collectionIds.has(toolkitId);
    if (isSkills) return hasCommands;
    if (category) return storeCategoryForRegistry(registryCategory) === category.id;
    return true;
  };
  const registryEntries = listMcpStoreEntries();
  const filteredRegistryEntries = useMemo(
    () => searchMcpStoreEntries(registryEntries, search),
    [registryEntries, search],
  );
  const registryItems = useMemo(
    () =>
      filteredRegistryEntries
        .filter((entry) => entry?.status !== "needs_review")
        .map((entry) => ({
          kind: "registry",
          key: entry.id,
          entry,
          presentation: toPluginPresentation(entry),
        }))
        .filter((item) =>
          inScope(item.entry.toolkitId, item.entry.category, item.presentation.commands.length > 0),
        ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filteredRegistryEntries, categoryId, collectionIds],
  );

  /* ── Catalog half of the union — same load pattern as
       plugins_installed_page.js (listToolModalCatalog, visibility filter,
       withMcpStoreIcon), deduped against ALL registry toolkitIds (not just
       the ones the current search happens to show) so a registry entry
       hidden by the search never re-appears as a duplicate catalog row. ── */
  const [catalogToolkits, setCatalogToolkits] = useState([]);
  const { run: loadCatalog } = useAsyncAction(
    useCallback(async () => {
      const payload = await api.unchain.listToolModalCatalog();
      const list = Array.isArray(payload?.toolkits) ? payload.toolkits : [];
      const visible = list.filter(
        (tk) =>
          tk.source !== "plugin" &&
          !tk.hidden &&
          !isBaseToolkitId(tk.toolkitId),
      );
      return visible.map((tk) => withMcpStoreIcon(tk));
    }, []),
    { label: "plugins_category_catalog_load", pendingDelayMs: 0, onError: () => {} },
  );

  useEffect(() => {
    loadCatalog().then((result) => {
      if (result !== undefined) setCatalogToolkits(result);
    });
  }, [loadCatalog]);

  useEffect(
    () =>
      subscribeToolkitCatalogRefresh(() => {
        loadCatalog().then((result) => {
          if (result !== undefined) setCatalogToolkits(result);
        });
      }),
    [loadCatalog],
  );

  const registryToolkitIds = useMemo(
    () => new Set(registryEntries.map((entry) => entry.toolkitId)),
    [registryEntries],
  );
  const catalogOnly = useMemo(
    () => catalogToolkits.filter((tk) => !registryToolkitIds.has(tk.toolkitId)),
    [catalogToolkits, registryToolkitIds],
  );

  /* Text search on the catalog half mirrors plugins_installed_page.js's own
     search (name/description/tool+skill names). No category gating any
     more — the theme pill row (the only thing that ever hid catalog-only
     rows, since they carry no `category`) is retired. */
  const catalogSearchFiltered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return catalogOnly;
    return catalogOnly.filter((tk) => {
      const name = (tk.toolkitName || tk.toolkitId || "").toLowerCase();
      const desc = (tk.toolkitDescription || "").toLowerCase();
      const names = (tk.tools || [])
        .map((tool) => (tool.title || tool.name || "").toLowerCase())
        .concat((tk.skills || []).map((skill) => (skill.title || skill.name || "").toLowerCase()))
        .join(" ");
      return name.includes(q) || desc.includes(q) || names.includes(q);
    });
  }, [catalogOnly, search]);

  const catalogItems = useMemo(
    () =>
      catalogSearchFiltered
        .map((tk) => ({
          kind: "catalog",
          key: tk.toolkitId,
          toolkit: tk,
          presentation: toPluginPresentation(tk),
        }))
        .filter((item) =>
          collection
            ? collectionIds.has(item.toolkit.toolkitId)
            : isSkills
              ? item.presentation.commands.length > 0
              : isSearch,
        ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalogSearchFiltered, categoryId, collectionIds],
  );

  /* ── Store skill packs (S6b) — curated one-click installable packs from
       the curation JSON's `skillPacks` section. A pack that's already in the
       catalog (installed) drops its store row entirely: the catalog half
       already renders it with the quiet OPEN pill, so keeping both would be
       a duplicate — same dedupe philosophy as registry-vs-catalog above.
       Packs surface on the All and Skills segments only (a pack is a bundle
       of /commands; it is neither an MCP server nor a builtin toolkit). ── */
  const [installingPackIds, setInstallingPackIds] = useState(() => new Set());
  const [packError, setPackError] = useState(null);
  const zhLocale = String(locale || "").toLowerCase().startsWith("zh");

  const installedCatalogIds = useMemo(
    () => new Set(catalogToolkits.map((tk) => tk.toolkitId)),
    [catalogToolkits],
  );

  const packItems = useMemo(() => {
    if (collection ? ![...collectionIds].some((id) => id.startsWith("skillpack.")) : !isSkills && !isSearch) return [];
    const q = search.trim().toLowerCase();
    return listStoreSkillPacks()
      .filter((pack) => !installedCatalogIds.has(pack.id))
      .filter((pack) => !collection || collectionIds.has(pack.id))
      .map((pack) => ({
        pack,
        title: zhLocale && pack.titleZh ? pack.titleZh : pack.title,
        blurb: zhLocale && pack.blurbZh ? pack.blurbZh : pack.blurb,
      }))
      .filter(
        (item) =>
          !q ||
          [item.title, item.blurb, item.pack.title, item.pack.blurb]
            .join(" ")
            .toLowerCase()
            .includes(q),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoryId, collectionIds, search, installedCatalogIds, zhLocale]);

  const handleInstallPack = async (pack) => {
    if (installingPackIds.has(pack.id)) return;
    setPackError(null);
    setInstallingPackIds((previous) => new Set(previous).add(pack.id));
    try {
      const installed = await installStoreSkillPack(pack);
      emitToolkitCatalogRefresh({ source: "skill_pack_store_install" });
      toast.success(
        t("toolkit.import_skills_success", {
          count: installed.skills.length,
          name: installed.toolkitName,
        }),
      );
    } catch (error) {
      const code = SKILL_PACK_ERROR_CODES.has(error?.code) ? error.code : "generic";
      setPackError(code);
    } finally {
      setInstallingPackIds((previous) => {
        const next = new Set(previous);
        next.delete(pack.id);
        return next;
      });
    }
  };

  const rows = [...registryItems, ...catalogItems];
  const warningColor = isDark ? "#fdba74" : "#c2410c";

  const title = collection
    ? collection.title
    : category
      ? t(category.labelKey)
      : t("toolkit.store_results_for", { query: search.trim() });
  const subtitle = collection
    ? collection.blurb
    : category
      ? t(`${category.labelKey}_blurb`)
      : "";

  const refreshAction = !isSkills && !collection ? (
    metadataRefreshing ? (
      <span title={t("toolkit.store_refreshing_metadata")} style={{ display: "inline-flex", padding: 6 }}>
        <ArcSpinner size={14} stroke_width={2} color={isDark ? "rgba(255,255,255,0.62)" : "rgba(0,0,0,0.58)"} />
      </span>
    ) : (
      <Button
        prefix_icon="update"
        ariaLabel={t("toolkit.store_refresh_metadata")}
        title={t("toolkit.store_refresh_metadata")}
        onClick={onRefreshMetadata}
        style={{
          paddingVertical: 6,
          paddingHorizontal: 6,
          borderRadius: CONTROL_RADIUS,
          color: storeSecondary(isDark),
          content: { icon: { width: 16, height: 16 } },
        }}
      />
    )
  ) : null;

  const items = [
    ...packItems.map((item) => ({ kind: "pack", key: item.pack.id, ...item })),
    ...rows,
  ];

  const renderRow = (item, { last }) => {
    if (item.kind === "pack") {
      const { pack, title: packTitle, blurb } = item;
      const installing = installingPackIds.has(pack.id);
      const firstCommand = String(pack.subset?.[0] || "").split("/").pop();
      return (
        <StoreAppRow
          key={item.key}
          testId={`skillpack-row-${pack.id}`}
          isDark={isDark}
          last={last}
          iconSize={64}
          iconItem={{ packId: pack.id, icon: pack.icon, name: packTitle, accent: pack.gradient?.[0] }}
          name={packTitle}
          accessory={<StoreCommandChip command={firstCommand ? `/${firstCommand}` : null} isDark={isDark} />}
          subtitle={blurb}
          onOpen={() => onOpenDetail?.({ skillPack: pack })}
          action={
            <>
              {installing && (
                <ArcSpinner size={12} stroke_width={2} color={isDark ? "rgba(255,255,255,0.6)" : "rgba(0,0,0,0.55)"} />
              )}
              <StorePill
                label={t("toolkit.pill_get")}
                isDark={isDark}
                disabled={installing}
                onClick={() => handleInstallPack(pack)}
              />
            </>
          }
        />
      );
    }
    const command = item.presentation.commands?.[0]?.name;
    const subtitleText = isSkills
      ? item.presentation.commands?.[0]?.description || item.presentation.tagline
      : item.presentation.tagline;
    if (item.kind === "registry") {
      return (
        <StoreAppRow
          key={item.key}
          testId={`category-row-${item.entry.id}`}
          isDark={isDark}
          last={last}
          iconSize={64}
          iconItem={{ toolkitId: item.entry.toolkitId, icon: resolveMcpIcon(item.entry), name: item.presentation.name }}
          name={item.presentation.name}
          accessory={<StoreCommandChip command={command} isDark={isDark} />}
          subtitle={subtitleText}
          onOpen={() => onOpenDetail?.(item.entry.id)}
          action={
            <PluginInstallPill
              entry={item.entry}
              isDark={isDark}
              installedIds={installedIds}
              installing={installingIds?.has(item.entry.id) || false}
              onInstall={onInstall}
              onOAuthConnect={onOAuthConnect}
              onCancelOAuth={onCancelOAuth}
              onOpenDetail={() => onOpenDetail?.(item.entry.id)}
              t={t}
            />
          }
        />
      );
    }
    const openCatalog = () => onOpenDetail?.({ ...item.presentation, raw: item.toolkit });
    return (
      <StoreAppRow
        key={item.key}
        testId={`category-row-${item.toolkit.toolkitId}`}
        isDark={isDark}
        last={last}
        iconSize={64}
        iconItem={{
          toolkitId: item.toolkit.toolkitId,
          icon: item.toolkit.toolkitIcon,
          name: item.presentation.name,
          firstParty: isFirstPartyStoreItem(item.toolkit),
        }}
        name={item.presentation.name}
        accessory={<StoreCommandChip command={command} isDark={isDark} />}
        subtitle={subtitleText}
        onOpen={openCatalog}
        action={<StorePill label={t("toolkit.pill_open")} isDark={isDark} onClick={openCatalog} />}
      />
    );
  };

  return (
    <StorePage testId="store-list-page">
      <StoreLargeTitle isDark={isDark} subtitle={subtitle} trailing={refreshAction}>
        {title}
      </StoreLargeTitle>
      {metadataError && !isSkills && (
        <div style={{ fontSize: 12.5, color: warningColor, marginBottom: 10 }}>{t("toolkit.store_metadata_error")}</div>
      )}
      {installError && (
        <div style={{ fontSize: 12.5, color: warningColor, marginBottom: 10 }}>
          {installError.message || t("toolkit.store_install_error")}
        </div>
      )}
      {packError && (
        <div style={{ fontSize: 12.5, color: warningColor, marginBottom: 10 }}>{t(`toolkit.skillpack_err_${packError}`)}</div>
      )}
      {items.length > 0 ? (
        <StoreAppGrid testId="store-list-grid" items={items} renderRow={renderRow} />
      ) : (
        <PlaceholderBlock
          icon="search"
          title={isSearch ? t("toolkit.category_empty_search") : t("toolkit.store_category_empty")}
          subtitle={isSearch ? search.trim() : ""}
          isDark={isDark}
        />
      )}
      {!isSkills && rows.some((item) => item.kind === "registry") && (
        <div style={{ fontSize: 11.5, lineHeight: 1.5, color: storeTertiary(isDark), marginTop: 28 }}>
          {t("toolkit.store_trademark_disclaimer")}
        </div>
      )}
    </StorePage>
  );
};
export default PluginsCategoriesPage;

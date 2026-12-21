import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "../../../BUILTIN_COMPONENTs/mini_react/use_translation";
import api from "../../../SERVICEs/api";
import { listMcpStoreEntries, resolveMcpIcon } from "../../../SERVICEs/mcp_toolkit_store";
import { toPluginPresentation, loadStoreCuration } from "../../../SERVICEs/plugin_presentation";
import PluginInstallPill from "../components/plugin_install_pill";
import StoreAppIcon, {
  isFirstPartyStoreItem,
  luminanceOf,
  resolveStoreIconSpec,
} from "../components/store_app_icon";
import { storeSecondary } from "../components/store_detail_header";
import {
  StoreAppGrid,
  StoreAppRow,
  StoreCommandChip,
  StoreLargeTitle,
  StorePage,
  StoreShelfHeader,
} from "../components/store_layout";
import { DETAIL_RADIUS } from "../../agents/pages/recipes_page/canvas_chrome";
import { collectionPageId, setStorePage } from "../../../SERVICEs/store_navigation";

/* Resolves a curated pluginId against the two sources of truth a plugin can
   live in: the connected-runtime catalog (built-in/local plugins — e.g. the
   "plan" skill, always already available so it renders OPEN) and the MCP
   store registry (installable plugins referenced by their registry toolkitId,
   renders GET until installed). Store entries win the lookup on a toolkitId
   collision (there shouldn't be one — store toolkitIds are namespaced
   "mcp.*"), and an id present in neither is skipped silently per the plan's
   curation-tolerance requirement. */
const resolvePluginId = (pluginId, storeById, catalogById) => {
  const storeEntry = storeById.get(pluginId);
  if (storeEntry) return { kind: "store", entry: storeEntry };
  const catalogEntry = catalogById.get(pluginId);
  if (catalogEntry) return { kind: "catalog", entry: catalogEntry };
  return null;
};

const iconFor = (resolved) =>
  resolved.kind === "store" ? resolveMcpIcon(resolved.entry) : resolved.entry.toolkitIcon;

/* PluginsDiscoverPage — the store's front page (#207, #484), in the App
   Store's terms: a large title, the editor's pick as the one big thing,
   Essentials as rows of apps, and Collections that open their own page.
   Data flow is unchanged: `loadStoreCuration()` for curation, the
   connected-runtime catalog and the MCP store registry as the two
   plugin-record sources (see `resolvePluginId` above), missing ids skip
   silently, an empty section is omitted, `opensSetup` gates every install
   pill, and `onOpenDetail` routing is the shell's. */
const PluginsDiscoverPage = ({
  isDark,
  onOpenDetail,
  installedIds,
  onInstall,
  onOAuthConnect,
  onCancelOAuth,
  installingIds,
  installError,
}) => {
  const { t } = useTranslation();

  const curation = useMemo(() => loadStoreCuration(), []);

  const [catalogToolkits, setCatalogToolkits] = useState([]);
  useEffect(() => {
    let cancelled = false;
    api.unchain
      .listToolModalCatalog()
      .then((payload) => {
        if (cancelled) return;
        const list = Array.isArray(payload?.toolkits) ? payload.toolkits : [];
        setCatalogToolkits(list);
      })
      .catch(() => {
        /* ignore — essentials/collections built from the store registry
           alone still render */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const storeEntries = listMcpStoreEntries();

  const storeById = useMemo(() => {
    const map = new Map();
    for (const entry of storeEntries) {
      if (entry?.toolkitId) map.set(entry.toolkitId, entry);
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeEntries]);

  const catalogById = useMemo(() => {
    const map = new Map();
    for (const tk of catalogToolkits) {
      if (tk?.toolkitId) map.set(tk.toolkitId, tk);
    }
    return map;
  }, [catalogToolkits]);

  const resolvePlugin = useCallback(
    (pluginId) => resolvePluginId(pluginId, storeById, catalogById),
    [storeById, catalogById],
  );

  const openDetailFor = useCallback(
    (resolved) => {
      if (resolved.kind === "store") {
        onOpenDetail?.(resolved.entry.id);
      } else {
        onOpenDetail?.({ ...toPluginPresentation(resolved.entry), raw: resolved.entry });
      }
    },
    [onOpenDetail],
  );

  const featured = curation.featured ? resolvePlugin(curation.featured.pluginId) : null;

  /* CEO 2026-07-18j: the hero carries NO pill — the whole card opens the
     detail page, where GET/setup/OAuth live. The per-card install machine
     is gone with it. */
  const essentials = (curation.essentials || [])
    .map((id) => ({ id, resolved: resolvePlugin(id) }))
    .filter((item) => item.resolved);

  const collections = (curation.collections || []).map((col) => ({
    ...col,
    resolved: (col.pluginIds || [])
      .map((id) => resolvePlugin(id))
      .filter(Boolean),
  }));
  const visibleCollections = collections.filter((col) => col.resolved.length > 0);


  const warningColor = isDark ? "#fdba74" : "#c2410c";

  const errorStrip = installError ? (
    <div style={{ fontSize: 12.5, color: warningColor, marginBottom: 12 }}>
      {installError.message || t("toolkit.store_install_error")}
    </div>
  ) : null;

  const iconItemFor = (resolved) => ({
    toolkitId: resolved.entry.toolkitId,
    icon: iconFor(resolved),
    firstParty: isFirstPartyStoreItem(resolved.entry),
    name: toPluginPresentation(resolved.entry).name,
  });

  const installPill = (resolved) => (
    <PluginInstallPill
      entry={resolved.entry}
      isDark={isDark}
      installedIds={installedIds}
      forceInstalled={resolved.kind === "catalog"}
      installing={resolved.kind === "store" ? installingIds?.has(resolved.entry.id) : false}
      onInstall={onInstall}
      onOAuthConnect={onOAuthConnect}
      onCancelOAuth={onCancelOAuth}
      onOpenDetail={() => openDetailFor(resolved)}
      t={t}
    />
  );

  return (
    <StorePage testId="store-discover-page">
      <StoreLargeTitle isDark={isDark}>{t("toolkit.nav_discover")}</StoreLargeTitle>
      {errorStrip}

      {/* The one big thing on the page: the editor's pick, flat, in the
          product's own colour with its icon large; nothing glows. The whole
          card opens the plugin, where Get, setup and sign-in live. */}
      {featured && (
        <FeaturedCard
          testId="discover-featured"
          iconItem={iconItemFor(featured)}
          kicker={curation.featured.kicker}
          title={curation.featured.headline}
          blurb={curation.featured.blurb}
          onOpen={() => openDetailFor(featured)}
          isDark={isDark}
        />
      )}

      {essentials.length > 0 && (
        <>
          <StoreShelfHeader title={t("toolkit.section_essentials")} isDark={isDark} />
          <StoreAppGrid
            testId="essentials-grid"
            items={essentials}
            renderRow={({ id, resolved }, { last }) => {
              const presentation = toPluginPresentation(resolved.entry);
              return (
                <StoreAppRow
                  key={id}
                  testId={`discover-grid-${id}`}
                  isDark={isDark}
                  last={last}
                  iconItem={iconItemFor(resolved)}
                  name={presentation.name}
                  accessory={<StoreCommandChip command={presentation.commands?.[0]?.name} isDark={isDark} />}
                  subtitle={presentation.tagline}
                  onOpen={() => openDetailFor(resolved)}
                  action={installPill(resolved)}
                />
              );
            }}
          />
        </>
      )}

      {visibleCollections.length > 0 && (
        <>
          <StoreShelfHeader title={t("toolkit.section_collections")} isDark={isDark} />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 36, paddingTop: 10 }}>
            {visibleCollections.map((collection) => (
              <CollectionTile
                key={collection.id}
                collection={collection}
                iconItems={collection.resolved.slice(0, 4).map(iconItemFor)}
                countLabel={t("toolkit.store_collection_count", { count: collection.resolved.length })}
                onOpen={() => setStorePage(collectionPageId(collection.id))}
                isDark={isDark}
              />
            ))}
          </div>
        </>
      )}
    </StorePage>
  );
};

/* The editor's pick. Its colour is the product's tile colour, so the large
   icon on it reads as the mark alone. */
const FeaturedCard = ({ testId, iconItem, kicker, title, blurb, onOpen, isDark }) => {
  const { t } = useTranslation();
  const fill = resolveStoreIconSpec(iconItem).fill;
  const light = (luminanceOf(fill) ?? 0) > 0.6;
  const ink = light ? "rgba(0,0,0,0.88)" : "#ffffff";
  const soft = light ? "rgba(0,0,0,0.55)" : "rgba(255,255,255,0.68)";
  const faint = light ? "rgba(0,0,0,0.42)" : "rgba(255,255,255,0.5)";
  return (
    <div
      data-testid={testId}
      role="button"
      onClick={onOpen}
      style={{
        position: "relative",
        minHeight: 280,
        borderRadius: DETAIL_RADIUS,
        background: fill,
        boxShadow: `inset 0 0 0 1px ${isDark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)"}`,
        overflow: "hidden",
        display: "flex",
        alignItems: "center",
        gap: 32,
        padding: "36px 52px",
        boxSizing: "border-box",
        cursor: "pointer",
        color: ink,
      }}
    >
      <div style={{ flex: 1, minWidth: 0, maxWidth: 480 }}>
        {kicker && (
          <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: 0.6, textTransform: "uppercase", color: faint }}>{kicker}</div>
        )}
        <div style={{ fontSize: 34, fontWeight: 700, letterSpacing: -0.8, lineHeight: 1.12, margin: "8px 0 10px" }}>{title}</div>
        {blurb && <div style={{ fontSize: 15, lineHeight: 1.5, color: soft }}>{blurb}</div>}
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 22 }}>
          <span
            style={{
              height: 30,
              padding: "0 16px",
              borderRadius: 15,
              display: "inline-flex",
              alignItems: "center",
              fontSize: 14,
              fontWeight: 700,
              background: light ? "rgba(0,0,0,0.08)" : "rgba(255,255,255,0.2)",
              color: ink,
            }}
          >
            {t("toolkit.store_view")}
          </span>
        </div>
      </div>
      <div style={{ marginLeft: "auto", flexShrink: 0, lineHeight: 0 }}>
        <StoreAppIcon size={176} {...iconItem} />
      </div>
    </div>
  );
};

/* A collection: its apps overlapping, parted by the icons' cut-out ring,
   then its name and what it is for. Opens the collection's page. */
const CollectionTile = ({ collection, iconItems, countLabel, onOpen, isDark }) => (
  <div data-testid={`collection-${collection.id}`} role="button" onClick={onOpen} style={{ cursor: "pointer", minWidth: 0 }}>
    <div style={{ display: "flex", marginBottom: 14, lineHeight: 0 }}>
      {iconItems.map((item, index) => (
        <div key={item.toolkitId || index} style={{ marginLeft: index === 0 ? 0 : -14, position: "relative", zIndex: iconItems.length - index }}>
          <StoreAppIcon size={56} cutout {...item} />
        </div>
      ))}
    </div>
    <div style={{ fontSize: 15, fontWeight: 600 }}>{collection.title}</div>
    {collection.blurb && (
      <div style={{ fontSize: 13, color: storeSecondary(isDark), marginTop: 3, lineHeight: 1.45 }}>{collection.blurb}</div>
    )}
    <div style={{ fontSize: 12, color: storeSecondary(isDark), marginTop: 4, opacity: 0.8 }}>{countLabel}</div>
  </div>
);

export default PluginsDiscoverPage;

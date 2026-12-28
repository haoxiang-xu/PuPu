import { useCallback, useEffect, useState } from "react";
import api from "../../SERVICEs/api";
import { subscribeToolkitCatalogRefresh } from "../../SERVICEs/toolkit_catalog_refresh";
import { BASE_TOOLKIT_IDENTIFIERS } from "./constants";

/* Store actions that start outside the store's page (#207, #484): the side
   menu's "Add your own" rows open the custom MCP form or the skill importer
   inside the page, which owns those flows. */
const actionListeners = new Set();

export const requestStoreAction = (kind) => {
  for (const listener of actionListeners) listener(kind);
};

export const subscribeStoreAction = (listener) => {
  actionListeners.add(listener);
  return () => actionListeners.delete(listener);
};

/* Same base-id filter the Installed page uses, so the side menu's count
   always matches what the Installed page lists. */
const isBaseById = (toolkitId) => {
  if (!toolkitId) return false;
  const lower = toolkitId.trim().toLowerCase();
  return (
    BASE_TOOLKIT_IDENTIFIERS.has(lower) ||
    lower.endsWith(".toolkit") ||
    lower.endsWith(".builtin_toolkit") ||
    lower.endsWith(".base_toolkit")
  );
};

/* How many plugins the Installed page lists: the same union it renders,
   the visible catalog (which carries the builtin Computer row) plus MCP
   installs the catalog does not list. 0 until read; read only while the
   store shows. */
export const useInstalledPluginCount = (active = true) => {
  const [count, setCount] = useState(0);
  const load = useCallback(async () => {
    const [catalogResult, mcpResult] = await Promise.allSettled([
      api.unchain.listToolModalCatalog(),
      api.unchain.listMcpToolkits(),
    ]);
    if (catalogResult.status === "rejected" && mcpResult.status === "rejected") {
      return; /* keep the previous count */
    }
    const listOf = (result) =>
      result.status === "fulfilled" && Array.isArray(result.value?.toolkits)
        ? result.value.toolkits
        : [];
    const ids = new Set(
      listOf(catalogResult)
        .filter((tk) => tk.source !== "plugin" && !tk.hidden && !isBaseById(tk.toolkitId))
        .map((tk) => tk.toolkitId),
    );
    for (const record of listOf(mcpResult)) {
      const toolkitId = String(record?.toolkitId || "").trim();
      if (toolkitId && !isBaseById(toolkitId)) ids.add(toolkitId);
    }
    setCount(ids.size);
  }, []);
  useEffect(() => {
    if (!active) return undefined;
    load();
    return subscribeToolkitCatalogRefresh(() => load());
  }, [active, load]);
  return count;
};

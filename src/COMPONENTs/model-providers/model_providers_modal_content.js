import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { emitModelCatalogRefresh, subscribeModelCatalogRefresh } from "../../SERVICEs/model_catalog_refresh";
import { useOllamaInstalled } from "../settings/local_storage/hooks/use_ollama_installed";
import {
  ADD_CUSTOM_RAIL_ID,
  RAIL_KIND,
  buildProviderRailEntries,
  defaultRailSelection,
  hasConfiguredProvider,
} from "./rail_entries";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { PaneHeading } from "../settings/model_providers/components/pane_heading";
import { CUSTOM_MODEL_GROUP_ICON } from "../chat-input/constants";
import { ProviderRail } from "./provider_rail";
import { KeyProviderPane } from "./panes/key_provider_pane";
import { WelcomePane } from "./panes/welcome_pane";
import {
  OllamaHeadingActions,
  OllamaPane,
  useOllamaTab,
} from "./panes/ollama_pane";
import { CustomProviderPane } from "./panes/custom_provider_pane";
import { AddProviderPane } from "./panes/add_provider_pane";

/**
 * ModelProvidersModalContent — rail + pane (#204, design A1).
 *
 * The rail's entries are rebuilt on every catalog refresh (a saved or cleared
 * key emits one through the store helpers) so the B1 dots follow the truth
 * without the user reopening. Ollama's dot comes from the shared installed
 * hook, which is the same state the Ollama pane renders.
 *
 * Layout, like the Settings modal: the pane's heading is a fixed header —
 * title, hairline, and for Ollama the status caption + Restart / Reload —
 * and only the body underneath scrolls.
 *
 * Selection rules:
 *   - open with `initialEntryId` when the caller knows where to land
 *     (Settings → Model Providers hands over "openai" today);
 *   - otherwise the first configured provider; with none, the G3 welcome
 *     pane, which is reachable only while nothing is configured;
 *   - a selection that disappears (custom provider deleted) falls back the
 *     same way.
 */

const WELCOME_ID = "__welcome__";
// Shared across modal mounts so closing the pane cannot start a second install.
const cliOperations = new Map();


export const ModelProvidersModalContent = ({ open = true, initialEntryId = null }) => {
  const { t } = useTranslation();
  const ollama = useOllamaInstalled({ enabled: open });
  const ollamaReady = ollama.status === "ready";
  const [ollamaTab, setOllamaTab] = useOllamaTab(ollama);

  const [cliEngines, setCliEngines] = useState([]);
  const [cliService, setCliService] = useState(null);
  const [cliConnectState, setCliConnectState] = useState({});
  const [cliStatusLoading, setCliStatusLoading] = useState(Boolean(open && window.openboxOfflineAPI?.status));
  const [cliRefreshError, setCliRefreshError] = useState({});
  const cliGeneration = useRef({});
  const [cliMetadata, setCliMetadata] = useState({});
  const [cliModelsBusy, setCliModelsBusy] = useState({});
  const [cliInstallState, setCliInstallState] = useState({});
  const cliRevisions = useRef({});
  const cliResolved = useRef({});
  const watchOperation = useCallback((id, operation) => {
    const { promise, kind } = operation;
    setCliInstallState((state) => ({ ...state, [id]: { [kind]: true } }));
    promise.then((status) => {
      cliRevisions.current[id] = (cliRevisions.current[id] || 0) + 1;
      const engine = status?.enabled === true && Array.isArray(status.engines) && status.engines.find((item) => item.id === id);
      if (engine) cliResolved.current[id] = engine;
      setCliEngines((engines) => engines.map((item) => item.id === id && engine ? engine : item));
      setCliInstallState((state) => ({ ...state, [id]: engine?.installed === (kind === "installing") ? {} : { error: kind } }));
      if (engine?.installed === (kind === "installing")) {
        cliGeneration.current[id] = (cliGeneration.current[id] || 0) + 1;
        setCliMetadata((state) => ({ ...state, [id]: null }));
        emitModelCatalogRefresh({ source: "cli", engine: id });
      }
    }, (error) => setCliInstallState((state) => ({ ...state, [id]: { error: kind, busy: /busy|active|running/i.test(`${error?.code || ""} ${error?.message || ""}`) } })));
  }, []);
  const installCli = useCallback((id) => {
    if (cliOperations.has(id) || !window.openboxOfflineAPI?.install) return;
    const promise = Promise.resolve().then(() => window.openboxOfflineAPI.install(id));
    const operation = { promise, kind: "installing" };
    cliOperations.set(id, operation);
    promise.then(() => cliOperations.delete(id), () => cliOperations.delete(id));
    watchOperation(id, operation);
  }, [watchOperation]);
  const uninstallCli = useCallback((id) => {
    if (cliOperations.has(id) || !window.openboxOfflineAPI?.uninstall) return;
    const promise = Promise.resolve().then(() => window.openboxOfflineAPI.uninstall(id));
    const operation = { promise, kind: "uninstalling" };
    cliOperations.set(id, operation);
    promise.then(() => cliOperations.delete(id), () => cliOperations.delete(id));
    watchOperation(id, operation);
  }, [watchOperation]);
  useEffect(() => {
    let live = true;
    if (!open || !window.openboxOfflineAPI?.status) {
      setCliEngines([]);
      return () => { live = false; };
    }
    setCliStatusLoading(true);
    for (const [id, operation] of cliOperations) watchOperation(id, operation);
    const revisions = { ...cliRevisions.current };
    Promise.resolve().then(() => window.openboxOfflineAPI.status()).then((status) => {
      if (live) setCliService(status?.service || null);
      if (live) setCliEngines((previous) => status?.enabled === true && Array.isArray(status.engines)
        ? status.engines.filter((item) => ["claude", "codex"].includes(item?.id)).map((item) =>
          cliRevisions.current[item.id] !== revisions[item.id]
            ? cliResolved.current[item.id] || previous.find((entry) => entry.id === item.id) || item : item) : []);
    }).catch(() => { if (live && Object.keys(cliRevisions.current).every((id) => cliRevisions.current[id] === revisions[id])) setCliEngines([]); }).finally(() => { if (live) setCliStatusLoading(false); });
    return () => { live = false; };
  }, [open, watchOperation]);

  const [tick, setTick] = useState(0);
  useEffect(() => subscribeModelCatalogRefresh(() => setTick((n) => n + 1)), []);

  const entries = useMemo(
    () => [
      ...buildProviderRailEntries({ ollamaReady }),
      ...["claude", "codex"].flatMap((id) => {
        const engine = cliEngines.find((item) => item.id === id);
        return engine ? [{ id: `cli:${id}`, kind: "cli", title: id === "claude" ? "Claude Code CLI" : "Codex", icon: id === "claude" ? "Anthropic" : "open_ai", configured: false, engine }] : [];
      }),
    ],
    // `tick` is the catalog-refresh signal the builder's readers depend on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ollamaReady, tick, cliEngines],
  );
  const anyConfigured = hasConfiguredProvider(entries);

  const [selectedId, setSelectedId] = useState(() =>
    initialEntryId || (anyConfigured ? defaultRailSelection(entries) : WELCOME_ID),
  );

  /* Reset between openings so a reopen lands on the default again, not on
     whatever was last inspected. */
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setSelectedId(
        initialEntryId || (anyConfigured ? defaultRailSelection(entries) : WELCOME_ID),
      );
    }
  }

  /* Two fallbacks. A vanished selection (deleted custom provider) falls
     back the same way the opening rule chose. And the welcome pane is only
     for "nothing usable": the Ollama probe resolves after the first render,
     so when it (or a key saved from another surface) lights a dot while
     the welcome is up, move to that provider — AC-06. */
  const selectedEntry = entries.find((e) => e.id === selectedId) || null;
  useEffect(() => {
    if (selectedId === WELCOME_ID) {
      if (anyConfigured) {
        setSelectedId(defaultRailSelection(entries));
      }
      return;
    }
    if (!selectedEntry && !(cliStatusLoading && selectedId.startsWith("cli:"))) {
      setSelectedId(anyConfigured ? defaultRailSelection(entries) : WELCOME_ID);
    }
  }, [selectedId, selectedEntry, anyConfigured, entries, cliStatusLoading]);

  const handleSelect = useCallback((id) => setSelectedId(id), []);

  /* After a custom provider is created from the Add pane, land on it. */
  const handleCustomCreated = useCallback((railId) => {
    setSelectedId(railId);
  }, []);

  let pane = null;
  let heading = null;
  if (selectedId === WELCOME_ID || !selectedEntry) {
    heading = { title: t("model_providers.page.welcome_title") };
    pane = <WelcomePane entries={entries} onSelect={handleSelect} />;
  } else if (
    selectedEntry.kind === RAIL_KIND.NATIVE ||
    selectedEntry.kind === RAIL_KIND.SHIPPED
  ) {
    heading = { title: selectedEntry.title, icon: selectedEntry.icon };
    pane = <KeyProviderPane entry={selectedEntry} />;
  } else if (selectedEntry.kind === "cli") {
    heading = { title: selectedEntry.title, icon: selectedEntry.icon };
    const installState = cliInstallState[selectedEntry.engine.id] || {};
    pane = <div style={{ color: "var(--pupu-text-faint)", fontSize: 13 }}>
      <p>{selectedEntry.engine.installed === true ? t("model_providers.installed") : t("local_storage.not_installed")}</p>
      {selectedEntry.engine.installed === false && window.openboxOfflineAPI?.install && <>
        <button type="button" disabled={installState.installing} onClick={() => installCli(selectedEntry.engine.id)}>
          {installState.installing ? t("toolkit.store_installing") : installState.error === "installing" ? t("model_providers.retry") : t("model_providers.download_cli")}
        </button>
        {installState.error === "installing" && <p role="alert">{t("toolkit.store_install_error")}</p>}
      </>}
      {selectedEntry.engine.installed === true && cliService === "official" && window.openboxOfflineAPI?.connect && <>
        <button type="button" disabled={cliConnectState[selectedEntry.engine.id]?.busy || cliModelsBusy[selectedEntry.engine.id]} onClick={() => {
          const id = selectedEntry.engine.id;
          const generation = cliGeneration.current[id] = (cliGeneration.current[id] || 0) + 1;
          setCliConnectState(state => ({ ...state, [id]: { busy: true } }));
          Promise.resolve().then(() => window.openboxOfflineAPI.connect(id)).then(() => {
            if (cliGeneration.current[id] !== generation) return;
            setCliMetadata(state => ({ ...state, [id]: null }));
            setCliConnectState(state => ({ ...state, [id]: { started: true } }));
            emitModelCatalogRefresh({ source: "cli", engine: id });
          }).catch((error) => {
            if (cliGeneration.current[id] === generation) setCliConnectState(state => ({ ...state, [id]: { error: true, busyError: /busy|active|running/i.test(`${error?.code || ""} ${error?.message || ""}`) } }));
          });
        }}>{t(cliConnectState[selectedEntry.engine.id]?.busy ? "model_providers.cli_signing_in" : "model_providers.cli_sign_in")}</button>
        {window.openboxOfflineAPI?.inspect && <button type="button" disabled={cliModelsBusy[selectedEntry.engine.id] || cliConnectState[selectedEntry.engine.id]?.busy} onClick={() => {
          const id = selectedEntry.engine.id;
          const generation = cliGeneration.current[id] = (cliGeneration.current[id] || 0) + 1;
          setCliModelsBusy(state => ({ ...state, [id]: true }));
          setCliRefreshError(state => ({ ...state, [id]: false }));
          Promise.resolve().then(() => window.openboxOfflineAPI.inspect(id)).then(value => {
            if (cliGeneration.current[id] !== generation) return;
            setCliMetadata(state => ({ ...state, [id]: value }));
            emitModelCatalogRefresh({ source: "cli", engine: id, metadata: value });
          }).catch((error) => {
            if (cliGeneration.current[id] === generation) setCliRefreshError(state => ({ ...state, [id]: /busy|active|running/i.test(`${error?.code || ""} ${error?.message || ""}`) ? "busy" : "error" }));
          }).finally(() => setCliModelsBusy(state => ({ ...state, [id]: false })));
        }}>{t(cliModelsBusy[selectedEntry.engine.id] ? "model_providers.cli_refreshing" : "model_providers.cli_refresh_models")}</button>}
        {cliMetadata[selectedEntry.engine.id] && <p>{t(`model_providers.cli_auth_${cliMetadata[selectedEntry.engine.id].auth}`)}</p>}
        {cliRefreshError[selectedEntry.engine.id] && <p role="alert">{t(cliRefreshError[selectedEntry.engine.id] === "busy" ? "model_providers.cli_busy_error" : "model_providers.cli_refresh_error")}</p>}
        {cliConnectState[selectedEntry.engine.id]?.started && <p>{t("model_providers.cli_sign_in_started")}</p>}
        {cliConnectState[selectedEntry.engine.id]?.error && <p role="alert">{t(cliConnectState[selectedEntry.engine.id]?.busyError ? "model_providers.cli_busy_error" : "model_providers.cli_open_error")}</p>}
      </>}
      {selectedEntry.engine.installed === true && window.openboxOfflineAPI?.uninstall && <>
        <button type="button" disabled={installState.uninstalling} onClick={() => uninstallCli(selectedEntry.engine.id)}>
          {installState.uninstalling ? t("model_providers.uninstalling_cli") : installState.error === "uninstalling" ? t("model_providers.retry") : t("model_providers.uninstall_cli")}
        </button>
        {installState.error === "uninstalling" && <p role="alert">{t(installState.busy ? "model_providers.uninstall_cli_busy" : "model_providers.uninstall_cli_error")}</p>}
      </>}
    </div>;
  } else if (selectedEntry.kind === RAIL_KIND.OLLAMA) {
    /* No status caption up here: the header row already holds the tabs and
       the reload icon, and a third item squeezed the title to "Olla…" at
       600 px. The status word opens the body instead. */
    heading = {
      title: "Ollama",
      icon: "ollama",
      action: (
        <OllamaHeadingActions ollama={ollama} tab={ollamaTab} onTabChange={setOllamaTab} />
      ),
    };
    pane = <OllamaPane ollama={ollama} tab={ollamaTab} />;
  } else if (selectedEntry.kind === RAIL_KIND.CUSTOM) {
    heading = {
      title: selectedEntry.provider.display_name || selectedEntry.provider.id,
      icon: CUSTOM_MODEL_GROUP_ICON,
    };
    pane = (
      <CustomProviderPane
        entry={selectedEntry}
        onDeleted={() => setSelectedId(ADD_CUSTOM_RAIL_ID)}
      />
    );
  } else if (selectedEntry.kind === RAIL_KIND.ADD_CUSTOM) {
    heading = { title: t("model_providers.custom.section_title"), icon: "server" };
    pane = <AddProviderPane onCreated={handleCustomCreated} />;
  }

  return (
    <>
      <ProviderRail
        entries={entries}
        selectedId={selectedEntry ? selectedEntry.id : null}
        onSelect={handleSelect}
      />
      <div
        data-testid="model-providers-pane"
        style={{
          position: "relative",
          flex: 1,
          minWidth: 0,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Same horizontal inset as the Settings page title / body (32 px). */}
        <div data-testid="model-providers-pane-heading" style={{ padding: "24px 32px 0", flexShrink: 0 }}>
          {heading && <PaneHeading {...heading} />}
        </div>
        <div
          data-testid="model-providers-pane-body"
          className="scrollable"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            padding: "4px 32px 24px",
            boxSizing: "border-box",
          }}
        >
          {pane}
        </div>
      </div>
    </>
  );
};

export default ModelProvidersModalContent;

import { useCallback, useEffect, useMemo, useState } from "react";
import { subscribeModelCatalogRefresh } from "../../SERVICEs/model_catalog_refresh";
import { useOllamaInstalled } from "../settings/local_storage/hooks/use_ollama_installed";
import {
  ADD_CUSTOM_RAIL_ID,
  RAIL_KIND,
  buildAgentRailEntries,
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
import { AgentPane } from "./panes/agent_pane";
import useAgentAccounts from "../rooms/use_agent_accounts";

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

export const ModelProvidersModalContent = ({ open = true, initialEntryId = null }) => {
  const { t } = useTranslation();
  const ollama = useOllamaInstalled({ enabled: open });
  const ollamaReady = ollama.status === "ready";
  const [ollamaTab, setOllamaTab] = useOllamaTab(ollama);

  const [tick, setTick] = useState(0);
  useEffect(() => subscribeModelCatalogRefresh(() => setTick((n) => n + 1)), []);

  const providerEntries = useMemo(
    () => buildProviderRailEntries({ ollamaReady }),
    // `tick` is the catalog-refresh signal the builder's readers depend on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ollamaReady, tick],
  );
  /* Paired agents (#556): a Contacts group after the providers. They are
     not providers: they never count toward "configured" and never open by
     default; only a caller that names one lands there. */
  const accounts = useAgentAccounts(open);
  const entries = useMemo(
    () => [...providerEntries, ...buildAgentRailEntries(accounts.agents)],
    [providerEntries, accounts.agents],
  );
  const anyConfigured = hasConfiguredProvider(providerEntries);

  const [selectedId, setSelectedId] = useState(() =>
    initialEntryId || (anyConfigured ? defaultRailSelection(providerEntries) : WELCOME_ID),
  );

  /* Reset between openings so a reopen lands on the default again, not on
     whatever was last inspected. */
  const [wasOpen, setWasOpen] = useState(open);
  /* Asked again while open (a room's "All agents…", #556): go there. */
  const [askedFor, setAskedFor] = useState(initialEntryId);
  if (open && wasOpen && initialEntryId !== askedFor) {
    setAskedFor(initialEntryId);
    if (initialEntryId) setSelectedId(initialEntryId);
  }
  if (open !== wasOpen) {
    setWasOpen(open);
    setAskedFor(initialEntryId);
    if (open) {
      setSelectedId(
        initialEntryId || (anyConfigured ? defaultRailSelection(providerEntries) : WELCOME_ID),
      );
    }
  }

  /* Two fallbacks. A vanished selection (deleted custom provider) falls
     back the same way the opening rule chose. And the welcome pane is only
     for "nothing usable": the Ollama probe resolves after the first render,
     so when it (or a key saved from another surface) lights a dot while
     the welcome is up, move to that provider — AC-06. */
  const selectedEntry = entries.find((e) => e.id === selectedId) || null;
  /* An agent asked for before the list arrived is not "vanished" yet. */
  const agentPending =
    typeof selectedId === "string" && selectedId.startsWith("agent:") && !accounts.loaded;
  useEffect(() => {
    if (selectedId === WELCOME_ID) {
      if (anyConfigured) {
        setSelectedId(defaultRailSelection(providerEntries));
      }
      return;
    }
    if (!selectedEntry && !agentPending) {
      setSelectedId(anyConfigured ? defaultRailSelection(providerEntries) : WELCOME_ID);
    }
  }, [selectedId, selectedEntry, anyConfigured, providerEntries, agentPending]);

  const handleSelect = useCallback((id) => setSelectedId(id), []);

  /* After a custom provider is created from the Add pane, land on it. */
  const handleCustomCreated = useCallback((railId) => {
    setSelectedId(railId);
  }, []);

  let pane = null;
  let heading = null;
  if (agentPending) {
    pane = null;
  } else if (selectedId === WELCOME_ID || !selectedEntry) {
    heading = { title: t("model_providers.page.welcome_title") };
    pane = <WelcomePane entries={providerEntries} onSelect={handleSelect} />;
  } else if (
    selectedEntry.kind === RAIL_KIND.NATIVE ||
    selectedEntry.kind === RAIL_KIND.SHIPPED
  ) {
    heading = { title: selectedEntry.title, icon: selectedEntry.icon };
    pane = <KeyProviderPane entry={selectedEntry} />;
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
  } else if (selectedEntry.kind === RAIL_KIND.AGENT) {
    heading = { title: selectedEntry.agent.display_name };
    pane = (
      <AgentPane
        agent={selectedEntry.agent}
        agents={accounts.agents}
        twins={accounts.twins}
        skillVersion={accounts.skillVersion}
        onChanged={accounts.reload}
      />
    );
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

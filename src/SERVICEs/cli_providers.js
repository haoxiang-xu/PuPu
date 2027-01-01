import { createContext, useEffect, useState } from "react";
import { emitModelCatalogRefresh } from "./model_catalog_refresh";
import { assertBridgeMethod, hasBridgeMethod } from "./api.shared";

export const CLI_PROVIDERS = Object.freeze([
  { engine: "codex", title: "Codex", icon: "open_ai" },
  { engine: "claude", title: "Claude Code CLI", icon: "Anthropic" },
]);
const listeners = new Set();
export const CliNodeSelectionContext = createContext(null);
let snapshot = { available: false, engines: [] };
let loading;
const actions = new Map();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const states = new Set(["installed", "missing", "invalid", "ready", "sign_in", "unconfirmed",
  "connecting", "checking", "installing", "removing", "cancelled", "timed_out", "login_failed", "models_unavailable", "failed"]);
const publish = next => {
  snapshot = next;
  listeners.forEach(listener => listener(snapshot));
};
const update = (engine, data) => {
  publish({ ...snapshot, engines: snapshot.engines.map(row => row.engine === engine ? { ...row, ...data } : row) });
};
const bridge = () => hasBridgeMethod("unchainAPI", "builderCliManage")
  ? assertBridgeMethod("unchainAPI", "builderCliManage") : undefined;
export const readCliProviders = () => snapshot;
export function refreshCliProviders() {
  if (loading) return loading;
  if (typeof bridge() !== "function") return Promise.resolve(snapshot);
  loading = (async () => {
    // Publish verified installations before native model discovery finishes.
    try {
      const status = await bridge()({ op: "status" });
      if (status?.available === true && status.engines?.length === 2
        && CLI_PROVIDERS.every(({ engine }) => status.engines.some(row => row.engine === engine && states.has(row.state)))) {
        publish({ available:true, engines:status.engines.map(row => ({ ...row,
          ...(row.state === "installed" ? {state:"checking"} : {}),
          ...(actions.has(row.engine) ? {state:snapshot.engines.find(old=>old.engine===row.engine)?.state || row.state} : {}),
        })) });
      }
    } catch (_) { /* The catalog still supplies the authoritative result. */ }
    return bridge()({ op:"catalog" });
  })().then(value => {
    if (value?.available !== true || !Array.isArray(value.engines) || value.engines.length !== 2
      || !CLI_PROVIDERS.every(({ engine }) => value.engines.some(row => row.engine === engine && states.has(row.state)))) {
      publish({ available: false, engines: [] });
    } else {
      const engines = value.engines.map(row => ({ ...row,
        model_options: Array.isArray(row.model_options) ? row.model_options : [],
        ...(actions.has(row.engine) ? { state: snapshot.engines.find(old => old.engine === row.engine)?.state || row.state } : {}),
      }));
      publish({ available: true, engines });
    }
    return snapshot;
  }).catch(() => {
    publish({ ...snapshot, engines:snapshot.engines.map(row => row.state === "checking" && !actions.has(row.engine)
      ? {...row,state:"unconfirmed"} : row) });
    return snapshot;
  }).finally(() => { loading = null; });
  return loading;
}

export async function cliProviderAction(engine, op) {
  if (!CLI_PROVIDERS.some(row => row.engine === engine) || actions.has(engine)) throw Error("CLI is busy");
  const identity = {};
  actions.set(engine, identity);
  update(engine, { state: { login: "connecting", inspect: "checking", install: "installing", uninstall: "removing" }[op] });
  try {
    let result = await bridge()({ op, engine });
    if (op === "login") {
      if (!/^[a-f0-9-]{36}$/.test(result?.attempt_id || "")) throw Error("Invalid login attempt");
      const attemptId = result.attempt_id;
      const started = Date.now();
      do {
        await delay(800);
        result = await bridge()({ op: "login_status", engine, attempt_id: attemptId });
      } while (["connecting", "checking"].includes(result?.state) && Date.now() - started < 10 * 60 * 1000);
      if (["connecting", "checking"].includes(result?.state)) result = { state: "timed_out" };
    }
    if (!result || !states.has(result.state)) throw Error("Invalid CLI account result");
    update(engine, result);
    emitModelCatalogRefresh({ reason: "cli-account", engine });
    window.dispatchEvent(new Event("pupu:builder-cli-changed"));
    return result;
  } catch (error) {
    update(engine, { state: error?.code === "builder_cli_busy" ? "connecting" : "failed" });
    throw error;
  } finally {
    if (actions.get(engine) === identity) actions.delete(engine);
  }
}

export function useCliProviders() {
  const [value, setValue] = useState(snapshot);
  useEffect(() => {
    listeners.add(setValue);
    refreshCliProviders();
    return () => listeners.delete(setValue);
  }, []);
  return value;
}

export function cliModelGroups(value, collapsed = {}, t = key => key) {
  if (!value.available) return [];
  return CLI_PROVIDERS.map(provider => {
    const row = value.engines.find(item => item.engine === provider.engine);
    if (!row) return null;
    const models = row.state === "ready" ? row.model_options || [] : [];
    return {
      group: provider.title, group_key: "cli:" + provider.engine, icon: provider.icon,
      collapsed: collapsed["cli:" + provider.engine] ?? false,
      options: models.length ? models.map(model => ({ value: `openbox-model:${provider.engine}:${encodeURIComponent(model.id)}`,
        label: model.name, trigger_label: model.name })) : [{ value: "cli-setup:" + provider.engine,
        label: provider.title }],
    };
  }).filter(Boolean);
}

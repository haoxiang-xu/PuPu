import { useEffect, useRef, useState } from "react";
import Button from "../../BUILTIN_COMPONENTs/input/button";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { CLI_PROVIDERS, cliProviderAction, refreshCliProviders, useCliProviders } from "../../SERVICEs/cli_providers";

export function useBuilderProviders(open) {
  const value = useCliProviders();
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    let active = true;
    if (open) {
      setChecked(false);
      refreshCliProviders().finally(() => { if (active) setChecked(true); });
    }
    return () => { active = false; };
  }, [open]);
  if (!checked && !value.available) return null;
  return value.available ? CLI_PROVIDERS.map(entry => {
    const row = value.engines.find(item => item.engine === entry.engine);
    return { ...entry, ...row, kind: "builder_cli", id: "builder-cli:" + entry.engine,
      configured: row?.state === "ready" };
  }) : [];
}

export function BuilderCliPane({ entry }) {
  const { t } = useTranslation();
  const catalog = useCliProviders();
  const current = catalog.engines.find(row => row.engine === entry.engine) || entry;
  const state = current.state;
  const busy = ["connecting", "checking", "installing", "removing"].includes(state);
  const [confirm, setConfirm] = useState(false);
  const lock = useRef(false);
  const run = async op => {
    if (lock.current) return;
    lock.current = true;
    setConfirm(false);
    try { await cliProviderAction(entry.engine, op); }
    catch (_) { /* The shared account state contains a safe user-facing error. */ }
    finally { lock.current = false; }
  };
  const button = (key, action) => <Button label={t("model_providers.builder_cli." + key)}
    onClick={action} disabled={busy} style={{ fontSize: 13, paddingVertical: 6, paddingHorizontal: 12,
      borderRadius: 8, backgroundColor: "var(--pupu-overlay-active)", color: "var(--pupu-text)" }} />;
  const count = current.model_options?.length || 0;
  return (
    <div data-testid={"builder-cli-" + entry.engine} style={{ fontSize: 13, lineHeight: 1.55, color: "var(--pupu-text)" }}>
      <p style={{ color: "var(--pupu-text-secondary)" }}>{t("model_providers.builder_cli.about")}</p>
      <p role="status" aria-live="polite" aria-busy={busy}>
        {t("model_providers.builder_cli." + (confirm ? "confirm" : state === "ready" && count ? "ready_models" : state), { count })}
      </p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {confirm ? <>
          {button("remove", () => run("uninstall"))}
          {button("cancel", () => setConfirm(false))}
        </> : state === "missing" ? button("download", () => run("install")) : <>
          {state !== "invalid" && state !== "ready" && state !== "models_unavailable" && button("login", () => run("login"))}
          {state !== "invalid" && button("refresh", () => run("inspect"))}
          {button("remove", () => setConfirm(true))}
        </>}
      </div>
    </div>
  );
}

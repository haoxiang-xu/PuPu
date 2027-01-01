import React from "react";
import { useTranslation } from "../../../../BUILTIN_COMPONENTs/mini_react/use_translation";
import PanelSelect from "./detail_panel/panel_select";
import { session_token } from "./skeleton_resource_session";
import {
  BUILDER_CLI_ENGINES,
  createBuilderCliHarnessRequirement,
  validBuilderCliHarnessRequirement,
} from "./test_run/cli_harness_preflight";

const DEFAULT = "pupu";

export default function BuilderHarnessSelect({ session, onChange }) {
  const { t } = useTranslation();
  const requirement = session.cli_harness;
  const selected = requirement == null ? DEFAULT
    : validBuilderCliHarnessRequirement(requirement) ? requirement.engine : "";
  const choose = (engine) => {
    if (engine === selected) return;
    const next = createBuilderCliHarnessRequirement(engine);
    if (engine === DEFAULT || next) onChange(next, session_token(session));
  };

  return (
    <PanelSelect
      aria_label={t("agents.editor.execution_harness")}
      value={selected}
      set_value={choose}
      options={[
        { value: DEFAULT, label: "PuPu" },
        ...Object.entries(BUILDER_CLI_ENGINES).map(([value, label]) => ({ value, label })),
      ]}
      placeholder={t("agents.editor.unsupported_harness")}
      disabled={session.saving || Boolean(session.conflict)}
      filterable={false}
      align="left"
      dropdown_position="top"
      style={{ width: 126, fontSize: 12 }}
    />
  );
}

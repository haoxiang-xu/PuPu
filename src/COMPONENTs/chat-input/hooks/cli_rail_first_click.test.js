import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { Select } from "../../../BUILTIN_COMPONENTs/select/select";
import { useChatInputModels } from "./use_chat_input_models";

jest.mock("../../../SERVICEs/api", () => ({
  __esModule: true,
  default: { ollama: { listChatModels: jest.fn().mockResolvedValue([]) } },
}));
jest.mock("../../../SERVICEs/provider_secret_status", () => ({ providerSecretConfigured: () => false }));
jest.mock("../../../SERVICEs/model_catalog_refresh", () => ({ subscribeModelCatalogRefresh: () => () => {} }));
jest.mock("../../../BUILTIN_COMPONENTs/icon/icon", () => {
  const React = require("react");
  return ({ src }) => React.createElement("span", { "data-icon": src });
});
jest.mock("../../../BUILTIN_COMPONENTs/tooltip/tooltip", () => {
  const React = require("react");
  return ({ children, tooltip_component, open }) => React.createElement("div", null, children, open ? tooltip_component : null);
});

function Picker() {
  const { modelOptions, handleGroupToggle } = useChatInputModels({
    selected_model_id: "ollama:local",
    model_catalog: { providers: { ollama: ["local"] }, cliEngines: [
      { id: "codex", installed: true, fixture: true },
      { id: "claude", installed: true, fixture: true },
    ] },
  });
  return <Select open variant="palette" palette_rail filterable filter_mode="panel"
    options={modelOptions} value="ollama:local" set_value={() => {}}
    on_open_change={() => {}} on_group_toggle={handleGroupToggle} />;
}

test.each(["Codex", "Claude Code CLI"])("first click opens the %s CLI models", async (name) => {
  render(<Picker />);
  fireEvent.click(screen.getByTitle(name));
  expect(within(screen.getByRole("listbox")).getByText("Offline fixture")).toBeInTheDocument();
});

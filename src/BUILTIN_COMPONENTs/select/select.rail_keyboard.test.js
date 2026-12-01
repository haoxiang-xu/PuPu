import React, { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { Select } from "./select";
import { build_model_options } from "../../COMPONENTs/chat-input/utils/build_model_options";

jest.mock("../icon/icon", () => {
  const React = require("react");
  return function MockIcon({ src }) {
    return React.createElement("span", { "data-icon": src });
  };
});
jest.mock("../tooltip/tooltip", () => {
  const React = require("react");
  return function MockTooltip({ children, tooltip_component, open }) {
    return React.createElement(
      "div",
      null,
      children,
      open ? tooltip_component : null,
    );
  };
});

const GROUPS = (collapsed) => [
  { group: "OLLAMA", collapsed: collapsed.OLLAMA, options: [
    { value: "qwen", label: "qwen" }, { value: "gemma", label: "gemma" } ] },
  { group: "OPENAI", collapsed: collapsed.OPENAI, options: [
    { value: "gpt-5", label: "gpt-5" } ] },
  { group: "ANTHROPIC", collapsed: collapsed.ANTHROPIC, options: [
    { value: "fable", label: "fable" } ] },
];

const Host = () => {
  const [collapsed, setCollapsed] = useState({ OLLAMA: false, OPENAI: true, ANTHROPIC: true });
  return (
    <Select
      options={GROUPS(collapsed)}
      value="qwen"
      set_value={() => {}}
      filterable
      filter_mode="panel"
      open
      on_open_change={() => {}}
      on_group_toggle={(name) =>
        setCollapsed((prev) => ({ ...prev, [name]: !prev[name] }))
      }
      variant="palette"
      palette_chip="model"
      palette_rail
    />
  );
};

test("rail keyboard: ArrowLeft then ArrowDown switches provider", () => {
  render(<Host />);
  const input = screen.getByPlaceholderText("Search...");
  const listbox = () => within(screen.getByRole("listbox"));
  expect(listbox().getByText("qwen")).toBeInTheDocument();

  fireEvent.keyDown(input, { key: "ArrowLeft" });
  fireEvent.keyDown(input, { key: "ArrowDown" });

  // expect OPENAI expanded now
  expect(listbox().queryByText("qwen")).not.toBeInTheDocument();
  expect(listbox().getByText("gpt-5")).toBeInTheDocument();
});

test("providers with the same display name switch by provider identity", () => {
  const DuplicateNames = () => {
    const [collapsed, setCollapsed] = useState({ native: false, custom: true });
    return <Select open variant="palette" palette_rail filterable filter_mode="panel"
      options={[
        { group: "Shared", group_key: "native", collapsed: collapsed.native, options: [{ value: "a", label: "Native model" }] },
        { group: "Shared", group_key: "custom", collapsed: collapsed.custom, is_custom: true, options: [{ value: "b", label: "Custom model" }] },
      ]}
      value="a" set_value={() => {}} on_open_change={() => {}}
      on_group_toggle={(key) => setCollapsed((previous) => ({ ...previous, [key]: !previous[key] }))} />;
  };
  render(<DuplicateNames />);
  fireEvent.click(screen.getByTitle("Shared (Custom)"));
  const listbox = within(screen.getByRole("listbox"));
  expect(listbox.queryByText("Native model")).not.toBeInTheDocument();
  expect(listbox.getByText("Custom model")).toBeInTheDocument();
});

test("CLI group honors rail collapse when another model is selected", () => {
  const HostWithCli = () => {
    const [collapsed, setCollapsed] = useState({ "cli:codex": false, Ollama: false });
    const options = build_model_options({
      cli_engines: [{ id: "codex" }],
      providers: { ollama: ["local"] },
      collapsed_groups: collapsed,
    });
    return <Select open variant="palette" palette_rail options={options}
      value="ollama:local" set_value={() => {}} on_open_change={() => {}}
      on_group_toggle={(key) => setCollapsed((previous) => ({ ...previous, [key]: !previous[key] }))} />;
  };
  render(<HostWithCli />);
  expect(within(screen.getByRole("listbox")).getByText("local")).toBeInTheDocument();
});

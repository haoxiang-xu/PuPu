import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { Select } from "../../../BUILTIN_COMPONENTs/select/select";
import { buildOfflineToolSelection, applyOfflineToolSelection } from "./offline_skill_options";

jest.mock("../../../BUILTIN_COMPONENTs/tooltip/tooltip", () => ({ children, tooltip_component, open }) => <div>{children}{open ? tooltip_component : null}</div>);

const SKILLS = [{ key: "notes", identity: { name: "notes", source_id: "local" } }, { key: "other", identity: { name: "other", source_id: "local" } }];
function Harness({ locked = false, onTools, onSkill }) {
  const [tools, setTools] = useState(locked ? ["sha256_bytes"] : []);
  const [value, setSkill] = useState("");
  const skill = { skills: SKILLS, value, onChange: next => { setSkill(next); onSkill(next); } };
  const selection = buildOfflineToolSelection([{ value: "sha256_bytes", label: "SHA-256" }], tools, skill, locked);
  return <Select open multi options={selection.options} value={selection.value} set_value={next => applyOfflineToolSelection(next, tools, skill, locked, nextTools => { setTools(nextTools); onTools(nextTools); })} on_open_change={() => {}} filterable filter_mode="panel" variant="palette" />;
}

test("one tools palette selects, replaces and clears a Skill independently of SHA-256", () => {
  const onTools = jest.fn();
  const onSkill = jest.fn();
  render(<Harness onTools={onTools} onSkill={onSkill} />);
  const list = () => screen;
  fireEvent.click(list().getByText("notes"));
  expect(onSkill).toHaveBeenLastCalledWith("notes");
  expect(onTools).not.toHaveBeenCalled();
  fireEvent.click(list().getByText("other"));
  expect(onSkill).toHaveBeenLastCalledWith("other");
  fireEvent.click(list().getByText("SHA-256"));
  expect(onTools).toHaveBeenLastCalledWith(["sha256_bytes"]);
  expect(onSkill).toHaveBeenCalledTimes(2);
  fireEvent.click(list().getByText("other"));
  expect(onSkill).toHaveBeenLastCalledWith("");
});

test("locked SHA-256 does not block Skill selection", () => {
  const onTools = jest.fn();
  const onSkill = jest.fn();
  render(<Harness locked onTools={onTools} onSkill={onSkill} />);
  fireEvent.click(screen.getByText("SHA-256"));
  fireEvent.click(screen.getByText("notes"));
  expect(onTools).not.toHaveBeenCalled();
  expect(onSkill).toHaveBeenCalledWith("notes");
});

test("keyboard search and Enter selects the Skill row without selecting a tool", () => {
  const onTools = jest.fn();
  const onSkill = jest.fn();
  render(<Harness onTools={onTools} onSkill={onSkill} />);
  const search = screen.getByPlaceholderText("Search...");
  fireEvent.change(search, { target: { value: "notes" } });
  fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(onSkill).toHaveBeenCalledWith("notes");
  expect(onTools).not.toHaveBeenCalled();
});

test("the existing tools palette shows only Core and its CLI capability limit", () => {
  const { pupuToolkitOptions } = require("./pupu_tool_capabilities");
  const source = [{ value: "core", label: "Core", description: "All Core tools" }, { value: "mcp.web", label: "Web MCP" }, { value: "PlanToolkit", label: "Plan" }];
  const options = pupuToolkitOptions(source, "CLI supports only read, write, edit, glob and grep.", { unsupported: [{ toolkit_id: "core", tool_name: "shell", reason: "tool_capability_unavailable" }] });
  const onChange = jest.fn();
  render(<Select open multi options={options} value={[]} set_value={onChange} on_open_change={() => {}} filterable filter_mode="panel" variant="palette" />);
  expect(screen.getByText("Core")).toBeTruthy();
  expect(screen.getByText(/only read, write, edit, glob and grep/)).toHaveAttribute("title", "CLI supports only read, write, edit, glob and grep. (shell)");
  expect(screen.queryByText("Web MCP")).toBeNull();
  expect(screen.queryByText("Plan")).toBeNull();
  fireEvent.click(screen.getByText("Core"));
  expect(onChange).toHaveBeenCalledWith(["core"], expect.objectContaining({ value: "core" }));
  expect(source[0].description).toBe("All Core tools");
});


test("Core-only palette preserves disabled catalog loading and failure rows", () => {
  const { pupuToolkitOptions } = require("./pupu_tool_capabilities");
  const loading = { value: "__toolkits_loading__", label: "Loading toolkits...", disabled: true };
  const failed = { value: "__toolkits_failed__", label: "Failed to load toolkits", disabled: true };
  const options = pupuToolkitOptions([loading, failed, { value: "mcp.web", label: "MCP", disabled: false }, { value: "__toolkits_loading__", label: "Invalid", disabled: false }], "Core only", null);
  expect(options).toEqual([loading, failed]);
  render(<Select open multi options={options} value={[]} set_value={jest.fn()} on_open_change={() => {}} filterable filter_mode="panel" variant="palette" />);
  expect(screen.getByText("Loading toolkits...")).toBeTruthy();
  expect(screen.getByText("Failed to load toolkits")).toBeTruthy();
  expect(screen.queryByText("MCP")).toBeNull();
});

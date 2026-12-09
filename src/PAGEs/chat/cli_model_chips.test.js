import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { buildCliModelChips, selectedModelChipId } from "./cli_model_chips";
import { build_model_options } from "../../COMPONENTs/chat-input/utils/build_model_options";
import { readPinnedModelChips, togglePinnedModelChip } from "../../SERVICEs/model_chip_pins";
import ModelChipRow from "./model_chip_row";

const engines = [{ id: "codex", installed: true }, { id: "claude", installed: true }];
const catalogs = { codex: [{ id: "gpt/6:pro", name: "GPT 6" }], claude: [{ id: "opus:latest", name: "Opus" }] };

afterEach(() => window.localStorage.clear());

test("CLI tags match existing picker IDs, names, and provider identity", () => {
  const chips = buildCliModelChips(engines, catalogs);
  expect(chips).toEqual([
    { id: "openbox-model:codex:gpt%2F6%3Apro", label: "Codex · GPT 6", provider: "openai" },
    { id: "openbox-model:claude:opus%3Alatest", label: "Claude Code CLI · Opus", provider: "anthropic" },
  ]);
  const groups = build_model_options({ cli_engines: engines, cli_models_by_engine: catalogs });
  expect(groups.flatMap(group => group.options).map(option => option.value)).toEqual(chips.map(chip => chip.id));
});

test("missing, unauthenticated, uninstalled and malformed metadata cannot fabricate candidates", () => {
  expect(buildCliModelChips([{ id: "codex", installed: false }, { id: "claude", installed: true }], { codex: catalogs.codex, claude: [] })).toEqual([]);
  expect(buildCliModelChips(engines, {})).toEqual([]);
  expect(buildCliModelChips([{ id: "unknown", installed: true }], { unknown: catalogs.codex })).toEqual([]);
  expect(buildCliModelChips(engines, { codex: [{ id: "", name: "bad" }, { id: "\ud800", name: "bad" }, { id: "one", name: "One" }, { id: "one", name: "Duplicate" }] })).toEqual([{ id: "openbox-model:codex:one", label: "Codex · One", provider: "openai" }]);
});

test("existing chip selection and pinning use the same native ID", () => {
  const chips = buildCliModelChips(engines, catalogs);
  function Harness() {
    const [selected, setSelected] = useState("openai:gpt-5");
    const [pinned, setPinned] = useState(readPinnedModelChips);
    return <ModelChipRow chips={chips} selectedModelId={selected} pinnedIds={pinned} onTogglePin={id => setPinned(togglePinnedModelChip(id))}
      renderChip={(chip, state) => <span><button data-testid={chip.id} data-selected={selected === chip.id} onClick={() => setSelected(chip.id)}>{chip.label}</button><button data-testid={`pin-${chip.id}`} onClick={state.onTogglePin}>{state.pinned ? "pinned" : "pin"}</button></span>} />;
  }
  render(<Harness />);
  const id = chips[0].id;
  fireEvent.click(screen.getByTestId(id));
  expect(screen.getByTestId(id)).toHaveAttribute("data-selected", "true");
  fireEvent.click(screen.getByTestId(`pin-${id}`));
  expect(readPinnedModelChips()).toEqual([id]);
  expect(screen.getAllByTestId(`pin-${id}`).some(button => button.textContent === "pinned")).toBe(true);
  expect(selectedModelChipId({ enabled: true, engine: "codex", nativeModel: "gpt/6:pro" }, "openbox:codex")).toBe(id);
  expect(selectedModelChipId({ enabled: false, engine: "codex", nativeModel: "gpt/6:pro" }, "openai:gpt-5")).toBe("openai:gpt-5");
});

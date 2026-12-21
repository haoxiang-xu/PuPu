import { layoutChipRows } from "./model_chip_row";

test("wraps and centers rows like flex-wrap + justify-content: center", () => {
  const sizes = [{ w: 100, h: 30 }, { w: 120, h: 30 }, { w: 90, h: 30 }, { w: 60, h: 30 }];
  const { positions, height } = layoutChipRows(sizes, 340, 8);
  /* row 1: 100 + 8 + 120 + 8 + 90 = 326 → starts at (340 - 326) / 2 = 7 */
  expect(positions.slice(0, 3)).toEqual([
    { x: 7, y: 0 },
    { x: 115, y: 0 },
    { x: 243, y: 0 },
  ]);
  /* row 2: the 60px chip alone, centered, one row-gap below */
  expect(positions[3]).toEqual({ x: 140, y: 38 });
  expect(height).toBe(68);
});

test("waits until every slot and the container are measured", () => {
  expect(layoutChipRows([{ w: 10, h: 10 }, undefined], 300)).toBeNull();
  expect(layoutChipRows([{ w: 10, h: 10 }], 0)).toBeNull();
});

describe("chip slots inside a hidden chat", () => {
  const React = require("react");
  const { render, screen } = require("@testing-library/react");
  const ModelChipRow = require("./model_chip_row").default;
  const chips = [
    { id: "openai:gpt-6.1-sol", label: "gpt-6.1-sol", provider: "openai" },
    { id: "gemini:gemini-3.8-flash", label: "gemini-3.8-flash", provider: "gemini" },
  ];
  const renderRow = () =>
    render(
      <div data-testid="hidden-chat" style={{ visibility: "hidden" }}>
        <ModelChipRow
          chips={chips}
          selectedModelId={chips[0].id}
          onTogglePin={() => {}}
          renderChip={(chip) => <button type="button">{chip.label}</button>}
        />
      </div>,
    );
  const slotOf = (label) => screen.getByText(label).parentElement.parentElement;

  afterEach(() => jest.restoreAllMocks());

  test("a placed chip inherits visibility, so it stays hidden while Teams is showing", () => {
    /* jsdom has no layout: give the row and the chips a size so they place */
    jest.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    jest.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(120);
    jest.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(30);
    renderRow();
    for (const chip of chips) {
      const slot = slotOf(chip.label);
      expect(slot.style.transform).not.toBe("translate(0px, 0px) scale(1)");
      expect(slot.style.visibility).toBe("");
      expect(getComputedStyle(slot).visibility).toBe("hidden");
    }
  });

  test("an unplaced chip is still hidden on its own", () => {
    renderRow();
    expect(slotOf(chips[0].label).style.visibility).toBe("hidden");
  });
});

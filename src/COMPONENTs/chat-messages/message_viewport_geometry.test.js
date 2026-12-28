import {
  computeEffectiveViewportHeight,
  computeLandingTop,
  stepTargetIndex,
} from "./message_viewport_geometry";

describe("message_viewport_geometry", () => {
  it("subtracts the bottom inset from center landing only", () => {
    expect(
      computeLandingTop({
        offsetTop: 1000,
        within: 150,
        align: "center",
        viewportHeight: 400,
        bottomInset: 32,
      }),
    ).toBe(966);

    expect(
      computeLandingTop({
        offsetTop: 1000,
        align: "top",
        viewportHeight: 400,
        bottomInset: 32,
      }),
    ).toBe(988);
  });

  it("clamps effective viewport height at zero", () => {
    expect(computeEffectiveViewportHeight(24, 32)).toBe(0);
  });
});

describe("stepTargetIndex", () => {
  const entries = [[5, 1000], [6, 1300], [7, 1700]];
  it("steps back past the first drawn message into the undrawn ones", () => {
    expect(stepTargetIndex({ entries, scrollTop: 900, direction: -1, count: 20 })).toBe(4);
  });
  it("steps on from the last drawn message", () => {
    expect(stepTargetIndex({ entries, scrollTop: 1750, direction: 1, count: 20 })).toBe(8);
  });
  it("returns -1 past either end of the list", () => {
    expect(stepTargetIndex({ entries: [[0, 28]], scrollTop: 0, direction: -1, count: 1 })).toBe(-1);
    expect(stepTargetIndex({ entries: [[0, 28]], scrollTop: 0, direction: 1, count: 1 })).toBe(-1);
  });
});

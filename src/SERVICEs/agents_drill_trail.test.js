import React from "react";
import { act, render } from "@testing-library/react";
import {
  DRILL_TRAIL_RELEASE_MS,
  clearAgentsDrillTrail,
  resetAgentsDrillTrail,
  drillTrailCrumbs,
  getAgentsDrillTrail,
  setAgentsDrillTrail,
  subscribeAgentsDrillTrail,
  usePublishAgentsDrillTrail,
} from "./agents_drill_trail";

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  resetAgentsDrillTrail();
  jest.useRealTimers();
});
const release = () => act(() => { jest.advanceTimersByTime(DRILL_TRAIL_RELEASE_MS); });

test("one editor cannot clear a trail another one published", () => {
  const a = {};
  const b = {};
  setAgentsDrillTrail(a, [{ key: "drill-0", label: "A", depth: null }], jest.fn());
  setAgentsDrillTrail(b, [{ key: "drill-0", label: "B", depth: null }], jest.fn());
  clearAgentsDrillTrail(a);
  release();
  expect(getAgentsDrillTrail().segments[0].label).toBe("B");
  clearAgentsDrillTrail(b);
  release();
  expect(getAgentsDrillTrail()).toBeNull();
});

test("a published trail becomes crumbs: icon and name, and a click on a graph left behind goes back to it", () => {
  const navigate = jest.fn();
  function Editor({ segments }) {
    usePublishAgentsDrillTrail(segments, navigate);
    return null;
  }
  const segments = [
    { key: "drill-0", label: "Reviewer", depth: 0, presentation: null, ariaLabel: "Back to Reviewer" },
    { key: "drill-1", label: "Summarizer", depth: null, icon: "bot", hint: "Esc" },
  ];
  const view = render(<Editor segments={segments} />);
  const crumbs = drillTrailCrumbs(getAgentsDrillTrail());
  expect(crumbs.map((crumb) => [crumb.key, crumb.label, crumb.showLabel])).toEqual([
    ["drill-0", "Reviewer", true],
    ["drill-1", "Summarizer", true],
  ]);
  expect(crumbs[0].presentation).toBeNull();
  expect(crumbs[1].icon).toBe("bot");
  expect(crumbs[1].onClick).toBeUndefined();
  act(() => crumbs[0].onClick());
  expect(navigate).toHaveBeenCalledWith(0);
  /* Nothing drilled is no trail; leaving takes it back. */
  view.rerender(<Editor segments={[]} />);
  release();
  expect(getAgentsDrillTrail()).toBeNull();
  view.rerender(<Editor segments={segments} />);
  view.unmount();
  release();
  expect(getAgentsDrillTrail()).toBeNull();
});

test("switching editors swaps the trail in place: it never passes through no trail", () => {
  const seen = [];
  const unsubscribe = require("./agents_drill_trail").subscribeAgentsDrillTrail(() => {
    const now = getAgentsDrillTrail();
    seen.push(now ? now.segments[0].label : null);
  });
  function Editor({ label }) {
    usePublishAgentsDrillTrail([{ key: "drill-0", label, depth: null }], jest.fn());
    return null;
  }
  /* One Agent's editor unmounts, the next mounts a moment later. */
  const first = render(<Editor label="Explore" />);
  first.unmount();
  act(() => { jest.advanceTimersByTime(30); });
  render(<Editor label="Default" />);
  release();
  expect(seen).toEqual(["Explore", "Default"]);
  unsubscribe();
});

test("a trail nobody replaces leaves after the hold", () => {
  const owner = {};
  setAgentsDrillTrail(owner, [{ key: "drill-0", label: "A", depth: null }], jest.fn());
  clearAgentsDrillTrail(owner);
  expect(getAgentsDrillTrail()).not.toBeNull();
  act(() => { jest.advanceTimersByTime(DRILL_TRAIL_RELEASE_MS - 1); });
  expect(getAgentsDrillTrail()).not.toBeNull();
  act(() => { jest.advanceTimersByTime(1); });
  expect(getAgentsDrillTrail()).toBeNull();
});

describe("while the editor reads the next graph (#620)", () => {
  const first = [{ key: "drill-0", label: "Default", depth: null, icon: "bot" }];
  const next = [{ key: "drill-0", label: "Explore", depth: null, icon: "bot" }];
  function Editor({ segments, loading }) {
    usePublishAgentsDrillTrail(segments, jest.fn(), { hold: loading });
    return null;
  }

  test("a slow read keeps the trail up instead of letting it go and bringing it back", () => {
    const seen = [];
    const view = render(<Editor segments={first} loading={false} />);
    const unsubscribe = subscribeAgentsDrillTrail(() => seen.push(getAgentsDrillTrail()));
    view.rerender(<Editor segments={[]} loading />);
    /* Much longer than the hold for a trail that goes. */
    act(() => { jest.advanceTimersByTime(DRILL_TRAIL_RELEASE_MS * 5); });
    expect(getAgentsDrillTrail().segments[0].label).toBe("Default");
    view.rerender(<Editor segments={next} loading={false} />);
    expect(getAgentsDrillTrail().segments[0].label).toBe("Explore");
    /* It went straight from one to the other, never through nothing. */
    expect(seen.every((value) => value !== null)).toBe(true);
    unsubscribe();
  });

  test("a new editor reading its graph takes over the trail an old one left, so a failed read still clears it", () => {
    const old = render(<Editor segments={first} loading={false} />);
    old.unmount();
    const fresh = render(<Editor segments={[]} loading />);
    act(() => { jest.advanceTimersByTime(DRILL_TRAIL_RELEASE_MS * 5); });
    expect(getAgentsDrillTrail().segments[0].label).toBe("Default");
    /* The read failed: nothing to show, nothing being read. */
    fresh.rerender(<Editor segments={[]} loading={false} />);
    release();
    expect(getAgentsDrillTrail()).toBeNull();
  });
});

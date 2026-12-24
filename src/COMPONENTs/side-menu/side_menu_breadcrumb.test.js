import { act, fireEvent, render, screen } from "@testing-library/react";
import SideMenuBreadcrumb, { crumbPath } from "./side_menu_breadcrumb";

jest.mock("../../BUILTIN_COMPONENTs/icon/icon", () => () => <span />);

const vertices = (path) =>
  [...path.matchAll(/Q([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);

test("a crumb that opens the trail is square on the left and pointed on the right", () => {
  const v = vertices(crumbPath(40, { notch: false, point: true }));
  expect(v).toEqual([[0, 0], [30.9, 0], [40, 13], [30.9, 26], [0, 26]]);
});

test("one that ends the trail is notched on the left and square on the right", () => {
  const v = vertices(crumbPath(40, { notch: true, point: false }));
  expect(v).toEqual([[0, 0], [40, 0], [40, 26], [0, 26], [9.1, 13]]);
});

test("halfway through growing, the tip sits halfway out", () => {
  const v = vertices(crumbPath(40, { notch: false, point: 0.5 }));
  expect(v).toEqual([[0, 0], [35.45, 0], [40, 13], [35.45, 26], [0, 26]]);
  expect(vertices(crumbPath(40, { notch: false, point: 0 }))).toHaveLength(4);
});

test("every corner is rounded, the sharp notch edges by less than the square ones", () => {
  const path = crumbPath(40, { notch: true, point: true });
  expect((path.match(/Q/g) || []).length).toBe(6);
  /* the curve into the top-left (sharp) corner starts closer to it than the
     one into the top-right (square) corner does */
  const start = path.match(/^M([\d.]+) ([\d.]+)/);
  const sharpCut = Math.hypot(Number(start[1]), Number(start[2]));
  expect(sharpCut).toBeGreaterThan(0);
  expect(sharpCut).toBeLessThan(4.5);
});

test("the tip is a little blunter than a right angle, about 110 degrees", () => {
  const [, shoulder, tip, lower] = vertices(crumbPath(40, { notch: false, point: true }));
  const a = [shoulder[0] - tip[0], shoulder[1] - tip[1]];
  const b = [lower[0] - tip[0], lower[1] - tip[1]];
  const angle =
    (Math.acos((a[0] * b[0] + a[1] * b[1]) / (Math.hypot(...a) * Math.hypot(...b))) * 180) /
    Math.PI;
  expect(angle).toBeCloseTo(110, 0);
});

test("like a button: no block at rest, it shows on hover and goes on leave; where you are has none", () => {
  render(
    <SideMenuBreadcrumb
      crumbs={[
        { key: "home", icon: "home_door", label: "Home", onClick: jest.fn() },
        { key: "agents", icon: "bot", label: "Agents" },
      ]}
    />,
  );
  const home = screen.getByTestId("side-menu-crumb-home");
  const shape = screen.getByTestId("side-menu-crumb-home-shape");
  expect(shape.dataset.shown).toBe("false");
  expect(shape.style.opacity).toBe("0");
  fireEvent.mouseEnter(home);
  expect(shape.dataset.shown).toBe("true");
  expect(shape.style.transform).toBe("scale(1)");
  fireEvent.mouseDown(home);
  /* 2px in on every side, like a Button's block */
  const w = Number(shape.getAttribute("width"));
  expect(shape.style.transform).toBe(`scale(${1 - 4 / w}, ${1 - 4 / 26})`);
  fireEvent.mouseUp(home);
  fireEvent.mouseLeave(home);
  expect(shape.dataset.shown).toBe("false");
  expect(screen.queryByTestId("side-menu-crumb-agents-shape")).toBeNull();
});

test("the current page has the stronger block and a visible label", () => {
  render(
    <SideMenuBreadcrumb
      isDark
      crumbs={[
        { key: "home", icon: "home_door", label: "Home", onClick: jest.fn() },
        { key: "agents", icon: "bot", label: "Agents" },
      ]}
    />,
  );
  const fill = (key) =>
    screen.getByTestId(`side-menu-crumb-${key}-rest`).querySelector("path").getAttribute("fill");
  expect(fill("home")).toContain("var(--pupu-crumb,");
  expect(fill("agents")).toContain("var(--pupu-crumb-current,");
  expect(screen.getByTestId("side-menu-crumb-agents-label")).toHaveTextContent("Agents");
});

describe("a crumb joining or leaving the trail", () => {
  const home = { key: "home", icon: "home_door", label: "Home", onClick: () => {} };
  const agents = { key: "agents", icon: "bot", label: "Agents" };
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("what is there on first paint does not animate", () => {
    render(<SideMenuBreadcrumb crumbs={[home, agents]} />);
    expect(screen.getByTestId("side-menu-crumb-agents-slot").dataset.phase).toBe("idle");
  });

  test("a new one starts off to the right and faded, then snaps on with an overshooting curve", () => {
    const { rerender } = render(<SideMenuBreadcrumb crumbs={[home]} />);
    rerender(<SideMenuBreadcrumb crumbs={[home, agents]} />);
    const slot = screen.getByTestId("side-menu-crumb-agents-slot");
    expect(slot.dataset.phase).toBe("enter");
    expect(slot.style.opacity).toBe("0");
    expect(slot.style.transform).toBe("translateX(18px)");
    expect(screen.getByTestId("side-menu-crumb-home").dataset.point).toBe("true");
    act(() => {
      jest.advanceTimersByTime(50);
    });
    expect(slot.dataset.phase).toBe("idle");
    expect(slot.style.opacity).toBe("1");
    expect(slot.style.transform).toBe("translateX(0)");
    expect(slot.style.transition).toContain("cubic-bezier(0.34, 1.56, 0.64, 1)");
  });

  test("one that leaves slides back out, then is gone and the trail closes", () => {
    const { rerender } = render(<SideMenuBreadcrumb crumbs={[home, agents]} />);
    rerender(<SideMenuBreadcrumb crumbs={[home]} />);
    const slot = screen.getByTestId("side-menu-crumb-agents-slot");
    expect(slot.dataset.phase).toBe("exit");
    expect(slot.style.pointerEvents).toBe("none");
    expect(slot.style.opacity).toBe("0");
    expect(slot).toHaveAttribute("aria-hidden", "true");
    act(() => {
      jest.advanceTimersByTime(200);
    });
    expect(screen.queryByTestId("side-menu-crumb-agents-slot")).toBeNull();
    expect(screen.getByTestId("side-menu-crumb-home").dataset.point).toBe("false");
  });

  test("the crumb before grows its point out of its square end, and squares off again", () => {
    const { rerender } = render(<SideMenuBreadcrumb crumbs={[home]} />);
    const homeButton = screen.getByTestId("side-menu-crumb-home");
    expect(homeButton).toHaveTextContent("Home");
    /* Home sheds its label when it becomes a parent. Track just the
       point's padding, independent of that content change. */
    const square = homeButton.style.paddingRight;
    rerender(<SideMenuBreadcrumb crumbs={[home, agents]} />);
    expect(homeButton).not.toHaveTextContent("Home");
    expect(homeButton.dataset.point).toBe("true");
    /* not there yet: it grows over a few frames */
    expect(homeButton.style.paddingRight).toBe(square);
    act(() => {
      jest.advanceTimersByTime(100);
    });
    const mid = parseFloat(homeButton.style.paddingRight);
    expect(mid).toBeGreaterThan(parseFloat(square));
    act(() => {
      jest.advanceTimersByTime(400);
    });
    const full = parseFloat(homeButton.style.paddingRight);
    expect(full).toBeGreaterThan(mid);
    /* and back, together with the leaving crumb */
    rerender(<SideMenuBreadcrumb crumbs={[home]} />);
    expect(homeButton.dataset.point).toBe("false");
    act(() => {
      jest.advanceTimersByTime(500);
    });
    expect(homeButton.style.paddingRight).toBe(square);
  });

  test("a fresh array with the same crumbs changes nothing", () => {
    const { rerender } = render(<SideMenuBreadcrumb crumbs={[home, agents]} />);
    rerender(<SideMenuBreadcrumb crumbs={[{ ...home }, { ...agents }]} />);
    expect(screen.getByTestId("side-menu-crumb-agents-slot").dataset.phase).toBe("idle");
  });
});

test("every crumb marks its icon, which is what its tooltip points at", () => {
  const trail = [
    { key: "home", icon: "home", label: "Home", onClick: () => {} },
    { key: "agents", icon: "agents", label: "Agents" },
  ];
  render(<SideMenuBreadcrumb crumbs={trail} />);
  trail.forEach(({ key }) => {
    const crumb = screen.getByTestId(`side-menu-crumb-${key}`);
    expect(crumb.querySelectorAll("[data-crumb-icon]")).toHaveLength(1);
  });
});

describe("the Agents editor's drill path, after Agents", () => {
  const home = { key: "home", icon: "home_door", label: "Home", onClick: () => {} };
  const agents = { key: "agents", icon: "bot", label: "Agents" };

  test("each graph is its icon and its name; a graph left behind leads back, where you are does not", () => {
    const back = jest.fn();
    render(
      <SideMenuBreadcrumb
        crumbs={[
          home,
          agents,
          { key: "drill-0", label: "Reviewer", presentation: null, showLabel: true, ariaLabel: "Back to Reviewer", onClick: back },
          { key: "drill-1", label: "A very long subagent name that will not fit", icon: "bot", showLabel: true, hint: "Esc to go up" },
        ]}
      />,
    );
    expect(screen.getByTestId("side-menu-crumb-drill-0-avatar")).toHaveAttribute("data-agent-variant", "glyph");
    expect(screen.getByTestId("side-menu-crumb-drill-0-label")).toHaveTextContent("Reviewer");
    const label = screen.getByTestId("side-menu-crumb-drill-1-label");
    expect(label.style.fontWeight).toBe(screen.getByTestId("side-menu-crumb-drill-0-label").style.fontWeight);
    expect(label.style.fontWeight).toBe(document.querySelector("[data-crumb-ruler]").style.fontWeight);
    expect(label).toHaveTextContent("A very long subagent name that will not fit");
    /* A long name ends in an ellipsis rather than pushing the trail out. */
    expect(label.style.textOverflow).toBe("ellipsis");
    expect(label.style.maxWidth).toBe("140px");
    fireEvent.click(screen.getByRole("button", { name: "Back to Reviewer" }));
    expect(back).toHaveBeenCalledTimes(1);
    const here = screen.getByTestId("side-menu-crumb-drill-1");
    expect(here).toHaveAttribute("aria-current", "page");
    expect(here).toHaveAttribute("aria-disabled", "true");
  });
});

describe("a trail fitted to the available space", () => {
  const original = global.ResizeObserver;
  let width;
  let resize;
  beforeEach(() => {
    width = 640;
    const rect = HTMLElement.prototype.getBoundingClientRect;
    jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      if (this.tagName === "NAV") return { width };
      if (this.hasAttribute("data-crumb-ruler")) return { width: this.textContent.length * 7 };
      return rect.call(this);
    });
    global.ResizeObserver = class {
      constructor(fn) { this.fn = fn; }
      observe(node) { if (node.tagName === "NAV") resize = this.fn; }
      disconnect() {}
    };
  });
  afterEach(() => {
    global.ResizeObserver = original;
    jest.restoreAllMocks();
  });
  const makeTrail = () => ["Home", "Agent Builder", "Review", "Editor", "Child", "Leaf"].map(
    (label, i) => ({ key: i === 0 ? "home" : String(i), label, icon: "bot", onClick: jest.fn() }),
  );
  const setWidth = (next) => act(() => { width = next; resize(); });

  test("fold middle links first, then shorten the app, then fold it too", () => {
    const trail = makeTrail();
    render(<SideMenuBreadcrumb crumbs={trail} />);
    expect(screen.getByTestId("side-menu-crumb-1-label")).toHaveTextContent("Agent Builder");
    setWidth(345);
    const nav = screen.getByRole("navigation");
    expect(nav.style.webkitAppRegion).toBeFalsy();
    expect(screen.getByTestId("side-menu-crumb-home-slot").style.pointerEvents).toBe("auto");
    expect(nav).toHaveTextContent("Agent Builder");
    expect(nav).toHaveTextContent("Child");
    expect(nav).not.toHaveTextContent("Review");
    setWidth(255);
    expect(nav).toHaveTextContent("Child");
    setWidth(180);
    expect(screen.getByTestId("side-menu-crumb-1")).toHaveAccessibleName("Agent Builder");
    expect(nav).not.toHaveTextContent("Agent Builder");
    setWidth(144);
    expect(nav).toHaveTextContent("Leaf");
    expect(screen.getByTestId("side-menu-crumb-home")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getByRole("menu")).toHaveTextContent("Agent Builder");
    setWidth(640);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(nav).toHaveTextContent("Editor");
  });

  test("portal keeps the original actions, keyboard focus and outside dismissal", () => {
    width = 180;
    const trail = makeTrail();
    render(<SideMenuBreadcrumb crumbs={trail} />);
    const trigger = screen.getByRole("button", { expanded: false });
    fireEvent.click(trigger);
    expect(screen.getByRole("navigation")).not.toContainElement(screen.getByRole("menu"));
    expect(screen.getByRole("menuitem", { name: "Review" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Review" }), { key: "ArrowUp" });
    expect(screen.getByRole("menuitem", { name: "Child" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Child" }), { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Review" }), { key: "Enter" });
    expect(trail[2].onClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Review" }), { key: "Escape" });
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "Editor" }));
    expect(trail[3].onClick).toHaveBeenCalledTimes(1);
  });
});

describe("a crumb that leaves and comes back under the same key", () => {
  test("never leaves an invisible copy in the trail", () => {
    jest.useFakeTimers();
    const home = { key: "home", icon: "home_door", label: "Home", onClick: () => {} };
    const at = (label) => [home, { key: "drill-0", icon: "bot", label, showLabel: true }];
    const agents = [home, { key: "agents", icon: "bot", label: "Agents" }];
    const { rerender, container } = render(<SideMenuBreadcrumb crumbs={at("Default")} isDark />);
    /* Switching Agents quickly passes through the page label each time. */
    ["Other", "Default", "Other", "Default"].forEach((label) => {
      act(() => { rerender(<SideMenuBreadcrumb crumbs={agents} isDark />); });
      act(() => { rerender(<SideMenuBreadcrumb crumbs={at(label)} isDark />); });
    });
    act(() => { jest.runAllTimers(); });
    const slots = container.querySelectorAll('[data-testid="side-menu-crumb-drill-0-slot"]');
    expect(slots).toHaveLength(1);
    expect(container.querySelectorAll('[data-phase="exit"]')).toHaveLength(0);
    expect(screen.getByTestId("side-menu-crumb-drill-0-label")).toHaveTextContent("Default");
    jest.useRealTimers();
  });
});

describe("a crumb that leaves really slides out (#620)", () => {
  const home = { key: "home", icon: "home_door", label: "Home", onClick: () => {} };
  const agents = { key: "agents", icon: "bot", label: "Agents", onClick: () => {} };
  const graph = (key, label) => ({ key, icon: "bot", label, showLabel: true });
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("it keeps the node it had, so its slide plays from where it is instead of blinking out", () => {
    const { rerender } = render(<SideMenuBreadcrumb crumbs={[home, agents]} />);
    const before = screen.getByTestId("side-menu-crumb-agents-slot");
    rerender(<SideMenuBreadcrumb crumbs={[home]} />);
    const leaving = screen.getByTestId("side-menu-crumb-agents-slot");
    expect(leaving).toBe(before);
    expect(leaving.dataset.phase).toBe("exit");
    expect(leaving.style.transition).toContain("0.18s");
  });

  test("it is lifted out of the row, so one taking its place lands there and never jumps back", () => {
    const { rerender } = render(
      <SideMenuBreadcrumb crumbs={[home, agents, graph("a", "Default")]} />,
    );
    rerender(<SideMenuBreadcrumb crumbs={[home, agents, graph("b", "Explore")]} />);
    const leaving = screen.getByTestId("side-menu-crumb-a-slot");
    const entering = screen.getByTestId("side-menu-crumb-b-slot");
    expect(leaving.dataset.phase).toBe("exit");
    expect(leaving.style.position).toBe("absolute");
    expect(entering.dataset.phase).toBe("enter");
    expect(entering.style.position).toBe("relative");
    /* In the row, the new crumb follows Agents directly. */
    const row = [...screen.getByTestId("side-menu-breadcrumb").children].filter(
      (slot) => slot.style.position !== "absolute",
    );
    expect(row.map((slot) => slot.dataset.testid)).toEqual([
      "side-menu-crumb-home-slot",
      "side-menu-crumb-agents-slot",
      "side-menu-crumb-b-slot",
    ]);
    /* It goes with the shape it had: it ended the trail, so no point. */
    expect(screen.getByTestId("side-menu-crumb-a").dataset.point).toBe("false");
    act(() => {
      jest.advanceTimersByTime(200);
    });
    expect(screen.queryByTestId("side-menu-crumb-a-slot")).toBeNull();
  });
});

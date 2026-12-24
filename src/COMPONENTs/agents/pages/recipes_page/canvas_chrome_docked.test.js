import React, { useState } from "react";
import { createPortal } from "react-dom";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { DETAIL_HANDLE_ACTIVE_HEIGHT, DETAIL_INSET, DETAIL_RADIUS, DetailChromeContext, FloatingDetailShell } from "./canvas_chrome";
import { NavigationContext } from "../../../../CONTAINERs/config/context";
import PanelHeader from "./detail_panel/panel_header";
import { HOVER_ACTIVATE_DELAY_MS } from "./panel_resize_handle";

if (!global.ResizeObserver) global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

const shell = (open, slot, onClose, appMode = "agents", children = <button type="button">field</button>, onOpen) => (
  <NavigationContext.Provider value={{ agentsDetailSlot: slot, appMode }}>
    <div data-testid="canvas">
      <FloatingDetailShell
        isDark={false}
        open={open}
        width={320}
        minWidth={300}
        resizing={false}
        testId="detail-shell"
        onClose={onClose}
        onOpen={onOpen}
        handle={{ testId: "detail-handle", pillTestId: "detail-pill", onDragStart() {}, onDrag() {}, onDragEnd() {} }}
      >
        {children}
      </FloatingDetailShell>
    </div>
  </NavigationContext.Provider>
);

test("switching to Chat hides the docked inspector and its popover without losing the draft", () => {
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  try {
    function Builder({ mode }) {
      const [draft, setDraft] = useState("");
      return shell(true, slot, undefined, mode, <>
        <input aria-label="Draft field" value={draft} onChange={(event) => setDraft(event.target.value)} />
        {createPortal(<div data-testid="inspector-popover">Picker</div>, document.body)}
      </>);
    }
    const { rerender } = render(<Builder mode="agents" />);
    const field = screen.getByRole("textbox", { name: "Draft field" });
    fireEvent.change(field, { target: { value: "unsaved draft" } });
    const panel = screen.getByTestId("detail-shell");
    const popover = screen.getByTestId("inspector-popover");
    expect(panel).toBeVisible();
    expect(popover).toBeVisible();

    rerender(<Builder mode="chat" />);
    expect(panel).not.toBeInTheDocument();
    expect(popover).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Draft field" })).toBeNull();

    rerender(<Builder mode="agents" />);
    expect(screen.getByRole("textbox", { name: "Draft field" })).toHaveValue("unsaved draft");
  } finally {
    slot.remove();
  }
});

test.each(["teams", "store"])("switching to %s also removes the docked inspector and its popover", (mode) => {
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  try {
    function Builder({ mode: current }) {
      const [draft, setDraft] = useState("");
      return shell(true, slot, undefined, current, <>
        <input aria-label="Draft field" value={draft} onChange={(event) => setDraft(event.target.value)} />
        {createPortal(<div data-testid="inspector-popover">Picker</div>, document.body)}
      </>);
    }
    const { rerender } = render(<Builder mode="agents" />);
    fireEvent.change(screen.getByRole("textbox", { name: "Draft field" }), { target: { value: "unsaved draft" } });
    expect(screen.getByTestId("inspector-popover")).toBeVisible();

    rerender(<Builder mode={mode} />);
    expect(screen.queryByTestId("detail-shell")).toBeNull();
    expect(screen.queryByTestId("inspector-popover")).toBeNull();

    rerender(<Builder mode="agents" />);
    expect(screen.getByRole("textbox", { name: "Draft field" })).toHaveValue("unsaved draft");
  } finally {
    slot.remove();
  }
});

test("with the shell's anchor present, the panel is a rounded side menu one ring inside the window", () => {
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  render(shell(true, slot));

  const panel = screen.getByTestId("detail-shell");
  expect(slot.contains(panel)).toBe(true);
  expect(screen.getByTestId("canvas").contains(panel)).toBe(false);
  expect(panel.dataset.docked).toBe("true");
  /* 8px inside the window's top, right and bottom, with 14px corners;
     controls share the header row without a second blank band. */
  expect([DETAIL_INSET, DETAIL_RADIUS]).toEqual([8, 14]);
  expect(panel.style.top).toBe("8px");
  expect(screen.getByTestId("detail-shell-band").style.position).toBe("absolute");
  expect(screen.getByTestId("detail-shell-band").style.height).toBe("24px");
  /* first the frost layer under the content, then the band: the panel
     itself carries no backdrop filter, so a frosted control inside it (the
     Test panel's composer) still blurs what passes behind it */
  expect(panel.firstChild).toBe(screen.getByTestId("detail-shell-glass"));
  expect(panel.firstChild.nextSibling).toBe(screen.getByTestId("detail-shell-band"));
  expect(panel.getAttribute("style")).not.toContain("backdrop-filter");
  expect(screen.getByTestId("detail-shell-glass").style.zIndex).toBe("-1");
  expect(panel.style.bottom).toBe("8px");
  expect(panel.style.right).toBe("8px");
  expect(panel.style.borderRadius).toBe("14px");
  expect(panel.style.overflow).toBe("hidden");
  expect(slot.contains(screen.getByTestId("detail-handle"))).toBe(true);
  slot.remove();
});

test("its resize handle sits inside the panel like the left side menu's, over the full height", () => {
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  render(shell(true, slot));
  const handle = screen.getByTestId("detail-handle");
  /* the panel's whole height, title bar band included, so the pill is
     centred on the panel */
  expect(handle.style.top).toBe("8px");
  expect(handle.style.bottom).toBe("8px");
  /* its 12px hit area ends at the panel's inner edge, inside the panel
     (jsdom drops var(), so read the source value through the cssText) */
  expect(handle.getAttribute("style")).not.toContain("- 6px");
  slot.remove();
});

test("the macOS outside toggle closes the panel", () => {
  withPlatform("darwin", (slot) => {
    const onClose = jest.fn();
    render(shell(true, slot, onClose));
    const close = screen.getByTestId("detail-shell-close");
    expect(screen.getByTestId("detail-shell").contains(close)).toBe(false);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

test("a closed docked panel slides out and shuts itself", () => {
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  render(shell(false, slot));

  const panel = screen.getByTestId("detail-shell");
  /* out of the window entirely, inset included */
  expect(panel.getAttribute("style")).toContain("translateX(calc(100% + 8px))");
  expect(panel).toHaveAttribute("inert");
  expect(panel).toHaveAttribute("aria-hidden", "true");
  slot.remove();
});

test("without an anchor it stays the floating card inside the canvas", () => {
  render(shell(true, null));
  const panel = screen.getByTestId("detail-shell");
  expect(screen.getByTestId("canvas").contains(panel)).toBe(true);
  expect(panel.dataset.docked).toBeUndefined();
  expect(panel.style.borderRadius).toBe("10px");
});

test.each(["win32", "linux"])("the outside toggle clears the rendered window controls (%s)", (platform) => {
  const original = { osInfo: window.osInfo, runtime: window.runtime, windowStateAPI: window.windowStateAPI };
  window.osInfo = { platform };
  window.runtime = { isElectron: true };
  window.windowStateAPI = { windowStateEventHandler() {} };
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  try {
    render(shell(true, slot, () => {}));
    const toggle = screen.getByTestId("detail-shell-toggle");
    const controls = [screen.getByLabelText("Minimize"), screen.getByLabelText("Maximize"), screen.getAllByLabelText("Close")[0]];
    const controlRow = controls[0].parentElement;
    const buttonWidth = Number.parseFloat(controls[0].style.width);
    const gap = Number.parseFloat(controlRow.style.gap);
    const inset = platform === "linux" ? 12 : 10;
    const right = 25 + inset + 3 * buttonWidth + 2 * gap;
    expect(toggle.style.top).toBe("25px");
    expect(toggle.style.right).toBe(`${right}px`);
    expect(toggle.style.transform).toBe("translate(50%, -50%)");
    expect(screen.getByTestId("detail-shell").contains(toggle)).toBe(false);
    expect(toggle).toContainElement(screen.getByTestId("detail-shell-close"));
  } finally {
    slot.remove();
    window.osInfo = original.osInfo;
    window.runtime = original.runtime;
    window.windowStateAPI = original.windowStateAPI;
  }
});

test.each(["win32", "linux"])("the outside toggle closes and reopens the docked panel without losing its draft (%s)", (platform) => {
  const original = window.osInfo;
  window.osInfo = { platform };
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  const onOpen = jest.fn();
  const onClose = jest.fn();
  try {
    function Builder() {
      const [open, setOpen] = useState(false);
      const [draft, setDraft] = useState("");
      return shell(open, slot, () => { onClose(); setOpen(false); }, "agents", (
        <input aria-label="Builder draft" value={draft} onChange={(event) => setDraft(event.target.value)} />
      ), () => { onOpen(); setOpen(true); });
    }

    render(<Builder />);
    const panel = screen.getByTestId("detail-shell");
    expect(panel).toHaveAttribute("inert");
    expect(panel).toHaveAttribute("aria-hidden", "true");
    const closedToggle = screen.getByTestId("detail-shell-toggle");
    expect(panel.contains(closedToggle)).toBe(false);
    fireEvent.click(screen.getByTestId("detail-shell-open"));
    expect(screen.getByTestId("detail-shell-toggle")).toBe(closedToggle);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "Builder draft" })).toBeVisible();
    fireEvent.change(screen.getByRole("textbox", { name: "Builder draft" }), { target: { value: "unsaved builder draft" } });

    fireEvent.click(screen.getByTestId("detail-shell-close"));
    expect(screen.getByTestId("detail-shell-toggle")).toBe(closedToggle);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(panel).toHaveAttribute("inert");
    expect(screen.getByTestId("detail-shell-toggle")).toBe(closedToggle);
    fireEvent.click(screen.getByTestId("detail-shell-open"));
    expect(screen.getByTestId("detail-shell-toggle")).toBe(closedToggle);
    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("textbox", { name: "Builder draft" })).toHaveValue("unsaved builder draft");
  } finally {
    slot.remove();
    window.osInfo = original;
  }
});

test("a non-Electron presentation keeps the outside toggle at the window edge", () => {
  withPlatform("win32", (slot) => {
    render(shell(false, slot, () => {}, "agents", undefined, () => {}));
    expect(screen.getByTestId("detail-shell-toggle").style.right).toBe("25px");
  });
});

test("on macOS the toggle is one element at the right edge, outside the panel, open or closed", () => {
  const original = window.osInfo;
  window.osInfo = { platform: "darwin" };
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  const onOpen = jest.fn();
  const onClose = jest.fn();
  const view = render(shell(true, slot, onClose, "agents", undefined, onOpen));
  const toggle = screen.getByTestId("detail-shell-toggle");
  expect([toggle.style.top, toggle.style.right, toggle.style.transform]).toEqual(["25px", "25px", "translate(50%, -50%)"]);
  /* Not inside the sliding panel, so it does not travel with it. */
  expect(screen.getByTestId("detail-shell").contains(toggle)).toBe(false);
  fireEvent.click(screen.getByTestId("detail-shell-close"));
  expect(onClose).toHaveBeenCalledTimes(1);
  view.rerender(shell(false, slot, onClose, "agents", undefined, onOpen));
  /* The same element, still in place; only its glyph changed. */
  expect(screen.getByTestId("detail-shell-toggle")).toBe(toggle);
  expect(screen.queryByTestId("detail-shell-close")).toBeNull();
  fireEvent.click(screen.getByTestId("detail-shell-open"));
  expect(onOpen).toHaveBeenCalledTimes(1);
  slot.remove();
  window.osInfo = original;
});

test("the resize handle slides with the panel instead of appearing at its place", () => {
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  const view = render(shell(true, slot, () => {}));
  const handle = screen.getByTestId("detail-handle");
  expect(handle.style.transform).toBe("translateX(0)");
  expect(handle.style.transition).toContain("transform");
  view.rerender(shell(false, slot, () => {}));
  expect(screen.getByTestId("detail-handle").getAttribute("style")).toMatch(/translateX\(calc\(var\([^)]*\) \+ 8px\)\)/);
  slot.remove();
});

const withPlatform = (platform, run) => {
  const original = window.osInfo;
  window.osInfo = { platform };
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  try { run(slot); } finally { slot.remove(); window.osInfo = original; }
};
function TitleRowProbe() {
  const titleRow = React.useContext(DetailChromeContext);
  return <span data-testid="title-row">{titleRow ? `in-row:${titleRow.toggleReserve}` : "below"}</span>;
}

test.each(["win32", "linux"])("the open header keeps native dragging away from its window actions (%s)", (platform) => {
  const originalRuntime = window.runtime;
  const originalAPI = window.windowStateAPI;
  const sendAction = jest.fn();
  window.runtime = { isElectron: true };
  window.windowStateAPI = { windowStateEventHandler: sendAction };
  try {
    withPlatform(platform, (slot) => {
      render(shell(true, slot, () => {}, "agents", (
        <PanelHeader icon="play" title="Test" subtitle="Workflow" isDark={false}
          toggleRowAction={<button type="button">Run</button>} />
      )));
      const header = screen.getByTestId("recipe-detail-panel-header");
      // Native drag regions ignore DOM hit testing and z-index: a later
      // full-header drag rectangle must not restore dragging over buttons.
      expect(header.style.WebkitAppRegion).toBe("no-drag");
      const dragBoxes = [...header.querySelectorAll("div")].filter((node) => node.style.WebkitAppRegion === "drag");
      expect(dragBoxes).toHaveLength(2);
      dragBoxes.forEach((node) => expect(node.querySelector("button")).toBeNull());
      expect(screen.getByTestId("recipe-detail-panel-header-toggle-row-action").style.WebkitAppRegion).toBe("no-drag");
      const panel = within(screen.getByTestId("detail-shell"));
      ["Minimize", "Maximize", "Close"].forEach((name) => fireEvent.click(panel.getByRole("button", { name, exact: true })));
      expect(sendAction.mock.calls.map(([action]) => action)).toEqual(["minimize", "maximize", "close"]);
    });
  } finally {
    window.runtime = originalRuntime;
    window.windowStateAPI = originalAPI;
  }
});

test("on macOS the node header takes the title bar's row: no band, and the header is told to keep clear of the toggle", () => {
  withPlatform("darwin", (slot) => {
    render(shell(true, slot, () => {}, "agents", <TitleRowProbe />, () => {}));
    expect(screen.getByTestId("detail-shell-band").style.height).toBe("0px");
    expect(screen.getByTestId("title-row")).toHaveTextContent("in-row:44");
  });
});

test.each([["win32", 52], ["linux", 44]])("the docked header shares the top row without a blank band in browser presentation (%s)", (platform, reserve) => {
  withPlatform(platform, (slot) => {
    render(shell(true, slot, () => {}, "agents", <TitleRowProbe />));
    expect(screen.getByTestId("detail-shell-band").style.position).toBe("absolute");
    expect(screen.getByTestId("detail-shell-band").style.height).toBe("24px");
    expect(screen.getByTestId("title-row")).toHaveTextContent(`in-row:${reserve}`);
  });
});

test("the macOS toggle keeps its centre but sits on a smaller 24px backing with 9px corners, concentric with the panel's 14px", () => {
  withPlatform("darwin", (slot) => {
    render(shell(true, slot, () => {}, "agents", undefined, () => {}));
    const toggle = screen.getByTestId("detail-shell-toggle");
    expect([toggle.style.top, toggle.style.right]).toEqual(["25px", "25px"]);
    const button = screen.getByTestId("detail-shell-close");
    expect(button.style.padding).toBe("4.5px 4.5px");
    expect(button.style.borderRadius).toBe("9px");
  });
});

test("closed, the macOS toggle goes back to the stock backing, the same as the left side menu's", () => {
  withPlatform("darwin", (slot) => {
    render(shell(false, slot, () => {}, "agents", undefined, () => {}));
    const button = screen.getByTestId("detail-shell-open");
    expect(button.style.padding).not.toBe("4.5px 4.5px");
    expect(button.style.borderRadius).not.toBe("9px");
  });
});

test.each(["win32", "linux"])("a docked shell without callbacks has no dead toggle (%s)", (platform) => {
  withPlatform(platform, (slot) => {
    render(shell(false, slot));
    expect(screen.queryByTestId("detail-shell-toggle")).toBeNull();
  });
});

test("the docked grab bar, hovered, runs nearly the panel's height but stays clear of its rounded corners", () => {
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  render(shell(true, slot));
  /* the 14px corner plus 10px clear at each end */
  expect(DETAIL_HANDLE_ACTIVE_HEIGHT).toBe("calc(100% - 48px)");
  jest.useFakeTimers();
  fireEvent.mouseEnter(screen.getByTestId("detail-handle"));
  act(() => {
    jest.advanceTimersByTime(HOVER_ACTIVATE_DELAY_MS);
  });
  expect(screen.getByTestId("detail-pill").style.height).toBe("calc(100% - 48px)");
  jest.useRealTimers();
  slot.remove();
});

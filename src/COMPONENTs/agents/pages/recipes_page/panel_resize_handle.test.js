import React from "react";
import { render, fireEvent, act, screen } from "@testing-library/react";
import PanelResizeHandle, { HOVER_ACTIVATE_DELAY_MS } from "./panel_resize_handle";

const ACTIVE = "rgb(74, 91, 216)";
const REST = "rgba(0, 0, 0, 0.1)";

const mountHandle = (props = {}) => {
  const view = render(
    <div style={{ position: "relative", height: 400 }}>
      <PanelResizeHandle
        testId="handle"
        pillTestId="pill"
        isDark={false}
        onDrag={() => {}}
        {...props}
      />
    </div>,
  );
  return {
    unmount: view.unmount,
    handle: screen.getByTestId("handle"),
    pill: screen.getByTestId("pill"),
  };
};

describe("PanelResizeHandle hover delay", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test("the pill stays at rest until the pointer has rested on the strip", () => {
    const { handle, pill } = mountHandle();
    fireEvent.mouseEnter(handle);
    act(() => {
      jest.advanceTimersByTime(HOVER_ACTIVATE_DELAY_MS - 1);
    });
    expect(pill.style.backgroundColor).toBe(REST);
    expect(pill.style.height).toBe("36px");

    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(pill.style.backgroundColor).toBe(ACTIVE);
    expect(pill.style.height).toBe("calc(100% - 16px)");
  });

  test("a pointer passing across the strip never lights it", () => {
    const { handle, pill } = mountHandle();
    fireEvent.mouseEnter(handle);
    act(() => {
      jest.advanceTimersByTime(HOVER_ACTIVATE_DELAY_MS / 2);
    });
    expect(pill.style.backgroundColor).toBe(REST);
    fireEvent.mouseLeave(handle);
    act(() => {
      jest.advanceTimersByTime(HOVER_ACTIVATE_DELAY_MS * 2);
    });
    expect(pill.style.backgroundColor).toBe(REST);
    expect(pill.style.height).toBe("36px");
  });

  test("a press lights the bar at once, without waiting for the hover", () => {
    const onDragStart = jest.fn();
    const { handle, pill } = mountHandle({ onDragStart });
    fireEvent.mouseEnter(handle);
    fireEvent.pointerDown(handle, { button: 0, clientX: 10 });
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(pill.style.backgroundColor).toBe(ACTIVE);
    expect(pill.style.height).toBe("calc(100% - 16px)");
  });

  test("the cursor already reads as a resizer before the bar lights", () => {
    const { handle } = mountHandle();
    expect(handle.style.cursor).toBe("col-resize");
  });

  test("unmounting mid-hover leaves no pending update", () => {
    const errors = jest.spyOn(console, "error").mockImplementation(() => {});
    const { handle, unmount } = mountHandle();
    fireEvent.mouseEnter(handle);
    unmount();
    expect(jest.getTimerCount()).toBe(0);
    act(() => {
      jest.advanceTimersByTime(HOVER_ACTIVATE_DELAY_MS);
    });
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

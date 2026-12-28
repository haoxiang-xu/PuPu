import { useLayoutEffect } from "react";
import { act, renderHook } from "@testing-library/react";
import useMessageWindowScroll from "./use_message_window_scroll";

/* An opening lands where resolve_open_target says, in one pass, and the
   reader's place is reported once it has landed (#655). */

const makeMessages = (n, prefix = "m") =>
  Array.from({ length: n }, (_, i) => ({
    id: `${prefix}-${i}`,
    role: i % 2 ? "assistant" : "user",
    content: `${i}`,
  }));

// Every message 100px tall, stacked: message i's top is i * 100.
const makeHost = (count) => {
  const host = {
    clientHeight: 400,
    clientWidth: 600,
    scrollTop: 0,
    get scrollHeight() {
      return count * 100;
    },
    scrollTo: jest.fn(({ top }) => {
      host.scrollTop = Math.max(0, Math.min(top, count * 100 - 400));
    }),
  };
  return host;
};
const fillNodes = (map, count) => {
  for (let i = 0; i < count; i += 1) {
    map.set(i, { offsetTop: i * 100, offsetHeight: 100 });
  }
};

const useHarness = (props, host, count) => {
  const scroll = useMessageWindowScroll(props);
  useLayoutEffect(() => {
    scroll.messagesRef.current = host;
    if (scroll.messageNodeRefs.current.size === 0) {
      fillNodes(scroll.messageNodeRefs.current, count);
    }
  });
  return scroll;
};

const baseProps = (over) => ({
  is_streaming: false,
  initial_visible_count: 12,
  load_batch_size: 6,
  top_load_threshold: 80,
  boot_visible_count: 3,
  ...over,
});

afterEach(() => {
  jest.useRealTimers();
});

test("a chat switch lands on the target message, with the window around it", () => {
  jest.useFakeTimers();
  const count = 40;
  const host = makeHost(count);
  const resolve = jest.fn((chatId) => (chatId === "b" ? { index: 10, within: 0, align: "top" } : null));
  const { result, rerender } = renderHook(
    ({ chat_id, messages }) =>
      useHarness(baseProps({ chat_id, messages, resolve_open_target: resolve }), host, count),
    { initialProps: { chat_id: "a", messages: makeMessages(count, "a") } },
  );
  act(() => {
    rerender({ chat_id: "b", messages: makeMessages(count, "b") });
  });
  expect(resolve).toHaveBeenLastCalledWith("b", expect.any(Array));
  const start = result.current.safeVisibleStart;
  expect(start).toBeLessThanOrEqual(10);
  expect(start + result.current.visibleMessages.length).toBeGreaterThan(10);
  // the landing line is TOP_LANDING_MARGIN (12) under the view's top
  expect(host.scrollTop).toBe(10 * 100 - 12);
  expect(result.current.isAtBottom).toBe(false);
});

test("a saved offset comes back on the same line", () => {
  jest.useFakeTimers();
  const count = 40;
  const host = makeHost(count);
  const { rerender } = renderHook(
    ({ chat_id }) =>
      useHarness(
        baseProps({
          chat_id,
          messages: makeMessages(count, chat_id),
          // the reader left message 20 with its top 30px above the view
          resolve_open_target: (id) => (id === "b" ? { index: 20, within: 12 + 30, align: "top" } : null),
        }),
        host,
        count,
      ),
    { initialProps: { chat_id: "a" } },
  );
  act(() => {
    rerender({ chat_id: "b" });
  });
  expect(host.scrollTop).toBe(20 * 100 + 30);
});

test("no target keeps the bottom, and a live reply keeps the bottom whatever the target", () => {
  const count = 30;
  const host = makeHost(count);
  const resolve = jest.fn(() => null);
  const { result, rerender } = renderHook(
    ({ chat_id, is_streaming, resolve_open_target }) =>
      useHarness(
        baseProps({ chat_id, is_streaming, messages: makeMessages(count, chat_id), resolve_open_target }),
        host,
        count,
      ),
    { initialProps: { chat_id: "a", is_streaming: false, resolve_open_target: resolve } },
  );
  act(() => {
    rerender({ chat_id: "b", is_streaming: false, resolve_open_target: resolve });
  });
  expect(result.current.isAtBottom).toBe(true);
  const streamingResolve = jest.fn(() => ({ index: 2, within: 0, align: "top" }));
  act(() => {
    rerender({ chat_id: "c", is_streaming: true, resolve_open_target: streamingResolve });
  });
  expect(streamingResolve).not.toHaveBeenCalled();
  expect(result.current.isAtBottom).toBe(true);
});

test("an opening waits for its messages, then lands once", () => {
  jest.useFakeTimers();
  const count = 40;
  const host = makeHost(count);
  const resolve = jest.fn(() => ({ index: 8, within: 0, align: "top" }));
  const { rerender } = renderHook(
    ({ chat_id, messages }) =>
      useHarness(baseProps({ chat_id, messages, resolve_open_target: resolve }), host, count),
    { initialProps: { chat_id: "a", messages: makeMessages(count, "a") } },
  );
  resolve.mockClear();
  act(() => {
    rerender({ chat_id: "b", messages: [] });
  });
  expect(resolve).not.toHaveBeenCalled();
  const loaded = makeMessages(count, "b");
  act(() => {
    rerender({ chat_id: "b", messages: loaded });
  });
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(host.scrollTop).toBe(8 * 100 - 12);
  // a message arriving later is not a new opening
  act(() => {
    rerender({ chat_id: "b", messages: [...loaded, { id: "b-new", role: "assistant", content: "x" }] });
  });
  expect(resolve).toHaveBeenCalledTimes(1);
});

test("the reader's place is reported after the landing: the first message showing, its offset, and the bottom", () => {
  jest.useFakeTimers();
  const count = 40;
  const host = makeHost(count);
  const report = jest.fn();
  const { result, rerender } = renderHook(
    ({ chat_id }) =>
      useHarness(
        baseProps({
          chat_id,
          messages: makeMessages(count, chat_id),
          resolve_open_target: (id) => (id === "b" ? { index: 34, within: 0, align: "top" } : null),
          on_reading_position: report,
        }),
        host,
        count,
      ),
    { initialProps: { chat_id: "a" } },
  );
  act(() => {
    rerender({ chat_id: "b" });
  });
  report.mockClear();
  host.scrollTop = 3450;
  act(() => {
    result.current.handleScroll();
  });
  expect(report).toHaveBeenLastCalledWith({
    chatId: "b",
    messageId: "b-34",
    offset: -50,
    atBottom: false,
  });
  host.scrollTop = count * 100 - 400;
  act(() => {
    result.current.handleScroll();
  });
  expect(report).toHaveBeenLastCalledWith(
    expect.objectContaining({ chatId: "b", messageId: "b-36", offset: 0, atBottom: true }),
  );
});

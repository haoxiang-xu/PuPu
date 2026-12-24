// src/COMPONENTs/chat-messages/components/message_minimap.test.js
import { render, act, fireEvent } from "@testing-library/react";
import MessageMinimap from "./message_minimap";
import { CRAWL_STEP_MS } from "../minimap_rail_geometry";

// jsdom(本项目锁定的 16.7)未实现 PointerEvent,RTL 的 fireEvent.pointer* 退化成
// 裸 Event(丢 clientY)。旧 message_minimap.test.js 已注明同一坑,此处用同一惯例:
// 补一个 MouseEvent 子类当 PointerEvent,让 clientY 随 init dict 正常携带。
if (typeof window !== "undefined" && typeof window.PointerEvent === "undefined") {
  class PointerEvent extends MouseEvent {
    constructor(type, params = {}) {
      super(type, params);
      this.pointerId = params.pointerId ?? 0;
    }
  }
  window.PointerEvent = PointerEvent;
}

// jsdom 下 track.clientHeight = 0 → winCapacity 恒为下限 10(池容量 10),
// 测试利用这一确定性构造非窗口(n≤10)与窗口(n>10)两种形态。

const msg = (id, role, content = "hello world", attachments) => ({
  id, role, content, attachments,
});

const makeScrollHost = () => {
  const el = document.createElement("div");
  Object.defineProperty(el, "clientHeight", { value: 400, configurable: true });
  Object.defineProperty(el, "scrollHeight", { value: 2000, configurable: true });
  el.scrollTop = 0;
  el.scrollTo = jest.fn();
  document.body.appendChild(el);
  return el;
};

const makeMessageNode = (offsetTop, offsetHeight) => {
  const n = document.createElement("div");
  Object.defineProperty(n, "offsetTop", { value: offsetTop, configurable: true });
  Object.defineProperty(n, "offsetHeight", { value: offsetHeight, configurable: true });
  return n;
};

const baseProps = (over = {}) => ({
  scrollHostId: "chat-scroll-host-test",
  messagesRef: { current: makeScrollHost() },
  messageNodeRefs: { current: new Map() },
  messages: [msg("a", "user"), msg("b", "assistant")],
  safeVisibleStart: 0,
  scrollToMessageIndex: jest.fn(() => true),
  onBackToBottom: jest.fn(),
  bottomViewportInset: 0,
  isDark: true,
  ...over,
});

afterEach(() => {
  document.body.innerHTML = "";
});

test("每条消息一根刻度(n ≤ 容量),带 role 标记", () => {
  const { container } = render(<MessageMinimap {...baseProps()} />);
  const ticks = container.querySelectorAll("[data-mm-tick]");
  expect(ticks).toHaveLength(2);
  expect(ticks[0].getAttribute("data-mm-role")).toBe("user");
  expect(ticks[1].getAttribute("data-mm-role")).toBe("assistant");
});

test("scrollbar 语义指向真实消息容器并暴露当前位置", () => {
  const props = baseProps({
    messages: [msg("a", "user"), msg("b", "assistant"), msg("c", "user")],
    safeVisibleStart: 1,
  });
  const { container } = render(<MessageMinimap {...props} />);
  const track = container.querySelector("[data-mm-track]");

  expect(track).toHaveAttribute("aria-controls", "chat-scroll-host-test");
  expect(track).toHaveAttribute("aria-orientation", "vertical");
  expect(track).toHaveAttribute("aria-valuemin", "0");
  expect(track).toHaveAttribute("aria-valuemax", "2");
  expect(track).toHaveAttribute("aria-valuenow", "1");
  expect(track).toHaveAttribute("aria-valuetext", "Message 2 of 3");
});

test("shown rail inherits visibility so a hidden chat hides it too (#556)", () => {
  // The chat stays mounted under the Agents workspace or a chat room with
  // visibility:hidden on an ancestor. An explicit "visible" here would
  // override that and leave the rail painted over the room.
  const { container } = render(
    <div style={{ visibility: "hidden" }}>
      <MessageMinimap {...baseProps()} />
    </div>,
  );
  const stack = container.querySelector("[data-mm-stack]");
  expect(stack.style.visibility).toBe("");
  expect(getComputedStyle(stack).visibility).toBe("hidden");
});

test("无消息时不渲染", () => {
  const { container } = render(<MessageMinimap {...baseProps({ messages: [] })} />);
  expect(container.querySelector("[data-mm-track]")).toBeNull();
});

test("12 条短消息在不可滚动的 boot window 中隐藏时保留轨道几何", () => {
  const originalResizeObserver = global.ResizeObserver;
  const originalClientHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientHeight",
  );
  const observers = [];
  class ControlledResizeObserver {
    constructor(callback) {
      this.callback = callback;
      this.active = true;
      observers.push(this);
    }
    observe() {}
    disconnect() {
      this.active = false;
    }
  }
  global.ResizeObserver = ControlledResizeObserver;
  window.ResizeObserver = ControlledResizeObserver;
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get() {
      if (this.hasAttribute?.("data-mm-track")) {
        const stack = this.closest("[data-mm-stack]");
        return stack?.style.display === "none" ? 0 : 447;
      }
      return 0;
    },
  });
  const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});

  try {
    const messages = Array.from({ length: 12 }, (_, index) =>
      msg(`m${index}`, index % 2 ? "assistant" : "user", "short"),
    );
    const props = baseProps({ messages });
    Object.defineProperty(props.messagesRef.current, "scrollHeight", {
      value: 400,
      configurable: true,
    });
    const { container, unmount } = render(<MessageMinimap {...props} />);

    const stack = container.querySelector("[data-mm-stack]");
    expect(stack.style.visibility).toBe("hidden");
    expect(stack.style.display).not.toBe("none");
    expect(container.querySelectorAll("[data-mm-tick]")).toHaveLength(12);

    act(() => {
      observers
        .filter((observer) => observer.active)
        .forEach((observer) => observer.callback([]));
    });

    expect(stack.style.visibility).toBe("hidden");
    expect(stack.style.display).not.toBe("none");
    expect(consoleError.mock.calls.flat().join("\n")).not.toContain(
      "Maximum update depth exceeded",
    );
    unmount();
  } finally {
    consoleError.mockRestore();
    global.ResizeObserver = originalResizeObserver;
    window.ResizeObserver = originalResizeObserver;
    if (originalClientHeight) {
      Object.defineProperty(
        HTMLElement.prototype,
        "clientHeight",
        originalClientHeight,
      );
    } else {
      delete HTMLElement.prototype.clientHeight;
    }
  }
});

test("底部导航调用全局回到底部,不只滚当前窗口", () => {
  const props = baseProps();
  const { container } = render(<MessageMinimap {...props} />);
  const pills = container.querySelectorAll("[data-mm-pill]");

  fireEvent.click(pills[pills.length - 1]);

  expect(props.onBackToBottom).toHaveBeenCalledTimes(1);
  expect(props.scrollToMessageIndex).not.toHaveBeenCalled();
});

test("窗口封顶:25 条消息只渲染容量(10)根刻度,端点计数出现", () => {
  const messages = Array.from({ length: 25 }, (_, i) =>
    msg(`m${i}`, i % 2 ? "assistant" : "user"),
  );
  const nodeRefs = { current: new Map() };
  // 视口中部:第 12/13 条可见(offsetTop 与 scrollTop=1200 对齐)
  nodeRefs.current.set(12, makeMessageNode(1200, 150));
  nodeRefs.current.set(13, makeMessageNode(1350, 150));
  const props = baseProps({ messages, messageNodeRefs: nodeRefs });
  props.messagesRef.current.scrollTop = 1200;
  const { container } = render(<MessageMinimap {...props} />);
  const visibleTicks = Array.from(
    container.querySelectorAll("[data-mm-tick]"),
  ).filter((t) => t.style.display !== "none");
  expect(visibleTicks.length).toBeLessThanOrEqual(10);
  const cTop = container.querySelector("[data-mm-count-top]");
  const cBot = container.querySelector("[data-mm-count-bottom]");
  expect(cTop.textContent).toMatch(/^↑ \d+$/);
  expect(cBot.textContent).toMatch(/^↓ \d+$/);
});

test("点击轨道 → scrollToMessageIndex(居中)", () => {
  const props = baseProps();
  props.messageNodeRefs.current.set(0, makeMessageNode(0, 100));
  const { container } = render(<MessageMinimap {...props} />);
  const track = container.querySelector("[data-mm-track]");
  fireEvent.pointerDown(track, { clientY: 100, pointerId: 1 });
  fireEvent.pointerUp(track, { clientY: 100, pointerId: 1 });
  expect(props.scrollToMessageIndex).toHaveBeenCalledWith(
    expect.any(Number),
    "auto",
    expect.objectContaining({ align: "center" }),
  );
});

test("键盘 ↓ → 跳到下一条(smooth 居中)", () => {
  const props = baseProps({
    messages: [msg("a", "user"), msg("b", "assistant"), msg("c", "user")],
  });
  props.messageNodeRefs.current.set(0, makeMessageNode(0, 100));
  const { container } = render(<MessageMinimap {...props} />);
  const track = container.querySelector("[data-mm-track]");
  fireEvent.keyDown(track, { key: "ArrowDown" });
  expect(props.scrollToMessageIndex).toHaveBeenCalledWith(
    1,
    "smooth",
    expect.objectContaining({ align: "center" }),
  );
});

test("快速连续 jump 取消旧 flash 重试,过期 rAF 不能复活", () => {
  const originalRaf = window.requestAnimationFrame;
  const originalCancelRaf = window.cancelAnimationFrame;
  const callbacks = new Map();
  let nextRafId = 100;
  const rafMock = jest.fn((callback) => {
    const id = nextRafId++;
    callbacks.set(id, callback);
    return id;
  });
  const cancelRafMock = jest.fn((id) => callbacks.delete(id));
  window.requestAnimationFrame = rafMock;
  window.cancelAnimationFrame = cancelRafMock;

  try {
    const props = baseProps({
      messages: [msg("a", "user"), msg("b", "assistant"), msg("c", "user")],
    });
    const { container, unmount } = render(<MessageMinimap {...props} />);
    const track = container.querySelector("[data-mm-track]");
    callbacks.clear();
    rafMock.mockClear();
    cancelRafMock.mockClear();

    fireEvent.keyDown(track, { key: "ArrowDown" });
    const firstRafId = rafMock.mock.results[0].value;
    const staleFirstAttempt = callbacks.get(firstRafId);

    fireEvent.keyDown(track, { key: "ArrowDown" });
    const secondRafId = rafMock.mock.results[1].value;
    const staleSecondAttempt = callbacks.get(secondRafId);
    expect(cancelRafMock).toHaveBeenCalledWith(firstRafId);

    const scheduledAfterSecondJump = rafMock.mock.calls.length;
    act(() => staleFirstAttempt(performance.now()));
    expect(rafMock).toHaveBeenCalledTimes(scheduledAfterSecondJump);

    unmount();
    expect(cancelRafMock).toHaveBeenCalledWith(secondRafId);
    act(() => staleSecondAttempt(performance.now()));
    expect(rafMock).toHaveBeenCalledTimes(scheduledAfterSecondJump);
  } finally {
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
  }
});

test("快速连续 flash 清除旧目标,卸载清除最新 timeout 与标记", () => {
  jest.useFakeTimers();
  const clearTimeoutSpy = jest.spyOn(window, "clearTimeout");
  try {
    const firstTarget = makeMessageNode(100, 100);
    const latestTarget = makeMessageNode(200, 100);
    const nodeRefs = { current: new Map() };
    const props = baseProps({
      messages: [msg("a", "user"), msg("b", "assistant"), msg("c", "user")],
      messageNodeRefs: nodeRefs,
    });
    const { container, unmount } = render(<MessageMinimap {...props} />);
    const track = container.querySelector("[data-mm-track]");
    // 初始 paint 保持无可见锚点(cur 回退到 safeVisibleStart=0),随后再模拟
    // 两个目标节点随扩窗挂载,使两次 ArrowDown 稳定落到 1、2。
    nodeRefs.current.set(1, firstTarget);
    nodeRefs.current.set(2, latestTarget);

    fireEvent.keyDown(track, { key: "ArrowDown" });
    expect(firstTarget.classList.contains("pupu-mm-flash")).toBe(true);

    fireEvent.keyDown(track, { key: "ArrowDown" });
    expect(firstTarget.classList.contains("pupu-mm-flash")).toBe(false);
    expect(latestTarget.classList.contains("pupu-mm-flash")).toBe(true);
    expect(clearTimeoutSpy).toHaveBeenCalled();

    clearTimeoutSpy.mockClear();
    unmount();
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(latestTarget.classList.contains("pupu-mm-flash")).toBe(false);
  } finally {
    clearTimeoutSpy.mockRestore();
    jest.useRealTimers();
  }
});

test("流式:末条刻度带 live 类;结束后移除", () => {
  const props = baseProps({ isStreaming: true });
  const { container, rerender } = render(<MessageMinimap {...props} />);
  const ticks = container.querySelectorAll("[data-mm-tick]");
  expect(ticks[1].classList.contains("pupu-mm-live")).toBe(true);
  rerender(<MessageMinimap {...props} isStreaming={false} />);
  expect(ticks[1].classList.contains("pupu-mm-live")).toBe(false);
});

test("四颗导航 pill 全部渲染", () => {
  const { container } = render(<MessageMinimap {...baseProps()} />);
  expect(container.querySelectorAll("[data-mm-pill]")).toHaveLength(4);
});

test("hover 轨道 → 快照卡出现且正文走 textContent(不解释 HTML)", () => {
  const props = baseProps({
    messages: [msg("a", "user", "<img src=x onerror=alert(1)> 你好世界"), msg("b", "assistant")],
  });
  const { container } = render(<MessageMinimap {...props} />);
  const track = container.querySelector("[data-mm-track]");
  // track.clientHeight=0(jsdom 无布局)→ usable=-12 → groupTopPx=-10(见 minimap_rail_geometry
  // 的 groupTopPx/indexAtY);clientY 需 <0 才落在消息 0 的槽位,故用 -15 而非天真的 5。
  fireEvent.pointerMove(track, { clientY: -15 });
  const snap = container.querySelector("[data-mm-snap]");
  expect(snap.style.opacity).toBe("1");
  expect(snap.querySelector("img")).toBeNull(); // XSS 面:消息内容不得进 innerHTML
  expect(snap.textContent).toContain("你好世界");
});

describe("扫播与窗口冻结", () => {
  // 30 条 → 窗口模式(jsdom 下 track.clientHeight=0 → 容量恒为 10)
  const makeWindowedProps = (over = {}) => {
    const messages = Array.from({ length: 30 }, (_, i) =>
      msg(`m${i}`, i % 2 ? "assistant" : "user"),
    );
    return baseProps({ messages, ...over });
  };

  test("扫播:越过阈值后按 top 对齐滚动(非居中),松手不触发额外的居中跳转", () => {
    const props = makeWindowedProps();
    const { container } = render(<MessageMinimap {...props} />);
    const track = container.querySelector("[data-mm-track]");

    fireEvent.pointerDown(track, { clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(track, { clientY: 110, pointerId: 1 }); // |110-100|=10 > 阈值(6)

    // 扫播语义:align:"top", settle:false —— 绝非点击式的 align:"center"
    expect(props.scrollToMessageIndex).toHaveBeenCalledWith(
      expect.any(Number),
      "auto",
      { align: "top", settle: false },
    );
    const callsBeforeRelease = props.scrollToMessageIndex.mock.calls.length;
    const lastBeforeRelease =
      props.scrollToMessageIndex.mock.calls[callsBeforeRelease - 1];

    fireEvent.pointerUp(track, { clientY: 110, pointerId: 1 });

    // 松手(scrub-release)不应追加一次 align:"center" 的点击式跳转
    const callsAfterRelease = props.scrollToMessageIndex.mock.calls;
    const lastAfterRelease = callsAfterRelease[callsAfterRelease.length - 1];
    expect(lastAfterRelease).toEqual(lastBeforeRelease);
    expect(lastAfterRelease[2]).toEqual({ align: "top", settle: false });
  });

  test("扫播贴近轨道顶边 → 冻结窗口逐步爬行(索引单调递减);松手后计时器停止", () => {
    jest.useFakeTimers();
    try {
      // first=last=20 的视口 → 挂载时 winSRef 归中到 15(round(20-cap/2)),
      // 扫播冻结取这个非零起点,爬行才能真正"走",不会一开始就被 clamp 在 0
      const nodeRefs = { current: new Map() };
      nodeRefs.current.set(20, makeMessageNode(2000, 150));
      const props = makeWindowedProps({ messageNodeRefs: nodeRefs });
      props.messagesRef.current.scrollTop = 2000;
      const { container } = render(<MessageMinimap {...props} />);
      const track = container.querySelector("[data-mm-track]");

      fireEvent.pointerDown(track, { clientY: 100, pointerId: 1 });
      fireEvent.pointerMove(track, { clientY: 110, pointerId: 1 }); // 越过阈值,进入扫播,窗口冻结
      fireEvent.pointerMove(track, { clientY: 2, pointerId: 1 }); // y=2 < CRAWL_EDGE_PX(16) → 顶边爬行

      const preCrawlCalls = props.scrollToMessageIndex.mock.calls.length;
      act(() => {
        jest.advanceTimersByTime(CRAWL_STEP_MS * 3);
      });
      const crawlCalls = props.scrollToMessageIndex.mock.calls.slice(preCrawlCalls);
      expect(crawlCalls.length).toBeGreaterThanOrEqual(3);
      const indices = crawlCalls.map((c) => c[0]);
      for (let i = 1; i < indices.length; i++) {
        expect(indices[i]).toBeLessThan(indices[i - 1]);
      }
      crawlCalls.forEach((c) => expect(c[2]).toEqual({ align: "top", settle: false }));

      fireEvent.pointerUp(track, { clientY: 2, pointerId: 1 });
      const callsAfterRelease = props.scrollToMessageIndex.mock.calls.length;
      act(() => {
        jest.advanceTimersByTime(CRAWL_STEP_MS * 5);
      });
      // 松手清了 crawl interval → 之后推进计时器不应再产生新调用
      expect(props.scrollToMessageIndex.mock.calls.length).toBe(callsAfterRelease);
    } finally {
      jest.useRealTimers();
    }
  });

  test("单条超长消息淹没视口 → 阅读进度读数出现;多条可见时隐藏", () => {
    // Case 1: 单消息(offsetHeight 2000)远超 1.2×clientHeight(400*1.2=480),first===last
    const nodeRefsLong = { current: new Map() };
    nodeRefsLong.current.set(0, makeMessageNode(0, 2000));
    const propsLong = baseProps({ messageNodeRefs: nodeRefsLong });
    propsLong.messagesRef.current.scrollTop = 300;
    const { container: longContainer } = render(<MessageMinimap {...propsLong} />);
    const pctLong = longContainer.querySelector("[data-mm-lenspct]");
    expect(pctLong.textContent).toMatch(/%$/);
    expect(pctLong.style.opacity).toBe("0.9");

    // Case 2: 两条短消息同时可见,first!==last → 阅读进度读数隐藏
    const nodeRefsShort = { current: new Map() };
    nodeRefsShort.current.set(0, makeMessageNode(0, 100));
    nodeRefsShort.current.set(1, makeMessageNode(100, 100));
    const propsShort = baseProps({ messageNodeRefs: nodeRefsShort });
    propsShort.messagesRef.current.scrollTop = 0;
    const { container: shortContainer } = render(<MessageMinimap {...propsShort} />);
    const pctShort = shortContainer.querySelector("[data-mm-lenspct]");
    expect(pctShort.style.opacity).toBe("0");
  });
});

describe("minimap snapshot card semantic surface binding", () => {
  test("PALETTE has no hardcoded black/white neutrals — snap family follows surface/text tiers", () => {
    const src = require("fs").readFileSync(
      require("path").join(__dirname, "message_minimap.js"),
      "utf8",
    );
    // isolate just the PALETTE object literal — the rest of the file (nav
    // pill hover/label CSS, live halo) legitimately keeps its own neutral
    // tokens and is out of this brief's scope
    const paletteMatch = src.match(/const PALETTE = \{[\s\S]*?\n\};/);
    expect(paletteMatch).not.toBeNull();
    const palette = paletteMatch[0];
    // no raw black/white neutral literals left in the snap/tick family
    expect(palette).not.toMatch(/rgba\(28,28,28/);
    expect(palette).not.toMatch(/rgba\(252,252,252/);
    expect(palette).not.toMatch(/rgba\(255,255,255,0\.\d+\)/);
    expect(palette).not.toMatch(/rgba\(0,0,0,0\.0[3-9]\d*\)/); // small alphas (snapCodeBg etc), NOT the 0.5/0.12 shadow family
    // near-opaque frosted card background binds to the surface tier
    expect(src).toMatch(/snapBg: "rgba\(var\(--pupu-surface-rgb\),0\.85\)"/);
    expect(src).toMatch(/snapBg: "rgba\(var\(--pupu-surface-rgb\),0\.9\)"/);
    // neutral overlays (line/fg/muted/body/hint/codeBg/chip/uOn/tickDim/count) bind to the text tier
    expect(src).toMatch(/uOn: "rgba\(var\(--pupu-text-rgb\),0\.62\)"/);
    expect(src).toMatch(/uOn: "rgba\(var\(--pupu-text-rgb\),0\.55\)"/);
    expect(src).toMatch(/tickDim: "rgba\(var\(--pupu-text-rgb\),0\.12\)"/);
    expect(src).toMatch(/count: "rgba\(var\(--pupu-text-rgb\),0\.40\)"/);
    expect(src).toMatch(/snapLine: "rgba\(var\(--pupu-text-rgb\),0\.10\)"/);
    expect(src).toMatch(/snapLine: "rgba\(var\(--pupu-text-rgb\),0\.09\)"/);
    expect(src).toMatch(/snapFg: "rgba\(var\(--pupu-text-rgb\),0\.92\)"/);
    expect(src).toMatch(/snapFg: "rgba\(var\(--pupu-text-rgb\),0\.86\)"/);
    expect(src).toMatch(/snapMuted: "rgba\(var\(--pupu-text-rgb\),0\.42\)"/);
    expect(src).toMatch(/snapMuted: "rgba\(var\(--pupu-text-rgb\),0\.44\)"/);
    expect(src).toMatch(/snapBody: "rgba\(var\(--pupu-text-rgb\),0\.78\)"/);
    expect(src).toMatch(/snapBody: "rgba\(var\(--pupu-text-rgb\),0\.72\)"/);
    expect(src).toMatch(/snapHint: "rgba\(var\(--pupu-text-rgb\),0\.35\)"/);
    expect(src).toMatch(/snapHint: "rgba\(var\(--pupu-text-rgb\),0\.38\)"/);
    expect(src).toMatch(/snapCodeBg: "rgba\(var\(--pupu-text-rgb\),0\.05\)"/);
    expect(src).toMatch(/snapCodeBg: "rgba\(var\(--pupu-text-rgb\),0\.045\)"/);
    expect(src).toMatch(/chip: "rgba\(var\(--pupu-text-rgb\),0\.10\)"/);
    expect(src).toMatch(/chip: "rgba\(var\(--pupu-text-rgb\),0\.06\)"/);
    // shadow stays black-based (unaffected by theme)
    expect(src).toMatch(/snapShadow: "0 10px 34px rgba\(0,0,0,0\.5\)"/);
    expect(src).toMatch(/snapShadow: "0 10px 34px rgba\(0,0,0,0\.12\)"/);
  });

  test("no canvas draw path consumes PALETTE tokens (all sinks are DOM style/innerHTML, CSS vars resolve)", () => {
    const src = require("fs").readFileSync(
      require("path").join(__dirname, "message_minimap.js"),
      "utf8",
    );
    expect(src).not.toMatch(/getContext\(/);
  });
});

describe("hosts other than a chat (#484 room)", () => {
  test("远跳扩窗(safeVisibleStart 变化)期间落点回声仍等到节点挂载后闪", () => {
    const originalRaf = window.requestAnimationFrame;
    const originalCancelRaf = window.cancelAnimationFrame;
    const callbacks = new Map();
    let nextRafId = 1;
    window.requestAnimationFrame = (callback) => {
      const id = nextRafId++;
      callbacks.set(id, callback);
      return id;
    };
    window.cancelAnimationFrame = (id) => callbacks.delete(id);
    const flush = () => {
      const pending = [...callbacks.values()];
      callbacks.clear();
      pending.forEach((cb) => cb(performance.now()));
    };
    try {
      const nodeRefs = { current: new Map() };
      const props = baseProps({
        messages: [msg("a", "user"), msg("b", "assistant"), msg("c", "assistant")],
        messageNodeRefs: nodeRefs,
        safeVisibleStart: 2,
      });
      const { container, rerender } = render(<MessageMinimap {...props} />);
      const track = container.querySelector("[data-mm-track]");
      fireEvent.keyDown(track, { key: "Home" });
      // The host moves its window: the target mounts with a new start.
      const target = makeMessageNode(0, 100);
      nodeRefs.current.set(0, target);
      rerender(<MessageMinimap {...props} safeVisibleStart={0} />);
      act(() => flush());
      expect(target.classList.contains("pupu-mm-flash")).toBe(true);
    } finally {
      window.requestAnimationFrame = originalRaf;
      window.cancelAnimationFrame = originalCancelRaf;
    }
  });

  test("a row can name its flash target; the snapshot names the author as text", () => {
    const nodeRefs = { current: new Map() };
    const row = makeMessageNode(0, 100);
    const gutter = document.createElement("div");
    gutter.setAttribute("data-mm-flash-side", "gutter");
    row.appendChild(gutter);
    nodeRefs.current.set(1, row);
    const props = baseProps({
      messages: [msg("a", "user"), { ...msg("b", "assistant"), author: "<b>Codex</b>" }],
      messageNodeRefs: nodeRefs,
    });
    const { container } = render(<MessageMinimap {...props} />);
    const track = container.querySelector("[data-mm-track]");
    fireEvent.keyDown(track, { key: "End" });
    expect(gutter.classList.contains("pupu-mm-flash")).toBe(true);
    expect(row.classList.contains("pupu-mm-flash")).toBe(false);
    // y 5 is the second tick's slot with two messages and no layout.
    fireEvent.pointerMove(track, { clientY: 5 });
    const author = container.querySelector("[data-mm-snap-author]");
    expect(author.textContent).toBe("<b>Codex</b>");
    expect(author.children).toHaveLength(0);
  });
});

describe("last read mark (#597)", () => {
  const list = [
    msg("a", "user"),
    msg("b", "assistant"),
    msg("c", "user"),
    msg("d", "assistant"),
  ];
  // four messages, 20px apart: tops 0 / 320 / 640 / 960
  const nodes = () =>
    new Map(list.map((_, i) => [i, makeMessageNode(i * 320, 300)]));
  const scrollTo = async (props, top) => {
    props.messagesRef.current.scrollTop = top;
    await act(async () => {
      props.messagesRef.current.dispatchEvent(new Event("scroll"));
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
  };

  test("the unread part's ticks are marked and its start gets a line of text", () => {
    const { container } = render(
      <MessageMinimap {...baseProps({ messages: list, unreadStartIndex: 1, unreadEndIndex: 3 })} />,
    );
    const ticks = Array.from(container.querySelectorAll("[data-mm-tick]"));
    expect(ticks.map((tk) => tk.hasAttribute("data-mm-unread"))).toEqual([false, true, true, true]);
    const label = container.querySelector("[data-mm-last-read]");
    expect(label.style.display).toBe("");
    expect(label.textContent).toBe("Last read");
    expect(label.querySelector("svg, path")).toBeNull();
    // out of view, an unread tick is tinted with the highlight colour, not dim
    expect(ticks[1].style.background).not.toBe(ticks[0].style.background);
  });

  test("the text sits on the line between the last read tick and the first unread one", () => {
    const { container } = render(
      <MessageMinimap {...baseProps({ messages: list, unreadStartIndex: 2, unreadEndIndex: 3 })} />,
    );
    const ticks = Array.from(container.querySelectorAll("[data-mm-tick]"));
    const label = container.querySelector("[data-mm-last-read]");
    const mid = (el) => parseFloat(el.style.top) + parseFloat(el.style.height) / 2;
    const labelMid = parseFloat(label.style.top) + 6 - 74; // INSET_BASE: the track's top in the stack
    expect(labelMid).toBeGreaterThan(mid(ticks[1]));
    expect(labelMid).toBeLessThan(mid(ticks[2]));
  });

  test("no unread part: no marks, no text", () => {
    const { container } = render(<MessageMinimap {...baseProps({ messages: list })} />);
    expect(container.querySelectorAll("[data-mm-unread]")).toHaveLength(0);
    expect(container.querySelector("[data-mm-last-read]").style.display).toBe("none");
  });

  test("scrolling below the line takes the mark away, and scrolling back does not bring it", async () => {
    const props = baseProps({
      messages: list,
      messageNodeRefs: { current: nodes() },
      unreadStartIndex: 2,
      unreadEndIndex: 3,
    });
    props.messagesRef.current.scrollTop = 628; // landed: the first unread on the line
    const { container } = render(<MessageMinimap {...props} />);
    const label = () => container.querySelector("[data-mm-last-read]");
    expect(label().style.display).toBe("");
    await scrollTo(props, 660); // a little further: still on the line
    expect(label().style.display).toBe("");
    await scrollTo(props, 760); // below it
    expect(label().style.display).toBe("none");
    expect(container.querySelectorAll("[data-mm-unread]")).toHaveLength(0);
    await scrollTo(props, 0);
    expect(label().style.display).toBe("none");
  });

  test("a view that starts below the line (an opening still at the bottom) does not take it away", async () => {
    const props = baseProps({
      messages: list,
      messageNodeRefs: { current: nodes() },
      unreadStartIndex: 1,
      unreadEndIndex: 3,
    });
    props.messagesRef.current.scrollTop = 1000;
    const { container } = render(<MessageMinimap {...props} />);
    const label = () => container.querySelector("[data-mm-last-read]");
    await scrollTo(props, 1100);
    expect(label().style.display).toBe("");
    await scrollTo(props, 300); // the landing: now it counts
    await scrollTo(props, 600);
    expect(label().style.display).toBe("none");
  });

  test("a new unread part brings the mark back", async () => {
    const props = baseProps({
      messages: list,
      messageNodeRefs: { current: nodes() },
      unreadStartIndex: 1,
      unreadEndIndex: 3,
    });
    props.messagesRef.current.scrollTop = 300;
    const { container, rerender } = render(<MessageMinimap {...props} />);
    await scrollTo(props, 700);
    expect(container.querySelector("[data-mm-last-read]").style.display).toBe("none");
    rerender(<MessageMinimap {...props} unreadStartIndex={3} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(container.querySelector("[data-mm-last-read]").style.display).toBe("");
  });

  test("clicking the text goes back to the first unread message", () => {
    const props = baseProps({ messages: list, unreadStartIndex: 2, unreadEndIndex: 3 });
    const { container } = render(<MessageMinimap {...props} />);
    fireEvent.click(container.querySelector("[data-mm-last-read]"));
    expect(props.scrollToMessageIndex).toHaveBeenLastCalledWith(2, "smooth", { align: "top" });
  });
});

describe("PREV / NEXT pill 的落点", () => {
  // 四条消息,列间距 20:顶 28/248/868/1188
  const layout = () => {
    const nodeRefs = { current: new Map() };
    nodeRefs.current.set(0, makeMessageNode(28, 200));
    nodeRefs.current.set(1, makeMessageNode(248, 600));
    nodeRefs.current.set(2, makeMessageNode(868, 300));
    nodeRefs.current.set(3, makeMessageNode(1188, 300));
    return nodeRefs;
  };
  const four = () => [
    msg("a", "user"),
    msg("b", "assistant"),
    msg("c", "user"),
    msg("d", "assistant"),
  ];
  const setup = (scrollTop) => {
    const props = baseProps({
      messages: four(),
      messageNodeRefs: layout(),
      scrollViewportByPage: jest.fn(),
    });
    props.messagesRef.current.scrollTop = scrollTop;
    const { container } = render(<MessageMinimap {...props} />);
    const pills = container.querySelectorAll("[data-mm-pill]");
    return { props, prev: pills[1], next: pills[2] };
  };

  test("视口顶只露上一条的尾巴时,PREV 回到紧邻的上一条,不跳过它", () => {
    // 第 1 条只剩底部 20px 露在视口顶,读者正在看第 2 条
    const { props, prev } = setup(828);
    fireEvent.click(prev);
    expect(props.scrollToMessageIndex).toHaveBeenLastCalledWith(1, "smooth");
  });

  test("读到一条长消息中间时,PREV 回到这条的开头", () => {
    const { props, prev } = setup(500);
    fireEvent.click(prev);
    expect(props.scrollToMessageIndex).toHaveBeenLastCalledWith(1, "smooth");
  });

  test("停在某条的落位处时,PREV / NEXT 各走一条", () => {
    // 第 2 条的标准落位:offsetTop - 12
    const { props, prev, next } = setup(856);
    fireEvent.click(prev);
    expect(props.scrollToMessageIndex).toHaveBeenLastCalledWith(1, "smooth");
    fireEvent.click(next);
    expect(props.scrollToMessageIndex).toHaveBeenLastCalledWith(3, "smooth");
  });

  test("在顶部时 NEXT 去第 2 条,不原地对齐第 1 条", () => {
    const { props, next } = setup(0);
    fireEvent.click(next);
    expect(props.scrollToMessageIndex).toHaveBeenLastCalledWith(1, "smooth");
  });

  test("平滑滚动途中连点 NEXT 会继续前进,不重复同一目标", () => {
    const { props, next } = setup(856 - 620); // 第 1 条落位处
    fireEvent.click(next);
    expect(props.scrollToMessageIndex).toHaveBeenLastCalledWith(2, "smooth");
    // 动画刚走一小段,视口仍停在第 1 条里
    props.messagesRef.current.scrollTop = 300;
    fireEvent.click(next);
    expect(props.scrollToMessageIndex).toHaveBeenLastCalledWith(3, "smooth");
  });

  test("最后一条超屏、下面没有消息时,NEXT 退化为翻页", () => {
    const { props, next } = setup(1300);
    fireEvent.click(next);
    expect(props.scrollToMessageIndex).not.toHaveBeenCalled();
    expect(props.scrollViewportByPage).toHaveBeenCalledWith(1);
  });
});

describe("Chat Rooms threads open in place (#484)", () => {
  const room = () => [
    msg("root", "assistant"),
    { ...msg("r1", "assistant"), thread: true },
    { ...msg("r2", "assistant"), thread: true },
    { ...msg("r3", "user"), thread: true, wait: true },
    { ...msg("after", "assistant"), wait: true },
  ];
  const nodes = (n) => new Map(Array.from({ length: n }, (_, i) => [i, makeMessageNode(i * 100, 80)]));

  test("an open thread's replies are shorter ticks on the same edge, with one rail from the root", () => {
    const { container } = render(<MessageMinimap {...baseProps({ messages: room(), messageNodeRefs: { current: nodes(5) } })} />);
    const ticks = container.querySelectorAll("[data-mm-tick]");
    // Same edge, same weight: no set-in, no thinner line.
    for (const i of [1, 2, 3]) {
      expect(ticks[i].style.right).toBe("0px");
      expect(ticks[i].style.height).toBe(ticks[0].style.height);
      expect(parseFloat(ticks[i].style.width)).toBeLessThanOrEqual(18 * 0.6);
    }
    const rails = [...container.querySelectorAll("[data-mm-thread-rail]")].filter((n) => n.style.display !== "none");
    expect(rails).toHaveLength(1);
    // From the root's line down to the last reply's, bending into it.
    const cy = (tk) => parseFloat(tk.style.top) + parseFloat(tk.style.height) / 2;
    const rail = rails[0];
    expect(parseFloat(rail.style.top)).toBeGreaterThan(cy(ticks[0]));
    expect(parseFloat(rail.style.top)).toBeLessThan(cy(ticks[1]));
    expect(parseFloat(rail.style.top) + parseFloat(rail.style.height)).toBeCloseTo(cy(ticks[3]) + 0.75, 1);
    expect(rail.style.borderBottomLeftRadius).toBe("4px");
    expect(parseFloat(rail.style.right)).toBeCloseTo(parseFloat(ticks[3].style.width) - 0.5, 1);
    // The rail stays put when the ticks grow under a hover.
    const x = parseFloat(rail.style.right) + parseFloat(rail.style.width);
    expect(x).toBeCloseTo(18 * 0.6 + 3.5 + 1.5, 1);
    // A root whose tick does not reach the rail reaches it with an arm.
    const arms = [...container.querySelectorAll("[data-mm-thread-arm]")].filter((n) => n.style.display !== "none");
    const rootReaches = parseFloat(ticks[0].style.width) >= 18 * 0.6 + 3.5 + 1.5;
    expect(arms).toHaveLength(rootReaches ? 0 : 1);
  });

  test("what waits on the owner: an amber tick in a card, an amber dot outside one", () => {
    const { container } = render(<MessageMinimap {...baseProps({ messages: room(), messageNodeRefs: { current: nodes(5) }, isDark: false })} />);
    const ticks = container.querySelectorAll("[data-mm-tick]");
    const amber = container.querySelector("[data-mm-wait-dot]").style.background;
    expect(ticks[3].style.background).toBe(amber);
    expect(ticks[1].style.background).not.toBe(amber);
    const dots = [...container.querySelectorAll("[data-mm-wait-dot]")].filter((n) => n.style.display !== "none");
    // One dot: the room message after the thread, not the reply in the card.
    expect(dots).toHaveLength(1);
  });

  test("a chat's messages have neither rails nor dots", () => {
    const { container } = render(<MessageMinimap {...baseProps()} />);
    const shown = [...container.querySelectorAll("[data-mm-thread-rail], [data-mm-thread-arm], [data-mm-wait-dot]")].filter((n) => n.style.display !== "none");
    expect(shown).toHaveLength(0);
  });
});

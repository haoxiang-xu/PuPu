// C2(C 批性能):scrollable observer 收敛。
// 契约:全模块共享 1 个 ResizeObserver(observe/unobserve 各容器,回调按 target
// 分发)替代每容器一个;per-container subtree MutationObserver 的回调经 rAF 合并
// (同帧多次变更只 sync 一次)。滚动条视觉与交互语义不变。
// 注:本文件是 scrollable 的第一个测试,同时为既有行为(auto-attach、清理)建基线。

import { render } from "@testing-library/react";
import { act } from "@testing-library/react";
import Scrollable, { cornerClearance, parseCornerRadius } from "./scrollable";
import { ConfigContext } from "../../CONTAINERs/config/context";

const renderScrollable = () =>
  render(
    <ConfigContext.Provider
      value={{ theme: { scrollable: {} }, onThemeMode: "light_mode" }}
    >
      <Scrollable />
    </ConfigContext.Provider>,
  );

const stubScrollMetrics = (el, metrics) => {
  for (const [key, value] of Object.entries(metrics)) {
    Object.defineProperty(el, key, { value, configurable: true });
  }
};

const makeContainer = () => {
  const parent = document.createElement("div");
  const container = document.createElement("div");
  container.className = "scrollable";
  const child = document.createElement("div");
  container.appendChild(child);
  parent.appendChild(container);
  document.body.appendChild(parent);
  return { parent, container, child };
};

describe("scrollable observer 收敛", () => {
  let originalRO;
  let originalRaf;
  let originalCancelRaf;
  let roInstances;
  let rafQueue;

  beforeEach(() => {
    document.body.innerHTML = "";
    roInstances = [];
    originalRO = global.ResizeObserver;
    global.ResizeObserver = jest.fn(function MockRO(callback) {
      this.callback = callback;
      this.observe = jest.fn();
      this.unobserve = jest.fn();
      this.disconnect = jest.fn();
      roInstances.push(this);
    });
    window.ResizeObserver = global.ResizeObserver;

    rafQueue = [];
    originalRaf = window.requestAnimationFrame;
    originalCancelRaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    window.cancelAnimationFrame = (id) => {
      if (id >= 1 && id <= rafQueue.length) rafQueue[id - 1] = null;
    };
  });

  afterEach(() => {
    global.ResizeObserver = originalRO;
    window.ResizeObserver = originalRO;
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    document.body.innerHTML = "";
  });

  const flushRaf = () => {
    const q = rafQueue.splice(0);
    q.forEach((cb) => cb && cb(performance.now()));
  };

  test("attach 3 个容器,全模块只构造 1 个 ResizeObserver", () => {
    makeContainer();
    makeContainer();
    makeContainer();

    renderScrollable();

    expect(global.ResizeObserver).toHaveBeenCalledTimes(1);
  });

  test("共享 RO 回调按 target 分发:只有对应容器被 sync(写它的 thumb)", () => {
    const a = makeContainer();
    const b = makeContainer();
    renderScrollable();
    flushRaf();

    const spyA = jest.spyOn(a.container, "getBoundingClientRect");
    const spyB = jest.spyOn(b.container, "getBoundingClientRect");

    // 模拟 RO 报告:只有 a.container resize
    const ro = roInstances[0];
    act(() => {
      ro.callback([{ target: a.container }]);
    });
    flushRaf();

    expect(spyA).toHaveBeenCalled();
    expect(spyB).not.toHaveBeenCalled();
  });

  test("同一帧内对容器连发 5 次 style 变更,sync 只执行 1 次(rAF 合并)", async () => {
    const { container, child } = makeContainer();
    renderScrollable();
    flushRaf(); // 消化 attach 时排的初始 scheduleSync

    const spy = jest.spyOn(container, "getBoundingClientRect");

    // 同一帧内 5 次 style 变更(跨微任务,确保 MutationObserver 逐批回调)
    await act(async () => {
      for (let i = 0; i < 5; i += 1) {
        child.style.width = `${10 + i}px`;
        await new Promise((r) => setTimeout(r, 0));
      }
    });

    spy.mockClear();
    flushRaf(); // 帧到来:合并后的 sync 应只跑一次
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("被 clip 的轴不画 thumb:overflowX:hidden 的超宽内容不生成横向滚动条", () => {
    // 真实形态:面板用 overflowX:hidden 夹住一条 200% 宽的滑轨做左右切换,
    // 纵向才是真滚动。scrollWidth 依然大于 clientWidth,若照此画横向 thumb,
    // 它不只是死的 —— scrollLeft 对被 clip 的轴仍然生效,拖它会把内容推走。
    const { parent, container } = makeContainer();
    container.style.overflowX = "hidden";
    container.style.overflowY = "auto";
    stubScrollMetrics(container, {
      scrollWidth: 548,
      clientWidth: 274,
      scrollHeight: 400,
      clientHeight: 200,
    });

    renderScrollable();
    flushRaf();

    // overlay 是 attach 追加到 parent 的兄弟节点,内含 [vThumb, hThumb]
    const [vThumb, hThumb] = parent.lastElementChild.children;
    expect(vThumb.style.display).not.toBe("none"); // 纵向真能滚 → 有 thumb
    expect(hThumb.style.display).toBe("none"); // 横向被 clip → 没有 thumb
  });
});

/* The thumb must stop before every rounded corner that frames it — a CSS
   border-radius on the container or an ancestor, and the window's own corner
   on hosts whose OS rounds it — instead of riding 2px from the rim. */
describe("scrollable corner clearance", () => {
  let originalRO;
  let originalRaf;
  let originalCancelRaf;
  let rafQueue;

  beforeEach(() => {
    document.body.innerHTML = "";
    originalRO = global.ResizeObserver;
    global.ResizeObserver = jest.fn(function MockRO() {
      this.observe = jest.fn();
      this.unobserve = jest.fn();
      this.disconnect = jest.fn();
    });
    window.ResizeObserver = global.ResizeObserver;
    rafQueue = [];
    originalRaf = window.requestAnimationFrame;
    originalCancelRaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    window.cancelAnimationFrame = (id) => {
      if (id >= 1 && id <= rafQueue.length) rafQueue[id - 1] = null;
    };
  });

  afterEach(() => {
    global.ResizeObserver = originalRO;
    window.ResizeObserver = originalRO;
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    delete window.osInfo;
    document.body.innerHTML = "";
  });

  const flushRaf = () => {
    const q = rafQueue.splice(0);
    q.forEach((cb) => cb && cb(performance.now()));
  };

  const rect = (left, top, width, height) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
  });

  /* A scroll container filling a panel; both report the same rect. */
  const mountPanel = (box, { panelRadius = "", metrics = {} } = {}) => {
    const { parent, container } = makeContainer();
    // longhands: jsdom does not expand the border-radius shorthand
    for (const side of ["TopLeft", "TopRight", "BottomRight", "BottomLeft"]) {
      parent.style[`border${side}Radius`] = panelRadius;
    }
    parent.getBoundingClientRect = () => box;
    container.getBoundingClientRect = () => box;
    stubScrollMetrics(container, {
      scrollWidth: box.width,
      clientWidth: box.width,
      scrollHeight: box.height * 2,
      clientHeight: box.height,
      scrollTop: box.height,
      ...metrics,
    });
    renderScrollable();
    flushRaf();
    const [vThumb] = parent.lastElementChild.children;
    const top = parseFloat(vThumb.style.top);
    const height = parseFloat(vThumb.style.height);
    return { top, bottom: top + height };
  };

  test("an ancestor's border-radius pulls both track ends to where the straight side begins", () => {
    // 200px-tall panel with 12px corners, scrolled to the bottom
    const thumb = mountPanel(rect(0, 0, 300, 200), { panelRadius: "12px" });
    expect(thumb.bottom).toBe(200 - 12 - 2);
  });

  test("a square panel in a web host keeps the declared 2px edge", () => {
    const thumb = mountPanel(rect(0, 0, 300, 200));
    expect(thumb.bottom).toBe(200 - 2);
  });

  test("on macOS a pane touching the window's bottom-right stops above the window corner", () => {
    window.osInfo = { platform: "darwin" };
    const box = rect(window.innerWidth - 300, window.innerHeight - 200, 300, 200);
    const thumb = mountPanel(box);
    expect(window.innerHeight - (box.top + thumb.bottom)).toBe(16 + 2);
  });

  test("a container too short for the clearance keeps its declared edges instead of losing the thumb", () => {
    const thumb = mountPanel(rect(0, 0, 300, 40), { panelRadius: "12px" });
    expect(thumb.bottom).toBe(40 - 2);
  });

  test("cornerClearance: a CSS corner only pulls a thumb that runs inside its columns", () => {
    const frames = [
      {
        r: rect(0, 0, 300, 200),
        corners: { tl: [12, 12], tr: [12, 12], br: [12, 12], bl: [12, 12] },
      },
    ];
    // thumb column 270..276 — 24px in from the right edge, clear of the 12px corner
    expect(cornerClearance(frames, "v", 270, 276, 2, 198)).toEqual({ start: 0, end: 0 });
    // thumb column 292..298 — inside the corner's columns
    expect(cornerClearance(frames, "v", 292, 298, 2, 198)).toEqual({ start: 12, end: 12 });
  });

  test("cornerClearance: the window frame pulls a thumb anywhere along its bottom edge", () => {
    const frames = [
      {
        r: rect(0, 0, 1000, 600),
        corners: { tl: [16, 16], tr: [16, 16], br: [16, 16], bl: [16, 16] },
        wholeEdge: true,
      },
    ];
    expect(cornerClearance(frames, "v", 970, 976, 200, 598)).toEqual({ start: 0, end: 16 });
  });

  test("parseCornerRadius reads elliptical and percentage radii and clamps like CSS", () => {
    expect(parseCornerRadius("12px", 100, 100)).toEqual([12, 12]);
    expect(parseCornerRadius("12px 6px", 100, 100)).toEqual([12, 6]);
    expect(parseCornerRadius("50%", 100, 40)).toEqual([50, 20]);
    expect(parseCornerRadius("999px", 100, 40)).toEqual([50, 20]);
    expect(parseCornerRadius("0px", 100, 40)).toEqual([0, 0]);
  });
});

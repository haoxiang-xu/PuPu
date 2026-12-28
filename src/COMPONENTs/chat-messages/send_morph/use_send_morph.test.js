import { useLayoutEffect, useRef } from "react";
import { act, render } from "@testing-library/react";
import { runSendMorph, useSendMorph } from "./use_send_morph";
import {
  captureSendOrigin,
  clearSendOrigin,
} from "./send_morph_origin";
import { SEND_MORPH_MAX_MS } from "./send_morph_motion";
import Markdown from "../../../BUILTIN_COMPONENTs/markdown/markdown";
import { ConfigContext } from "../../../CONTAINERs/config/context";

const rect = (left, top, width, height) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
  x: left,
  y: top,
  toJSON: () => ({}),
});

/* A tiny stand-in for ChatMessages: the same row/bubble markup the hook
   looks for, with layout faked through getBoundingClientRect. */
const Harness = ({
  chatId = "chat-1",
  messages,
  isAtBottom = true,
  snapTo = null,
}) => {
  const messagesRef = useRef(null);
  const columnRef = useRef(null);
  /* Stands in for the scroll hook pinning the list to the bottom in a layout
     effect of the same commit, before the morph hook runs. */
  useLayoutEffect(() => {
    if (snapTo != null) messagesRef.current.scrollTop = snapTo;
  });
  useSendMorph({ chatId, messages, isAtBottom, messagesRef, columnRef });
  return (
    <div ref={messagesRef} data-testid="host">
      <div ref={columnRef} data-testid="column">
        {messages.map((m, i) => (
          <div key={m.id} data-message-id={m.id}>
            <div
              data-send-morph-target={m.role === "user" ? "true" : undefined}
              ref={(node) => {
                if (node) {
                  node.getBoundingClientRect = () =>
                    rect(500, 100 + i * 60, 80, 41);
                  node.parentElement.getBoundingClientRect = () =>
                    rect(
                      0,
                      100 +
                        i * 60 -
                        (messagesRef.current?.scrollTop || 0) +
                        // like a browser, the rect includes the column's transform
                        (parseFloat(
                          (columnRef.current?.style.transform || "").replace(
                            "translateY(",
                            "",
                          ),
                        ) || 0),
                      800,
                      41,
                    );
                }
              }}
            >
              {m.content}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

const history = [
  { id: "u1", role: "user", content: "earlier" },
  { id: "a1", role: "assistant", content: "answer" },
];
const appended = [
  ...history,
  { id: "u2", role: "user", content: "hello" },
  { id: "a2", role: "assistant", content: "", status: "streaming" },
];

const composer = () => {
  const surface = document.createElement("div");
  surface.style.borderTopLeftRadius = "22px";
  surface.style.borderTopWidth = "1px";
  surface.style.borderTopStyle = "solid";
  const textarea = document.createElement("textarea");
  surface.appendChild(textarea);
  document.body.appendChild(surface);
  surface.getBoundingClientRect = () => rect(100, 500, 740, 170);
  textarea.getBoundingClientRect = () => rect(101, 501, 738, 120);
  return textarea;
};

let frames;
let now;
beforeEach(() => {
  frames = new Map();
  let nextId = 1;
  now = 0;
  window.requestAnimationFrame = jest.fn((cb) => {
    const id = nextId++;
    frames.set(id, cb);
    return id;
  });
  window.cancelAnimationFrame = jest.fn((id) => frames.delete(id));
  jest.spyOn(window.performance, "now").mockImplementation(() => now);
  window.matchMedia = jest.fn().mockReturnValue({
    matches: false,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  });
});

afterEach(() => {
  clearSendOrigin();
  jest.restoreAllMocks();
  document.body.innerHTML = "";
});

const runFrames = (count, stepMs = 16) => {
  for (let i = 0; i < count; i += 1) {
    now += stepMs;
    const pending = [...frames.entries()];
    frames.clear();
    pending.forEach(([, cb]) => cb(now));
  }
};

const bubbleOf = (container, id) =>
  container.querySelector(`[data-message-id="${id}"] [data-send-morph-target]`);
const ghost = () => document.querySelector("[data-send-morph-ghost]");

test("target text follows the bubble's whitespace while the draft keeps its line breaks", () => {
  const text = "First line\nSecond line";
  const origin = captureSendOrigin({ textarea: composer(), text });
  const bubble = document.createElement("div");
  bubble.textContent = text;
  bubble.style.whiteSpace = "normal";
  bubble.getBoundingClientRect = () => rect(500, 100, 180, 41);
  document.body.appendChild(bubble);

  const morph = runSendMorph({ origin, bubble, text, hiddenRows: [] });
  try {
    const [targetText, originText] = ghost().children;
    expect(targetText.style.whiteSpace).toBe("normal");
    expect(originText.style.whiteSpace).toBe("pre-wrap");
  } finally {
    morph.finish();
  }
});

test("a rich bubble lands as a copy of its own content", () => {
  const text = "hi @Codex 🎉";
  const origin = captureSendOrigin({ textarea: composer(), text });
  const bubble = document.createElement("div");
  bubble.innerHTML = '<span data-kind="pill">@Codex</span> <span data-kind="glyph">🎉</span>';
  bubble.getBoundingClientRect = () => rect(500, 100, 180, 41);
  document.body.appendChild(bubble);

  const morph = runSendMorph({ origin, bubble, text, hiddenRows: [], cloneContent: true });
  try {
    const [targetText] = ghost().children;
    expect(targetText.querySelector('[data-kind="pill"]').textContent).toBe("@Codex");
    expect(targetText.querySelector('[data-kind="glyph"]')).not.toBeNull();
    expect(targetText.textContent).toBe(bubble.textContent);
  } finally {
    morph.finish();
  }
});

test("a rich bubble's copy follows its content while it flies", async () => {
  /* A room's Markdown mounts without the attribute its shared stylesheet
     matches and gets it in a re-render of its own, after the morph took its
     copy. The copy must pick that up, or the text flies in the page's
     default font and margins. */
  const text = "hello";
  const origin = captureSendOrigin({ textarea: composer(), text });
  const bubble = document.createElement("div");
  bubble.innerHTML = '<div class="room-markdown"><div><p>hello</p></div></div>';
  bubble.getBoundingClientRect = () => rect(500, 100, 180, 41);
  document.body.appendChild(bubble);

  const morph = runSendMorph({ origin, bubble, text, hiddenRows: [], cloneContent: true });
  try {
    const [targetText] = ghost().children;
    const before = targetText.querySelector(".room-markdown");
    expect(before.hasAttribute("data-markdown-sid")).toBe(false);

    /* Our own write to the bubble's style is not a change of content. */
    bubble.style.opacity = "0.99";
    await Promise.resolve();
    expect(targetText.querySelector(".room-markdown")).toBe(before);

    bubble.querySelector(".room-markdown").setAttribute("data-markdown-sid", "s1");
    await Promise.resolve();
    expect(
      targetText.querySelector(".room-markdown").getAttribute("data-markdown-sid"),
    ).toBe("s1");
    expect(targetText.textContent).toBe("hello");
  } finally {
    morph.finish();
  }
});

/* The same, end to end with the real Markdown a room bubble renders: its
   stylesheet attribute arrives in a re-render after the morph's commit. */
const MarkdownHarness = ({ messages }) => {
  const messagesRef = useRef(null);
  const columnRef = useRef(null);
  useSendMorph({
    chatId: "room-1",
    messages,
    isAtBottom: true,
    messagesRef,
    columnRef,
    cloneBubbleContent: true,
  });
  return (
    <div ref={messagesRef}>
      <div ref={columnRef}>
        {messages.map((m, i) => (
          <div key={m.id} data-message-id={m.id}>
            <div
              data-send-morph-target={m.role === "user" ? "true" : undefined}
              ref={(node) => {
                if (node) node.getBoundingClientRect = () => rect(500, 100 + i * 60, 80, 41);
              }}
            >
              <Markdown className="room-markdown" markdown={m.content} style={{ fontSize: 14.5, blockGap: 8 }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

test("a room bubble's Markdown flies with the stylesheet it lands with", async () => {
  const before = [{ id: "a1", role: "assistant", content: "answer" }];
  const after = [...before, { id: "u2", role: "user", content: "hello" }];
  const tree = (messages) => (
    <ConfigContext.Provider value={{ theme: {} }}>
      <MarkdownHarness messages={messages} />
    </ConfigContext.Provider>
  );
  const view = render(tree(before));
  captureSendOrigin({ textarea: composer(), text: "hello" });
  act(() => {
    view.rerender(tree(after));
  });
  await Promise.resolve();

  const real = view.container.querySelector('[data-message-id="u2"] .room-markdown');
  const copy = ghost().querySelector(".room-markdown");
  expect(real.getAttribute("data-markdown-sid")).toBeTruthy();
  expect(copy.getAttribute("data-markdown-sid")).toBe(real.getAttribute("data-markdown-sid"));
  view.unmount();
});

test("a bubble that leaves the list mid-flight ends the morph", () => {
  const text = "hello";
  const origin = captureSendOrigin({ textarea: composer(), text });
  const bubble = document.createElement("div");
  bubble.textContent = text;
  bubble.getBoundingClientRect = () => rect(500, 100, 80, 41);
  document.body.appendChild(bubble);

  const morph = runSendMorph({ origin, bubble, text, hiddenRows: [] });
  morph.start();
  expect(ghost()).not.toBeNull();
  bubble.remove();
  runFrames(1);
  expect(ghost()).toBeNull();
});

test.each([
  [false, ""],
  [true, "collapse"],
])("concealed rows are inert and restore their prior state (%s, %s)", (inert, visibility) => {
  const text = "hello";
  const origin = captureSendOrigin({ textarea: composer(), text });
  const bubble = document.createElement("div");
  bubble.getBoundingClientRect = () => rect(500, 100, 80, 41);
  const row = document.createElement("div");
  row.appendChild(document.createElement("button"));
  row.inert = inert;
  row.style.visibility = visibility;
  document.body.append(bubble, row);

  const morph = runSendMorph({ origin, bubble, text, hiddenRows: [row] });
  try {
    expect(row.inert).toBe(true);
    expect(row.style.visibility).toBe("hidden");
  } finally {
    morph.finish();
  }
  expect(row.inert).toBe(inert);
  expect(row.style.visibility).toBe(visibility);
});

test("morphs a matching send, then restores every node it touched", () => {
  const { container, rerender } = render(<Harness messages={history} />);
  captureSendOrigin({ textarea: composer(), text: "hello" });

  rerender(<Harness messages={appended} />);
  expect(bubbleOf(container, "u2").style.visibility).toBe("hidden");
  expect(container.querySelector('[data-message-id="a2"]').style.visibility).toBe("hidden");
  expect(container.querySelector('[data-message-id="a2"]').inert).toBe(true);
  expect(ghost()).not.toBeNull();
  // Frame 0 is the composer box itself.
  expect(ghost().style.left).toBe("100px");
  expect(ghost().style.top).toBe("500px");
  expect(ghost().style.height).toBe("170px");

  act(() => runFrames(Math.ceil(SEND_MORPH_MAX_MS / 16) + 2));
  expect(ghost()).toBeNull();
  expect(bubbleOf(container, "u2").style.visibility).toBe("");
  expect(container.querySelector('[data-message-id="a2"]').style.visibility).toBe("");
  expect(container.querySelector('[data-message-id="a2"]').inert).not.toBe(true);
  expect(container.querySelector('[data-testid="column"]').style.transform).toBe("");
});

test("an append with no recorded send stays instant", () => {
  const { container, rerender } = render(<Harness messages={history} />);
  rerender(<Harness messages={appended} />);
  expect(ghost()).toBeNull();
  expect(bubbleOf(container, "u2").style.visibility).toBe("");
});

test("a reader scrolled away from the bottom gets no morph", () => {
  const { rerender } = render(<Harness messages={history} isAtBottom={false} />);
  captureSendOrigin({ textarea: composer(), text: "hello" });
  rerender(<Harness messages={appended} isAtBottom={false} />);
  expect(ghost()).toBeNull();
});

test("a rich bubble whose text differs from the draft gets no morph", () => {
  const { rerender } = render(<Harness messages={history} />);
  captureSendOrigin({ textarea: composer(), text: "hello" });
  rerender(
    <Harness
      messages={[
        ...history,
        { id: "u2", role: "user", content: "hello there" },
      ]}
    />,
  );
  expect(ghost()).toBeNull();
});

test("reduced motion skips the morph", () => {
  window.matchMedia = jest.fn().mockReturnValue({
    matches: true,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  });
  const { rerender } = render(<Harness messages={history} />);
  captureSendOrigin({ textarea: composer(), text: "hello" });
  rerender(<Harness messages={appended} />);
  expect(ghost()).toBeNull();
});

test("switching chats mid-flight ends the morph at once", () => {
  const { container, rerender } = render(<Harness messages={history} />);
  captureSendOrigin({ textarea: composer(), text: "hello" });
  rerender(<Harness messages={appended} />);
  expect(ghost()).not.toBeNull();
  const bubble = bubbleOf(container, "u2");
  const assistantRow = container.querySelector('[data-message-id="a2"]');
  expect(assistantRow.inert).toBe(true);
  rerender(<Harness chatId="chat-2" messages={history} />);
  expect(ghost()).toBeNull();
  expect(bubble.style.visibility).toBe("");
  expect(assistantRow.style.visibility).toBe("");
  expect(assistantRow.inert).not.toBe(true);
});

test("unmount immediately restores the concealed assistant row", () => {
  const { container, rerender, unmount } = render(<Harness messages={history} />);
  captureSendOrigin({ textarea: composer(), text: "hello" });
  rerender(<Harness messages={appended} />);
  const row = container.querySelector('[data-message-id="a2"]');
  expect(row.inert).toBe(true);

  unmount();

  expect(ghost()).toBeNull();
  expect(row.style.visibility).toBe("");
  expect(row.inert).not.toBe(true);
});

test("old rows that moved before the hook ran are glided from where they were", () => {
  const { container, rerender } = render(<Harness messages={history} />);
  captureSendOrigin({ textarea: composer(), text: "hello" });
  rerender(<Harness messages={appended} snapTo={90} />);
  // The list pinned itself to the bottom (old rows up 90px) before the morph
  // hook ran; the column is pushed back so the first painted frame shows the
  // rows where they were. A render-time window shift moves them the same way.
  expect(container.querySelector('[data-testid="column"]').style.transform).toBe(
    "translateY(90.00px)",
  );
  act(() => runFrames(Math.ceil(SEND_MORPH_MAX_MS / 16) + 2));
  expect(container.querySelector('[data-testid="column"]').style.transform).toBe("");
});

test("old rows that moved because the mounted window shifted are glided too", () => {
  const { container, rerender } = render(<Harness messages={history} />);
  captureSendOrigin({ textarea: composer(), text: "hello" });
  // The window drops the first row in the same render that appends the
  // turn, so the anchor row moves up one 60px slot.
  rerender(<Harness messages={appended.slice(1)} />);
  expect(container.querySelector('[data-testid="column"]').style.transform).toBe(
    "translateY(60.00px)",
  );
});

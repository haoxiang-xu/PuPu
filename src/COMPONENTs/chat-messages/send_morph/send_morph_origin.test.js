import {
  SEND_MORPH_ORIGIN_TTL_MS,
  captureSendOrigin,
  clearSendOrigin,
  consumeSendOrigin,
  findComposerSurface,
} from "./send_morph_origin";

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

const buildComposer = () => {
  const surface = document.createElement("div");
  surface.style.borderTopLeftRadius = "22px";
  surface.style.borderTopWidth = "1px";
  surface.style.borderTopStyle = "solid";
  const inner = document.createElement("div");
  const textarea = document.createElement("textarea");
  textarea.style.paddingLeft = "12px";
  textarea.style.paddingRight = "60px";
  textarea.style.paddingTop = "12px";
  inner.appendChild(textarea);
  surface.appendChild(inner);
  document.body.appendChild(surface);
  surface.getBoundingClientRect = () => rect(100, 500, 740, 170);
  textarea.getBoundingClientRect = () => rect(101, 501, 738, 120);
  Object.defineProperty(textarea, "clientWidth", { value: 738, configurable: true });
  Object.defineProperty(textarea, "clientHeight", { value: 120, configurable: true });
  Object.defineProperty(textarea, "scrollHeight", { value: 120, configurable: true });
  return { surface, textarea };
};

afterEach(() => {
  clearSendOrigin();
  document.body.innerHTML = "";
});

test("finds the rounded, bordered box around the textarea", () => {
  const { surface, textarea } = buildComposer();
  expect(findComposerSurface(textarea)).toBe(surface);
});

test("records the composer box and text inset, then hands it over once", () => {
  const { textarea } = buildComposer();
  const origin = captureSendOrigin({ textarea, text: "  hello  ", now: 1000 });
  expect(origin).toMatchObject({
    text: "hello",
    box: { left: 100, top: 500, width: 740, height: 170 },
    radius: 22,
    insetLeft: 13,
    insetTop: 13,
    textWidth: 666,
  });
  expect(consumeSendOrigin("hello", 1100)).toBe(origin);
  expect(consumeSendOrigin("hello", 1100)).toBeNull();
});

test("a different message or a late append gets no origin", () => {
  const { textarea } = buildComposer();
  captureSendOrigin({ textarea, text: "hello", now: 1000 });
  expect(consumeSendOrigin("/skill hello", 1100)).toBeNull();
  // The mismatch consumed it: a later matching append cannot pick it up.
  expect(consumeSendOrigin("hello", 1100)).toBeNull();

  captureSendOrigin({ textarea, text: "hello", now: 1000 });
  expect(
    consumeSendOrigin("hello", 1000 + SEND_MORPH_ORIGIN_TTL_MS + 1),
  ).toBeNull();
});

test("skipped, empty or scrolled drafts record nothing", () => {
  const { textarea } = buildComposer();
  expect(captureSendOrigin({ textarea, text: "hello", skip: true })).toBeNull();
  expect(captureSendOrigin({ textarea, text: "   " })).toBeNull();
  Object.defineProperty(textarea, "scrollHeight", { value: 400, configurable: true });
  expect(captureSendOrigin({ textarea, text: "hello" })).toBeNull();
  expect(consumeSendOrigin("hello")).toBeNull();
});

test("a new capture replaces the previous one", () => {
  const { textarea } = buildComposer();
  captureSendOrigin({ textarea, text: "first", now: 1000 });
  captureSendOrigin({ textarea, text: "second", now: 1001 });
  expect(consumeSendOrigin("first", 1002)).toBeNull();
});

test("takes the visible ink from the caret when an overlay paints the text", () => {
  const { textarea } = buildComposer();
  textarea.style.color = "transparent";
  textarea.style.caretColor = "rgb(230, 230, 230)";
  const origin = captureSendOrigin({ textarea, text: "hello" });
  expect(origin.color).toBe("rgb(230, 230, 230)");
});

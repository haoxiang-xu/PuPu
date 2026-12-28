import { render } from "@testing-library/react";
import StoreAppIcon, {
  coverScaleFor,
  isFirstPartyStoreItem,
  resolveStoreIconSpec,
  svgPlateOf,
  systemColorFor,
} from "./store_app_icon";

/* #207: every store icon is a flat squircle — one solid tile colour and a
   filled mark. No gradient, highlight, shadow or stroked line art. */
const renderIcon = (item) => render(<StoreAppIcon {...item} />).container;

const assertFlat = (container) => {
  const svg = container.querySelector('[data-testid="app-icon"]');
  expect(svg).toBeInTheDocument();
  expect(container.querySelector("linearGradient, radialGradient, filter")).toBeNull();
  for (const node of container.querySelectorAll("path, circle, rect, line, polyline")) {
    const stroke = node.getAttribute("stroke");
    expect(stroke === null || stroke === "none").toBe(true);
  }
};

describe("StoreAppIcon", () => {
  test("a curated toolkit gets its brand tile and official mark", () => {
    const spec = resolveStoreIconSpec({ toolkitId: "mcp.dev.github-remote" });
    const fallback = resolveStoreIconSpec({ toolkitId: "mcp.unknown.thing", name: "Thing" });
    expect(typeof spec.fill).toBe("string");
    expect(typeof spec.mark).toBe("function");
    expect(fallback.fill).toBe(systemColorFor("mcp.unknown.thing"));
  });

  test("an item with no icon gets its initial on a system colour", () => {
    const container = renderIcon({ toolkitId: "mcp.custom.home", name: "home bridge" });
    expect(container.textContent).toBe("H");
    assertFlat(container);
  });

  test("a dark accent becomes the tile; a near-white one falls back to a system colour", () => {
    expect(resolveStoreIconSpec({ name: "A", accent: "#1d4ed8" }).fill).toBe("#1d4ed8");
    expect(resolveStoreIconSpec({ name: "A", packId: "p", accent: "#fafafa" }).fill).toBe(
      systemColorFor("p"),
    );
  });

  test("a single-colour SVG icon becomes that colour as the tile, with the mark in white", () => {
    const content =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#635bff" d="M0 0h24v24H0z"/></svg>';
    const spec = resolveStoreIconSpec({
      name: "Pay",
      icon: { type: "file", mimeType: "image/svg+xml", content },
    });
    expect(spec.fill.toLowerCase()).toBe("#635bff");
  });

  test("a PNG icon sits on a white tile inside the squircle", () => {
    const container = renderIcon({
      name: "Img",
      icon: { type: "file", mimeType: "image/png", content: "aWNvbg==" },
    });
    expect(
      container.querySelector('image[href="data:image/png;base64,aWNvbg=="]'),
    ).toBeInTheDocument();
    assertFlat(container);
  });

  test.each([
    "mcp.dev.github-remote",
    "mcp.productivity.notion-remote",
    "mcp.workspace.filesystem",
    "mcp.memory.memory",
    "skillpack.frontend-design",
  ])("%s renders flat", (id) => {
    assertFlat(renderIcon({ toolkitId: id, packId: id, name: id }));
  });

  test("no cut-out ring unless asked for", () => {
    const plain = renderIcon({ name: "A" });
    const ringed = render(<StoreAppIcon name="A" cutout />).container;
    expect(ringed.querySelectorAll("path").length).toBe(plain.querySelectorAll("path").length + 1);
  });
});

/* #207 follow-up: an image that is itself an app icon fills the tile and
   is clipped to the squircle; PuPu's own apps are never shown shrunk. */
describe("StoreAppIcon — whole app artwork", () => {
  /* Shape of Plan's real icon.svg: a gradient plate with rx 5 on 16. */
  const PLATED_SVG =
    '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">' +
    '<g clip-path="url(#c)"><rect width="16" height="16" rx="5" fill="url(#p)"/>' +
    '<path d="M5 8L7 10L11.5 6" stroke="white" stroke-width="2.5"/></g>' +
    '<defs><linearGradient id="p"><stop stop-color="#38f"/></linearGradient></defs></svg>';
  const MARK_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#000" d="M2 2h20v20H2z"/></svg>';

  const imageOf = (container) => container.querySelector("image");
  const clipped = (container) =>
    Boolean(container.querySelector("clipPath") && container.querySelector("g[clip-path]"));

  test("finds a full-canvas plate and its corner radius", () => {
    expect(svgPlateOf(PLATED_SVG)).toEqual({ rho: 5 / 16, fill: null });
    expect(
      svgPlateOf('<svg viewBox="0 0 10 10"><rect x="0" y="0" width="10" height="10" fill="#315D8E"/></svg>'),
    ).toEqual({ rho: 0, fill: "#315D8E" });
    expect(svgPlateOf(MARK_SVG)).toBeNull();
    expect(svgPlateOf('<svg viewBox="0 0 16 16"><rect width="8" height="8"/></svg>')).toBeNull();
  });

  test("the cover scale grows with the plate's corner radius", () => {
    expect(coverScaleFor(0)).toBe(1);
    const round = coverScaleFor(5 / 16);
    expect(round).toBeGreaterThan(1);
    expect(round).toBeLessThan(1.12);
    expect(coverScaleFor(0.45)).toBeGreaterThan(round);
  });

  test("a plated SVG fills the tile, scaled to hide its own corners, clipped to the squircle", () => {
    const container = renderIcon({
      name: "Plan",
      toolkitId: "plan",
      firstParty: true,
      icon: { type: "file", mimeType: "image/svg+xml", content: PLATED_SVG },
    });
    const image = imageOf(container);
    const scale = coverScaleFor(5 / 16);
    expect(Number(image.getAttribute("width"))).toBeCloseTo(100 * scale, 5);
    expect(Number(image.getAttribute("x"))).toBeCloseTo((100 - 100 * scale) / 2, 5);
    expect(clipped(container)).toBe(true);
    assertFlat(container);
  });

  test("a first-party PNG fills the tile; a third-party PNG keeps its white plate", () => {
    const icon = { type: "file", mimeType: "image/png", content: "aWNvbg==" };
    const own = renderIcon({ name: "Own", firstParty: true, icon });
    expect(imageOf(own).getAttribute("width")).toBe("100");
    expect(clipped(own)).toBe(true);

    const theirs = renderIcon({ name: "Theirs", icon });
    expect(clipped(theirs)).toBe(false);
    expect(Number(imageOf(theirs).getAttribute("width"))).toBeLessThan(100);
  });

  test("an official mark is still drawn on its tile, not stretched to fill it", () => {
    const container = renderIcon({
      name: "Mark",
      icon: { type: "file", mimeType: "image/svg+xml", content: MARK_SVG },
    });
    expect(clipped(container)).toBe(false);
  });

  test("first party means PuPu's own builtin, not bundled third-party software", () => {
    expect(isFirstPartyStoreItem({ toolkitId: "plan", source: "builtin" })).toBe(true);
    expect(isFirstPartyStoreItem({ toolkitId: "agent_reach", source: "builtin" })).toBe(false);
    expect(isFirstPartyStoreItem({ toolkitId: "mcp.dev.github-remote", source: "mcp" })).toBe(false);
  });
});

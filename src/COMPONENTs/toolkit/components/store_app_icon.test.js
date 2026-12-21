import { render } from "@testing-library/react";
import StoreAppIcon, { resolveStoreIconSpec, systemColorFor } from "./store_app_icon";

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

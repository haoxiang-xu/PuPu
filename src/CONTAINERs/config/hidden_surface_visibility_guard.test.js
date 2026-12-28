// src/CONTAINERs/config/hidden_surface_visibility_guard.test.js
//
// The shell keeps whole surfaces mounted and hides them with
// `visibility: hidden` instead of unmounting them: the chat page while the
// Agents workspace (or, with chat rooms, a room) is in front, the Agents
// workspace and its detail panel while the chat is in front, and the three
// panes of the side menu. That keeps a stream in flight, a draft, a
// selection and a viewport alive across a visit.
//
// CSS lets any descendant opt back in: `visibility: visible` on an element
// under a hidden box overrides the inherited `hidden` and paints that element
// over the view in front. That is how the chat minimap's rail and the
// new-chat model chips leaked into the chat room.
//
// Rule: an element rendered in place never sets visibility to "visible". To
// show it, leave visibility unset so it inherits, and only ever set "hidden".
// The only exceptions are elements portalled into document.body, which sit
// outside every hidden surface; each is listed in PORTAL_EXEMPT and must
// still portal to document.body.
//
// Adding an exemption: only for an element that is portalled into
// document.body (createPortal(..., document.body) or a root appended to it).
// Add its file to PORTAL_EXEMPT with a regex that proves the portal, and a
// comment saying where it portals. Anything rendered in place is not
// exempt: drop the "visible" and let it inherit instead.
//
// The scan is whole-file over src, not per line, and the pattern test below
// proves it catches the forms that leaked.
import fs from "fs";
import path from "path";
import { render } from "@testing-library/react";
import VariableSettings from "../../COMPONENTs/agents/pages/recipes_page/detail_panel/variable_settings";

const ROOT = process.cwd();
const SCAN_ROOT = "src";
const SKIP_DIRS = new Set(["node_modules", "__fixtures__", "build", "dist", "coverage"]);

const PORTAL_EXEMPT = {
  // The bubble portals into a shared root appended to document.body.
  [path.join("src", "BUILTIN_COMPONENTs", "tooltip", "tooltip.js")]:
    /document\.body\.appendChild\(_sharedPortalRoot\)/,
  // The popover portals straight into document.body.
  [path.join("src", "BUILTIN_COMPONENTs", "color_picker", "color_picker.js")]:
    /createPortal\([\s\S]*document\.body/,
};

// style={{ visibility: cond ? "visible" : "hidden" }}, el.style.visibility =
// "visible", and CSS text such as "visibility:visible" / "visibility: visible".
// [^,;}] keeps a match inside one declaration. Newlines are allowed on
// purpose: a formatter can wrap the value onto the next line.
const FORCED_VISIBLE = [
  /visibility\s*[:=][^,;}]*["'`]visible["'`]/g,
  /visibility\s*:\s*visible\b/g,
];

const walk = (dir, out) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out);
      continue;
    }
    if (/\.(js|jsx|cjs|mjs|css)$/.test(entry.name) && !/\.test\.[cm]?jsx?$/.test(entry.name)) {
      out.push(path.relative(ROOT, full));
    }
  }
  return out;
};

const findForcedVisible = (source) => {
  const hits = [];
  FORCED_VISIBLE.forEach((regex) => {
    regex.lastIndex = 0;
    let match;
    while ((match = regex.exec(source))) {
      hits.push({
        line: source.slice(0, match.index).split("\n").length,
        text: match[0],
      });
    }
  });
  return hits;
};

test("the pattern catches the forms that leaked and passes the fixed forms", () => {
  expect(findForcedVisible('visibility: position ? "visible" : "hidden",')).toHaveLength(1);
  expect(findForcedVisible('visibility: inAgents ? "hidden" : "visible",')).toHaveLength(1);
  expect(findForcedVisible('el.style.visibility = visible ? "visible" : "hidden";')).toHaveLength(1);
  expect(findForcedVisible('"[x]{visibility:visible;}"')).toHaveLength(1);
  // formatter-wrapped value on the next line
  expect(findForcedVisible('visibility:\n          active ? "visible" : "hidden",')).toHaveLength(1);
  expect(findForcedVisible('el.style.visibility =\n  shown ? "visible" : "hidden";')).toHaveLength(1);
  expect(findForcedVisible('visibility:\n          active ? undefined : "hidden",')).toHaveLength(0);
  expect(findForcedVisible('visibility: position ? undefined : "hidden",')).toHaveLength(0);
  expect(findForcedVisible('el.style.visibility = visible ? "" : "hidden";')).toHaveLength(0);
  expect(findForcedVisible('transition: "visibility 0.32s",')).toHaveLength(0);
});

test("the scan reaches the surfaces that are hidden in place", () => {
  const files = walk(path.join(ROOT, SCAN_ROOT), []);
  // A broken walk would scan nothing and pass trivially.
  [
    path.join("src", "CONTAINERs", "config", "container.js"),
    path.join("src", "PAGEs", "chat", "model_chip_row.js"),
    path.join("src", "COMPONENTs", "chat-messages", "components", "message_minimap.js"),
    path.join("src", "COMPONENTs", "agents", "agents_workspace.js"),
    path.join("src", "COMPONENTs", "rooms", "room_workspace_host.js"),
    path.join("src", "COMPONENTs", "side-menu", "side_menu.js"),
  ].forEach((rel) => expect(files).toContain(rel));
});

test("no element rendered in place forces visibility: visible", () => {
  const offenders = [];
  walk(path.join(ROOT, SCAN_ROOT), []).forEach((rel) => {
    const source = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const hits = findForcedVisible(source);
    if (!hits.length) return;
    if (PORTAL_EXEMPT[rel]) {
      // An exempt file must still portal to document.body; if it stops,
      // its "visible" is in place again and has to go.
      expect({ rel, portalsToBody: PORTAL_EXEMPT[rel].test(source) }).toEqual({
        rel,
        portalsToBody: true,
      });
      return;
    }
    hits.forEach((hit) => offenders.push(`${rel}:${hit.line}  ${hit.text}`));
  });
  expect(offenders).toEqual([]);
});

// Runtime check alongside the static scan: a real in-place disclosure
// (an Agents detail-panel section) opened inside a hidden surface must
// compute hidden all the way down.
test("an open detail-panel section inside a hidden surface computes hidden", () => {
  const host = document.createElement("div");
  host.style.visibility = "hidden";
  document.body.appendChild(host);
  render(
    <VariableSettings id="v" testid="vs" expanded isDark={false} footer={<button>ok</button>}>
      <span>body</span>
    </VariableSettings>,
    { container: host },
  );
  const all = host.querySelectorAll("*");
  expect(all.length).toBeGreaterThan(3);
  all.forEach((el) => {
    expect(el.style.visibility).not.toBe("visible");
    expect(window.getComputedStyle(el).visibility).toBe("hidden");
  });
  document.body.removeChild(host);
});

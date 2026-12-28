import { renderToStaticMarkup } from "react-dom/server.node";
import { ConfigContext } from "../../CONTAINERs/config/context";
import { resetStoreNavigation, setStorePage, setStoreQuery } from "../../SERVICEs/store_navigation";
import SideMenuStorePane from "./side_menu_store_pane";

jest.mock("../toolkit/store_actions", () => ({ useInstalledPluginCount: () => 12 }));
jest.mock("../../BUILTIN_COMPONENTs/icon/icon", () => ({ color }) => (
  <span data-icon-color={color} />
));

/* Inspect serialized styles since jsdom discards color declarations with var(). */
const installedRow = (isDark = false) => {
  const pane = document.createElement("div");
  pane.innerHTML = renderToStaticMarkup(
    <ConfigContext.Provider value={{ appMode: "store", theme: {}, onThemeMode: isDark ? "dark_mode" : "light_mode" }}>
      <SideMenuStorePane isDark={isDark} t={(key) => key} />
    </ConfigContext.Provider>,
  );
  return pane.querySelector('[data-testid="store-nav-installed"]');
};

afterEach(resetStoreNavigation);

test("the current light store row uses the sidebar fill and ink for its label, icon and count without bolding", () => {
  setStorePage("installed");
  const row = installedRow();
  const button = row.querySelector('button[aria-current="page"]');
  const ink = "var(--pupu-sidebar-selection-text, var(--pupu-text))";
  expect(button.getAttribute("style")).toContain("background-color:var(--pupu-sidebar-selection, rgba(120,120,128,0.16))");
  expect(button.getAttribute("style")).toContain(`color:${ink}`);
  expect(button.querySelector("[data-icon-color]")).toHaveAttribute("data-icon-color", ink);
  expect(row.lastElementChild).toHaveTextContent("12");
  expect(row.lastElementChild.getAttribute("style")).toContain("color:var(--pupu-sidebar-selection-text, var(--pupu-text-muted))");
  expect(row.outerHTML).not.toContain("font-weight");
});

test("the dark store selection and a search with no selected page keep the original styles", () => {
  setStorePage("installed");
  const dark = installedRow(true);
  expect(dark.querySelector("button").getAttribute("style")).toContain("background-color:rgba(120,120,128,0.32)");
  expect(dark.outerHTML).not.toContain("--pupu-sidebar-selection");
  setStoreQuery("notion");
  const searching = installedRow();
  expect(searching.querySelector("button")).not.toHaveAttribute("aria-current");
  expect(searching.outerHTML).not.toContain("--pupu-sidebar-selection");
  expect(searching.lastElementChild.getAttribute("style")).toContain("color:var(--pupu-text-muted)");
});

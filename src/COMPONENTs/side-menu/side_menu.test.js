import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";

import SideMenu from "./side_menu";
import TitleBar from "../../BUILTIN_COMPONENTs/electron/title_bar";
import { ConfigContext, LocaleContext } from "../../CONTAINERs/config/context";
import { writeFeatureFlags } from "../../SERVICEs/feature_flags";
import { writePlatformOverride } from "../../SERVICEs/platform_presentation";
import { getAgentsSidebarSearch, setAgentsSidebarSearch } from "../../SERVICEs/agents_sidebar_search";
import { DRILL_TRAIL_RELEASE_MS, clearAgentsDrillTrail, resetAgentsDrillTrail, setAgentsDrillTrail } from "../../SERVICEs/agents_drill_trail";
import { __resetRoomsStoreForTests, getRoomsState, openRoom, refreshRooms } from "../../SERVICEs/rooms_store";
import { subscribeAgentsHome } from "../../SERVICEs/agents_home";
import { SCROLLBAR_THICKNESS } from "../../BUILTIN_COMPONENTs/class/scrollable";
import {
  getStoreNavigation,
  resetStoreNavigation,
  setStoreDetail,
  setStorePage,
  setStoreQuery,
  subscribeStoreDetailClose,
} from "../../SERVICEs/store_navigation";
import { subscribeStoreAction } from "../toolkit/store_actions";

const originalWindowStateAPI = window.windowStateAPI;
const originalRuntime = window.runtime;
const originalOsInfo = window.osInfo;

const installWindowStateAPI = (initialState = { isFullScreen: false }) => {
  let listener = null;
  const actions = [];
  window.windowStateAPI = {
    windowStateEventHandler: (action) => {
      actions.push(action);
      if (action === "get-state") listener?.(initialState);
    },
    windowStateEventListener: (callback) => {
      listener = callback;
      return () => {
        listener = null;
      };
    },
  };
  return {
    actions,
    emit: (state) => listener?.(state),
  };
};

jest.mock("../settings/settings_modal_content", () => ({
  SettingsModalContent: () => {
    throw new Promise(() => {});
  },
}));

jest.mock("../toolkit/plugins_shell", () => ({
  PluginsShell: () => {
    throw new Promise(() => {});
  },
}));

jest.mock("../workspace/workspace_modal_content", () => ({
  WorkspaceModalContent: () => {
    throw new Promise(() => {});
  },
}));

jest.mock("../../BUILTIN_COMPONENTs/icon/icon", () => () => (
  <span data-testid="icon" />
));

jest.mock("../../BUILTIN_COMPONENTs/explorer/explorer", () => () => (
  <div data-testid="explorer" />
));

const renderSideMenu = (nav = {}) =>
  render(
    <ConfigContext.Provider
      value={{
        theme: {},
        onFragment: "side_menu",
        setOnFragment: jest.fn(),
        onThemeMode: "light_mode",
        ...nav,
      }}
    >
      <LocaleContext.Provider value={{ locale: "en", setLocale: jest.fn() }}>
        <SideMenu />
      </LocaleContext.Provider>
    </ConfigContext.Provider>,
  );

const SidebarControls = () => {
  const [onFragment, setOnFragment] = useState("main");
  return (
    <ConfigContext.Provider value={{ theme: {}, onFragment, setOnFragment, onThemeMode: "light_mode" }}>
      <LocaleContext.Provider value={{ locale: "en", setLocale: jest.fn() }}>
        <TitleBar />
        <SideMenu />
      </LocaleContext.Provider>
    </ConfigContext.Provider>
  );
};

describe("sidebar toggle accessibility", () => {
  afterEach(() => {
    window.windowStateAPI = originalWindowStateAPI;
    window.runtime = originalRuntime;
    window.osInfo = originalOsInfo;
  });

  test("one trail moves between the title bar and the sidebar without losing the current page", () => {
    render(<SidebarControls />);
    const assertPath = (placement) => {
      expect(screen.getAllByTestId("side-menu-breadcrumb")).toHaveLength(1);
      const path = screen.getByTestId("side-menu-breadcrumb");
      expect(path.parentElement).toHaveAttribute("data-placement", placement);
      expect(within(path).getByTestId("side-menu-crumb-home")).toHaveAttribute("aria-current", "page");
    };
    assertPath("title-bar");
    fireEvent.click(screen.getByLabelText("Open sidebar"));
    assertPath("sidebar");
    fireEvent.click(screen.getByLabelText("Close sidebar"));
    assertPath("title-bar");
  });

  test("the collapsed Agent Builder still has a working route home", () => {
    const setAppMode = jest.fn();
    renderSideMenu({ onFragment: "main", appMode: "agents", setAppMode });
    expect(screen.getByTestId("side-menu-breadcrumb").parentElement).toHaveAttribute("data-placement", "title-bar");
    expect(screen.getByTestId("side-menu-crumb-agents")).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByTestId("side-menu-crumb-home"));
    expect(setAppMode).toHaveBeenCalledWith("chat");
  });

  test.each(["electron", "web"])("%s retains one focused toggle across both states", (mode) => {
    if (mode === "electron") {
      window.runtime = { isElectron: true, platform: "linux" };
      installWindowStateAPI();
    } else {
      delete window.runtime;
      delete window.windowStateAPI;
    }
    render(<SidebarControls />);
    const toggle = screen.getByRole("button", { name: "Open sidebar", exact: true });
    expect(toggle.style.pointerEvents).toBe("auto");
    expect(screen.queryByRole("button", { name: "Close sidebar", exact: true })).toBeNull();
    toggle.focus();
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Close sidebar", exact: true })).toBe(toggle);
    expect(screen.queryByRole("button", { name: "Open sidebar", exact: true })).toBeNull();
    expect(toggle).toHaveFocus();
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Open sidebar", exact: true })).toBe(toggle);
    expect(toggle).toHaveFocus();
  });
});

describe("SideMenu", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetAgentsDrillTrail();
  });

  afterEach(() => {
    window.windowStateAPI = originalWindowStateAPI;
    window.runtime = originalRuntime;
    window.osInfo = originalOsInfo;
  });

  test("reserves the native lights except during repeated macOS fullscreen transitions", () => {
    window.osInfo = { platform: "darwin" };
    const bridge = installWindowStateAPI({ isFullScreen: true });

    renderSideMenu();

    const toggle = screen.getByLabelText("Close sidebar");
    expect(bridge.actions).toEqual(["get-state"]);
    expect(toggle.style.left).toBe("14px");

    act(() => bridge.emit({ isMaximized: true, isFullScreen: false }));
    expect(toggle.style.left).toBe("90px");
    act(() => bridge.emit({ isFullScreen: true }));
    expect(toggle.style.left).toBe("14px");
    act(() => bridge.emit({ isFullScreen: false }));
    expect(toggle.style.left).toBe("90px");
  });

  test("keeps non-macOS button insets when fullscreen state is reported", () => {
    window.osInfo = { platform: "win32" };
    const bridge = installWindowStateAPI();

    renderSideMenu();

    const toggle = screen.getByLabelText("Close sidebar");
    expect(toggle.style.left).toBe("14px");
    act(() => bridge.emit({ isFullScreen: true }));
    expect(toggle.style.left).toBe("14px");
  });

  test("updates the persistent toggle for presentation platform and fullscreen", () => {
    window.osInfo = { platform: "darwin" };
    window.runtime = { isElectron: true, platform: "darwin" };
    const bridge = installWindowStateAPI();
    renderSideMenu();
    const toggle = screen.getByRole("button", { name: "Close sidebar" });
    expect(toggle.style.left).toBe("90px");
    expect(toggle.style.WebkitAppRegion).toBe("no-drag");
    act(() => writePlatformOverride("win32"));
    expect(toggle.style.left).toBe("14px");
    act(() => writePlatformOverride("darwin"));
    expect(toggle.style.left).toBe("90px");
    act(() => bridge.emit({ isFullScreen: true }));
    expect(toggle.style.left).toBe("14px");
    act(() => bridge.emit({ isFullScreen: false }));
    expect(toggle.style.left).toBe("90px");
    act(() => writePlatformOverride(null));
  });

  test("shows the shipped Agents entry without feature flags", () => {
    renderSideMenu();

    expect(screen.getByText("Agent Builder")).toBeInTheDocument();
  });

  test("a retired false Agents override cannot hide its entry", () => {
    writeFeatureFlags({ enable_user_access_to_agents: false });

    renderSideMenu();

    expect(screen.getByText("Agent Builder")).toBeInTheDocument();
  });

  test("shows the Agents entry when only the characters flag is enabled", () => {
    writeFeatureFlags({ enable_user_access_to_characters: true });

    renderSideMenu();

    expect(screen.getByText("Agent Builder")).toBeInTheDocument();
  });

  test("right-clicking the chats title opens the root context menu", () => {
    renderSideMenu();

    const title = screen.getByText("Chats", { selector: "[data-testid='side-menu-chats-title'] > div" });
    fireEvent.contextMenu(title, {
      clientX: 48,
      clientY: 64,
    });

    expect(screen.getByText("New Folder")).toBeInTheDocument();
    expect(screen.getByText("Import")).toBeInTheDocument();
  });

  test.each([
    ["Settings", null],
    ["Workspaces", null],
  ])(
    "renders %s lazy loading spinner inside a single modal shell",
    async (label, featureFlags) => {
      if (featureFlags) {
        writeFeatureFlags(featureFlags);
      }

      renderSideMenu();

      fireEvent.click(screen.getByText(label));

      const dialog = await screen.findByRole("dialog");
      const spinner = within(dialog).getByRole("status", { name: "Loading" });
      expect(spinner).toBeInTheDocument();
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
      expect(screen.getAllByRole("status", { name: "Loading" })).toEqual([
        spinner,
      ]);
    },
  );

  test("Agents drills the side menu into the Agents pane instead of opening a modal", () => {
    writeFeatureFlags({ enable_user_access_to_agents: true });
    const setAppMode = jest.fn();

    renderSideMenu({ appMode: "chat", setAppMode });
    fireEvent.click(screen.getByText("Agent Builder"));

    expect(setAppMode).toHaveBeenCalledWith("agents");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("the Agents pane hands its slot over to the agent list", () => {
    writeFeatureFlags({ enable_user_access_to_agents: true });
    const setAgentsSidebarSlot = jest.fn();

    renderSideMenu({ appMode: "agents", setAppMode: jest.fn(), setAgentsSidebarSlot });

    const slot = screen.getByTestId("side-menu-agents-slot");
    expect(setAgentsSidebarSlot).toHaveBeenCalledWith(slot);
    expect(screen.getByTestId("side-menu-panes").style.transform).toBe(
      "translateX(-25%)",
    );
    /* The chat pane is the one slid away and hidden. */
    expect(slot.closest("[aria-hidden]")).toBeNull();
  });

  test("Teams drills the side menu into its own pane (#484)", () => {
    const setAppMode = jest.fn();
    renderSideMenu({ appMode: "chat", setAppMode });
    fireEvent.click(
      within(screen.getByTestId("side-menu-teams-entry")).getByRole("button", { name: "Chat Rooms" }),
    );
    expect(setAppMode).toHaveBeenCalledWith("teams");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("in Teams the panes slide to the Teams pane and the chat pane is hidden", () => {
    renderSideMenu({ appMode: "teams", setAppMode: jest.fn() });
    expect(screen.getByTestId("side-menu-panes").style.transform).toBe(
      "translateX(-50%)",
    );
    const pane = screen.getByTestId("side-menu-teams-pane");
    expect(pane.closest("[aria-hidden]")).toBeNull();
    expect(screen.getByTestId("side-menu-teams-rooms-title")).toBeInTheDocument();
    expect(screen.getByTestId("side-menu-teams-agents-title")).toBeInTheDocument();
    /* The chat list is slid away and hidden. */
    expect(screen.getByTestId("side-menu-chats-title").closest("[aria-hidden]")).not.toBeNull();
    expect(screen.getByTestId("side-menu-crumb-teams")).toBeInTheDocument();
  });

  /* #207: the Plugins store is a mode like Teams and the Agent Builder —
     the side menu drills into the store's own pane, and the store fills
     the main area instead of a modal. */
  describe("the Plugins store", () => {
    beforeEach(() => resetStoreNavigation());
    afterEach(() => resetStoreNavigation());

    const storeRow = (testId) =>
      within(screen.getByTestId(testId)).getByRole("button");

    test("Plugins drills the side menu into the store instead of opening a modal", () => {
      const setAppMode = jest.fn();
      renderSideMenu({ appMode: "chat", setAppMode });

      fireEvent.click(
        within(screen.getByTestId("side-menu-store-entry")).getByRole("button", { name: "Plugins" }),
      );

      expect(setAppMode).toHaveBeenCalledWith("store");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    test("in the store the panes slide to the store pane and the chat pane is hidden", () => {
      renderSideMenu({ appMode: "store", setAppMode: jest.fn() });

      expect(screen.getByTestId("side-menu-panes").style.transform).toBe("translateX(-75%)");
      const pane = screen.getByTestId("side-menu-store-pane");
      expect(pane.closest("[aria-hidden]")).toBeNull();
      expect(screen.getByTestId("side-menu-chats-title").closest("[aria-hidden]")).not.toBeNull();
      expect(screen.getByTestId("side-menu-crumb-store")).toBeInTheDocument();
      /* Discover, Installed, the categories and the two ways to add your own. */
      for (const id of [
        "store-nav-discover",
        "store-nav-installed",
        "store-nav-developer",
        "store-nav-skills",
        "store-nav-custom-mcp",
        "store-nav-import-skills",
      ]) {
        expect(screen.getByTestId(id)).toBeInTheDocument();
      }
      expect(screen.getByTestId("store-nav-discover")).toHaveAttribute("data-active", "true");
    });

    test("a category row opens that category's page and marks itself active", () => {
      renderSideMenu({ appMode: "store", setAppMode: jest.fn() });

      act(() => {
        fireEvent.click(storeRow("store-nav-developer"));
      });

      expect(getStoreNavigation().page).toBe("category:developer");
      expect(screen.getByTestId("store-nav-developer")).toHaveAttribute("data-active", "true");
      expect(screen.getByTestId("store-nav-discover")).not.toHaveAttribute("data-active");
      expect(screen.getByTestId("side-menu-crumb-category-developer")).toBeInTheDocument();
    });

    test("picking a page clears a running search", () => {
      renderSideMenu({ appMode: "store", setAppMode: jest.fn() });
      act(() => setStoreQuery("notion"));

      act(() => {
        fireEvent.click(storeRow("store-nav-installed"));
      });

      expect(getStoreNavigation()).toEqual(
        expect.objectContaining({ page: "installed", query: "" }),
      );
    });

    test("the add-your-own rows ask the store to open its sub-pages", () => {
      const actions = [];
      const unsubscribe = subscribeStoreAction((kind) => actions.push(kind));
      try {
        renderSideMenu({ appMode: "store", setAppMode: jest.fn() });
        fireEvent.click(storeRow("store-nav-custom-mcp"));
        fireEvent.click(storeRow("store-nav-import-skills"));
      } finally {
        unsubscribe();
      }
      expect(actions).toEqual(["custom_mcp", "import_skills"]);
    });

    test("the side menu search drives the store's search while in the store", () => {
      renderSideMenu({ appMode: "store", setAppMode: jest.fn() });

      const input = within(screen.getByTestId("side-menu-search")).getByRole("textbox");
      fireEvent.change(input, { target: { value: "github" } });

      expect(getStoreNavigation().query).toBe("github");
      expect(screen.getByTestId("side-menu-crumb-search")).toBeInTheDocument();
    });

    test("with a plugin open, the page crumb closes it and the detail crumb names it", () => {
      const closes = jest.fn();
      const unsubscribe = subscribeStoreDetailClose(closes);
      try {
        act(() => {
          setStorePage("category:developer");
          setStoreDetail({ label: "GitHub", icon: "github" });
        });
        renderSideMenu({ appMode: "store", setAppMode: jest.fn() });

        expect(screen.getByTestId("side-menu-crumb-detail")).toHaveTextContent("GitHub");
        fireEvent.click(screen.getByTestId("side-menu-crumb-category-developer"));
      } finally {
        unsubscribe();
      }
      expect(closes).toHaveBeenCalledTimes(1);
    });
  });

  test.each([
    ["chat", "side-menu-chats-title"],
    ["agents", "side-menu-agents-slot"],
    ["teams", "side-menu-teams-rooms-title"],
    ["store", "side-menu-store-pane"],
  ])(
    "in %s mode the whole pane is one scroll, with no clipped region inside it",
    (appMode, insideTestId) => {
      writeFeatureFlags({ enable_user_access_to_agents: true });
      renderSideMenu({ appMode, setAppMode: jest.fn(), setAgentsSidebarSlot: jest.fn() });

      const panes = screen.getByTestId("side-menu-panes");
      const inside = screen.getByTestId(insideTestId);
      const pane = [...panes.children].find((child) => child.contains(inside));
      expect(pane.style.overflowY).toBe("auto");
      expect(pane.className).toBe("scrollable");
      /* Its thumb runs left of the resize handle's 12px strip, not on it. */
      expect(Number(pane.getAttribute("data-sb-wall"))).toBeGreaterThanOrEqual(12);
      /* The rows end before the thumb's column (#484): the right padding
         covers the wall plus the thumb's thickness. */
      const wall = Number(pane.getAttribute("data-sb-wall"));
      expect(parseFloat(pane.style.paddingRight)).toBeGreaterThan(wall + SCROLLBAR_THICKNESS);
      /* The thumb sits midway between the rows' wash and the resize
         pill (#484): pill (centred in the 12px strip, 4px wide) to thumb
         equals thumb to the wash (which stops 3px inside the row). */
      const pillLeftFromEdge = (12 + 4) / 2;
      const thumbRightFromEdge = wall;
      const thumbLeftFromEdge = wall + SCROLLBAR_THICKNESS;
      const washRightFromEdge = parseFloat(pane.style.paddingRight) + 3;
      expect(thumbRightFromEdge - pillLeftFromEdge).toBe(
        washRightFromEdge - thumbLeftFromEdge,
      );
      /* The search above shares the rows' edges, left and right. */
      const search = screen.getByTestId("side-menu-search");
      expect(search.style.right).toBe(pane.style.paddingRight);
      expect(search.style.left).toBe(pane.style.paddingLeft);

      /* Nothing between the pane and its rows scrolls or clips on its own. */
      for (const el of pane.querySelectorAll("*")) {
        expect([el.style.overflow, el.style.overflowY]).not.toContain("auto");
        expect(el.className === "scrollable").toBe(false);
      }
    },
  );

  test("in Teams the breadcrumb names the open room, and Teams goes back to the list", async () => {
    const room = { room_id: "room_a", name: "Release room", updated_at: 1 };
    window.roomAPI = {
      listRooms: async () => ({ rooms: [room] }),
      listMembers: async () => ({ members: [] }),
      listAgents: async () => ({ agents: [] }),
    };
    __resetRoomsStoreForTests();
    renderSideMenu({ appMode: "teams", setAppMode: jest.fn() });
    await act(async () => {
      await refreshRooms();
    });
    expect(screen.queryByTestId("side-menu-crumb-room")).toBeNull();
    act(() => openRoom("room_a"));
    const crumb = screen.getByTestId("side-menu-crumb-room");
    expect(crumb).toHaveTextContent("Release room");
    fireEvent.click(screen.getByTestId("side-menu-crumb-teams"));
    expect(getRoomsState().activeRoomId).toBeNull();
    delete window.roomAPI;
    __resetRoomsStoreForTests();
  });

  test("in Teams the Rooms and Agents sections fold and unfold from their titles", async () => {
    window.roomAPI = {
      listRooms: async () => ({ rooms: [{ room_id: "room_a", name: "Release room", updated_at: 1 }] }),
      listMembers: async () => ({ members: [] }),
      listAgents: async () => ({ agents: [{ agent_id: "ag_1", display_name: "Scout", rooms: [] }] }),
    };
    __resetRoomsStoreForTests();
    renderSideMenu({ appMode: "teams", setAppMode: jest.fn() });
    await act(async () => {
      await refreshRooms();
    });
    const pane = screen.getByTestId("side-menu-teams-pane");
    /* The Explorer is stubbed: count the lists the pane draws. */
    const lists = () => within(pane).queryAllByTestId("explorer").length;
    await waitFor(() => expect(lists()).toBe(2));

    const roomsToggle = screen.getByTestId("side-menu-teams-rooms-title-toggle");
    const agentsToggle = screen.getByTestId("side-menu-teams-agents-title-toggle");
    expect(roomsToggle).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(roomsToggle);
    expect(roomsToggle).toHaveAttribute("aria-expanded", "false");
    /* It eases shut, then leaves: hidden from assistive tech at once. */
    expect(screen.getByTestId("side-menu-teams-rooms-list")).toHaveAttribute("aria-hidden", "true");
    await waitFor(() => expect(lists()).toBe(1));
    /* Rooms' + still works while its list is folded. */
    expect(within(pane).getByRole("button", { name: "New" })).toBeInTheDocument();

    fireEvent.click(agentsToggle);
    expect(agentsToggle).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(lists()).toBe(0));
    expect(screen.getByTestId("side-menu-teams-agents-title")).toBeInTheDocument();

    fireEvent.click(roomsToggle);
    fireEvent.click(agentsToggle);
    expect(lists()).toBe(2);
    await waitFor(() =>
      expect(screen.getByTestId("side-menu-teams-rooms-list").style.gridTemplateRows).toBe("1fr"),
    );
    delete window.roomAPI;
    __resetRoomsStoreForTests();
  });

  test("dragging the edge moves the width without a render per move, then commits it once", () => {
    const setSideMenuWidth = jest.fn();
    const setSideMenuResizing = jest.fn();

    const { container } = renderSideMenu({
      sideMenuWidth: 360,
      setSideMenuWidth,
      setSideMenuResizing,
    });
    expect(container.firstChild).toBeTruthy();

    const handle = screen.getByTestId("side-menu-resize-handle");
    /* jsdom has no PointerEvent, so fireEvent.pointer* drops clientX. */
    const pointer = (target, type, clientX) =>
      act(() => {
        target.dispatchEvent(
          new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 }),
        );
      });
    pointer(handle, "pointerdown", 360);
    expect(setSideMenuResizing).toHaveBeenCalledWith(true);
    pointer(window, "pointermove", 400);
    pointer(window, "pointermove", 2000);
    /* Moves go to the CSS variable, not to app state. */
    expect(setSideMenuWidth).not.toHaveBeenCalled();
    pointer(window, "pointerup", 2000);
    expect(setSideMenuWidth).toHaveBeenCalledTimes(1);
    expect(setSideMenuWidth).toHaveBeenLastCalledWith(560);
    expect(
      document.documentElement.style.getPropertyValue("--pupu-side-menu-width"),
    ).toBe("560px");
    expect(setSideMenuResizing).toHaveBeenLastCalledWith(false);
    document.documentElement.style.removeProperty("--pupu-side-menu-width");
  });

  test("Agents sidebar drag updates its visible width without mutating the shared root style", () => {
    writeFeatureFlags({ enable_user_access_to_agents: true });
    const root = document.documentElement;
    root.style.setProperty("--pupu-side-menu-width", "320px");
    const setSideMenuWidth = jest.fn();
    renderSideMenu({ appMode: "agents", sideMenuWidth: 320, setSideMenuWidth });
    const frames = jest.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    const pointer = (target, type, clientX) =>
      fireEvent(target, new MouseEvent(type, { bubbles: true, clientX, button: 0 }));

    try {
      pointer(screen.getByTestId("side-menu-resize-handle"), "pointerdown", 320);
      frames.mockClear();
      const initialStyle = root.getAttribute("style");
      pointer(window, "pointermove", 350);
      pointer(window, "pointermove", 380);
      expect(frames).toHaveBeenCalledTimes(1);
      act(() => frames.mock.calls[0][0](0));
      expect(root.getAttribute("style")).toBe(initialStyle);
      const liveWidth = Array.from(document.styleSheets)
        .flatMap((sheet) => Array.from(sheet.cssRules))
        .map((rule) => rule.style?.getPropertyValue("--pupu-agents-sidebar-drag-width"))
        .find(Boolean);
      expect(liveWidth).toBe("380px");
      expect(setSideMenuWidth).not.toHaveBeenCalled();
      pointer(window, "pointerup", 380);
      expect(setSideMenuWidth).toHaveBeenCalledWith(380);
      expect(root.style.getPropertyValue("--pupu-side-menu-width")).toBe("380px");
    } finally {
      frames.mockRestore();
      root.style.removeProperty("--pupu-side-menu-width");
    }
  });

  test("the breadcrumb sits above the search: Home on the chat list", () => {
    renderSideMenu({ appMode: "chat", setAppMode: jest.fn() });
    const crumbs = screen.getByTestId("side-menu-breadcrumb");
    const home = screen.getByTestId("side-menu-crumb-home");
    expect(crumbs).toContainElement(home);
    expect(home).toHaveAttribute("aria-label", "Home");
    expect(home).toHaveAttribute("aria-current", "page");
    expect(screen.queryByTestId("side-menu-crumb-agents")).toBeNull();
    const search = screen.getAllByPlaceholderText("Search...")[0];
    expect(Boolean(crumbs.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  });

  test("in the Agents pane it reads Home › Agents: Home goes back, Agents is where you are", () => {
    const setAppMode = jest.fn();
    writeFeatureFlags({ enable_user_access_to_agents: true });
    renderSideMenu({ appMode: "agents", setAppMode });
    const agents = screen.getByTestId("side-menu-crumb-agents");
    expect(agents).toHaveAttribute("aria-current", "page");
    expect(agents).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(agents);
    expect(setAppMode).not.toHaveBeenCalledWith("chat");
    const home = screen.getByTestId("side-menu-crumb-home");
    expect(home).not.toHaveAttribute("aria-disabled");
    fireEvent.click(home);
    expect(setAppMode).toHaveBeenCalledWith("chat");
  });

  test("an open Agent follows the Agent Builder crumb (three levels); drilled in, the graph left behind leads back", async () => {
    /* Lets a crumb that left finish sliding out. */
    const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 250)));
    writeFeatureFlags({ enable_user_access_to_agents: true });
    renderSideMenu({ appMode: "agents", setAppMode: jest.fn() });
    const owner = {};
    const navigate = jest.fn();
    /* Selected, nothing drilled: one grey segment, its icon and its name. */
    act(() => setAgentsDrillTrail(owner, [{ key: "drill-0", label: "Default", depth: null, presentation: null }], navigate));
    await settle();
    /* Home › Agent Builder › Default: the Agent Builder crumb stays. */
    const builder = screen.getByTestId("side-menu-crumb-agents");
    expect(builder).toHaveAttribute("aria-label", "Agent Builder");
    expect(builder).not.toHaveAttribute("aria-current");
    /* The Agent Builder crumb leads back to the builder's home page. */
    const goHome = jest.fn();
    const stopHome = subscribeAgentsHome(goHome);
    fireEvent.click(builder);
    expect(goHome).toHaveBeenCalledTimes(1);
    stopHome();
    const selected = screen.getByTestId("side-menu-crumb-drill-0");
    expect(selected).toHaveAttribute("aria-current", "page");
    expect(selected).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("side-menu-crumb-drill-0-label")).toHaveTextContent("Default");
    expect(screen.getByTestId("side-menu-crumb-drill-0-avatar")).toBeInTheDocument();
    expect(screen.queryByTestId("side-menu-crumb-drill-0-shape")).toBeNull();
    /* Drilled into a subagent: Default › Summarizer, and Default goes back. */
    act(() => setAgentsDrillTrail(owner, [
      { key: "drill-0", label: "Default", depth: 0, presentation: null, ariaLabel: "Back to Default" },
      { key: "drill-1", label: "Summarizer", depth: null, presentation: null },
    ], navigate));
    await settle();
    expect(screen.getByTestId("side-menu-crumb-drill-1")).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByRole("button", { name: "Back to Default" }));
    expect(navigate).toHaveBeenCalledWith(0);
    /* Nothing open: Agents again. */
    act(() => clearAgentsDrillTrail(owner));
    await act(() => new Promise((resolve) => setTimeout(resolve, DRILL_TRAIL_RELEASE_MS)));
    await settle();
    expect(screen.getByTestId("side-menu-crumb-agents")).toBeInTheDocument();
  });

  test("the Agents entry uses the standard button highlight and slides its arrow in from the right", () => {
    writeFeatureFlags({ enable_user_access_to_agents: true });
    const setAppMode = jest.fn();
    renderSideMenu({ appMode: "chat", setAppMode });
    const entry = screen.getByTestId("side-menu-agents-entry");
    const button = within(entry).getByRole("button", { name: "Agent Builder" });
    // Decorative layers have no accessible role to query.
    // eslint-disable-next-line testing-library/no-node-access
    const highlight = button.firstElementChild;
    // eslint-disable-next-line testing-library/no-node-access
    const arrow = button.lastElementChild;
    expect(screen.queryByTestId("side-menu-agents-entry-shape")).toBeNull();
    expect(button).toHaveStyle({ overflow: "hidden" });
    expect(arrow).toHaveStyle({ opacity: "0", transform: "translate(24px, -50%)" });
    expect(highlight).toHaveStyle({ opacity: "0" });
    fireEvent.mouseEnter(button);
    expect(arrow).toHaveStyle({ opacity: "1", transform: "translate(0px, -50%)" });
    expect(highlight).toHaveStyle({ opacity: "1" });
    expect(highlight.style.backgroundColor).not.toBe("transparent");
    fireEvent.mouseLeave(button);
    expect(arrow).toHaveStyle({ opacity: "0", transform: "translate(24px, -50%)" });
    expect(highlight).toHaveStyle({ opacity: "0" });
    fireEvent.click(button);
    expect(setAppMode).toHaveBeenCalledWith("agents");
  });

  test("the Chats title has one + whose menu makes a chat or a folder", () => {
    renderSideMenu({ appMode: "chat", setAppMode: jest.fn() });
    const title = screen.getByTestId("side-menu-chats-title");
    const plus = within(title).getByLabelText("New");
    expect(within(title).getAllByRole("button")).toHaveLength(1);
    fireEvent.click(plus);
    expect(screen.getByText("New Chat")).toBeInTheDocument();
    expect(screen.getByText("New Folder")).toBeInTheDocument();
  });

  test("Teams' + opens a menu that makes a room or adds an agent, as a right-click on its empty space does (#484)", async () => {
    window.roomAPI = {
      listRooms: async () => ({ rooms: [] }),
      listMembers: async () => ({ members: [] }),
      listAgents: async () => ({ agents: [{ agent_id: "ag_1", display_name: "Scout", rooms: [] }] }),
    };
    __resetRoomsStoreForTests();
    renderSideMenu({ appMode: "teams", setAppMode: jest.fn() });
    await act(async () => {
      await refreshRooms();
    });
    const title = screen.getByTestId("side-menu-teams-rooms-title");
    fireEvent.click(within(title).getByLabelText("New"));
    expect(screen.getByText("New Chat Room")).toBeInTheDocument();
    expect(screen.getByText("Add Agent")).toBeInTheDocument();
    /* Never the chat list's menu. */
    expect(screen.queryByText("New Folder")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("Add Agent")).toBeNull());

    fireEvent.contextMenu(screen.getByTestId("side-menu-teams-scroll"), { clientX: 40, clientY: 400 });
    expect(screen.getByText("New Chat Room")).toBeInTheDocument();
    expect(screen.getByText("Add Agent")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("Add Agent")).toBeNull());

    /* A section title has no menu. */
    fireEvent.contextMenu(screen.getByTestId("side-menu-teams-agents-title"));
    expect(screen.queryByText("Add Agent")).toBeNull();
    delete window.roomAPI;
    __resetRoomsStoreForTests();
  });

  test("the breadcrumb's blocks nest: Home is pointed, Agents is notched and squared off", () => {
    writeFeatureFlags({ enable_user_access_to_agents: true });
    renderSideMenu({ appMode: "agents", setAppMode: jest.fn() });
    const home = screen.getByTestId("side-menu-crumb-home");
    const agents = screen.getByTestId("side-menu-crumb-agents");
    expect(home.dataset.notch).toBe("false");
    expect(home.dataset.point).toBe("true");
    expect(agents.dataset.notch).toBe("true");
    expect(agents.dataset.point).toBe("false");
  });

  test("the search field stays put above the sliding panes, and each pane keeps its own query", () => {
    writeFeatureFlags({ enable_user_access_to_agents: true });
    const setAppMode = jest.fn();
    const { rerender } = renderSideMenu({ appMode: "chat", setAppMode });
    const field = screen.getByTestId("side-menu-search");
    const panes = screen.getByTestId("side-menu-panes");
    expect(panes).not.toContainElement(field);
    const input = within(field).getByPlaceholderText("Search...");
    fireEvent.change(input, { target: { value: "draft" } });
    expect(input.value).toBe("draft");

    const withMode = (appMode) => (
      <ConfigContext.Provider
        value={{ theme: {}, onFragment: "side_menu", setOnFragment: jest.fn(), onThemeMode: "light_mode", appMode, setAppMode }}
      >
        <LocaleContext.Provider value={{ locale: "en", setLocale: jest.fn() }}>
          <SideMenu />
        </LocaleContext.Provider>
      </ConfigContext.Provider>
    );
    rerender(withMode("agents"));
    /* the same field, now searching the agent list, which has its own query */
    expect(screen.getByTestId("side-menu-search")).toBe(field);
    expect(input.value).toBe("");
    fireEvent.change(input, { target: { value: "planner" } });
    expect(getAgentsSidebarSearch()).toBe("planner");
    rerender(withMode("chat"));
    expect(input.value).toBe("draft");
    act(() => setAgentsSidebarSearch(""));
  });

  test("the Agents pane stays open without feature flags", () => {
    const setAppMode = jest.fn();

    renderSideMenu({ appMode: "agents", setAppMode });

    expect(setAppMode).not.toHaveBeenCalled();
  });
});

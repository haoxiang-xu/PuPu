import { render, screen } from "@testing-library/react";
import { ConfigContext, LocaleContext, NavigationContext } from "../../CONTAINERs/config/context";
import RoomWorkspaceHost, { ChatSurface } from "./room_workspace_host";
import { buildAgentExplorer } from "../side-menu/side_menu_teams_pane";
import { __resetRoomsStoreForTests } from "../../SERVICEs/rooms_store";

/* Teams (#484): rooms have a mode of their own and never share the chat's
   place or the chat list. */

const renderHost = (appMode) =>
  render(
    <ConfigContext.Provider value={{ theme: {}, onThemeMode: "light_mode" }}>
      <LocaleContext.Provider value={{ locale: "en", setLocale: jest.fn() }}>
        <NavigationContext.Provider value={{ appMode }}>
          <RoomWorkspaceHost />
        </NavigationContext.Provider>
      </LocaleContext.Provider>
    </ConfigContext.Provider>,
  );

describe("Teams mode", () => {
  beforeEach(() => __resetRoomsStoreForTests());

  test("with no room open, Teams shows its hint and chat mode shows nothing", () => {
    const { unmount } = renderHost("teams");
    expect(screen.getByTestId("teams-empty-state")).toHaveTextContent("Pick a room");
    unmount();
    renderHost("chat");
    expect(screen.queryByTestId("teams-empty-state")).toBeNull();
  });

  test("the chat surface hides in Teams and in the Agent Builder, and shows in chat", () => {
    const { rerender } = render(<ChatSurface appMode="chat">chat</ChatSurface>);
    expect(screen.getByText("chat").getAttribute("aria-hidden")).toBeNull();
    for (const mode of ["teams", "agents"]) {
      rerender(<ChatSurface appMode={mode}>chat</ChatSurface>);
      expect(screen.getByText("chat").getAttribute("aria-hidden")).toBe("true");
    }
  });

  test("the Teams agent list: one row per account, filtered by name, opens its contact page", () => {
    const onOpen = jest.fn();
    const agents = [
      { agent_id: "agt_a", display_name: "Codex reviewer", rooms: [{ presence: "online" }] },
      { agent_id: "agt_b", display_name: "Claude builder", rooms: [] },
      { display_name: "no id" },
    ];
    const all = buildAgentExplorer({ agents, onOpen });
    expect(all.root).toEqual(["agent:agt_a", "agent:agt_b"]);
    expect(all.data["agent:agt_a"].label).toBe("Codex reviewer");
    all.data["agent:agt_b"].on_click();
    expect(onOpen).toHaveBeenCalledWith("agt_b");
    expect(buildAgentExplorer({ agents, query: "claude" }).root).toEqual(["agent:agt_b"]);
  });
});

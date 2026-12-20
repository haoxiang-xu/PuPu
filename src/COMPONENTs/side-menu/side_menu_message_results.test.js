import { act, fireEvent, render, screen } from "@testing-library/react";
import SideMenuMessageResults from "./side_menu_message_results";
import { ConfigContext } from "../../CONTAINERs/config/context";
import { searchChatMessages, searchRoomMessages } from "../../SERVICEs/message_search";

jest.mock("../../SERVICEs/message_search", () => {
  const actual = jest.requireActual("../../SERVICEs/message_search");
  return { ...actual, searchChatMessages: jest.fn(), searchRoomMessages: jest.fn() };
});

const t = (key) => key;
const hit = (over = {}) => ({
  chatId: "chat-a",
  messageId: "m-1",
  role: "user",
  excerpt: "configure the Qdrant store",
  createdAt: Date.now() - 60 * 60 * 1000,
  ...over,
});

const renderResults = (props = {}) =>
  render(
    <ConfigContext.Provider value={{ theme: {}, onThemeMode: "light_mode" }}>
      <SideMenuMessageResults
        theme={{}}
        isDark={false}
        t={t}
        kind="chat"
        query="qdrant"
        describeHit={(h) => (h.chatId === "gone" ? null : `Chat ${h.chatId}`)}
        onPick={jest.fn()}
        relativeNow={Date.now()}
        {...props}
      />
    </ConfigContext.Provider>,
  );

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const settle = async () => {
  await act(async () => {
    jest.advanceTimersByTime(250);
    await Promise.resolve();
  });
};

describe("side menu message results (#592)", () => {
  test("nothing below two Latin letters", () => {
    const { container } = renderResults({ query: "q" });
    expect(container).toBeEmptyDOMElement();
    expect(searchChatMessages).not.toHaveBeenCalled();
  });

  test("debounced search; rows name the chat and mark the match; a gone chat is left out", async () => {
    searchChatMessages.mockResolvedValue({
      hits: [hit(), hit({ chatId: "gone", messageId: "m-2" })],
      truncated: false,
    });
    const onPick = jest.fn();
    renderResults({ onPick });
    expect(screen.getByTestId("side-menu-messages-empty")).toHaveTextContent("side_menu.searching_messages");
    await settle();
    expect(searchChatMessages).toHaveBeenCalledTimes(1);
    expect(searchChatMessages).toHaveBeenCalledWith("qdrant");
    const rows = screen.getAllByTestId("side-menu-message-hit");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("Chat chat-a");
    expect(rows[0]).toHaveTextContent("1h");
    const excerpt = screen.getByTestId("side-menu-message-hit-excerpt");
    const marked = Array.from(excerpt.querySelectorAll("span")).filter((s) => s.style.fontWeight === "600");
    expect(marked.map((s) => s.textContent)).toEqual(["Qdrant"]);
    fireEvent.click(rows[0]);
    expect(onPick).toHaveBeenCalledWith(hit({ createdAt: expect.any(Number) }));
    fireEvent.keyDown(rows[0], { key: "Enter" });
    expect(onPick).toHaveBeenCalledTimes(2);
  });

  test("no hits, a failure, and a cut list each say so", async () => {
    searchChatMessages.mockResolvedValueOnce({ hits: [], truncated: false });
    const { rerender } = renderResults();
    await settle();
    expect(screen.getByTestId("side-menu-messages-empty")).toHaveTextContent("side_menu.no_messages_found");

    searchChatMessages.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "message_search_invalid_reply" }));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    rerender(
      <ConfigContext.Provider value={{ theme: {}, onThemeMode: "light_mode" }}>
        <SideMenuMessageResults theme={{}} isDark={false} t={t} kind="chat" query="other" describeHit={() => "C"} onPick={jest.fn()} relativeNow={Date.now()} />
      </ConfigContext.Provider>,
    );
    await settle();
    expect(screen.getByTestId("side-menu-messages-empty")).toHaveTextContent("side_menu.message_search_failed");
    warn.mockRestore();
  });

  test("rooms use the room searcher and show the truncation note", async () => {
    searchRoomMessages.mockResolvedValue({
      hits: [{ room_id: "room_1", seq: 3, thread_root: null, sender_member_id: null, sender_name: null, excerpt: "qdrant", created_at: Date.now() }],
      truncated: true,
    });
    renderResults({ kind: "room", describeHit: () => "Room" });
    await settle();
    expect(searchRoomMessages).toHaveBeenCalledWith("qdrant");
    expect(screen.getByTestId("side-menu-room-message-results")).toHaveTextContent("side_menu.messages_truncated");
  });
});

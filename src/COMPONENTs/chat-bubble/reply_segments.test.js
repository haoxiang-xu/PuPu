import React from "react";
import { render, screen } from "@testing-library/react";
import { ConfigContext } from "../../CONTAINERs/config/context";
import ChatBubble from "./chat_bubble";
import CharacterChatBubble from "./character_chat_bubble";

jest.mock("../../BUILTIN_COMPONENTs/icon/icon", () => () => null);

const renderWithConfig = (ui) =>
  render(
    <ConfigContext.Provider
      value={{
        theme: { color: "#222", font: { fontFamily: "sans-serif" } },
        onThemeMode: "light_mode",
      }}
    >
      {ui}
    </ConfigContext.Provider>,
  );

const burst = {
  id: "m1",
  role: "assistant",
  status: "done",
  content: "在的\n<!-- msg -->\n有什么事？\n<!-- msg -->\n随便问",
};

describe.each([
  ["ChatBubble", ChatBubble],
  ["CharacterChatBubble", CharacterChatBubble],
])("%s reply segments (#642)", (_name, Bubble) => {
  test("a finished burst renders one block per part", () => {
    const { container } = renderWithConfig(<Bubble message={burst} />);
    const stack = container.querySelector("[data-reply-segments]");
    expect(stack).not.toBeNull();
    expect(stack.getAttribute("data-reply-segments")).toBe("3");
    expect(stack.children).toHaveLength(3);
    expect(screen.getByText("在的")).toBeInTheDocument();
    expect(screen.getByText("有什么事？")).toBeInTheDocument();
    expect(screen.getByText("随便问")).toBeInTheDocument();
    expect(container.textContent).not.toContain("<!--");
  });

  test("a single reply keeps the original layout", () => {
    const { container } = renderWithConfig(
      <Bubble message={{ ...burst, content: "One full answer." }} />,
    );
    expect(container.querySelector("[data-reply-segments]")).toBeNull();
    expect(screen.getByText("One full answer.")).toBeInTheDocument();
  });

  test("errors are never split", () => {
    const { container } = renderWithConfig(
      <Bubble message={{ ...burst, status: "error" }} />,
    );
    expect(container.querySelector("[data-reply-segments]")).toBeNull();
  });

  test("user messages are never split", () => {
    const { container } = renderWithConfig(
      <Bubble message={{ ...burst, role: "user" }} />,
    );
    expect(container.querySelector("[data-reply-segments]")).toBeNull();
  });
});

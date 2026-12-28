import { fireEvent, render, screen } from "@testing-library/react";
import MessageActionBar from "./message_action_bar";

const baseProps = (over = {}) => ({
  showActionBar: true,
  hovered: true,
  showAssistantRenderToggle: true,
  isRawTextMode: false,
  disableActionButtons: false,
  setAssistantRenderMode: jest.fn(),
  canEditMessage: true,
  handleStartEdit: jest.fn(),
  canResendMessage: true,
  onResendMessage: jest.fn(),
  message: { id: "m1", role: "user", content: "hi" },
  canDeleteMessage: true,
  onDeleteMessage: jest.fn(),
  ...over,
});

describe("MessageActionBar (#484: a floating card, as in a room)", () => {
  test("draws the room's floating action card, not a row of its own", () => {
    render(<MessageActionBar {...baseProps()} side="end" />);
    const card = screen.getByTestId("room-message-actions");
    expect(card).toHaveAttribute("data-side", "end");
    expect(card.style.position).toBe("sticky");
    const rail = screen.getByTestId("room-message-actions-rail");
    expect(rail.style.position).toBe("absolute");
    expect(screen.getByLabelText("Edit")).toBeInTheDocument();
    expect(screen.getByLabelText("Resend")).toBeInTheDocument();
    expect(screen.getByLabelText("Delete")).toBeInTheDocument();
    expect(screen.getByLabelText("Show plain text")).toBeInTheDocument();
  });

  test("a user message floats its card to the left of the bubble", () => {
    render(<MessageActionBar {...baseProps()} side="start" />);
    expect(screen.getByTestId("room-message-actions")).toHaveAttribute("data-side", "start");
  });

  test("the card is invisible and lets the pointer through until hovered", () => {
    render(<MessageActionBar {...baseProps({ hovered: false })} />);
    const card = screen.getByTestId("room-message-actions");
    expect(card.style.opacity).toBe("0");
    expect(card.style.pointerEvents).toBe("none");
    expect(screen.getByTestId("chat-message-action-delete")).toHaveAttribute("tabindex", "-1");
  });

  test("buttons run their actions and respect disableActionButtons", () => {
    const props = baseProps();
    const { rerender } = render(<MessageActionBar {...props} />);
    fireEvent.click(screen.getByTestId("chat-message-action-delete"));
    expect(props.onDeleteMessage).toHaveBeenCalledWith(props.message);
    fireEvent.click(screen.getByTestId("chat-message-action-render"));
    expect(props.setAssistantRenderMode).toHaveBeenCalledTimes(1);

    rerender(<MessageActionBar {...props} disableActionButtons />);
    expect(screen.getByTestId("chat-message-action-edit")).toBeDisabled();
    expect(screen.getByTestId("chat-message-action-delete")).toBeDisabled();
  });

  test("renders nothing when the message has no actions to offer", () => {
    render(<MessageActionBar {...baseProps({ showActionBar: false })} />);
    expect(screen.queryByTestId("room-message-actions")).toBeNull();
  });
});

describe("MessageActionBar icon size (#484)", () => {
  test("chat icons are one step under the room's, in the same 28px buttons", () => {
    const { ACTION_BUTTON_SIZE, ACTION_ICON_SIZE } = require("../../rooms/room_message_actions");
    const { CHAT_ACTION_ICON_SIZE } = require("./message_action_bar");
    expect(CHAT_ACTION_ICON_SIZE).toBeLessThan(ACTION_ICON_SIZE);
    render(<MessageActionBar {...baseProps()} />);
    const button = screen.getByTestId("chat-message-action-delete");
    expect(button.style.width).toBe(`${ACTION_BUTTON_SIZE}px`);
    const icon = button.firstElementChild;
    expect(icon.style.width).toBe(`${CHAT_ACTION_ICON_SIZE}px`);
  });
});

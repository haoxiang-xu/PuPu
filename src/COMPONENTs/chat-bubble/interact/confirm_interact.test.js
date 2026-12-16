import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { ConfigContext } from "../../../CONTAINERs/config/context";
import ConfirmInteract from "./confirm_interact";

jest.mock("../../../BUILTIN_COMPONENTs/input/button", () => ({
  __esModule: true,
  default: ({ label, onClick }) => (
    <button type="button" onClick={onClick}>
      {label}
    </button>
  ),
}));

const renderConfirm = (props = {}) =>
  render(
    <ConfigContext.Provider
      value={{ theme: {}, onThemeMode: "light_mode" }}
    >
      <ConfirmInteract onSubmit={jest.fn()} {...props} />
    </ConfigContext.Provider>,
  );

describe("ConfirmInteract", () => {
  test("hides Always allow when session approval is disabled", () => {
    renderConfirm({ allowSessionApproval: false });

    expect(
      screen.getByRole("button", { name: "Allow once" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Deny" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Always allow" }),
    ).not.toBeInTheDocument();
  });

  test("ordinary confirmations still support session approval", () => {
    const onSubmit = jest.fn();
    renderConfirm({ onSubmit });

    fireEvent.click(screen.getByRole("button", { name: "Always allow" }));
    expect(onSubmit).toHaveBeenCalledWith({
      approved: true,
      scope: "session",
    });
  });
});

test('host process effect is shown and only permits one-time approval', () => {
  renderConfirm({ config: { openbox_effect_scope: { version: 1, kind: 'shell', boundary: 'host_process', workspace_is_sandbox: false, toolkit_id: 'core' } } });
  expect(screen.getByText(/host process/i)).toBeInTheDocument();
  expect(screen.getByText(/not a sandbox/i)).toBeInTheDocument();
  expect(screen.queryByText('Always allow')).not.toBeInTheDocument();
});

test('host process warning has a readable dark theme foreground', () => {
  render(<ConfigContext.Provider value={{theme:{},onThemeMode:'dark_mode'}}><ConfirmInteract onSubmit={jest.fn()} config={{openbox_effect_scope:{version:1,kind:'shell',boundary:'host_process',workspace_is_sandbox:false,toolkit_id:'core'}}} /></ConfigContext.Provider>);
  expect(screen.getByText(/Runs with host process access/)).toHaveStyle({color:'#E5E7EB'});
});

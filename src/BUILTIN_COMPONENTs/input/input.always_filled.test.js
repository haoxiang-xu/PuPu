import { render, screen } from "@testing-library/react";
import { Input } from "./input";
import { ConfigContext } from "../../CONTAINERs/config/context";

jest.mock("../icon/icon", () => () => <span data-testid="icon" />);

const fillOf = (input) =>
  // The fill is the wrapper's first child, an aria-hidden span behind the field.
  // eslint-disable-next-line testing-library/no-node-access
  input.closest("div").firstElementChild;

const renderInput = (props) =>
  render(
    <ConfigContext.Provider value={{ theme: {}, onThemeMode: "light_mode" }}>
      <Input placeholder="Search..." {...props} />
    </ConfigContext.Provider>,
  );

describe("Input always_filled (#484)", () => {
  test("a plain Input shows its fill only on hover or focus", () => {
    renderInput();
    const fill = fillOf(screen.getByPlaceholderText("Search..."));
    expect(fill).toHaveAttribute("aria-hidden", "true");
    expect(fill.style.opacity).toBe("0");
  });

  test("always_filled keeps the fill on at rest", () => {
    renderInput({ always_filled: true });
    const fill = fillOf(screen.getByPlaceholderText("Search..."));
    expect(fill.style.opacity).toBe("1");
    expect(fill.style.transform).toBe("scale(1)");
  });
});

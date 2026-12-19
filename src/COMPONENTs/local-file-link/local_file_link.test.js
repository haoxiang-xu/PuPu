import { fireEvent, render, screen } from "@testing-library/react";
import { LocalFileLink, MarkdownLocalAwareLink, isOpenableLocalTarget } from "./local_file_link";
import { toast } from "../../SERVICEs/toast";

jest.mock("../../SERVICEs/toast", () => ({ toast: { error: jest.fn() } }));

describe("LocalFileLink", () => {
  const originalUnchainAPI = window.unchainAPI;

  afterEach(() => {
    window.unchainAPI = originalUnchainAPI;
    jest.clearAllMocks();
  });

  /* The click handler awaits the bridge; it sets no React state. */
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  test("a click asks the main process to open the file, without navigating", async () => {
    const openLocalFile = jest.fn(async () => ({ ok: true, action: "opened", error: "" }));
    window.unchainAPI = { openLocalFile };
    render(<LocalFileLink target="/Users/red/My%20Docs/report.pdf">报告</LocalFileLink>);

    const link = screen.getByText("报告");
    expect(link).not.toHaveAttribute("href");
    expect(link).toHaveAttribute("tabindex", "0");
    expect(link).toHaveAttribute("role", "link");
    expect(link).toHaveAttribute("title", "/Users/red/My Docs/report.pdf");
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    fireEvent(link, event);
    await flush();

    expect(event.defaultPrevented).toBe(true);
    expect(openLocalFile).toHaveBeenCalledWith("/Users/red/My%20Docs/report.pdf");
    expect(toast.error).not.toHaveBeenCalled();

    fireEvent.keyDown(link, { key: "Enter" });
    await flush();
    expect(openLocalFile).toHaveBeenCalledTimes(2);
  });

  test("tells the user when the file is gone or cannot open", async () => {
    window.unchainAPI = {
      openLocalFile: jest
        .fn()
        .mockResolvedValueOnce({ ok: false, action: "", error: "not_found" })
        .mockResolvedValueOnce({ ok: false, action: "", error: "open_failed" }),
    };
    render(<LocalFileLink target="~/gone.pdf">gone</LocalFileLink>);

    fireEvent.click(screen.getByText("gone"));
    await flush();
    fireEvent.click(screen.getByText("gone"));
    await flush();

    expect(toast.error.mock.calls.map(([message]) => message)).toEqual([
      "Couldn't find this file: ~/gone.pdf",
      "Couldn't open this file.",
    ]);
  });

  test("right-click offers open, show in Finder and copy path", async () => {
    const openLocalFile = jest.fn(async () => ({ ok: true, action: "opened", error: "" }));
    const showLocalFileInFolder = jest.fn(async () => ({ ok: true, action: "revealed", error: "" }));
    window.unchainAPI = { openLocalFile, showLocalFileInFolder };
    const writeText = jest.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const onParentClick = jest.fn();
    const onParentMenu = jest.fn();
    render(
      // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
      <div onClick={onParentClick} onContextMenu={onParentMenu}>
        <LocalFileLink target="/Users/red/My%20Docs/report.pdf">报告</LocalFileLink>
      </div>,
    );

    const menuFor = () => {
      fireEvent.contextMenu(screen.getByText("报告"), { clientX: 40, clientY: 50 });
      return screen.getAllByText(/^(Open|Show in .+|Copy path)$/).map((el) => el.textContent);
    };
    expect(menuFor()).toEqual(["Open", "Show in folder", "Copy path"]);
    expect(onParentMenu).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Show in folder"));
    await flush();
    expect(showLocalFileInFolder).toHaveBeenCalledWith("/Users/red/My%20Docs/report.pdf");
    expect(openLocalFile).not.toHaveBeenCalled();
    expect(onParentClick).not.toHaveBeenCalled();
    expect(screen.queryByText("Show in folder")).toBeNull();

    menuFor();
    fireEvent.click(screen.getByText("Copy path"));
    await flush();
    expect(writeText).toHaveBeenCalledWith("/Users/red/My Docs/report.pdf");

    menuFor();
    fireEvent.click(screen.getByText("Open"));
    await flush();
    expect(openLocalFile).toHaveBeenCalledTimes(1);
    expect(onParentClick).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  test("a relative path stays text with its target as the tooltip", () => {
    const openLocalFile = jest.fn();
    window.unchainAPI = { openLocalFile };
    render(<LocalFileLink target="out/chart.png">chart</LocalFileLink>);

    const text = screen.getByText("chart");
    expect(text.tagName).toBe("SPAN");
    expect(text).toHaveAttribute("title", "out/chart.png");
    fireEvent.click(text);
    expect(openLocalFile).not.toHaveBeenCalled();
  });

  test("only absolute targets can be opened", () => {
    expect(
      ["/Users/a.pdf", "~/a.pdf", "~", "file:///a.pdf", "C:\\a.pdf", "c:/a.pdf"].map(isOpenableLocalTarget),
    ).toEqual([true, true, true, true, true, true]);
    expect(["a.pdf", "./a.pdf", "//server/a.pdf", "~user/a.pdf", ""].map(isOpenableLocalTarget)).toEqual([
      false, false, false, false, false,
    ]);
  });

  test("the markdown link keeps web links as they were", () => {
    render(
      <div>
        <MarkdownLocalAwareLink href="https://example.com" className="x">web</MarkdownLocalAwareLink>
        <MarkdownLocalAwareLink data-local-href="/tmp/a.pdf" className="x">file</MarkdownLocalAwareLink>
      </div>,
    );
    expect(screen.getByText("web")).toHaveAttribute("href", "https://example.com");
    expect(screen.getByText("file")).not.toHaveAttribute("href");
    expect(screen.getByText("file")).toHaveAttribute("data-local-file-link", "open");
  });
});

import { act, render, screen } from "@testing-library/react";
import api from "../../SERVICEs/api";
import {
  requestStoreAction,
  subscribeStoreAction,
  useInstalledPluginCount,
} from "./store_actions";

jest.mock("../../SERVICEs/api", () => ({
  __esModule: true,
  default: {
    unchain: {
      listToolModalCatalog: jest.fn(),
      listMcpToolkits: jest.fn(),
    },
  },
}));

const Probe = ({ active = true }) => {
  const count = useInstalledPluginCount(active);
  return <span data-testid="count">{count}</span>;
};

const renderProbe = async (props) => {
  await act(async () => {
    render(<Probe {...props} />);
  });
  return screen.getByTestId("count");
};

describe("store actions (#207)", () => {
  test("a request reaches every subscriber until it unsubscribes", () => {
    const heard = [];
    const unsubscribe = subscribeStoreAction((kind) => heard.push(kind));
    requestStoreAction("custom_mcp");
    unsubscribe();
    requestStoreAction("import_skills");
    expect(heard).toEqual(["custom_mcp"]);
  });
});

describe("useInstalledPluginCount", () => {
  test("counts what the Installed page lists: visible catalog plus MCP installs it lacks", async () => {
    api.unchain.listToolModalCatalog.mockResolvedValue({
      toolkits: [
        { toolkitId: "builtin.computer", source: "builtin" },
        { toolkitId: "plan", source: "builtin" },
        { toolkitId: "mcp.dev.github-remote", source: "mcp" },
        { toolkitId: "hidden.one", source: "builtin", hidden: true },
        { toolkitId: "some.plugin", source: "plugin" },
        { toolkitId: "core.toolkit", source: "builtin" },
      ],
    });
    api.unchain.listMcpToolkits.mockResolvedValue({
      toolkits: [
        { toolkitId: "mcp.dev.github-remote" },
        { toolkitId: "mcp.custom.broken", status: "unavailable" },
      ],
    });

    const count = await renderProbe();

    /* computer, plan, github (once), broken — not hidden/plugin/base. */
    expect(count).toHaveTextContent("4");
  });

  test("an empty catalog counts nothing (no synthetic Computer row)", async () => {
    api.unchain.listToolModalCatalog.mockResolvedValue({ toolkits: [] });
    api.unchain.listMcpToolkits.mockResolvedValue({ toolkits: [] });

    expect(await renderProbe()).toHaveTextContent("0");
  });

  test("one failing source still counts the other", async () => {
    api.unchain.listToolModalCatalog.mockRejectedValue(new Error("down"));
    api.unchain.listMcpToolkits.mockResolvedValue({
      toolkits: [{ toolkitId: "mcp.custom.home" }],
    });

    expect(await renderProbe()).toHaveTextContent("1");
  });

  test("reads nothing while the store is not showing", async () => {
    await renderProbe({ active: false });
    expect(api.unchain.listToolModalCatalog).not.toHaveBeenCalled();
    expect(api.unchain.listMcpToolkits).not.toHaveBeenCalled();
  });
});

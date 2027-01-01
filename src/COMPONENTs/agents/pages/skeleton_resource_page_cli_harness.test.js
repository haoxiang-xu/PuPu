import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfigContext } from "../../../CONTAINERs/config/context";
import { api } from "../../../SERVICEs/api";
import { builderTestCommand } from "../../../SERVICEs/builder_test_api";
import capture from "../../../../electron/tests/fixtures/managed_code_producer.json";
import SkeletonResourcePage from "./skeleton_resource_page";

jest.mock("../../../SERVICEs/api", () => ({ api: { unchain: {} } }));
jest.mock("../../../SERVICEs/builder_test_api", () => ({ builderTestCommand: jest.fn() }));
jest.mock("./recipes_page/detail_panel/detail_panel", () => {
  const Kernel = require('./recipes_page/detail_panel/kernel_section').default;
  return function ModelPanel(props) {
    const node = props.document.nodes.find(item => item.type === 'agent');
    return node ? <Kernel document={props.document} node={node} onChange={props.onDocumentChange} /> : null;
  };
});
jest.mock("../../../BUILTIN_COMPONENTs/flow_editor", () => ({
  FlowEditor: () => <div data-testid="fixture-flow" />,
}));

global.TextEncoder = require("node:util").TextEncoder;

const { createHash } = require("node:crypto");

const resourceId = capture.resource.resource.id;
const required = engine => ({
  schema: "pupu.builder-cli-harness.v2",
  model_id: engine + "-native",
  engine,
  platform: "darwin-arm64",
  host_contract: "openbox.offline.capabilities.v1",
});

/* Fixture of the authentic authoring reply around the retained graph/source
   producer capture. The real store and transport are qualified separately. */
function managedFixture() {
  let stored = JSON.parse(JSON.stringify(capture.resource));
  let revision = 20;
  const getV2 = jest.fn(async () => {
    if (stored.cli_harness) throw Object.assign(
      new Error("This Agent requires the CLI authoring and execution interface."), {
      code: "cli_harness_authoring_required", status: 409, path: ["resource_id"],
      });
    return stored;
  });
  const getV3 = jest.fn(async () => stored);
  const saveV3 = jest.fn(async edit => {
    const cliHarness = edit.cli_harness;
    const contentDigest = stored.content_digest;
    const authoringDigest = !cliHarness ? contentDigest : createHash("sha256").update(JSON.stringify({
      cli_harness: Object.fromEntries(Object.entries(cliHarness).sort(([a], [b]) => a.localeCompare(b))),
      content_digest: contentDigest, schema: "pupu.skeleton-authoring.v1",
    })).digest("hex");
    const response = {
      schema: "pupu.skeleton-resource.v3",
      resource: { ...stored.resource, document: edit.document,
        edit_token: `edit-${++revision}-${authoringDigest.slice(0, 24)}` },
      sources_manifest: stored.sources_manifest,
      contents: stored.contents,
      content_digest: contentDigest,
      cli_harness: cliHarness,
      authoring_digest: authoringDigest,
    };
    if (cliHarness) stored = response;
    else {
      const { cli_harness, authoring_digest, ...legacy } = response;
      stored = { ...legacy, schema: "pupu.skeleton-resource.v2" };
    }
    return response;
  });
  Object.assign(api.unchain, {
    getManagedSkeletonResource: getV2, getManagedBuilderAuthoring: getV3,
    saveManagedBuilderAuthoring: saveV3, saveManagedSkeletonResource: jest.fn(),
  });
  return { getV2, getV3, saveV3 };
}

const page = () => (
  <ConfigContext.Provider value={{ theme: {}, onThemeMode: "light_mode" }}>
    <SkeletonResourcePage resourceId={resourceId} />
  </ConfigContext.Provider>
);
const selector = () => within(screen.getByTestId("kernel-model")).getByRole("combobox");
async function choose(label) {
  fireEvent.keyDown(selector(), { key: "ArrowDown" });
  expect(selector()).toHaveAttribute("aria-expanded", "true");
  const options = await screen.findByRole("listbox", { hidden: true });
  fireEvent.click(screen.getByTitle(label));
  fireEvent.click(await screen.findByText(label+" native", {exact:true}));
}
const save = () => fireEvent.click(screen.getByTestId("skeleton-control-center-save"));
const openTest = () => fireEvent.click(screen.getByTestId("skeleton-control-center-run"));

beforeEach(() => {
  window.unchainAPI = { builderCliManage:async () => ({available:true,engines:['codex','claude'].map(engine => ({
    engine,state:'ready',model_options:[{id:engine+'-native',name:(engine === 'codex' ? 'Codex' : 'Claude Code CLI')+' native'}],
  }))}) };
  api.unchain.listSkeletonKernelProfiles = jest.fn(async()=>({profiles:[],unavailable:[]}));
  builderTestCommand.mockReset();
  builderTestCommand.mockResolvedValue({ schema: "pupu.builder-test.v1",
    session: { id: "fixture-native", resource_id: resourceId, kind: "agent" }, runs: [] });
});

test.each([["codex", "Codex"], ["claude", "Claude Code CLI"]])(
  "Builder saves and reopens the %s choice through managed authoring",
  async (engine, label) => {
    const fixture = managedFixture();
    const first = render(page());
    await screen.findByTestId("kernel-model");
    expect(screen.queryByRole("combobox", {name:"Execution harness"})).not.toBeInTheDocument();
    await choose(label);
    expect(selector()).toHaveTextContent(label);
    expect(fixture.saveV3).not.toHaveBeenCalled();
    expect(builderTestCommand).not.toHaveBeenCalled();
    save();
    await waitFor(() => expect(fixture.saveV3).toHaveBeenCalledTimes(1));
    const initial = fixture.saveV3.mock.calls[0][0];
    expect(initial).toMatchObject({ schema: "pupu.skeleton-edit.v3",
      expected_edit_token: capture.resource.resource.edit_token, cli_harness: required(engine) });
    expect(initial.document).not.toHaveProperty("cli_harness");
    await waitFor(() => expect(screen.getByTestId("skeleton-control-center-save")).toBeDisabled());
    first.unmount();

    render(page());
    await screen.findByTestId("kernel-model");
    await waitFor(()=>expect(selector()).toHaveTextContent(label+" native"));
    expect(fixture.getV3).toHaveBeenCalledWith(resourceId);
    openTest();
    expect(await screen.findByRole("alert")).toHaveTextContent(`requires ${label}`);
    expect(builderTestCommand).not.toHaveBeenCalled();


  },
);

test("Workflow page omits the Agent execution chooser", async () => {
  const fixture = managedFixture();
  const document = { schema_version: 1, kind: "workflow", id: resourceId, name: "Workflow", nodes: [], edges: [] };
  fixture.getV2.mockResolvedValue({
    ...capture.resource, resource: { ...capture.resource.resource, kind: "workflow", name: "Workflow", document },
    sources_manifest: { schema: "pupu.skeleton-code-sources.v1", entries: [] }, contents: [],
  });
  render(page());
  await screen.findByTestId("fixture-flow");
  expect(screen.queryByRole("combobox", { name: "Execution harness" })).not.toBeInTheDocument();
});

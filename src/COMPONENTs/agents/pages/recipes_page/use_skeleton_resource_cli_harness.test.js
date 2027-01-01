import { act, renderHook } from "@testing-library/react";
import { api } from "../../../../SERVICEs/api";
import { load_resource } from "./skeleton_resources";
import { session_token } from "./skeleton_resource_session";
import useSkeletonResource from "./use_skeleton_resource";

jest.mock("../../../../SERVICEs/api", () => ({ api: { unchain: {} } }));

const document = { id: "root", schema_version: 1, kind: "agent", name: "root", nodes: [], edges: [] };
const held = "edit-1-" + "b".repeat(24);
const newer = "edit-2-" + "d".repeat(24);
const requirement = engine => ({
  schema: "pupu.builder-cli-harness.v1",
  engine,
  platform: "darwin-arm64",
  host_contract: "openbox.offline.capabilities.v1",
});
const legacy = (edit_token = held, graph = document) => ({
  schema: "pupu.skeleton-resource.v2",
  resource: { id: graph.id, kind: graph.kind, name: graph.name, document: graph, edit_token, diagnostics: [] },
  sources_manifest: { schema: "pupu.skeleton-code-sources.v1", entries: [] },
  contents: [],
  content_digest: "c".repeat(64),
});
const authoring = (value, edit_token = newer, graph = document) => ({
  ...legacy(edit_token, graph),
  schema: "pupu.skeleton-resource.v3",
  cli_harness: value,
  authoring_digest: (value ? "d" : "c").repeat(64),
});
const requiresAuthoring = {
  code: "cli_harness_authoring_required", status: 409,
  message: "This Agent requires the CLI authoring and execution interface.",
  path: ["resource_id"],
};

beforeEach(() => { Object.keys(api.unchain).forEach(key => delete api.unchain[key]); });

async function open() {
  const hook = renderHook(() => useSkeletonResource());
  await act(async () => { await hook.result.current.load("root"); });
  return hook;
}

function choose(hook, value, issued = session_token(hook.result.current.session)) {
  act(() => { hook.result.current.setCliHarness(value, issued); });
}

const save = async hook => { await act(async () => { await hook.result.current.save(); }); };

test.each(["codex", "claude"])("a saved %s definition escalates only the typed v2 read and saves edits as v3", async engine => {
  const value = requirement(engine);
  api.unchain.getManagedSkeletonResource = jest.fn().mockRejectedValue(requiresAuthoring);
  api.unchain.getManagedBuilderAuthoring = jest.fn().mockResolvedValue(authoring(value));
  api.unchain.saveManagedBuilderAuthoring = jest.fn().mockImplementation(async edit =>
    authoring(edit.cli_harness, "edit-3-" + "d".repeat(24), edit.document));
  api.unchain.saveManagedSkeletonResource = jest.fn();

  const hook = await open();
  expect(api.unchain.getManagedSkeletonResource).toHaveBeenCalledWith("root");
  expect(api.unchain.getManagedBuilderAuthoring).toHaveBeenCalledWith("root");
  expect(hook.result.current.session).toMatchObject({ cli_harness: value, edit_token: newer, dirty: false });
  expect(hook.result.current.session.document).not.toHaveProperty("cli_harness");

  act(() => hook.result.current.edit({ ...document, name: "Edited" }));
  await save(hook);
  expect(api.unchain.saveManagedBuilderAuthoring).toHaveBeenCalledWith({
    schema: "pupu.skeleton-edit.v3", document: { ...document, name: "Edited" },
    expected_edit_token: newer, managed_sources: [], cli_harness: value,
  });
  expect(api.unchain.saveManagedSkeletonResource).not.toHaveBeenCalled();
  expect(hook.result.current.session).toMatchObject({ cli_harness: value, edit_token: "edit-3-" + "d".repeat(24), dirty: false });
});

test.each([
  { ...requiresAuthoring, status: 403 },
  { ...requiresAuthoring, code: "forbidden" },
  { ...requiresAuthoring, path: ["other"] },
])("does not escalate a different v2 refusal", async error => {
  api.unchain.getManagedSkeletonResource = jest.fn().mockRejectedValue(error);
  api.unchain.getManagedBuilderAuthoring = jest.fn();
  const result = await load_resource("root", { authoring: true });
  expect(result.ok).toBe(false);
  expect(api.unchain.getManagedBuilderAuthoring).not.toHaveBeenCalled();
});

test("an authoritative v3 read refusal never retries v2", async () => {
  api.unchain.getManagedSkeletonResource = jest.fn().mockRejectedValue(requiresAuthoring);
  api.unchain.getManagedBuilderAuthoring = jest.fn().mockRejectedValue({ code: "forbidden", message: "Refused." });
  const result = await load_resource("root", { authoring: true });
  expect(result).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(api.unchain.getManagedSkeletonResource).toHaveBeenCalledTimes(1);
});

test("a graph-only caller cannot load a declaration it would drop on a rewrite", async () => {
  api.unchain.getManagedSkeletonResource = jest.fn().mockRejectedValue(requiresAuthoring);
  api.unchain.getManagedBuilderAuthoring = jest.fn();
  const result = await load_resource("root");
  expect(result).toMatchObject({ ok: false, error: { code: "cli_harness_authoring_required" } });
  expect(api.unchain.getManagedBuilderAuthoring).not.toHaveBeenCalled();
});

test("v3 Save refusal keeps the same CAS base, unsaved choice, and dirty draft", async () => {
  const value = requirement("claude");
  api.unchain.getManagedSkeletonResource = jest.fn().mockResolvedValue(legacy());
  api.unchain.saveManagedBuilderAuthoring = jest.fn()
    .mockRejectedValueOnce({ code: "source_store_unavailable", message: "Save failed." })
    .mockResolvedValueOnce(authoring(value));
  api.unchain.saveManagedSkeletonResource = jest.fn();
  const hook = await open();
  expect(hook.result.current.session).not.toHaveProperty("cli_harness");
  choose(hook, value);
  await save(hook);
  expect(hook.result.current.session).toMatchObject({ cli_harness: value, edit_token: held, dirty: true, error: { code: "source_store_unavailable" } });
  await save(hook);
  for (const [edit] of api.unchain.saveManagedBuilderAuthoring.mock.calls) {
    expect(edit).toMatchObject({ expected_edit_token: held, cli_harness: value });
  }
  expect(api.unchain.saveManagedSkeletonResource).not.toHaveBeenCalled();
  expect(hook.result.current.session).toMatchObject({ cli_harness: value, edit_token: newer, dirty: false });
});

test("adopting a Save token keeps the newer choice and document typed during Save", async () => {
  const first = requirement("claude");
  const second = requirement("codex");
  api.unchain.getManagedSkeletonResource = jest.fn().mockResolvedValue(legacy());
  let reply;
  api.unchain.saveManagedBuilderAuthoring = jest.fn()
    .mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }))
    .mockImplementationOnce(async edit => authoring(second, "edit-3-" + "d".repeat(24), edit.document));
  const hook = await open();
  choose(hook, first);
  let inFlight;
  act(() => { inFlight = hook.result.current.save(); });
  choose(hook, second);
  act(() => hook.result.current.edit({ ...document, name: "Newer" }));
  await act(async () => { reply(authoring(first)); await inFlight; });

  expect(hook.result.current.session).toMatchObject({ edit_token: newer, cli_harness: second, dirty: true, document: { name: "Newer" } });
  await save(hook);
  expect(api.unchain.saveManagedBuilderAuthoring.mock.calls[1][0]).toMatchObject({
    expected_edit_token: newer, cli_harness: second, document: { name: "Newer" },
  });
});

test("a clear remains explicit in v3 until it saves, then returns to ordinary v2", async () => {
  api.unchain.getManagedSkeletonResource = jest.fn().mockRejectedValue(requiresAuthoring);
  api.unchain.getManagedBuilderAuthoring = jest.fn().mockResolvedValue(authoring(requirement("codex")));
  api.unchain.saveManagedBuilderAuthoring = jest.fn().mockResolvedValue(authoring(null, "edit-3-" + "c".repeat(24)));
  api.unchain.saveManagedSkeletonResource = jest.fn().mockResolvedValue(legacy("edit-4", { ...document, name: "Ordinary" }));
  const hook = await open();
  choose(hook, null);
  expect(hook.result.current.session).toMatchObject({ cli_harness: null, dirty: true });
  await save(hook);
  expect(api.unchain.saveManagedBuilderAuthoring).toHaveBeenCalledWith(expect.objectContaining({ cli_harness: null, expected_edit_token: newer }));
  expect(hook.result.current.session).not.toHaveProperty("cli_harness");
  act(() => hook.result.current.edit({ ...document, name: "Ordinary" }));
  await save(hook);
  expect(api.unchain.saveManagedSkeletonResource).toHaveBeenCalledWith(expect.objectContaining({
    schema: "pupu.skeleton-edit.v2", expected_edit_token: "edit-3-" + "c".repeat(24),
  }));
  expect(api.unchain.saveManagedBuilderAuthoring).toHaveBeenCalledTimes(1);
});

test.each([
  authoring(requirement("codex"), newer, { ...document, id: "other" }),
  authoring(requirement("claude")),
  legacy(newer),
])("a wrong v3 Save echo cannot adopt a token", async response => {
  const value = requirement("codex");
  api.unchain.getManagedSkeletonResource = jest.fn().mockResolvedValue(legacy());
  api.unchain.saveManagedBuilderAuthoring = jest.fn().mockResolvedValue(response);
  const hook = await open();
  choose(hook, value);
  await save(hook);
  expect(hook.result.current.session).toMatchObject({ cli_harness: value, edit_token: held, dirty: true, error: { code: "managed_source_protocol_error" } });
});

test("retaining a local legacy draft over a remote CLI revision explicitly clears the remote declaration", async () => {
  api.unchain.getManagedSkeletonResource = jest.fn()
    .mockResolvedValueOnce(legacy())
    .mockRejectedValueOnce(requiresAuthoring);
  api.unchain.getManagedBuilderAuthoring = jest.fn().mockResolvedValue(authoring(requirement("codex")));
  api.unchain.saveManagedSkeletonResource = jest.fn().mockRejectedValue({ code: "edit_conflict", message: "Changed." });
  api.unchain.saveManagedBuilderAuthoring = jest.fn().mockResolvedValue(authoring(null, "edit-3-" + "c".repeat(24), { ...document, name: "Mine" }));

  const hook = await open();
  act(() => hook.result.current.edit({ ...document, name: "Mine" }));
  await save(hook);
  await act(async () => { await hook.result.current.keepMine(); });
  expect(hook.result.current.session).toMatchObject({ cli_harness: null, edit_token: newer, dirty: true, document: { name: "Mine" } });
  await save(hook);
  expect(api.unchain.saveManagedBuilderAuthoring).toHaveBeenCalledWith(expect.objectContaining({
    cli_harness: null, expected_edit_token: newer, document: expect.objectContaining({ name: "Mine" }),
  }));
});

test("an earlier sitting's selector cannot write the reopened draft", async () => {
  api.unchain.getManagedSkeletonResource = jest.fn().mockResolvedValue(legacy());
  const hook = await open();
  const issued = session_token(hook.result.current.session);
  await act(async () => { await hook.result.current.load("root"); });
  choose(hook, requirement("codex"), issued);
  expect(hook.result.current.session).not.toHaveProperty("cli_harness");
  expect(hook.result.current.session.dirty).toBe(false);
});

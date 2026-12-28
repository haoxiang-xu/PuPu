import { builderToolLibrary, gooseDevStatus } from "./goose_dev_api";

/* PuPu#522 S4: the Builder's toolkit pool and tool picker read their library
 * through builderToolLibrary. Off (or no dev bridge): exactly the runtime
 * catalog via the fallback. On: Main's answer (runtime + OpenBox dev toolkit). */
afterEach(() => { delete window.gooseDevAPI; });

test("no dev bridge: the runtime catalog, and Main is never asked", async () => {
  const runtime = { toolkits: [{ toolkitId: "core", tools: [] }] };
  await expect(builderToolLibrary(async () => runtime)).resolves.toBe(runtime);
  await expect(gooseDevStatus()).resolves.toMatchObject({ enabled: false });
});

test("dev mode off: Main refuses and the runtime catalog is read unchanged", async () => {
  const runtime = { toolkits: [{ toolkitId: "core", tools: [] }] };
  window.gooseDevAPI = { builderToolkitCatalog: jest.fn(async () => ({ ok: false, code: "goose_dev_disabled", message: "off" })) };
  const fallback = jest.fn(async () => runtime);
  await expect(builderToolLibrary(fallback)).resolves.toBe(runtime);
  expect(fallback).toHaveBeenCalledTimes(1);
});

test("dev mode on: Main's library is used and the runtime catalog is not read twice", async () => {
  const library = { toolkits: [{ toolkitId: "core", tools: [] }, { toolkitId: "openbox.dev", tools: [{ name: "file_sha256" }] }] };
  window.gooseDevAPI = { builderToolkitCatalog: jest.fn(async () => ({ ok: true, value: library })) };
  const fallback = jest.fn();
  await expect(builderToolLibrary(fallback)).resolves.toBe(library);
  expect(fallback).not.toHaveBeenCalled();
});

test("dev mode on but Main fails: an error, not a silent fallback", async () => {
  window.gooseDevAPI = { builderToolkitCatalog: jest.fn(async () => ({ ok: false, code: "goose_dev_protocol_error", message: "bad" })) };
  await expect(builderToolLibrary(jest.fn())).rejects.toMatchObject({ code: "goose_dev_protocol_error" });
});

import { act, renderHook, waitFor } from "@testing-library/react";
import useChatInputWorkspaces from "./use_chat_input_workspaces";
import { writeWorkspaces } from "../../settings/runtime";
import { flushSettingsWrites, getSettingsPersistenceStatus, resetSettingsRepositoryForTests } from "../../../SERVICEs/settings_repository";

jest.mock("../../workspace/workspace_editor", () => ({ __esModule: true, default: () => null }));

beforeEach(() => { window.localStorage.clear(); resetSettingsRepositoryForTests(); });
afterEach(() => { delete window.settingsStorageAPI; resetSettingsRepositoryForTests(); window.localStorage.clear(); });

test.each(["fallback", "sql"])("workspace picker reflects additions and removals while mounted (%s)", async mode => {
  if (mode === "sql") window.settingsStorageAPI = {
    bootstrap: () => ({ available: true, degraded: false, schemaVersion: 1,
      migration: { state: "complete", version: 1, digest: "d", migratedAt: 1 }, namespaces: {}, revisions: {} }),
    migrateLegacy: async () => ({ status: "complete", digest: "d", migratedAt: 1 }),
    setNamespace: async namespace => ({ ok: true, namespace, revision: 1, updatedAt: 1 }),
    deleteNamespace: async namespace => ({ ok: true, namespace, deleted: true }),
  };
  const { result, unmount } = renderHook(() => useChatInputWorkspaces());
  expect(getSettingsPersistenceStatus().mode).toBe(mode === "sql" ? "sql" : "localStorage");
  expect(result.current.workspaceOptions).toEqual([]);
  act(() => { writeWorkspaces([{ id: "ws-1", name: "Project", path: "/project" }]); });
  await waitFor(() => expect(result.current.workspaceOptions).toEqual([
    { value: "ws-1", label: "Project", description: "/project", search: "Project /project" },
  ]));
  act(() => { writeWorkspaces([]); });
  await waitFor(() => expect(result.current.workspaceOptions).toEqual([]));
  await flushSettingsWrites();
  expect(result.current.workspaceOptions).toEqual([]);
  unmount();
});

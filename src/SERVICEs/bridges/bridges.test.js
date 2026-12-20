import fs from "fs";
import path from "path";

import { FrontendApiError } from "../api.shared";
import { runtimeBridge } from "./unchain_bridge";
import { ollamaBridge } from "./ollama_bridge";
import { themeBridge } from "./theme_bridge";
import { windowStateBridge } from "./window_state_bridge";

const SRC_ROOT = path.resolve(__dirname, "../../");

const collectJsFiles = (dirPath) => {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files = [];

  entries.forEach((entry) => {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectJsFiles(fullPath));
      return;
    }
    if (entry.isFile() && fullPath.endsWith(".js")) {
      files.push(fullPath);
    }
  });

  return files;
};

describe("bridge wrappers", () => {
  const originalUnchainAPI = window.unchainAPI;
  const originalOllamaAPI = window.ollamaAPI;
  const originalThemeAPI = window.themeAPI;
  const originalWindowStateAPI = window.windowStateAPI;

  afterEach(() => {
    window.unchainAPI = originalUnchainAPI;
    window.ollamaAPI = originalOllamaAPI;
    window.themeAPI = originalThemeAPI;
    window.windowStateAPI = originalWindowStateAPI;
    jest.clearAllMocks();
  });

  test("runtimeBridge.validateWorkspaceRoot returns normalized payload", async () => {
    window.unchainAPI = {
      validateWorkspaceRoot: jest.fn(async () => ({
        valid: true,
        resolvedPath: "  /tmp/demo ",
      })),
    };

    await expect(runtimeBridge.validateWorkspaceRoot("/tmp/demo")).resolves.toEqual(
      {
        valid: true,
        resolvedPath: "/tmp/demo",
        reason: "",
        message: "",
      },
    );
  });

  test("runtimeBridge.openLocalFile passes the path and normalizes the reply", async () => {
    const openLocalFile = jest.fn(async () => ({ ok: true, action: " revealed ", extra: 1 }));
    window.unchainAPI = { openLocalFile };

    await expect(runtimeBridge.openLocalFile("/tmp/run.command")).resolves.toEqual({
      ok: true,
      action: "revealed",
      error: "",
    });
    expect(openLocalFile).toHaveBeenCalledWith("/tmp/run.command");

    window.unchainAPI = {};
    expect(runtimeBridge.isOpenLocalFileAvailable()).toBe(false);
    await expect(runtimeBridge.openLocalFile("/tmp/a.pdf")).rejects.toMatchObject({
      code: "bridge_unavailable",
    });
  });

  test("runtimeBridge.showLocalFileInFolder passes the path and normalizes the reply", async () => {
    const showLocalFileInFolder = jest.fn(async () => ({ ok: true, action: "revealed" }));
    window.unchainAPI = { showLocalFileInFolder };
    await expect(runtimeBridge.showLocalFileInFolder("/tmp/a.pdf")).resolves.toEqual({
      ok: true,
      action: "revealed",
      error: "",
    });
    expect(showLocalFileInFolder).toHaveBeenCalledWith("/tmp/a.pdf");
    window.unchainAPI = {};
    await expect(runtimeBridge.showLocalFileInFolder("/tmp/a.pdf")).rejects.toMatchObject({
      code: "bridge_unavailable",
    });
  });

  test("runtimeBridge throws bridge_unavailable when method is missing", async () => {
    window.unchainAPI = {};

    await expect(runtimeBridge.validateWorkspaceRoot("/tmp/demo")).rejects.toMatchObject(
      {
        code: "bridge_unavailable",
      },
    );
  });

  test("runtimeBridge.getRuntimeDirSize normalizes invalid response", async () => {
    window.unchainAPI = {
      getRuntimeDirSize: jest.fn(async () => ({ entries: null, total: "x" })),
    };

    await expect(runtimeBridge.getRuntimeDirSize("/tmp/demo")).resolves.toEqual({
      entries: [],
      total: 0,
      error: "",
    });
  });

  test("runtimeBridge.getMemorySize normalizes vector and profile totals", async () => {
    window.unchainAPI = {
      getMemorySize: jest.fn(async () => ({
        total: "42",
        vectorTotal: "24",
        profileTotal: "18",
      })),
    };

    await expect(runtimeBridge.getMemorySize()).resolves.toEqual({
      total: 42,
      vectorTotal: 24,
      profileTotal: 18,
      error: "",
    });
  });

  test("runtimeBridge.getCharacterStorageSize normalizes totals", async () => {
    window.unchainAPI = {
      getCharacterStorageSize: jest.fn(async () => ({
        total: "42",
        registryTotal: "10",
        avatarTotal: "20",
        sessionTotal: "7",
        profileTotal: "5",
        entries: null,
      })),
      deleteCharacterStorageEntry: jest.fn(),
    };

    await expect(runtimeBridge.getCharacterStorageSize()).resolves.toEqual({
      entries: [],
      total: 42,
      registryTotal: 10,
      avatarTotal: 20,
      sessionTotal: 7,
      profileTotal: 5,
      error: "",
    });
  });

  test("runtimeBridge.deleteCharacterStorageEntry forwards entry name", async () => {
    window.unchainAPI = {
      getCharacterStorageSize: jest.fn(),
      deleteCharacterStorageEntry: jest.fn(async () => ({ ok: true })),
    };

    await expect(
      runtimeBridge.deleteCharacterStorageEntry("avatars"),
    ).resolves.toEqual({ ok: true });
    expect(window.unchainAPI.deleteCharacterStorageEntry).toHaveBeenCalledWith(
      "avatars",
    );
  });

  test("runtimeBridge.listCharacters normalizes response", async () => {
    window.unchainAPI = {
      listCharacters: jest.fn(async () => ({
        characters: [{ id: "mina" }],
        count: "1",
      })),
      getCharacter: jest.fn(),
      saveCharacter: jest.fn(),
      deleteCharacter: jest.fn(),
    };

    await expect(runtimeBridge.listCharacters()).resolves.toEqual({
      characters: [{ id: "mina" }],
      count: 1,
    });
  });

  test("runtimeBridge.previewCharacterDecision throws when method is missing", async () => {
    window.unchainAPI = {};

    await expect(
      runtimeBridge.previewCharacterDecision({ characterId: "mina" }),
    ).rejects.toMatchObject({
      code: "bridge_unavailable",
    });
  });

  test("runtimeBridge.setChromeTerminalOpen forwards open flag and normalizes payload", async () => {
    window.unchainAPI = {
      setChromeTerminalOpen: jest.fn(async (open) => ({
        ok: true,
        open,
      })),
    };

    await expect(runtimeBridge.setChromeTerminalOpen(true)).resolves.toEqual({
      ok: true,
      open: true,
      error: "",
    });
    expect(window.unchainAPI.setChromeTerminalOpen).toHaveBeenCalledWith(true);
  });

  test("runtimeBridge.setChromeTerminalOpen throws when bridge method is missing", async () => {
    window.unchainAPI = {};

    await expect(runtimeBridge.setChromeTerminalOpen(true)).rejects.toMatchObject({
      code: "bridge_unavailable",
    });
  });

  test("runtimeBridge.setComputerUseEnabled forwards flag and normalizes payload", async () => {
    window.unchainAPI = {
      setComputerUseEnabled: jest.fn(async (enabled) => ({
        ok: true,
        enabled,
      })),
    };

    expect(runtimeBridge.isComputerUseEnableAvailable()).toBe(true);
    await expect(runtimeBridge.setComputerUseEnabled(true)).resolves.toEqual({
      ok: true,
      enabled: true,
      error: "",
    });
    expect(window.unchainAPI.setComputerUseEnabled).toHaveBeenCalledWith(true);
  });

  test("runtimeBridge.setComputerUseEnabled throws when bridge method is missing", async () => {
    window.unchainAPI = {};

    expect(runtimeBridge.isComputerUseEnableAvailable()).toBe(false);
    await expect(
      runtimeBridge.setComputerUseEnabled(true),
    ).rejects.toMatchObject({ code: "bridge_unavailable" });
  });

  test("runtimeBridge.getComputerUseStatus normalizes supported_model_prefixes into a trimmed list", async () => {
    window.unchainAPI = {
      getComputerUseStatus: jest.fn(async () => ({
        enabled: true,
        feature_available: true,
        reason: "",
        capabilities: { platform: "darwin" },
        supported_model_prefixes: ["claude-opus", "  claude-sonnet  ", "", 42],
      })),
    };

    await expect(runtimeBridge.getComputerUseStatus()).resolves.toEqual({
      enabled: true,
      featureAvailable: true,
      reason: "",
      capabilities: { platform: "darwin" },
      supportedModelPrefixes: ["claude-opus", "claude-sonnet"],
    });
  });

  test("runtimeBridge.getComputerUseStatus defaults supportedModelPrefixes to [] when absent", async () => {
    window.unchainAPI = {
      getComputerUseStatus: jest.fn(async () => ({ enabled: false })),
    };

    await expect(runtimeBridge.getComputerUseStatus()).resolves.toEqual({
      enabled: false,
      featureAvailable: true,
      reason: "",
      capabilities: null,
      supportedModelPrefixes: [],
    });
  });

  test("runtimeBridge exposes active route and local beta status when supplied", async () => {
    window.unchainAPI = {
      getComputerUseStatus: jest.fn(async () => ({
        enabled: true,
        feature_available: true,
        local_beta_enabled: true,
        active: {
          provider: "ollama",
          model: "qwen3.5:4b",
          computer_use: {
            supported: true,
            mode: "local_adapter",
            protocol: "pupu.local.click3.v1",
          },
        },
      })),
    };

    await expect(runtimeBridge.getComputerUseStatus()).resolves.toMatchObject({
      enabled: true,
      featureAvailable: true,
      localBetaEnabled: true,
      active: {
        provider: "ollama",
        model: "qwen3.5:4b",
      },
    });
  });

  test("runtimeBridge sets local beta and runs the explicit model probe", async () => {
    window.unchainAPI = {
      setComputerUseLocalBetaEnabled: jest.fn(async () => ({
        ok: true,
        local_beta_enabled: true,
      })),
      probeComputerUseModel: jest.fn(async () => ({
        supported: true,
        model: "qwen3.5:4b",
      })),
    };

    expect(runtimeBridge.isComputerUseLocalBetaAvailable()).toBe(true);
    await expect(
      runtimeBridge.setComputerUseLocalBetaEnabled(true),
    ).resolves.toEqual({ ok: true, enabled: true });
    await expect(
      runtimeBridge.probeComputerUseModel(" qwen3.5:4b ", false),
    ).resolves.toMatchObject({ supported: true });
    expect(window.unchainAPI.probeComputerUseModel).toHaveBeenCalledWith(
      "qwen3.5:4b",
      false,
    );
  });

  test("runtimeBridge.syncBuildFeatureFlagsSnapshot forwards flags and normalizes payload", async () => {
    window.unchainAPI = {
      syncBuildFeatureFlagsSnapshot: jest.fn(async (featureFlags) => ({
        ok: true,
        path: " /tmp/app/.local/build_feature_flags.snapshot.json ",
        error: "",
        featureFlags,
      })),
    };

    await expect(
      runtimeBridge.syncBuildFeatureFlagsSnapshot({
        enable_user_access_to_agents: true,
      }),
    ).resolves.toEqual({
      ok: true,
      path: "/tmp/app/.local/build_feature_flags.snapshot.json",
      error: "",
    });
    expect(window.unchainAPI.syncBuildFeatureFlagsSnapshot).toHaveBeenCalledWith({
      enable_user_access_to_agents: true,
    });
  });

  test("ollamaBridge getStatus reports standardized error code", async () => {
    window.ollamaAPI = {
      getStatus: jest.fn(async () => {
        throw new Error("boom");
      }),
    };

    await expect(ollamaBridge.getStatus()).rejects.toMatchObject({
      code: "ollama_status_failed",
    });
  });

  test("ollamaBridge.onInstallProgress falls back to noop", () => {
    window.ollamaAPI = {};
    const cleanup = ollamaBridge.onInstallProgress(() => {});
    expect(typeof cleanup).toBe("function");
    expect(cleanup()).toBeUndefined();
  });

  test("themeBridge is no-op when unavailable", () => {
    window.themeAPI = {};
    expect(themeBridge.setThemeMode("dark_mode")).toBe(false);
    expect(themeBridge.setBackgroundColor("#fff")).toBe(false);
  });

  test("windowStateBridge wraps listener and action", () => {
    const actionSpy = jest.fn();
    const listenerSpy = jest.fn((cb) => {
      cb({ isMaximized: true });
      return () => {};
    });
    const onChange = jest.fn();

    window.windowStateAPI = {
      windowStateEventHandler: actionSpy,
      windowStateEventListener: listenerSpy,
    };

    const cleanup = windowStateBridge.onWindowStateChange(onChange);
    expect(typeof cleanup).toBe("function");
    expect(onChange).toHaveBeenCalledWith({ isMaximized: true });

    const sent = windowStateBridge.sendWindowAction("minimize");
    expect(sent).toBe(true);
    expect(actionSpy).toHaveBeenCalledWith("minimize");
  });

  test("windowStateBridge.setPlatformPresentation sends the presentation when preload offers it, and is a quiet no-op when it does not (#256)", () => {
    const presentSpy = jest.fn();
    window.windowStateAPI = {
      windowStateEventHandler: jest.fn(),
      windowStateEventListener: jest.fn(() => () => {}),
      setPlatformPresentation: presentSpy,
    };
    expect(windowStateBridge.setPlatformPresentation("win32")).toBe(true);
    expect(presentSpy).toHaveBeenCalledWith("win32");
    expect(windowStateBridge.setPlatformPresentation(null)).toBe(true);
    expect(presentSpy).toHaveBeenLastCalledWith(null);
    /* an older preload without the method: nothing thrown, nothing sent */
    window.windowStateAPI = {
      windowStateEventHandler: jest.fn(),
      windowStateEventListener: jest.fn(() => () => {}),
    };
    expect(windowStateBridge.setPlatformPresentation("win32")).toBe(false);
  });

  test("runtimeBridge methods throw FrontendApiError on failure", async () => {
    window.unchainAPI = {
      getRuntimeDirSize: jest.fn(async () => {
        throw new Error("failed");
      }),
    };

    await expect(runtimeBridge.getRuntimeDirSize("/tmp/demo")).rejects.toBeInstanceOf(
      FrontendApiError,
    );
  });

  test("runtimeBridge.setChromeTerminalOpen wraps failures in FrontendApiError", async () => {
    window.unchainAPI = {
      setChromeTerminalOpen: jest.fn(async () => {
        throw new Error("failed");
      }),
    };

    await expect(runtimeBridge.setChromeTerminalOpen(true)).rejects.toMatchObject({
      code: "unchain_chrome_terminal_failed",
    });
  });
});

describe("window API boundary guard", () => {
  test("direct window API usage is restricted to SERVICEs/bridges, SERVICEs/test_bridge, and tests", () => {
    const disallowedPattern = /window\.(unchainAPI|ollamaAPI|themeAPI|windowStateAPI)/;

    const offenders = collectJsFiles(SRC_ROOT)
      .filter((filePath) => !filePath.includes(`${path.sep}SERVICEs${path.sep}bridges${path.sep}`))
      .filter((filePath) => !filePath.includes(`${path.sep}SERVICEs${path.sep}test_bridge${path.sep}`))
      .filter((filePath) => !filePath.endsWith(".test.js"))
      .filter((filePath) => disallowedPattern.test(fs.readFileSync(filePath, "utf8")))
      .map((filePath) => path.relative(SRC_ROOT, filePath));

    expect(offenders).toEqual([]);
  });
});

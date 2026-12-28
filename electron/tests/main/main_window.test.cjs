const path = require("path");
const { CHANNELS } = require("../../shared/channels");
const {
  createMainWindowService,
  isAllowedAppNavigation,
} = require("../../main/window/main_window");

const originalElectronStartUrl = process.env.ELECTRON_START_URL;
const originalFetch = global.fetch;

const createMockWindowInstance = () => ({
  loadFile: jest.fn(),
  loadURL: jest.fn(),
  once: jest.fn(),
  on: jest.fn(),
  isDestroyed: jest.fn(() => false),
  isMinimized: jest.fn(() => true),
  restore: jest.fn(),
  show: jest.fn(),
  focus: jest.fn(),
  isMaximized: jest.fn(() => false),
  isFullScreen: jest.fn(() => false),
  close: jest.fn(),
  minimize: jest.fn(),
  maximize: jest.fn(),
  unmaximize: jest.fn(),
  setFullScreen: jest.fn(),
  setBackgroundColor: jest.fn(),
  webContents: {
    send: jest.fn(),
    setWindowOpenHandler: jest.fn(),
    on: jest.fn(),
  },
});

// Both suites create development windows. Keep server polling and native
// re-sync timers inside the test lifecycle, including platform presentation.
beforeEach(() => {
  jest.useFakeTimers();
  global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200 });
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  if (originalFetch === undefined) delete global.fetch;
  else global.fetch = originalFetch;
  if (originalElectronStartUrl == null) {
    delete process.env.ELECTRON_START_URL;
  } else {
    process.env.ELECTRON_START_URL = originalElectronStartUrl;
  }
});

describe("main window service", () => {
  test("createMainWindow is idempotent and focuses existing window", () => {
    const windowInstance = createMockWindowInstance();
    const BrowserWindow = jest.fn(() => windowInstance);

    const service = createMainWindowService({
      app: {
        getAppPath: () => "/app",
        isPackaged: true,
      },
      BrowserWindow,
      shell: { openExternal: jest.fn() },
      fs: { existsSync: jest.fn(() => false) },
      path,
      nativeTheme: {},
    });

    const firstWindow = service.createMainWindow();
    const secondWindow = service.createMainWindow();

    expect(firstWindow).toBe(windowInstance);
    expect(secondWindow).toBe(windowInstance);
    expect(BrowserWindow).toHaveBeenCalledTimes(1);
    expect(windowInstance.restore).toHaveBeenCalledTimes(1);
    expect(windowInstance.show).toHaveBeenCalledTimes(1);
    expect(windowInstance.focus).toHaveBeenCalledTimes(1);
  });

  test("packaged: loads build/index.html directly with no loading.html swap", () => {
    const windowInstance = createMockWindowInstance();
    const BrowserWindow = jest.fn(() => windowInstance);

    const service = createMainWindowService({
      app: {
        getAppPath: () => "/app",
        isPackaged: true,
      },
      BrowserWindow,
      shell: { openExternal: jest.fn() },
      fs: { existsSync: jest.fn(() => false) },
      path,
      nativeTheme: {},
    });

    service.createMainWindow();

    expect(windowInstance.loadFile).toHaveBeenCalledTimes(1);
    expect(windowInstance.loadFile).toHaveBeenCalledWith(
      path.join("/app", "build", "index.html"),
      { hash: "/" },
    );
    expect(
      windowInstance.loadFile.mock.calls.some(([filePath]) =>
        String(filePath).includes("loading.html"),
      ),
    ).toBe(false);

    // Window stays hidden until ready-to-show fires.
    expect(windowInstance.show).not.toHaveBeenCalled();

    const readyToShowHandler = windowInstance.once.mock.calls.find(
      ([eventName]) => eventName === "ready-to-show",
    )?.[1];
    expect(typeof readyToShowHandler).toBe("function");

    readyToShowHandler();

    expect(windowInstance.show).toHaveBeenCalledTimes(1);
    expect(windowInstance.webContents.send).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ isMaximized: false }),
    );
    // Only the single direct loadFile call — no second navigation on show.
    expect(windowInstance.loadFile).toHaveBeenCalledTimes(1);
  });

  test("dev: shows the themed window immediately without waiting on ready-to-show, then polls the dev server", async () => {
    process.env.ELECTRON_START_URL = "http://localhost:2907/#";

    const windowInstance = createMockWindowInstance();
    const BrowserWindow = jest.fn(() => windowInstance);

    const service = createMainWindowService({
      app: {
        getAppPath: () => "/app",
        isPackaged: false,
      },
      BrowserWindow,
      shell: { openExternal: jest.fn() },
      fs: { existsSync: jest.fn(() => false) },
      path,
      nativeTheme: {},
    });

    service.createMainWindow();

    // Dev path shows right away with the inline interim shell (data: URL).
    expect(windowInstance.show).toHaveBeenCalledTimes(1);
    expect(windowInstance.loadURL).toHaveBeenCalledWith(
      expect.stringMatching(/^data:text\/html/),
    );
    expect(windowInstance.webContents.send).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ isMaximized: false }),
    );
    expect(windowInstance.loadFile).not.toHaveBeenCalled();
    expect(
      windowInstance.once.mock.calls.some(
        ([eventName]) => eventName === "ready-to-show",
      ),
    ).toBe(false);

    // Dev-server polling still happens via loadURL, same as before.
    // Flush enough microtask ticks to drain the async fetch → loadURL chain.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(global.fetch).toHaveBeenCalledWith(
      "http://localhost:2907/#",
      expect.objectContaining({ method: "HEAD" }),
    );
    expect(windowInstance.loadURL).toHaveBeenCalledWith(
      "http://localhost:2907/#",
    );
  });

  test("allows navigation to the configured development origin", () => {
    process.env.ELECTRON_START_URL = "http://localhost:3912/#";

    const windowInstance = createMockWindowInstance();
    const BrowserWindow = jest.fn(() => windowInstance);
    const shell = { openExternal: jest.fn() };

    const service = createMainWindowService({
      app: {
        getAppPath: () => "/app",
        isPackaged: false,
      },
      BrowserWindow,
      shell,
      fs: { existsSync: jest.fn(() => false) },
      path,
      nativeTheme: {},
    });

    service.createMainWindow();

    const willNavigateHandler = windowInstance.webContents.on.mock.calls.find(
      ([eventName]) => eventName === "will-navigate",
    )?.[1];

    expect(typeof willNavigateHandler).toBe("function");

    const allowedEvent = { preventDefault: jest.fn() };
    willNavigateHandler(allowedEvent, "http://localhost:3912/static/js/bundle.js");
    expect(allowedEvent.preventDefault).not.toHaveBeenCalled();
    expect(shell.openExternal).not.toHaveBeenCalled();

    const blockedEvent = { preventDefault: jest.fn() };
    willNavigateHandler(blockedEvent, "http://localhost:2907/");
    expect(blockedEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(shell.openExternal).toHaveBeenCalledWith("http://localhost:2907/");
  });

  test("web and mail links leave the app; local files never load in the window", () => {
    process.env.ELECTRON_START_URL = "http://localhost:3912/#";

    const windowInstance = createMockWindowInstance();
    const shell = { openExternal: jest.fn() };
    const service = createMainWindowService({
      app: { getAppPath: () => "/app", isPackaged: false },
      BrowserWindow: jest.fn(() => windowInstance),
      shell,
      fs: { existsSync: jest.fn(() => false) },
      path,
      nativeTheme: {},
    });
    service.createMainWindow();

    const openHandler = windowInstance.webContents.setWindowOpenHandler.mock.calls[0][0];
    expect(openHandler({ url: "mailto:team@example.com" })).toEqual({ action: "deny" });
    expect(openHandler({ url: "https://example.com/a" })).toEqual({ action: "deny" });
    expect(openHandler({ url: "file:///Users/red/run.command" })).toEqual({ action: "deny" });
    expect(shell.openExternal.mock.calls).toEqual([
      ["mailto:team@example.com"],
      ["https://example.com/a"],
    ]);

    const willNavigate = windowInstance.webContents.on.mock.calls.find(
      ([eventName]) => eventName === "will-navigate",
    )[1];
    const fileEvent = { preventDefault: jest.fn() };
    willNavigate(fileEvent, "file:///Users/red/report.pdf");
    expect(fileEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(shell.openExternal).toHaveBeenCalledTimes(2);
  });

  test("compares development navigation by parsed origin, not string prefix", () => {
    const common = {
      isPackaged: false,
      devServerOrigin: "http://localhost:3912",
      productionEntryPath: "/app/build/index.html",
    };

    expect(
      isAllowedAppNavigation({
        ...common,
        url: "http://localhost:3912/settings",
      }),
    ).toBe(true);
    expect(
      isAllowedAppNavigation({
        ...common,
        url: "http://localhost:3912@evil.example/settings",
      }),
    ).toBe(false);
    expect(
      isAllowedAppNavigation({
        ...common,
        url: "http://localhost:3912.evil.example/settings",
      }),
    ).toBe(false);
  });

  test("packaged navigation is restricted to the exact build entry file", () => {
    const common = {
      isPackaged: true,
      devServerOrigin: "http://localhost:3912",
      productionEntryPath: "/app/build/index.html",
    };

    expect(
      isAllowedAppNavigation({
        ...common,
        url: "file:///app/build/index.html#/settings",
      }),
    ).toBe(true);
    expect(
      isAllowedAppNavigation({
        ...common,
        url: "file:///tmp/build/index.html#/settings",
      }),
    ).toBe(false);
    expect(
      isAllowedAppNavigation({
        ...common,
        url: "file://evil.example/app/build/index.html",
      }),
    ).toBe(false);
  });
});

/* ── #256: presenting another platform's chrome (dev only) ──────────────── */
describe("platform presentation (#256)", () => {
  const build = ({ platform = "darwin", isPackaged = false } = {}) => {
    const windowInstance = {
      ...createMockWindowInstance(),
      setWindowButtonVisibility: jest.fn(),
      setWindowButtonPosition: jest.fn(),
    };
    const service = createMainWindowService({
      app: { getAppPath: () => "/app", isPackaged },
      BrowserWindow: jest.fn(() => windowInstance),
      shell: { openExternal: jest.fn() },
      fs: { existsSync: jest.fn(() => false) },
      path,
      nativeTheme: {},
      platform,
    });
    service.createMainWindow();
    /* creation already showed and placed the lights once; what matters is
       what the presentation does from here */
    windowInstance.setWindowButtonVisibility.mockClear();
    windowInstance.setWindowButtonPosition.mockClear();
    /* the darwin re-sync hooks: show/focus/resize re-position the lights */
    const on = (name) =>
      windowInstance.on.mock.calls.find(([eventName]) => eventName === name)?.[1];
    return { service, windowInstance, on };
  };

  test("AC-256-4: darwin host presenting win32 hides the traffic lights, keeps them hidden through its own re-sync, and maximizes instead of going full-screen", () => {
    const { service, windowInstance, on } = build();
    service.handlePlatformPresentation("win32");
    expect(windowInstance.setWindowButtonVisibility).toHaveBeenLastCalledWith(false);
    /* a focus re-sync would normally show + position the lights */
    on("focus")();
    jest.runOnlyPendingTimers();
    expect(windowInstance.setWindowButtonVisibility).toHaveBeenLastCalledWith(false);
    expect(windowInstance.setWindowButtonPosition).not.toHaveBeenCalled();
    service.handleWindowStateEvent("maximize");
    expect(windowInstance.maximize).toHaveBeenCalledTimes(1);
    expect(windowInstance.setFullScreen).not.toHaveBeenCalled();
    /* back to the host: lights return AT THEIR PLACE at once — showing them
       puts them at Electron's default spot, so the position is re-applied
       in the same call, not left to the next focus/resize re-sync */
    service.handlePlatformPresentation(null);
    expect(windowInstance.setWindowButtonVisibility).toHaveBeenLastCalledWith(true);
    expect(windowInstance.setWindowButtonPosition).toHaveBeenCalledWith({ x: 18, y: 18 });
    windowInstance.setWindowButtonPosition.mockClear();
    on("focus")();
    jest.runOnlyPendingTimers();
    expect(windowInstance.setWindowButtonPosition).toHaveBeenCalled();
    service.handleWindowStateEvent("maximize");
    expect(windowInstance.setFullScreen).toHaveBeenCalledTimes(1);
  });

  test("AC-461-4: snapshots distinguish zoom from native fullscreen and survive repeated enter/exit", () => {
    const { service, windowInstance, on } = build();
    const send = windowInstance.webContents.send;
    send.mockClear();
    service.handleWindowStateEvent("get-state");
    expect(send).toHaveBeenLastCalledWith(CHANNELS.WINDOW_STATE.LISTENER_EVENT, {
      isMaximized: false, isFullScreen: false,
    });

    windowInstance.isMaximized.mockReturnValue(true);
    on("maximize")();
    expect(send).toHaveBeenLastCalledWith(CHANNELS.WINDOW_STATE.LISTENER_EVENT, {
      isMaximized: true, isFullScreen: false,
    });

    windowInstance.isMaximized.mockReturnValue(false);
    for (let cycle = 0; cycle < 2; cycle += 1) {
      windowInstance.isFullScreen.mockReturnValue(true);
      on("enter-full-screen")();
      expect(send).toHaveBeenLastCalledWith(CHANNELS.WINDOW_STATE.LISTENER_EVENT, {
        isMaximized: true, isFullScreen: true,
      });
      send.mockClear();
      service.handleWindowStateEvent("get-state");
      expect(send).toHaveBeenLastCalledWith(CHANNELS.WINDOW_STATE.LISTENER_EVENT, {
        isMaximized: true, isFullScreen: true,
      });
      windowInstance.isFullScreen.mockReturnValue(false);
      // Native EventEmitter invokes both chrome re-sync and state listeners.
      windowInstance.on.mock.calls
        .filter(([event]) => event === "leave-full-screen")
        .forEach(([, listener]) => listener());
      expect(send).toHaveBeenLastCalledWith(CHANNELS.WINDOW_STATE.LISTENER_EVENT, {
        isMaximized: false, isFullScreen: false,
      });
    }
    send.mockClear();
    service.handleWindowStateEvent("unknown-state-action");
    expect(send).not.toHaveBeenCalled();
    expect(windowInstance.setFullScreen).not.toHaveBeenCalled();
  });

  test("AC-256-4: an unknown value is a no-op; a packaged app ignores the message", () => {
    const dev = build();
    dev.service.handlePlatformPresentation("amiga");
    dev.service.handlePlatformPresentation({ platform: "win32" });
    expect(dev.windowInstance.setWindowButtonVisibility).not.toHaveBeenCalled();
    const packaged = build({ isPackaged: true });
    packaged.service.handlePlatformPresentation("win32");
    expect(packaged.windowInstance.setWindowButtonVisibility).not.toHaveBeenCalled();
    packaged.service.handleWindowStateEvent("maximize");
    expect(packaged.windowInstance.setFullScreen).toHaveBeenCalledTimes(1);
  });

  test("a win32 host presenting darwin changes nothing native — the renderer draws that chrome", () => {
    const { service, windowInstance } = build({ platform: "win32" });
    service.handlePlatformPresentation("darwin");
    expect(windowInstance.setWindowButtonVisibility).not.toHaveBeenCalled();
    service.handleWindowStateEvent("maximize");
    expect(windowInstance.maximize).toHaveBeenCalledTimes(1);
    expect(windowInstance.setFullScreen).not.toHaveBeenCalled();
  });
});

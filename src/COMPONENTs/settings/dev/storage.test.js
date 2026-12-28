import {
  isDevSettingsAvailable,
  readDevSettings,
  writeDevSettings,
} from "./storage";

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

describe("settings/dev storage", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    process.env.NODE_ENV = ORIGINAL_NODE_ENV;
    delete window.runtime;
  });

  describe("isDevSettingsAvailable", () => {
    test("is false outside development builds", () => {
      window.runtime = { isElectron: true };
      expect(isDevSettingsAvailable()).toBe(false);
    });

    test("is false in development without the Electron runtime marker", () => {
      process.env.NODE_ENV = "development";
      delete window.runtime;
      expect(isDevSettingsAvailable()).toBe(false);

      window.runtime = { isElectron: false };
      expect(isDevSettingsAvailable()).toBe(false);
    });

    test("is true only in development inside Electron", () => {
      process.env.NODE_ENV = "development";
      window.runtime = { isElectron: true };
      expect(isDevSettingsAvailable()).toBe(true);
    });
  });

  describe("readDevSettings", () => {
    test("returns defaults when nothing is stored", () => {
      expect(readDevSettings()).toEqual({ chrome_terminal_enabled: false });
    });

    test("returns defaults when the settings JSON is corrupted", () => {
      window.localStorage.setItem("settings", "{not valid json");
      expect(readDevSettings()).toEqual({ chrome_terminal_enabled: false });
    });

    test("returns defaults when the dev section is not an object", () => {
      window.localStorage.setItem(
        "settings",
        JSON.stringify({ dev: ["nope"] }),
      );
      expect(readDevSettings()).toEqual({ chrome_terminal_enabled: false });
    });

    test("coerces non-boolean stored values to false", () => {
      window.localStorage.setItem(
        "settings",
        JSON.stringify({ dev: { chrome_terminal_enabled: "true" } }),
      );
      expect(readDevSettings()).toEqual({ chrome_terminal_enabled: false });
    });

    test("reads a persisted true back", () => {
      window.localStorage.setItem(
        "settings",
        JSON.stringify({ dev: { chrome_terminal_enabled: true } }),
      );
      expect(readDevSettings()).toEqual({ chrome_terminal_enabled: true });
    });
  });

  describe("writeDevSettings", () => {
    test("persists the toggle under settings.dev and reads back", () => {
      expect(writeDevSettings({ chrome_terminal_enabled: true })).toEqual({
        chrome_terminal_enabled: true,
      });
      expect(readDevSettings()).toEqual({ chrome_terminal_enabled: true });

      expect(writeDevSettings({ chrome_terminal_enabled: false })).toEqual({
        chrome_terminal_enabled: false,
      });
      expect(readDevSettings()).toEqual({ chrome_terminal_enabled: false });
    });

    test("preserves sibling settings sections and unknown dev keys", () => {
      window.localStorage.setItem(
        "settings",
        JSON.stringify({
          appearance: { theme: "dark_mode" },
          dev: { future_dev_key: "keep-me" },
        }),
      );

      writeDevSettings({ chrome_terminal_enabled: true });

      expect(
        JSON.parse(window.localStorage.getItem("settings") || "{}"),
      ).toEqual({
        appearance: { theme: "dark_mode" },
        dev: {
          future_dev_key: "keep-me",
          chrome_terminal_enabled: true,
        },
      });
    });

    test("ignores unrelated patch keys and coerces non-boolean values", () => {
      expect(
        writeDevSettings({
          chrome_terminal_enabled: "yes",
          unrelated_key: true,
        }),
      ).toEqual({ chrome_terminal_enabled: false });

      const root = JSON.parse(window.localStorage.getItem("settings") || "{}");
      expect(root.dev).toEqual({ chrome_terminal_enabled: false });
      expect(root.dev.unrelated_key).toBeUndefined();
    });

    test("an empty patch leaves the stored value unchanged", () => {
      writeDevSettings({ chrome_terminal_enabled: true });
      expect(writeDevSettings({})).toEqual({ chrome_terminal_enabled: true });
      expect(readDevSettings()).toEqual({ chrome_terminal_enabled: true });
    });

    test("repairs a corrupted settings root on write", () => {
      window.localStorage.setItem("settings", "{not valid json");

      expect(writeDevSettings({ chrome_terminal_enabled: true })).toEqual({
        chrome_terminal_enabled: true,
      });
      expect(
        JSON.parse(window.localStorage.getItem("settings") || "{}"),
      ).toEqual({ dev: { chrome_terminal_enabled: true } });
    });
  });
});

describe("connect guide preview (#622)", () => {
  const { readConnectGuidePreview, writeConnectGuidePreview, CONNECT_GUIDE_PREVIEW_EVENT } = require("./storage");

  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    process.env.NODE_ENV = ORIGINAL_NODE_ENV;
    delete window.runtime;
  });

  test("is off outside development Electron, even when stored on", () => {
    writeConnectGuidePreview(true);
    expect(readConnectGuidePreview()).toBe(false);
  });

  test("turns on and off in development Electron and announces the change", () => {
    process.env.NODE_ENV = "development";
    window.runtime = { isElectron: true };
    const onChange = jest.fn();
    window.addEventListener(CONNECT_GUIDE_PREVIEW_EVENT, onChange);
    writeConnectGuidePreview(true);
    expect(readConnectGuidePreview()).toBe(true);
    writeConnectGuidePreview(false);
    expect(readConnectGuidePreview()).toBe(false);
    window.removeEventListener(CONNECT_GUIDE_PREVIEW_EVENT, onChange);
    expect(onChange).toHaveBeenCalledTimes(2);
    /* The dev settings record keeps its shape. */
    expect(readDevSettings()).toEqual({ chrome_terminal_enabled: false });
  });
});

describe("initial state previews (#484)", () => {
  const {
    INITIAL_STATE_PAGES,
    INITIAL_STATE_PREVIEW_EVENT,
    readInitialStatePreview,
    readInitialStatePreviews,
    writeInitialStatePreview,
    writeInitialStatePreviews,
  } = require("./storage");
  const devElectron = () => {
    process.env.NODE_ENV = "development";
    window.runtime = { isElectron: true };
  };

  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    process.env.NODE_ENV = ORIGINAL_NODE_ENV;
    delete window.runtime;
  });

  test("names one switch per page", () => {
    expect(INITIAL_STATE_PAGES).toEqual(["setup", "chat", "agents", "teams"]);
  });

  test("every page reads off outside development Electron, even when stored on", () => {
    writeInitialStatePreviews({ setup: true, chat: true, agents: true, teams: true });
    expect(readInitialStatePreviews()).toEqual({ setup: false, chat: false, agents: false, teams: false });
  });

  test("a write changes only the pages it names, and announces which", () => {
    devElectron();
    const onChange = jest.fn();
    window.addEventListener(INITIAL_STATE_PREVIEW_EVENT, onChange);
    writeInitialStatePreviews({ agents: true, teams: true });
    writeInitialStatePreview("teams", false);
    window.removeEventListener(INITIAL_STATE_PREVIEW_EVENT, onChange);
    expect(readInitialStatePreviews()).toEqual({ setup: false, chat: false, agents: true, teams: false });
    expect(onChange.mock.calls.map(([event]) => event.detail.changed)).toEqual([["agents", "teams"], ["teams"]]);
    expect(onChange.mock.calls[1][0].detail.previews).toEqual({
      setup: false,
      chat: false,
      agents: true,
      teams: false,
    });
  });

  test("an unknown page is no switch: nothing is stored or announced", () => {
    devElectron();
    const onChange = jest.fn();
    window.addEventListener(INITIAL_STATE_PREVIEW_EVENT, onChange);
    writeInitialStatePreviews({ rooms: true });
    window.removeEventListener(INITIAL_STATE_PREVIEW_EVENT, onChange);
    expect(onChange).not.toHaveBeenCalled();
    expect(readInitialStatePreview("rooms")).toBe(false);
    expect(window.localStorage.getItem("settings")).toBeNull();
  });

  test("the chat page is the New Chat connect guide's switch (#622), stored where it was", () => {
    devElectron();
    const { readConnectGuidePreview, CONNECT_GUIDE_PREVIEW_EVENT } = require("./storage");
    const onChat = jest.fn();
    window.addEventListener(CONNECT_GUIDE_PREVIEW_EVENT, onChat);
    writeInitialStatePreviews({ chat: true, teams: true });
    writeInitialStatePreviews({ teams: false });
    window.removeEventListener(CONNECT_GUIDE_PREVIEW_EVENT, onChat);
    expect(readConnectGuidePreview()).toBe(true);
    /* Only a change to the chat page reaches the chat's own event. */
    expect(onChat).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.localStorage.getItem("settings")).dev).toEqual({
      preview_connect_guide: true,
      preview_teams_guide: false,
    });
    expect(readDevSettings()).toEqual({ chrome_terminal_enabled: false });
  });
});


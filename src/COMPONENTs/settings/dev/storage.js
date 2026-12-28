import {
  readNamespace,
  replaceNamespace,
} from "../../../SERVICEs/settings_repository";

const DEV_NAMESPACE = "dev";

const isObject = (value) =>
  value != null && typeof value === "object" && !Array.isArray(value);

const readDevSection = () => {
  const dev = readNamespace(DEV_NAMESPACE, {});
  return isObject(dev) ? dev : {};
};

export const isDevSettingsAvailable = () => {
  if (process.env.NODE_ENV !== "development") {
    return false;
  }

  if (typeof window === "undefined") {
    return false;
  }

  return window.runtime?.isElectron === true;
};

export const readDevSettings = () => {
  const dev = readDevSection();

  return {
    chrome_terminal_enabled: dev.chrome_terminal_enabled === true,
  };
};

export const writeDevSettings = (patch = {}) => {
  const current = readDevSection();
  const next = { ...current };

  if (Object.prototype.hasOwnProperty.call(patch, "chrome_terminal_enabled")) {
    next.chrome_terminal_enabled = patch.chrome_terminal_enabled === true;
  }

  // Persist failures stay silent; the returned value reflects the applied
  // patch either way (mirrors the previous synchronous localStorage write).
  replaceNamespace(DEV_NAMESPACE, next).catch(() => {});

  return {
    chrome_terminal_enabled: next.chrome_terminal_enabled === true,
  };
};

/* Initial state previews (#622, #484): each page that a new user sees in a
   first-run state of its own can be shown in that state on demand, without
   touching any chat, agent, room, model or key. One switch per page, so it
   stays clear which page is previewed:

     setup   the first-launch setup modal, at every launch while on
     chat    the New Chat connect guide (a user with no model)
     agents  the Agent Builder home with an empty library
     teams   the Rooms guide and invite story (no room, no agent)

   Kept apart from readDevSettings so that record keeps its shape. Every
   change is announced on one event, so an open page switches at once; the
   chat's own event (#622) still fires for its switch. Outside development
   Electron every preview reads off, whatever is stored. */
export const INITIAL_STATE_PAGES = Object.freeze(["setup", "chat", "agents", "teams"]);

const INITIAL_STATE_KEYS = Object.freeze({
  setup: "preview_init_setup",
  /* The key #622 stored its switch under, kept so it stays as it was. */
  chat: "preview_connect_guide",
  agents: "preview_agents_home",
  teams: "preview_teams_guide",
});

export const INITIAL_STATE_PREVIEW_EVENT = "pupu:initial-state-preview";
export const CONNECT_GUIDE_PREVIEW_EVENT = "pupu:connect-guide-preview";

const announce = (name, detail) => {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  }
};

export const readInitialStatePreview = (page) => {
  const key = INITIAL_STATE_KEYS[page];
  return Boolean(key) && isDevSettingsAvailable() && readDevSection()[key] === true;
};

export const readInitialStatePreviews = () =>
  INITIAL_STATE_PAGES.reduce(
    (all, page) => ({ ...all, [page]: readInitialStatePreview(page) }),
    {},
  );

/* `patch` maps pages to on/off; pages it does not name are left alone. */
export const writeInitialStatePreviews = (patch = {}) => {
  const next = { ...readDevSection() };
  const changed = [];
  INITIAL_STATE_PAGES.forEach((page) => {
    if (!Object.prototype.hasOwnProperty.call(patch, page)) return;
    next[INITIAL_STATE_KEYS[page]] = patch[page] === true;
    changed.push(page);
  });
  if (changed.length > 0) {
    replaceNamespace(DEV_NAMESPACE, next).catch(() => {});
    const previews = INITIAL_STATE_PAGES.reduce(
      (all, page) => ({ ...all, [page]: next[INITIAL_STATE_KEYS[page]] === true }),
      {},
    );
    announce(INITIAL_STATE_PREVIEW_EVENT, { changed, previews });
    if (changed.includes("chat")) {
      announce(CONNECT_GUIDE_PREVIEW_EVENT, { on: previews.chat });
    }
  }
  return INITIAL_STATE_PAGES.reduce(
    (all, page) => ({ ...all, [page]: next[INITIAL_STATE_KEYS[page]] === true }),
    {},
  );
};

export const writeInitialStatePreview = (page, on) =>
  writeInitialStatePreviews({ [page]: on === true })[page] === true;

/* The New Chat connect guide's switch (#622), as the chat page reads it. */
export const readConnectGuidePreview = () => readInitialStatePreview("chat");

export const writeConnectGuidePreview = (on) => writeInitialStatePreview("chat", on);

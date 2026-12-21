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

/* Developer preview of the New Chat connect guide (#622): shows the guide
   that a user with no model sees, without disconnecting any model or key.
   Kept apart from readDevSettings so that record keeps its shape; the chat
   page listens for the change event and switches at once. */
export const CONNECT_GUIDE_PREVIEW_EVENT = "pupu:connect-guide-preview";

export const readConnectGuidePreview = () =>
  isDevSettingsAvailable() && readDevSection().preview_connect_guide === true;

export const writeConnectGuidePreview = (on) => {
  const next = { ...readDevSection(), preview_connect_guide: on === true };
  replaceNamespace(DEV_NAMESPACE, next).catch(() => {});
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(CONNECT_GUIDE_PREVIEW_EVENT, { detail: { on: on === true } }));
  }
  return on === true;
};

import { useSyncExternalStore } from "react";

/* Where the Plugins store is (#207, #484): the store is a mode of its own,
   like Teams and the Agent Builder, so its side menu pane and its page in
   the main area are two components that need one shared answer to "which
   page, and is a plugin open on top of it". Nothing here is persisted: the
   store opens on Discover each launch.

   page:   "discover" | "installed" | "category:<id>" | "collection:<id>"
   detail: { label, icon } of the plugin open over the page, or null
   query:  the side menu's search text while the store shows */

const INITIAL = Object.freeze({ page: "discover", detail: null, query: "" });

let state = INITIAL;
const listeners = new Set();
const closeListeners = new Set();

const emit = () => {
  for (const listener of listeners) listener();
};

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const getSnapshot = () => state;

export const getStoreNavigation = () => state;

/* Going to a page closes whatever plugin is open over the current one. */
export const setStorePage = (page) => {
  if (typeof page !== "string" || !page) return;
  if (state.detail) requestStoreDetailClose();
  if (state.page === page) return;
  state = { ...state, page };
  emit();
};

/* A page picked from the side menu or the breadcrumb: the search gives way
   to it, so the person lands on the page they asked for. */
export const goToStorePage = (page) => {
  setStoreQuery("");
  setStorePage(page);
};

export const setStoreDetail = (detail) => {
  const next = detail && typeof detail.label === "string"
    ? { label: detail.label, icon: detail.icon || null }
    : null;
  if (!next && !state.detail) return;
  if (next && state.detail && next.label === state.detail.label && next.icon === state.detail.icon) return;
  state = { ...state, detail: next };
  emit();
};

export const setStoreQuery = (query) => {
  const next = typeof query === "string" ? query : "";
  if (next === state.query) return;
  state = { ...state, query: next };
  emit();
};

/* The breadcrumb and the side menu ask the page to close its open plugin;
   the page owns the slide-out, so it answers by calling setStoreDetail(null)
   once the plugin is gone. */
export const requestStoreDetailClose = () => {
  for (const listener of closeListeners) listener();
};

export const subscribeStoreDetailClose = (listener) => {
  closeListeners.add(listener);
  return () => closeListeners.delete(listener);
};

export const resetStoreNavigation = () => {
  state = INITIAL;
  emit();
};

export const useStoreNavigation = () => useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

export const categoryPageId = (categoryId) => `category:${categoryId}`;
export const collectionPageId = (collectionId) => `collection:${collectionId}`;

export const parseStorePage = (page) => {
  const value = typeof page === "string" ? page : "";
  const sep = value.indexOf(":");
  if (sep < 0) return { kind: value || "discover", id: null };
  return { kind: value.slice(0, sep), id: value.slice(sep + 1) || null };
};

/* The Agent Builder's home page (#484): a request to go there, from the
   side menu's breadcrumb (the "Agent Builder" crumb), which lives in another
   tree than the page that owns what is open. Session-only. */

const listeners = new Set();

export const requestAgentsHome = () => {
  listeners.forEach((listener) => listener());
};

export const subscribeAgentsHome = (listener) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

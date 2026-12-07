/* open_model_providers — opens the Model Providers page from a surface that
   does not share a tree with the side menu (#556: a room's members popover
   opens an agent's contact page). Same shape as composer_prefill: a plain
   window event the side menu listens for, instead of a new context. */

export const PUPU_OPEN_MODEL_PROVIDERS = "pupu:open-model-providers";

/** Rail id of a paired agent account (#556): the Contacts group. */
export const agentRailId = (agentId) => `agent:${agentId}`;

export function dispatchOpenModelProviders(entryId = null) {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") {
    return;
  }
  window.dispatchEvent(
    new CustomEvent(PUPU_OPEN_MODEL_PROVIDERS, {
      detail: { entryId: typeof entryId === "string" && entryId ? entryId : null },
    }),
  );
}

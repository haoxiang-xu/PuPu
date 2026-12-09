// This QA bridge exposes only the five Core filesystem tools. Other toolkits
// stay in the chat's normal selection so changing providers is reversible.
export const isPupuCoreToolkit = id => id === "core" || id === "CoreToolkit";
export const isPupuCliToolkit = (id, effects) => isPupuCoreToolkit(id) || (effects === true && typeof id === "string" && id.startsWith("mcp."));

export const pupuToolkitOptions = (options, description, capabilities, effects = false) => {
  const unsupported = Array.isArray(capabilities?.unsupported)
    ? capabilities.unsupported.map(item => item?.tool_name === "*" ? (item.reason === "vault_handles_unavailable" ? "Vault" : item.toolkit_id) : item?.tool_name).filter(name => typeof name === "string" && name !== "*")
    : [];
  const detail = unsupported.length ? ` (${unsupported.join(", ")})` : "";
  return options.filter(option => isPupuCliToolkit(option.value, effects)
    || (option.disabled === true && ["__toolkits_loading__", "__toolkits_failed__"].includes(option.value)))
    .map(option => isPupuCoreToolkit(option.value) && !effects ? {
      ...option,
      description: description + detail,
      descriptionTitle: description + detail,
    } : option);
};

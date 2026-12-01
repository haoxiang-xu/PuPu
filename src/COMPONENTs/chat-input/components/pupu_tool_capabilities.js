// This QA bridge exposes only the five Core filesystem tools. Other toolkits
// stay in the chat's normal selection so changing providers is reversible.
export const isPupuCoreToolkit = id => id === "core" || id === "CoreToolkit";

export const pupuToolkitOptions = (options, description, capabilities) => {
  const unsupported = Array.isArray(capabilities?.unsupported)
    ? capabilities.unsupported.map(item => item?.tool_name === "*" ? (item.reason === "vault_handles_unavailable" ? "Vault" : item.toolkit_id) : item?.tool_name).filter(name => typeof name === "string" && name !== "*")
    : [];
  const detail = unsupported.length ? ` (${unsupported.join(", ")})` : "";
  return options.filter(option => isPupuCoreToolkit(option.value)
    || (option.disabled === true && ["__toolkits_loading__", "__toolkits_failed__"].includes(option.value)))
    .map(option => isPupuCoreToolkit(option.value) ? {
      ...option,
      description: description + detail,
      descriptionTitle: description + detail,
    } : option);
};

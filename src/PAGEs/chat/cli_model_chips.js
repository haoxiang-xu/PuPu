// The CLI catalog is populated only by authenticated inspections in the
// existing OpenBox hook. Preserve the model picker's exact ID encoding.
export const buildCliModelChips = (engines, modelsByEngine) => {
  if (!Array.isArray(engines) || !modelsByEngine || typeof modelsByEngine !== "object") return [];
  const labels = { codex: "Codex", claude: "Claude Code CLI" };
  const providers = { codex: "openai", claude: "anthropic" };
  const seen = new Set();
  const chips = [];
  for (const engine of engines) {
    if (!engine || engine.installed !== true || !Object.prototype.hasOwnProperty.call(labels, engine.id)) continue;
    const models = modelsByEngine[engine.id];
    if (!Array.isArray(models)) continue;
    for (const model of models) {
      if (typeof model?.id !== "string" || !model.id || typeof model.name !== "string") continue;
      let encoded;
      try { encoded = encodeURIComponent(model.id); } catch (_) { continue; }
      const id = `openbox-model:${engine.id}:${encoded}`;
      if (seen.has(id)) continue;
      seen.add(id);
      chips.push({ id, label: `${labels[engine.id]} · ${model.name}`, provider: providers[engine.id] });
    }
  }
  return chips;
};

export const selectedModelChipId = (offline, selectedModelId) => {
  if (offline?.enabled && offline.nativeModel && ["codex", "claude"].includes(offline.engine)) {
    try { return `openbox-model:${offline.engine}:${encodeURIComponent(offline.nativeModel)}`; } catch (_) { return selectedModelId; }
  }
  return selectedModelId;
};

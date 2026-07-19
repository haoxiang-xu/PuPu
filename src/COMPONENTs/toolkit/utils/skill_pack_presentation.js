import curation from "../../../SERVICEs/plugin_store_curation.json";

/* skill_pack_presentation — the read side of the store one-click skill-pack
 * install (S6b). Reads the curated `skillPacks` region of
 * plugin_store_curation.json (schema frozen by the S6 spec, additive-only) and
 * turns each entry into a card/detail presentation. Kept out of
 * plugin_presentation.js on purpose: that file (Task 1) is frozen around the
 * MCP catalog `toolkit` shape, and a store skill pack is a different shape (a
 * pinned repo + manifest + review record, not a catalog toolkit).
 *
 * Boundary: the entry DATA (id/source/manifest/hashes/review) is authored by
 * mcp-store-curator (S6c) and transplanted here verbatim; this file only reads
 * and shapes it for the UI. It never authors catalog data or defines tool-call
 * semantics. */

/* An entry is installable only if it carries an S5 review record
 * (review.recordId) AND a non-empty manifest — architect ruling 1 (spec §52):
 * an entry missing either is fail-closed to not-installable (the card renders
 * with NO Get button), never installed from unreviewed bytes. */
export const isSkillPackInstallable = (pack) =>
  Boolean(
    pack &&
      pack.review &&
      typeof pack.review.recordId === "string" &&
      pack.review.recordId.trim() &&
      Array.isArray(pack.manifest) &&
      pack.manifest.length > 0,
  );

/* Structural validity of the pinned source: github provider, owner/repo shape,
 * 40-hex commit sha. A malformed source can never reach the download channel
 * (main re-validates), so such an entry is dropped from the list entirely. */
const isValidSource = (source) =>
  Boolean(
    source &&
      source.provider === "github" &&
      typeof source.repo === "string" &&
      /^[\w.-]+\/[\w.-]+$/.test(source.repo) &&
      typeof source.sha === "string" &&
      /^[0-9a-f]{40}$/.test(source.sha),
  );

/* Load + validate the curated skill packs. An entry with a malformed
 * id/title/source is dropped (it could never install); a structurally sound
 * entry that lacks review/manifest is KEPT but marked installable:false so the
 * card can render without a Get button (fail-closed, not hidden). */
export function loadStoreSkillPacks() {
  try {
    const list = Array.isArray(curation?.skillPacks) ? curation.skillPacks : [];
    return list
      .filter(
        (pack) =>
          pack &&
          typeof pack.id === "string" &&
          pack.id.startsWith("skillpack.") &&
          typeof pack.title === "string" &&
          pack.title.trim() &&
          isValidSource(pack.source),
      )
      .map((pack) => ({ ...pack, installable: isSkillPackInstallable(pack) }));
  } catch {
    return [];
  }
}

/* Derive a display command name from a manifest path. The manifest is the
 * install truth (subset is UI/record-only), so command names for the card /
 * detail preview come from it: "skills/brainstorming/SKILL.md" -> "/brainstorming".
 * Real command names still come from each SKILL.md's frontmatter at install
 * time; these are the reviewed slugs, shown before install as a preview. */
const commandFromManifestPath = (rawPath) => {
  const parts = String(rawPath || "").split("/").filter(Boolean);
  if (parts.length === 0) return "";
  const last = parts[parts.length - 1];
  const dirs = /\.md$/i.test(last) ? parts.slice(0, -1) : parts;
  const leaf = dirs[dirs.length - 1] || "";
  return leaf ? `/${leaf}` : "";
};

/* Shape a curated skill pack into the presentation the card/detail consume.
 * `locale` selects the localized title/blurb (zh-* -> titleZh/blurbZh, else
 * the English fields). */
export function toSkillPackPresentation(pack, { locale } = {}) {
  const isZh = String(locale || "").toLowerCase().startsWith("zh");
  const name = (isZh && pack?.titleZh) || pack?.title || pack?.id || "";
  const blurb = (isZh && pack?.blurbZh) || pack?.blurb || "";
  const manifest = Array.isArray(pack?.manifest) ? pack.manifest : [];
  const commands = manifest
    .map((entry) => commandFromManifestPath(entry?.path))
    .filter(Boolean)
    .map((commandName) => ({ name: commandName, title: "", description: "" }));
  return {
    id: pack?.id || "",
    name,
    blurb,
    repo: pack?.source?.repo || "",
    license: pack?.source?.license || "",
    gradient: Array.isArray(pack?.gradient) ? pack.gradient : [],
    commands,
    commandCount: commands.length,
    installable: isSkillPackInstallable(pack),
  };
}

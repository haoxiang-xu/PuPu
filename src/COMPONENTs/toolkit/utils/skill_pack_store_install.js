import api from "../../../SERVICEs/api";
import { runtimeBridge } from "../../../SERVICEs/bridges/unchain_bridge";
import { buildSkillPackFromScan } from "../../../SERVICEs/skill_pack_import";
import { emitToolkitCatalogRefresh } from "../../../SERVICEs/toolkit_catalog_refresh";

/* skill_pack_store_install — the write side of the store one-click skill-pack
 * install (S6b). Orchestrates S6a's download channel + the S3 install chain,
 * and owns the temp-dir cleanup S6a hands off (it keeps the success dir for us
 * to consume; we must delete it once consumed, or it accumulates until the
 * next startup sweep).
 *
 * Boundary: this file installs + displays; it never authors catalog entry data
 * (mcp-store-curator) and never defines how the model calls a tool
 * (pupu-llm-expert). */

/* The eight structured error codes downloadSkillRepo (S6a) can return, frozen
 * by channel contract r1.2. Each maps to a dedicated i18n string; anything
 * outside the enum (e.g. a post-download scan/install failure) falls back to
 * the generic key. Three-layer classification (per r1.2): invalid_payload =
 * caller error, malformed = tarball structure error, integrity = content does
 * not match the reviewed version. */
export const SKILL_REPO_ERROR_CODES = Object.freeze([
  "invalid_payload",
  "network",
  "timeout",
  "not_found",
  "too_large",
  "malformed",
  "integrity",
  "fs",
]);

export function skillPackErrorKey(code) {
  return SKILL_REPO_ERROR_CODES.includes(code)
    ? `toolkit.skillpack_error_${code}`
    : "toolkit.skillpack_error_generic";
}

/* Installed skill packs live in the tool-modal catalog as source:"skillpack" /
 * skillpack.* toolkitIds — distinct from getInstalledMcpIds() (mcp.* only). A
 * card is "Installed" iff its curated id is in this set. */
export async function getInstalledSkillPackIds() {
  try {
    const payload = await api.unchain.listToolModalCatalog();
    const list = Array.isArray(payload?.toolkits) ? payload.toolkits : [];
    return new Set(
      list
        .filter(
          (tk) =>
            tk &&
            (tk.source === "skillpack" ||
              String(tk.toolkitId || "").startsWith("skillpack.")),
        )
        .map((tk) => tk.toolkitId)
        .filter(Boolean),
    );
  } catch {
    return new Set();
  }
}

/* Delete the temp dir S6a leaves after a successful download. Uses the existing
 * runtime delete primitive (deleteRuntimeEntry: path-guarded recursive rm).
 * The renderer has no `path`, so split the absolute dir into parent + basename
 * by the last separator; guard on the pupu-skillpack- prefix so a surprising
 * value can never rm an unrelated directory. Best-effort: main also sweeps
 * leftover pupu-skillpack-* dirs on startup. */
export async function removeSkillRepoTemp(dir) {
  const full = typeof dir === "string" ? dir.trim() : "";
  if (!full) return;
  const sep = Math.max(full.lastIndexOf("/"), full.lastIndexOf("\\"));
  if (sep <= 0) return;
  const parent = full.slice(0, sep);
  const name = full.slice(sep + 1);
  if (!name.startsWith("pupu-skillpack-")) return;
  try {
    await runtimeBridge.deleteRuntimeEntry(parent, name);
  } catch {
    /* best-effort cleanup */
  }
}

/* One-click install of a curated store skill pack (S6b golden path):
 *   downloadSkillRepo({repo, sha, manifest})  — S6a: pinned, per-file hash
 *     checked, parse-only, never partial. On {ok:true, dir} run the S3 chain on
 *     that temp dir (scanSkillDir -> buildSkillPackFromScan -> installSkillPack),
 *     overriding the built pack's id/name with the CURATED id/title (the temp
 *     dir name is a uuid, so buildSkillPackFromScan would otherwise mint
 *     skillpack.pupu-skillpack-<uuid>) -> emit a catalog refresh so
 *     plugin_skill_sync registers the /commands -> ALWAYS delete the temp dir.
 *
 * Returns { ok:true, toolkitId } | { ok:false, code }, where code feeds
 * skillPackErrorKey for the i18n failure string. Never half-installs: S6a makes
 * the download half atomic; a scan/install failure here leaves the backend
 * store untouched (installSkillPack is the only writer) and the card stays in
 * its GET state, retriable. */
export async function installStoreSkillPack(pack) {
  const source = (pack && pack.source) || {};
  let download;
  try {
    download = await api.unchain.downloadSkillRepo({
      repo: source.repo,
      sha: source.sha,
      manifest: pack && pack.manifest,
    });
  } catch (error) {
    const code = error && error.code;
    return {
      ok: false,
      code: SKILL_REPO_ERROR_CODES.includes(code) ? code : "network",
    };
  }
  if (!download || download.ok === false) {
    const code = download && download.error;
    return {
      ok: false,
      code: SKILL_REPO_ERROR_CODES.includes(code) ? code : "network",
    };
  }

  const dir = download.dir;
  try {
    const scan = await api.unchain.scanSkillDir(dir);
    if (!scan || scan.ok === false) {
      return { ok: false, code: "malformed" };
    }
    const built = buildSkillPackFromScan({
      dirName: scan.dirName,
      files: scan.files,
    });
    if (!Array.isArray(built.skills) || built.skills.length === 0) {
      return { ok: false, code: "malformed" };
    }
    const descriptor = {
      ...built,
      toolkitId: pack.id,
      toolkitName: pack.title,
    };
    await api.unchain.installSkillPack(descriptor);
    emitToolkitCatalogRefresh({ source: "skill_pack_store_install" });
    return { ok: true, toolkitId: pack.id };
  } catch (error) {
    return { ok: false, code: "generic" };
  } finally {
    await removeSkillRepoTemp(dir);
  }
}

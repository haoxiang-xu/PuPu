const { fileURLToPath } = require("url");

/* Opening a local file that a chat or Teams message links to (#484).
 *
 * The link comes from model output, so it is untrusted: a prompt-injected
 * agent can write a script and then link to it. The one rule that keeps a
 * click from running code is this allowlist of document and media types,
 * checked on the real file after symlinks are resolved. Those open in the
 * user's default app (HTML in the browser, PDF in Preview). Every other
 * type, including executables, scripts, app bundles, shortcuts and files
 * without an extension, is only revealed in Finder / Explorer, never opened.
 * A denylist would miss something (.command, .terminal, .webloc, .lnk, .hta,
 * .desktop...), so there is none. Code files are not on the list either:
 * Windows runs .js and .vbs, and macOS can run .py and .sh, on open. */
const OPENABLE_EXTENSIONS = Object.freeze(
  new Set([
    // Documents and text
    "pdf", "txt", "md", "markdown", "rtf", "log", "csv", "tsv",
    "json", "jsonl", "xml", "yaml", "yml", "toml",
    "html", "htm",
    // Office and iWork, without the macro-enabled variants (docm, xlsm...)
    "docx", "xlsx", "pptx", "odt", "ods", "odp", "pages", "numbers", "key",
    "epub",
    // Images
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic",
    "heif", "avif", "svg", "ico",
    // Audio and video
    "mp3", "wav", "m4a", "aac", "flac", "ogg", "opus",
    "mp4", "m4v", "mov", "webm", "mkv", "avi",
  ]),
);

const MAX_PATH_LENGTH = 4096;
/* `src/app.js:42`, `notes.md#L10`: agents point at a line. Only stripped when
 * the path as written does not exist. */
const LINE_SUFFIX = /(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/;

const extensionOf = (path, filePath) =>
  path.extname(filePath).replace(/^\./, "").toLowerCase();

const createLocalFileOpener = ({ app, shell, fs, path }) => {
  const toCandidatePaths = (raw) => {
    if (/^file:/i.test(raw)) {
      let url;
      try {
        url = new URL(raw);
      } catch {
        return [];
      }
      // A host means a network share (file://server/share): opening it can
      // hand the user's credentials to that server. Local files only.
      if (url.hostname && url.hostname.toLowerCase() !== "localhost") {
        return [];
      }
      url.hostname = "";
      try {
        return [fileURLToPath(url)];
      } catch {
        return [];
      }
    }
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      decoded = raw;
    }
    return [...new Set([raw, decoded])];
  };

  const expandHome = (candidate) => {
    if (candidate === "~") return app.getPath("home");
    if (candidate.startsWith("~/") || candidate.startsWith("~\\")) {
      return path.join(app.getPath("home"), candidate.slice(2));
    }
    return candidate;
  };

  /* Windows UNC paths (\\server\share, //server/share) are network shares. */
  const isNetworkPath = (candidate) => /^(?:\\\\|\/\/)/.test(candidate);

  const resolveExisting = (rawPath) => {
    for (const candidate of toCandidatePaths(rawPath)) {
      const expanded = expandHome(candidate);
      if (!expanded || isNetworkPath(expanded) || !path.isAbsolute(expanded)) {
        continue;
      }
      const tries = [expanded];
      const withoutLine = expanded.replace(LINE_SUFFIX, "");
      if (withoutLine && withoutLine !== expanded) tries.push(withoutLine);
      for (const attempt of tries) {
        try {
          // realpath resolves symlinks, so the type checked below is the
          // type of the file that actually opens. It also rejects NUL bytes.
          const realPath = fs.realpathSync(path.resolve(attempt));
          return { realPath, stats: fs.statSync(realPath) };
        } catch {
          // try the next form
        }
      }
    }
    return null;
  };

  const reveal = (realPath) => {
    shell.showItemInFolder(realPath);
    return { ok: true, action: "revealed", error: "" };
  };

  const openLocalFile = async (payload = {}) => {
    const rawPath =
      payload && typeof payload.path === "string" ? payload.path.trim() : "";
    if (!rawPath || rawPath.length > MAX_PATH_LENGTH) {
      return { ok: false, action: "", error: "invalid_path" };
    }

    const resolved = resolveExisting(rawPath);
    if (!resolved) {
      return { ok: false, action: "", error: "not_found" };
    }
    const { realPath, stats } = resolved;

    if (stats.isDirectory()) {
      // On macOS a folder with an extension can be a bundle that launches
      // (Foo.app, Bar.pkg, Baz.workflow). Plain folders open in the file
      // manager; anything with an extension is only revealed.
      if (extensionOf(path, realPath)) return reveal(realPath);
    } else if (!stats.isFile()) {
      return { ok: false, action: "", error: "not_a_file" };
    } else if (!OPENABLE_EXTENSIONS.has(extensionOf(path, realPath))) {
      return reveal(realPath);
    }

    const failure = await shell.openPath(realPath);
    if (failure) {
      return { ok: false, action: "", error: "open_failed" };
    }
    return { ok: true, action: "opened", error: "" };
  };

  /* "Show in Finder" from a file link's menu: the same resolution as
   * openLocalFile, then only reveal. Revealing runs nothing, so it needs no
   * allowlist; network locations are still refused. */
  const showLocalFileInFolder = async (payload = {}) => {
    const rawPath =
      payload && typeof payload.path === "string" ? payload.path.trim() : "";
    if (!rawPath || rawPath.length > MAX_PATH_LENGTH) {
      return { ok: false, action: "", error: "invalid_path" };
    }
    const resolved = resolveExisting(rawPath);
    if (!resolved) {
      return { ok: false, action: "", error: "not_found" };
    }
    return reveal(resolved.realPath);
  };

  return { openLocalFile, showLocalFileInFolder };
};

module.exports = {
  OPENABLE_EXTENSIONS,
  createLocalFileOpener,
};

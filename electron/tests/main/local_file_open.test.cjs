const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const {
  OPENABLE_EXTENSIONS,
  createLocalFileOpener,
} = require("../../main/services/runtime/local_file_open");

/* BC: renderer -> main `unchain:open-local-file`. Request { path }, reply a
 * CLOSED { ok, action, error }. Real files on disk, so realpath, symlinks
 * and stat are the production ones; only the shell is faked. */
const RESULT_KEYS = ["action", "error", "ok"];

describe("open local file from a message link", () => {
  let root;
  let shell;
  let openLocalFile;
  let showLocalFileInFolder;

  const file = (relative, content = "x") => {
    const full = path.join(root, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    return full;
  };

  const expectClosed = (result) => {
    expect(Object.keys(result).sort()).toEqual(RESULT_KEYS);
    return result;
  };

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pupu-open-")));
    shell = {
      openPath: jest.fn(async () => ""),
      showItemInFolder: jest.fn(),
    };
    ({ openLocalFile, showLocalFileInFolder } = createLocalFileOpener({
      app: { getPath: jest.fn(() => root) },
      shell,
      fs,
      path,
    }));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test.each(["report.pdf", "page.html", "notes.MD", "photo.JPG", "clip.mov", "deck.pptx"])(
    "opens %s in the default app",
    async (name) => {
      const full = file(name);
      const result = expectClosed(await openLocalFile({ path: full }));
      expect(result).toEqual({ ok: true, action: "opened", error: "" });
      expect(shell.openPath).toHaveBeenCalledWith(full);
      expect(shell.showItemInFolder).not.toHaveBeenCalled();
    },
  );

  test.each([
    "run.command", "setup.sh", "tool.py", "app.js", "evil.exe", "evil.bat",
    "evil.hta", "shortcut.lnk", "site.webloc", "launch.terminal", "macro.docm",
    "Makefile",
  ])("only reveals %s, never opens it", async (name) => {
    const full = file(name);
    const result = expectClosed(await openLocalFile({ path: full }));
    expect(result).toEqual({ ok: true, action: "revealed", error: "" });
    expect(shell.showItemInFolder).toHaveBeenCalledWith(full);
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  test("checks the real file behind a symlink, not the link's name", async () => {
    const target = file("payload.command");
    const link = path.join(root, "report.pdf");
    fs.symlinkSync(target, link);
    const result = expectClosed(await openLocalFile({ path: link }));
    expect(result.action).toBe("revealed");
    expect(shell.showItemInFolder).toHaveBeenCalledWith(target);
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  test("opens a plain folder, only reveals a folder with an extension", async () => {
    const folder = path.join(root, "output");
    fs.mkdirSync(folder);
    const bundle = path.join(root, "Tool.app");
    fs.mkdirSync(bundle);

    expect(await openLocalFile({ path: folder })).toEqual({ ok: true, action: "opened", error: "" });
    expect(shell.openPath).toHaveBeenCalledWith(folder);
    expect(await openLocalFile({ path: bundle })).toEqual({ ok: true, action: "revealed", error: "" });
    expect(shell.showItemInFolder).toHaveBeenCalledWith(bundle);
    expect(shell.openPath).toHaveBeenCalledTimes(1);
  });

  test("accepts file URLs, percent-encoded paths, ~ and a line suffix", async () => {
    const spaced = file("My Docs/Final Report.pdf");
    const notes = file("notes.md");

    expect((await openLocalFile({ path: pathToFileURL(spaced).href })).action).toBe("opened");
    expect((await openLocalFile({ path: spaced.replace(/ /g, "%20") })).action).toBe("opened");
    expect((await openLocalFile({ path: "~/notes.md" })).action).toBe("opened");
    expect((await openLocalFile({ path: `${notes}:12` })).action).toBe("opened");
    expect((await openLocalFile({ path: `${notes}#L3-L9` })).action).toBe("opened");
    expect(shell.openPath.mock.calls.map(([p]) => p)).toEqual([spaced, spaced, notes, notes, notes]);
  });

  test.each([
    ["missing file", () => path.join(root, "missing.pdf"), "not_found"],
    ["relative path", () => "report.pdf", "not_found"],
    ["network share URL", () => "file://server/share/report.pdf", "not_found"],
    ["UNC path", () => "//server/share/report.pdf", "not_found"],
    ["NUL byte", () => `${path.join(root, "report.pdf")}\u0000.command`, "not_found"],
    ["empty", () => "  ", "invalid_path"],
    ["not a string", () => 42, "invalid_path"],
    ["too long", () => `/${"a".repeat(5000)}.pdf`, "invalid_path"],
  ])("refuses a %s", async (_label, makePath, error) => {
    file("report.pdf");
    const result = expectClosed(await openLocalFile({ path: makePath() }));
    expect(result).toEqual({ ok: false, action: "", error });
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });

  test("reports the shell's failure without its message", async () => {
    const full = file("report.pdf");
    shell.openPath.mockResolvedValueOnce("No application knows how to open this");
    expect(expectClosed(await openLocalFile({ path: full }))).toEqual({
      ok: false,
      action: "",
      error: "open_failed",
    });
  });

  test("show in Finder reveals any type and never opens it", async () => {
    const pdf = file("report.pdf");
    const script = file("run.command");
    const folder = path.join(root, "output");
    fs.mkdirSync(folder);
    for (const target of [pdf, script, folder, pathToFileURL(pdf).href, "~/report.pdf"]) {
      expect(expectClosed(await showLocalFileInFolder({ path: target }))).toEqual({
        ok: true,
        action: "revealed",
        error: "",
      });
    }
    expect(shell.showItemInFolder.mock.calls.map(([p]) => p)).toEqual([pdf, script, folder, pdf, pdf]);
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  test.each([
    ["missing file", path.join(os.tmpdir(), "pupu-missing-9f3.pdf"), "not_found"],
    ["network share URL", "file://server/share/report.pdf", "not_found"],
    ["relative path", "report.pdf", "not_found"],
    ["empty", " ", "invalid_path"],
  ])("show in Finder refuses a %s", async (_label, target, error) => {
    expect(expectClosed(await showLocalFileInFolder({ path: target }))).toEqual({ ok: false, action: "", error });
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });

  test("the allowlist holds no executable or script type", () => {
    for (const ext of ["app", "command", "sh", "py", "js", "exe", "bat", "cmd", "ps1",
      "vbs", "hta", "lnk", "url", "msi", "pkg", "dmg", "jar", "desktop", "terminal",
      "webloc", "docm", "xlsm", "scpt", "workflow"]) {
      expect(OPENABLE_EXTENSIONS.has(ext)).toBe(false);
    }
  });
});

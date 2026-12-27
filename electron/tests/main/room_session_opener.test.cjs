// #655 / #484: the owner continues a Codex agent's "session" card in the
// Codex app. BC-OPEN-01: PuPu main (session_opener) -> macOS LaunchServices
// -> the Codex desktop app's own codex://threads/<id> route. The URL carries
// only the thread UUID; nothing the card says reaches argv. The result set
// the renderer maps is closed: opened | opened_app | running | unsupported |
// no_app | no_binary | cwd_missing | failed.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createSessionOpener } = require("../../main/services/room/session_opener");

const THREAD = "01a16ad6-9def-7a23-bd6f-0f7ba3fcbd5e";
const RESULTS = ["opened", "opened_app", "running", "unsupported", "no_app", "no_binary", "cwd_missing", "failed"];

describe("#655 reopening a Codex agent's session card", () => {
  let dir;
  let app;
  let cliBinary;
  let calls;
  let openError;
  let codexBinary;
  let make;

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pupu-session-opener-")));
    app = path.join(dir, "Applications", "ChatGPT.app");
    // The real layout: bin/codex is a link to the binary inside CodexCLI.app.
    cliBinary = path.join(app, "Contents", "Resources", "codex-cli", "CodexCLI.app", "Contents", "MacOS", "codex");
    fs.mkdirSync(path.dirname(cliBinary), { recursive: true });
    fs.writeFileSync(cliBinary, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    const bin = path.join(app, "Contents", "Resources", "codex-cli", "bin");
    fs.mkdirSync(bin, { recursive: true });
    fs.symlinkSync(cliBinary, path.join(bin, "codex"));
    codexBinary = path.join(bin, "codex");
    calls = [];
    openError = null;
    const execFile = (file, args, options, callback) => {
      calls.push({ file, args, options });
      setTimeout(() => callback(openError, "", ""), 1);
      return {};
    };
    make = (overrides = {}) =>
      createSessionOpener({
        dir: path.join(dir, "reopen"),
        findClaude: () => null,
        findCodex: () => codexBinary,
        referenceClientPath: () => "/x/pupu-room.cjs",
        execFile,
        platform: "darwin",
        now: () => 1,
        ...overrides,
      });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const recipe = (over = {}) => ({ kind: "codex", session_id: THREAD, cwd: dir, ...over });
  const card = { room_id: "room_1", room_name: "Review", seq: 7, text: "Push it; $(rm -rf ~) `x`" };

  test("opens that thread in the Codex app that holds it: exact argv, foreground, nothing from the card", async () => {
    const run = await make().open(recipe(), card);
    expect(run).toEqual({ result: "opened_app", at: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0].file).toBe("/usr/bin/open");
    expect(calls[0].args).toEqual(["-a", app, `codex://threads/${THREAD}`]);
    expect(JSON.stringify(calls[0])).not.toContain("rm -rf");
    // No Terminal script and no prompt file are written for Codex.
    expect(fs.existsSync(path.join(dir, "reopen"))).toBe(false);
  });

  test("a Codex.app install works the same way", async () => {
    const other = path.join(dir, "Applications", "Codex.app");
    const bin = path.join(other, "Contents", "Resources", "codex-cli", "bin", "codex");
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(bin, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    codexBinary = bin;
    expect((await make().open(recipe(), card)).result).toBe("opened_app");
    expect(calls[0].args).toEqual(["-a", other, `codex://threads/${THREAD}`]);
  });

  test("negatives: no app, a CLI-only Codex, another OS, a bad thread id, a failed open", async () => {
    codexBinary = null;
    expect((await make().open(recipe(), card)).result).toBe("no_app");
    // A standalone CLI is not an app that can show the conversation.
    const standalone = path.join(dir, "home", ".local", "bin", "codex");
    fs.mkdirSync(path.dirname(standalone), { recursive: true });
    fs.writeFileSync(standalone, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    codexBinary = standalone;
    expect((await make().open(recipe(), card)).result).toBe("no_app");
    // A path that only looks like an app bundle, with no binary in it.
    codexBinary = path.join(dir, "Fake", "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin", "codex");
    expect((await make().open(recipe(), card)).result).toBe("no_app");
    codexBinary = path.join(app, "Contents", "Resources", "codex-cli", "bin", "codex");
    expect((await make({ platform: "linux" }).open(recipe(), card)).result).toBe("unsupported");
    expect((await make({ platform: "win32" }).open(recipe(), card)).result).toBe("unsupported");
    for (const id of ["", "x", `${THREAD}/../x`, `${THREAD}?a=1`, THREAD.toUpperCase().replace(/-/g, "")]) {
      expect((await make().open(recipe({ session_id: id }), card)).result).toBe("unsupported");
    }
    expect(calls).toEqual([]);
    openError = new Error("open failed");
    expect((await make().open(recipe(), card)).result).toBe("failed");
    expect(calls).toHaveLength(1);
  });

  test("a throwing finder or open never rejects", async () => {
    expect((await make({ findCodex: () => { throw new Error("boom"); } }).open(recipe(), card)).result).toBe("no_app");
    const throwing = make({ execFile: () => { throw new Error("spawn"); } });
    expect((await throwing.open(recipe(), card)).result).toBe("failed");
  });

  test("an opener without findCodex (older wiring) says no_app, never guesses a path", async () => {
    const opener = createSessionOpener({
      dir: path.join(dir, "reopen"),
      findClaude: () => null,
      referenceClientPath: () => "/x/pupu-room.cjs",
      execFile: () => { throw new Error("must not run"); },
      platform: "darwin",
    });
    expect((await opener.open(recipe(), card)).result).toBe("no_app");
  });

  test("every result is in the closed set the renderer maps", async () => {
    const seen = new Set();
    seen.add((await make().open(recipe(), card)).result);
    seen.add((await make({ findCodex: () => null }).open(recipe(), card)).result);
    seen.add((await make({ platform: "linux" }).open(recipe(), card)).result);
    seen.add((await make().open({ kind: "goose", session_id: THREAD, cwd: dir }, card)).result);
    for (const result of seen) expect(RESULTS).toContain(result);
  });
});

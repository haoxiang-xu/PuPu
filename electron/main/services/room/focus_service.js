// PuPu runs an agent's focus script (#644, BC-02).
//
// An agent registers, through the Bridge, a small script that brings its
// own window, tab or pane forward (PUT /agent/focus). The owner presses
// "jump" on that agent's waiting card; PuPu runs the script only when the
// owner has approved exactly this content (its SHA-256), which the room
// service checks before calling run(). Nothing a room message says reaches
// the script: it gets no arguments and no stdin, a fixed minimal
// environment, the home folder as its folder, and a time limit.
//
// The script's exit status is its answer:
//   0 -> "focused"    the agent's own window, tab or pane is in front
//   3 -> "app"        only the app could be brought forward
//   4 -> "not_found"  the window it knew is gone (the agent should register again)
//   anything else, a signal or a time-out -> "failed"

"use strict";

const nodeFs = require("fs");
const nodePath = require("path");
const nodeOs = require("os");
const childProcess = require("child_process");

const RUN_TIMEOUT_MS = 8 * 1000;
const OUTPUT_CHARS = 200;
const RESULT_BY_EXIT = Object.freeze({ 0: "focused", 3: "app", 4: "not_found" });
// The child sees only these, so no Bridge credential, profile path or
// Electron variable can reach a script.
const KEPT_ENV = ["HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "SHELL"];

const createFocusService = ({
  dir,
  fs = nodeFs,
  path = nodePath,
  execFile = childProcess.execFile,
  env = process.env,
  homedir = nodeOs.homedir,
} = {}) => {
  if (!dir) throw new Error("createFocusService: dir is required");
  const running = new Set();

  const childEnv = () => {
    const out = {};
    for (const key of KEPT_ENV) if (typeof env[key] === "string") out[key] = env[key];
    // An app opened from the Dock has a short PATH; the reference scripts
    // need osascript, open, tmux, wezterm or kitten.
    out.PATH = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(path.delimiter);
    return out;
  };

  /* The script as one private file named by its hash: what runs is what
     the owner read, byte for byte. */
  const writeScript = (agentId, script, sha256) => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${agentId}-${sha256.slice(0, 16)}`);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, script, { mode: 0o700 });
    fs.renameSync(tmp, file);
    return file;
  };

  const firstLine = (value) =>
    String(value || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean)
      ?.slice(0, OUTPUT_CHARS) || null;

  /* Runs { script, sha256 } for agentId; resolves { result, exit_code,
     output, at }. Never rejects. One run per agent at a time. */
  const run = (agentId, { script, sha256 }) =>
    new Promise((resolve) => {
      const at = Date.now();
      if (running.has(agentId)) {
        resolve({ result: "busy", exit_code: null, output: null, at });
        return;
      }
      let file;
      try {
        file = writeScript(agentId, script, sha256);
      } catch (error) {
        resolve({ result: "failed", exit_code: null, output: firstLine(error?.message), at });
        return;
      }
      running.add(agentId);
      let child;
      try {
        child = execFile(
          file,
          [],
          { cwd: homedir(), env: childEnv(), timeout: RUN_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 },
          (error, stdout, stderr) => {
            running.delete(agentId);
            const code = error ? (typeof error.code === "number" ? error.code : null) : 0;
            const result = code !== null && RESULT_BY_EXIT[code] ? RESULT_BY_EXIT[code] : "failed";
            resolve({
              result,
              exit_code: code,
              output: firstLine(stdout) || firstLine(stderr) || (code === null ? firstLine(error?.message) : null),
              at,
            });
          },
        );
      } catch (error) {
        running.delete(agentId);
        resolve({ result: "failed", exit_code: null, output: firstLine(error?.message), at });
        return;
      }
      if (child && child.stdin) child.stdin.end();
    });

  return { run };
};

module.exports = { createFocusService, RESULT_BY_EXIT, RUN_TIMEOUT_MS };

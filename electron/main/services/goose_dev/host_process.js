// Goose dev mode (PuPu#522 S4) — the OpenBox Host process Main owns.
//
// Main starts exactly one `openbox-host --dev-goose <config>` when the dev
// switch is on and the first dev request arrives. The Host binary must match
// the SHA-256 named in the dev config. Main reads the Host's single bootstrap
// line (openbox.goose_dev.bootstrap.v1), keeps the dev-API token in Main only
// (it never crosses IPC), and stops the Host on app quit: SIGTERM (orderly
// stop: Goose turn cancelled, gateway token revoked, Goose and workers
// stopped), then SIGKILL of its process group if it does not exit.
//
// Each successful start is one Host instance (a counter Main keeps). When a
// running Host exits, whether it crashed or was stopped, the `onExit`
// listeners hear it once, with the instance number and the Host's last
// stderr line, so Main can mark the runs that Host held.

const childProcess = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { checkBootstrap } = require("./validate");
const { hostConfigFor } = require("./config");
const { checkPrivateFile, ensurePrivateDir, openPrivateLog, readPrivateTail, writePrivateFile } = require("./private_files");
const { logLabel } = require("./redact");

const BOOT_TIMEOUT_MS = 60000;
const STOP_GRACE_MS = 20000;


const refusal = (code, message) => Object.assign(new Error(message), { code });

/* The Host's own reason when it stops during start (it prints `Error: ...` to
 * stderr, e.g. a startup refusal naming a file and the manual step to take).
 * Only the last line is used, whole: it can name absolute paths, and a cut
 * here could split one so that redaction no longer recognises it. Main
 * redacts it first and only then limits its length. */
const lastStartError = (logFile, readFile) => {
  try {
    const lines = String(readFile(logFile, "utf8")).trim().split("\n").filter(Boolean);
    return lines.length ? lines[lines.length - 1] : "";
  } catch {
    return "";
  }
};

/**
 * @param {object} deps injectable for tests: spawn, readFile, writeFile, mkdir, now
 */
const createHostProcess = (config, deps = {}) => {
  const spawn = deps.spawn || childProcess.spawn;
  const readFile = deps.readFile || fs.readFileSync;
  // The profile root, host-config.json (it carries the provider key) and the
  // log are made private every time, not only when created.
  const writeFile = deps.writeFile || ((file, data) => writePrivateFile(file, data));
  // The Host binary is verified and launched as one artifact: the bytes read
  // once and hashed are written into the private profile (0700, this user's,
  // on a secure path) and that copy is what is started, never the original
  // path, which could be replaced between the check and the launch.
  const writeHostBinary = deps.writeHostBinary || ((file, bytes) => writePrivateFile(file, bytes, fs, 0o700));
  const homeDir = deps.homeDir === undefined ? require("os").homedir() : deps.homeDir;
  // Right before the Host is given the config path: still the file written.
  const checkHandoff = deps.checkHandoff || ((file, identity) => checkPrivateFile(file, identity));
  // The log tail is read the same guarded way (never through a link or a FIFO).
  const readLog = deps.readLog || ((file) => {
    const read = readPrivateTail(file);
    if (read.problem) throw new Error(read.problem);
    return read.text;
  });
  const mkdir = deps.mkdir || ((dir) => ensurePrivateDir(dir));
  const openLog = deps.openLog || ((file) => openPrivateLog(file));
  let state = { phase: "stopped", child: null, boot: null, starting: null };
  let instance = 0;
  const exitListeners = new Set();
  const onExit = (listener) => {
    exitListeners.add(listener);
    return () => exitListeners.delete(listener);
  };

  const start = () => {
    if (state.phase === "running") return Promise.resolve(state.boot);
    if (state.starting) return state.starting;
    state.starting = new Promise((resolve, reject) => {
      if ((deps.platform || process.platform) === "win32") {
        reject(refusal("goose_dev_unsupported_platform", "Goose dev mode needs the OpenBox Host's Unix dev entry"));
        return;
      }
      let bytes;
      try {
        bytes = Buffer.from(readFile(config.host_binary));
      } catch {
        reject(refusal("goose_dev_host_unavailable", "OpenBox Host binary is not readable"));
        return;
      }
      if (crypto.createHash("sha256").update(bytes).digest("hex") !== config.host_binary_sha256) {
        reject(refusal("goose_dev_host_digest_mismatch", "OpenBox Host binary does not match the dev config digest"));
        return;
      }
      const root = config.profile_root;
      const cfgPath = path.join(root, "host-config.json");
      const logFile = path.join(root, "host.stderr.log");
      const hostBinary = path.join(root, "bin", "openbox-host");
      let log;
      try {
        mkdir(root);
        mkdir(path.dirname(hostBinary));
        const binaryWritten = writeHostBinary(hostBinary, bytes);
        const written = writeFile(cfgPath, JSON.stringify(hostConfigFor(config), null, 2), { mode: 0o600 });
        log = openLog(logFile);
        checkHandoff(cfgPath, written);
        checkHandoff(hostBinary, binaryWritten);
      } catch (error) {
        if (log !== undefined) {
          try { (deps.closeLog || fs.closeSync)(log); } catch { /* already closed */ }
        }
        reject(error && error.code === "goose_dev_profile_unsafe" ? error
          : refusal("goose_dev_profile_unsafe", "The Goose dev profile could not be prepared privately"));
        return;
      }
      // Minimal environment: the Host sets up Goose's and the workers' own.
      const child = spawn(hostBinary, ["--dev-goose", cfgPath], {
        stdio: ["ignore", "pipe", log],
        detached: true, // own process group, so the whole tree can be stopped
        env: { PATH: "/usr/bin:/bin", HOME: path.join(root, "host-home") },
      });
      state.child = child;
      let buffered = "";
      let settled = false;
      let runningInstance = 0; // set once this child's bootstrap was accepted
      const done = (error, boot) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          state = { phase: "stopped", child: null, boot: null, starting: null };
          try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
          reject(error);
        } else {
          instance += 1;
          runningInstance = instance;
          state = { phase: "running", child, boot, starting: null };
          resolve(boot);
        }
      };
      const timer = setTimeout(() => done(refusal("goose_dev_host_unavailable", "OpenBox Host did not start in time")), deps.bootTimeoutMs || BOOT_TIMEOUT_MS);
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        if (settled) return;
        buffered += chunk;
        const nl = buffered.indexOf("\n");
        if (nl < 0) {
          if (buffered.length > 1 << 20) done(refusal("goose_dev_protocol_error", "OpenBox Host bootstrap line too long"));
          return;
        }
        try {
          done(null, checkBootstrap(JSON.parse(buffered.slice(0, nl))));
        } catch (error) {
          done(error.code ? error : refusal("goose_dev_protocol_error", "OpenBox Host bootstrap line is not JSON"));
        }
      });
      child.on("error", () => done(refusal("goose_dev_host_unavailable", "OpenBox Host could not be started")));
      child.on("exit", (code, signal) => {
        const reason = lastStartError(logFile, readLog);
        done(refusal("goose_dev_host_unavailable",
          reason ? `OpenBox Host stopped during start: ${reason} (log: ${logLabel(logFile, homeDir)})` : `OpenBox Host exited during start (log: ${logLabel(logFile, homeDir)})`));
        const stopping = state.child === child && state.phase === "stopping";
        if (state.child === child) state = { phase: "stopped", child: null, boot: null, starting: null };
        if (runningInstance) {
          const info = { instance: runningInstance, code, signal, stopping, reason, log: logFile };
          for (const listener of exitListeners) {
            try { listener(info); } catch { /* a listener must not break the others */ }
          }
        }
      });
    });
    return state.starting;
  };

  /** Orderly stop; resolves once the Host exited (or was killed). */
  const stop = () => {
    const child = state.child;
    if (!child) return Promise.resolve("not_running");
    state = { phase: "stopping", child, boot: null, starting: null };
    return new Promise((resolve) => {
      let finished = false;
      const finish = (how) => {
        if (finished) return;
        finished = true;
        clearTimeout(killer);
        state = { phase: "stopped", child: null, boot: null, starting: null };
        resolve(how);
      };
      const killer = setTimeout(() => {
        try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ }
        finish("killed");
      }, deps.stopGraceMs || STOP_GRACE_MS);
      child.once("exit", () => finish("exited"));
      try { child.kill("SIGTERM"); } catch { finish("exited"); }
    });
  };

  /**
   * App quit (will-quit cannot await): send SIGTERM now. The Host performs its
   * own orderly stop (cancel Goose's turn, revoke the gateway token, stop Goose
   * and the workers) after PuPu has exited.
   */
  const signalStop = () => {
    const child = state.child;
    if (!child) return "not_running";
    try { child.kill("SIGTERM"); } catch { /* already gone */ }
    return "signalled";
  };

  return {
    start,
    stop,
    signalStop,
    endpoint: () => (state.phase === "running" ? state.boot.endpoint : null),
    token: () => (state.phase === "running" ? state.boot.token : null),
    phase: () => state.phase,
    /** The running instance's number (1, 2, ...), or 0 when no Host is running. */
    instance: () => (state.phase === "running" ? instance : 0),
    boot: () => (state.phase === "running" ? state.boot : null),
    onExit,
  };
};

module.exports = { createHostProcess };

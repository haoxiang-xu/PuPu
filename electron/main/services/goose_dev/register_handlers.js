const { CHANNELS } = require("../../../shared/channels");
const { limit } = require("./redact");

// PuPu#522 S4 — Goose dev mode IPC. Invoke/handle only. Every reply is an
// envelope, so the renderer gets a stable code (Electron drops custom error
// fields across invoke): {ok:true, value} or {ok:false, code, message[, run_id]}.
// Payloads are never logged; only the operation and the code are.
const GOOSE_DEV_INVOKE_CHANNELS = Object.freeze([
  CHANNELS.GOOSE_DEV.STATUS,
  CHANNELS.GOOSE_DEV.START_BUILDER_RUN,
  CHANNELS.GOOSE_DEV.POLL,
  CHANNELS.GOOSE_DEV.RESPOND,
  CHANNELS.GOOSE_DEV.CANCEL,
  CHANNELS.GOOSE_DEV.BUILDER_TOOLKIT_CATALOG,
]);

const invalidSender = () => Object.assign(new Error("Goose dev requests come only from PuPu's main window"), {
  code: "goose_dev_invalid_sender",
});

const envelope = async (operation, fn, redact = (v) => v) => {
  try {
    return { ok: true, value: redact(await fn()) };
  } catch (error) {
    const code = error && typeof error.code === "string" && /^[a-z0-9_]{1,80}$/.test(error.code) ? error.code : "goose_dev_failed";
    if (code !== "goose_dev_disabled") console.warn(`[goose-dev] ${operation} failed:`, code);
    return {
      ok: false,
      code,
      // Redacted whole first (a cut could split a path), then limited.
      message: error && typeof error.message === "string" ? limit(redact(error.message)) : "Goose dev request failed",
      // A start whose outcome is unknown names the run to read (Main owns it).
      ...(error && typeof error.run_id === "string" && /^run-[a-f0-9]{24}$/.test(error.run_id) ? { run_id: error.run_id } : {}),
    };
  }
};

/**
 * isTrustedSender(event): true only for PuPu's main window and its main
 * frame (the same rule as the openbox-offline channels). Every handler
 * checks it before the service is touched; without it nothing is served.
 */
const registerGooseDevHandlers = ({ ipcMain, gooseDevService, readRuntimeToolCatalog, isTrustedSender }) => {
  if (!ipcMain || !gooseDevService || typeof isTrustedSender !== "function") {
    throw new Error("registerGooseDevHandlers: missing dependencies");
  }
  const redact = typeof gooseDevService.redact === "function" ? gooseDevService.redact : (v) => v;
  const handle = (channel, operation, fn) =>
    ipcMain.handle(channel, (event, command) =>
      envelope(operation, () => {
        if (!isTrustedSender(event)) throw invalidSender();
        return fn(command);
      }, redact));
  handle(CHANNELS.GOOSE_DEV.STATUS, "status", () => gooseDevService.status());
  handle(CHANNELS.GOOSE_DEV.START_BUILDER_RUN, "start", (command) => gooseDevService.startBuilderRun(command));
  handle(CHANNELS.GOOSE_DEV.POLL, "poll", (command) => gooseDevService.poll(command));
  handle(CHANNELS.GOOSE_DEV.RESPOND, "respond", (command) => gooseDevService.respond(command));
  handle(CHANNELS.GOOSE_DEV.CANCEL, "cancel", (command) => gooseDevService.cancel(command));
  // The Builder's tool library while dev mode is on: the runtime's tool
  // catalog (the one the Builder reads) with OpenBox's dev toolkit, the
  // reserved ID `openbox.dev` taken from nothing else. Refused
  // (goose_dev_disabled) while off, and the Builder then reads the runtime
  // catalog itself, unchanged.
  handle(CHANNELS.GOOSE_DEV.BUILDER_TOOLKIT_CATALOG, "builder_toolkit_catalog", async () => {
    gooseDevService.requireEnabled();
    return gooseDevService.builderToolkitCatalog(await readRuntimeToolCatalog());
  });
};

module.exports = { GOOSE_DEV_INVOKE_CHANNELS, registerGooseDevHandlers };

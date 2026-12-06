const { CHANNELS } = require("../../../shared/channels");

// PuPu#522 S4 — Goose dev mode IPC. Invoke/handle only. Every reply is an
// envelope, so the renderer gets a stable code (Electron drops custom error
// fields across invoke): {ok:true, value} or {ok:false, code, message}.
// Payloads are never logged; only the operation and the code are.
const GOOSE_DEV_INVOKE_CHANNELS = Object.freeze([
  CHANNELS.GOOSE_DEV.STATUS,
  CHANNELS.GOOSE_DEV.START_BUILDER_RUN,
  CHANNELS.GOOSE_DEV.POLL,
  CHANNELS.GOOSE_DEV.RESPOND,
  CHANNELS.GOOSE_DEV.CANCEL,
]);

const envelope = async (operation, fn) => {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    const code = error && typeof error.code === "string" && /^[a-z0-9_]{1,80}$/.test(error.code) ? error.code : "goose_dev_failed";
    if (code !== "goose_dev_disabled") console.warn(`[goose-dev] ${operation} failed:`, code);
    return { ok: false, code, message: error && typeof error.message === "string" ? error.message.slice(0, 300) : "Goose dev request failed" };
  }
};

const registerGooseDevHandlers = ({ ipcMain, gooseDevService }) => {
  if (!ipcMain || !gooseDevService) throw new Error("registerGooseDevHandlers: missing dependencies");
  ipcMain.handle(CHANNELS.GOOSE_DEV.STATUS, () => envelope("status", () => gooseDevService.status()));
  ipcMain.handle(CHANNELS.GOOSE_DEV.START_BUILDER_RUN, (_event, command) =>
    envelope("start", () => gooseDevService.startBuilderRun(command)));
  ipcMain.handle(CHANNELS.GOOSE_DEV.POLL, (_event, command) => envelope("poll", () => gooseDevService.poll(command)));
  ipcMain.handle(CHANNELS.GOOSE_DEV.RESPOND, (_event, command) =>
    envelope("respond", () => gooseDevService.respond(command)));
  ipcMain.handle(CHANNELS.GOOSE_DEV.CANCEL, (_event, command) => envelope("cancel", () => gooseDevService.cancel(command)));
};

module.exports = { GOOSE_DEV_INVOKE_CHANNELS, registerGooseDevHandlers };

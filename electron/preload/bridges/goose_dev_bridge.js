const { CHANNELS } = require("../../shared/channels");

/*
 * window.gooseDevAPI — PuPu#522 S4, Goose dev mode only.
 *
 * Five invoke methods, each passing one small command object to Main and
 * returning Main's envelope ({ok, value} | {ok:false, code, message}). Main
 * refuses everything while the dev switch is off. No Host endpoint, token or
 * path ever comes back through this bridge.
 */
const createGooseDevBridge = (ipcRenderer) => ({
  status: () => ipcRenderer.invoke(CHANNELS.GOOSE_DEV.STATUS),
  startBuilderRun: (command) => ipcRenderer.invoke(CHANNELS.GOOSE_DEV.START_BUILDER_RUN, command),
  poll: (command) => ipcRenderer.invoke(CHANNELS.GOOSE_DEV.POLL, command),
  respond: (command) => ipcRenderer.invoke(CHANNELS.GOOSE_DEV.RESPOND, command),
  cancel: (command) => ipcRenderer.invoke(CHANNELS.GOOSE_DEV.CANCEL, command),
  builderToolkitCatalog: () => ipcRenderer.invoke(CHANNELS.GOOSE_DEV.BUILDER_TOOLKIT_CATALOG),
});

module.exports = { createGooseDevBridge };

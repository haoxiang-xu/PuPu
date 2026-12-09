// Room service errors. `code` is the stable, machine-readable contract shared
// by the renderer IPC boundary (BC-001) and the Agent Bridge HTTP API
// (BC-002). `status` is only used by the HTTP layer.

class RoomError extends Error {
  constructor(code, message, status = 400) {
    super(message || code);
    this.name = "RoomError";
    this.code = code;
    this.status = status;
  }
}

const invalid = (code, message) => new RoomError(code, message, 400);
const unauthorized = (message = "Credential is missing, revoked or unknown") =>
  new RoomError("unauthorized", message, 401);
const forbidden = (code, message) => new RoomError(code, message, 403);
const notFound = (code, message) => new RoomError(code, message, 404);
const conflict = (code, message) => new RoomError(code, message, 409);
const gone = (code, message) => new RoomError(code, message, 410);

module.exports = {
  RoomError,
  invalid,
  unauthorized,
  forbidden,
  notFound,
  conflict,
  gone,
};

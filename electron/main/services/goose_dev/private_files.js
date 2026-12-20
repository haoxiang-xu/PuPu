// Goose dev mode (PuPu#522 S4) — files that hold or sit next to secrets.
//
// dev.json and host-config.json carry the provider key; the profile root
// holds them, the Host log and the engine bindings. A `mode` given to
// mkdir/open/write only applies when the path is created, so a directory
// or file that already exists with a wider mode would keep it. These
// helpers set the mode every time and refuse a path that is a symlink or
// belongs to another user. On Windows (no POSIX modes) they only create.

const fs = require("fs");

const POSIX = process.platform !== "win32";
const refusal = (message) => Object.assign(new Error(message), { code: "goose_dev_profile_unsafe" });
const myUid = () => (typeof process.getuid === "function" ? process.getuid() : null);

const ownedByMe = (stat) => myUid() === null || stat.uid === myUid();

/** 0700, owned by the user, not a symlink; created if missing. */
const ensurePrivateDir = (dir, f = fs) => {
  f.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!POSIX) return;
  const stat = f.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !ownedByMe(stat)) throw refusal("The Goose dev profile folder is not a private folder of this user");
  f.chmodSync(dir, 0o700);
};

/** Written through a fresh temporary file: 0600, then renamed into place. */
const writePrivateFile = (file, data, f = fs) => {
  const tmp = `${file}.tmp-${process.pid}`;
  try { f.unlinkSync(tmp); } catch { /* not there */ }
  f.writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
  if (POSIX) f.chmodSync(tmp, 0o600);
  f.renameSync(tmp, file);
};

/** Appending log, 0600 and owned by the user even if it existed before. */
const openPrivateLog = (file, f = fs) => {
  const fd = f.openSync(file, "a", 0o600);
  if (POSIX) {
    const stat = f.fstatSync(fd);
    if (!stat.isFile() || !ownedByMe(stat)) {
      f.closeSync(fd);
      throw refusal("The Goose dev Host log is not a private file of this user");
    }
    f.fchmodSync(fd, 0o600);
  }
  return fd;
};

/**
 * dev.json holds the provider key: it must be a regular file of this user
 * that nobody else can read or write. Returns null when fine, otherwise the
 * reason dev mode stays off (names no secret).
 */
const privateConfigProblem = (stat) => {
  if (!POSIX) return null;
  if (!stat.isFile()) return "config_not_a_file";
  if (!ownedByMe(stat)) return "config_not_owned";
  if ((stat.mode & 0o077) !== 0) return "config_permissions_too_open";
  return null;
};

module.exports = { ensurePrivateDir, openPrivateLog, privateConfigProblem, writePrivateFile };

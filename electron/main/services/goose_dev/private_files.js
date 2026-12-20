// Goose dev mode (PuPu#522 S4) — files that hold or sit next to secrets.
//
// dev.json and host-config.json carry the provider key; the profile root
// holds them, the Host log and the engine bindings. A `mode` given to
// mkdir/open/write only applies when the path is created, so a directory
// or file that already exists with a wider mode would keep it. Every
// helper here therefore works on the descriptor it actually opened, never
// on a path it checked earlier: it opens with O_NOFOLLOW (a symlink is
// refused, never followed), checks type, owner and link count on that
// descriptor, and sets the mode through it. Temporary files are created
// exclusively (O_EXCL) inside a directory verified the same way. On
// Windows (no POSIX modes or O_NOFOLLOW) the helpers only create.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const POSIX = process.platform !== "win32";
const C = fs.constants;
const NOFOLLOW = POSIX ? C.O_NOFOLLOW : 0;
const unsafe = (message) => Object.assign(new Error(message), { code: "goose_dev_profile_unsafe" });
const myUid = () => (typeof process.getuid === "function" ? process.getuid() : null);
const ownedByMe = (stat) => myUid() === null || stat.uid === myUid();

const openNoFollow = (f, file, flags, mode) => {
  try {
    return f.openSync(file, flags | NOFOLLOW, mode);
  } catch (error) {
    // ELOOP: the last component is a symlink. Refuse, never follow.
    if (error && ["ELOOP", "EMLINK", "ENOTDIR"].includes(error.code)) throw unsafe(`${path.basename(file)} is a link`);
    throw error;
  }
};

/** 0700 directory of this user, not a symlink; created if missing. */
const ensurePrivateDir = (dir, f = fs) => {
  f.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!POSIX) return;
  const fd = openNoFollow(f, dir, C.O_RDONLY | C.O_DIRECTORY);
  try {
    const stat = f.fstatSync(fd);
    if (!stat.isDirectory() || !ownedByMe(stat)) throw unsafe("The Goose dev profile folder is not a private folder of this user");
    f.fchmodSync(fd, 0o700);
  } finally {
    f.closeSync(fd);
  }
};

// A regular file of this user with one link; its mode set through `fd`.
const checkFd = (f, fd, what) => {
  const stat = f.fstatSync(fd);
  if (!stat.isFile() || !ownedByMe(stat) || stat.nlink !== 1) throw unsafe(`${what} is not a private file of this user`);
  return stat;
};

/**
 * Written into a directory first made private, through a fresh temporary
 * file created exclusively (never an existing path), then renamed over the
 * target. A symlink at the target is replaced, not followed.
 */
const writePrivateFile = (file, data, f = fs) => {
  ensurePrivateDir(path.dirname(file), f);
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${crypto.randomBytes(8).toString("hex")}.tmp`);
  const fd = openNoFollow(f, tmp, C.O_WRONLY | C.O_CREAT | C.O_EXCL, 0o600);
  try {
    if (POSIX) {
      checkFd(f, fd, path.basename(file));
      f.fchmodSync(fd, 0o600);
    }
    f.writeSync(fd, data);
  } catch (error) {
    f.closeSync(fd);
    try { f.unlinkSync(tmp); } catch { /* already gone */ }
    throw error;
  }
  f.closeSync(fd);
  f.renameSync(tmp, file);
};

/** Appending log: never through a link, this user's, 0600 even if it existed. */
const openPrivateLog = (file, f = fs) => {
  ensurePrivateDir(path.dirname(file), f);
  const fd = openNoFollow(f, file, C.O_WRONLY | C.O_APPEND | C.O_CREAT, 0o600);
  if (POSIX) {
    try {
      checkFd(f, fd, "The Goose dev Host log");
      f.fchmodSync(fd, 0o600);
    } catch (error) {
      f.closeSync(fd);
      throw error;
    }
  }
  return fd;
};

/**
 * Reads a file that holds a secret, checking the descriptor it reads from:
 * a regular file of this user, one link, no group/other bits. Returns
 * {text} or {problem} (a reason that names no secret). ENOENT is thrown.
 */
const readPrivateFile = (file, f = fs) => {
  let fd;
  try {
    fd = openNoFollow(f, file, C.O_RDONLY);
  } catch (error) {
    if (error && error.code === "goose_dev_profile_unsafe") return { problem: "config_is_a_link" };
    throw error;
  }
  try {
    if (POSIX) {
      const stat = f.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1) return { problem: "config_not_a_file" };
      if (!ownedByMe(stat)) return { problem: "config_not_owned" };
      if ((stat.mode & 0o077) !== 0) return { problem: "config_permissions_too_open" };
    }
    return { text: f.readFileSync(fd, "utf8") };
  } finally {
    f.closeSync(fd);
  }
};

module.exports = { ensurePrivateDir, openPrivateLog, readPrivateFile, writePrivateFile };

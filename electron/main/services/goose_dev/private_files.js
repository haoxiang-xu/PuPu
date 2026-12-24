// Goose dev mode (PuPu#522 S4) — files that hold or sit next to secrets.
//
// dev.json and host-config.json carry the provider key; the profile root
// holds them, the Host log and the engine bindings. The rules:
//
// * Every path is resolved through a secure chain: each directory from the
//   filesystem root down to the file's folder is owned by this user or
//   root and not writable by group/other (unless sticky, like /tmp), and
//   any symlink on the way is root's (macOS /var, /tmp). So no other user
//   can swap a folder or file under us between a check and its use.
// * Files are opened with O_NOFOLLOW (a link is refused, never followed or
//   chmod-ed) and O_NONBLOCK (a FIFO or device cannot block Main), and
//   checked on that descriptor: a regular file of this user with one link.
//   The mode is set through the descriptor, and the path is checked to
//   still name that same file (device and inode) after opening, writing
//   and renaming.
// * Temporary files are created exclusively (O_EXCL, random name) inside
//   the verified folder.
// On Windows (no POSIX modes or O_NOFOLLOW) the helpers only create.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const POSIX = process.platform !== "win32";
const C = fs.constants;
const NOFOLLOW = POSIX ? C.O_NOFOLLOW : 0;
const NONBLOCK = POSIX ? C.O_NONBLOCK : 0;
const MAX_READ = 1024 * 1024;
const unsafe = (message) => Object.assign(new Error(message), { code: "goose_dev_profile_unsafe" });
const myUid = () => (typeof process.getuid === "function" ? process.getuid() : null);
const ownedByMe = (stat) => myUid() === null || stat.uid === myUid();
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;

/** Each folder from / down to `dir` must be safe from other users. */
const checkSecureChain = (dir, f = fs) => {
  if (!POSIX) return;
  const parts = path.resolve(dir).split(path.sep).filter(Boolean);
  let at = path.sep;
  for (const part of ["", ...parts]) {
    at = part ? path.join(at, part) : at;
    const stat = f.lstatSync(at);
    if (stat.isSymbolicLink()) {
      if (stat.uid !== 0) throw unsafe("A folder on the Goose dev profile path is a link that is not the system's");
      continue;
    }
    if (!stat.isDirectory()) throw unsafe("The Goose dev profile path is not made of folders");
    if (!(stat.uid === 0 || ownedByMe(stat))) throw unsafe("A folder on the Goose dev profile path belongs to another user");
    if ((stat.mode & 0o022) !== 0 && (stat.mode & 0o1000) === 0) {
      throw unsafe("A folder on the Goose dev profile path can be changed by other users");
    }
  }
};

const openNoFollow = (f, file, flags, mode) => {
  try {
    return f.openSync(file, flags | NOFOLLOW | NONBLOCK, mode);
  } catch (error) {
    // ELOOP: the last component is a link; ENOTDIR: a link where a folder
    // was expected. Refuse, never follow.
    if (error && ["ELOOP", "EMLINK", "ENOTDIR", "ENXIO"].includes(error.code)) throw unsafe(`${path.basename(file)} is not a private file`);
    throw error;
  }
};

/** 0700 folder of this user, on a secure chain, not a link; created if missing. Returns its identity. */
const ensurePrivateDir = (dir, f = fs) => {
  f.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!POSIX) return null;
  const fd = openNoFollow(f, dir, C.O_RDONLY | C.O_DIRECTORY);
  try {
    const stat = f.fstatSync(fd);
    if (!stat.isDirectory() || !ownedByMe(stat)) throw unsafe("The Goose dev profile folder is not a private folder of this user");
    f.fchmodSync(fd, 0o700);
    checkSecureChain(dir, f);
    if (!sameFile(f.lstatSync(dir), stat)) throw unsafe("The Goose dev profile folder changed while it was checked");
    return { dev: stat.dev, ino: stat.ino };
  } finally {
    f.closeSync(fd);
  }
};

// A regular file of this user with one link, still named by `file`.
const checkFd = (f, fd, file, what) => {
  const stat = f.fstatSync(fd);
  if (!stat.isFile() || !ownedByMe(stat) || stat.nlink !== 1) throw unsafe(`${what} is not a private file of this user`);
  return stat;
};
const stillNamed = (f, file, stat, what) => {
  let now;
  try { now = f.lstatSync(file); } catch { throw unsafe(`${what} changed while it was used`); }
  if (!sameFile(now, stat)) throw unsafe(`${what} changed while it was used`);
};

/**
 * Written into a verified private folder through a fresh temporary file
 * (exclusive, random name), then renamed over the target; a link at the
 * target is replaced, not followed. Returns the written file's identity.
 */
const writePrivateFile = (file, data, f = fs, mode = 0o600) => {
  const dir = path.dirname(file);
  const folder = ensurePrivateDir(dir, f);
  const tmp = path.join(dir, `.${path.basename(file)}.${crypto.randomBytes(8).toString("hex")}.tmp`);
  const fd = openNoFollow(f, tmp, C.O_WRONLY | C.O_CREAT | C.O_EXCL, mode);
  let stat = null;
  try {
    if (POSIX) {
      stat = checkFd(f, fd, tmp, path.basename(file));
      f.fchmodSync(fd, mode);
    }
    // Every byte, then checked on the descriptor: what was verified is
    // exactly what is handed over (a short write is retried, never renamed).
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
    let done = 0;
    while (done < bytes.length) {
      const n = f.writeSync(fd, bytes, done, bytes.length - done);
      if (!(n > 0)) throw unsafe(`${path.basename(file)} could not be written completely`);
      done += n;
    }
    if (f.fstatSync(fd).size !== bytes.length) throw unsafe(`${path.basename(file)} was not written completely`);
    if (POSIX) {
      // Same folder as verified, then the same file after the rename.
      if (!sameFile(f.lstatSync(dir), folder)) throw unsafe("The Goose dev profile folder changed while writing");
      f.renameSync(tmp, file);
      stillNamed(f, file, stat, path.basename(file));
    } else {
      f.renameSync(tmp, file);
    }
  } catch (error) {
    try { f.unlinkSync(tmp); } catch { /* renamed or gone */ }
    throw error;
  } finally {
    f.closeSync(fd);
  }
  return stat ? { dev: stat.dev, ino: stat.ino } : null;
};

/** The file `file` still is the one written (identity from writePrivateFile), on a secure chain. */
const checkPrivateFile = (file, identity, f = fs) => {
  if (!POSIX || !identity) return;
  checkSecureChain(path.dirname(file), f);
  stillNamed(f, file, identity, path.basename(file));
};

/** Appending log: never through a link, this user's, 0600 even if it existed. */
const openPrivateLog = (file, f = fs) => {
  ensurePrivateDir(path.dirname(file), f);
  const fd = openNoFollow(f, file, C.O_WRONLY | C.O_APPEND | C.O_CREAT, 0o600);
  if (POSIX) {
    try {
      const stat = checkFd(f, fd, file, "The Goose dev Host log");
      f.fchmodSync(fd, 0o600);
      stillNamed(f, file, stat, "The Goose dev Host log");
    } catch (error) {
      f.closeSync(fd);
      throw error;
    }
  }
  return fd;
};

/**
 * Reads a file that holds a secret (or the Host log), checking the
 * descriptor it reads from: a regular file of this user, one link, no
 * group/other bits, on a secure chain, at most 1 MiB. Returns {text} or
 * {problem} (a reason that names no secret). ENOENT is thrown.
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
      if (stat.size > MAX_READ) return { problem: "config_too_large" };
      try {
        checkSecureChain(path.dirname(file), f);
        stillNamed(f, file, stat, path.basename(file));
      } catch {
        return { problem: "config_path_unsafe" };
      }
    }
    const buffer = Buffer.alloc(MAX_READ);
    const n = f.readSync(fd, buffer, 0, MAX_READ, 0);
    return { text: buffer.subarray(0, n).toString("utf8") };
  } finally {
    f.closeSync(fd);
  }
};

/**
 * The last `maxBytes` of a private file (the Host log), with the same checks
 * as readPrivateFile except its size limit; a first line cut by the window
 * is dropped. Returns {text} or {problem}.
 */
const readPrivateTail = (file, maxBytes = 64 * 1024, f = fs) => {
  let fd;
  try {
    fd = openNoFollow(f, file, C.O_RDONLY);
  } catch (error) {
    if (error && error.code === "goose_dev_profile_unsafe") return { problem: "config_is_a_link" };
    throw error;
  }
  try {
    const stat = f.fstatSync(fd);
    if (POSIX) {
      if (!stat.isFile() || stat.nlink !== 1) return { problem: "config_not_a_file" };
      if (!ownedByMe(stat)) return { problem: "config_not_owned" };
      if ((stat.mode & 0o077) !== 0) return { problem: "config_permissions_too_open" };
      try {
        checkSecureChain(path.dirname(file), f);
        stillNamed(f, file, stat, path.basename(file));
      } catch {
        return { problem: "config_path_unsafe" };
      }
    }
    const from = Math.max(0, stat.size - maxBytes);
    const buffer = Buffer.alloc(Math.min(maxBytes, stat.size));
    const n = f.readSync(fd, buffer, 0, buffer.length, from);
    let text = buffer.subarray(0, n).toString("utf8");
    // A window that starts mid-file begins inside a line: drop that piece,
    // and when the window holds no line break at all, keep nothing (a cut
    // line can carry the tail of a secret that no redaction recognises).
    if (from > 0) {
      const lineBreak = text.indexOf("\n");
      text = lineBreak < 0 ? "" : text.slice(lineBreak + 1);
    }
    return { text };
  } finally {
    f.closeSync(fd);
  }
};

module.exports = { readPrivateTail, checkPrivateFile, checkSecureChain, ensurePrivateDir, openPrivateLog, readPrivateFile, writePrivateFile };

const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const defaultManifest = require("./model_manifest.json");

/* Voice models live under userData/models/asr/<id>/. A model counts as
   installed only when every file in the pinned manifest is present with its
   exact size; the sha256 of each file is checked once, at install time. The
   archive itself is checked before anything is extracted from it. */

const MAX_ARCHIVE_BYTES = 400 * 1024 * 1024;

const voiceError = (code, message) => {
  const error = new Error(message);
  error.code = code;
  return error;
};

const digestFile = (file) =>
  new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const input = fs.createReadStream(file);
    input.on("error", reject);
    input.on("data", (chunk) => hash.update(chunk));
    input.on("end", () => resolve(hash.digest("hex")));
  });

const tarBinary = (platform) =>
  platform === "win32"
    ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe")
    : "tar";

/* bzip2 has no decoder in Node; every supported OS ships a tar that has one
   (bsdtar on macOS and Windows 10+, GNU tar on Linux). Only the manifest's
   own entries are named, so nothing else in the archive is written. */
const defaultExtract = ({ archivePath, targetDir, entries, platform }) =>
  new Promise((resolve, reject) => {
    const child = spawn(
      tarBinary(platform),
      ["-xjf", archivePath, "-C", targetDir, ...entries],
      { stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(voiceError("voice_extract_failed", `tar exited ${code}: ${stderr.trim()}`)),
    );
  });

const createVoiceModelStore = ({
  userDataDir,
  fetchImpl,
  manifest = defaultManifest,
  extract = defaultExtract,
  platform = process.platform,
} = {}) => {
  if (!userDataDir) throw new Error("createVoiceModelStore: userDataDir is required");
  if (typeof fetchImpl !== "function") {
    throw new Error("createVoiceModelStore: fetchImpl is required");
  }

  const root = path.join(userDataDir, "models", "asr");
  const modelId = manifest.default;
  const model = manifest.models[modelId];
  const modelDir = path.join(root, modelId);
  let installing = null;
  let progress = null;

  const isInstalled = async () => {
    try {
      for (const file of model.files) {
        const stat = await fsp.lstat(path.join(modelDir, file.path));
        if (!stat.isFile() || stat.size !== file.bytes) return false;
      }
      return true;
    } catch (_error) {
      return false;
    }
  };

  const status = async () => ({
    model_id: modelId,
    label: model.label,
    installed: await isInstalled(),
    download_bytes: model.archive.bytes,
    installing: progress ? { ...progress } : null,
  });

  const download = async (archivePath, onProgress) => {
    const response = await fetchImpl(model.archive.url);
    if (!response || !response.ok || !response.body) {
      throw voiceError(
        "voice_download_failed",
        `Model download failed: HTTP ${response?.status ?? "?"}`,
      );
    }
    const total = model.archive.bytes;
    const hash = crypto.createHash("sha256");
    const out = fs.createWriteStream(archivePath, { flags: "wx", mode: 0o600 });
    const outDone = new Promise((resolve, reject) => {
      out.on("finish", resolve);
      out.on("error", reject);
    });
    let received = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > MAX_ARCHIVE_BYTES || received > total) {
          throw voiceError("voice_download_failed", "Model download is larger than expected");
        }
        hash.update(value);
        if (!out.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength))) {
          await new Promise((resolve) => out.once("drain", resolve));
        }
        progress = { phase: "download", received_bytes: received, total_bytes: total };
        onProgress({ ...progress });
      }
    } catch (error) {
      out.destroy();
      try {
        await reader.cancel();
      } catch (_cancelError) {
        // The stream is already failing; the original error is the one to report.
      }
      throw error;
    }
    out.end();
    await outDone;
    if (received !== total || hash.digest("hex") !== model.archive.sha256) {
      throw voiceError("voice_checksum_failed", "Model download failed its checksum");
    }
  };

  const runInstall = async (onProgress) => {
    if (await isInstalled()) return status();
    await fsp.mkdir(root, { recursive: true, mode: 0o700 });
    const work = await fsp.mkdtemp(path.join(root, `.${modelId}-`));
    try {
      const archivePath = path.join(work, "model.tar.bz2");
      await download(archivePath, onProgress);
      progress = { phase: "extract", received_bytes: model.archive.bytes, total_bytes: model.archive.bytes };
      onProgress({ ...progress });
      const extractDir = path.join(work, "x");
      await fsp.mkdir(extractDir);
      await extract({
        archivePath,
        targetDir: extractDir,
        entries: model.files.map((file) => `${model.archive.root}/${file.path}`),
        platform,
      });
      const staged = path.join(work, "model");
      await fsp.mkdir(staged);
      for (const file of model.files) {
        const source = path.join(extractDir, model.archive.root, file.path);
        const stat = await fsp.lstat(source);
        if (!stat.isFile() || stat.size !== file.bytes || (await digestFile(source)) !== file.sha256) {
          throw voiceError("voice_checksum_failed", `Model file failed its checksum: ${file.path}`);
        }
        await fsp.rename(source, path.join(staged, file.path));
      }
      await fsp.rm(modelDir, { recursive: true, force: true });
      await fsp.rename(staged, modelDir);
      return status();
    } finally {
      await fsp.rm(work, { recursive: true, force: true });
    }
  };

  const install = (onProgress = () => {}) => {
    if (!installing) {
      progress = { phase: "download", received_bytes: 0, total_bytes: model.archive.bytes };
      installing = runInstall(onProgress).finally(() => {
        installing = null;
        progress = null;
      });
    }
    return installing;
  };

  return {
    status,
    install,
    isInstalled,
    getModelPaths: () => ({
      model: path.join(modelDir, "model.int8.onnx"),
      tokens: path.join(modelDir, "tokens.txt"),
    }),
  };
};

module.exports = { createVoiceModelStore, voiceError };

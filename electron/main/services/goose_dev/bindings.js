// Goose dev mode (PuPu#522 S4) — engine binding records
// (`pupu.goose_dev.engine_binding.v1`, frozen in S0).
//
// A record binds one saved Agent draft (resource ID + the store's own draft
// digest) to the pinned Goose artifact and the Agent's provider. Main writes it
// from the Skeleton store's answer, never from renderer data, under the dev
// profile (one JSON file per resource). The OpenBox Host refuses a run whose
// record names another draft digest (`engine_binding_stale`) or another Goose
// artifact (`goose_digest_mismatch`). The Skeleton store itself is not changed.

const { ensurePrivateDir, readPrivateFile, writePrivateFile } = require("./private_files");
const path = require("path");

const SCHEMA = "pupu.goose_dev.engine_binding.v1";
const GOOSE_VERSION = "1.61.1";
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const SHA = /^[a-f0-9]{64}$/;

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const closed = (v, keys) =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(v, k));

const checkBinding = (v) =>
  closed(v, ["schema", "resource_id", "draft_digest", "engine", "goose_artifact", "provider"]) &&
  v.schema === SCHEMA && ID.test(v.resource_id) && SHA.test(v.draft_digest) && v.engine === "goose" &&
  closed(v.goose_artifact, ["version", "binary_sha256"]) && v.goose_artifact.version === GOOSE_VERSION &&
  SHA.test(v.goose_artifact.binary_sha256) && typeof v.provider === "string";

/** The provider of the document's single configured Agent kernel, or "". */
const agentProvider = (document) => {
  const nodes = isRecord(document) && Array.isArray(document.nodes) ? document.nodes : [];
  const agents = nodes.filter((n) => isRecord(n) && n.type === "agent");
  const profile = agents.length === 1 ? agents[0]?.config?.kernel?.profile : null;
  return isRecord(profile) && typeof profile.provider === "string" ? profile.provider : "";
};

const createBindingStore = (root, { gooseBinarySha256 }, deps = {}) => {
  // Read and written only inside a folder first verified private, through
  // descriptors checked as they are used (private_files.js).
  const readFile = deps.readFile || ((file) => {
    const read = readPrivateFile(file);
    if (read.problem) throw Object.assign(new Error(read.problem), { code: "goose_dev_profile_unsafe" });
    return read.text;
  });
  const writeAtomic = deps.writeAtomic || ((file, data) => writePrivateFile(file, data));
  const mkdir = deps.mkdir || ((dir) => { ensurePrivateDir(root); ensurePrivateDir(dir); });
  const dir = path.join(root, "engine_bindings");
  const fileFor = (resourceId) => {
    if (!ID.test(resourceId)) throw Object.assign(new Error("invalid resource id"), { code: "goose_dev_invalid_request" });
    return path.join(dir, `${resourceId}.json`);
  };

  const read = (resourceId) => {
    const file = fileFor(resourceId);
    mkdir(dir);
    try {
      const value = JSON.parse(readFile(file, "utf8"));
      return checkBinding(value) ? value : null;
    } catch {
      return null;
    }
  };

  /**
   * The record for this saved draft: the existing one if it already names
   * this digest, Goose artifact and provider; otherwise a new record (written
   * atomically) replacing the stale one.
   */
  const bindSavedDraft = ({ resourceId, draftDigest, document }) => {
    if (!SHA.test(draftDigest)) throw Object.assign(new Error("store returned no draft digest"), { code: "goose_dev_protocol_error" });
    const wanted = {
      schema: SCHEMA,
      resource_id: resourceId,
      draft_digest: draftDigest,
      engine: "goose",
      goose_artifact: { version: GOOSE_VERSION, binary_sha256: gooseBinarySha256 },
      provider: agentProvider(document),
    };
    const current = read(resourceId);
    if (current && JSON.stringify(current) === JSON.stringify(wanted)) return { record: current, written: false };
    writeAtomic(fileFor(resourceId), JSON.stringify(wanted, null, 2));
    return { record: wanted, written: true };
  };

  return { read, bindSavedDraft, dir };
};

module.exports = { SCHEMA, agentProvider, checkBinding, createBindingStore };

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { packagedMcpPaths, validatePackagedMcpNode } from "./verify-packaged-mcp-node.mjs";
import { computeRuntimeManifestDigest, REQUIRED_RUNTIME_PROTOCOLS } from "./unchain-artifact.mjs";

const pins = JSON.parse(fs.readFileSync(new URL("../../unchain_runtime/mcp_runtime_pins.json", import.meta.url)));
const body = { schema: "unchain.runtime_protocol_manifest.v1", runtime: "unchain",
  protocols: Object.entries(REQUIRED_RUNTIME_PROTOCOLS).map(([id, features]) => ({ id, major: 1, minor: 0, features: [...features] })) };
const manifest = { ...body, manifest_digest: computeRuntimeManifestDigest(body) };
const proof = {
  schema: "pupu.mcp-node-security-proof.v1", resolver_origin: "/frozen/mcp_managed_runtime.py",
  consumer: { schema: "unchain.crypto-runtime-proof.v1", frozen: true, architecture: "x86_64",
    cryptography_version: "51.0.0", openssl_version: "OpenSSL 3.5.10 1 Dec 2026",
    legacy_aes_gcm_decrypt: true, aes_gcm_round_trip: true, tampered_aad_rejected: true,
    native_extension_sha256: "a".repeat(64), runtime_manifest: manifest },
  node_child: { pid: 123, executable: "/runtime/node", guard: "/runtime/crypto-guard.cjs", architecture: "x64",
    node: "v24.22.1", policy: pins.runtimes.node.curation.node_security_policy,
    guard_sha256: pins.runtimes.node.curation.crypto_guard_sha256, restricted_crypto_rejected: true, normal_aes_gcm: true },
};
test("a frozen consumer and guarded Intel Node child pass", () => validatePackagedMcpNode(proof, manifest, "macos-x64", pins));
for (const change of [ { guard_sha256: "0".repeat(64) }, { architecture: "arm64" }, { policy: "legacy" },
  { restricted_crypto_rejected: false }, { normal_aes_gcm: false }, { node: "v20.0.0" } ]) {
  test(`rejects child mismatch ${JSON.stringify(change)}`, () => assert.throws(() =>
    validatePackagedMcpNode({ ...proof, node_child: { ...proof.node_child, ...change } }, manifest, "macos-x64", pins)));
}
test("a source/shell consumer cannot certify a frozen package", () => assert.throws(() =>
  validatePackagedMcpNode({ ...proof, consumer: { ...proof.consumer, frozen: false } }, manifest, "macos-x64", pins)));

test("package selection requires the real built resources and rejects source-only or ambiguous apps", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-resource-selection-"));
  try {
    fs.mkdirSync(path.join(root, "unchain_runtime/mcp_runtime"), { recursive: true });
    assert.throws(() => packagedMcpPaths(root, "macos-x64"));
    const resources = path.join(root, "mac/PuPu.app/Contents/Resources");
    const binary = path.join(resources, "unchain_runtime/dist/macos/unchain-server");
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(binary, "public fixture");
    assert.throws(() => packagedMcpPaths(root, "macos-x64"));
    fs.mkdirSync(path.join(resources, "mcp_runtime"));
    fs.writeFileSync(path.join(resources, "mcp_runtime/manifest.json"), "{}");
    assert.equal(packagedMcpPaths(root, "macos-x64").binary, binary);
    fs.mkdirSync(path.join(root, "mac-arm64/PuPu.app"), { recursive: true });
    assert.throws(() => packagedMcpPaths(root, "macos-x64"));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

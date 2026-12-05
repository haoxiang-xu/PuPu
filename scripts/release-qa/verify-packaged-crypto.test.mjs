import assert from "node:assert/strict";
import test from "node:test";
import { validatePackagedCryptoProof } from "./verify-packaged-crypto.mjs";
import { computeRuntimeManifestDigest, REQUIRED_RUNTIME_PROTOCOLS } from "./unchain-artifact.mjs";

const body = {
  schema: "unchain.runtime_protocol_manifest.v1", runtime: "unchain",
  protocols: Object.entries(REQUIRED_RUNTIME_PROTOCOLS).map(([id, features]) => ({
    id, major: 1, minor: 0, features: [...features],
  })),
};
const manifest = { ...body, manifest_digest: computeRuntimeManifestDigest(body) };
const proof = {
  schema: "unchain.crypto-runtime-proof.v1", frozen: true,
  cryptography_version: "51.0.0", architecture: "x86_64",
  openssl_version: "OpenSSL 3.5.10 1 Dec 2026",
  legacy_aes_gcm_decrypt: true, aes_gcm_round_trip: true, tampered_aad_rejected: true,
  native_extension_sha256: "a".repeat(64), runtime_manifest: manifest,
};

test("the patched frozen Intel dependency and exact manifest are admitted", () => {
  validatePackagedCryptoProof(proof, manifest, "macos-x64");
});

for (const [label, change] of Object.entries({
  "a shell interpreter": { frozen: false },
  "legacy crypto": { cryptography_version: "48.0.1" },
  "the wrong architecture": { architecture: "arm64" },
  "unpatched OpenSSL": { openssl_version: "OpenSSL 3.5.9 4 Aug 2026" },
  "broken persisted credentials": { legacy_aes_gcm_decrypt: false },
  "unauthenticated context": { tampered_aad_rejected: false },
  "a different artifact manifest": { runtime_manifest: { ...manifest, manifest_digest: `sha256:${"0".repeat(64)}` } },
})) {
  test(`the packaged gate rejects ${label}`, () => {
    assert.throws(() => validatePackagedCryptoProof({ ...proof, ...change }, manifest, "macos-x64"));
  });
}

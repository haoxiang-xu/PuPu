#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  readAndVerifyUnchainArtifactEvidence,
  validateRuntimeManifestForRelease,
} from "./unchain-artifact.mjs";

export function validatePackagedCryptoProof(proof, expectedManifest, target) {
  assert.equal(proof.schema, "unchain.crypto-runtime-proof.v1");
  assert.equal(proof.frozen, true, "crypto proof must come from the frozen executable");
  assert.equal(proof.cryptography_version, "51.0.0", "unexpected crypto dependency");
  for (const key of ["legacy_aes_gcm_decrypt", "aes_gcm_round_trip", "tampered_aad_rejected"]) {
    assert.equal(proof[key], true, key);
  }
  assert.match(proof.native_extension_sha256, /^[a-f0-9]{64}$/);
  validateRuntimeManifestForRelease(proof.runtime_manifest);
  assert.deepEqual(proof.runtime_manifest, expectedManifest);
  const architectures = {
    "macos-x64": ["x86_64"], "macos-arm64": ["arm64"],
    "linux-x64": ["x86_64"], "windows-x64": ["AMD64", "x86_64"],
  };
  assert.ok(architectures[target]?.includes(proof.architecture), "wrong target architecture");
  if (target === "macos-x64") {
    assert.match(proof.openssl_version, /^OpenSSL 3\.5\.10 /, "Intel must consume the patched OpenSSL build");
  }
}

export function verifyPackagedCrypto({ binary, artifact, evidence, target }) {
  const artifactEvidence = readAndVerifyUnchainArtifactEvidence({
    artifactPath: artifact, evidencePath: evidence,
  });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-crypto-proof-"));
  try {
    const result = spawnSync(path.resolve(binary), ["--crypto-runtime-proof"], {
      cwd: dataDir,
      env: { ...process.env, PYTHONPATH: "", UNCHAIN_SOURCE_PATH: "", UNCHAIN_DATA_DIR: dataDir },
      encoding: "utf8", timeout: 30_000, maxBuffer: 1_048_576, windowsHide: true,
    });
    if (result.error || result.status !== 0) {
      throw new Error(`frozen crypto proof failed: ${result.error?.message || result.stderr}`);
    }
    const proof = JSON.parse(result.stdout);
    validatePackagedCryptoProof(proof, artifactEvidence.runtime_manifest, target);
    return { artifact_sha256: artifactEvidence.artifact.sha256, target, proof };
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = Object.fromEntries(Array.from({ length: (process.argv.length - 2) / 2 }, (_, i) =>
    [process.argv[2 + i * 2].replace(/^--/, ""), process.argv[3 + i * 2]]));
  for (const name of ["binary", "artifact", "evidence", "target", "out"]) {
    if (!args[name]) throw new Error(`--${name} is required`);
  }
  fs.writeFileSync(args.out, `${JSON.stringify(verifyPackagedCrypto(args), null, 2)}\n`);
}

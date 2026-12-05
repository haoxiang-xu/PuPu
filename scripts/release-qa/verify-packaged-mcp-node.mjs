#!/usr/bin/env node
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readAndVerifyUnchainArtifactEvidence } from "./unchain-artifact.mjs";
import { validatePackagedCryptoProof } from "./verify-packaged-crypto.mjs";

export function validatePackagedMcpNode(proof, expectedManifest, target, pins) {
  assert.equal(proof.schema, "pupu.mcp-node-security-proof.v1");
  validatePackagedCryptoProof(proof.consumer, expectedManifest, target);
  const child = proof.node_child;
  assert.equal(child.policy, pins.runtimes.node.curation.node_security_policy);
  assert.equal(child.guard_sha256, pins.runtimes.node.curation.crypto_guard_sha256);
  assert.equal(child.restricted_crypto_rejected, true);
  assert.equal(child.normal_aes_gcm, true);
  assert.equal(child.architecture, target.endsWith("arm64") ? "arm64" : "x64");
  assert.equal(child.node, pins.runtimes.node.version);
  assert.ok(Number.isInteger(child.pid) && child.pid > 0);
  assert.ok(proof.resolver_origin && child.guard && child.executable);
}

export function packagedMcpPaths(packageRoot, target) {
  const root = path.resolve(packageRoot);
  let resources;
  if (target.startsWith("macos-")) {
    const matches = [];
    for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory() || !dir.name.startsWith("mac")) continue;
      for (const app of fs.readdirSync(path.join(root, dir.name), { withFileTypes: true })) {
        if (app.isDirectory() && app.name.endsWith(".app")) matches.push(path.join(root, dir.name, app.name, "Contents/Resources"));
      }
    }
    assert.equal(matches.length, 1, "require exactly one built macOS app; no source-stage fallback");
    [resources] = matches;
  } else if (target === "windows-x64") resources = path.join(root, "win-unpacked/resources");
  else if (target === "linux-x64") resources = path.join(root, "linux-unpacked/resources");
  else throw new Error("Unsupported packaged target");
  const platform = target.startsWith("macos-") ? "macos" : target.startsWith("windows-") ? "windows" : "linux";
  const binary = path.join(resources, "unchain_runtime/dist", platform, platform === "windows" ? "unchain-server.exe" : "unchain-server");
  const runtime = path.join(resources, "mcp_runtime");
  fs.accessSync(binary);
  fs.accessSync(path.join(runtime, "manifest.json"));
  return { binary, runtime };
}

export function verifyPackagedMcpNode({ binary, runtime, artifact, evidence, target, "package-root": packageRoot }) {
  if (packageRoot) ({ binary, runtime } = packagedMcpPaths(packageRoot, target));
  assert.ok(binary && runtime, "select actual package resources or explicit staged inputs");
  const expected = readAndVerifyUnchainArtifactEvidence({ artifactPath: artifact, evidencePath: evidence });
  const pins = JSON.parse(fs.readFileSync(new URL("../../unchain_runtime/mcp_runtime_pins.json", import.meta.url)));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-packaged-mcp-"));
  try {
    const result = spawnSync(path.resolve(binary), ["--mcp-node-security-proof", path.resolve(runtime)], {
      cwd: scratch, env: { ...process.env, PYTHONPATH: "", UNCHAIN_SOURCE_PATH: "", UNCHAIN_DATA_DIR: scratch },
      encoding: "utf8", timeout: 60_000, maxBuffer: 1_048_576, windowsHide: true,
    });
    if (result.error || result.status !== 0) throw new Error(`frozen MCP proof failed: ${result.error?.message || result.stderr}`);
    const proof = JSON.parse(result.stdout);
    validatePackagedMcpNode(proof, expected.runtime_manifest, target, pins);
    return { mode: packageRoot ? "packaged-resources" : "staged-runtime", artifact_sha256: expected.artifact.sha256,
      binary_sha256: crypto.createHash("sha256").update(fs.readFileSync(binary)).digest("hex"), target, proof };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = Object.fromEntries(Array.from({ length: (process.argv.length - 2) / 2 }, (_, i) =>
    [process.argv[2 + i * 2].replace(/^--/, ""), process.argv[3 + i * 2]]));
  for (const name of ["artifact", "evidence", "target", "out"]) {
    if (!args[name]) throw new Error(`--${name} is required`);
  }
  fs.writeFileSync(args.out, `${JSON.stringify(verifyPackagedMcpNode(args), null, 2)}\n`);
}

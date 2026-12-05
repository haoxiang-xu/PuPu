import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const repoRoot = path.resolve(import.meta.dirname, "../..");
const buildWeb = path.join(repoRoot, "scripts/build-web.cjs");
const writeSnapshot = path.join(repoRoot, "scripts/write-build-feature-snapshot.cjs");
const shadowProfile = path.join(
  repoRoot,
  "docs/contracts/memory-v2/release-profile.shadow.v2.json",
);
const allProfile = path.join(
  repoRoot,
  "docs/contracts/memory-v2/release-profile.all.v2.json",
);
const agentBuilderProfile = path.join(
  repoRoot,
  "docs/contracts/memory-v2/release-profile.agent-builder.v3.json",
);
const currentProfile = path.join(
  repoRoot,
  "docs/contracts/memory-v2/release-profile.all.v4.json",
);

const run = (script, args, environment) => spawnSync(process.execPath, [script, ...args], {
  cwd: repoRoot,
  encoding: "utf8",
  env: { ...process.env, ...environment },
});

test("historical Agent Builder v3 profile still reaches the real build with its original flags", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-build-profile-agents-"));
  const snapshotPath = path.join(root, "snapshot.json");
  try {
    const produced = run(writeSnapshot, ["--profile", agentBuilderProfile, "--out", snapshotPath], {
      PUPU_FEATURE_MEMORY_V2: "shadow",
      PUPU_MEMORY_V2_MODE: "shadow",
      PUPU_MEMORY_V2_CANARY_PERCENT: "5",
      PUPU_MEMORY_V2_READ_ONLY_DEGRADED: "1",
    });
    assert.equal(produced.status, 0, produced.stderr);
    const firstBytes = fs.readFileSync(snapshotPath, "utf8");
    const snapshot = JSON.parse(firstBytes);
    const release = snapshot._pupu_memory_v2_release;
    assert.match(release.rollout_fingerprint, /^[a-f0-9]{64}$/);
    assert.match(release.snapshot_fingerprint, /^[a-f0-9]{64}$/);
    assert.deepEqual(snapshot, {
      enable_user_access_to_agents: true,
      enable_user_access_to_characters: false,
      enable_custom_model_providers: false,
      enable_computer_use: false,
      _pupu_memory_v2_release: {
        schema: "pupu.memory-v2-release.v1",
        rollout_fingerprint: release.rollout_fingerprint,
        snapshot_fingerprint: release.snapshot_fingerprint,
        sidecar_environment: {
          PUPU_FEATURE_MEMORY_V2: "all",
          PUPU_MEMORY_V2_MODE: "all",
          PUPU_MEMORY_V2_CANARY_PERCENT: "100",
          PUPU_MEMORY_V2_READ_ONLY_DEGRADED: "0",
          PUPU_CONTEXT_V2_STORE_OWNER: "unchain",
        },
      },
    });
    const built = run(buildWeb, ["--print-flags"], {
      PUPU_VERSION_PREPARED: "1",
      PUPU_BUILD_FEATURE_SNAPSHOT_PATH: snapshotPath,
      PUPU_FEATURE_MEMORY_V2: "off",
      PUPU_MEMORY_V2_MODE: "shadow",
    });
    assert.equal(built.status, 0, built.stderr);
    assert.deepEqual(JSON.parse(built.stdout), {
      enable_user_access_to_agents: true,
      enable_user_access_to_characters: false,
      enable_custom_model_providers: false,
      enable_computer_use: false,
    });
    assert.equal(run(writeSnapshot, ["--profile", agentBuilderProfile, "--out", snapshotPath]).status, 0);
    assert.equal(fs.readFileSync(snapshotPath, "utf8"), firstBytes);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("historical Agent Builder v3 profile rejects incomplete, extended or noncanonical inputs", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-profile-v3-negative-"));
  const profile = JSON.parse(fs.readFileSync(agentBuilderProfile, "utf8"));
  const profilePath = path.join(root, "profile.json");
  try {
    const missingFlags = { ...profile.feature_flags };
    delete missingFlags.enable_computer_use;
    const cases = [
      { ...profile, feature_flags: missingFlags },
      { ...profile, feature_flags: { ...profile.feature_flags, enable_unknown: true } },
      { ...profile, feature_flags: { ...profile.feature_flags, enable_user_access_to_agents: "true" } },
      { ...profile, schema: "pupu.memory-v2-release-profile.v99" },
      { ...profile, extra: true },
      { ...profile, sidecar_environment: { ...profile.sidecar_environment, extra: "all" } },
      { ...profile, sidecar_environment: { ...profile.sidecar_environment, PUPU_MEMORY_V2_MODE: "unexpected" } },
    ];
    for (const [index, changed] of cases.entries()) {
      fs.writeFileSync(profilePath, JSON.stringify(changed));
      const outPath = path.join(root, `snapshot-${index}.json`);
      const rejected = run(writeSnapshot, ["--profile", profilePath, "--out", outPath]);
      assert.notEqual(rejected.status, 0);
      assert.match(rejected.stderr, /invalid schema or Memory V2 environment|environment is not canonical/);
      assert.equal(fs.existsSync(outPath), false);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("current release profile omits the retired Agents switch through the real snapshot and build", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-profile-v4-"));
  const snapshotPath = path.join(root, "snapshot.json");
  try {
    const produced = run(writeSnapshot, ["--profile", currentProfile, "--out", snapshotPath], {
      PUPU_FEATURE_MEMORY_V2: "shadow",
      PUPU_MEMORY_V2_MODE: "shadow",
    });
    assert.equal(produced.status, 0, produced.stderr);
    const firstBytes = fs.readFileSync(snapshotPath, "utf8");
    const { _pupu_memory_v2_release: release, ...flags } = JSON.parse(firstBytes);
    const expected = {
      enable_user_access_to_characters: false,
      enable_custom_model_providers: false,
      enable_computer_use: false,
    };
    assert.deepEqual(flags, expected);
    assert.equal(release.sidecar_environment.PUPU_FEATURE_MEMORY_V2, "all");
    assert.equal(release.sidecar_environment.PUPU_MEMORY_V2_MODE, "all");
    assert.equal(release.sidecar_environment.PUPU_MEMORY_V2_CANARY_PERCENT, "100");
    const built = run(buildWeb, ["--print-flags"], {
      PUPU_VERSION_PREPARED: "1",
      PUPU_BUILD_FEATURE_SNAPSHOT_PATH: snapshotPath,
      REACT_APP_BUILD_FEATURE_FLAGS: JSON.stringify({ enable_user_access_to_agents: false }),
    });
    assert.equal(built.status, 0, built.stderr);
    assert.deepEqual(JSON.parse(built.stdout), expected);
    assert.equal(run(writeSnapshot, ["--profile", currentProfile, "--out", snapshotPath]).status, 0);
    assert.equal(fs.readFileSync(snapshotPath, "utf8"), firstBytes);
    const workflow = fs.readFileSync(path.join(repoRoot,
      ".github/workflows/_shared-release-deterministic.yml"), "utf8");
    assert.match(workflow, /--profile docs\/contracts\/memory-v2\/release-profile\.all\.v4\.json/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("current v4 release profile rejects retired, missing, unknown and malformed flag fields", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-profile-v4-negative-"));
  const profile = JSON.parse(fs.readFileSync(currentProfile, "utf8"));
  const profilePath = path.join(root, "profile.json");
  try {
    const missingFlags = { ...profile.feature_flags };
    delete missingFlags.enable_computer_use;
    const cases = [
      { ...profile, feature_flags: missingFlags },
      ...[true, false].map((value) => ({ ...profile,
        feature_flags: { ...profile.feature_flags, enable_user_access_to_agents: value } })),
      { ...profile, feature_flags: { ...profile.feature_flags, enable_unknown: true } },
      { ...profile, feature_flags: { ...profile.feature_flags, enable_computer_use: "false" } },
      { ...profile, schema: "pupu.memory-v2-release-profile.v99" },
      { ...profile, extra: true },
      { ...profile, sidecar_environment: { ...profile.sidecar_environment, extra: "all" } },
      { ...profile, sidecar_environment: { ...profile.sidecar_environment, PUPU_MEMORY_V2_MODE: "unexpected" } },
    ];
    for (const [index, changed] of cases.entries()) {
      fs.writeFileSync(profilePath, JSON.stringify(changed));
      const outPath = path.join(root, `snapshot-${index}.json`);
      const rejected = run(writeSnapshot, ["--profile", profilePath, "--out", outPath]);
      assert.notEqual(rejected.status, 0);
      assert.match(rejected.stderr, /invalid schema or Memory V2 environment|environment is not canonical/);
      assert.equal(fs.existsSync(outPath), false);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("flag-free profile v2 rejects retired flags, unknown fields and wrong schemas", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-profile-v2-negative-"));
  const profile = JSON.parse(fs.readFileSync(allProfile, "utf8"));
  const profilePath = path.join(root, "profile.json");
  try {
    for (const changed of [
      { ...profile, feature_flags: { enable_memory_v2: false } },
      { ...profile, feature_flags: { enable_unknown: true } },
      { ...profile, schema: "pupu.memory-v2-release-profile.v99" },
      { ...profile, extra: true },
      { ...profile, sidecar_environment: { ...profile.sidecar_environment, extra: "all" } },
    ]) {
      fs.writeFileSync(profilePath, JSON.stringify(changed));
      const result = run(writeSnapshot, ["--profile", profilePath, "--out", path.join(root, "snapshot.json")]);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /invalid schema or Memory V2 environment/);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("W0-03 release build refuses a missing or malformed feature snapshot", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-build-snapshot-"));
  try {
    const missing = run(buildWeb, ["--print-flags"], {
      PUPU_BUILD_FEATURE_SNAPSHOT_PATH: path.join(root, "missing.json"),
      PUPU_VERSION_PREPARED: "1",
    });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /snapshot is required but missing/);

    const malformedPath = path.join(root, "malformed.json");
    fs.writeFileSync(malformedPath, "not-json\n");
    const malformed = run(buildWeb, ["--print-flags"], {
      PUPU_BUILD_FEATURE_SNAPSHOT_PATH: malformedPath,
      PUPU_VERSION_PREPARED: "1",
    });
    assert.notEqual(malformed.status, 0);
    assert.match(malformed.stderr, /snapshot is invalid/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("W0-03 release build consumes the exact producer snapshot without environment override", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-build-snapshot-"));
  const snapshotPath = path.join(root, "feature-snapshot.json");
  try {
    const produced = run(writeSnapshot, [
      "--out", snapshotPath,
      "--feature-flags", '{"enable_memory_v2":true}',
    ], {
      PUPU_FEATURE_MEMORY_V2: "shadow",
      PUPU_MEMORY_V2_MODE: "shadow",
    });
    assert.equal(produced.status, 0, produced.stderr);
    const snapshot = JSON.parse(fs.readFileSync(snapshotPath, "utf8"));
    assert.equal(Object.hasOwn(snapshot, "enable_memory_v2"), false);
    assert.equal(snapshot._pupu_memory_v2_release.sidecar_environment.PUPU_FEATURE_MEMORY_V2, "shadow");

    const built = run(buildWeb, ["--print-flags"], {
      PUPU_BUILD_FEATURE_SNAPSHOT_PATH: snapshotPath,
      PUPU_FEATURE_MEMORY_V2: "all",
      PUPU_MEMORY_V2_MODE: "all",
      PUPU_VERSION_PREPARED: "1",
    });
    assert.equal(built.status, 0, built.stderr);
    assert.deepEqual(JSON.parse(built.stdout), {});
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("W0-03 controlled Shadow profile ignores producer process overrides", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-build-profile-"));
  const snapshotPath = path.join(root, "feature-snapshot.json");
  try {
    const produced = run(writeSnapshot, [
      "--out", snapshotPath,
      "--profile", shadowProfile,
    ], {
      PUPU_FEATURE_MEMORY_V2: "all",
      PUPU_MEMORY_V2_MODE: "all",
      PUPU_MEMORY_V2_CANARY_PERCENT: "100",
      PUPU_MEMORY_V2_READ_ONLY_DEGRADED: "1",
    });
    assert.equal(produced.status, 0, produced.stderr);
    const snapshot = JSON.parse(fs.readFileSync(snapshotPath, "utf8"));
    assert.deepEqual(
      snapshot._pupu_memory_v2_release.sidecar_environment,
      {
        PUPU_FEATURE_MEMORY_V2: "shadow",
        PUPU_MEMORY_V2_MODE: "shadow",
        PUPU_MEMORY_V2_CANARY_PERCENT: "5",
        PUPU_MEMORY_V2_READ_ONLY_DEGRADED: "0",
        PUPU_CONTEXT_V2_STORE_OWNER: "unchain",
      },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("controlled All profile enables active Memory V2 without a theme gate", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-build-profile-all-"));
  const snapshotPath = path.join(root, "feature-snapshot.json");
  try {
    const produced = run(writeSnapshot, [
      "--out", snapshotPath,
      "--profile", allProfile,
    ], {
      PUPU_FEATURE_MEMORY_V2: "shadow",
      PUPU_MEMORY_V2_MODE: "shadow",
      PUPU_MEMORY_V2_CANARY_PERCENT: "5",
      PUPU_MEMORY_V2_READ_ONLY_DEGRADED: "1",
    });
    assert.equal(produced.status, 0, produced.stderr);
    const snapshot = JSON.parse(fs.readFileSync(snapshotPath, "utf8"));
    assert.deepEqual(Object.keys(snapshot).sort(), ["_pupu_memory_v2_release"]);
    assert.equal(Object.hasOwn(snapshot, "enable_memory_v2"), false);
    assert.deepEqual(
      snapshot._pupu_memory_v2_release.sidecar_environment,
      {
        PUPU_FEATURE_MEMORY_V2: "all",
        PUPU_MEMORY_V2_MODE: "all",
        PUPU_MEMORY_V2_CANARY_PERCENT: "100",
        PUPU_MEMORY_V2_READ_ONLY_DEGRADED: "0",
        PUPU_CONTEXT_V2_STORE_OWNER: "unchain",
      },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("controlled release profile rejects a missing or extra feature flag", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-build-profile-negative-"));
  const profilePath = path.join(root, "profile.json");
  const snapshotPath = path.join(root, "feature-snapshot.json");
  const baseProfile = {
    schema: "pupu.memory-v2-release-profile.v1",
    feature_flags: {
      enable_memory_v2: true,
    },
    sidecar_environment: {
      PUPU_FEATURE_MEMORY_V2: "all",
      PUPU_MEMORY_V2_MODE: "all",
      PUPU_MEMORY_V2_CANARY_PERCENT: "100",
      PUPU_MEMORY_V2_READ_ONLY_DEGRADED: "0",
      PUPU_CONTEXT_V2_STORE_OWNER: "unchain",
    },
  };
  try {
    for (const featureFlags of [
      {},
      { ...baseProfile.feature_flags, enable_unknown_release_feature: true },
    ]) {
      fs.writeFileSync(profilePath, JSON.stringify({
        ...baseProfile,
        feature_flags: featureFlags,
      }));
      const produced = run(writeSnapshot, [
        "--out", snapshotPath,
        "--profile", profilePath,
      ]);
      assert.notEqual(produced.status, 0);
      assert.match(produced.stderr, /invalid schema or Memory V2 environment/);
    }

    fs.writeFileSync(profilePath, JSON.stringify({
      ...baseProfile,
      sidecar_environment: {
        ...baseProfile.sidecar_environment,
        PUPU_MEMORY_V2_MODE: "unexpected",
      },
    }));
    const nonCanonical = run(writeSnapshot, [
      "--out", snapshotPath,
      "--profile", profilePath,
    ]);
    assert.notEqual(nonCanonical.status, 0);
    assert.match(nonCanonical.stderr, /profile Memory V2 environment is not canonical/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Windows build embeds only a closed staged Unchain artifact identity", {
  skip: process.platform !== "win32",
}, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-build-artifact-identity-"));
  const identityPath = path.join(root, "unchain-artifact-identity.v1.json");
  const validIdentity = {
    runtime_manifest_digest: `sha256:${"a".repeat(64)}`,
    schema: "pupu.windows-unchain-artifact-identity.v1",
    sidecar_sha256: `sha256:${"c".repeat(64)}`,
    unchain_wheel_sha256: `sha256:${"b".repeat(64)}`,
  };
  try {
    fs.writeFileSync(identityPath, JSON.stringify(validIdentity));
    const accepted = run(buildWeb, ["--print-flags"], {
      PUPU_UNCHAIN_ARTIFACT_IDENTITY_PATH: identityPath,
    });
    assert.equal(accepted.status, 0, accepted.stderr);

    fs.writeFileSync(identityPath, JSON.stringify({ ...validIdentity, extra: true }));
    const rejected = run(buildWeb, ["--print-flags"], {
      PUPU_UNCHAIN_ARTIFACT_IDENTITY_PATH: identityPath,
    });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /artifact identity is invalid/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("non-Windows builds ignore Windows staged artifact identity", {
  skip: process.platform === "win32",
}, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-nonwindows-artifact-identity-"));
  const identityPath = path.join(root, "unchain-artifact-identity.v1.json");
  try {
    fs.writeFileSync(identityPath, JSON.stringify({ malformed: true }));
    const built = run(buildWeb, ["--print-flags"], {
      PUPU_UNCHAIN_ARTIFACT_IDENTITY_PATH: identityPath,
    });
    assert.equal(built.status, 0, built.stderr);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

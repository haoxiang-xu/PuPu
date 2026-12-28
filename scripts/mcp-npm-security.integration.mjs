import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import http from "node:http";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { buffer } from "node:stream/consumers";
import { after, test } from "node:test";

const execute = promisify(execFile);
const runtime = process.env.PUPU_TEST_CURATED_MCP_ROOT;
assert.ok(runtime, "PUPU_TEST_CURATED_MCP_ROOT must select a real prepared MCP runtime");
const manifest = JSON.parse(await fs.readFile(path.join(runtime, "manifest.json"), "utf8"));
const node = path.resolve(runtime, manifest.runtimes.node.command);
const npmRoot = path.join(path.dirname(path.resolve(runtime, manifest.runtimes.node.args_prefix[0])), "..");
const npm = path.join(npmRoot, "bin/npm-cli.js");
const npx = path.join(npmRoot, "bin/npx-cli.js");
const guard = path.join(npmRoot, "pupu/crypto-guard.cjs");
const requireNpm = createRequire(path.join(npmRoot, "package.json"));
assert.equal(await fs.realpath(process.execPath), await fs.realpath(node), "Run this suite with the selected bundled Node executable");
const tar = requireNpm("tar");
const ssri = requireNpm("ssri");
const pacote = requireNpm("pacote");
const semver = requireNpm("semver");
const semverPath = requireNpm.resolve("semver/package.json");
assert.equal(await fs.realpath(semverPath), await fs.realpath(path.join(npmRoot, "node_modules/semver/package.json")));
assert.equal(JSON.parse(await fs.readFile(semverPath, "utf8")).version, "7.8.6");
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "pupu-npm-security-"));
const config = path.join(scratch, "empty.npmrc");
const globalConfig = path.join(scratch, "empty-global.npmrc");
await fs.writeFile(config, "");
await fs.writeFile(globalConfig, "");
const env = {
  ...process.env,
  PATH: path.dirname(node) + path.delimiter + (process.env.PATH || ""),
  NODE_OPTIONS: "--require " + JSON.stringify(guard),
  NPM_CONFIG_USERCONFIG: config,
  NPM_CONFIG_GLOBALCONFIG: globalConfig,
  NPM_CONFIG_CACHE: path.join(scratch, "cache"),
  npm_config_cache: path.join(scratch, "cache"),
  NPM_CONFIG_AUDIT: "false",
  NPM_CONFIG_FUND: "false",
  NPM_CONFIG_UPDATE_NOTIFIER: "false",
};
const run = async (args, options = {}) => execute(node, args, {
  cwd: scratch, env, timeout: 60_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, ...options,
});
after(async () => {
  // npm's content cache contains read-only files, including on Windows.
  const writable = async (dir) => {
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name);
      if (item.isDirectory()) await writable(file);
      else if (item.isFile()) await fs.chmod(file, 0o600);
    }
  };
  await writable(scratch);
  await fs.rm(scratch, { recursive: true, force: true });
});

const PROBE = String.raw`#!/usr/bin/env node
'use strict'
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const tls = require('node:tls')
const fs = require('node:fs')
const v8 = require('node:v8')
;(async () => {
  const guard = fs.realpathSync(process.env.PUPU_PROBE_GUARD)
  assert.equal(require.cache[guard]?.exports.policy, 'pupu-node-restricted-crypto-v1')
  const esm = await import('node:crypto')
  const { Worker } = require('node:worker_threads')
  const worker = new Worker("const { parentPort }=require('node:worker_threads'); const c=require('node:crypto'); try { c.createCipheriv('aes-128-gcm-siv',Buffer.alloc(16),Buffer.alloc(12)); parentPort.postMessage('unsafe'); } catch(e) { parentPort.postMessage(e.code); }", { eval: true })
  assert.equal(await new Promise((resolve,reject) => { worker.once('message',resolve); worker.once('error',reject) }), 'ERR_PUPU_UNSAFE_CRYPTO')
  await worker.terminate()
  const check = fn => assert.throws(fn, { code: 'ERR_PUPU_UNSAFE_CRYPTO' })
  let blocked = 0
  for (const name of ['Cipheriv', 'Decipheriv', 'createCipheriv', 'createDecipheriv']) {
    for (const spelling of ['aes-128-gcm-siv', 'AES-128-GCM-SIV', 'aes-128-gcm-siv\0suffix']) {
      const args = [spelling, Buffer.alloc(16), Buffer.alloc(12)]
      check(() => crypto[name](...args)); blocked++
      check(() => Reflect.construct(crypto[name], args)); blocked++
      if (crypto[name].prototype?.constructor) {
        check(() => crypto[name].prototype.constructor(...args)); blocked++
      }
      check(() => esm[name](...args)); blocked++
    }
  }
  const key = Buffer.alloc(16)
  const iv = Buffer.alloc(12)
  const enc = crypto.createCipheriv('aes-128-gcm', key, iv)
  enc.setAAD(Buffer.from('public aad'))
  const ciphertext = Buffer.concat([enc.update('public fixture'), enc.final()])
  const dec = crypto.createDecipheriv('aes-128-gcm', key, iv)
  dec.setAAD(Buffer.from('public aad')); dec.setAuthTag(enc.getAuthTag())
  assert.equal(Buffer.concat([dec.update(ciphertext), dec.final()]).toString(), 'public fixture')
  const bad = crypto.createDecipheriv('aes-128-gcm', key, iv)
  bad.setAAD(Buffer.from('changed aad')); bad.setAuthTag(enc.getAuthTag())
  bad.update(ciphertext); assert.throws(() => bad.final())
  class ChildCipher extends crypto.Cipheriv {
    constructor() { super('aes-128-gcm', key, iv) }
  }
  const child = new ChildCipher()
  assert.ok(child instanceof ChildCipher && child instanceof crypto.Cipheriv)
  child.final()
  for (const ciphers of ['SUITEB128', 'SUITEB128ONLY', 'SUITEB128C2', 'SUITEB192']) {
    check(() => tls.createSecureContext({ ciphers })); blocked++
    check(() => tls.createSecureContext().context.setCiphers(ciphers)); blocked++
  }
  assert.ok(tls.createSecureContext({ ciphers: 'DEFAULT' }))
  assert.equal(crypto.getCipherInfo('aes-128-gcm-siv'), undefined)
  assert.equal(crypto.getCiphers().some(name => /gcm-siv/i.test(name)), false)
  console.log(JSON.stringify({
    pid: process.pid, executable: process.execPath, architecture: process.arch,
    node: process.version, openssl: process.versions.openssl, guard,
    guard_sha256: crypto.createHash('sha256').update(fs.readFileSync(guard)).digest('hex'),
    blocked, normal_aes_gcm: true, tampered_aad_rejected: true,
    heap_limit: v8.getHeapStatistics().heap_size_limit,
  }))
})().catch(error => { console.error(error); process.exitCode = 1 })
`;

const packageRoot = path.join(scratch, "fixture");
const output = path.join(scratch, "packed");
await fs.mkdir(path.join(packageRoot, "bin"), { recursive: true });
await fs.mkdir(output);
await fs.writeFile(path.join(packageRoot, "package.json"), JSON.stringify({
  name: "pupu-security-fixture", version: "1.0.0", bin: { "pupu-security-fixture": "bin/probe.cjs" },
}));
await fs.writeFile(path.join(packageRoot, "bin/probe.cjs"), PROBE, { mode: 0o755 });
await fs.writeFile(path.join(packageRoot, "bom.txt"), "\ufeffpublic BOM fixture");
const unicode = "目录".repeat(40) + "/public.txt";
await fs.mkdir(path.dirname(path.join(packageRoot, unicode)), { recursive: true });
await fs.writeFile(path.join(packageRoot, unicode), "public unicode fixture");
let packed;

test("actual curated npm packs complete Unicode/PAX metadata and executable files", async () => {
  assert.equal(JSON.parse(await fs.readFile(path.join(npmRoot, "node_modules/tar/package.json"))).version, "8.1.2");
  const result = await run([npm, "pack", packageRoot, "--ignore-scripts", "--json", "--pack-destination", output]);
  const info = JSON.parse(result.stdout)[0];
  assert.ok(info.files.some(file => file.path === unicode));
  assert.ok(info.files.some(file => file.path === "bom.txt"));
  packed = path.join(output, info.filename);
  assert.ok((await fs.stat(packed)).size > 0);
});

test("actual npx server child retains the guard through npm node-options configuration", async () => {
  const result = await run([npx, "--offline", "--yes", "--node-options=--max-old-space-size=128",
    "--package", packageRoot, "pupu-security-fixture"], { env: { ...env, PUPU_PROBE_GUARD: guard } });
  const proof = JSON.parse(result.stdout);
  assert.ok(proof.blocked >= 40);
  assert.equal(proof.normal_aes_gcm, true);
  const direct = await run(["--max-old-space-size=128", "-p", "require('node:v8').getHeapStatistics().heap_size_limit"]);
  assert.equal(proof.heap_limit, Number(direct.stdout.trim()), "npm must preserve the requested Node memory option");
  assert.equal(await fs.realpath(proof.executable), await fs.realpath(node));
  assert.equal(proof.architecture, manifest.target.split("-").at(-1));
  const evidence = process.env.PUPU_TEST_EVIDENCE_DIR;
  if (evidence) {
    await fs.mkdir(evidence, { recursive: true });
    await fs.writeFile(path.join(evidence, "actual-npx-server-child.json"), JSON.stringify(proof, null, 2) + "\n");
  }
});

test("the proof fails without the actual preload", async () => {
  const unguarded = { ...env, PUPU_PROBE_GUARD: guard };
  delete unguarded.NODE_OPTIONS;
  await assert.rejects(run([path.join(packageRoot, "bin/probe.cjs")], { env: unguarded }));
});

test("real pacote extraction preserves complete files and integrity failure waits for cleanup", async () => {
  const item = await buffer(tar.create({ cwd: packageRoot, prefix: "package/", portable: true }, ["."]));
  const payload = Buffer.concat([item, Buffer.alloc(128 * 1024, 0x61)]);
  const file = path.join(scratch, "trailing.tar");
  await fs.writeFile(file, payload);
  const integrity = ssri.fromData(payload, { algorithms: ["sha512"] }).toString();
  const good = path.join(scratch, "extracted-good");
  await pacote.extract(file, good, { integrity, cache: path.join(scratch, "pacote-good") });
  assert.equal(await fs.readFile(path.join(good, "bom.txt"), "utf8"), "\ufeffpublic BOM fixture");
  assert.equal(await fs.readFile(path.join(good, unicode), "utf8"), "public unicode fixture");
  const bad = path.join(scratch, "extracted-bad");
  await assert.rejects(pacote.extract(file, bad, {
    integrity: ssri.fromData(Buffer.from("wrong public data"), { algorithms: ["sha512"] }).toString(),
    cache: path.join(scratch, "pacote-bad"),
  }), (error) => error.code === "EINTEGRITY");
  await fs.rm(bad, { recursive: true, force: true });
  await new Promise((resolve) => setTimeout(resolve, 100));
  await assert.rejects(fs.access(bad));
});

test("libnpmdiff awaits selected entry bodies and preserves the BOM", async () => {
  assert.ok(packed);
  const read = requireNpm("./node_modules/libnpmdiff/lib/untar.js");
  const result = await read([{ item: await fs.readFile(packed), prefix: "a/" }], { diffFiles: ["bom.txt"] });
  assert.deepEqual([...result.files], ["bom.txt"]);
  assert.equal(result.refs.get("a/bom.txt").content, "\ufeffpublic BOM fixture");
});

test("libnpmdiff creates real installed-node_modules tarballs without prepare effects", async () => {
  const installed = path.join(scratch, "node_modules/pupu-installed-fixture");
  await fs.mkdir(path.dirname(installed), { recursive: true });
  await fs.cp(packageRoot, installed, { recursive: true });
  const metadata = JSON.parse(await fs.readFile(path.join(installed, "package.json"), "utf8"));
  metadata.scripts = { prepare: "node -e \"require('fs').writeFileSync('UNEXPECTED_PREPARE','bad')\"" };
  await fs.writeFile(path.join(installed, "package.json"), JSON.stringify(metadata));
  const tarball = requireNpm("./node_modules/libnpmdiff/lib/tarball.js");
  const bytes = await tarball({ ...metadata, _resolved: installed }, { where: scratch });
  const read = requireNpm("./node_modules/libnpmdiff/lib/untar.js");
  const result = await read([{ item: bytes, prefix: "a/" }], { diffFiles: ["bom.txt"] });
  assert.equal(result.refs.get("a/bom.txt").content, "\ufeffpublic BOM fixture");
  await assert.rejects(fs.access(path.join(installed, "UNEXPECTED_PREPARE")));
});

test("actual npm stage download parses the complete tar manifest", async () => {
  assert.ok(packed);
  const bytes = await fs.readFile(packed);
  const id = "6d933b68-c58a-4c93-8f75-0c7ff5e1f5dc";
  const server = http.createServer((request, response) => {
    if (request.url === `/-/stage/${id}/tarball`) response.end(bytes);
    else { response.statusCode = 404; response.end(); }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run([npm, "stage", "download", id, "--json", `--registry=http://127.0.0.1:${server.address().port}`], {
      env: { ...env, HTTP_PROXY: "", HTTPS_PROXY: "", ALL_PROXY: "", NO_PROXY: "127.0.0.1" },
    });
    assert.deepEqual(await fs.readFile(path.join(scratch, `pupu-security-fixture-1.0.0-${id}.tgz`)), bytes);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("the actual bundled dependency graph contains no known npm advisories", async () => {
  const inventory = [];
  const walk = async (dir) => {
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name);
      if (item.isDirectory()) await walk(file);
      else if (item.name === "package.json") {
        const metadata = JSON.parse(await fs.readFile(file, "utf8"));
        if (metadata.name && metadata.version) inventory.push({ name: metadata.name, version: metadata.version, path: path.relative(npmRoot, file) });
      }
    }
  };
  await walk(npmRoot);
  const body = Object.create(null);
  for (const item of inventory) {
    body[item.name] ??= [];
    if (!body[item.name].includes(item.version)) body[item.name].push(item.version);
  }
  let response;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      response = await fetch("https://registry.npmjs.org/-/npm/v1/security/advisories/bulk", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
      });
      if (response.ok) break;
    } catch (error) {
      if (attempt === 2) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
  }
  assert.ok(response?.ok, "The advisory source must be available; an unavailable read is not a PASS");
  const advisories = await response.json();
  const affected = inventory.flatMap((item) => (advisories[item.name] || [])
    .filter((advisory) => semver.satisfies(item.version, advisory.vulnerable_versions, { includePrerelease: true }))
    .map((advisory) => ({ ...item, advisory })));
  const evidence = process.env.PUPU_TEST_EVIDENCE_DIR;
  if (evidence) {
    await fs.mkdir(evidence, { recursive: true });
    await fs.writeFile(path.join(evidence, "bundled-npm-advisories.json"), JSON.stringify({ inventory, advisories, affected }, null, 2) + "\n");
  }
  assert.deepEqual(affected, []);
});

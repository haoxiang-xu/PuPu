import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { PassThrough, Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import zlib from "node:zlib";
import test from "node:test";

const require = createRequire(import.meta.url);
const bundled = process.env.PUPU_TEST_CURATED_MCP_ROOT;
const runtimeManifest = bundled && JSON.parse(fs.readFileSync(path.join(bundled, "manifest.json")));
const dependencyRequire = bundled ? createRequire(path.resolve(bundled, path.dirname(runtimeManifest.runtimes.node.args_prefix[0]), "../package.json")) : require;
const tar = dependencyRequire("tar");
const gypRequire = createRequire(dependencyRequire.resolve("node-gyp/package.json"));
const compatibleTar = bundled ? dependencyRequire("./pupu/tar-node-stream.cjs") : gypRequire("tar");
const run = promisify(execFile);

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-node-gyp-tar-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const version = "24.22.1";
  const source = path.join(root, `node-v${version}`);
  fs.mkdirSync(path.join(source, "include/node"), { recursive: true });
  fs.writeFileSync(path.join(source, "include/node/node.h"), "/* public test header */\n");
  const archive = path.join(root, "headers.tar");
  await tar.create({ cwd: root, file: archive }, [path.basename(source)]);
  return { root, version, archive: fs.readFileSync(archive) };
}

test("the real locked node-gyp resolves the first-party bridge over patched tar", () => {
  if (bundled) {
    // The actual bundled install.js explicitly selects the same bridge.
    assert.match(fs.readFileSync(gypRequire.resolve("./lib/install.js"), "utf8"), /require\('\.\.\/\.\.\/\.\.\/pupu\/tar-node-stream\.cjs'\)/);
    assert.equal(compatibleTar.Parser, tar.Parser);
  } else {
    assert.match(fs.realpathSync(gypRequire.resolve("tar")), /scripts[/\\]vendor[/\\]node-gyp-tar[/\\]index\.cjs$/);
    assert.equal(compatibleTar.Parser, require("@pupu/patched-tar").Parser);
  }
});

test("stream extraction drains trailing response bytes before SHA completion", async (t) => {
  const f = await fixture(t);
  const bytes = zlib.gzipSync(Buffer.concat([f.archive, crypto.randomBytes(256 * 1024)]));
  const expected = crypto.createHash("sha256").update(bytes).digest("hex");
  const hash = crypto.createHash("sha256");
  const destination = path.join(f.root, "out");
  fs.mkdirSync(destination);
  const chunks = Array.from({ length: Math.ceil(bytes.length / 31) }, (_, i) => bytes.subarray(i * 31, (i + 1) * 31));
  await pipeline(Readable.from(chunks), new Transform({
    transform(chunk, _encoding, callback) { hash.update(chunk); callback(null, chunk); },
  }), compatibleTar.extract({ cwd: destination, strip: 1 }));
  assert.equal(hash.digest("hex"), expected);
  assert.equal(fs.readFileSync(path.join(destination, "include/node/node.h"), "utf8"), "/* public test header */\n");
});

test("upstream failure waits for pending extraction before cleanup may run", async (t) => {
  const f = await fixture(t);
  const destination = path.join(f.root, "out");
  fs.mkdirSync(destination);
  let entered;
  const entryStarted = new Promise((resolve) => { entered = resolve; });
  let release;
  const barrier = new Promise((resolve) => { release = resolve; });
  const source = new PassThrough();
  let settled = false;
  const pending = pipeline(source, compatibleTar.extract({
    cwd: destination,
    async onEntry() { entered(); await barrier; },
  })).finally(() => { settled = true; });
  const rejected = assert.rejects(pending, /upstream stopped/);
  source.write(f.archive);
  await entryStarted;
  source.destroy(new Error("upstream stopped"));
  await new Promise(setImmediate);
  assert.equal(settled, false, "cleanup must wait for tar's active work");
  release();
  await rejected;
  fs.rmSync(destination, { recursive: true });
  await new Promise(setImmediate);
  assert.equal(fs.existsSync(destination), false);
});

test("the bridge rejects a truncated archive instead of completing a partial header install", async (t) => {
  const f = await fixture(t);
  const destination = path.join(f.root, "out");
  fs.mkdirSync(destination);
  const parser = new tar.Parser({ strict: true });
  parser.push(f.archive);
  let event;
  let bodyOffset;
  while ((event = parser.next())) {
    if (event.type === "entry" && event.entry.path.endsWith("/node.h")) {
      bodyOffset = parser.offset;
      break;
    }
  }
  assert.equal(typeof bodyOffset, "number");
  await assert.rejects(pipeline(Readable.from([f.archive.subarray(0, bodyOffset + 3)]),
    compatibleTar.extract({ cwd: destination, strict: true })), /TAR_BAD_ARCHIVE|Truncated|truncated/);
});

for (const correctChecksum of [true, false]) {
  test(`actual node-gyp header download preserves checksum enforcement (${correctChecksum})`, { skip: process.platform === "win32" }, async (t) => {
    const f = await fixture(t);
    const filename = `node-v${f.version}-headers.tar.gz`;
    const bytes = zlib.gzipSync(Buffer.concat([f.archive, crypto.randomBytes(128 * 1024)]));
    const digest = correctChecksum ? crypto.createHash("sha256").update(bytes).digest("hex") : "0".repeat(64);
    const server = http.createServer((request, response) => {
      if (request.url.endsWith("SHASUMS256.txt")) response.end(`${digest}  ${filename}\n`);
      else if (request.url.endsWith(filename)) response.end(bytes);
      else { response.statusCode = 404; response.end(); }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const devDir = path.join(f.root, "devdir");
    const command = run(process.execPath, [dependencyRequire.resolve("node-gyp/bin/node-gyp.js"), "install", f.version,
      `--devdir=${devDir}`, `--dist-url=http://127.0.0.1:${server.address().port}`], {
      timeout: 20_000,
      env: { ...process.env, HTTP_PROXY: "", HTTPS_PROXY: "", ALL_PROXY: "", NO_PROXY: "127.0.0.1", npm_config_nodedir: "" },
    });
    if (correctChecksum) {
      await command;
      assert.equal(fs.readFileSync(path.join(devDir, f.version, "include/node/node.h"), "utf8"), "/* public test header */\n");
    } else {
      await assert.rejects(command, /checksum|Command failed/);
      assert.equal(fs.existsSync(path.join(devDir, f.version)), false);
    }
  });
}

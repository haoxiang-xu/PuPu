// Explicit downstream adaptations for the checksum-pinned npm 11.21.1 payload.
// Each input file is checked before editing; a different upstream needs review.
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const NODE_SECURITY_POLICY = "pupu-node-restricted-crypto-v1";
const SECURITY_PACKAGES = [
  { key: "semver", name: "semver", base: "7.8.5" },
  { key: "tar", name: "tar", base: "7.5.22" },
  { key: "glob", name: "glob", base: "13.0.6" },
  { key: "minimatch", name: "minimatch", base: "10.2.5" },
  { key: "undici", name: "undici", base: "6.29.0" },
  { key: "path_scurry", name: "path-scurry", base: "2.0.2" },
  { key: "nonrecursive_glob_match", name: "@isaacs/nonrecursive-glob-match" },
];

const BASE_FILES = {
  "lib/utils/tar.js": "6d53ea7bf72553d9b96ab41eb2cbe7f2012ad786798f9f850dde9a1618e74fff",
  "lib/commands/stage/download.js": "2db24308b3221cb1a0260c654961727c648c4490d8910c0c10c1f4c24e0546c5",
  "node_modules/libnpmdiff/lib/untar.js": "945beeab5e36f3f0097570fb52767e51b1dd0fb5b214c32ac3028f71ea37a9f2",
  "node_modules/libnpmdiff/lib/tarball.js": "ff15dbdd5bacdeff5500c6ef220808958e59a04af45e39d584c21743a53b9ea0",
  "node_modules/pacote/lib/dir.js": "185f5bc3ec548b1a6adfe963e4ed2275159e3654b6ca0d136a45671bf642c0df",
  "node_modules/pacote/lib/fetcher.js": "97dbf9a402ad3329c517aa35928da4c115a2e3a77b51f513729a8e253ee1144a",
  "node_modules/node-gyp/lib/install.js": "f0a0017fec48692a8eb8922b6eaff8d12f4a4eb1af4e42f23efa3e8797dff2c3",
  "node_modules/@npmcli/run-script/lib/make-spawn-args.js": "d1647624f0ce227e5cff1c4570f3e754e0eaaf08041db354102ec2bdbbd721df",
};
const digest = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

function replaceOne(text, before, after) {
  if (text.split(before).length !== 2) throw new Error("Unexpected npm adaptation anchor");
  return text.replace(before, after);
}

function replaceRegion(text, begin, end, replacement) {
  if (text.split(begin).length !== 2 || text.split(end).length !== 2) {
    throw new Error("Unexpected npm adaptation region");
  }
  const start = text.indexOf(begin);
  const finish = text.indexOf(end, start + begin.length);
  if (finish < 0) throw new Error("Unordered npm adaptation region");
  return text.slice(0, start) + replacement + text.slice(finish);
}

const MANIFEST_METHOD = String.raw`  async #readManifestFromTarball (tarballData) {
    let manifestJson
    await tar.list({
      input: tarballData,
      async onEntry (entry) {
        if (entry.path === 'package/package.json') {
          manifestJson = JSON.parse(Buffer.from(await entry.bytes()).toString('utf8'))
        }
      },
    })
    if (!manifestJson) {
      throw new Error('Could not read package.json from tarball')
    }
    return manifestJson
  }
`;

const UNTAR = String.raw`const untar = async ({ files, refs }, { filterFiles, item, prefix }) => {
  await tar.list({
    input: item,
    filter: (path, entry) => {
      const fileMatch = () =>
        (!filterFiles.length ||
          filterFiles.some(f => {
            const pattern = normalizeMatch(f)
            return minimatch(
              normalizeMatch(path),
              '{package/,}' + pattern,
              { matchBase: pattern.startsWith('*') }
            )
          }))
      const folderMatch = () =>
        filterFiles.some(f =>
          normalizeMatch(path).startsWith(normalizeMatch(f)) ||
          normalizeMatch(path).startsWith('package/' + normalizeMatch(f)))
      return entry.type === 'File' && (fileMatch() || folderMatch())
    },
    async onEntry (entry) {
      const key = entry.path.replace(/^[^/]+\/?/, '')
      files.add(key)
      let content
      try {
        content = entry.bytes()
      } catch (e) {
        throw Object.assign(new Error('failed to read files'), { code: 'EDIFFUNTAR' })
      }
      refs.set(prefix + key, {
        content: Buffer.from(await content),
        mode: '100' + entry.mode.toString(8),
      })
    },
  })
}
`;

const EXTRACT = String.raw`  async #extract (dest, tarball) {
    const extractor = tar.x(this.#tarxOptions({ cwd: dest }))
    try {
      await pipeline(tarball, extractor)
    } catch (er) {
      log.warn('tar', er.message)
      log.silly('tar', er)
      throw er
    }
    return {
      resolved: this.resolved,
      integrity: this.integrity && String(this.integrity),
      from: this.from,
    }
  }
`;

async function adaptNpmToTar8(npmRoot) {
  const changes = [];
  const edit = async (relative, transform) => {
    const file = path.join(npmRoot, relative);
    const before = await fs.readFile(file);
    if (digest(before) !== BASE_FILES[relative]) throw new Error("Unexpected npm source: " + relative);
    const after = transform(before.toString("utf8"));
    if (after === before.toString("utf8")) throw new Error("Empty npm adaptation: " + relative);
    await fs.writeFile(file, after);
    changes.push({ path: relative, before_sha256: digest(before), after_sha256: digest(after) });
  };

  await edit("lib/utils/tar.js", (text) => {
    text = replaceOne(text, "  const stream = tar.t({", "  await tar.list({\n    input: tarball,");
    text = replaceOne(text, "    onentry (entry) {", "    onEntry (entry) {");
    return replaceOne(text, "  stream.end(tarball)\n", "");
  });
  await edit("lib/commands/stage/download.js", (text) =>
    replaceRegion(text, "  async #readManifestFromTarball (tarballData) {",
      "\n}\n\nmodule.exports = StageDownload", MANIFEST_METHOD));
  await edit("node_modules/libnpmdiff/lib/untar.js", (text) => {
    text = replaceRegion(text, "const untar = ({ files, refs },",
      "\nconst readTarballs", UNTAR);
    return replaceOne(text, "    untar({", "    await untar({");
  });
  await edit("node_modules/libnpmdiff/lib/tarball.js", (text) => {
    text = replaceOne(text, "const tar = require('tar')",
      "const tar = require('tar')\nconst { buffer } = require('node:stream/consumers')");
    return replaceOne(text, "tar.c(tarCreateOptions(manifest), files).concat()",
      "buffer(tar.c(tarCreateOptions(manifest), files))");
  });
  await edit("node_modules/pacote/lib/dir.js", (text) => {
    text = replaceOne(text, "const tar = require('tar')",
      "const tar = require('tar')\nconst { Readable } = require('node:stream')\nconst { pipeline } = require('node:stream/promises')");
    return replaceOne(text,
      ".then(files => tar.c(tarCreateOptions(this.package), files)\n        .on('error', er => stream.emit('error', er)).pipe(stream))\n      .catch(er => stream.emit('error', er))",
      ".then(files => pipeline(Readable.fromWeb(tar.c(tarCreateOptions(this.package), files)), stream))\n      .catch(er => { if (!stream.destroyed) stream.destroy(er) })");
  });
  await edit("node_modules/pacote/lib/fetcher.js", (text) => {
    text = replaceOne(text, "const tar = require('tar')",
      "const tar = require('../../../pupu/tar-node-stream.cjs')\nconst { pipeline } = require('node:stream/promises')");
    return replaceRegion(text, "  #extract (dest, tarball) {",
      "\n  // always ensure that entries", EXTRACT);
  });
  await edit("node_modules/node-gyp/lib/install.js", (text) =>
    replaceOne(text, "const tar = require('tar')", "const tar = require('../../../pupu/tar-node-stream.cjs')"));
  await edit("node_modules/@npmcli/run-script/lib/make-spawn-args.js", (text) =>
    replaceOne(text, "  const spawnOpts = {",
      "  const security = require('../../../../pupu/crypto-guard.cjs')\n" +
      "  spawnEnv.NODE_OPTIONS = security.nodeOptions(spawnEnv.NODE_OPTIONS)\n\n  const spawnOpts = {"));
  return changes;
}

async function updateDependencySelectors(npmRoot, versions, files) {
  for (const relative of files) {
    if (relative !== "package.json" && !relative.endsWith("/package.json")) continue;
    const file = path.join(npmRoot, relative);
    const metadata = JSON.parse(await fs.readFile(file, "utf8"));
    let changed = false;
    for (const field of ["dependencies", "optionalDependencies"]) {
      for (const name of Object.keys(metadata[field] || {})) {
        if (versions[name] && metadata[field][name] !== "^" + versions[name]) {
          metadata[field][name] = "^" + versions[name];
          changed = true;
        }
      }
    }
    if (changed) await fs.writeFile(file, JSON.stringify(metadata, null, 2) + "\n");
  }
}

module.exports = { NODE_SECURITY_POLICY, SECURITY_PACKAGES, adaptNpmToTar8, updateDependencySelectors };

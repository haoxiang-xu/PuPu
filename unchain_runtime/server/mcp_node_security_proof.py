"""Offline proof through the production managed-npx resolver and a real child."""
from __future__ import annotations

import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile

from mcp_managed_runtime import NODE_SECURITY_GUARD_SHA256, resolve_managed_stdio_runtime


PROBE = r"""#!/usr/bin/env node
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const tls = require('node:tls')
const guard = fs.realpathSync(process.env.PUPU_PROBE_GUARD)
assert.equal(require.cache[guard]?.exports.policy, 'pupu-node-restricted-crypto-v1')
for (const name of ['Cipheriv', 'Decipheriv', 'createCipheriv', 'createDecipheriv']) {
  const args = ['aes-128-gcm-siv', Buffer.alloc(16), Buffer.alloc(12)]
  assert.throws(() => crypto[name](...args), { code: 'ERR_PUPU_UNSAFE_CRYPTO' })
  assert.throws(() => Reflect.construct(crypto[name], args), { code: 'ERR_PUPU_UNSAFE_CRYPTO' })
}
assert.throws(() => tls.createSecureContext({ ciphers: 'SUITEB128' }), { code: 'ERR_PUPU_UNSAFE_CRYPTO' })
assert.ok(tls.createSecureContext({ ciphers: 'DEFAULT' }))
const key = Buffer.alloc(16), iv = Buffer.alloc(12)
const enc = crypto.createCipheriv('aes-128-gcm', key, iv)
const ciphertext = Buffer.concat([enc.update('public fixture'), enc.final()])
const dec = crypto.createDecipheriv('aes-128-gcm', key, iv)
dec.setAuthTag(enc.getAuthTag())
assert.equal(Buffer.concat([dec.update(ciphertext), dec.final()]).toString(), 'public fixture')
console.log(JSON.stringify({ pid: process.pid, executable: fs.realpathSync(process.execPath),
  architecture: process.arch, node: process.version, openssl: process.versions.openssl,
  guard, guard_sha256: crypto.createHash('sha256').update(fs.readFileSync(guard)).digest('hex'),
  policy: require.cache[guard].exports.policy, restricted_crypto_rejected: true, normal_aes_gcm: true }))
"""


def main(runtime_dir: str) -> int:
    from unchain._crypto_runtime import crypto_runtime_proof

    runtime = Path(runtime_dir).resolve(strict=True)
    # No ambient npm configuration, credentials, source overrides or app state.
    with tempfile.TemporaryDirectory(prefix="pupu-mcp-node-proof-") as temporary:
        scratch = Path(temporary)
        package = scratch / "fixture"
        package.mkdir()
        (package / "package.json").write_text(json.dumps({
            "name": "pupu-offline-node-proof", "version": "1.0.0",
            "bin": {"pupu-offline-node-proof": "probe.cjs"},
        }), encoding="utf-8")
        script = package / "probe.cjs"
        script.write_text(PROBE, encoding="utf-8")
        script.chmod(0o755)
        for name in ("user.npmrc", "global.npmrc"):
            (scratch / name).write_text("", encoding="utf-8")
        controlled = {key: value for key, value in os.environ.items()
                      if key.upper() in {"PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT",
                                         "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL"}}
        controlled["PUPU_MCP_RUNTIME_DIR"] = str(runtime)
        settings = {
            "NPM_CONFIG_USERCONFIG": str(scratch / "user.npmrc"),
            "NPM_CONFIG_GLOBALCONFIG": str(scratch / "global.npmrc"),
            "NPM_CONFIG_AUDIT": "false", "NPM_CONFIG_FUND": "false",
        }
        previous = dict(os.environ)
        try:
            os.environ.clear()
            os.environ.update(controlled)
            resolved = resolve_managed_stdio_runtime("npx", settings, data_dir=scratch / "data")
        finally:
            os.environ.clear()
            os.environ.update(previous)
        environment = {**controlled, **settings, **resolved["managed_env"], **resolved["ephemeral_env"]}
        # This is the actual validated first-party resource selected by _node_env.
        guard = json.loads(resolved["managed_env"]["NODE_OPTIONS"].removeprefix("--require "))
        environment["PUPU_PROBE_GUARD"] = guard
        args = [resolved["command"], *resolved["args_prefix"], "--offline", "--yes",
                "--node-options=--max-old-space-size=128", "--package", str(package), "pupu-offline-node-proof"]
        with subprocess.Popen(args, cwd=scratch, env=environment, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, text=True, start_new_session=os.name != "nt") as child:
            try:
                stdout, stderr = child.communicate(timeout=45)
            except BaseException:
                if os.name == "nt":
                    subprocess.run(["taskkill", "/PID", str(child.pid), "/T", "/F"],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
                else:
                    try:
                        os.killpg(child.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                child.communicate(timeout=5)
                raise
            if child.returncode:
                raise subprocess.CalledProcessError(child.returncode, args, stdout, stderr)
        proof = json.loads(stdout)
        if proof["executable"] != str(Path(resolved["command"]).resolve(strict=True)):
            raise RuntimeError("MCP child selected a different Node executable")
        if proof["guard_sha256"] != NODE_SECURITY_GUARD_SHA256:
            raise RuntimeError("MCP child loaded a different security guard")
        result = {
            "schema": "pupu.mcp-node-security-proof.v1",
            "resolver_origin": str(Path(__import__("mcp_managed_runtime").__file__).resolve()),
            "runtime_root": str(runtime), "node_child": proof,
            "consumer": crypto_runtime_proof(),
        }
        print(json.dumps(result, sort_keys=True))
    return 0

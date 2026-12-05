import io
import hashlib
import json
import os
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SERVER_ROOT = Path(__file__).resolve().parents[1]
if str(SERVER_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVER_ROOT))

import mcp_managed_runtime  # noqa: E402
from mcp_managed_runtime import (  # noqa: E402
    McpManagedRuntimeError,
    resolve_managed_stdio_runtime,
)


class ManagedMcpRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.data_dir = Path(self.tmpdir.name)
        self.runtime_root = self.data_dir / "mcp_runtime"
        self.env_patcher = mock.patch.dict(
            os.environ,
            {mcp_managed_runtime.BUNDLED_RUNTIME_DIR_ENV: ""},
        )
        self.env_patcher.start()

    def tearDown(self):
        self.env_patcher.stop()
        self.tmpdir.cleanup()

    def _write_manifest_runtime(self, kind, command_name):
        bin_dir = self.runtime_root / "runtimes" / kind / "bin"
        bin_dir.mkdir(parents=True, exist_ok=True)
        command_path = bin_dir / command_name
        command_path.write_text("#!/bin/sh\n", encoding="utf-8")
        command_path.chmod(0o755)
        manifest = {
            kind: {
                "kind": kind,
                "version": "test-version",
                "command": str(command_path),
                "bin_dir": str(bin_dir),
                "source": "test",
            }
        }
        self.runtime_root.mkdir(parents=True, exist_ok=True)
        (self.runtime_root / "manifest.json").write_text(
            json.dumps(manifest),
            encoding="utf-8",
        )
        return command_path

    def _write_bundled_runtime(self, target="darwin-arm64"):
        bundle_root = self.data_dir / "bundled-runtime"
        node_command = bundle_root / "node" / "bin" / "node"
        npx_cli = (
            bundle_root
            / "node"
            / "lib"
            / "node_modules"
            / "npm"
            / "bin"
            / "npx-cli.js"
        )
        uv_command = bundle_root / "uv" / "uvx"
        python_command = bundle_root / "python" / "bin" / "python3"
        python_bootstrap = bundle_root / "python_bootstrap"
        for path in (node_command, npx_cli, uv_command, python_command):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("fixture", encoding="utf-8")
            path.chmod(0o755)
        guard = npx_cli.parent.parent / "pupu" / "crypto-guard.cjs"
        guard.parent.mkdir(parents=True)
        guard.write_bytes((SERVER_ROOT.parents[1] / "scripts/vendor/mcp-node-security/crypto-guard.cjs").read_bytes())
        python_bootstrap.mkdir(parents=True, exist_ok=True)
        (python_bootstrap / "sitecustomize.py").write_text(
            "import truststore\n",
            encoding="utf-8",
        )
        (bundle_root / "manifest.json").write_text(
            json.dumps(
                {
                    "schema_version": 1,
                    "target": target,
                    "runtimes": {
                        "node": {
                            "version": "v24.6.0",
                            "command": "node/bin/node",
                            "bin_dir": "node/bin",
                            "args_prefix": [
                                "node/lib/node_modules/npm/bin/npx-cli.js"
                            ],
                        },
                        "uv": {
                            "version": "0.8.0",
                            "command": "uv/uvx",
                            "bin_dir": "uv",
                            "args_prefix": [],
                        },
                        "python": {
                            "version": "3.12.11",
                            "command": "python/bin/python3",
                            "bin_dir": "python/bin",
                            "bootstrap_dir": "python_bootstrap",
                        },
                    },
                }
            ),
            encoding="utf-8",
        )
        return bundle_root, node_command, npx_cli, uv_command, python_command

    def test_bundled_node_uses_node_cli_and_nonpersistent_network_env(self):
        (
            bundle_root,
            node_command,
            npx_cli,
            _uv_command,
            _python_command,
        ) = self._write_bundled_runtime()
        with (
            mock.patch.dict(
                os.environ,
                {
                    mcp_managed_runtime.BUNDLED_RUNTIME_DIR_ENV: str(bundle_root),
                    "HTTPS_PROXY": "http://user:secret@proxy.test:8080",
                    "SSL_CERT_FILE": "/tmp/admin-ca.pem",
                },
            ),
            mock.patch.object(mcp_managed_runtime.sys, "platform", "darwin"),
            mock.patch.object(
                mcp_managed_runtime.platform,
                "machine",
                return_value="arm64",
            ),
        ):
            result = resolve_managed_stdio_runtime(
                "npx",
                {},
                data_dir=self.data_dir,
            )

        self.assertEqual(result["command"], str(node_command.resolve()))
        self.assertEqual(result["args_prefix"], [str(npx_cli.resolve())])
        self.assertEqual(result["managed_runtime"]["source"], "bundled")
        self.assertEqual(result["managed_runtime"]["source_command"], "npx")
        self.assertEqual(result["managed_env"]["NODE_USE_SYSTEM_CA"], "1")
        self.assertEqual(result["managed_env"]["NODE_USE_ENV_PROXY"], "1")
        self.assertRegex(
            Path(result["managed_env"]["NPM_CONFIG_CACHE"]).as_posix(),
            r"/cache/npm/[a-f0-9]{12}$",
        )
        self.assertNotIn("HTTPS_PROXY", result["managed_env"])
        self.assertNotIn("SSL_CERT_FILE", result["managed_env"])
        self.assertEqual(
            result["ephemeral_env"]["HTTPS_PROXY"],
            "http://user:secret@proxy.test:8080",
        )
        self.assertEqual(
            result["ephemeral_env"]["NODE_EXTRA_CA_CERTS"],
            "/tmp/admin-ca.pem",
        )

    def test_bundled_uv_requires_and_pins_bundled_python(self):
        (
            bundle_root,
            _node_command,
            _npx_cli,
            uv_command,
            python_command,
        ) = self._write_bundled_runtime()
        with (
            mock.patch.dict(
                os.environ,
                {mcp_managed_runtime.BUNDLED_RUNTIME_DIR_ENV: str(bundle_root)},
            ),
            mock.patch.object(mcp_managed_runtime.sys, "platform", "darwin"),
            mock.patch.object(
                mcp_managed_runtime.platform,
                "machine",
                return_value="arm64",
            ),
        ):
            result = resolve_managed_stdio_runtime(
                "uvx",
                {},
                data_dir=self.data_dir,
            )

        self.assertEqual(result["command"], str(uv_command.resolve()))
        self.assertEqual(
            result["managed_env"]["UV_PYTHON"],
            str(python_command.resolve()),
        )
        self.assertEqual(result["managed_env"]["UV_PYTHON_DOWNLOADS"], "never")
        self.assertEqual(result["managed_env"]["UV_SYSTEM_CERTS"], "true")
        self.assertEqual(
            result["managed_env"]["PYTHONPATH"],
            str((bundle_root / "python_bootstrap").resolve()),
        )
        self.assertEqual(result["managed_env"]["PYTHONDONTWRITEBYTECODE"], "1")
        self.assertEqual(result["managed_env"]["PYTHONNOUSERSITE"], "1")

    def test_bundled_uv_maps_explicit_ca_for_python_http_clients(self):
        bundle_root, *_paths = self._write_bundled_runtime()
        with (
            mock.patch.dict(
                os.environ,
                {
                    mcp_managed_runtime.BUNDLED_RUNTIME_DIR_ENV: str(bundle_root),
                    "SSL_CERT_FILE": "/tmp/admin-ca.pem",
                },
            ),
            mock.patch.object(mcp_managed_runtime.sys, "platform", "darwin"),
            mock.patch.object(
                mcp_managed_runtime.platform,
                "machine",
                return_value="arm64",
            ),
        ):
            result = resolve_managed_stdio_runtime(
                "uvx",
                {},
                data_dir=self.data_dir,
            )

        self.assertEqual(
            result["ephemeral_env"]["REQUESTS_CA_BUNDLE"],
            "/tmp/admin-ca.pem",
        )
        self.assertEqual(
            result["ephemeral_env"]["CURL_CA_BUNDLE"],
            "/tmp/admin-ca.pem",
        )
        self.assertEqual(
            result["ephemeral_env"]["PIP_CERT"],
            "/tmp/admin-ca.pem",
        )

    def test_bundled_uv_tool_cache_changes_with_python_runtime_version(self):
        bundle_root, *_paths = self._write_bundled_runtime()
        with (
            mock.patch.dict(
                os.environ,
                {mcp_managed_runtime.BUNDLED_RUNTIME_DIR_ENV: str(bundle_root)},
            ),
            mock.patch.object(mcp_managed_runtime.sys, "platform", "darwin"),
            mock.patch.object(
                mcp_managed_runtime.platform,
                "machine",
                return_value="arm64",
            ),
        ):
            first = resolve_managed_stdio_runtime(
                "uvx",
                {},
                data_dir=self.data_dir,
            )
            manifest_path = bundle_root / "manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["runtimes"]["python"]["version"] = "3.12.12"
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            second = resolve_managed_stdio_runtime(
                "uvx",
                {},
                data_dir=self.data_dir,
            )

        self.assertNotEqual(
            first["managed_env"]["UV_TOOL_DIR"],
            second["managed_env"]["UV_TOOL_DIR"],
        )

    def test_bundled_node_cache_changes_with_runtime_version(self):
        bundle_root, *_paths = self._write_bundled_runtime()
        with (
            mock.patch.dict(
                os.environ,
                {mcp_managed_runtime.BUNDLED_RUNTIME_DIR_ENV: str(bundle_root)},
            ),
            mock.patch.object(mcp_managed_runtime.sys, "platform", "darwin"),
            mock.patch.object(
                mcp_managed_runtime.platform,
                "machine",
                return_value="arm64",
            ),
        ):
            first = resolve_managed_stdio_runtime(
                "npx",
                {},
                data_dir=self.data_dir,
            )
            manifest_path = bundle_root / "manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["runtimes"]["node"]["version"] = "v24.11.2"
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            second = resolve_managed_stdio_runtime(
                "npx",
                {},
                data_dir=self.data_dir,
            )

        self.assertNotEqual(
            first["managed_env"]["NPM_CONFIG_CACHE"],
            second["managed_env"]["NPM_CONFIG_CACHE"],
        )

    def test_packaged_bundle_missing_fails_without_network_fallback(self):
        missing_root = self.data_dir / "missing-bundle"
        with (
            mock.patch.dict(
                os.environ,
                {mcp_managed_runtime.BUNDLED_RUNTIME_DIR_ENV: str(missing_root)},
            ),
            mock.patch.object(mcp_managed_runtime.sys, "platform", "darwin"),
            mock.patch.object(
                mcp_managed_runtime.platform,
                "machine",
                return_value="arm64",
            ),
            mock.patch.object(mcp_managed_runtime, "_install_node_runtime") as install,
        ):
            with self.assertRaises(McpManagedRuntimeError) as ctx:
                resolve_managed_stdio_runtime(
                    "npx",
                    {},
                    data_dir=self.data_dir,
                )

        self.assertEqual(ctx.exception.code, "mcp_runtime_bundle_missing")
        install.assert_not_called()

    def test_bundled_runtime_rejects_wrong_target(self):
        bundle_root, *_paths = self._write_bundled_runtime(
            target="darwin-x64"
        )
        with (
            mock.patch.dict(
                os.environ,
                {mcp_managed_runtime.BUNDLED_RUNTIME_DIR_ENV: str(bundle_root)},
            ),
            mock.patch.object(mcp_managed_runtime.sys, "platform", "darwin"),
            mock.patch.object(
                mcp_managed_runtime.platform,
                "machine",
                return_value="arm64",
            ),
        ):
            with self.assertRaises(McpManagedRuntimeError) as ctx:
                resolve_managed_stdio_runtime(
                    "npx",
                    {},
                    data_dir=self.data_dir,
                )

        self.assertEqual(ctx.exception.code, "mcp_runtime_bundle_invalid")

    def test_bundled_runtime_rejects_unknown_manifest_schema(self):
        bundle_root, *_paths = self._write_bundled_runtime()
        manifest_path = bundle_root / "manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["schema_version"] = 2
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        with (
            mock.patch.dict(
                os.environ,
                {mcp_managed_runtime.BUNDLED_RUNTIME_DIR_ENV: str(bundle_root)},
            ),
            mock.patch.object(mcp_managed_runtime.sys, "platform", "darwin"),
            mock.patch.object(
                mcp_managed_runtime.platform,
                "machine",
                return_value="arm64",
            ),
        ):
            with self.assertRaises(McpManagedRuntimeError) as ctx:
                resolve_managed_stdio_runtime(
                    "npx",
                    {},
                    data_dir=self.data_dir,
                )

        self.assertEqual(ctx.exception.code, "mcp_runtime_bundle_invalid")

    def test_rejects_uncurated_cached_npx_without_network(self):
        command_path = self._write_manifest_runtime("node", "npx")
        for platform_name in ("darwin", "linux", "win32"):
            with self.subTest(platform=platform_name), mock.patch.object(mcp_managed_runtime.sys, "platform", platform_name), mock.patch.object(mcp_managed_runtime, "_download_file") as download:
                with self.assertRaises(McpManagedRuntimeError) as ctx:
                    resolve_managed_stdio_runtime("npx", {}, data_dir=self.data_dir)
                self.assertEqual(ctx.exception.code, "mcp_runtime_security_bundle_required")
                download.assert_not_called()
                self.assertTrue(command_path.exists())

    def test_reuses_manifest_uv_runtime_for_uvx_on_macos(self):
        command_path = self._write_manifest_runtime("uv", "uvx")

        with mock.patch.object(mcp_managed_runtime.sys, "platform", "darwin"):
            result = resolve_managed_stdio_runtime(
                "uvx",
                {},
                data_dir=self.data_dir,
            )

        self.assertEqual(result["command"], str(command_path))
        self.assertEqual(result["managed_runtime"]["kind"], "uv")
        self.assertEqual(
            result["managed_env"]["UV_CACHE_DIR"],
            str(self.runtime_root / "cache" / "uv"),
        )
        self.assertEqual(
            result["managed_env"]["UV_NO_MODIFY_PATH"],
            "1",
        )

    def test_non_macos_keeps_system_command(self):
        with mock.patch.object(mcp_managed_runtime.sys, "platform", "linux"):
            result = resolve_managed_stdio_runtime(
                "uvx",
                {},
                data_dir=self.data_dir,
            )

        self.assertEqual(result["command"], "uvx")
        self.assertEqual(result["managed_env"], {})
        self.assertEqual(result["managed_runtime"], {})

    def test_node_checksum_mismatch_raises_stable_error(self):
        def fake_download(url, path):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"not-the-expected-archive")
            return url

        with (
            mock.patch.object(mcp_managed_runtime.sys, "platform", "darwin"),
            mock.patch.object(mcp_managed_runtime.platform, "machine", return_value="arm64"),
            mock.patch.object(
                mcp_managed_runtime,
                "_read_url_text",
                side_effect=[
                    json.dumps(
                        [
                            {
                                "version": "v24.0.0",
                                "lts": "Krypton",
                                "files": ["osx-arm64-tar"],
                            }
                        ]
                    ),
                    "0" * 64 + "  node-v24.0.0-darwin-arm64.tar.gz\n",
                ],
            ),
            mock.patch.object(mcp_managed_runtime, "_download_file", side_effect=fake_download),
        ):
            with self.assertRaises(McpManagedRuntimeError) as ctx:
                mcp_managed_runtime._install_node_runtime(self.runtime_root, {})

        self.assertEqual(ctx.exception.code, "mcp_runtime_checksum_failed")

    def test_node_security_guard_source_and_both_consumers_agree(self):
        repo = SERVER_ROOT.parents[1]
        guard = repo / "scripts/vendor/mcp-node-security/crypto-guard.cjs"
        actual = hashlib.sha256(guard.read_bytes()).hexdigest()
        pins = json.loads((repo / "unchain_runtime/mcp_runtime_pins.json").read_text())
        self.assertEqual(actual, mcp_managed_runtime.NODE_SECURITY_GUARD_SHA256)
        self.assertEqual(actual, pins["runtimes"]["node"]["curation"]["crypto_guard_sha256"])

    def test_missing_or_changed_bundled_guard_rejects(self):
        bundle, _node, npx, _uv, _python = self._write_bundled_runtime()
        guard = npx.parent.parent / "pupu/crypto-guard.cjs"
        original = guard.read_bytes()
        for value, expected in ((None, "mcp_runtime_security_bundle_required"), (original + b"\n", "mcp_runtime_security_guard_invalid")):
            with self.subTest(expected=expected):
                if value is None:
                    guard.unlink()
                else:
                    guard.write_bytes(value)
                with mock.patch.dict(os.environ, {mcp_managed_runtime.BUNDLED_RUNTIME_DIR_ENV: str(bundle)}), mock.patch.object(mcp_managed_runtime.sys, "platform", "darwin"), mock.patch.object(mcp_managed_runtime.platform, "machine", return_value="arm64"), mock.patch.object(mcp_managed_runtime, "_download_file") as download:
                    with self.assertRaises(McpManagedRuntimeError) as ctx:
                        resolve_managed_stdio_runtime("npx", {}, data_dir=self.data_dir)
                    self.assertEqual(ctx.exception.code, expected)
                    download.assert_not_called()

    def test_node_options_stay_ephemeral_and_keep_the_required_prefix(self):
        bundle, _node, _npx, _uv, _python = self._write_bundled_runtime()
        private = "--conditions=private-fixture-value --max-old-space-size=128"
        with mock.patch.dict(os.environ, {mcp_managed_runtime.BUNDLED_RUNTIME_DIR_ENV: str(bundle)}), mock.patch.object(mcp_managed_runtime.sys, "platform", "darwin"), mock.patch.object(mcp_managed_runtime.platform, "machine", return_value="arm64"):
            result = resolve_managed_stdio_runtime("npx", {"NODE_OPTIONS": private}, data_dir=self.data_dir)
        prefix = result["managed_env"]["NODE_OPTIONS"]
        self.assertNotIn("private-fixture-value", json.dumps(result["managed_env"]))
        self.assertTrue(result["ephemeral_env"]["NODE_OPTIONS"].startswith(prefix + " "))
        self.assertIn(private, result["ephemeral_env"]["NODE_OPTIONS"])

    def test_windows_node_layout_has_the_same_guard_contract(self):
        bin_dir = self.data_dir / "windows-runtime" / "node"
        guard = bin_dir / "node_modules/npm/pupu/crypto-guard.cjs"
        guard.parent.mkdir(parents=True)
        guard.write_bytes((SERVER_ROOT.parents[1] / "scripts/vendor/mcp-node-security/crypto-guard.cjs").read_bytes())
        result = mcp_managed_runtime._node_env(self.runtime_root, bin_dir, {})
        self.assertEqual(result["NODE_OPTIONS"], "--require " + json.dumps(str(guard.resolve()), ensure_ascii=False))

    def test_safe_extract_allows_relative_symlink_that_stays_inside_root(self):
        archive_path = self.data_dir / "safe-relative-link.tar.gz"
        target_dir = self.data_dir / "extracted"
        payload = b"#!/usr/bin/env node\n"
        with tarfile.open(archive_path, "w:gz") as archive:
            target = tarfile.TarInfo(
                "node-test/lib/node_modules/corepack/dist/corepack.js"
            )
            target.size = len(payload)
            archive.addfile(target, io.BytesIO(payload))
            link = tarfile.TarInfo("node-test/bin/corepack")
            link.type = tarfile.SYMTYPE
            link.linkname = "../lib/node_modules/corepack/dist/corepack.js"
            archive.addfile(link)

        mcp_managed_runtime._safe_extract_tar(archive_path, target_dir)

        extracted_link = target_dir / "node-test" / "bin" / "corepack"
        self.assertTrue(extracted_link.is_symlink())
        self.assertEqual(extracted_link.read_bytes(), payload)

    def test_safe_extract_rejects_relative_symlink_that_escapes_root(self):
        archive_path = self.data_dir / "escaping-symlink.tar.gz"
        target_dir = self.data_dir / "extracted"
        with tarfile.open(archive_path, "w:gz") as archive:
            link = tarfile.TarInfo("node-test/bin/escape")
            link.type = tarfile.SYMTYPE
            link.linkname = "../../../outside.txt"
            archive.addfile(link)

        with self.assertRaises(McpManagedRuntimeError) as ctx:
            mcp_managed_runtime._safe_extract_tar(archive_path, target_dir)

        self.assertEqual(ctx.exception.code, "mcp_runtime_install_failed")
        self.assertFalse((self.data_dir / "outside.txt").exists())

    def test_safe_extract_rejects_absolute_symlink_target(self):
        archive_path = self.data_dir / "absolute-symlink.tar.gz"
        target_dir = self.data_dir / "extracted"
        with tarfile.open(archive_path, "w:gz") as archive:
            link = tarfile.TarInfo("node-test/bin/escape")
            link.type = tarfile.SYMTYPE
            link.linkname = "/etc/passwd"
            archive.addfile(link)

        with self.assertRaises(McpManagedRuntimeError) as ctx:
            mcp_managed_runtime._safe_extract_tar(archive_path, target_dir)

        self.assertEqual(ctx.exception.code, "mcp_runtime_install_failed")

    def test_safe_extract_allows_archive_root_hardlink_inside_root(self):
        archive_path = self.data_dir / "safe-hardlink.tar.gz"
        target_dir = self.data_dir / "extracted"
        payload = b"node-binary"
        with tarfile.open(archive_path, "w:gz") as archive:
            target = tarfile.TarInfo("node-test/bin/node")
            target.size = len(payload)
            archive.addfile(target, io.BytesIO(payload))
            link = tarfile.TarInfo("node-test/bin/node-copy")
            link.type = tarfile.LNKTYPE
            link.linkname = "node-test/bin/node"
            archive.addfile(link)

        mcp_managed_runtime._safe_extract_tar(archive_path, target_dir)

        self.assertEqual(
            (target_dir / "node-test" / "bin" / "node-copy").read_bytes(),
            payload,
        )

    def test_safe_extract_rejects_archive_root_hardlink_that_escapes_root(self):
        archive_path = self.data_dir / "escaping-hardlink.tar.gz"
        target_dir = self.data_dir / "extracted"
        with tarfile.open(archive_path, "w:gz") as archive:
            link = tarfile.TarInfo("node-test/bin/escape")
            link.type = tarfile.LNKTYPE
            link.linkname = "../outside.txt"
            archive.addfile(link)

        with self.assertRaises(McpManagedRuntimeError) as ctx:
            mcp_managed_runtime._safe_extract_tar(archive_path, target_dir)

        self.assertEqual(ctx.exception.code, "mcp_runtime_install_failed")
        self.assertFalse((self.data_dir / "outside.txt").exists())


if __name__ == "__main__":
    unittest.main()

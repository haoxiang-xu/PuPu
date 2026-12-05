"""The frozen entry's offline proof must not initialize a user profile."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class CryptoRuntimeProofTests(unittest.TestCase):
    def test_actual_entry_proves_loaded_crypto_without_creating_a_profile(self):
        with tempfile.TemporaryDirectory() as temporary:
            profile = Path(temporary) / "must-remain-absent"
            result = subprocess.run(
                [sys.executable, str(Path(__file__).resolve().parents[1] / "main.py"), "--crypto-runtime-proof"],
                env={**os.environ, "UNCHAIN_DATA_DIR": str(profile)},
                capture_output=True, text=True, timeout=30,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            proof = json.loads(result.stdout)
            self.assertTrue(proof["legacy_aes_gcm_decrypt"])
            self.assertTrue(proof["tampered_aad_rejected"])
            self.assertEqual(proof["runtime_manifest"]["runtime"], "unchain")
            self.assertFalse(profile.exists())

    def test_extra_proof_arguments_fail_before_profile_initialization(self):
        result = subprocess.run(
            [sys.executable, str(Path(__file__).resolve().parents[1] / "main.py"), "--crypto-runtime-proof", "unexpected"],
            capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(result.stdout, "")

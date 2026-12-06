"""Test the test reference without importing a server or runtime package."""
import copy
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from openbox_expected_runtime import expected_runtime, validate_manifest


def manifest():
    body = {'schema': 'unchain.runtime_protocol_manifest.v1', 'runtime': 'unchain', 'protocols': [{'id': 'x', 'major': 1, 'minor': 0, 'features': ['a']}]}
    raw = json.dumps(body, sort_keys=True, separators=(',', ':')).encode()
    return {**body, 'manifest_digest': 'sha256:' + hashlib.sha256(b'unchain.runtime_protocol_manifest.v1\\u0000' + raw).hexdigest()}


class ExpectedRuntimeTests(unittest.TestCase):
    def test_selection_and_bad_inputs(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'unchain' / 'runtime').mkdir(parents=True)
            unchain = root / 'unchain' / '__init__.py'
            protocol = root / 'unchain' / 'runtime' / 'runtime_protocol.py'
            unchain.touch(); protocol.touch()
            value = manifest()
            env = {'UNCHAIN_SOURCE_PATH': str(root)}
            self.assertEqual(expected_runtime(env, unchain, protocol, value)['manifest_digest'], value['manifest_digest'])
            with self.assertRaises(ValueError): expected_runtime({}, unchain, protocol, value)
            with self.assertRaises(ValueError): expected_runtime({**env, 'UNCHAIN_ARTIFACT_PATH': 'missing'}, unchain, protocol, value)
            outside = root / 'wrong.py'
            outside.touch()
            with self.assertRaises(ValueError): expected_runtime(env, outside, protocol, value)
            bad = copy.deepcopy(value); bad['protocols'][0]['features'].append('b')
            with self.assertRaises(ValueError): validate_manifest(bad)
            bad = copy.deepcopy(value); bad['unknown'] = True
            with self.assertRaises(ValueError): validate_manifest(bad)
            wheel = root / 'runtime.whl'; wheel.write_bytes(b'wheel')
            evidence = root / 'evidence.json'
            record = {'schema': 'pupu.release.unchain-artifact.v1', 'artifact': {'name': wheel.name, 'size_bytes': 5, 'sha256': 'sha256:' + hashlib.sha256(b'wheel').hexdigest()}, 'runtime_manifest': value}
            evidence.write_text(json.dumps(record))
            artifact_env = {**env, 'UNCHAIN_ARTIFACT_PATH': str(wheel), 'UNCHAIN_ARTIFACT_EVIDENCE_PATH': str(evidence)}
            self.assertEqual(expected_runtime(artifact_env, unchain, protocol, value)['manifest_digest'], value['manifest_digest'])
            wheel.write_bytes(b'bad')
            with self.assertRaises(ValueError): expected_runtime(artifact_env, unchain, protocol, value)
            wheel.write_bytes(b'wheel')
            record['runtime_manifest'] = {**value, 'manifest_digest': 'sha256:' + '0' * 64}
            evidence.write_text(json.dumps(record))
            with self.assertRaises(ValueError): expected_runtime(artifact_env, unchain, protocol, value)


if __name__ == '__main__':
    unittest.main()

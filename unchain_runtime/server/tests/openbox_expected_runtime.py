"""Strict, test-only reference for the runtime selected by the test bootstrap."""
import hashlib
import json
import os
import unicodedata
from pathlib import Path


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate JSON key')
        result[key] = value
    return result


def _text(value):
    if not isinstance(value, str) or not value or unicodedata.normalize('NFC', value) != value:
        raise ValueError('invalid manifest text')
    value.encode('utf-8', errors='strict')
    return value


def validate_manifest(value):
    if not isinstance(value, dict) or set(value) != {'schema', 'runtime', 'protocols', 'manifest_digest'}:
        raise ValueError('invalid manifest fields')
    if value['schema'] != 'unchain.runtime_protocol_manifest.v1' or value['runtime'] != 'unchain':
        raise ValueError('invalid manifest identity')
    protocols = value['protocols']
    if not isinstance(protocols, list):
        raise ValueError('invalid protocols')
    ids = []
    for item in protocols:
        if not isinstance(item, dict) or set(item) != {'id', 'major', 'minor', 'features'}:
            raise ValueError('invalid protocol fields')
        ids.append(_text(item['id']))
        for key in ('major', 'minor'):
            v = item[key]
            if type(v) is not int or not 0 <= v <= (1 << 53) - 1:
                raise ValueError('invalid protocol version')
        features = item['features']
        if not isinstance(features, list):
            raise ValueError('invalid features')
        features = [_text(f) for f in features]
        if features != sorted(set(features), key=lambda f: f.encode('utf-8')):
            raise ValueError('noncanonical features')
    if ids != sorted(set(ids), key=lambda i: i.encode('utf-8')):
        raise ValueError('noncanonical protocol ids')
    body = {k: value[k] for k in ('protocols', 'runtime', 'schema')}
    encoded = json.dumps(body, ensure_ascii=False, allow_nan=False, separators=(',', ':'), sort_keys=True).encode('utf-8')
    digest = 'sha256:' + hashlib.sha256(b'unchain.runtime_protocol_manifest.v1\\u0000' + encoded).hexdigest()
    if value['manifest_digest'] != digest:
        raise ValueError('manifest digest mismatch')
    return value


def expected_runtime(env, unchain_file, protocol_file, actual_manifest):
    root = env.get('UNCHAIN_SOURCE_PATH', '')
    if not root or not Path(root).is_dir():
        raise ValueError('explicit UNCHAIN_SOURCE_PATH is required')
    root = Path(root).resolve()
    root = root / 'src' if (root / 'src').is_dir() else root
    paths = [Path(p).resolve(strict=True) for p in (unchain_file, protocol_file)]
    expected_paths = [root / 'unchain' / '__init__.py', root / 'unchain' / 'runtime' / 'runtime_protocol.py']
    if paths != [path.resolve(strict=True) for path in expected_paths]:
        raise ValueError('runtime origin does not match selected root')
    actual = validate_manifest(actual_manifest)
    artifact, evidence = env.get('UNCHAIN_ARTIFACT_PATH'), env.get('UNCHAIN_ARTIFACT_EVIDENCE_PATH')
    if bool(artifact) != bool(evidence):
        raise ValueError('artifact and evidence must be supplied together')
    expected = actual
    if artifact:
        path = Path(artifact)
        data = json.loads(Path(evidence).read_text(), object_pairs_hook=_unique_object)
        if data.get('schema') != 'pupu.release.unchain-artifact.v1':
            raise ValueError('invalid artifact evidence')
        info = data['artifact']
        if info['name'] != path.name or info['size_bytes'] != path.stat().st_size or info['sha256'] != 'sha256:' + hashlib.sha256(path.read_bytes()).hexdigest():
            raise ValueError('artifact identity mismatch')
        expected = validate_manifest(data['runtime_manifest'])
        if actual != expected:
            raise ValueError('consumer manifest does not match artifact evidence')
    return {'manifest_digest': expected['manifest_digest'], 'unchain_file': str(paths[0]), 'runtime_protocol_file': str(paths[1])}

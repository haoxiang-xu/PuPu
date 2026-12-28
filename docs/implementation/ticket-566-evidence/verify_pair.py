"""#566: qualify two cold Flask hosts against one installed wheel; never call providers.

Usage (from the PuPu checkout, with the wheel already installed into .venv):
  .venv/bin/python docs/implementation/ticket-566-evidence/verify_pair.py \
      <wheel> <unchain-artifact.json> <unchain candidate checkout>
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[3]
EVIDENCE = Path(__file__).resolve().parent
WHEEL = Path(sys.argv[1]).resolve()
ARTIFACT_EVIDENCE = json.loads(Path(sys.argv[2]).read_text())
COMPANION = Path(sys.argv[3]).resolve() / "src/unchain/runtime/resources"
SITE_PACKAGES = ROOT / ".venv/lib/python3.12/site-packages"
MODELS = ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra"]
EFFORTS = ["low", "medium", "high", "xhigh", "max"]

child = r'''
import json, sys
import unchain
from unchain.runtime.runtime_protocol import runtime_protocol_manifest
from unchain.runtime.payloads import load_model_capabilities, load_default_payloads
sys.path.insert(0, sys.argv[1])
from context_memory_v2_capability import _normalized_runtime_protocol_manifest
from app import create_app
from werkzeug.serving import make_server
manifest = runtime_protocol_manifest()
assert _normalized_runtime_protocol_manifest(manifest) == manifest
server = make_server("127.0.0.1", 0, create_app())
print(json.dumps({"port": server.server_port, "runtime_module": unchain.__file__,
                  "manifest": manifest, "capabilities": load_model_capabilities(),
                  "defaults": load_default_payloads()}), flush=True)
server.serve_forever()
'''


def _get(port, path, token):
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}")
    if token:
        request.add_header("x-unchain-auth", token)
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.load(response)


wheel_sha256 = hashlib.sha256(WHEEL.read_bytes()).hexdigest()
assert ARTIFACT_EVIDENCE["artifact"]["sha256"].removeprefix("sha256:") == wheel_sha256
rounds = []
with tempfile.TemporaryDirectory(prefix="ticket-566-host-") as state_dir:
    env = dict(os.environ)
    env.pop("PYTHONPATH", None)
    env.pop("UNCHAIN_AUTH_TOKEN", None)
    env.update({"UNCHAIN_SOURCE_PATH": str(SITE_PACKAGES),
                "UNCHAIN_PROVIDER": "openai", "UNCHAIN_MODEL": "gpt-6.2-sol",
                "UNCHAIN_DATA_DIR": state_dir, "OLLAMA_HOST": "http://127.0.0.1:1"})
    for restart in range(2):
        process = subprocess.Popen(
            [sys.executable, "-u", "-c", child, str(ROOT / "unchain_runtime/server")],
            cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
        )
        try:
            identity = json.loads(process.stdout.readline())
            assert Path(identity["runtime_module"]).resolve().is_relative_to(SITE_PACKAGES.resolve())
            assert identity["manifest"]["manifest_digest"] == \
                ARTIFACT_EVIDENCE["runtime_manifest"]["manifest_digest"]
            catalog = _get(identity["port"], "/models/catalog", None)
            assert set(catalog) == {"active", "providers", "embedding_providers", "model_capabilities"}
            assert catalog["active"]["model_id"] == "openai:gpt-6.2-sol"
            kernel = _get(identity["port"], "/skeleton_kernel_profiles", None)
            profiles = {profile["id"]: profile for profile in kernel["profiles"]}
            for model in MODELS:
                assert model in catalog["providers"]["openai"]
                cap = catalog["model_capabilities"][f"openai:{model}"]
                assert cap["reasoning_efforts"] == EFFORTS
                assert cap["default_reasoning_effort"] == "medium"
                assert cap["input_modalities"] == ["text", "image"]
                assert cap["max_context_window_tokens"] == 1_050_000
                profile = profiles[f"openai:{model}"]
                assert (profile["context_window"], profile["output_limit"]) == (1_050_000, 128_000)
            # The installed resources must equal the candidate source exactly;
            # a wrong or stale wheel cannot pass by reporting its version.
            for key, filename in (("capabilities", "model_capabilities.json"),
                                  ("defaults", "model_default_payloads.json")):
                assert identity[key] == json.loads((COMPANION / filename).read_text())
            for key in ("port", "capabilities", "defaults"):
                identity.pop(key)
            identity["catalog_sha256"] = hashlib.sha256(
                json.dumps(catalog, sort_keys=True).encode()).hexdigest()
            identity["kernel_profiles_sha256"] = hashlib.sha256(
                json.dumps(kernel, sort_keys=True).encode()).hexdigest()
            rounds.append(identity)
        finally:
            process.terminate()
            process.wait(timeout=15)
assert rounds[0] == rounds[1]
result = {
    "wheel_name": WHEEL.name, "wheel_sha256": wheel_sha256,
    "source": ARTIFACT_EVIDENCE["source"],
    "cold_hosts": rounds, "provider_calls": 0, "result": "PASS",
    "scope": "installed resources, real host HTTP catalog + Kernel profiles, strict imported runtime manifest",
}
(EVIDENCE / "pair-identity.json").write_text(json.dumps(result, indent=2, sort_keys=True) + "\n")
print(json.dumps({"result": "PASS", "wheel_sha256": wheel_sha256,
                  "manifest_digest": rounds[0]["manifest"]["manifest_digest"],
                  "cold_hosts": len(rounds)}))

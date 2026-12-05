#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  build_unchain_server.sh [macos|linux|windows] [x86_64|arm64|universal2]

Environment variables:
  UNCHAIN_ARTIFACT_PATH    Immutable Unchain wheel built by release QA
  UNCHAIN_ARTIFACT_EVIDENCE_PATH
                        Evidence JSON containing wheel and protocol digests
  UNCHAIN_PYTHON_BIN       Python 3.12.16+ executable to create build venv
                        (default resolution: python3.12 -> python3 -> python)
  UNCHAIN_BUILD_VENV       Build venv path (default: ./.venv-unchain-build)
  UNCHAIN_TARGET_ARCH      macOS target arch for PyInstaller
  UNCHAIN_BUILD_SKIP_INSTALL
                        Set to 1 to skip pip install step
EOF
}

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TARGET_OS="${1:-}"
TARGET_ARCH="${2:-${UNCHAIN_TARGET_ARCH:-}}"
MIN_PYTHON_MAJOR=3
MIN_PYTHON_MINOR=12
PYINSTALLER_VERSION="6.22.1"

is_python312() {
  local python_bin="$1"
  "$python_bin" - <<'PY' >/dev/null 2>&1
import sys
raise SystemExit(0 if sys.version_info[:2] == (3, 12) else 1)
PY
}

resolve_python312() {
  local candidate

  if [[ -n "${UNCHAIN_PYTHON_BIN:-}" ]]; then
    if is_python312 "${UNCHAIN_PYTHON_BIN}"; then
      printf '%s\n' "${UNCHAIN_PYTHON_BIN}"
      return 0
    fi
    echo "UNCHAIN_PYTHON_BIN must point to Python 3.12.x: ${UNCHAIN_PYTHON_BIN}" >&2
    return 1
  fi

  for candidate in python3.12 python3 python; do
    if is_python312 "$candidate"; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  echo "Python 3.12.x is required to build unchain-server." >&2
  return 1
}

collect_python_runtime_binaries() {
  local python_bin="$1"
  "$python_bin" - <<'PY'
from pathlib import Path
import sys

seen = set()
roots = [
    Path(sys.base_prefix) / "Library" / "bin",
    Path(sys.base_prefix) / "DLLs",
    Path(sys.prefix) / "Library" / "bin",
    Path(sys.prefix) / "DLLs",
]

for root in roots:
    if not root.exists():
        continue
    for pattern in (
        "ffi*.dll",
        "libffi*.dll",
        "libssl*.dll",
        "libcrypto*.dll",
        "liblzma*.dll",
        "libbz2*.dll",
        "libexpat*.dll",
        "sqlite3*.dll",
    ):
        for path in root.glob(pattern):
            resolved = str(path.resolve())
            key = resolved.casefold()
            if key in seen:
                continue
            seen.add(key)
            print(resolved)
PY
}

if [[ -z "$TARGET_OS" ]]; then
  case "$(uname -s)" in
    Darwin) TARGET_OS="macos" ;;
    Linux) TARGET_OS="linux" ;;
    MINGW*|MSYS*|CYGWIN*) TARGET_OS="windows" ;;
    *)
      echo "Unsupported host OS: $(uname -s)"
      usage
      exit 1
      ;;
  esac
fi

if [[ "$TARGET_OS" != "macos" && "$TARGET_OS" != "linux" && "$TARGET_OS" != "windows" ]]; then
  echo "Unsupported target: $TARGET_OS"
  usage
  exit 1
fi

if [[ -n "$TARGET_ARCH" ]]; then
  if [[ "$TARGET_OS" != "macos" ]]; then
    echo "TARGET_ARCH is only supported for macos builds. Current target: $TARGET_OS"
    usage
    exit 1
  fi
  if [[ "$TARGET_ARCH" != "x86_64" && "$TARGET_ARCH" != "arm64" && "$TARGET_ARCH" != "universal2" ]]; then
    echo "Unsupported macOS target arch: $TARGET_ARCH"
    usage
    exit 1
  fi
fi

UNCHAIN_ARTIFACT_PATH="${UNCHAIN_ARTIFACT_PATH:-}"
UNCHAIN_ARTIFACT_EVIDENCE_PATH="${UNCHAIN_ARTIFACT_EVIDENCE_PATH:-}"
if [[ ! -f "$UNCHAIN_ARTIFACT_PATH" || "$UNCHAIN_ARTIFACT_PATH" != *.whl ]]; then
  echo "UNCHAIN_ARTIFACT_PATH must identify the immutable Unchain wheel"
  exit 1
fi
if [[ ! -f "$UNCHAIN_ARTIFACT_EVIDENCE_PATH" ]]; then
  echo "UNCHAIN_ARTIFACT_EVIDENCE_PATH must identify artifact evidence JSON"
  exit 1
fi

MCP_REGISTRY_JSON="$ROOT_DIR/src/SERVICEs/mcp_toolkit_registry.json"
if [[ ! -f "$MCP_REGISTRY_JSON" ]]; then
  echo "Missing MCP registry: $MCP_REGISTRY_JSON"
  exit 1
fi

VENV_DIR="${UNCHAIN_BUILD_VENV:-"$ROOT_DIR/.venv-unchain-build"}"
if [[ -x "$VENV_DIR/bin/python" ]]; then
  VENV_PY="$VENV_DIR/bin/python"
  VENV_PIP="$VENV_DIR/bin/pip"
elif [[ -x "$VENV_DIR/Scripts/python.exe" ]]; then
  VENV_PY="$VENV_DIR/Scripts/python.exe"
  VENV_PIP="$VENV_DIR/Scripts/pip.exe"
else
  VENV_PY=""
  VENV_PIP=""
fi

if [[ -n "$VENV_PY" ]] && ! is_python312 "$VENV_PY"; then
  echo "Existing build venv does not use Python 3.12.x. Rebuilding: $VENV_DIR"
  rm -rf "$VENV_DIR"
  VENV_PY=""
  VENV_PIP=""
fi

if [[ -z "$VENV_PY" ]]; then
  PYTHON_BIN="$(resolve_python312)"
  "$PYTHON_BIN" -m venv "$VENV_DIR"

  if [[ -x "$VENV_DIR/bin/python" ]]; then
    VENV_PY="$VENV_DIR/bin/python"
    VENV_PIP="$VENV_DIR/bin/pip"
  elif [[ -x "$VENV_DIR/Scripts/python.exe" ]]; then
    VENV_PY="$VENV_DIR/Scripts/python.exe"
    VENV_PIP="$VENV_DIR/Scripts/pip.exe"
  else
    echo "Build venv is missing python executable: $VENV_DIR"
    exit 1
  fi
fi

"$VENV_PY" - <<'PY'
import sys
if sys.version_info[:2] != (3, 12) or sys.version_info[:3] < (3, 12, 16):
    raise SystemExit("Python 3.12.16+ is required for patched ssl/tarfile; select a fresh UNCHAIN_BUILD_VENV with that interpreter")
PY

PYTHONPATH= node "$ROOT_DIR/scripts/release-qa/verify-unchain-artifact.mjs" \
  --artifact "$UNCHAIN_ARTIFACT_PATH" \
  --evidence "$UNCHAIN_ARTIFACT_EVIDENCE_PATH" --bytes-only true

if [[ "$TARGET_OS" == "macos" ]]; then
  BUILD_ARCH="$("$VENV_PY" -c 'import platform; print(platform.machine())')"
  if [[ -n "$TARGET_ARCH" && "$TARGET_ARCH" != "universal2" && "$TARGET_ARCH" != "$BUILD_ARCH" ]]; then
    echo "macOS build Python must run as $TARGET_ARCH; observed $BUILD_ARCH" >&2
    exit 1
  fi
fi

if [[ "${UNCHAIN_BUILD_SKIP_INSTALL:-0}" != "1" ]]; then
  "$VENV_PIP" install --force-reinstall --no-deps "$UNCHAIN_ARTIFACT_PATH"
  if [[ "$TARGET_OS" == "macos" && "$BUILD_ARCH" == "x86_64" ]]; then
    CRYPTO_BUILD_DIR="$ROOT_DIR/unchain_runtime/build/intel-crypto"
    # Upstream stopped publishing Intel wheels. Build the patched dependency
    # with verified, statically linked OpenSSL instead of retaining 48.x.
    PYTHONPATH= "$VENV_PY" -I -m unchain._crypto_build --output-dir "$CRYPTO_BUILD_DIR"
    CRYPTO_WHEEL="$("$VENV_PY" -c 'import json,sys; from pathlib import Path; print(json.loads(Path(sys.argv[1]).read_text())["wheel"])' "$CRYPTO_BUILD_DIR/crypto-build-evidence.json")"
    "$VENV_PIP" install --force-reinstall --no-deps "$CRYPTO_WHEEL"
  fi
  "$VENV_PIP" install \
    -r "$ROOT_DIR/unchain_runtime/server/requirements.txt" \
    "pyinstaller==$PYINSTALLER_VERSION"
  "$VENV_PIP" install --constraint "$ROOT_DIR/unchain_runtime/server/requirements.txt" "$UNCHAIN_ARTIFACT_PATH"
fi

"$VENV_PY" -m pip check

PYTHONPATH= node "$ROOT_DIR/scripts/release-qa/verify-unchain-artifact.mjs" \
  --artifact "$UNCHAIN_ARTIFACT_PATH" \
  --evidence "$UNCHAIN_ARTIFACT_EVIDENCE_PATH" \
  --python "$VENV_PY" \
  --installed true

CRYPTO_PROOF="$ROOT_DIR/unchain_runtime/build/crypto-runtime-proof.json"
mkdir -p "$(dirname "$CRYPTO_PROOF")"
PYTHONPATH= "$VENV_PY" -I -m unchain._crypto_runtime > "$CRYPTO_PROOF"
if [[ "$TARGET_OS" == "macos" && "$BUILD_ARCH" == "x86_64" ]]; then
  "$VENV_PY" - "$CRYPTO_PROOF" <<'PY'
import json
import subprocess
import sys
from pathlib import Path
proof = json.loads(Path(sys.argv[1]).read_text())
if proof["architecture"] != "x86_64" or not proof["openssl_version"].startswith("OpenSSL 3.5.10 "):
    raise SystemExit("Intel crypto runtime does not match the patched build contract")
links = subprocess.check_output(["otool", "-L", proof["native_extension"]], text=True)
if any(name in links for name in ("libcrypto", "libssl", "/opt/homebrew/", "/usr/local/opt/")):
    raise SystemExit("Intel crypto must not depend on build-machine OpenSSL libraries")
Path(sys.argv[1] + ".linkage.txt").write_text(links)
PY
fi

# Validate the resolved Python runtime early to avoid confusing startup failures.
"$VENV_PY" - <<PY
import sys

major, minor = sys.version_info[:2]
if (major, minor) != (${MIN_PYTHON_MAJOR}, ${MIN_PYTHON_MINOR}):
    print(
        f"Unsupported Python version: {sys.version.split()[0]} "
        f"(required: ${MIN_PYTHON_MAJOR}.${MIN_PYTHON_MINOR}.x)"
    )
    raise SystemExit(1)

print(f"Using Python: {sys.version.split()[0]} ({sys.executable})")
PY

if ! PUPU_PYINSTALLER_VERSION="$PYINSTALLER_VERSION" "$VENV_PY" - <<'PY'
import importlib.util
import os
import re
required_modules = ["flask", "openai", "anthropic", "PyInstaller", "qdrant_client"]
missing = [name for name in required_modules if importlib.util.find_spec(name) is None]
if missing:
    print("Missing required Python modules in build environment:", ", ".join(missing))
    raise SystemExit(1)
import PyInstaller
expected_pyinstaller_version = os.environ["PUPU_PYINSTALLER_VERSION"]
if PyInstaller.__version__ != expected_pyinstaller_version:
    print(
        f"PyInstaller {expected_pyinstaller_version} is required for durable worker process isolation; "
        f"found {PyInstaller.__version__}"
    )
    raise SystemExit(1)
PY
then
  echo ""
  echo "Dependency check failed."
  if [[ "${UNCHAIN_BUILD_SKIP_INSTALL:-0}" == "1" ]]; then
    echo "UNCHAIN_BUILD_SKIP_INSTALL=1 is set, but required modules are missing."
    echo "Either unset UNCHAIN_BUILD_SKIP_INSTALL or install dependencies into: $VENV_DIR"
  else
    echo "Please ensure pip install completed successfully in: $VENV_DIR"
  fi
  exit 1
fi

DIST_DIR="$ROOT_DIR/unchain_runtime/dist/$TARGET_OS"
BUILD_DIR="$ROOT_DIR/unchain_runtime/build/pyinstaller-$TARGET_OS"
SPEC_DIR="$ROOT_DIR/unchain_runtime/build/spec-$TARGET_OS"

mkdir -p "$DIST_DIR" "$BUILD_DIR" "$SPEC_DIR"
rm -f "$DIST_DIR/unchain-server" "$DIST_DIR/unchain-server.exe"

ENTRYPOINT="$ROOT_DIR/unchain_runtime/server/main.py"

if [[ "$TARGET_OS" == "windows" ]]; then
  PYI_DATA_SEP=";"
else
  PYI_DATA_SEP=":"
fi

unset PYTHONPATH

PYINSTALLER_ARGS=(
  --clean
  --noconfirm
  --onefile
  --name unchain-server
  --distpath "$DIST_DIR"
  --workpath "$BUILD_DIR"
  --specpath "$SPEC_DIR"
  --collect-submodules unchain
  --collect-submodules openai
  --collect-submodules anthropic
  --collect-data unchain
  --add-data "${MCP_REGISTRY_JSON}${PYI_DATA_SEP}resources"
  --hidden-import unchain
  --hidden-import unchain.runtime
  --hidden-import unchain.runtime.engine
  --hidden-import unchain.runtime.files
  --hidden-import unchain.runtime.providers
  --hidden-import unchain.tools
  --hidden-import unchain.tools.tool
  --hidden-import unchain.tools.toolkit
  --hidden-import unchain.tools.registry
  --hidden-import unchain.tools.catalog
  --hidden-import unchain.schemas
  --hidden-import unchain.schemas.response
  --hidden-import unchain.input
  --hidden-import unchain.input.media
  --hidden-import unchain.toolkits
  --hidden-import unchain.memory
  --hidden-import unchain.memory.manager
  --hidden-import unchain.memory.qdrant
  # main.py imports these private entries lazily, so freeze them explicitly.
  --hidden-import durable_job_runtime
  --hidden-import vault_sink_job_supervisor
  --hidden-import vault_sink_worker
  --hidden-import openbox_effect_bridge
  --hidden-import openbox_effect_policy
  --hidden-import openbox_effect_supervisor
  --hidden-import openbox_effect_worker
  --hidden-import openbox_installed_mcp
  --hidden-import openbox_mcp_session
  --hidden-import openbox_media_lifecycle
  --hidden-import openbox_skill_resources
  --hidden-import openbox_skill_script_supervisor
  --hidden-import openbox_skill_script_worker
  --hidden-import openbox_vault_mcp_worker
  --hidden-import openbox_vault_projection
  --hidden-import openbox_vault_runtime
  --hidden-import route_openbox_attachments
  --hidden-import route_openbox_features
  --hidden-import route_openbox_history
  --hidden-import route_openbox_tools
  --hidden-import openai
  --hidden-import anthropic
  # Outbound TLS trust (server/net_tls.py). The frozen binary inherits the
  # build machine's compiled-in OPENSSL cert path, which is absent on user
  # machines, so both trust sources must be collected explicitly.
  # truststore's platform backends are loaded dynamically, hence collect-submodules.
  --collect-submodules truststore
  --hidden-import truststore
  --collect-data certifi
  --hidden-import certifi
  --collect-submodules qdrant_client
  --hidden-import qdrant_client
  --hidden-import qdrant_client.http
  --hidden-import qdrant_client.http.models
  --hidden-import qdrant_client.local
  --hidden-import qdrant_client.local.local_collection
)

while IFS= read -r runtime_binary; do
  if [[ -n "$runtime_binary" && -f "$runtime_binary" ]]; then
    PYINSTALLER_ARGS+=(--add-binary "${runtime_binary}${PYI_DATA_SEP}.")
  fi
done < <(collect_python_runtime_binaries "$VENV_PY")

if [[ -n "$TARGET_ARCH" ]]; then
  PYINSTALLER_ARGS+=(--target-arch "$TARGET_ARCH")
fi

"$VENV_PY" -m PyInstaller "${PYINSTALLER_ARGS[@]}" "$ENTRYPOINT"

if [[ "$TARGET_OS" != "windows" && -f "$DIST_DIR/unchain-server" ]]; then
  chmod +x "$DIST_DIR/unchain-server"
fi

echo "Built Miso server:"
if [[ "$TARGET_OS" == "windows" ]]; then
  echo "  $DIST_DIR/unchain-server.exe"
else
  echo "  $DIST_DIR/unchain-server"
fi

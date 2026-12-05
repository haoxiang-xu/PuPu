<#
.SYNOPSIS
  Build the unchain-server binary for Windows using PyInstaller.

.DESCRIPTION
  PowerShell equivalent of build_unchain_server.sh for Windows.

.PARAMETER TargetOS
  Target OS (default: windows). Only "windows" is supported on this script.

.EXAMPLE
  .\unchain_runtime\scripts\build_unchain_server.ps1
  .\unchain_runtime\scripts\build_unchain_server.ps1 windows
#>

param(
  [string]$TargetOS = "windows"
)

$ErrorActionPreference = "Stop"

if ($TargetOS -ne "windows") {
  Write-Error "This PowerShell script only supports the 'windows' target. Got: $TargetOS"
  exit 1
}

$MIN_PYTHON_MAJOR = 3
$MIN_PYTHON_MINOR = 12
$PYINSTALLER_VERSION = "6.22.1"

function Test-Python312Command {
  param(
    [Parameter(Mandatory = $true)][string]$Command,
    [string[]]$Arguments = @()
  )

  try {
    $null = & $Command @Arguments -c "import sys; raise SystemExit(0 if sys.version_info[:2] == (3, 12) else 1)"
    return ($LASTEXITCODE -eq 0)
  } catch {
    return $false
  }
}

function Resolve-Python312Command {
  if ($env:UNCHAIN_PYTHON_BIN) {
    if (Test-Python312Command -Command $env:UNCHAIN_PYTHON_BIN) {
      return @{
        Command = $env:UNCHAIN_PYTHON_BIN
        Arguments = @()
      }
    }

    throw "UNCHAIN_PYTHON_BIN must point to Python 3.12.x: $($env:UNCHAIN_PYTHON_BIN)"
  }

  if (Get-Command py -ErrorAction SilentlyContinue) {
    if (Test-Python312Command -Command "py" -Arguments @("-3.12")) {
      return @{
        Command = "py"
        Arguments = @("-3.12")
      }
    }
  }

  foreach ($candidate in @("python3.12", "python3", "python")) {
    if (Get-Command $candidate -ErrorAction SilentlyContinue) {
      if (Test-Python312Command -Command $candidate) {
        return @{
          Command = $candidate
          Arguments = @()
        }
      }
    }
  }

  throw "Python 3.12.x is required to build unchain-server."
}

function Get-PythonRuntimeBinaryArgs {
  param(
    [Parameter(Mandatory = $true)][string]$PythonPath
  )

  $runtimeDllProbe = @"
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
"@

  $binaryArgs = @()
  $runtimeDlls = @($runtimeDllProbe | & $PythonPath -)
  foreach ($dllPath in $runtimeDlls) {
    if ($dllPath -and (Test-Path -LiteralPath $dllPath)) {
      $binaryArgs += @("--add-binary", "${dllPath};.")
    }
  }
  return $binaryArgs
}

# Resolve root directory (two levels up from this script)
$ROOT_DIR = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path

# Immutable Unchain artifact produced once by deterministic release QA.
$UNCHAIN_ARTIFACT_PATH = if ($env:UNCHAIN_ARTIFACT_PATH) { [System.IO.Path]::GetFullPath($env:UNCHAIN_ARTIFACT_PATH) } else { "" }
$UNCHAIN_ARTIFACT_EVIDENCE_PATH = if ($env:UNCHAIN_ARTIFACT_EVIDENCE_PATH) { [System.IO.Path]::GetFullPath($env:UNCHAIN_ARTIFACT_EVIDENCE_PATH) } else { "" }
if (-not $UNCHAIN_ARTIFACT_PATH -or -not (Test-Path $UNCHAIN_ARTIFACT_PATH) -or -not $UNCHAIN_ARTIFACT_PATH.EndsWith(".whl")) {
  Write-Error "UNCHAIN_ARTIFACT_PATH must identify the immutable Unchain wheel"
  exit 1
}
if (-not $UNCHAIN_ARTIFACT_EVIDENCE_PATH -or -not (Test-Path $UNCHAIN_ARTIFACT_EVIDENCE_PATH)) {
  Write-Error "UNCHAIN_ARTIFACT_EVIDENCE_PATH must identify artifact evidence JSON"
  exit 1
}
$MCP_REGISTRY_JSON = Join-Path $ROOT_DIR "src\SERVICEs\mcp_toolkit_registry.json"
if (-not (Test-Path $MCP_REGISTRY_JSON)) {
  Write-Error "Missing MCP registry: $MCP_REGISTRY_JSON"
  exit 1
}

$VENV_DIR = if ($env:UNCHAIN_BUILD_VENV) { $env:UNCHAIN_BUILD_VENV } else { Join-Path $ROOT_DIR ".venv-unchain-build" }

$VENV_PY = Join-Path $VENV_DIR "Scripts\python.exe"
$VENV_PIP = Join-Path $VENV_DIR "Scripts\pip.exe"

if ((Test-Path $VENV_PY) -and -not (Test-Python312Command -Command $VENV_PY)) {
  Write-Host "Existing build venv does not use Python 3.12.x. Rebuilding: $VENV_DIR"
  Remove-Item $VENV_DIR -Recurse -Force
}

if (-not (Test-Path $VENV_PY)) {
  $resolvedPython = Resolve-Python312Command
  Write-Host "Creating build venv at $VENV_DIR ..."
  & $resolvedPython.Command @($resolvedPython.Arguments + @("-m", "venv", $VENV_DIR))
  if ($LASTEXITCODE -ne 0) { Write-Error "Failed to create venv"; exit 1 }
}

if (-not (Test-Path $VENV_PY)) {
  Write-Error "Build venv is missing python executable: $VENV_DIR"
  exit 1
}

$securityVersionCheck = @"
import sys
if sys.version_info[:2] != (3, 12) or sys.version_info[:3] < (3, 12, 16):
    raise SystemExit('Python 3.12.16+ is required for patched ssl/tarfile; select a fresh UNCHAIN_BUILD_VENV with that interpreter')
"@
$securityVersionCheck | & $VENV_PY -
if ($LASTEXITCODE -ne 0) { exit 1 }

# Install dependencies
if ($env:UNCHAIN_BUILD_SKIP_INSTALL -ne "1") {
  Write-Host "Installing dependencies into build venv ..."
  & $VENV_PIP install `
    -r (Join-Path $ROOT_DIR "unchain_runtime\server\requirements.txt") `
    "pyinstaller==$PYINSTALLER_VERSION"
  if ($LASTEXITCODE -ne 0) { Write-Error "pip install failed"; exit 1 }
  & $VENV_PIP install --force-reinstall --no-deps $UNCHAIN_ARTIFACT_PATH
  if ($LASTEXITCODE -ne 0) { Write-Error "Unchain wheel install failed"; exit 1 }
  & $VENV_PIP install --constraint (Join-Path $ROOT_DIR "unchain_runtime\server\requirements.txt") $UNCHAIN_ARTIFACT_PATH
  if ($LASTEXITCODE -ne 0) { Write-Error "Unchain dependency resolution failed"; exit 1 }
}

& $VENV_PY -m pip check
if ($LASTEXITCODE -ne 0) { Write-Error "Unchain dependency validation failed"; exit 1 }

$env:PYTHONPATH = ""
& node (Join-Path $ROOT_DIR "scripts\release-qa\verify-unchain-artifact.mjs") `
  --artifact $UNCHAIN_ARTIFACT_PATH `
  --evidence $UNCHAIN_ARTIFACT_EVIDENCE_PATH `
  --python $VENV_PY `
  --installed true
if ($LASTEXITCODE -ne 0) { Write-Error "Unchain artifact verification failed"; exit 1 }

$cryptoProof = Join-Path $ROOT_DIR "unchain_runtime\build\crypto-runtime-proof.json"
New-Item -ItemType Directory -Force -Path (Split-Path $cryptoProof) | Out-Null
& $VENV_PY -I -m unchain._crypto_runtime | Set-Content -Encoding UTF8 $cryptoProof
if ($LASTEXITCODE -ne 0) { Write-Error "Patched crypto runtime verification failed"; exit 1 }

# Validate Python version
$pyVersionCheck = @"
import sys
major, minor = sys.version_info[:2]
if (major, minor) != ($MIN_PYTHON_MAJOR, $MIN_PYTHON_MINOR):
    print(f"Unsupported Python version: {sys.version.split()[0]} (required: $MIN_PYTHON_MAJOR.$MIN_PYTHON_MINOR.x)")
    raise SystemExit(1)
print(f"Using Python: {sys.version.split()[0]} ({sys.executable})")
"@
$pyVersionCheck | & $VENV_PY -
if ($LASTEXITCODE -ne 0) { exit 1 }

# Validate required modules
$depCheck = @"
import importlib.util
import os
import re
required_modules = ["flask", "openai", "anthropic", "PyInstaller", "qdrant_client"]
missing = [name for name in required_modules if importlib.util.find_spec(name) is None]
if missing:
    print("Missing required Python modules in build environment:", ", ".join(missing))
    raise SystemExit(1)
import PyInstaller
expected_pyinstaller_version = "$PYINSTALLER_VERSION"
if PyInstaller.__version__ != expected_pyinstaller_version:
    print(
        f"PyInstaller {expected_pyinstaller_version} is required for durable worker process isolation; "
        f"found {PyInstaller.__version__}"
    )
    raise SystemExit(1)
"@
$depCheck | & $VENV_PY -
if ($LASTEXITCODE -ne 0) {
  Write-Host ""
  Write-Host "Dependency check failed."
  if ($env:UNCHAIN_BUILD_SKIP_INSTALL -eq "1") {
    Write-Host "UNCHAIN_BUILD_SKIP_INSTALL=1 is set, but required modules are missing."
    Write-Host "Either unset UNCHAIN_BUILD_SKIP_INSTALL or install dependencies into: $VENV_DIR"
  } else {
    Write-Host "Please ensure pip install completed successfully in: $VENV_DIR"
  }
  exit 1
}

# Prepare output directories
$DIST_DIR = Join-Path $ROOT_DIR "unchain_runtime\dist\windows"
$BUILD_DIR = Join-Path $ROOT_DIR "unchain_runtime\build\pyinstaller-windows"
$SPEC_DIR = Join-Path $ROOT_DIR "unchain_runtime\build\spec-windows"

New-Item -ItemType Directory -Force -Path $DIST_DIR | Out-Null
New-Item -ItemType Directory -Force -Path $BUILD_DIR | Out-Null
New-Item -ItemType Directory -Force -Path $SPEC_DIR | Out-Null

$exePath = Join-Path $DIST_DIR "unchain-server.exe"
if (Test-Path $exePath) { Remove-Item $exePath -Force }

$ENTRYPOINT = Join-Path $ROOT_DIR "unchain_runtime\server\main.py"

# PyInstaller must resolve Unchain only from the installed immutable wheel.
$env:PYTHONPATH = ""

# Build with PyInstaller
$runtimeBinaryArgs = Get-PythonRuntimeBinaryArgs -PythonPath $VENV_PY
$pyinstallerArgs = @(
  "-m", "PyInstaller",
  "--clean",
  "--noconfirm",
  "--onefile",
  "--name", "unchain-server",
  "--distpath", $DIST_DIR,
  "--workpath", $BUILD_DIR,
  "--specpath", $SPEC_DIR,
  "--collect-submodules", "unchain",
  "--collect-submodules", "openai",
  "--collect-submodules", "anthropic",
  "--collect-data", "unchain",
  "--add-data", "${MCP_REGISTRY_JSON};resources",
  "--hidden-import", "unchain",
  "--hidden-import", "unchain.runtime",
  "--hidden-import", "unchain.tools",
  "--hidden-import", "unchain.tools.tool",
  "--hidden-import", "unchain.tools.toolkit",
  "--hidden-import", "unchain.tools.registry",
  "--hidden-import", "unchain.tools.catalog",
  "--hidden-import", "unchain.schemas",
  "--hidden-import", "unchain.schemas.response",
  "--hidden-import", "unchain.input",
  "--hidden-import", "unchain.input.media",
  "--hidden-import", "unchain.toolkits",
  "--hidden-import", "unchain.memory",
  "--hidden-import", "unchain.memory.manager",
  "--hidden-import", "unchain.memory.qdrant",
  # main.py imports these private entries lazily, so freeze them explicitly.
  "--hidden-import", "durable_job_runtime",
  "--hidden-import", "vault_sink_job_supervisor",
  "--hidden-import", "vault_sink_worker",
  "--hidden-import", "openai",
  "--hidden-import", "anthropic",
  # Outbound TLS trust (server/net_tls.py). The frozen binary cannot rely on
  # OpenSSL's compiled-in cert path, so both trust sources are collected
  # explicitly. truststore loads its platform backend dynamically.
  "--collect-submodules", "truststore",
  "--hidden-import", "truststore",
  "--collect-data", "certifi",
  "--hidden-import", "certifi",
  "--collect-submodules", "qdrant_client",
  "--hidden-import", "qdrant_client",
  "--hidden-import", "qdrant_client.http",
  "--hidden-import", "qdrant_client.http.models",
  "--hidden-import", "qdrant_client.local",
  "--hidden-import", "qdrant_client.local.local_collection"
) + $runtimeBinaryArgs + @(
  $ENTRYPOINT
)

Write-Host "Running PyInstaller ..."
& $VENV_PY @pyinstallerArgs
if ($LASTEXITCODE -ne 0) { Write-Error "PyInstaller failed"; exit 1 }

Write-Host "Built unchain server:"
Write-Host "  $DIST_DIR\unchain-server.exe"

# The Electron main process accepts Windows Vault execution only when this
# build-time record matches the installed sidecar byte-for-byte.  Its wheel and
# manifest values come from the immutable artifact evidence already verified
# above; the sidecar hash is calculated only after PyInstaller has emitted it.
$sidecarProvenancePath = Join-Path $DIST_DIR "windows-vault-runtime-provenance.v1.json"
$appArtifactIdentityPath = Join-Path $ROOT_DIR ".local\unchain-artifact-identity.v1.json"
$artifactEvidence = Get-Content -LiteralPath $UNCHAIN_ARTIFACT_EVIDENCE_PATH -Raw | ConvertFrom-Json
# `powershell.exe` on supported Windows build hosts can predate the
# Get-FileHash cmdlet.  Use the .NET cryptography API so the provenance record
# is produced by every supported host rather than leaving a bare sidecar.
$sidecarDigestBytes = [System.Security.Cryptography.SHA256]::Create().ComputeHash(
  [System.IO.File]::ReadAllBytes($exePath)
)
$sidecarDigest = "sha256:" + [System.BitConverter]::ToString($sidecarDigestBytes).Replace("-", "").ToLowerInvariant()
$runtimeProvenance = [ordered]@{
  arch = "x64"
  runtime_manifest_digest = [string]$artifactEvidence.runtime_manifest.manifest_digest
  schema = "pupu.windows-vault-provenance.v1"
  sidecar_sha256 = $sidecarDigest
  unchain_wheel_sha256 = [string]$artifactEvidence.artifact.sha256
}
[System.IO.File]::WriteAllText(
  $sidecarProvenancePath,
  ($runtimeProvenance | ConvertTo-Json -Compress),
  [System.Text.UTF8Encoding]::new($false)
)
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $appArtifactIdentityPath) | Out-Null
$appArtifactIdentity = [ordered]@{
  runtime_manifest_digest = [string]$artifactEvidence.runtime_manifest.manifest_digest
  schema = "pupu.windows-unchain-artifact-identity.v1"
  sidecar_sha256 = $sidecarDigest
  unchain_wheel_sha256 = [string]$artifactEvidence.artifact.sha256
}
[System.IO.File]::WriteAllText(
  $appArtifactIdentityPath,
  ($appArtifactIdentity | ConvertTo-Json -Compress),
  [System.Text.UTF8Encoding]::new($false)
)
Write-Host "  $sidecarProvenancePath"
Write-Host "  $appArtifactIdentityPath"

"""The packaged Main sets the protocol only after verifying its signed release."""
import os


def product_cli_enabled():
    expected = os.environ.get("PUPU_CLI_CHAT_RUNTIME_PROTOCOL", "")
    if not expected:
        return False
    from unchain.runtime.runtime_protocol import runtime_protocol_manifest
    actual = runtime_protocol_manifest().get("manifest_digest")
    return bool(actual and expected == actual)

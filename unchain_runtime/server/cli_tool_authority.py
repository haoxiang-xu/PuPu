"""Consume the Main-only CLI tool authority before application imports."""
import os
import re


def consume_cli_tool_authority():
    coordinate = os.environ.pop('PUPU_CLI_TOOLS_AUTH_FD', '')
    if coordinate != '4':
        return None
    data = b''
    try:
        while len(data) < 69:
            chunk = os.read(4, 69 - len(data))
            if not chunk:
                break
            data += chunk
    except OSError:
        return None
    finally:
        try:
            os.close(4)
        except OSError:
            pass
    if not re.fullmatch(rb'v1:[a-f0-9]{64}\n', data):
        return None
    return data[3:-1].decode('ascii')

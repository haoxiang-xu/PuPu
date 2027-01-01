import os
import subprocess
import sys
from pathlib import Path

import pytest

SERVER = str(Path(__file__).resolve().parents[1])


@pytest.mark.parametrize(('frame', 'accepted'), [
    (b'v1:' + b'a' * 64 + b'\n', True),
    (b'', False), (b'v1:' + b'a' * 63 + b'\n', False),
    (b'v2:' + b'a' * 64 + b'\n', False),
    (b'v1:' + b'a' * 64 + b'\nextra', False),
])
def test_fd_frame_and_environment_are_consumed(frame, accepted):
    # The child owns FD 4; no persistent key, process environment or argv is used.
    read_fd, write_fd = os.pipe()
    try:
        os.write(write_fd, frame)
        os.close(write_fd)
        write_fd = -1
        script = '''import os,sys\nsys.path.insert(0,sys.argv[1])\nos.dup2(int(sys.argv[2]),4)\nos.environ['PUPU_CLI_TOOLS_AUTH_FD']='4'\nfrom cli_tool_authority import consume_cli_tool_authority\nvalue=consume_cli_tool_authority()\nassert 'PUPU_CLI_TOOLS_AUTH_FD' not in os.environ\ntry: os.fstat(4); raise AssertionError('fd still open')\nexcept OSError: pass\nassert (value == 'a'*64) == (sys.argv[3]=='yes')\n'''
        result = subprocess.run([sys.executable, '-IB', '-c', script, SERVER, str(read_fd), 'yes' if accepted else 'no'], pass_fds=(read_fd,), capture_output=True, timeout=5)
        assert result.returncode == 0, result.stderr.decode()
    finally:
        os.close(read_fd)
        if write_fd >= 0:
            os.close(write_fd)

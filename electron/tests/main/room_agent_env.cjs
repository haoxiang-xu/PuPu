// The room client finds the agent session it runs in by itself (pairing
// registers it for waking, #484): a Claude Code session above it, a Codex
// thread's CODEX_THREAD_ID. A test run inside a real Claude Code or Codex
// session must not find that one, or PuPu would wake the real session.
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-test-claude-"));
delete process.env.CODEX_THREAD_ID;
delete process.env.CLAUDECODE;

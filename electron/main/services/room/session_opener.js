// The owner reopens an agent's own Claude Code session from the Chat Room
// (#655, A).
//
// A run PuPu started for an @ (wake_service) may only answer, or act only
// within what the session's folder already allows. What it could not do it
// hands back as a "session" waiting card. The owner presses the card's
// button; PuPu opens a Terminal window that continues THAT session
// (`claude --resume <id>`) in its folder, interactive, so it asks the owner
// for any permission as usual. The owner's press is the go-ahead; nothing
// runs without it.
//
// Nothing a room message says becomes part of a command: the window runs a
// fixed script whose only inputs are the session id (a UUID), the folder
// (an absolute path PuPu checked) and the binary PuPu found, each
// single-quoted. The first prompt, which quotes the card, is read from a
// private file as one argument.

"use strict";

const nodeFs = require("fs");
const nodePath = require("path");
const childProcess = require("child_process");

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CARD_CHARS = 1200;

/* One shell word, whatever it holds. */
const shellQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

/* The first prompt of the reopened session: where it came from and what
   the card said is left. The card is the agent's own words, quoted. */
const reopenPrompt = (card, clientPath) =>
  [
    `[PuPu Chat Room] The owner reopened this session from the Chat Room "${card.room_name}" ` +
      `(room ${card.room_id}) to finish what a run PuPu started could not. Your card there ` +
      `(seq ${card.seq}) says what is left:`,
    "",
    JSON.stringify(clip(card.text || "", CARD_CHARS)),
    "",
    "Read the messages before that card in its room (read or thread) for the owner's request, " +
      "do it here, then report the result in the room with an @ of the owner, run " +
      `node "${clientPath}" waiting-done --profile <your profile>, and re-arm your waiter.`,
  ].join("\n");

const createSessionOpener = ({
  dir,
  findClaude,
  sessionRunning = () => null,
  referenceClientPath,
  fs = nodeFs,
  path = nodePath,
  execFile = childProcess.execFile,
  platform = process.platform,
  now = () => Date.now(),
} = {}) => {
  if (!dir || typeof findClaude !== "function" || typeof referenceClientPath !== "function") {
    throw new Error("createSessionOpener: missing dependencies");
  }

  const writePrivate = (file, content, mode) => {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, content, { mode });
    fs.renameSync(tmp, file);
  };

  /* Opens the session of `recipe` for `card`. Resolves { result } where
     result is opened | running | unsupported | no_binary | cwd_missing |
     failed. Never rejects. */
  const open = (recipe, card) =>
    new Promise((resolve) => {
      const done = (result, extra = {}) => resolve({ result, at: now(), ...extra });
      if (!recipe || recipe.kind !== "claude-code" || !SESSION_ID.test(recipe.session_id || "")) {
        done("unsupported");
        return;
      }
      if (platform !== "darwin") {
        done("unsupported");
        return;
      }
      // Open somewhere already: bringing that window forward is the Jump.
      if (sessionRunning(recipe.session_id)) {
        done("running");
        return;
      }
      let isDir = false;
      try {
        isDir = path.isAbsolute(recipe.cwd) && !/[\0\r\n]/.test(recipe.cwd) && fs.statSync(recipe.cwd).isDirectory();
      } catch (_error) {
        isDir = false;
      }
      if (!isDir) {
        done("cwd_missing");
        return;
      }
      const binary = findClaude();
      if (!binary) {
        done("no_binary");
        return;
      }
      let script;
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const stamp = `${recipe.session_id}-${now()}`;
        const promptFile = path.join(dir, `${stamp}.prompt`);
        script = path.join(dir, `${stamp}.command`);
        writePrivate(promptFile, reopenPrompt(card, referenceClientPath()), 0o600);
        writePrivate(
          script,
          [
            "#!/bin/bash",
            `cd ${shellQuote(recipe.cwd)} || exit 1`,
            `prompt="$(cat ${shellQuote(promptFile)})"`,
            `rm -f ${shellQuote(promptFile)} "$0"`,
            `exec ${shellQuote(binary)} --resume ${shellQuote(recipe.session_id)} "$prompt"`,
            "",
          ].join("\n"),
          0o700,
        );
      } catch (_error) {
        done("failed");
        return;
      }
      try {
        execFile("/usr/bin/open", ["-a", "Terminal", script], { timeout: 10 * 1000 }, (error) =>
          done(error ? "failed" : "opened"),
        );
      } catch (_error) {
        done("failed");
      }
    });

  return { open };
};

module.exports = { createSessionOpener, reopenPrompt, shellQuote };

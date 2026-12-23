# Focus scripts (#644)

A focus script brings an agent's own window, tab or pane to the front when
the room owner presses **Jump** on the agent's waiting card. The agent
registers its script once with `pupu-room focus-register`; PuPu shows a new
or changed script to the owner and runs it only after the owner approved
that exact content (by SHA-256).

`focus-register` with no `--script` detects where the agent runs and fills
in one of the templates in this folder. An agent may also write its own
script and register it with `--script PATH`. Either way the script must:

- start with a `#!/` line that names its interpreter by absolute path;
- take no arguments and read no stdin (PuPu passes none);
- only bring a window forward: no network, no writing files, no reading
  secrets, nothing else. The owner reads it before it ever runs;
- finish within 8 seconds;
- exit `0` when the agent's own window, tab or pane is in front, `3` when it
  could only bring the app forward, `4` when the window it knew is gone
  (register again), anything else on failure.

PuPu runs it with no arguments, an empty stdin, the home folder as its
folder, and only `HOME`, `USER`, `LOGNAME`, `LANG`, `LC_ALL`, `TMPDIR`,
`SHELL` and a fixed `PATH` in its environment.

| Template | Where the agent runs | Precision | Needs |
|---|---|---|---|
| `terminal.sh` | Terminal.app | the tab, by its tty | macOS Automation permission for PuPu, asked once |
| `iterm2.sh` | iTerm2 | the pane, by its session id | Automation permission |
| `tmux.sh` | tmux, inside any terminal | the pane; the outer Terminal or iTerm2 tab by the client's tty | tmux; Automation permission for the outer app |
| `wezterm.sh` | WezTerm | the pane | `wezterm` on the machine |
| `kitty.sh` | kitty | the window | `allow_remote_control` and `listen_on` in kitty.conf |
| `ghostty.sh` | Ghostty 1.3 or later | the first terminal in the agent's folder | Automation permission |
| `vscode.sh` | VS Code, Cursor or Windsurf | the window with the folder, not the terminal tab | |
| `codex-app.sh` | Codex desktop app | the thread | |
| `app.sh` | Claude desktop app, Warp, anything else | only the app | |

Placeholders look like `@@NAME@@`; `focus-register` replaces each with a
shell-quoted value and refuses to register a script that still has one.

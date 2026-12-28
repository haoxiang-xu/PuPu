#!/bin/sh
# pupu-room focus script (#644): a tmux pane, then the terminal tab that
# shows that tmux client (by the client's tty) in front.
# Exit 0: pane selected and its terminal tab in front. 3: pane selected,
# only the terminal app in front. 4: the pane is gone.
TMUX_BIN=@@TMUX_BIN@@
SOCKET=@@SOCKET@@
PANE=@@PANE@@
CLIENT_TTY=@@CLIENT_TTY@@
OUTER=@@OUTER@@
"$TMUX_BIN" -S "$SOCKET" display-message -p -t "$PANE" '#{pane_id}' >/dev/null 2>&1 || exit 4
if [ -n "$CLIENT_TTY" ]; then
  "$TMUX_BIN" -S "$SOCKET" switch-client -c "$CLIENT_TTY" -t "$PANE" >/dev/null 2>&1
fi
"$TMUX_BIN" -S "$SOCKET" select-window -t "$PANE" >/dev/null 2>&1 || exit 4
"$TMUX_BIN" -S "$SOCKET" select-pane -t "$PANE" >/dev/null 2>&1 || exit 4
case "$OUTER" in
  terminal)
    out=$(/usr/bin/osascript - "$CLIENT_TTY" <<'APPLESCRIPT'
on run argv
  set target to item 1 of argv
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is target then
          set miniaturized of w to false
          set selected of t to true
          set index of w to 1
          activate
          return "focused"
        end if
      end repeat
    end repeat
    activate
  end tell
  return "app"
end run
APPLESCRIPT
    ) || exit 3
    [ "$out" = "focused" ] && exit 0
    exit 3
    ;;
  iterm2)
    out=$(/usr/bin/osascript - "$CLIENT_TTY" <<'APPLESCRIPT'
on run argv
  set target to item 1 of argv
  tell application "iTerm2"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if tty of s is target then
            tell w to select
            tell t to select
            tell s to select
            activate
            return "focused"
          end if
        end repeat
      end repeat
    end repeat
    activate
  end tell
  return "app"
end run
APPLESCRIPT
    ) || exit 3
    [ "$out" = "focused" ] && exit 0
    exit 3
    ;;
  "")
    exit 3
    ;;
  *)
    /usr/bin/open -a "$OUTER" >/dev/null 2>&1
    exit 3
    ;;
esac

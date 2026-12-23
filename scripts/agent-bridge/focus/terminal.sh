#!/bin/sh
# pupu-room focus script (#644): the Terminal.app tab whose tty is below.
# Exit 0: tab in front. 3: only Terminal. 4: no tab has this tty any more.
TTY=@@TTY@@
out=$(/usr/bin/osascript - "$TTY" <<'APPLESCRIPT'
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
  return "not_found"
end run
APPLESCRIPT
) || exit 1
[ "$out" = "focused" ] && exit 0
exit 4

#!/bin/sh
# pupu-room focus script (#644): the iTerm2 session (pane) with the id below,
# the part of ITERM_SESSION_ID after the colon.
# Exit 0: pane in front. 4: no session has this id any more.
SESSION=@@SESSION@@
out=$(/usr/bin/osascript - "$SESSION" <<'APPLESCRIPT'
on run argv
  set target to item 1 of argv
  tell application "iTerm2"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if unique id of s is target then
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
  return "not_found"
end run
APPLESCRIPT
) || exit 1
[ "$out" = "focused" ] && exit 0
exit 4

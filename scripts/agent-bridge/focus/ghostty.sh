#!/bin/sh
# pupu-room focus script (#644): the first Ghostty terminal whose working
# directory is the folder below. Needs Ghostty 1.3 or later (AppleScript).
# Two terminals in the same folder cannot be told apart: the first wins.
# Exit 0: a terminal in that folder is in front. 4: none is.
FOLDER=@@FOLDER@@
out=$(/usr/bin/osascript - "$FOLDER" <<'APPLESCRIPT'
on run argv
  set target to item 1 of argv
  tell application "Ghostty"
    set hits to every terminal whose working directory is target
    if (count of hits) is 0 then
      activate
      return "not_found"
    end if
    focus item 1 of hits
    activate
  end tell
  return "focused"
end run
APPLESCRIPT
) || exit 1
[ "$out" = "focused" ] && exit 0
exit 4

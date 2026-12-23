#!/bin/sh
# pupu-room focus script (#644): the editor window that has the folder
# below open (VS Code, Cursor or Windsurf: APP below). Editors offer no way
# to pick one terminal tab or chat tab from outside, so this is the window.
# Exit 3: the window (not the tab) is in front.
APP=@@APP@@
FOLDER=@@FOLDER@@
/usr/bin/open -a "$APP" "$FOLDER" >/dev/null 2>&1 || exit 1
exit 3

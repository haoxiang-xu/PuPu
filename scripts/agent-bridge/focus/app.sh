#!/bin/sh
# pupu-room focus script (#644): only the app below, for hosts that offer
# no way to pick one session from outside (the Claude desktop app, Warp).
# Exit 3: the app is in front, not a particular session.
APP=@@APP@@
/usr/bin/open -a "$APP" >/dev/null 2>&1 || exit 1
exit 3

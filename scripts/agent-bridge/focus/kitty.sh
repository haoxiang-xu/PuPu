#!/bin/sh
# pupu-room focus script (#644): the kitty window with the id below
# (KITTY_WINDOW_ID), over kitty's remote-control socket (KITTY_LISTEN_ON).
# Needs allow_remote_control and listen_on in kitty.conf.
# Exit 0: window in front. 4: the window is gone.
KITTEN_BIN=@@KITTEN_BIN@@
SOCKET=@@SOCKET@@
WINDOW=@@WINDOW@@
"$KITTEN_BIN" @ --to "$SOCKET" focus-window --match "id:$WINDOW" >/dev/null 2>&1 || exit 4
/usr/bin/open -a kitty >/dev/null 2>&1 || true
exit 0

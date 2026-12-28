#!/bin/sh
# pupu-room focus script (#644): the WezTerm pane with the id below
# (WEZTERM_PANE), through the GUI's socket (WEZTERM_UNIX_SOCKET).
# Exit 0: pane in front. 4: the pane is gone.
WEZTERM_BIN=@@WEZTERM_BIN@@
SOCKET=@@SOCKET@@
PANE=@@PANE@@
WEZTERM_UNIX_SOCKET="$SOCKET" "$WEZTERM_BIN" cli activate-pane --pane-id "$PANE" >/dev/null 2>&1 || exit 4
/usr/bin/open -a WezTerm >/dev/null 2>&1 || true
exit 0

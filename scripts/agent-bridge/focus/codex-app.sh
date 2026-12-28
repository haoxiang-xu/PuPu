#!/bin/sh
# pupu-room focus script (#644): the Codex desktop app's thread with the id
# below (CODEX_THREAD_ID), through its codex://threads/<id> link.
# Exit 0: the app opened that thread.
THREAD=@@THREAD@@
/usr/bin/open "codex://threads/$THREAD" >/dev/null 2>&1 || exit 1
exit 0

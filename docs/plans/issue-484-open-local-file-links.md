# Open local file links in the default app (#484)

A link in a chat answer or a Teams message that points at a file on this
computer opens in the system's default app (HTML in the default browser,
PDF in Preview). Before this, Teams rendered such links as text, and Chat
either showed a dead link (packaged) or navigated the app window to the path
(development), the bug 217d4d9b fixed for Teams only.

## Behavior

- Absolute targets only: `/Users/...`, `C:\...`, `~/...`, `file:///...`.
  A relative path stays text with its target as the tooltip, because a chat
  can have several workspaces and there is no single folder to resolve it in.
- The main process resolves the real file (`fs.realpathSync`, so a symlink is
  judged by its target) and opens it with `shell.openPath` only when its
  extension is on a document/media allowlist. Every other type, including
  scripts, executables, app bundles, shortcuts, macro-enabled Office files and
  files without an extension, is revealed in Finder / Explorer with
  `shell.showItemInFolder` and never opened. A plain folder opens in the file
  manager; a folder with an extension (`Foo.app`) is only revealed.
- Network locations (`file://server/...`, `//server`, `\\server`) are refused.
- A missing file or a failed open shows an error toast.
- Mail links (`mailto:`) now leave the app for the mail client. The window
  open handler used to forward http(s) only, so a mailto link with
  `target=_blank` did nothing.

## Context menu (follow-up)

Right-click on a file link or a Teams file card offers Open (same as a
click), Show in Finder / Explorer (reveal only, any type, never opens it) and
Copy path. The menu keyboard-opens with the menu key or Shift+F10.

## Boundary contracts

### BC-001 renderer → main `unchain:open-local-file`

- Producer: `window.unchainAPI.openLocalFile(path)` (preload
  `electron/preload/bridges/unchain_bridge.js`), called through
  `runtimeBridge.openLocalFile` by `LocalFileLink`.
- Consumer: `runtimeService.openLocalFile` →
  `electron/main/services/runtime/local_file_open.js`.
- Request: `{ path: string }`, exactly one key. Admission: CLOSED. A
  non-string, empty or over-4096-character path is `invalid_path`; anything
  that does not resolve to an existing absolute local path is `not_found`;
  a socket, FIFO or device is `not_a_file`.
- Reply: CLOSED `{ ok: boolean, action: "opened" | "revealed" | "", error:
  "" | "invalid_path" | "not_found" | "not_a_file" | "open_failed" }`. The
  shell's own error text is not forwarded.
- Identity, version: none. The channel is new; an older main process without
  it makes `isOpenLocalFileAvailable()` false and the bridge throws
  `bridge_unavailable`, which the link reports as "Couldn't open this file".

### BC-002 Markdown sanitizer → link component

- Producer: `renderSafeMarkdown` (`safe_markdown.js`). Consumer: the `a`
  component (`MarkdownLocalAwareLink` in Chat, `RoomLink` in Teams).
- A local target is passed as `data-local-href` and never as `href`;
  `localFileHref` decides what is local. Web, mail and fragment links keep
  their `href` as before. Admission: CLOSED (the existing safeUrl rules for
  `href` are unchanged).

### BC-003 renderer → main `unchain:show-local-file-in-folder`

Same producer side (`showLocalFileInFolder(path)`), consumer
`runtimeService.showLocalFileInFolder`. Request CLOSED `{ path }`; reply CLOSED
`{ ok, action: "revealed" | "", error }`. Resolution is the one BC-001 uses
(network locations refused, relative refused); it never calls
`shell.openPath`, so it needs no allowlist.

### SEQ

NOT_APPLICABLE: opening a file is a stateless, user-initiated action. It
reads no chat, run or persisted state, so the first/second message,
interaction, retry, resume and sidecar-restart cells cannot change its
outcome.

## Acceptance

| AC | Check | Evidence |
| --- | --- | --- |
| AC-001 | Allowlisted types open with `shell.openPath` on the real path | `electron/tests/main/local_file_open.test.cjs` "opens %s" |
| AC-002 | Scripts, executables, shortcuts, macro files, no-extension files are only revealed | same, "only reveals %s" |
| AC-003 | A symlink is judged by its target | same, "checks the real file behind a symlink" |
| AC-004 | Folder opens, bundle-like folder is revealed | same, "opens a plain folder" |
| AC-005 | file URL, percent-encoding, `~`, `:line` and `#Ln` suffix resolve | same, "accepts file URLs" |
| AC-006 | Relative, network, NUL, empty, non-string, oversized are refused with nothing opened | same, "refuses a %s" |
| AC-007 | Reply key set is exactly `{ok, action, error}` | same, `expectClosed` in every case |
| AC-008 | Preload sends exactly `{ path }` on the channel | `electron/tests/preload/api_contract.test.cjs` |
| AC-009 | Local targets never become an `href`; web/mail/fragment unchanged | `src/BUILTIN_COMPONENTs/markdown/markdown.security.test.js` |
| AC-010 | Click opens through the bridge; not-found and failure toast; relative stays text | `src/COMPONENTs/local-file-link/local_file_link.test.js` |
| AC-011 | Teams: web link outside, absolute file openable, relative and fragment inert | `src/COMPONENTs/rooms/rooms.test.js` |
| AC-013 | Reveal shows any type and never opens; refuses missing, network, relative, empty | `local_file_open.test.cjs` "show in Finder" |
| AC-014 | Right-click menu: reveal calls only reveal, copy writes the decoded path, menu clicks reach neither the link nor the message | `local_file_link.test.js` "right-click offers" |
| AC-015 | Preload sends exactly `{ path }` for reveal | `api_contract.test.cjs` |
| AC-012 | mailto and https go to `openExternal`; `file:` never loads in the window | `electron/tests/main/main_window.test.cjs` |

Not yet run: a click in the real packaged app on macOS and Windows.

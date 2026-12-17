# Update the packaged WebSocket dependency

On baseline `62367d63`, the root npm audit recorded four high-severity dependency entries. The direct findings are [GHSA-mxfr-rg9v-vp3c](https://github.com/advisories/GHSA-mxfr-rg9v-vp3c) and [GHSA-pgmr-8h6h-x8vv](https://github.com/advisories/GHSA-pgmr-8h6h-x8vv) against `websocket-driver 0.8.2`. npm propagates the same advisories through SockJS, webpack-dev-server and react-scripts. The published v0.2.0 macOS arm64 ZIP contains this chain in `app.asar` with `websocket-driver 0.7.5`. The ZIP matches the published SHA-256 `24522b6f2fd09e0e087416cc3d9af179db3e1da313daeccd71c32aacdafe174e`.

## BC-570 · Dependency installation and packaging

The root npm lock produces the installed module tree. Preserve the existing top-level override and select the integrity-pinned `websocket-driver 0.8.3` archive for both SockJS and Faye. Both advisories name that release as patched. It preserves the module entry points, Node requirement and dependency ranges used by these callers. npm's frozen-lock install rejects mismatched registry bytes. Electron Builder consumes the same installed production dependency tree for `app.asar`. The packaged main window loads the built web entry point from disk. The WebSocket server path is used by the development server.

## SEQ-570 · Build the corrected package

Install from the corrected lock, verify both consumers and package from that installation. Inspect the resulting archive for the corrected dependency before distributing a new release. The separately staged MCP npm runtime follows its own pins and checks. Treat published installer artifacts as immutable.

## AC-570 · Acceptance

- The lock contains one `websocket-driver` entry at 0.8.3. Both installed consumers resolve that copy, and the existing loopback WebSocket compatibility test still passes.
- The complete root audit and production-only audit clear both upstream advisories and their high-severity parent entries. Verify that the packaged archive contains the same patched module bytes.
- Apply the existing Release QA and native MCP checks to the source change. Qualify signed installers against their own built artifacts before distribution.

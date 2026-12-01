# PuPu source recovery — 2026-11-30

Selected source, plans, configuration and reviewed UI references preserved during authorized clone cleanup.

- \`recovery-manifest.jsonl.gz\` maps every retained variant to its original source container and path, content SHA-256, size and original branch/HEAD when available.
- \`recovery-bases.json\` contains only sanitized recovery-base metadata. A null HEAD means the historical backup did not record a usable base.
- \`blobs/\` stores deduplicated payloads. Inspect the matching original HEAD and choose the appropriate variant before restoring a file or applying a patch.
- Records with \`byte_exact: false\` contain explicit credential redactions or qualified transformations. Their original and archived hashes are separate.
- \`recovery_scope\` describes source-only notebooks and filtered nested patches. Notebook outputs, execution state, attachments and unrelated metadata were omitted.
- Text payloads passed UTF-8, actual-NUL, size and SHA checks. Stored patches passed \`git apply --numstat --allow-empty\` parsing without applying them.
- Runtime databases were retained privately. Dependency trees, caches, generated applications, raw logs/captured state, private configuration and unreviewed binary assets were excluded.

These artifacts support manual recovery. They do not automatically modify a working tree or select a runtime.

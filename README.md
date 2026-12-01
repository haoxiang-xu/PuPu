# Archived source from three old ticket-459 app copies

This is an inert, unvalidated source-recovery payload, not a runnable app or a release candidate. Dependencies, local profiles, databases, keys, captures, logs and generated output were excluded without reading their contents. Originals were not changed or deleted.

`file-map.jsonl.gz` maps each original app/path/mode/byte count and SHA to either a deduplicated `blobs/` payload or an exact blob at the same path in an immutable public PuPu commit. Publicly preserved fonts and assets are referenced rather than copied again. Every retained payload blob is referenced by that map.

Some prospective source values were conservatively redacted; those records have `byte_exact: false`, original and payload hashes, and rule counts. This can change test or UI-label behavior and must not be mistaken for validated implementation. Final Gitleaks 8.30.1 scanning of the remaining payload returned zero findings; that is bounded secret-screening evidence, not an exhaustive privacy guarantee. See preparation-summary.json for exact counts, remote source anchors and exclusions.

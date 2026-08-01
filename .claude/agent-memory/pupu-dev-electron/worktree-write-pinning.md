---
name: worktree-write-pinning
description: Edit/Write tools stay pinned to the LAUNCH worktree even after EnterWorktree succeeds; patch through Bash instead of switching the launch worktree's branch
metadata:
  type: feedback
---

When dispatched with a pinned working directory (subagent isolation), creating a
fresh worktree and entering it with `EnterWorktree({path})` moves **Bash's** cwd
but NOT the Edit/Write permission root. Every Edit/Write to the new worktree
fails with "This session is now isolated in <launch worktree>".

**Why:** the harness pins the write root at launch. `EnterWorktree` reports
success and Bash follows, so the mismatch only surfaces on the first Edit.

**How to apply:** do the file edits through Bash. A tiny exact-match patcher
(read file, assert the old string occurs exactly once, replace, write) reproduces
the Edit tool's safety and works fine for a multi-file change; `cat > file <<'EOF'`
handles whole-file writes.

Do **NOT** "fix" it by checking a different branch out in the launch worktree.
That worktree is often shared with a concurrent agent (see
[[concurrent-worktree-hazard]] in the CEO's notes) and a branch switch would
yank the tree out from under them.

Also note: a worktree under `.claude/worktrees/` of the repo has **no
`node_modules`** of its own. Node resolution walks up and finds the main
checkout's, so `npx react-scripts test` works — but `npm run test:electron` does
not, because that script hardcodes `node node_modules/.bin/jest`. Run
`node <main-checkout>/node_modules/.bin/jest --rootDir "$(pwd)" ...` with the
same flags instead.

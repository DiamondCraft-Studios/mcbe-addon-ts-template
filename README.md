# be-ts-template

BE TS Template Project

## Git worktrees

Run `npm run hooks-setup` once per clone. New worktrees then start small and grow as they are used; the folders are listed in [`tools/worktree.json`](tools/worktree.json).

| Command | What it does |
|---|---|
| `npm run wt` | Shows the worktree's size, what is left out and what can be rebuilt |
| `npm run wt -- slim` | Deletes packages and build output. Run it once a PR is open, and keep the worktree until the merge. It never touches source |

The npm scripts install missing packages by themselves. Before calling `npx` or `tsc` directly in a new worktree, run `npm run deps`.

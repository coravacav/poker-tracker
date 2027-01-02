<!-- convex-ai-start -->

This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read
`convex/_generated/ai/guidelines.md` first** for important guidelines on
how to correctly use Convex APIs and patterns. The file contains rules that
override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running
`npx convex ai-files install`.

<!-- convex-ai-end -->

## Landing changes

- **Work on `main` and push to `main`.** No feature branches, pull requests or
  worktrees, for subagents too: one writer at a time in the main checkout. Before
  pushing, run the checks and `git fetch`. Push only as a fast-forward, never by force.
- **Pushing to `main` deploys.** Cloudflare Workers Builds then releases the Convex
  backend and the site. To see that it took, look at the commit's
  "Workers Builds: poker-tracker" check.
- **Don't run `bun run deploy` locally.** It releases the Convex backend first, then
  fails at `wrangler deploy` on a machine where Wrangler isn't signed in, which leaves
  the new backend with the old site.

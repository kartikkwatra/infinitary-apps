# Scripts of GitHub's review and closing jobs

`tests/outside-review-scripts.integration.test.ts` runs bash and Node over each job of `outside-review.yml` and `intake-closing.yml`:
it loads the job's scripts from a scratch copy with no `node_modules`,
plus only what the job's own `npm install` steps put there through a stand-in npm.
It also runs a review trial's list step, its readers' files step and its deciding step over a scratch git repository.
It keeps the 5 s default.

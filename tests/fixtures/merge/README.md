# Merge study

From the repository root with dependencies and full Git history, point this command at an existing empty directory outside the checkout:

```sh
node scripts/merge-study.ts rebuild "$OUTPUT_DIR"
```

It writes `training.jsonl` and `development.jsonl` without model calls, checks each split's SHA-256 against `study-manifest.json` and compares the later split byte for byte with `study-test.jsonl`. It never overwrites output. The original `eval.jsonl` and `readings.jsonl` remain separate benchmarks.

Each row uses the merge scorer's `input` and `expected` format. For training, use only the served question and state, not row identifiers, commit, split, votes or twin metadata. To render `mergeState`, look up each direction's `wordsSha` in the manifest's `readings` and key the resulting readings by that row's direction IDs. Keep both rows for a commit together when subsampling. Reserve the frozen split for final evaluation.

The source is the manifest's pinned public Git history. File stats and named test counts come from those changes; the card uses the commit subject. The remaining context and generic directions are scenarios, not historical permission. Training and development predate the cutoff. The frozen set uses changes on or after it and different wording. No private offers are inputs to the generator.

The manifest records up to three votes per base. A pair needs two identical answers matching its intended condition; unresolved and contradictory cases are excluded. A twin changes one input fact and takes the corresponding opposite label. This selects for clear examples, not the mix of decisions in everyday use. In particular, named-test counts cannot establish whether a test skipped at runtime or a table lost a row.

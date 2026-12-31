# The crewmate tool list's two lines

The prompt-budget check on main also reads the tool list served to a crewmate (`docs/testing.md`, "The prompt budget's two lines").
`tests/antigravity-tool-budget.test.ts` owns both lines and counts the list in Antigravity's own tokens (`docs/antigravity-client.md`, "The tool budget").

- **The hard line, 17,000 tokens.**
  The test fails past it in every check that merges or releases.
- **The budget, 16,000 tokens.**
  Only `node scripts/prompt-budget.ts` holds it, so a trim is filed before a change or a batch meets the hard line.
  A red run prints the reading and names the list, and the Automation rule that files a trim of the fixed prompts files this one too.
- **The trim.**
  It moves words into the tools' skills or their commands' help, field descriptions included, and loses no rule.
  Its target is the `trimTarget` the reading prints, 90% of the budget.

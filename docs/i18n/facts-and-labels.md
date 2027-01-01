# Facts, labels and sentences

Separate facts in one line are set apart by space, never by a dot, a slash or a bar, in every language.
Where the facts are one text, the space is `FACT_GAP` (`src/shared/factGap.ts`), an em space, which HTML does not fold as it folds two ordinary spaces.
A catalog file and the Android strings write it `\u2003`, so a reader sees it.
A line that reads as a sentence takes its language's ordinary punctuation instead, and a name only a screen reader says joins its facts with a comma.
`tests/message-facts.test.ts` refuses a message that joins facts with a dot, and names the few lines another change still redraws.

A message used only as a label starts with a capital in a language that has them, since no style capitalizes it.
`sentenceCase` (`src/shared/sentenceCase.ts`) does it for a word a label shares with a sentence.

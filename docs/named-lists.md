# Long lists

A list drawn through `src/shared/namedList.ts` never prints as one run of text: a sentence names a few and counts the rest, and the view opens every one as a row.
"Who draws what" names the places that use it, and "Where a whole list still prints" those that do not yet.

## In a sentence

A sentence names up to three things whole.
Past three it names the first three and how many more: `Waiting on WEB-1, WEB-2, WEB-3 and 32 more`.
`src/shared/namedList.ts` is the one owner of that number (`NAMES_IN_SENTENCE`) and of the shape:

- `namedLine(names, say, rows)` words a sentence around a list and,
  only where the sentence leaves a name out,
  carries every name as `rows`,
  each worded for a row, such as a key with its title.
- `fewSentences` does the same for whole sentences about one thing, such as what each wait waits for.
  A sentence made of two lists opens only the one it cut, so the button counts what the sentence counts.
- `fewNames` is the names alone, for a place with no rows to open.

The view that draws the sentence opens the rows in place: `NamedLines` (`src/renderer/src/design/panel/NamedLines.tsx`) puts a button under the sentence, and pressing it keeps the keyboard's place.
A card's body has no React, so its after-merge strip opens them with the body's own `<details>` (`src/renderer/src/cards/afterMergeStrip.ts`).
A place that can hold no rows, such as a tooltip, a live line or a phone's alert, names three and the count alone.

## A list of files or models

`NamesFold` draws it as one row with its count that opens to one per row.
A list of three or fewer starts open.

## Who draws what

| Place | Shape |
| --- | --- |
| A task's Waiting on line, its Waits on and Holds up rows | A sentence with rows |
| Drop task's question, on the record and on the board | A sentence for each: parts, tasks waiting, tasks working, cards still asking |
| A custom connection's file: its models, and what is left unused | A count that opens, a sentence with rows |
| Models with no price, in a budget's refusal | A sentence with rows |
| Models an account's check cannot run | A count that opens |
| A device waiting to update | A sentence with rows |
| The Share panel's files | A count that opens |
| An after-merge step's wait | A sentence with rows |
| Removing an account | A sentence with rows |
| Your organization's rules | A sentence with rows |

A list of checks has parts of its own (`CheckList`, `docs/forge.md`).

A question whose list opens keeps its buttons in view: the board's hold the bottom edge of its body while the rows scroll.

## Where a whole list still prints

These draw every name in one sentence and do not use `namedList.ts` yet:

- a queued task's wait on its board tile and its Tasks row, that row's screen-reader label, and the crew summary a circle shows on hover;
- a put-off step's status, saying which work brings its card back;
- the lists in Settings' Secrets and Community, a project's accounts, runbooks and knowledge.

## On iPhone, iPad and Android

Waiting on,
the drop question,
the Share panel's files and the after-merge steps are drawn natively with the same shapes:
`PhoneNamedLine` in each phone's kit,
and `PhoneNamedLines` (iOS) and `NamedLines` (Android) in each app.
The number comes from the generated phone contract (`namesInSentence`), and the shared scene fixture holds both phones' sentences and rows to the desktop's.

## What a model reads

Text served to a model keeps every name: a prompt, a tool's answer or a refusal never goes through `namedList.ts`.

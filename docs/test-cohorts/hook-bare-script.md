# The budget of the check on a hook's script named with no folder

`src/core/hooks/hookBareScript.bounded.test.ts` runs real `sh`, `bash`, Node, Python and Perl programs as a person's hooks, one for each of 1,440 command lines, eight at once.
Its bounded check has 120 s; its other cases keep vitest's 5 s default.

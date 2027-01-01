# A Windows run declares committed memory

Outside report #3556, reproduced on hosted Windows machines: two runs that declared 640 MiB each and committed 7,808 MiB started together, and Windows refused the second at 5,206 MiB, so it lost its result.
The heavy-run line counted the memory runs touch, while the memory ceiling counts what they commit, and no words a crewmate read said which one to declare.

What a crewmate is now told:

- On a Windows computer only, one more sentence in the heavy-run line of its prompt (about 50 tokens, `CREWMATE_WINDOWS_LOAD_LINE` in `src/core/pi/piResources.ts`): the memory it declares there is committed memory, and a run that declares too little can start and lose its result halfway.
  A Mac or Linux crewmate's prompt is byte for byte the same, and so is an Antigravity crewmate's everywhere.
- On a Windows computer only, the load command's bare answer, its `--help` under `run` and `run --help` say the same.
- On Windows the line a run ends with names the most memory it had committed and says to declare more than that for the same work.
- The `crew-memory` wake for a refused program adds the most the refused run had committed, that Windows counts committed memory, and, where that computer's line is on, to declare more than that when it starts the run again; when that reaches the whole ceiling, it says the work must use less memory instead.
- The `heavy-run-over-ask` wake on Windows says its figure is committed memory.

No served sentence is altered or removed for any other computer.
Homes: `src/core/pi/piResources.ts`, `src/core/axi/loadCommands.ts`, `resources/axi-bin/infinitary-load-run` and `JOB_WORDS` in `src/core/orchestrator/jobWakes.ts`.
The first mate's prompt and tools are unchanged, so its fixed context does not grow.

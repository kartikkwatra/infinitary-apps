# The sign-in app probe's budget

| File | Depends on | Budget |
| --- | --- | --- |
| `src/main/host/chrome/chromeReach.integration.test.ts` | the installed Google Chrome against a local site, a program listening on another port of this computer and the real connection guard; skipped where Chrome is not installed, or on a Linux computer with no display (a probe; the full check runs it in its Mac lane, `scripts/mac-unit-tests.ts`) | 15 s (about 0.5 s a case on Linux) |

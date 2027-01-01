# The budget of the Android device script's checks

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `tests/android-device-run.integration.test.ts` | a real shell runs the script an Android journey's class starts from, with stand-ins for `app_process`, `am` and `adb` that write down what they were given | 5 s default (Mac slowest case 0.71 s) |

# The budget of the installed Chrome's client certificate check

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/main/host/chrome/chromeEngine.clientCertificate.integration.test.ts` | the installed Google Chrome with a scratch home holding a stand-in client certificate made for the run by OpenSSL and the NSS library Chrome loads, a local site that asks for one, and the real connection guard; Linux only, skipped where Chrome is not installed (a probe) | 15 s |

# AI Notes

Log cases where the AI was wrong while building, and how we caught them. One goes into the README.

| Date | What the AI did wrong | How we caught it | Fix |
|---|---|---|---|
| 2026-12-11 | Wrote a CORS test that expected no `Access-Control-Allow-Origin` header for an unlisted origin. The `cors` package always sends the configured origin, so the test failed. | `npm test` failed on the first run. | The test now asserts the header is always the configured origin. Browsers reject a response whose origin does not match their own, so the server does not need to echo the caller's origin. |

# AI Notes

Log cases where the AI was wrong while building, and how we caught them. One goes into the README.

| Date | What the AI did wrong | How we caught it | Fix |
|---|---|---|---|
| 2026-12-11 | Wrote a CORS test that expected no `Access-Control-Allow-Origin` header for an unlisted origin. The `cors` package always sends the configured origin, so the test failed. | `npm test` failed on the first run. | The test now asserts the header is always the configured origin. Browsers reject a response whose origin does not match their own, so the server does not need to echo the caller's origin. |
| 2026-12-11 | Assumed that navigating to `/login` with `router.replace` would show a fresh form. Next.js kept the React state of the page the user left, so after logout the form opened in sign-up mode and still held the typed password. | The browser check failed at the wrong-password step, where the "Log in" button was missing. | Logout, session expiry and the no-token redirect now do a full page load (`window.location.replace`). The password field is cleared after a successful login. |
| 2026-12-11 | Read the login error with `getByRole('alert')` in the browser check. Next.js renders its own `role="alert"` element for route announcements. It is empty on page load, so the check read an empty string. | The wrong-password and duplicate-signup checks failed with empty messages. | The check waits for the error paragraph inside the form (`form p[role="alert"]`) and matches its text. |

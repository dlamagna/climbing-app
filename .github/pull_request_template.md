## What changes

<!-- One or two sentences. Link the issue: "Closes #123". -->

## Why

<!-- In general terms, with no personal training data. -->

## How I tested it

<!-- The test you added (unit, API route, MCP tool or browser test), what you clicked through, screenshots for UI changes.
     A bug fix: name the test that failed before the fix. No test? Say why. -->

## Checklist

- [ ] A change in behaviour has a test, and a bug fix has a test that failed before it (or the PR says why not)
- [ ] `npm test`, `npm run build` and `npm run build:demo` pass
- [ ] No personal data (real notes, injuries, check-in values, places, dates, URLs, tokens) in code, fixtures, commits or this PR
- [ ] Schema changes: a new numbered migration (no edits to merged ones), columns documented in `worker/schema-docs.ts`
- [ ] New or changed behaviour is reflected in the README or `docs/`
- [ ] An AI assistant wrote a substantial part of this change (tick if so; that's fine, it helps review)

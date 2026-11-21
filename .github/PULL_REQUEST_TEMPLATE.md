## What this changes

<!-- One or two sentences. Link the issue it fixes, for example "Fixes #12". -->

## How I checked it

<!-- What you ran and what you looked at. Screenshots for anything visible. -->

## Checklist

- [ ] `npm run typecheck` passes
- [ ] `npm test` passes
- [ ] New or changed behaviour has a test (Vitest; Playwright e2e for screens when it matters)
- [ ] I ran it with the Demo model (`npm run dev`) and no paid key
- [ ] If it changes what agents see or can do: it sits behind a switch that is off by default, and older runs still compare
- [ ] If it changes the data export: `docs/data-codebook.md` is updated (a test checks it)
- [ ] User-facing change: README and CHANGELOG (under "Unreleased") are updated
- [ ] No API keys, personal paths or personal data in the diff

# Contributing

Thanks for helping. This project is small on purpose.

## Set up

```bash
npm install
npm run lint     # tsc + a check that src/core imports nothing from Node
npm test         # vitest
npm run build    # dist/browser.mjs and dist/cli.mjs
```

Use Node 20.19+, 22.12+ or 24+ for development. The built CLI supports Node 18.

## Ground rules

- `src/core` must run in a browser. No `node:` imports, no `fs`, no `path`. `npm run lint` fails if you add one. All file access lives in `src/cli`.
- Zero runtime dependencies. The XML parser (`fast-xml-parser`) is bundled at build time, so it is a dev dependency.
- `npm run build` checks `THIRD_PARTY_NOTICES.md` against the esbuild outputs. Run `npm run notices:generate` when the bundled dependencies change.
- The scanner must stay deterministic. No dates, no random numbers, no ordering that depends on input order. A test shuffles the input and compares the output.
- A scanner change needs a fixture. Add the smallest metadata that shows the case to `examples/copy-org` or to a test, and say what the scanner should and should not report.
- A language change needs three things: a test in `tests/language.test.ts`, a line in `docs/language.md`, and an example when it is user-visible.
- Error messages are plain English. State what is wrong, then what to do. No jargon without a meaning beside it.
- Keep customer and prospect names out of examples, docs and tests. Use made-up programs and documents.

## Changing the examples

`examples/specs` feeds the README output and the plan snapshots. After a change run `npm test`, then update the README blocks by running the commands shown there.

`src/cli/templates.ts` is generated from `examples/specs` and `templates/AGENTS.md`. Run `node scripts/gen-templates.mjs` after editing either.

## Reporting a problem

Open an issue with the smallest input that shows it. For a scanner miss or false hit, paste the file names and the part of the XML that matters. Do not paste data from a real org.

## Pull requests

Small and focused. Say what changed and why, and how you checked it. CI runs lint, tests and build.

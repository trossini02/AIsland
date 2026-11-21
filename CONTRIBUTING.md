# Contributing to AIsland

Thanks for wanting to help. AIsland is a desktop lab where one to ten AI agents live on a 3D voxel island, and a report
afterwards shows what they did. Bug fixes, new tools for the agents, new model providers, better charts and statistics,
docs and translations of confusing wording are all welcome.

Questions and ideas go to [GitHub Discussions](https://github.com/trossini02/AIsland/discussions). Bugs and concrete
feature requests go to [Issues](https://github.com/trossini02/AIsland/issues). Issues labelled
[`good first issue`](https://github.com/trossini02/AIsland/labels/good%20first%20issue) are small and explained.

## Set up in three commands

You need [Node.js](https://nodejs.org/) 22 or newer (22.12+; we develop on 24) and git. The app is built and tested on
Windows; macOS and Linux builds are configured but untested, so reports from those systems are very welcome.

```
git clone https://github.com/trossini02/AIsland.git && cd AIsland
npm ci
npm run dev
```

`npm run dev` opens the app with hot reload.

## No paid API key needed

Development builds offer a **Demo** model (provider `fake`, in `src/agents/providers/fake.ts` and the `fake*.ts` files
next to it). It answers instantly with scripted, rule-based decisions, so you can start runs, watch the island and open
reports without any key or cost. All unit and e2e tests use it. The packaged app hides it.

For real models, [Ollama](https://ollama.com/) runs models on your own computer for free; an OpenRouter, Anthropic or
OpenAI key is only needed when you want to test those providers. Keys are stored encrypted by the app, never in files in
the repository. Never commit a `.env` file or paste a key into an issue.

## Tests and checks

| Command | What it does |
|---|---|
| `npm run typecheck` | TypeScript for the main process and the window |
| `npm test` | All unit tests (Vitest), about 3 to 4 minutes |
| `npx vitest run src/sim/movement.test.ts` | One test file while you work |
| `npm run e2e` | Builds the app, then drives the real Electron window with Playwright (slower; needs a desktop session) |
| `npm run sweep` | The long world-generation sweep (about 10 minutes); only for changes to island generation |
| `npm run check:public` | Looks for API keys and personal data in the folder |

CI runs typecheck, the unit tests and the key check on every pull request (Windows, Node 24). The e2e tests need a
real graphics card for the 3D window, so run `npm run e2e` on your own machine. On GitHub they only run when someone
starts the "End-to-end tests (by hand)" workflow, and there many of them time out.

## Where things live

| Folder | What is in it |
|---|---|
| `src/main/` | Electron main process: windows, IPC, key storage, run management (`runs.ts`) |
| `src/preload/` | The safe bridge between the window and the main process |
| `src/renderer/src/` | The React window: screens, components, the Three.js island (`world/`) |
| `src/sim/` | The simulation: world generation, clock, physics, needs, laws, and every agent tool (`sim/tools/`) |
| `src/agents/` | Prompts, memory, notebook, interviews, and model providers (`agents/providers/`) |
| `src/run/` | Running a simulation and everything for research: the report (`report.ts`), behaviour measures, rankings, experiments and pairs (`experiments.ts`), the data export (`export.ts`, `analysisExport.ts`, `tables.ts`, `codebook.ts`) and its test fixtures (`fixtures/`) |
| `src/shared/` | Types and data used by both sides, such as the tool catalogue (`toolCatalogue.ts`) |
| `e2e/` | Playwright tests that open the real app |
| `scripts/` | Dev tools: smoke runs, icon, sweep, publish and key check |
| `docs/` | The export's codebook (`data-codebook.md`, kept equal to `src/run/codebook.ts` by a test) and analysis examples in Python and R |

## Code style

- TypeScript everywhere, `strict`. No `any` unless there is no other way, with a comment saying why.
- Small pure functions in `src/sim` and `src/run`; side effects stay in `src/main`. The simulation is deterministic for a
  given seed, so tests can replay runs exactly. Don't use `Math.random()` or the wall clock inside the simulation; use
  the run's seeded random source and island clock.
- Comments say *why*, in plain words. Words the owner sees in the app are plain English with no jargon.
- A test for every behaviour change, next to the code (`thing.ts` and `thing.test.ts`).
- Match the formatting of the file you're in (2-space indent, single quotes, semicolons).

## Fair comparisons come first

AIsland compares models, so every model must get exactly the same world, tools and instructions. The tests keep saved
fingerprints ("pins") of the island, of each agent's instructions and of what each agent is shown every turn
(for example `src/run/offPins.ts`, `src/run/observation-pins.test.ts`, `src/run/promptSize.baseline.json`).

- A change that alters what agents see or can do must sit behind a switch that is **off by default**, so a run with the
  switch off is exactly like a run from before. Then add a new pin for the switch-on case.
- If a pin test fails after your change and you didn't mean to change what agents see, that is a real bug.
- If you did mean to, say so in the pull request and explain why the old runs stay comparable.

## How to add a tool for the agents

1. Write the tool in the matching file of `src/sim/tools/` (for example `play.ts` for a game). Look at a small tool
   there as a model: it has a name, a description and argument schema the model sees, the checks for when it's
   allowed, and what it does to the world.
2. Add it to its group's list, which `ALL_TOOLS` in `src/sim/tools/index.ts` collects.
3. Add its entry to `src/shared/toolCatalogue.ts` (its group, a plain-words summary, and why it can be unavailable). A
   test keeps the catalogue equal to `ALL_TOOLS`. If the live feed should describe it in plain words, add it to
   `src/renderer/src/toolWords.ts`.
4. New tools are "extra" (off in the Classic island) unless there's a good reason; see the fairness rules above.
5. Write tests next to it (the other `src/sim/tools/*.test.ts` files and `testkit.ts` show how), and teach the Demo
   model to use it if it should appear in demo runs.

## How to add a model provider

1. Add a class in `src/agents/providers/` that implements `Provider` from `types.ts`. `ollama.ts` and `openrouter.ts`
   are good examples. It must turn errors into the shared `ProviderError` kinds, report token counts and cost when it
   knows them, and never put the key into an error message or a log (`callDetail.test.ts` checks this for every provider).
2. Add its id to `ProviderId` in `src/shared/config.ts` and to the provider lists in `src/main/ipc.ts` and
   `src/main/keys.ts`, then create it in `providerFor()` in `src/main/runs.ts`.
3. Add its key box (if it needs one) to Settings and its model list to New run in `src/renderer/src/`.
4. Write tests with a fake `fetch`; tests must never call a real API.

## Pull request checklist

- [ ] One focused change per pull request, with the issue it fixes linked.
- [ ] `npm run typecheck` and `npm test` pass.
- [ ] New behaviour has tests; screens changed in a visible way have a screenshot in the pull request.
- [ ] It works with the Demo model and no paid key.
- [ ] Changes to what agents see sit behind an off-by-default switch (see "Fair comparisons come first").
- [ ] Changes to the data export update `docs/data-codebook.md` through `src/run/codebook.ts`.
- [ ] README and `CHANGELOG.md` (under "Unreleased") are updated for anything a user would notice.
- [ ] No keys, personal paths or personal data (`npm run check:public` passes).

By contributing you agree that your contribution is released under the [MIT licence](LICENSE), and that you follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

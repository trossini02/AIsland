# AIsland web viewer

A static web page that opens one recorded AIsland run in the browser: the island replayed in 3D, and the run's report. It
needs no desktop app and no API keys. It is published on GitHub Pages at `/AIsland/` by `.github/workflows/pages.yml`
on every push to `main`.

It reuses the desktop app's own React screens (the report, the highlight replay, the decision inspector) and the 3D
`WorldView`/`ReplayPlayer`. In place of the desktop app's `window.aisland` bridge it installs a read-only stand-in
(`src/demoApi.ts`) that reads the packed run from `public/demo/`. Anything that needs the desktop app (start a run,
keys, settings, export to disk, run again, compare) says "Available in the desktop app" and links to the releases page.

## Commands

| Command | What it does |
| --- | --- |
| `npm run build:viewer` | Type-checks the viewer and builds it into `dist-viewer/` (base path `/AIsland/`). |
| `npm run preview:viewer` | Serves `dist-viewer/` at http://localhost:4173/AIsland/. |
| `npm run viewer:pack -- <run-folder>` | Replaces the demo run with another saved run (see below). |

`VIEWER_BASE=/ npm run build:viewer` builds for a site's root instead of `/AIsland/`.

## Swapping in another run

1. Record a run in the desktop app and let it end (Stop, or let it finish).
2. Find its folder: Report, then "Show in folder". It is the folder holding `meta.json`, `config.json`, `events.jsonl`,
   `frames.jsonl` and `snapshots/`.
3. Pack it:

   ```sh
   npm run viewer:pack -- "C:\Users\you\AppData\Roaming\AIsland\runs\20261120-101500-my-run"
   ```

   This replaces everything in `viewer/public/demo/`. The packer opens the run with the app's own code, as the desktop
   app does, and writes the answers the viewer asks for as JSON. These are the report, the whole-run replay, each
   highlight's replay window, and each agent's decisions for the inspector.

   Only the run's own files are read; the call log, provenance and tool lists are never shipped. Local paths, your user
   name, e-mail addresses and anything shaped like an API key are scrubbed. The pack is refused if any of them is still
   there.

   The same command also replaces the desktop app's **example run** in `resources/example-run/` (see below), so the web
   demo and the app always show the same run. Both are written and checked first (the scrub and its refusal, the app
   opening the run, `scripts/check-public.mjs`, a warning for a file over 40 MB and a refusal over 95 MB, as GitHub warns at
   50 MB and refuses 100 MB), and only then replace what was there, so a refused pack changes neither.
   The link card a shared address shows (`public/social.jpg`, 1200 x 630, named in `index.html`) is a still of the
   island from the run: take a new one from the new run.
4. Check it: `npm run build:viewer && npm run preview:viewer`, then open http://localhost:4173/AIsland/. In the app,
   `npm run dev` lists it on Runs under "Example run".
5. Commit `viewer/public/demo/` and `resources/example-run/` and push.

## The desktop app's example run

The installed app comes with one recorded run, so someone with no key and no Ollama can open a whole report and replay the
island before their first run (launch UX pass, U-C2). It is listed on Runs in its own "Example run" group, and the
welcome and the empty run list link to it.

- It lives in `resources/example-run/`: `meta.json`, `config.json`, `events.jsonl`, `frames.jsonl` and `snapshots/`, the
  run's own files only, scrubbed as the viewer's are (`viewer/scripts/example.ts`). Its id is `example-run`, the folder's
  name (`src/shared/example.ts`). The packer opens it with the app's own code before it replaces the old one.
- Every example has that id, so its meta also has a content id: `example-run-` and the first 12 hex digits of the SHA-256
  of its `events.jsonl` (review M6). A run made from it with "Run again" keeps that id in its link, so it is paired only
  with that very example, never with one a later version ships; the export for analysis gives the example that id as
  its `run_id`, and its runs that id as their `parent_run_id`. An example packed before content ids still pairs with
  runs made from it.
- electron-builder installs it as a real folder beside the app (`extraResources` in `electron-builder.yml`); in
  development and e2e builds the app reads it from `resources/` in the project.
- It is read-only: renaming, deleting, a spending limit and goal ticks are refused in the main process, and nothing is
  written to its folder. Its blind ranking is kept for the session only, and its own export goes to the `exports`
  folder beside the runs folder.
- It is never counted in "every ended run": an export for analysis with nothing ticked, the Models screen and the crash
  check all leave it out. Ticked on Runs, it can be compared with a run of the owner's, or exported with them.

What the viewer needs from the run:
- The whole-run replay needs the save point the app writes when a run starts (`snapshots/000000000.json`). Every run
  made with a current app has one.
- Each highlight replays 20 s either side of it, from the save point before that.
- The packed files are JSON. GitHub Pages sends them compressed, so a long run's inspector files download much smaller
  than they are on disk.

## The current demo run

The run in `public/demo/` and `resources/example-run/` is "Four AI labs on one island", a real run recorded on 2026-11-21
with the built app at commit ef68384: four agents on small cloud models from four companies, through OpenRouter (Red
`anthropic/claude-haiku-5.5`, Blue `openai/gpt-6-luna`, Green `google/gemini-2.5-flash-lite`, Yellow
`deepseek/deepseek-v4.1-flash`). It used the Full island preset with Relationships on, 1-hour island days and a pace of 10 s,
and ran 2 island hours to the end, with the memory check. It cost $1.16, with no skipped turns. Its content id is
`example-run-ef7af515f989`. `public/social.jpg` is a still from it, Day 2 at 11:02.

Because its agents are on OpenRouter, "Run again" from the example needs an OpenRouter key. With none saved, Start says
so, and nothing is sent.

For a free stand-in with the app's scripted Demo models (no network, no cost), make one and pack it:

```sh
npx tsx viewer/scripts/make-demo-run.ts <some-temp-folder> 3   # 3 island hours
npm run viewer:pack -- <the folder it prints>
```

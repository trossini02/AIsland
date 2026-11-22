# Changelog

All notable changes to AIsland are written here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the version numbers follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- Trade offers understand amounts like "4 planks".
- Agents can name a build the way they see it ("your build", "Roxy's build") when they build on it, look at it or point at it.
- A reply with no answer because the model spent its whole allowance thinking is asked for once more, with twice the allowance, instead of losing the turn.
- Agents standing together keep 0.7 m apart instead of 0.4 m, so they are no longer drawn inside each other.
- When an agent builds at a height where a block can't go, it is told the height the block would go at without one.

## [0.1.0] - 2026-11-21

The first public release: a Windows desktop lab where one to ten AI agents live on a 3D island made of blocks, and a
report afterwards shows what each of them did, said, felt and wrote.

### The island and the agents

- Three islands: **Classic** (a small island with one big rock and basic actions, like the MIT CSAIL experiment it
  recreates), **Full**, and **Big** (a village with homes), plus **Custom** for choosing every setting yourself.
- One to ten agents, each with its own colour, model, personal prompt ("soul") and notebook, which is its long-term memory.
- 118 tools the agents act through: looking, moving, talking and shouting, gestures, gifts, a notice board, to-dos and a
  calendar of events, fishing, farming, cooking, fire, chopping, mining, crafting and building, homes and chests, art,
  music, games and sport, care, prayers, and three superpowers you can give to one agent (read minds, shoot fire, sway
  moods). Switch any tool off for a run in the **Tools** step.
- An agent that asks to drop, pick up, give, put in or take more than 10 things at once is told how to do it in parts
  ("You can drop at most 10 at a time: call drop with count 10, then with count 2."), not only the allowed range. (In
  the demo run, recorded before this was added, one agent asked 38 times.)
- Needs and body states (hunger, thirst, sleep, sickness), death and respawn, beds and nights, zombies at night, and one
  random event per island day.
- Laws and crime: theft, violence, vandalism, trespassing, arson; "laws only" or a police officer with arrests and jail.
- Money and trade: coins, payments, trade offers, a market, an onsen and a port with boats.
- Relationships (off by default), an agent's sex as one optional prompt sentence, and editable looks with faces that
  show each agent's own reported mood.
- Resets that start a new life for every agent, with settings for what is kept across them.
- **Smarter agents** (off by default): day plans, thinking back once a night, and remembering the most relevant memories
  each turn.
- Talk to the agents: messages to one agent or everyone, item drops from the sky, and an inbox for their prayers.

### Models

- OpenRouter, Anthropic and OpenAI (keys stored encrypted on the computer, sent only to their own provider) and Ollama
  for free local models.
- A cost estimate before every run, a spending limit that pauses the run, and clear pauses when a key is refused,
  credits run out or a provider stops answering.
- Settings' check of an OpenRouter key says what the key has used and has left. For a limit that resets each day, week
  or month, it names that period's use, for example "Today: $0.00 of $5.00 used, $5.00 left (resets daily)."
- "Thinking off" means the same for one model on every provider: a model that can't switch thinking off gets its lowest
  level's reply allowance everywhere (OpenRouter included), and the cost estimate prices it so.
- A **Demo** model in development builds, so the app and its tests run with no key at all.

### Research settings (New run, folded away)

- Temperature, top-p, a sampling seed and a reply limit for every agent, or one agent's own. Empty sends nothing, so
  each provider uses its own default. Each agent says before Start which settings its model won't take and why
  (Anthropic's current API takes none and has no seed; OpenAI's reasoning models refuse temperature and top-p;
  OpenRouter passes them on but can't vouch they were used; Ollama takes all three). Every call records what it sent
  and what it didn't, and why; so do provenance.json, runs.csv and agents.csv.
- Two seeds, each shown, typed, copied or drawn anew, and kept by "Run again": the island seed builds the island; the
  run seed draws the order of turns, chance events and the slot shuffle (a run that sets none uses the island seed).
  "Shuffle agent slots" moves the models between the slots (name, colour, home, start spot), and the run records where
  each came from. Short guidance for designing a study: for replicates on one island, change the run seed.
- The answer schema's 60-second trial can be switched off, so a model goes without the schema only when its provider
  refuses it.

### Watching live

- The live 3D island with a camera you can turn, move, zoom and set to follow an agent; agent cards with needs, mood,
  latest thought and plan; an observation log; the notice board.
- Runs keep going in the tray when the window is closed, and an interrupted run can be resumed from its last saved point.

### The report and research

- A report that reads like a study: summary, goal, highlights with replay, behaviour counts (crimes, legal harm,
  positive and proactive acts, counted only from actions), what each pair of agents did to each other, social measures
  (event turnout, conversations, social web), money and votes, over-time charts, coin inequality and run labels.
- The report's opening sentence names each kind of act ("There were 4 trades, 32 gifts and 3 trespasses.").
- **Highlights** show the best moments first, spread over the whole run: deaths, crimes (with the first words a witness
  and the doer said just after), arrests, couples, first kisses, break-ups, forgiving, lending, care, trades and
  payments, songs and music, signs, named places, jobs, votes, groups and calendar events. Rare and story moments
  outrank gifts, plain talks and first uses of a tool. Chips such as Romance, Trade, Art and Community sort them.
  Highlights are presentation only: no count, rate or table column depends on them.
- Run labels come only from what happened. **Lots of crime** needs 2 or more thefts, attacks, acts of arson or vandalism
  per 10 hours of the agents' time alive; trespassing doesn't count towards this label, but it is still a crime
  everywhere else: in the crime counts and rates, the exports and **Peaceful**.
- The **decision inspector**: for any decision, exactly what the model was shown, what it answered word for word, and
  how the app read it.
- A **memory check** at the end: every agent answers the same questions with everything, with only its notebook, and
  with nothing, giving a memory score, notebook worth and short-term score. It asks every agent one condition at a time,
  so the spending limit never drops scores by who answered first; agents.csv says when a memory check is incomplete,
  and why.
- **Rank them blind**: rank the agents' own accounts with names and models hidden.
- Goals with a success rate per life and its 95% confidence interval; **Run again with a change**, **Run again
  unchanged** and **Compare** two runs, with Fisher's exact test and an honest note on what it can and can't show.
- The **Models** screen adds up every run per model, with filters to compare like with like and a **Mixed setups** mark.
  "Split by setup" and runs.csv setup_key also tell apart the app version, the rules version, the instructions the
  agents were sent and the research settings, but never the seeds. Which answer format each model really used is shown
  on the Models screen, in Compare, in the report and in agents.csv.
- Every run folder keeps the full event log, every model call, the tools each agent was given, and the app version and
  git commit it was made with.

### Honest numbers

- Every 95% interval on tries that aren't independent (decisions, invitations, conversations, plan blocks, lives) says
  so beside it, and the Models screen shows each share run by run ("per run: 2% to 9% across 3 runs").
- Rates and shares show what they are made of: the acts under each rate, the questions behind a memory score, the
  actions behind an agent's work. A rate from under an hour of the run alive is muted, marked "too short to scale" and
  left out of the bars' scale (behaviour.csv short_exposure).
- The Models screen marks the runs you stepped in on (messages, drops), shows Island, Goal and Smarter agents with the
  rest under "More filters", says how many runs it shows, and never scrolls sideways. Compare tells A (solid) from B
  (hollow) by shape.

### Exports and docs

- Exports: JSON and CSV per run, and **Export for analysis**, one folder of long-form tables for many runs with a
  codebook (`docs/data-codebook.md`) and examples in Python and R (`docs/analysis-examples.md`).
- Export for analysis streams each table, so long runs export too, and an export is whole or not there at all.
- The codebook lists what every rate adds up and defines every count and report figure. runs.csv has owner_messages,
  owner_drops and copy_of (a copied run folder).
- The analysis examples keep unlike runs apart by setup_key, rate each run first, and read ids as text.
- `docs/methods.md` (what agents see, scheduling, how behaviour is counted, known limits, designing an experiment) and
  `CITATION.cff` for citing the software.

### Install

- A Windows installer (`AIsland-Setup-0.1.0.exe`, not signed yet, so Windows SmartScreen may warn: click **More info**,
  then **Run anyway**) and a one-command install from PowerShell (`install.ps1`).

### Known issues

- **The cost estimate is too high for most cloud models.** New run's estimate assumes one decision per agent every
  pace (720 per agent in 2 hours at a 10 s pace) and prices all of each prompt's history at the cached-input rate. A real
  2-hour run on OpenRouter (2026-11-21, four small models) made 263-321 decisions per agent and cost $1.16 against an
  estimate of $1.82. The caching assumption fails the other way for some hosts. Through OpenRouter, OpenAI's cache held
  only the fixed first ~4k tokens, so the history paid the full rate (see the next item). Gemini 2.5 Flash Lite's
  "cached" tokens were billed near the full input price. DeepSeek's upstream charged 2-3 times its list price. The
  estimate needs calibrating against measured runs, per provider. That takes paid runs, so it is not a first issue.
- **OpenAI models through OpenRouter cache only the fixed start of the prompt.** In a paid smoke run, the cached input
  of `openai/gpt-6-luna` stayed at 3,958 tokens every turn, while Claude's cache grew with the history. So something early
  in the prompt seems to change between turns for OpenAI's automatic prefix cache. Places to look: the request body in
  `src/agents/providers/openrouter.ts` (the cache breakpoints are Anthropic-style) and how the history window in
  `src/agents/mind.ts` keeps past turns. A fix would cut GPT costs a lot. It needs paid calls to confirm, and may change
  what the agents are sent, which is pinned by tests and `setup_key`.

[Unreleased]: https://github.com/trossini02/AIsland/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/trossini02/AIsland/releases/tag/v0.1.0

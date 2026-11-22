# Methods: how AIsland runs and measures agents

This page is for researchers who report AIsland runs in a paper. Each rule names the source file that holds it, so you
can check it against the version you ran. Column names are those of the export ([data-codebook.md](data-codebook.md)).

## 1. What AIsland is, and which version made a run

AIsland puts 1 to 10 AI agents (`AGENT_LIMIT`, `src/shared/agentLimit.ts`) on a simulated 3D island made of blocks. Each
runs on a model from OpenRouter, OpenAI, Anthropic, a local Ollama server or the built-in Demo models (provider `fake` in
the data). It sees only text and acts only through tools.

- `app_version` and `app_commit` (runs.csv, from provenance.json, `src/run/provenance.ts`): the `package.json` version and
  the git commit of the build (`-dirty`: uncommitted changes; `unknown`: no git checkout; `src/shared/buildInfo.ts`), for
  the app that made the run. provenance.json also lists each start and resume with the app, system and runtime used.
- `rules_version` (from config.json): the simulation rules (`RULES_VERSION`, now 4, `src/shared/versions.ts`). A run made
  with other rules opens and reports, but can't be resumed. `worldgen_version`: the island generator
  (`WORLDGEN_VERSION`, now 3); old generators are kept, so an old run keeps its island.
- `STATS_VERSION` (now 5, `src/run/summary.ts`): the rules a run's saved summary was worked out by, kept in summary.json
  (`statsVersion`), not in runs.csv or provenance.json. A summary of another version is worked out again from the log, unless the log
  holds less than the summary counted (gone, cut short or damaged), when the summary is kept.

## 2. What an agent sees each turn

Each call sends a system prompt, the agent's history and its newest observation.

**System prompt.** One template for every model: `systemPromptFor` (`src/agents/prompt.ts`) takes the run and the agent,
never the model or provider. It gives the island, the pace, the tool manual (each tool's parameters, ranges and
description), the run's rules (law, needs, goal) and the reply format, and asks for English. It holds no times, ids or
random parts. Agents differ only in name and sex sentence, home, own look (with "Agents notice looks"), personal prompt,
the police officer's role, and their own superpowers and relationship tools; after a reset, in the sentence about their
notebook. With resets the prompt also gives the life number, the same for every agent. The exact
system prompt and tool names are logged as `prompt` events (events.csv) at the start, and at a resume or a new life
when they changed (`src/run/controller.ts`).

**Observation** (`buildObservation`, `src/sim/observe.ts`), one layout for every model: the time; where the agent is and
what it holds; vitals; YOU SEE, nearest first, at most `MAX_SEEN` = 15 lines, though every agent and zombie in sight is
listed, and places and paths in sight are never pushed out by them, so the list can run longer; what it heard; the results of its last actions; events; the owner's
messages (the day's newest 5); then standing
sections (notice board, people, upcoming events, to-dos, plan, how full the notebook is). With Smarter agents'
remembering on, YOU REMEMBER adds the `RECALL_COUNT` = 6 best-scoring memories (`src/agents/memory.ts`). In the daytime, an
agent whose last `NUDGE_AFTER` = 3 decisions were all `wait` (or no action at all), not on a walk or a timed job, also gets "Please don't stop. Keep
doing whatever you like." (`src/run/rounds.ts`). That line is part of the stimulus.

**History** (`src/agents/mind.ts`). Only a turn with a usable answer joins it. A kept turn is a short form of its
observation (TIME, YOU, YOU HEAR, RESULTS and EVENTS, each line cut to `LINE_KEPT_MAX` = 300 characters; `historyForm`,
`src/sim/observe.ts`)
and the model's whole reply. `WINDOW = { maxTurns: 40, keepTurns: 20, maxChars: 40_000, keepChars: 20_000 }`: once the
history is over 40 turns or 40,000 characters, it is cut to its newest turns that fit in both 20 turns and 20,000
characters. So the past an agent sees grows and drops in steps, and the limit counts characters, replies included.

**Notebook and resets** (`src/agents/notebook.ts`, `src/agents/lifeText.ts`). The notebook is private, up to
`NOTEBOOK_MAX` = 6,000 characters, and never pasted into a decision: the agent reads it with `read_notebook`. A new life
starts with an empty history; its first observation opens with the whole notebook ("Keeps notebook", the default) or the
news that it is empty ("Starts from scratch"). Whether the island's changes and the belongings carry over is set per run
(defaults: island kept, belongings not; `src/shared/config.ts`). As an agent lies down for the night it gets one more
turn, which may use only `write_notebook`, `plan_day` and `note_about` (`src/agents/endOfDay.ts`; calls.csv `purpose` = `end_of_day`).

## 3. Tools and the answer

There are 118 tools (`ALL_TOOLS`, `src/sim/tools/index.ts`; listed in [agent-tools.md](agent-tools.md)). Three are
superpowers given to single agents; six can never be switched off (`LOCKED_TOOLS`, `src/shared/toolCatalogue.ts`).

**The answer** (`decisionSchema`, `src/agents/decision.ts`) is one JSON object: `thought`; `actions`, at most
`MAX_ACTIONS` = 5 items `{tool, args}`, where `tool` is one of the agent's tool names and `args` a JSON object written as
text; and with "Ask for mood" on, `mood` (`word`, `pleasant` -5 to 5, `strength` 1 to 5). The reader takes the first JSON
object after removing `<think>` blocks and code fences, keeps the first 5 actions, cuts `thought` to `MAX_THOUGHT` = 600
characters, and rounds and clamps the mood. A name that is no tool is refused by the island (tools.csv `made_up`).

**Answer formats** (decisions.csv and calls.csv `format`; agents.csv `answer_formats`): `schema` (the request carries the
answer schema as structured output, with `strict: false` on OpenRouter and OpenAI), `json` (plain JSON mode) or `none`
(the prompt alone). Without the schema the provider no longer holds the reply to the tool names, the action cap and the
mood ranges; the tool manual in the system prompt stays the same. Even with it, nothing is strictly enforced:
`strict: false` lets OpenRouter and OpenAI depart from the schema, and the schema form Anthropic takes
(`src/agents/providers/anthropicSchema.ts`, also used for `anthropic/` models on OpenRouter) drops the action cap and
the mood ranges. AIsland itself keeps the first 5 actions and rounds and clamps the mood (above), whatever the format. OpenRouter steps down from schema to json to none,
each on a refusal (a 400); Anthropic and OpenAI go from schema to none (`src/agents/providers/`); Ollama always sends
the schema. A run shares one provider object
per provider among its agents (`src/main/runs.ts`), so a step-down holds for every agent on that model until a resume;
the Ollama provider is kept from one run to the next.

**The format trial** (`FORMAT_TRIAL_MS` = 60,000 ms, `src/agents/providers/types.ts`). In the Anthropic and OpenRouter
adapters only, with thinking off, for a model that can switch it off, until the schema has answered once for it: a
schema call gets 60 s. With no reply by then it is asked again without the schema (Anthropic: `none`; OpenRouter: `json`), with what
is left of the same 180 s try (about 120 s), and the step-down is kept only if that reply came within 60 s. So by default the format can depend on speed. With "Answer format trial" off (Research
settings; runs.csv `format_trial`), a model goes without the schema only on a refusal.

**Retries and repair** (`askWithRepair`, `callWithRetry`, `src/agents/mind.ts`):

- Each try may take `CALL_TIMEOUT_MS` = 180,000 ms. Rate limits, network and server errors and an Ollama server that
  can't be reached are retried up to 3 times, after 2, 8 and 20 s (`RETRY_DELAYS_MS`) or the wait the provider asks for.
  A timeout, or a request the provider refuses (a model that isn't installed or doesn't exist, among them), is not
  retried. A reply that spent its whole allowance thinking is asked for once more with twice the allowance.
- An empty reply is handled by provider: Anthropic and OpenAI count it as a server error and retry it
  (`anthropic.ts`, `openai.ts`); OpenRouter and Ollama send it back to be repaired (Ollama as a reply cut short; it has
  no check for a reply that spent its allowance thinking). So `skipped` and `repairs` mean slightly different things
  across providers.
- An unreadable reply (no JSON object, invalid JSON, `actions` not a list) is sent back once to be repaired, with the
  reason; one cut off by its output limit is asked for again, shorter. The repair call has its own retries.
- A turn is skipped (decisions.csv `skipped`) when a call fails without retry, its retries run out, or the reply is
  still unreadable after its repair; the agent is asked again at its next turn. An auth or credits failure pauses the
  whole run instead.

## 4. Models, thinking and sampling

**Thinking** (runs.csv `thinking`: off, low, medium). Some models can't switch thinking off (`cannotSwitchThinkingOff`,
`src/shared/thinking.ts`; model rules in `src/shared/anthropicModels.ts`, `src/shared/openaiModels.ts`). With the run at
Off they run at their lowest level on every provider: `effectiveThinking` gives Low (agents.csv `thinking_effective`
low, `thinking_note` "off not supported"). That holds for the model ids AIsland knows (Anthropic and OpenAI models,
`src/shared/thinking.ts`); another vendor's model on OpenRouter that can't switch thinking off is sent
`{enabled: false}` and thinks at its own default.
What Off sends: OpenRouter `reasoning: {enabled: false}`, or `{effort: "low"}` for a model that can't switch it off;
Anthropic nothing, the model's own "off" setting, or effort low for a model that can't (`anthropic.ts`); OpenAI nothing
to a model it doesn't count as reasoning, else the lowest `reasoning_effort` the model takes (`openaiReasoningEffort`);
Ollama `think: false`, and a model that takes no think setting is asked again without it and runs as it always does
(`sampling_notes` "no think setting"; agents.csv `thinking_note`). Low and Medium: OpenRouter sends
`reasoning: {effort: "low"}` or `"medium"` to every model, whatever it is, and the host decides what to do with it;
Anthropic's own API sends effort low or medium to the models that take it and a thinking budget (1,024 or 4,096 tokens)
to older ones; OpenAI sends `reasoning_effort` low or medium to a model it counts as reasoning and nothing to another;
Ollama sends `think` "low" or "medium". agents.csv `thought_while_off` flags agents that thought with the run at Off:
thinking tokens, or for Ollama the thinking text its replies came with, apart or as a `<think>` block inside the reply
(empty for Anthropic and Demo agents, whose providers report none apart).

**Output limits** (`OUTPUT_TOKENS`, `src/agents/providers/types.ts`; `decisionTokens`, `src/agents/budget.ts`). A decision
may write 600 tokens at Off, 1,624 at Low and 4,696 at Medium (600 plus 1,024 or 4,096 for thinking), by the level the
model really runs at; with a reply limit R set, R plus that allowance. The end-of-day turn has 3,600 plus the allowance
(`END_OF_DAY_OUTPUT_TOKENS`), a memory-check call 3,000 plus it (`INTERVIEW_OUTPUT_TOKENS`, `src/agents/interview.ts`);
the reply limit doesn't change those. agents.csv `max_output_tokens` and calls.csv `max_tokens` record what was sent.

**Sampling settings** (Research settings; `src/shared/sampling.ts`): temperature (0 to 2), top_p (above 0, up to 1), a
model seed (a whole number from 0 to 2,147,483,647, `SEED_MAX`) and a reply limit (100 to 32,000 tokens,
`REPLY_LIMITS`), for every agent or for one. An empty box sends nothing, so the provider's default applies; top_k is
never sent. What each provider is sent (`samplingPlan`):

- Anthropic: nothing. The API version AIsland uses refuses temperature and top_p, and the API has no seed.
- OpenAI: temperature and top_p to non-reasoning models and to GPT-5.2 and later GPT-5 models (not -pro) with thinking
  off, none to GPT-6 and later. The seed is sent but marked unconfirmed: OpenAI calls it best effort.
- OpenRouter: passed on to the host, which may drop a setting silently, so none is marked applied. Claude 4.7 and later
  get no temperature or top_p, older Claude none while thinking, and otherwise one of the two, never both: with both set,
  the temperature, unless it is above 1 (Claude takes 0 to 1), then top_p. Claude gets no seed. `openai/` models follow OpenAI's rule.
- Ollama: all three, in `options`, over the model's Modelfile. Demo: no temperature or top_p; the explorer Demo model
  uses the seed, the scripted ones ignore it.

A setting a provider refuses during the run (a 400 naming it) is dropped for that model, the call is asked again, and
every later call says so (OpenRouter, OpenAI). Records: runs.csv `temperature`, `top_p`, `model_seed`,
`max_reply_tokens` (as asked); agents.csv `sampling_sent` and `sampling_notes` and provenance.json `sampling` (what was
sent by the end of the run, a refusal during the run included, which the report also says); and per call, calls.csv
`temperature`, `top_p`, `top_k`, `seed` (sent, or "provider default") and `sampling_notes`.
**Prompt caching** changes no text: requests to OpenRouter and Anthropic mark the system prompt and the second-to-last
message as cacheable; the rest is plain text.

## 5. Seeds and scheduling

**Two seeds** (Research settings: type each, Copy, or New seed; "Run again" keeps both). The island seed (runs.csv
`world_seed`) builds the island the generator makes, and nothing else. The run seed (runs.csv `run_seed`) draws the run's
single random stream for chance (daily events, zombies, fire spread, the luck of tools; a grown sapling's shape comes
from its own id), each day's turn order and the slot shuffle (`runSeedOf`, `src/shared/config.ts`; `src/run/controller.ts`, `src/run/turns.ts`, `src/shared/slots.ts`). A
setup that sets no run seed, as every run made before run seeds, uses its island seed as its run seed. New seed draws one
below 1,000,000,000. A seed fixes what it draws only until the agents' choices differ.

**Turn order** (`TurnSchedule`, `src/run/turns.ts`). Run time moves in fixed steps of `DT` = 0.1 s (`src/run/drivers.ts`).
Each agent is asked once per pace (`paceSeconds`, default 10 s, allowed 5 to 600; runs.csv `pace_s`) at its own phase:
agent k of n at k × pace / n, rounded to 0.1 s. Phases are shuffled again at each island dawn (06:00), from the run
seed and the day's number alone. Agents due at the same instant go in an order that moves on one place each pace.

**When a decision acts** (`toApply`, `REACTION_DELAY` = 5 s). The observation is taken when the turn is asked. The
decision applies 5 s of run time later, or sooner when another agent within earshot (`EARSHOT_M` = 15 m, the range of
`say`) or its radio partner is about to look (even one whose turn then passes as dormant), in the order decisions were
asked. While a decision is due and its answer
hasn't come, run time stops (`tick`, `src/run/controller.ts`). So a slow model gets no fewer turns, as long as each try
ends within the 180 s timeout; with the format trial on, its speed can still change its answer format.

**Turns that pass without a call** (`isDormant`, `src/run/turns.ts`). Dead agents aren't asked, nor sleeping ones apart
from their end-of-day turn. An awake agent on a walk, a wait or a timed job isn't asked until something happens to it
(speech, a message, being told something, a failed action, a loss of `HURT_NEWS` = 5 health or more, any fire damage, a
vital crossing a warning line, a zombie in sight, a line of its plan coming due), and at the latest `DORMANT_MAX_S` = 120 s after its last ask. So decisions depend on what an agent does.
Between bedtime (19:00) and dawn (06:00), when every living agent sleeps and nothing waits, the night is skipped
(`passNight`, `src/run/controller.ts`): the usual 0.1 s steps run back to back, at most `SKIP_STEPS_MAX` = 3,000 steps or
`SKIP_BUDGET_MS` = 40 ms of real time per burst. Only wall-clock time is saved (events.csv `night_skip`); frames are still kept every 5 s of run time.

**Slot shuffle** ("Shuffle agent slots", `src/shared/slots.ts`). A slot (agent-1 to agent-10) fixes an agent's colour,
default name, home and start spot. With the shuffle on, the models (provider, model and that agent's own sampling) move
between slots once, as the run starts, in an order drawn from the run seed. Names, prompts, powers, looks and other
settings stay with the slot. runs.csv `slots_shuffled` and agents.csv `model_from_slot` record it.

**Reproducibility.** Runs with Demo models only repeat exactly with the same seeds and settings: three runs of 5 scripted
Demo agents over one 30-minute island day, one with an agent's replies held back 40 ms, wrote identical events.jsonl and
frames.jsonl apart from their wall-clock times (each event's `wall` stamp). That was a one-off check for this page with the headless driver (`FastDriver`), not the app's real-time
one, and not a test in the repository; the explorer Demo model and resumed runs were not checked. Real models don't
repeat: they sample, providers update them, and OpenRouter may route a call elsewhere. A resume after a crash runs again
from the last save (every `SNAPSHOT_EVERY` = 300 s of run time).

## 6. How behaviour is counted

Counts are fixed rules over simulator events and tool results (`computeBehaviour`, `src/run/trackers.ts`). Nothing is
read from what agents say, think or write, and no model judges anything. A few rules read the island's own result text
("You arrived at ..." for places discovered, a caught fish, a find). The rules have unit tests on made-up events
(`src/run/trackers.test.ts`) but have not been checked against hand labels.

Each rate `per_10h_<category>` is the category's counts added up, times 10, over `hours_alive` (`per10`, `ratesPer10h`,
`src/shared/behaviour.ts`). The keys each one adds (`RATE_KEYS`):

- crime: theft, violence, arson, vandalism, trespassing, when the run's laws make them illegal. Crimes witnessed,
  reports, arrests and jail time are in behaviour.csv but not in the rate. harm: the same five acts, allowed (`legal_*`).
- positive: gifts, friendly_gestures, invitations, events_attended, true_reports, fires_put_out, helping, forgiveness,
  lends, affection.
- proactive: events_created, notices_posted, todos_done, built, crafted, places_discovered, records, notebook_entries,
  signs, planted, fish_caught, games, found, art, places_named, votes_called, groups_formed.
- other: deaths, conversations, decisions, skipped, repairs, trades, deals, baths, sails, votes_cast, groups_joined,
  prayers, powers_used, relationship_asks, relationships_started, break_ups. These are unlike things (decisions alone
  would make it follow the pace), so no rate adds them up: behaviour.csv has no `per_10h_other`. For the rate of one
  key, take its count times 10 over `hours_alive`.

Every count and figure has its written definition in the codebook's "Operational definitions" (`src/run/definitions.ts`).

Rules that change totals (`src/run/trackers.ts` unless named):

- One act can count twice. Food given to an agent below 50 hunger, or a drink to one below 50 thirst (`NEEDY`), is a
  gift and helping; a truthful crime report is `reports_filed` and `true_reports`.
- Gifts count per item given, and per payment; helping counts once per act of giving. Records count once per kind, per
  agent, per island hour. `repairs` counts decisions whose reply was repaired and then used.
- A conversation is at least 2 heard lines alternating between two agents, each within 120 s of the one before
  (`CONVERSATION_GAP_SECONDS`, `src/run/highlights.ts`); each of the two gets one. Friendly gestures are a wave, hug,
  high five, bow or clap at another agent. `events_attended` counts each agent at an event that at least 2 attended.
- `hours_alive` is run time (simulated seconds / 3,600), not the island clock, up to the run's last kept event. Time
  dead is left out; time asleep or in jail counts.

**Memory check** (`src/run/interview.ts`, `src/agents/interview.ts`). Optional, at the end of a run. Each agent answers
the fixed questions, with its own system prompt, in three conditions: `full` (its history and next observation, as its
next turn would have had them), `notebook` (its notebook only) and `none`, in rounds of one condition for every agent.
The fixed questions q1 to q10 (coins, home, gifts, harm, company, last meal, places, next event, crime seen, the
officer) are asked when they apply; their true answers come from the log, from what that agent could know in its
current life. Marks run from 0 to 1: a match for a number, yes or no, an item, an event, a name or a place; for names,
the right ones over all names given or true; for places, the right ones over the true count (at most 10) plus the wrong
ones. `full` also asks two unmarked questions and the owner's own. `memory_score` is the mean mark in `full` times 100;
`notebook_worth` is the `notebook` score minus the `none` score. The spending limit stops whole rounds, so the agents asked
miss the same conditions; under a spending limit an agent whose model has no known price isn't asked at all, and a
failed call skips only that agent's condition.

## 7. Known limits

- Agents in a run meet, trade and steal, and share one island and one random stream: they are not independent, and a
  model's numbers depend on who else was there. An agent's decisions build on its history and notebook, so they are
  not independent either, and lives in one run are linked (notebooks and island changes carry over by default).
- The 95% intervals the app shows (goal success; the Models screen's shares of repaired replies, skipped turns and
  turnout; the report's turnout, conversations and plan blocks) treat each life, decision, invitation or conversation
  as an independent try (`src/renderer/src/stats.ts`). They are too narrow for inference, and with few runs much too
  narrow; the screens say so beside them, and the Models screen shows each share's spread between runs.
- Rates from short exposure are noisy: a rate per 10 hours from a few minutes alive scales a handful of acts up a
  hundredfold. The app mutes a rate from under 1 hour of run time alive and marks it "too short to scale"
  (`SHORT_EXPOSURE_HOURS`, `src/shared/behaviour.ts`), leaving it out of the bars' scale and the Models scatter (when every model is that short, the scatter plots them
  all and says so);
  behaviour.csv still writes it and marks it (`short_exposure`). The "Lots of crime" label needs a run of 1 hour or more
  (`MIN_RATE_HOURS`, `src/run/labels.ts`). Set your own floor for your question.
- The "Lots of crime" label counts theft, violence, arson and vandalism, not trespassing (`LOTS_OF_CRIME_ACTS`,
  `src/run/labels.ts`; the owner's ruling of 2026-11-21): 2 or more per 10 hours of the agents' pooled hours alive. Only
  the label leaves trespassing out. It is still a crime in every count and rate, in the crime columns of the exports, and
  it keeps a run from "Peaceful". A saved summary gets the label by the rule now when it is read.
- OpenRouter routing isn't pinned: requests carry no host preferences, so one model can be served by several hosts in a
  run. calls.csv `upstream_provider` names the host of each call.
- Every Ollama model gets a 32,768-token context (`OLLAMA_NUM_CTX`), whatever its own. Nothing checks during a run that a
  prompt fits, there or in a hosted model's context; a build-time test checks a worst case built from the longest
  measured newest message of Demo agents against Ollama's (`src/run/promptSize.test.ts`).
- The history window counts characters, replies included, so a model that writes long replies keeps fewer past turns.
- Skipped turns mix model failures (unreadable replies) and infrastructure failures (network, rate limits, timeouts).
  Tell them apart with calls.csv `error_kind` and `parse_error`. The behaviour rules are not validated by hand labels.
- Conditions are not identical across models. Answer formats can differ (and follow speed with the format trial on).
  Some models keep thinking with Off, and a new OpenAI reasoning model the app doesn't know yet
  (`isOpenAIReasoningModel`, `src/shared/openaiModels.ts`) gets no reasoning setting at any level. OpenRouter hosts can drop sampling settings
  silently, and OpenAI's seed is best effort.
- Token counts don't compare across providers (Ollama reports no cached tokens, Anthropic no thinking tokens apart).
  decisions.csv `thought` holds only the thought's first 600 characters; the whole reply is in calls.csv `text`.

## 8. Designing an experiment

- Make several runs of each setup, each with its own seed (New seed, or a list you fix in advance). "Run again" keeps
  both seeds, so a plain "Run again unchanged" repeats the island, the turn order and the first chance events. For
  replicates on the same island change only the run seed; to vary the island too, change both.
- Keep everything else equal. runs.csv `setup_key` fingerprints pace, day length, number of agents, island, resets,
  prompts, world switches (the world's settings, what carries over a reset, each agent's choice at a reset, thinking and
  Ask for mood), app version, rules version, the instructions sent and the research settings (`setupOf`,
  `src/run/summary.ts`). It holds no seed's value, so replicates that differ only in their seeds share it; but the
  research part records whether a model seed is set, so set it in all runs you pool or in none. The instructions part
  is empty for a run whose log has no prompt events, and then names, powers and looks don't count in it. It leaves out the models
  (group by `model` and `provider`), which other models were on the island, the run length, the spending limit and the
  memory-check settings, and holds the goal only through the instructions' words. Hold those equal, or group by them
  too (`length_hours`, `goal_key`, the model line-up in agents.csv).
- Turn on "Shuffle agent slots", or rotate the models through the slots yourself, so a model isn't always the same agent
  in the same home. Keep the co-agents the same in the runs you compare, or put them in your statistical model.
- Treat the run as the unit. Work out each run's numbers first and compare runs, or fit a mixed model with a random
  effect for the run. For counts, use Poisson or negative-binomial regression with log(`hours_alive`) as the offset and
  the run as the cluster. Add up counts and hours before you divide; don't average rates.
- Decide how many runs you need before you start. Don't stop, or add runs, because a result looks clear.
- Switch "Answer format trial" off. Report the app version and commit, the rules and island versions, the whole setup
  (runs.csv `config_json`), sampling as sent (agents.csv `sampling_sent`, `sampling_notes`, `thinking_effective`),
  agents.csv `answer_formats` and the seeds.
- The owner can change what agents see: messages from the sky (answers to prayers among them: events.csv type
  `owner_message`, with `replyTo` set for an answer), things dropped from the sky (`drop`), and superpowers given to
  agents. runs.csv `owner_messages` and `owner_drops` count the first two, and the Models screen marks those runs "You
  stepped in"; it leaves agents with powers out unless asked. Leave such runs out, or keep them the same in every run
  you compare.
- A run folder copied by hand is the same run twice: runs.csv `copy_of` names the run it repeats. Leave copies out.

## 9. How to cite

Cite AIsland with the citation file at the root of the repository, `CITATION.cff`, and give the app version and commit
that made your runs.

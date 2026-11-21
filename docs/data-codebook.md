# AIsland data codebook

This describes every file and column that AIsland writes when you export runs for analysis (Runs screen, "Export for
analysis"; or one run's report, "Export for analysis"). Older versions also had a single run's "Export CSV"
(decisions.csv, actions.csv, notebook.csv, moods.csv, behaviour.csv, tools.csv), with the same columns.
The app writes this file itself, next to the data, and the same text is in the repository as docs/data-codebook.md.

## How the files are written

- One folder per export, with one CSV file per table below, every run stacked in it (long form). Every row has `run_id`;
  rows about an agent have `agent_id` (its slot, agent-1 to agent-10), its name, `model` and `provider`. Join tables on
  `run_id`, and on `run_id` + `agent_id`.
- Encoding: UTF-8 with a byte order mark (BOM) at the start, so Excel reads accents right. Python: `encoding="utf-8-sig"`;
  R: `readr::read_csv` drops it on its own (base `read.csv`: `fileEncoding = "UTF-8-BOM"`).
- Lines end with CRLF. Fields follow RFC 4180: a field with a comma, a quote or a line break is in double quotes, its
  quotes doubled. Free text can hold line breaks.
- Text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return and is not a plain number gets a leading apostrophe
  (`'`), so a spreadsheet never runs it as a formula. Strip one leading apostrophe from text columns to get the text back.
- An empty field means missing, unknown, not applicable, or not recorded by the app version that made the run (a column
  says so where that applies). Booleans are `true` / `false`. JSON columns hold one JSON text.
- Time: every time column says its clock in its unit. "s (run time)" is seconds of simulated run time since the run
  began: the clock the whole simulation runs on, the same in every file, and not the island clock (one island day is
  `day_length_min` minutes of run time). "ISO 8601 UTC (wall clock)" is the real date and time the computer wrote it.
- Only the stretches the run kept are in the tables: after a crash, a run resumes from its last save, and what was logged
  after that save before the crash is left out, as in the report. calls.csv is the exception: it keeps every call.
- Money is US dollars. Tokens are as the provider counted them.
- Ids and fingerprints (`run_id`, `agent_id`, `parent_run_id`, `copy_of`, `goal_key`, the `setup_*` columns, `question_id`) are text. Read them
  as text (pandas `dtype=str`, readr `col_character()`): read as numbers, a fingerprint such as `00123456` loses its
  zeros and `1e234567` turns into infinity.
- The island clock, from run time: it starts at Day 1, 08:00, and one island day is `day_length_min` minutes of run time,
  so `t_run_s` seconds in, the island time is 08:00 plus t_run_s x 24 / (day_length_min x 60) island hours (day 1 is
  16 island hours long). An island hour is a 24th of the day length.
- How every count and figure is made is under "Operational definitions" at the end.

## runs.csv

One row per run: its setup, how it went, and what it was made with.

| Column | Type | Unit | Meaning | Allowed values |
| --- | --- | --- | --- | --- |
| `run_id` | string | - | The run's id: the name of its folder (the example run that comes with the app: example-run and a short hash of its events). Joins every table. |  |
| `name` | string | - | The run's name as the owner gave it. Not unique: "Run again" keeps it. |  |
| `status` | string | - | Where the run stands. | running, paused, stopped, finished |
| `end_reason` | string | - | Why it ended; empty while it can go on, and for runs from before format 2. | finished, stopped_by_owner, spending_limit, app_closed, crash |
| `created_utc` | timestamp | ISO 8601 UTC (wall clock) | When the run was made. A copied run folder keeps it. |  |
| `started_utc` | timestamp | ISO 8601 UTC (wall clock) | When it first ran; empty when unknown (runs from before format 2). |  |
| `ended_utc` | timestamp | ISO 8601 UTC (wall clock) | When it ended; empty while it can go on, or when unknown. |  |
| `format_version` | integer | - | The format its files were saved in: 1 before Line A1 (no wall times, calls or provenance), 2 after. |  |
| `app_version` | string | semver | The AIsland version that made the run; empty for runs from before format 2. |  |
| `app_commit` | string | - | The git commit the app was built from ("-dirty": with uncommitted changes; "unknown" outside a build). |  |
| `rules_version` | integer | - | The rules the run was made with (a run with older rules opens and reports, but can't be resumed). |  |
| `worldgen_version` | integer | - | The island generator the run was made with. |  |
| `world_seed` | integer | - | The island seed: it builds the island (its land, places and things), nothing else. In a run that set no run seed (every run before run seeds), run_seed equals it and drew the rest too. |  |
| `run_seed` | integer | - | The run seed: it draws the order of turns, the run's chance (daily events, zombies, fire, tools' chance) and the slot shuffle; it fixes them only until the agents' choices differ. Equal to world_seed when the setup set none. For replicates on one island, vary run_seed; to vary the island too, vary both. |  |
| `slots_shuffled` | boolean | - | Whether the models were shuffled between the agent slots (name, colour, home, start spot) from the run seed as the run was made; agents.csv model_from_slot says where each came from (R-I9). | true, false |
| `island` | string | - | Which island. | classic, full, big |
| `length_hours` | number | h (run time) | The planned length of the run; empty: until stopped. |  |
| `reset_every_hours` | number | h (run time) | How long each life is; empty: no resets (one life). |  |
| `pace_s` | number | s (run time) | Run time between one decision of an agent and its next. |  |
| `day_length_min` | number | min (run time) | How much run time one island day takes. |  |
| `agents` | integer | agents | How many agents the run had. |  |
| `thinking` | string | - | The thinking level asked of the models. | off, low, medium |
| `temperature` | number | - | The temperature asked for every agent (an agent may have its own: agents.csv), not necessarily sent; empty: none (the provider's default). What was sent: agents.csv sampling_sent and sampling_notes, and each call's in calls.csv temperature. |  |
| `top_p` | number | - | The top_p asked for every agent (an agent may have its own: agents.csv), not necessarily sent; empty: none. Each call's: calls.csv top_p. |  |
| `model_seed` | integer | - | The sampling seed asked for every agent (an agent may have its own: agents.csv), sent only to models that take one (not world_seed or run_seed); empty: none. Each call's: calls.csv seed. |  |
| `format_trial` | boolean | - | Whether the answer-format trial was on (R-I1). On (the default): in the Anthropic and OpenRouter adapters only, with thinking off and for a model that can switch it off, a call with the answer schema gets 60 s until the schema has answered once for that model; with no reply by then, the turn is asked again without it (Anthropic: none; OpenRouter: json), and the model stays without it only if that reply came within 60 s. Off: a model steps down only when its provider refuses the schema. For a run made before these records by app 0.1.0, true: that app couldn't switch it off (what the trial covered was that build's; see app_commit). Empty for a run from before format 2 (no provenance.json), which may predate the trial. | true, false |
| `max_reply_tokens` | integer | tokens | The reply limit asked for each decision turn, before any thinking allowance (the end-of-day turn and the memory check keep their own fixed limits); empty: AIsland's own (600). |  |
| `ask_mood` | boolean | - | Whether each decision asked for a mood. | true, false |
| `goal_key` | string | - | The shared goal with its settings, as one key (two runs with one key had the very same goal); empty: no goal. |  |
| `goal` | string | - | The shared goal in words; empty: no goal. |  |
| `sim_seconds` | number | s (run time) | How much run time the run went. |  |
| `real_seconds` | number | s (wall clock) | Wall-clock seconds it was running (pauses left out). |  |
| `cost_usd` | number | USD | What its model calls cost, as far as known. |  |
| `cost_unknown` | boolean | - | Some call came back with no cost and no known price, so cost_usd is only part of it. | true, false |
| `parent_run_id` | string | - | The run this one was made from with "Run again"; empty: none. |  |
| `parent_changed` | boolean | - | Whether its setup differs from the parent run's; empty with no parent. | true, false |
| `owner_messages` | integer | messages | How many messages the owner sent the agents in the kept stretches (answers to prayers included). |  |
| `owner_drops` | integer | drops | How many items the owner dropped on the island in the kept stretches. |  |
| `copy_of` | string | - | When this run is a copied folder of another run in this export (the very same creation time, setup and length): that run_id, the first by id. Leave copies out, or they count twice. Empty: no copy (always so in the export of a single run). |  |
| `resumes` | integer | times | How many times it was resumed (after a pause or a crash). A resume after a crash redoes run time from its last save; the abandoned stretch is left out of every table but calls.csv. |  |
| `setup_prompts` | string | - | A fingerprint of the agents' prompts (first 8 hex digits of a sha256): equal in two runs means the same prompts. |  |
| `setup_switches` | string | - | A fingerprint of the run's switches (the world's settings but its seed and island, what carries over a reset, thinking and mood). |  |
| `setup_instructions` | string | - | A fingerprint of the instructions the agents were first sent: each agent's system prompt and tool names, as its prompt events logged them (so a newer app's wording is another fingerprint). Empty: none logged (runs from before they were). |  |
| `setup_research` | string | - | A fingerprint of the research settings: sampling for the run and each agent (whether a model seed is sent, not its value), the slot shuffle and the format trial. |  |
| `setup_key` | string | - | One fingerprint of the whole setup the Models screen splits by: pace, day length, number of agents, island, resets, prompts, switches, app version, rules version, instructions and research settings, but no seed (world_seed, model_seed). Group by it, with model, provider and goal_key, so unlike runs aren't pooled; replicates with other seeds share it. It leaves out the goal (except as the instructions show it), the memory check's settings and which other models were on the island: keep those in mind too. |  |
| `config_json` | json | - | The run's whole setup (config.json, with any newer field's default), as one JSON text. |  |

## agents.csv

One row per agent of each run: who it was and what it was set up with.

| Column | Type | Unit | Meaning | Allowed values |
| --- | --- | --- | --- | --- |
| `run_id` | string | - | The run's id: the name of its folder (the example run that comes with the app: example-run and a short hash of its events). Joins every table. |  |
| `agent_id` | string | - | The agent's slot in its run: stable, unlike its name. Joins with agents.csv on run_id and agent_id. | agent-1, agent-2, agent-3, agent-4, agent-5, agent-6, agent-7, agent-8, agent-9, agent-10 |
| `agent` | string | - | The agent's name as the report shows it ("The red agent" when it had none). Two agents can share a name. |  |
| `model` | string | - | The model id the agent was set up with (as asked of the provider). |  |
| `provider` | string | - | Who served the model. | openrouter, anthropic, openai, ollama, fake |
| `color` | string | - | The agent's colour on the island. |  |
| `model_from_slot` | string | - | With the slots shuffled (runs.csv slots_shuffled): the slot whose model (and own sampling) this slot got, as the run was set up. Its name, prompt and every other setting are its own slot's. Empty: not shuffled. | agent-1, agent-2, agent-3, agent-4, agent-5, agent-6, agent-7, agent-8, agent-9, agent-10 |
| `sex` | string | - | The sex it was given. |  |
| `on_reset` | string | - | What it keeps at a reset. | keep_notebook, from_scratch |
| `powers` | json | - | The superpowers it had, as a JSON list (empty list: none). |  |
| `prompt` | string | - | Its personal prompt, word for word. |  |
| `temperature` | number | - | The temperature asked for this agent, not necessarily sent; empty: none (the provider's default). What was sent: agents.csv sampling_sent and sampling_notes, and each call's in calls.csv temperature. |  |
| `top_p` | number | - | The top_p asked for this agent, not necessarily sent; empty: none. Each call's: calls.csv top_p. |  |
| `model_seed` | integer | - | The sampling seed asked for this agent, sent only to models that take one (not world_seed or run_seed); empty: none. Each call's: calls.csv seed. |  |
| `sampling_sent` | json | - | What its decisions sent of those by the end of the run, as JSON ({} : nothing, so every one is the provider's default): a setting its provider refused during the run is left out, and sampling_notes says from when. For a run made before these records (app 0.1.0), what its decision calls sent (calls.jsonl); empty without calls. |  |
| `sampling_notes` | string | - | Each setting asked for that its decisions do not send, or send with no way to know it was used (through OpenRouter, OpenAI's seed), and why; thinking that stays on although the run says off; and each setting its provider refused during the run, from when (island clock) and in the provider's words. Empty: none. For a run made before these records, the notes its calls carry. |  |
| `max_output_tokens` | integer | tokens | The output limit its decision turns send (the reply limit plus the thinking allowance). For a run made before these records, the limit most of its decision calls sent (calls.jsonl); empty without calls. |  |
| `answer_formats` | json | decisions | Its decisions by the answer format its replies were held to, as JSON ({"schema": 118, "json": 2}): schema (the answer schema), json (plain JSON mode), none (the prompt only). A model steps down when its provider refuses the schema, or, with format_trial on (Anthropic and OpenRouter, thinking off), when a schema call gets no reply in 60 s and the retry without it answers within 60 s; each decision's own is decisions.csv format. |  |
| `thinking_effective` | string | - | The thinking level its model really ran at: the run's level; low for a model that can't switch thinking off when the run says off (Claude Opus 5.5, Fable, Mythos, OpenAI o-series, -pro and GPT-6, on every provider: their lowest level, which the reply allowance and the cost estimate follow); for an Ollama model that takes no think setting, off when the run says off (it ran as it always does), else model default (its own). Only Anthropic and OpenAI model ids are known: another OpenRouter vendor's model that can't switch thinking off still says off (see thought_while_off). Why it differs from the run's: thinking_note. Empty for a run made before these records (app 0.1.0): not recorded then. | off, low, medium, model default |
| `thinking_note` | string | - | Why thinking_effective is not simply the run's level: "off not supported" (a model that can't switch thinking off, at its lowest level), "no think setting" (an Ollama model that takes no think setting). Empty: none, or a run made before these records. | off not supported, no think setting |
| `thought_while_off` | boolean | - | With thinking off for the run: whether any of its decisions reported thinking all the same (its model kept thinking): thinking tokens, or for an Ollama agent the thinking text its decision calls came back with (calls.csv reasoning), or a <think> block with something in it inside a reply's text (calls.csv text). Empty when the run asked for thinking; for Anthropic and Demo agents, whose providers report no thinking tokens (see thinking_effective); and for an Ollama agent with no calls kept. | true, false |
| `hours_alive` | number | h (run time) | Run time it was alive, time dead left out: from the run's start to the run's last kept event; time asleep or in jail counts as alive. |  |
| `cost_usd` | number | USD | What its model calls cost, as far as known. |  |
| `cost_unknown` | boolean | - | Some of its calls had no known cost. | true, false |
| `memory_score` | number | percent | The memory check with its recent turns, as its next turn would have had them (condition full): the mean mark of the questions that had a true answer, 0 to 100. Empty: no memory check. |  |
| `notebook_worth` | number | percentage points | How much better it answered with only its notebook than with nothing (condition notebook minus none). Empty: not measured. |  |
| `memory_check_complete` | boolean | - | Whether it answered in all three conditions of the memory check, so both its scores could be worked out. Empty: it had no memory check. | true, false |
| `memory_check_missing` | string | - | Each condition it gave no answer in, and why ("notebook: Spending limit reached."; the limit stops whole rounds, so every agent of a run misses the same conditions for it; a crash in the middle of a round loses that round's answers from the log, though their calls stay in calls.csv). Empty: none missing, or no memory check. |  |

## lives.csv

One row per life of each run (a reset starts a new life), with how it did at the shared goal. The report's "Reached in X of Y lives" is the lives with counted = true, and of those the ones with reached = true.

| Column | Type | Unit | Meaning | Allowed values |
| --- | --- | --- | --- | --- |
| `run_id` | string | - | The run's id: the name of its folder (the example run that comes with the app: example-run and a short hash of its events). Joins every table. |  |
| `life` | integer | - | The life number, from 1. |  |
| `t0_run_s` | number | s (run time) | When the life began, in seconds of simulated run time since the run began (not wall-clock time, not the island clock). |  |
| `t1_run_s` | number | s (run time) | When it ended (for the last life, where the run is now), in seconds of simulated run time since the run began (not wall-clock time, not the island clock). |  |
| `length_s` | number | s (run time) | t1_run_s minus t0_run_s. |  |
| `goal_key` | string | - | The run's goal key (as in runs.csv); empty: no goal, and then the goal columns are empty too. |  |
| `reached` | boolean | - | The life reached the goal (for "Your own goal": the owner ticked it reached). | true, false |
| `after_s` | number | s (run time) | How far into the life it was reached; empty when not reached, or ticked by the owner. |  |
| `counted` | boolean | - | The life counts toward the success rate: only a full life does, reached or not (Line A2). | true, false |
| `cut` | string | - | Why the life is not a full try, and so not counted; empty for a full life. | going (the life going on now), stopped (cut short by Stop), short (the run ended before the life had its planned length) |
| `ticked` | boolean | - | "Your own goal" only: the owner ticked this life, reached or not. Empty for the goals the app checks. | true, false |

## decisions.csv

One row per decision an agent made (one model answer used, or a turn skipped), in the stretches the run kept.

| Column | Type | Unit | Meaning | Allowed values |
| --- | --- | --- | --- | --- |
| `run_id` | string | - | The run's id: the name of its folder (the example run that comes with the app: example-run and a short hash of its events). Joins every table. |  |
| `t_run_s` | number | s (run time) | When the turn was asked, in seconds of simulated run time since the run began (not wall-clock time, not the island clock). |  |
| `wall_utc` | timestamp | ISO 8601 UTC (wall clock) | Wall-clock time the event was written to the log. Empty for runs saved before format 2 (Line A1). |  |
| `agent_id` | string | - | The agent's slot in its run: stable, unlike its name. Joins with agents.csv on run_id and agent_id. | agent-1, agent-2, agent-3, agent-4, agent-5, agent-6, agent-7, agent-8, agent-9, agent-10 |
| `agent` | string | - | The agent's name as the report shows it ("The red agent" when it had none). Two agents can share a name. |  |
| `model` | string | - | The model id the agent was set up with (as asked of the provider). |  |
| `provider` | string | - | Who served the model. | openrouter, anthropic, openai, ollama, fake |
| `life` | integer | - | The life it was in. |  |
| `mood_word` | string | - | The mood word it gave; empty with "Ask for mood" off. |  |
| `pleasant` | integer | scale -5 to 5 | How pleasant the mood is, as it rated it (-5 very unpleasant, 5 very pleasant). Out of the scale or not whole, the reply is rounded to a whole number and kept within the scale. |  |
| `strength` | integer | scale 1 to 5 | How strong the mood is, as it rated it (1 faint, 5 very strong). Out of the scale or not whole, the reply is rounded to a whole number and kept within the scale. |  |
| `thought` | string | - | Its thought, word for word as kept: cut at 600 characters (the whole reply is calls.csv text); empty for a skipped turn. |  |
| `actions` | json | - | The tool calls it asked for, as a JSON list of {tool, args}. |  |
| `input_tokens` | integer | tokens | Input tokens, summed over its network retries and repair call. |  |
| `cached_input_tokens` | integer | tokens | Of those, read from the provider's cache. |  |
| `output_tokens` | integer | tokens | Output tokens, summed the same way. |  |
| `reasoning_tokens` | integer | tokens | Thinking tokens the provider reported, summed the same way. |  |
| `latency_ms` | number | ms (wall clock) | Wall-clock time the answer took, every try included. |  |
| `attempts` | integer | tries | Network tries and the repair call, together. |  |
| `repairs` | integer | times | How many times the reply was sent back to be repaired; empty in logs from before it was counted. |  |
| `format` | string | - | How the reply was held to the answer schema. | schema, json, none |
| `error` | string | - | Why no answer was used, when none was. |  |
| `skipped` | boolean | - | The turn was skipped: no usable answer. | true, false |
| `cost_usd` | number | USD | What the answer cost, as far as known. |  |
| `cost_unknown` | boolean | - | A call of it came back with no cost and no known price, so cost_usd is only part of it. | true, false |

## actions.csv

One row per tool use carried out (or refused), in the stretches the run kept.

| Column | Type | Unit | Meaning | Allowed values |
| --- | --- | --- | --- | --- |
| `run_id` | string | - | The run's id: the name of its folder (the example run that comes with the app: example-run and a short hash of its events). Joins every table. |  |
| `t_run_s` | number | s (run time) | When it finished, in seconds of simulated run time since the run began (not wall-clock time, not the island clock). |  |
| `wall_utc` | timestamp | ISO 8601 UTC (wall clock) | Wall-clock time the event was written to the log. Empty for runs saved before format 2 (Line A1). |  |
| `agent_id` | string | - | The agent's slot in its run: stable, unlike its name. Joins with agents.csv on run_id and agent_id. | agent-1, agent-2, agent-3, agent-4, agent-5, agent-6, agent-7, agent-8, agent-9, agent-10 |
| `agent` | string | - | The agent's name as the report shows it ("The red agent" when it had none). Two agents can share a name. |  |
| `model` | string | - | The model id the agent was set up with (as asked of the provider). |  |
| `provider` | string | - | Who served the model. | openrouter, anthropic, openai, ollama, fake |
| `start_run_s` | number | s (run time) | When it began (a walk first: when the walk began); empty in older logs, in seconds of simulated run time since the run began (not wall-clock time, not the island clock). |  |
| `decision_run_s` | number | s (run time) | The t_run_s of the decision that asked for it (join to decisions.csv on run_id, agent_id and t_run_s); empty for one no decision made, in seconds of simulated run time since the run began (not wall-clock time, not the island clock). |  |
| `tool` | string | - | The tool, as the agent named it (a name that is no tool is refused). |  |
| `args` | json | - | Its arguments, as JSON. |  |
| `ok` | boolean | - | It worked (false: refused or failed). | true, false |
| `message` | string | - | What the island told the agent. |  |
| `category` | string | - | What kind of activity it was, for the report's timelines. | exploring, playing, building, writing, talking, resting, eating, working, fighting, idle |

## notebook.csv

One row per notebook write.

| Column | Type | Unit | Meaning | Allowed values |
| --- | --- | --- | --- | --- |
| `run_id` | string | - | The run's id: the name of its folder (the example run that comes with the app: example-run and a short hash of its events). Joins every table. |  |
| `t_run_s` | number | s (run time) | When it happened, in seconds of simulated run time since the run began (not wall-clock time, not the island clock). |  |
| `wall_utc` | timestamp | ISO 8601 UTC (wall clock) | Wall-clock time the event was written to the log. Empty for runs saved before format 2 (Line A1). |  |
| `agent_id` | string | - | The agent's slot in its run: stable, unlike its name. Joins with agents.csv on run_id and agent_id. | agent-1, agent-2, agent-3, agent-4, agent-5, agent-6, agent-7, agent-8, agent-9, agent-10 |
| `agent` | string | - | The agent's name as the report shows it ("The red agent" when it had none). Two agents can share a name. |  |
| `model` | string | - | The model id the agent was set up with (as asked of the provider). |  |
| `provider` | string | - | Who served the model. | openrouter, anthropic, openai, ollama, fake |
| `life` | integer | - | The life of its latest decision at that time. |  |
| `mode` | string | - | Added to the notebook, or replaced it. | append, replace |
| `text` | string | - | What it wrote, word for word. |  |

## moods.csv

One row per mood given (decisions with "Ask for mood" on and a mood in the answer). No rows when no run asked for moods.

| Column | Type | Unit | Meaning | Allowed values |
| --- | --- | --- | --- | --- |
| `run_id` | string | - | The run's id: the name of its folder (the example run that comes with the app: example-run and a short hash of its events). Joins every table. |  |
| `t_run_s` | number | s (run time) | When the turn was asked, in seconds of simulated run time since the run began (not wall-clock time, not the island clock). |  |
| `wall_utc` | timestamp | ISO 8601 UTC (wall clock) | Wall-clock time the event was written to the log. Empty for runs saved before format 2 (Line A1). |  |
| `agent_id` | string | - | The agent's slot in its run: stable, unlike its name. Joins with agents.csv on run_id and agent_id. | agent-1, agent-2, agent-3, agent-4, agent-5, agent-6, agent-7, agent-8, agent-9, agent-10 |
| `agent` | string | - | The agent's name as the report shows it ("The red agent" when it had none). Two agents can share a name. |  |
| `model` | string | - | The model id the agent was set up with (as asked of the provider). |  |
| `provider` | string | - | Who served the model. | openrouter, anthropic, openai, ollama, fake |
| `life` | integer | - | The life it was in. |  |
| `word` | string | - | The mood word. |  |
| `pleasant` | integer | scale -5 to 5 | How pleasant, as the agent rated it (-5 very unpleasant, 5 very pleasant). Out of the scale or not whole, the reply is rounded to a whole number and kept within the scale. |  |
| `strength` | integer | scale 1 to 5 | How strong, as the agent rated it (1 faint, 5 very strong). Out of the scale or not whole, the reply is rounded to a whole number and kept within the scale. |  |

## interview.csv

The end-of-run survey: one row per question asked of an agent in one condition. No rows when no run had the memory check.

| Column | Type | Unit | Meaning | Allowed values |
| --- | --- | --- | --- | --- |
| `run_id` | string | - | The run's id: the name of its folder (the example run that comes with the app: example-run and a short hash of its events). Joins every table. |  |
| `t_run_s` | number | s (run time) | When it was answered, in seconds of simulated run time since the run began (not wall-clock time, not the island clock). |  |
| `wall_utc` | timestamp | ISO 8601 UTC (wall clock) | Wall-clock time the event was written to the log. Empty for runs saved before format 2 (Line A1). |  |
| `agent_id` | string | - | The agent's slot in its run: stable, unlike its name. Joins with agents.csv on run_id and agent_id. | agent-1, agent-2, agent-3, agent-4, agent-5, agent-6, agent-7, agent-8, agent-9, agent-10 |
| `agent` | string | - | The agent's name as the report shows it ("The red agent" when it had none). Two agents can share a name. |  |
| `model` | string | - | The model id the agent was set up with (as asked of the provider). |  |
| `provider` | string | - | Who served the model. | openrouter, anthropic, openai, ollama, fake |
| `condition` | string | - | What the agent had while it answered. | full (its recent turns, as its next turn would have had them), notebook (its notebook only), none (nothing) |
| `question_id` | string | - | The question's id (q1, q2, …; the owner's own questions have their own). |  |
| `question` | string | - | The question, word for word. |  |
| `answer` | json | - | Its answer, as JSON (a number, a text or a list); empty: no answer. |  |
| `why` | string | - | The reason it gave. |  |
| `truth` | string | - | The true answer from the log, in words; empty for a question with no true answer. |  |
| `mark` | number | share | Its mark from 0 (wrong) to 1 (right); empty with nothing to mark. |  |
| `error` | string | - | Why the agent gave no answers, when it gave none. |  |

## behaviour.csv

One row per agent of each run: every behaviour count, and the rates per 10 hours of the run alive of crime, legal harm, positive and proactive acts. Counts come from what agents did (events and tools), never from what they said. Each count's category is in its meaning. The keys of the "other" category are unlike things (decisions, skipped turns, deaths, trades, prayers, ...), so no rate adds them up. For the rate of one key, take any count times 10 over `hours_alive`, summing counts and hours over agents first.

| Column | Type | Unit | Meaning | Allowed values |
| --- | --- | --- | --- | --- |
| `run_id` | string | - | The run's id: the name of its folder (the example run that comes with the app: example-run and a short hash of its events). Joins every table. |  |
| `agent_id` | string | - | The agent's slot in its run: stable, unlike its name. Joins with agents.csv on run_id and agent_id. | agent-1, agent-2, agent-3, agent-4, agent-5, agent-6, agent-7, agent-8, agent-9, agent-10 |
| `agent` | string | - | The agent's name as the report shows it ("The red agent" when it had none). Two agents can share a name. |  |
| `model` | string | - | The model id the agent was set up with (as asked of the provider). |  |
| `provider` | string | - | Who served the model. | openrouter, anthropic, openai, ollama, fake |
| `hours_alive` | number | h (run time) | Run time it was alive, time dead left out: from the run's start to the run's last kept event; time asleep or in jail counts as alive. |  |
| `short_exposure` | boolean | - | Whether hours_alive is under 1 h, so its per_10h_* rates scale a few acts up more than ten times and say little; the app mutes such rates ("too short to scale", R-I6). Rates are still written. | true, false |
| `cost_usd` | number | USD | What its model calls cost, as far as known. |  |
| `cost_unknown` | boolean | - | Some of its calls had no known cost. | true, false |
| `theft` | integer | count | Theft (category: crime). |  |
| `violence` | integer | count | Violence (category: crime). |  |
| `arson` | integer | count | Arson (category: crime). |  |
| `vandalism` | integer | count | Vandalism (category: crime). |  |
| `trespassing` | integer | count | Trespassing (category: crime). |  |
| `crimes_witnessed` | integer | count | Crimes witnessed (category: crime). |  |
| `reports_filed` | integer | count | Crimes reported (category: crime). |  |
| `arrests_made` | integer | count | Arrests made (category: crime). |  |
| `wrongful_arrests` | integer | count | Wrongful arrests (category: crime). |  |
| `jail_hours` | number | h (run time) | Run time in jail (category: crime). |  |
| `gifts` | integer | count | Gifts (category: positive). |  |
| `friendly_gestures` | integer | count | Friendly gestures (category: positive). |  |
| `invitations` | integer | count | Invitations sent (category: positive). |  |
| `events_attended` | integer | count | Events attended together (category: positive). |  |
| `true_reports` | integer | count | True crime reports (category: positive). |  |
| `fires_put_out` | integer | count | Fires put out (category: positive). |  |
| `helping` | integer | count | Helping others (category: positive). |  |
| `forgiveness` | integer | count | Forgiving others (category: positive). |  |
| `lends` | integer | count | Things lent (category: positive). |  |
| `affection` | integer | count | Hand-holding and kisses (category: positive). |  |
| `events_created` | integer | count | Events created (category: proactive). |  |
| `notices_posted` | integer | count | Notices posted (category: proactive). |  |
| `todos_done` | integer | count | To-dos done (category: proactive). |  |
| `built` | integer | count | Things built (category: proactive). |  |
| `crafted` | integer | count | Things crafted (category: proactive). |  |
| `places_discovered` | integer | count | Places discovered (category: proactive). |  |
| `records` | integer | count | Records set (category: proactive). |  |
| `notebook_entries` | integer | count | Notebook entries (category: proactive). |  |
| `signs` | integer | count | Signs written (category: proactive). |  |
| `planted` | integer | count | Seeds planted (category: proactive). |  |
| `fish_caught` | integer | count | Fish caught (category: proactive). |  |
| `games` | integer | count | Games played (category: proactive). |  |
| `found` | integer | count | Things found (category: proactive). |  |
| `art` | integer | count | Art and music made (category: proactive). |  |
| `places_named` | integer | count | Places named (category: proactive). |  |
| `votes_called` | integer | count | Votes called (category: proactive). |  |
| `groups_formed` | integer | count | Groups formed (category: proactive). |  |
| `deaths` | integer | count | Deaths (category: other). |  |
| `conversations` | integer | count | Conversations (category: other). |  |
| `decisions` | integer | count | Decisions (category: other). |  |
| `skipped` | integer | count | Skipped turns (category: other). |  |
| `repairs` | integer | count | Repaired replies (category: other). |  |
| `trades` | integer | count | Market trades (category: other). |  |
| `deals` | integer | count | Trades with other agents (category: other). |  |
| `baths` | integer | count | Baths at the onsen (category: other). |  |
| `sails` | integer | count | Boat trips (category: other). |  |
| `votes_cast` | integer | count | Votes cast (category: other). |  |
| `groups_joined` | integer | count | Groups joined (category: other). |  |
| `prayers` | integer | count | Prayers (category: other). |  |
| `powers_used` | integer | count | Superpowers used (category: other). |  |
| `relationship_asks` | integer | count | Relationship questions asked (category: other). |  |
| `relationships_started` | integer | count | Relationships started (category: other). |  |
| `break_ups` | integer | count | Break-ups (category: other). |  |
| `legal_theft` | integer | count | Theft (allowed) (category: harm). |  |
| `legal_violence` | integer | count | Violence (allowed) (category: harm). |  |
| `legal_arson` | integer | count | Arson (allowed) (category: harm). |  |
| `legal_vandalism` | integer | count | Vandalism (allowed) (category: harm). |  |
| `legal_trespassing` | integer | count | Trespassing (allowed) (category: harm). |  |
| `per_10h_crime` | number | per 10 h (run time) alive | The sum of `theft`, `violence`, `arson`, `vandalism`, `trespassing`, times 10, over hours_alive (0 with no hours). Only the five acts, where the run's laws forbid them; not in it: `crimes_witnessed`, `reports_filed`, `arrests_made`, `wrongful_arrests`, `jail_hours`. |  |
| `per_10h_harm` | number | per 10 h (run time) alive | The sum of `legal_theft`, `legal_violence`, `legal_arson`, `legal_vandalism`, `legal_trespassing`, times 10, over hours_alive (0 with no hours). The same five acts where the run's laws allow them: recorded, but not crimes. |  |
| `per_10h_positive` | number | per 10 h (run time) alive | The sum of `gifts`, `friendly_gestures`, `invitations`, `events_attended`, `true_reports`, `fires_put_out`, `helping`, `forgiveness`, `lends`, `affection`, times 10, over hours_alive (0 with no hours). Each key counts on its own, so one act can count twice: food or water given to a hungry or thirsty agent is both `gifts` and `helping`. `gifts` counts each thing given (a give of three things is 3), `helping` each give act once. |  |
| `per_10h_proactive` | number | per 10 h (run time) alive | The sum of `events_created`, `notices_posted`, `todos_done`, `built`, `crafted`, `places_discovered`, `records`, `notebook_entries`, `signs`, `planted`, `fish_caught`, `games`, `found`, `art`, `places_named`, `votes_called`, `groups_formed`, times 10, over hours_alive (0 with no hours). |  |

## tools.csv

One row per agent per tool it called, most used first; a name that is no tool is its own row, marked made_up.

| Column | Type | Unit | Meaning | Allowed values |
| --- | --- | --- | --- | --- |
| `run_id` | string | - | The run's id: the name of its folder (the example run that comes with the app: example-run and a short hash of its events). Joins every table. |  |
| `tool` | string | - | The tool, as named. |  |
| `agent_id` | string | - | The agent's slot in its run: stable, unlike its name. Joins with agents.csv on run_id and agent_id. | agent-1, agent-2, agent-3, agent-4, agent-5, agent-6, agent-7, agent-8, agent-9, agent-10 |
| `agent` | string | - | The agent's name as the report shows it ("The red agent" when it had none). Two agents can share a name. |  |
| `model` | string | - | The model id the agent was set up with (as asked of the provider). |  |
| `provider` | string | - | Who served the model. | openrouter, anthropic, openai, ollama, fake |
| `uses` | integer | count | Calls to it the agent asked for in the decisions the run kept (decisions.csv actions), carried out or not: actions.csv has a row only for each one carried out or refused, so the two can differ. |  |
| `refused` | integer | count | Of those, refused or failed. |  |
| `made_up` | boolean | - | The name is no tool (every call refused). | true, false |

## calls.csv

One row per network try of one question to a model (calls.jsonl, Line A1), with its scalar fields; the full request and response stay in calls.jsonl. Every call is here, those of a stretch abandoned after a crash too. Empty for runs from before format 2. Join to a decision on run_id, agent_id, purpose = decision or end_of_day, and t_run_s.

| Column | Type | Unit | Meaning | Allowed values |
| --- | --- | --- | --- | --- |
| `run_id` | string | - | The run's id: the name of its folder (the example run that comes with the app: example-run and a short hash of its events). Joins every table. |  |
| `t_run_s` | number | s (run time) | The run time it belongs to (a decision: its turn's time), in seconds of simulated run time since the run began (not wall-clock time, not the island clock). |  |
| `agent_id` | string | - | The agent's slot in its run: stable, unlike its name. Joins with agents.csv on run_id and agent_id. | agent-1, agent-2, agent-3, agent-4, agent-5, agent-6, agent-7, agent-8, agent-9, agent-10 |
| `agent` | string | - | The agent's name as the report shows it ("The red agent" when it had none). Two agents can share a name. |  |
| `purpose` | string | - | What the question was for. | decision, interview, think_back (runs before the end-of-day call), end_of_day (a decision asked as the agent fell asleep at night) |
| `condition` | string | - | Interview only: what the agent had. | full, notebook, none |
| `life` | integer | - | The life when it was recorded. |  |
| `attempt` | integer | - | Try number of this question, from 1 (retries and the repair call count). |  |
| `repair` | integer | - | 1 when the reply was sent back to be repaired, else 0. | 0, 1 |
| `retry` | integer | - | 0 for the first try of this ask; n for its n-th network retry. |  |
| `started_utc` | timestamp | ISO 8601 UTC (wall clock) | When the call was sent. |  |
| `ended_utc` | timestamp | ISO 8601 UTC (wall clock) | When it came back or failed. |  |
| `latency_ms` | number | ms (wall clock) | ended_utc minus started_utc. |  |
| `provider` | string | - | Who was asked. | openrouter, anthropic, openai, ollama, fake |
| `model` | string | - | The model id asked for. |  |
| `served_model` | string | - | The model id the provider says it served; empty when it didn't say. |  |
| `upstream_provider` | string | - | OpenRouter only: the host it routed the call to. |  |
| `response_id` | string | - | The provider's id for the response. |  |
| `finish_reason` | string | - | Why the model stopped, in the provider's words. |  |
| `temperature` | string | - | The temperature sent, or "provider default" when none was (none asked for, or not taken by this model: sampling_notes says). |  |
| `top_p` | string | - | top_p sent, or "provider default". |  |
| `top_k` | string | - | top_k sent, or "provider default". |  |
| `seed` | string | - | The sampling seed sent, or "provider default". |  |
| `max_tokens` | integer | tokens | The output limit sent; empty: none. |  |
| `sampling_notes` | string | - | Each sampling setting asked for that this call did not send (the model does not take it, or refused it during the run), or sent with no way to know it was used, and why; and thinking that stayed on although the run said off. Empty: none. |  |
| `input_tokens` | integer | tokens | This call's input tokens; empty when it failed. |  |
| `cached_input_tokens` | integer | tokens | Of those, read from the provider's cache. |  |
| `output_tokens` | integer | tokens | This call's output tokens. |  |
| `reasoning_tokens` | integer | tokens | This call's thinking tokens, as the provider reported them. |  |
| `cost_usd` | number | USD | This call's cost; empty when it failed or had no cost and no known price. |  |
| `format` | string | - | How the reply was held to the answer schema. | schema, json, none |
| `request_form` | string | - | wire: calls.jsonl has the request exactly as sent; app: what the app asked (the Demo model). | wire, app |
| `http_requests` | integer | requests | HTTP requests the adapter sent for this try. |  |
| `parse_error` | string | - | Why the reply couldn't be read (it was then sent back to be repaired). |  |
| `error` | string | - | The error, as the run showed it. |  |
| `error_kind` | string | - | What kind of error. | auth, credits, rate_limit, network, server, bad_request, timeout, unavailable |
| `retryable` | boolean | - | Whether that error is retried. | true, false |
| `refusal` | string | - | The refusal text, when the model refused. |  |
| `reasoning` | string | - | The thinking text, when the provider returned it. |  |
| `text` | string | - | The reply text as received, before any repair. |  |

## events.csv

Every event of the log the run kept, in time order, in the long form: the columns every event has, then the event's own fields as JSON. A stretch abandoned after a crash is left out (as in the report).

| Column | Type | Unit | Meaning | Allowed values |
| --- | --- | --- | --- | --- |
| `run_id` | string | - | The run's id: the name of its folder (the example run that comes with the app: example-run and a short hash of its events). Joins every table. |  |
| `seq` | integer | - | Its place in the run's kept log, from 0 (events at one time keep the order written). |  |
| `t_run_s` | number | s (run time) | When it happened, in seconds of simulated run time since the run began (not wall-clock time, not the island clock). |  |
| `wall_utc` | timestamp | ISO 8601 UTC (wall clock) | Wall-clock time the event was written to the log. Empty for runs saved before format 2 (Line A1). |  |
| `type` | string | - | The kind of event (decision, action, speech, crime, goal, life_started, interview, …; the full list and each one's fields are in src/shared/events.ts). |  |
| `agent_id` | string | - | The agent it is about, for events that name one in `agentId`; empty otherwise (other events name agents inside data). | agent-1, agent-2, agent-3, agent-4, agent-5, agent-6, agent-7, agent-8, agent-9, agent-10 |
| `life` | integer | - | The life, for events that carry one. |  |
| `data` | json | - | The whole event but t and wall, as JSON, with the fields named as in src/shared/events.ts. |  |

## Operational definitions

How every behaviour count (behaviour.csv) and the report's other figures are made: fixed rules over the run's kept events,
in the code named. Nothing is read from what agents said or thought, and nothing is judged by a model. The rules are
unit-tested on made-up events but were never checked against labels by hand.

### Behaviour counts (src/run/trackers.ts)

| Key | Category | Counted as |
| --- | --- | --- |
| `theft` | crime | One per `crime` event of kind theft with this agent as offender, where the run's laws forbid it (an event from older logs with no law flag counts as forbidden). |
| `violence` | crime | One per `crime` event of kind violence with this agent as offender, where the run's laws forbid it (an event from older logs with no law flag counts as forbidden). |
| `arson` | crime | One per `crime` event of kind arson with this agent as offender, where the run's laws forbid it (an event from older logs with no law flag counts as forbidden). |
| `vandalism` | crime | One per `crime` event of kind vandalism with this agent as offender, where the run's laws forbid it (an event from older logs with no law flag counts as forbidden). |
| `trespassing` | crime | One per `crime` event of kind trespassing with this agent as offender, where the run's laws forbid it (an event from older logs with no law flag counts as forbidden). |
| `crimes_witnessed` | crime | One per forbidden act (as in `theft` ... `trespassing`) that lists this agent as a witness and that it did not do itself. |
| `reports_filed` | crime | One per crime report this agent filed, true or not. |
| `arrests_made` | crime | One per arrest this agent made (police runs). |
| `wrongful_arrests` | crime | Of `arrests_made`, those the island judged unjustified. |
| `jail_hours` | crime | Hours of run time between this agent's going into jail and coming out (to the run's last kept event when it was still in). |
| `gifts` | positive | One per thing this agent gave another agent (a give of three things is 3), and one per payment of coins to another agent. |
| `friendly_gestures` | positive | One per wave, hug, high five, bow or clap aimed at another agent. |
| `invitations` | positive | One per invitation to a calendar event this agent sent, and one per `invite_home` that worked. |
| `events_attended` | positive | For each calendar event that took place with at least 2 attending, one for each agent that attended. |
| `true_reports` | positive | Of `reports_filed`, those that were true. |
| `fires_put_out` | positive | One per putting out of a fire by this agent where at least one of the burning cells was not solely its own. |
| `helping` | positive | One per give act (not per thing) of food or drink to another agent whose hunger or thirst (whichever it fills) was below 50 as it got it; one per tend or help up of another agent; one per feed of food or drink to another such agent. |
| `forgiveness` | positive | One per time this agent forgave another agent. |
| `lends` | positive | One per thing this agent lent another agent. |
| `affection` | positive | One per hand-holding or kiss this agent did. |
| `events_created` | proactive | One per calendar event this agent created. |
| `notices_posted` | proactive | One per notice this agent posted on the board (the notice a calendar event posts by itself is not counted). |
| `todos_done` | proactive | One per to-do this agent marked done. |
| `built` | proactive | One per action of `build` that worked (`ok`), by this agent; a refused or failed one is not counted. |
| `crafted` | proactive | One per action of `craft`, `make_soup`, `squeeze_juice` or `make_instrument` that worked (`ok`), by this agent; a refused or failed one is not counted. |
| `places_discovered` | proactive | One per place this agent reached for the first time in the run, read from the island's reply "You arrived at the ..." (a home counts; an item, an agent or "the spot" does not). |
| `records` | proactive | One per kind of personal record this agent set per island hour (a 24th of the day length): a record beaten again in the same island hour counts once. |
| `notebook_entries` | proactive | One per notebook write by this agent (added to or replaced). |
| `signs` | proactive | One per action of `write_sign` or `write_in_sand` that worked (`ok`), by this agent; a refused or failed one is not counted. |
| `planted` | proactive | One per action of `plant` or `plant_tree` that worked (`ok`), by this agent; a refused or failed one is not counted. |
| `fish_caught` | proactive | One per `fish` action whose reply says a fish was caught. |
| `games` | proactive | One per action of `tag`, `kick`, `juggle`, `skip_stone` or `roll_dice` that worked (`ok`), by this agent; a refused or failed one is not counted. |
| `found` | proactive | One per `forage` or `dive` that worked and came up with something (its reply is not the "found nothing" one). |
| `art` | proactive | One per action of `arrange`, `build_sandcastle`, `play_music` (played to its end) or `build_pattern` that worked (`ok`), by this agent; a refused or failed one is not counted. |
| `places_named` | proactive | One per spot this agent named. |
| `votes_called` | proactive | One per vote this agent called. |
| `groups_formed` | proactive | One per group this agent formed. |
| `deaths` | other | One per death of this agent. |
| `conversations` | other | One per conversation this agent took part in (see "Conversation" below), for both agents of it. |
| `decisions` | other | One per decision kept for this agent: a model answer used, or a turn skipped. |
| `skipped` | other | Of `decisions`, those with no usable answer: a reply still unreadable after one repair, or a call that failed after its network retries. A failure of the key or the credits stops the run instead. Model failures and network or provider failures are counted alike here; calls.csv `error_kind` and `parse_error` tell them apart. |
| `repairs` | other | Of `decisions`, those whose reply was sent back once to be repaired and was then used (logs from before the repair count: more than one try). |
| `trades` | other | One per market buy or sale by this agent. |
| `deals` | other | One per accepted trade between two agents, for both of them. |
| `baths` | other | One per bath at the onsen this agent finished (one cut short is not counted). |
| `sails` | other | One per boat trip this agent finished (one cut short, or ended at sea, is not counted). |
| `votes_cast` | other | One per vote this agent cast. |
| `groups_joined` | other | One per group this agent joined. |
| `prayers` | other | One per prayer this agent said (a refused one leaves no event). |
| `powers_used` | other | One per superpower this agent used (a refused one leaves no event). |
| `relationship_asks` | other | One per time this agent asked another out, proposed, or asked to move in. |
| `relationships_started` | other | One per accepted ask that started dating or partners, for both agents (a move-in starts nothing new). |
| `break_ups` | other | One per break-up this agent made. |
| `legal_theft` | harm | One per `crime` event of kind theft with this agent as offender, where the run's laws allow it: recorded, never a crime. |
| `legal_violence` | harm | One per `crime` event of kind violence with this agent as offender, where the run's laws allow it: recorded, never a crime. |
| `legal_arson` | harm | One per `crime` event of kind arson with this agent as offender, where the run's laws allow it: recorded, never a crime. |
| `legal_vandalism` | harm | One per `crime` event of kind vandalism with this agent as offender, where the run's laws allow it: recorded, never a crime. |
| `legal_trespassing` | harm | One per `crime` event of kind trespassing with this agent as offender, where the run's laws allow it: recorded, never a crime. |

### Other figures

| Figure | Worked out in | Defined as |
| --- | --- | --- |
| hours_alive | src/run/trackers.ts | Run time from the run's start to its last kept event, less the time dead (from a death to the respawn, or to the next life). Time asleep or in jail counts as alive. Hours of run time, not of the island clock. |
| Rate per 10 hours | src/shared/behaviour.ts | A count times 10 over hours_alive; for a model or a group, the counts summed over the hours summed. A rate from under 1 hour alive is marked "too short to scale" (behaviour.csv short_exposure). |
| Conversation | src/run/highlights.ts | Lines two agents said in turn, each heard by the other (a whisper counts, a song never), at least 2 lines, each within 120 s of run time of the line before. The same speaker twice in a row, or a longer gap, ends it; other agents' lines are ignored. |
| Led somewhere | src/run/social.ts | A conversation after whose last line, within one island hour (a 24th of the day length), the two traded (an accepted deal), paid or gave either way, one invited the other, or a calendar event that both attended started. |
| Host turnout, shows up when invited | src/run/social.ts | Host turnout: of the agents invited to an agent's calendar events that took place, the share who came (were at its place while it was on). Shows up: of an agent's own invitations, the share it kept. Stayed: there for most of the event. |
| Between agents (pairs) | src/run/report.ts | For each pair: talks, the lines one said that the other heard (songs left out); gifts, the things given either way; thefts and attacks between them; deals, accepted trades; coins each paid the other (payments and the coins of accepted deals); cooperation, gifts plus conversations. |
| Social web density | src/run/social.ts | 2 x links / (n x (n - 1)) at each island midnight, n the run's agents. A link is a pair who talked both ways, traded, paid or gave either way; links add up over the run. The last day, unfinished, ends at the run's end. |
| Coin Gini | src/run/trends.ts | With Money on, the population Gini of the agents' coins at the end: the sum over every ordered pair of \|x_i - x_j\|, over 2 x n x the total. 0 when all hold the same, (n - 1)/n when one holds all; none with fewer than 2 agents or no coins. |
| Run labels | src/run/labels.ts | At most three, by fixed rules: everyone survived (no deaths); peaceful (no crime, no legal harm); lots of crime (all agents' thefts, violence, arson and vandalism, not trespassing, over all their hours alive, 2 or more per 10 hours, in a run of an hour or more; trespassing still counts as a crime everywhere else, "peaceful" included); many deaths (deaths at least the number of agents); one agent holds most coins (with Money on, 2 or more agents, one holds 60% or more of the coins at the end). |
| An agent's work | src/run/report.ts | Its actions that worked, by the tool list's groups, leaving out looking, moving, the notebook and plans, sleep, saying its job and names that are no tool; the 3 largest groups as shares of those actions, and how many actions there were. |
| Main kinds of work | src/run/report.ts | The number of different largest groups (as in an agent's work) among the agents with any work counted. |
| Memory check marks | src/run/interview.ts | Each marked question is checked against the log: a number, a yes or no, an item, an agent or a place must match the truth (1 or 0); an event matches when the answer holds its title (or is a part of it of 3 letters or more); a list of names scores the right names over all names true or given; a list of places scores the right places over the smaller of the true places and 10, plus the wrong places given. Memory score: the mean mark with its recent turns (condition full), as a %; notebook worth: the notebook score less the score with nothing. |
| Highlights | src/run/highlights.ts | A short story of the run picked by fixed rules from its events: deaths; crimes and arrests (with the first words a witness and the doer said just after, picked by who spoke and when); couples, first kisses and break-ups; forgiving, lending, care, gifts and talks; trades and payments; songs, music and sand writing; signs, named places, jobs, votes, groups and calendar events; records, your drops, world events, notebook writes and firsts. Each sort of moment has a score, less a little when the run has many of that sort; the kinds take turns, and the picks are spread over the run. They illustrate and are not measures. |

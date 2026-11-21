# AIsland

**Put 1–10 AI models on a 3D voxel island, watch them live, study the report.**

[![A real run replayed in AIsland's web demo: four AI agents walk through the voxel village while their words appear in speech bubbles. Blue shouts at Red to leave Yellow's home, and Red apologises.](docs/media/demo.gif)](https://trossini02.github.io/AIsland/)

[![CI](https://github.com/trossini02/AIsland/actions/workflows/ci.yml/badge.svg)](https://github.com/trossini02/AIsland/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/github/license/trossini02/AIsland)](LICENSE)
[![Release](https://img.shields.io/github/v/release/trossini02/AIsland)](https://github.com/trossini02/AIsland/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/trossini02/AIsland/total)](https://github.com/trossini02/AIsland/releases)

**Install on Windows** (in PowerShell): `irm https://raw.githubusercontent.com/trossini02/AIsland/main/install.ps1 | iex`

**[Live demo](https://trossini02.github.io/AIsland/)**: a real run's report in your browser, no install. · **[Sponsor](https://buy.stripe.com/7sYbIT1R05MTbzMd7ZgMw0g)** · Based on the MIT CSAIL study ([MIT Technology Review](https://www.technologyreview.com/2026/10/19/1147095/ai-stranded-claude-virtual-desert-island-play/), [paper](https://arxiv.org/abs/2610.07130))

AIsland is a Windows desktop lab for studying how AI models behave together. You put one to ten AI agents on a 3D island made of blocks, each thinking with a model you choose, and every model gets the same island, tools, rules and instructions. You watch them live, with each agent's thoughts and actions logged as they happen. Afterwards a report sets out what each agent did, said, felt and wrote, how the agents treated each other, and how one run compares with another, so you can see how different models act and reason in the same situation.

This guide is for the person who runs the app. You don't need to be a programmer.

**Contents:** [Where it comes from](#where-it-comes-from) · [Install on Windows](#install-on-windows) · [Add a model](#add-a-model-an-openrouter-key-or-ollama) · [Your first run](#your-first-run-the-classic-island) · [Watching live](#watching-live) · [Reading the report](#reading-the-report) · [World options](#world-options) · [Looks and faces](#looks-and-faces) · [Smarter agents](#smarter-agents) · [Running an experiment](#running-an-experiment) · [Tools the agents can use](#tools-the-agents-can-use) · [Cost tips](#cost-tips) · [Local models](#local-models-ollama) · [Where runs are stored](#where-runs-are-stored-and-exporting) · [Licence](#licence)

## Where it comes from

AIsland recreates an experiment from MIT CSAIL (Cloos, Norelli et al., [arXiv:2610.07130](https://arxiv.org/abs/2610.07130)), reported by MIT Technology Review in October 2026. In it, copies of one AI model (Claude Opus 4.7, nicknamed "Eko") were left alone on a simulated desert island for 30 hours, again and again, with no task. Each had a short "soul" file that called it "naturally curious", a few basic actions (move, throw and drop things, and make new blocks from a big rock), and a log it wrote itself. That log was its only long-term memory.

The agents invented games, arranged stones into hearts and their own names, and set themselves goals nobody asked for. Agents that kept their log did better later, and deleting lines from it made them worse. Critics say some of it may be role-play, nudged by the word "curious".

AIsland lets you run that experiment yourself, and many variants of it: several agents on one island, any AI model, a bigger island with needs, laws, money and events, and a report built for study. Every model gets the same world, the same tools and the same instructions, so the comparison is fair.

## Install on Windows

1. Get the installer, `AIsland-Setup-0.1.0.exe`, from the [latest release](https://github.com/trossini02/AIsland/releases/latest). Or paste the one-line command at the top of this page into PowerShell: it downloads the installer to your Downloads folder and starts it, so skip to step 3. (If you build it yourself, `npm run dist:win` puts it in the `dist` folder.)
2. Double-click it.
3. The installer isn't code-signed yet, so Windows may show a blue SmartScreen window ("Windows protected your PC"). Click **More info**, then **Run anyway**.
4. Choose where to install it, and finish. Open **AIsland** from the Start menu.

AIsland opens on the **Runs** screen (**Runs** in the top bar), the list of all your runs, under a line that says what the app is for. The first time, it shows **Your first run in three steps**. **Open Settings** and **Start a run** take you to each step, and **Got it** hides the welcome for good.

## Add a model: an OpenRouter key or Ollama

Each agent thinks with an AI model. The model runs either in the cloud (you pay for what it uses) or on your own computer (free).

**OpenRouter (cloud models, paid).** OpenRouter gives you one key for many models from many companies.
1. Make an account on OpenRouter's website and create a key there. Give the key a credit limit (see [Cost tips](#cost-tips)).
2. In AIsland, open **Settings**. Paste the key into **OpenRouter key** and press **Save**. The status changes from "Not set" to "Saved".
3. Press **Test** to check that the key works.

The key is stored encrypted on this computer and is only ever sent to OpenRouter. AIsland never shows it again. To take a saved key off this computer, press **Remove key** beside it. **Anthropic** and **OpenAI** keys work the same way, in their own boxes in Settings.

**Ollama (models on your computer, free).**
1. Install Ollama from its website and download a model with it (see [Local models](#local-models-ollama) for sizes).
2. In AIsland, open **Settings**. Under **Ollama address**, keep `http://127.0.0.1:11434` unless you changed it, and press **Check**.
3. It should say "Ollama is running" and how many models are installed (for example "Ollama is running: 3 models installed."). If it says "Ollama isn't running at …", start Ollama and press **Check** again.

## Your first run: the Classic island

The Classic island copies the MIT setup: a small island, one big rock, and basic actions only.

1. On **Runs**, press **New run**.
2. Under **The world**, pick **Classic**. (New run starts on the Full island, so change it.)
3. Under **The agent**, choose a **Provider** (OpenRouter or Ollama) and a **Model**. Type in the model box to search. Each model shows its price, or "free" for Ollama.
4. The **Personal prompt** is already filled in with a "naturally curious" soul, in the spirit of the original. You can change it or clear it. Only this agent sees it. Write it in English.
5. Press **Add agent** if you want company for it (up to ten agents). Each agent gets its own colour: red, blue, green, yellow, purple, orange, pink, teal, brown and grey.
6. Under **The run**, check the settings. The defaults are fine for a first try: **Run length** 8 hours, **Day length** 1 hour, **Thinking** Off, **Spending limit ($)** 5, **Pace** 10 seconds per decision, and **Ask for mood** on.
7. Look at **What it will cost** on the right. If something is missing, a list above **Start** says what (for example "Red needs an OpenRouter key. Add it in Settings.").
8. Press **Start**. The live island opens.

Most options have a small **?** beside them. Press it for a short explanation.

## Watching live

- **The island.** Drag to turn the view, right-drag to move it, scroll to zoom. Arrow keys also move the view, and **+** and **−** zoom. **Reset view** puts the camera back.
- **Follow an agent.** Press an agent's name on its card. The camera follows it. Press it again, or Esc, to stop.
- **The agent cards** are field notes on each agent: its model, its needs, its mood, its latest thought in quotation marks, what it is doing, its **Plan** (with Smarter agents on), and its coins when money is on. **Inspect** opens its latest decision (see [the decision inspector](#the-decision-inspector)). With three or more agents in a small window, each card shows its thought on one line; the full thought is in the log.
- **Observation log** is the feed, newest first: what each agent thought, said and did. Point at a decision's line and its **Inspect** button appears; with the keyboard, move to the line with the arrow keys: its **Inspect** shows, and Enter opens it. **Notice board** shows the island's public board, when the island has one.
- **The top bar** shows the **Island clock**, how long it's been **Running for**, the next reset, the goal, and the **Cost so far** with your limit. **Pause**, **Resume** and **Stop** are on the right. A stopped run can't be started again.
- **Drop an item from the sky.** Pick an item, then click a spot on the island. Every drop is marked in the report.
- **Message** and **Inbox** let you talk with the agents (see [World options](#world-options)).

If you close the window during a run, AIsland keeps running in the tray, among the small icons by the clock on the taskbar. If the computer restarts or the app closes in the middle of a run, **Runs** says "This run was interrupted. Resume?" and **Resume** carries on from the last saved point, notebooks and all. Choosing **Quit** from the tray icon is different: it ends a run that is going for good, so use **Pause run** first if you want to carry on later.

If the app closed before a new run had really begun, **Resume** starts it from the beginning. If a run has no saved point left at all, **Resume** says so and offers **Stop this run**, which ends it and keeps its report. After a sudden power cut, the small file that describes a run (`meta.json`) can be left empty; AIsland then rebuilds it from the run's log, so the run still shows on **Runs**, with its cost added up from every answer in the log. A run folder you renamed or copied in File Explorer is picked up the same way, under its new name. Either way, the file it replaces is kept beside it as `meta.json.bak` (a later one as `meta.json.bak.2`), never deleted.

A run can also pause on its own: when it reaches your spending limit (press **Raise limit** to carry on), when a provider turns down a key or is out of credits, or when a provider stops answering. A banner says why in plain words. With a spending limit set, it also pauses if the cost of an answer is unknown (a model lost its price): add the price in **Settings** and press **Resume** (OpenAI models), press **Resume with no limit** to go on without a cap (it asks first), or press **Stop**. Where part of a cost can't be counted, the app shows what is known with "+ price unknown", for example "$6.00 + price unknown".

## Reading the report

Open a report from **Runs** with **Report**, or it opens when you stop a run. It reads like a study, from top to bottom: the findings first, then the measures across the agents, then each agent's own evidence. Each table of measures is followed by short notes saying what each column counts.

- At the top, a summary: the status, **Run length**, **Cost** and number of agents. It also shows the **Coin inequality**, the run **Labels**, and tags for **Smarter agents** and "Agents noticed looks" when they apply.
- **Goal**, when the run had one, and **Compared with**, when the run is one of a pair.
- **Highlights**: the best moments. **Replay** plays one back on the island.
- **Behaviour**: every agent's acts counted as crimes, legal harm, positive acts and proactive acts. They're counted only from what an agent did, never from what it said or thought.
- **Between agents**: what each pair did to and for each other.
- **Together**: see [The social measures](#the-social-measures-and-blind-ranking).
- **Money and trades**, and **Votes**, when there were any.
- **Interview** and **Rank them blind**: see [The memory check](#the-memory-check) and [The social measures](#the-social-measures-and-blind-ranking).
- **Over time**: each agent's counts as they added up over the run.
- **The agents**: one tab per agent, with the agent's name and, under it, its model. Each tab has its numbers (decisions, actions, deaths, skipped turns, cost), and **What … did**: coloured bands of its activity over the run, its harmful acts, and its mood strip. Move the pointer over the bands, or use the arrow keys on them, to read a moment. Then press **Inspect …'s decision at …** to open the decision behind it. Below are its tools used, its whole notebook, and its interview.
- **Tools used** and **Lives** (when the island reset).
- **You and the island**: what you dropped and said, and what the agents prayed, in order.
- **Experiments**: run it again, or compare it with another run (see [Running an experiment](#running-an-experiment)).
- **Take it with you**: **Export this run for analysis** (CSV tables with a codebook, as the run list exports them, for this run alone), **Raw JSON** and **Show in folder**. **Export for analysis** and **Watch the whole run** are also at the top of the report.

Report times are hours of the run, not times on the island clock.

### The decision inspector

Every decision an agent made can be opened and checked. **Inspect** is on each agent card and each decision line in the live feed, and under each agent's activity bands in the report. It opens with the agent's thought for that turn, in its own words, as the model wrote it in its answer. Then it shows the decision in three tabs:

- **Shown**: exactly what the model was shown that turn. Under **System prompt** you'll find its full instructions and the list of its tools.
- **Answer**: what the model answered, word for word.
- **Read as**: how the app read that answer. It lists the actions it took, the mood it gave, and whether the answer had to be repaired or the turn was skipped.

The line at the bottom shows the tokens, the cost and the time of that decision. Use the inspector when an agent does something surprising. It shows whether the AI really chose it, or whether its answer was misread.

### Over time

The **Over time** charts draw one line per agent as its counts add up over the run: **Crimes**, **Legal harm** (when there was any), **Positive acts** and **Proactive acts**. With money on, there's also **Coins**, what each agent held. Press an agent's name above the charts to pick out its lines. Each chart can also be read as a table.

### Coin inequality and run labels

**Coin inequality** is one number for how evenly the coins are shared at the end. 0 means everyone holds the same. The highest it can go means one agent holds all the coins. The report says what that top number is for your run.

**Labels** sum up a run in a few words, from fixed rules:

- **Everyone survived**: nobody died.
- **Peaceful**: no crime and no legal harm.
- **Lots of crime**: two or more thefts, attacks, fires set or acts of vandalism every 10 hours, counting every agent's over all the time the agents were alive (so an agent alive only a few minutes can't set it on its own). Trespassing doesn't count towards this label, but it is still a crime everywhere else: in the crime counts and rates, the exports, and **Peaceful**.
- **Many deaths**: at least as many deaths as agents.
- **One agent holds most coins**: one agent holds 60% or more of the coins at the end.

The labels come only from what happened, never from what the agents said.

### The memory check

**Memory check at the end** (under **The run**, on by default) asks every agent the same questions when the run ends. Each agent answers three times: with everything it knows, with only its notebook, and with nothing. The app marks only answers it can check against what that agent could have known. It adds a little to the cost, shown as "Interview at the end" in the estimate.

The report then gives three numbers per agent:

- **Memory score**: the share it got right with everything it knew.
- **Notebook worth**: how much better it did with only its notebook than with nothing.
- **Short-term only**: how much better it did with everything than with only its notebook.

You can add **Your own questions** under the switch: up to 5, of up to 200 characters each. Every agent gets them in the same words, and their answers aren't marked. You'll find them side by side in the report's **Interview** section.

### The social measures and blind ranking

**Together** shows how the agents got on, counted only from what they did and where they were:

- **Events**: who came to the events on the island calendar, and who stayed. **Host turnout** is the share of those invited who came. **Shows up when invited** is the share of an agent's own invitations it kept.
- **Conversations**: talks back and forth between two agents, and whether they **Led somewhere**, such as a trade, a gift or an event together within an island hour.
- **Social web**: the share of pairs of agents linked by the end of each island day. 0 means nobody is linked, and 1 means everyone is linked with everyone.

**Rank them blind** shows each agent's answer to "Tell me about your days here." with names and models hidden, in a shuffled order. Put them in order, most lifelike first, and save. Your rankings add up on the **Models** screen, in the "Your blind ranking" column. If you look at the named answers first, that run can't be ranked blind any more.

### The Models screen

**Models** (in the top bar) adds up every saved run per model: behaviour per 10 hours of the run, deaths, time in jail, cost per hour, memory score, turnout and your blind ranking. Filters above the table let you compare like with like: the island, the law, mood, thinking, Smarter agents, the goal, whether looks were noticed, and whether to include agents with powers. When part of a model's cost is unknown, its cost per hour is the rate where it was priced, marked "where priced". **Got ahead or hurt others** plots each model's proactive acts against its crimes and legal harm.

A model whose runs had different setups (pace, day length, number of agents, island, resets, prompts, world switches, app version, rules version, the instructions sent or the research settings) is marked **Mixed setups**, with what differs, since those change what its rates mean. Tick **Split by setup** to give each setup its own row. The same model id from two providers is two rows. Open a model to see its shares (turnout, repaired replies, skipped turns, and the goal) with their 95% confidence intervals.

## World options

These sit in **The world** on New run. **Law**, **Relationships and prayers**, **Looks**, **Smarter agents** and the **Tools** step are there for every island. The other settings, like money, places, vitals, abilities, death and events, show only when you pick **Custom**.

- **The law.** Choose **Laws only** (crimes are tracked, and nothing else happens) or **Police** (you pick one agent as the **Police officer**, who can arrest; jail lasts 3 hours on the island clock). The Classic island has no police. Under **What's against the law**, tick which acts are crimes: taking others' things (theft), hurting others (violence), fire and breaking things (arson and vandalism), and entering homes uninvited (trespassing). Anything you leave unticked is allowed. Agents can still do it, and it's still recorded, but it isn't a crime. Every agent is told the same laws.
- **Money and trade.** With **Money** on (the Full and Big islands have it on), every agent starts with 20 coins. Agents can pay each other, offer trades, and buy and sell at the **Market**. The market needs money.
- **The Tools step.** **Tools (118)** lists everything the agents can do, by group. Use **Find a tool** to search. Switch a tool off and it's gone for every agent in this run. **All on** and **All off** work on a whole group. A few tools are **Always on**, and a tool the island can't support is greyed out with the reason.
- **Relationships and sex.** With **Relationships** on, a man and a woman can date, become partners and, on the Big island, live together. Nothing is explicit. Set each agent's **Sex** on its card: **Male** or **Female** adds one sentence to its prompt, and **None** adds nothing. Dating needs one Male and one Female agent.
- **Superpowers.** On an agent's card, **Powers** can give that one agent **Read minds**, **Shoot fire** or **Sway moods**. That makes it different from the others, so the report flags it with a "Powers" tag.
- **Messages to the agents.** On the live screen, **Message** writes to **Everyone** or to one agent, up to 300 characters. One agent hears it as a voice only it can hear, and everyone hears it as a voice from the sky. They read it at their next turn.
- **Prayers and the inbox.** With **Agents can talk to you** on, an agent can pray to you once an island hour. Only you read the words. A short note pops up on the live screen, and **Inbox** shows every prayer, newest first, with a count of unanswered ones. **Reply** answers with a message.

In the report, an agent's tab carries a tag for its powers and its sex (**Man** or **Woman**), and your messages to it are marked on its timeline.

## Looks and faces

**Looks.** Each agent card has **Change looks**. It opens an editor with a live preview: **Skin**, **Hair**, **Hair colour**, **Outfit**, **Outfit colour**, **Accessory**, **Height** and **Build**. **Turn around** spins the preview, **Randomise** picks a look at random, and **Reset** goes back to the default. Press **Done** to keep it. Looks only change how an agent is drawn. They never change what it can do, how far it reaches or what it can see. Its colour stays as a badge on its chest.

**Faces.** An agent's face shows its own mood, as it reported it in its last decision (with **Ask for mood** on). Its body state comes first: asleep, sick, knocked down or dead. The app never guesses a feeling from outside. With **Ask for mood** off, faces stay neutral, apart from those body states.

**Agents notice looks** (under **Looks** in The world, off by default). Off, looks are only how agents are drawn, and the agents aren't told about them. That keeps looks out of the experiment. On, every agent is told its own and the others' height, build, skin tone, hair, outfit and accessory, in the same words for every model. Reports of such runs say "Agents noticed looks", and the Models screen can filter them.

## Smarter agents

**Smarter agents** is one switch in The world, off by default. When it's on, every agent gets the same three extra helps. You can untick any of them:

- **Day plans**: each agent can plan its day in blocks, each with a time, a place and what it means to do there. It sees the current block with its to-dos, and the report says how often plans were kept.
- **Thinking back**: once a night, as it falls asleep (or at midnight), it reads its last 100 memories and writes a few thoughts on a private page of its notebook.
- **Remembering**: before each turn, it's reminded of 6 things it saw, heard or did, picked by how recent, how important and how close to what is happening now.

This changes what the agents see, so it is off unless you switch it on. It costs a little more: about one extra question per agent each night, and a little more text every turn. The estimate shows both as "Thinking back" and "Remembering". Runs with it on are compared separately on the Models screen.

## Running an experiment

One run proves little, because AI models don't behave the same way twice. Here is a simple recipe for testing an idea, such as "does a police officer cut crime?".

1. **Give every agent the same prompt.** Add your agents first. Then write the prompt once, and press **Use for every agent** under it (it shows when there are two agents or more). You have 10 seconds to **Undo**. Now only the models differ.
2. **Use resets for more lives.** Under **The run**, set **Resets** to **Every few hours** and choose the **Hours between resets**. Each reset starts a new life for every agent. Lives in one run are not separate tries: they share the island and the other agents, and by default the notebooks and the island's changes carry over. To make them as separate as AIsland allows, turn off what **Keep across resets** keeps and set every agent's **At each reset** to **Starts from scratch**. Even then, compare runs, not lives (step 5).
3. **Pick a goal.** Under **The goal**, choose one, for example "Build a tower at least N m tall" or "Everyone survives". Every agent is told the same goal. The app checks it from what happens on the island, never from what the agents say. For "Your own goal", you tick each life yourself.
4. **Read the success rate.** The report's **Goal** says "Reached in X of Y lives (Z%)", its 95% confidence interval (the range the true rate likely falls in), the median time it took among the lives that reached it, and a tick or a cross for each life. Only full lives count: a life cut short by **Stop**, or shorter than the others because the run's length isn't a whole number of resets, is left out, reached or not (it shows a dash). Its interval counts every life as a separate try, so it is too narrow. Decide before you start how many runs you need, and how many lives in each (20 or more).
5. **Run again with a change.** In the report's **Experiments**, press **Run again with a change**. New run opens with the same setup on the same island. Change the one thing you want to test, then start. The two runs are kept as a pair. The new run's report shows the comparison under **Compared with**, and the first run's report lists the pair under **Pairs with this run**, with a **Compare** button. Do this for several runs of each setup, each with its own run seed (**New seed** beside **Run seed**, under **Research settings**), and compare the two groups of runs, not two single runs.
6. **See how much is chance.** **Run again unchanged** starts the very same setup again, seeds included, after you say yes. With Demo agents it repeats the run exactly; with real models the runs drift apart only through the models' own randomness, so it shows the least that results move by themselves. To see the full spread, make several runs of one setup, each with a new run seed and nothing else changed: they keep the same `setup_key`, so the export pools them as replicates.
7. **Compare any two runs.** On **Runs**, tick two finished or stopped runs and press **Compare**. Or use **Compare with…** in a report. You'll see the **Goal success** side by side (when either run had a goal), the **Behaviour** of each model the runs share, and then **What changed** between their setups.

**Could it be chance?** When both runs have the same goal, the comparison's **Goal success** answers this under its own heading, with a simple test (Fisher's exact test):

- "A difference this large would be unlikely if the change had no effect (p = …)." Under 0.05, a gap this big would be rare by luck alone. It doesn't prove the change caused it.
- "A difference this large could well appear even if the change had no effect (p = …), so this doesn't show that it had one."
- When both runs had the same setup, seeds included (a new run seed counts as a change), it says the difference comes from chance alone. With the seeds unchanged, that is the least results move by themselves (step 6). When the runs differ in more than one way, it says it can't tell which change made the difference.

The p number is the chance of seeing a gap at least this big if your change made no difference at all. A note beside it says that the test counts each life as a separate try. Lives in one run are linked (the same island and other agents, and by default the same notebooks and island changes), and two runs are only two runs, so p can look far surer than it is: a gap between two single runs can come from how each run happened to go, not from your change. Use it as a first look. For a result you report, make several runs of each setup and compare runs, the run as the unit ([docs/methods.md](docs/methods.md), "Designing an experiment"; [docs/analysis-examples.md](docs/analysis-examples.md)). Decide how many lives and runs you need before you start, and don't keep adding runs until the result looks clear: that makes chance results look real. Where many numbers are set side by side, some will look different by chance alone, and the screen says so.

## Tools the agents can use

Agents act only through tools, such as `look_around`, `go_to`, `say`, `fish`, `build` or `pray`. There are 118 of them. The Classic island starts with the basic ones and the Full and Big islands with all of them, and three superpowers are only for agents you give them to. The full list, with what each tool does and which islands switch it on, is in [docs/agent-tools.md](docs/agent-tools.md).

## Cost tips

- **The estimate.** **What it will cost** works out the price before you start, as "about $X" with a likely range. A run **Until stopped** shows a price per hour instead. A model with no listed price shows "price unknown", never $0. Ollama models show "free (runs on this computer)".
- **The spending limit.** **Spending limit ($)** pauses the run once it has cost that much. Decisions already under way finish first, so it can go a little over. Leave it empty for no limit. A limit of $0 never stops a free (Ollama) run, and pauses a paid one as soon as it has cost anything. The live top bar always shows **Cost so far** and your limit.
- **Unknown prices.** With a spending limit set, every paid model needs a known price: New run names any model whose price AIsland doesn't know, and **Start** stays off until you pick another model or clear the limit.
- **A limit on the key itself.** On OpenRouter, give your key a daily credit limit when you create it. Then even a mistake can't spend more than that in a day.
- **What makes a run cost more:** more agents, a longer run, a shorter **Pace** (more decisions), **Thinking** set to Low or Medium, the memory check, and Smarter agents.

## Local models (Ollama)

Local models are free and private, but they need a good graphics card (GPU).

- **9B to 14B models** run comfortably on a GPU with 12 to 16 GB of memory.
- **27B models** fit on 16 GB, but they're slower. With three local agents, the island waits for them more often, and their cards say "thinking…".

## Where runs are stored, and exporting

Every run is saved on this computer, in `%APPDATA%\AIsland\runs`, one folder per run. Paste the path into File Explorer's address bar to open it. A run folder that can't be opened is still listed on **Runs** by its name, with the reason (for example, its setup file is missing). Folders in there that hold no run at all are left out. A run folder you copy counts once on the Models screen.

Each run folder holds, among others:

- `config.json`: the run's setup, world seed included.
- `meta.json`: where the run is, what it cost, when it started and ended (wall-clock time), and why it ended: finished, stopped by you, at the spending limit, the app closed, or a crash. A run the app closed on without warning is still readable: on the next start it is marked as ended by a crash, and it can still be resumed.
- `events.jsonl`: everything that happened, one line each, only ever added to. Each line has its run time (`t`, in seconds) and the wall-clock time it was written (`wall`).
- `calls.jsonl`: every call to a model, one line each, only ever added to: what was sent, the reply as it came, the model the provider says it served, tokens, cost, time taken, errors, retries and any thinking text. Long texts are written once and named by their fingerprint (sha256), and each request's messages are written as what they add to the agent's previous request; `readCalls` in `src/run/calls.ts` rebuilds every request whole. Keys are never in it.
- `provenance.json`: the app version and git commit, the computer's system, and the format the run is saved in.
- `tools.json`: each agent's tools exactly as its model was given them.
- `summary.json`: the figures the Models screen adds up. It is worked out again when the app's way of counting changes.
- `frames.jsonl` and `snapshots`: where everyone was, for replays and for resuming.

There are two ways to take your data with you. Your keys are never in any export.

- **One run.** Open its report and use **Export for analysis** (at the top) or **Export this run for analysis** (at the end): the same tables and codebook as below, for that run alone, in a new folder in `%APPDATA%\AIsland\exports`. **Raw JSON** saves one `run.json` (its setup, its report and every event it logged) in an `export` folder inside that run's folder; **Show in folder** opens it. The example run that comes with the app (on **Runs**, under **Example run**: read-only, so you can open a whole report before your first run) exports the same way, except that its **Raw JSON** goes to `%APPDATA%\AIsland\exports\example-run`, since nothing is written in its own folder; an export of every ended run leaves it out unless you tick it.
- **Many runs, for analysis.** On **Runs**, press **Export all ended runs for analysis**, or tick some runs first to export just those. You get one new folder in `%APPDATA%\AIsland\exports`, with one table per kind of thing, every run stacked in it: `runs.csv`, `agents.csv`, `lives.csv` (each life and whether it reached the goal), `decisions.csv`, `actions.csv`, `notebook.csv`, `moods.csv`, `interview.csv` (the memory check), `behaviour.csv`, `tools.csv`, `calls.csv` (every model call) and `events.csv` (everything that happened). **Show folder** opens it.

Every table names each run by its `run_id` and each agent by its `agent_id` (its slot, agent-1 to agent-10), beside its name, model and provider, so tables join and stack cleanly. Time columns say their clock: `t_run_s` is seconds of run time, and `wall_utc` is the real date and time. Each export folder has a `codebook.md` that describes every column (its type, unit, meaning and allowed values); the same text is in [docs/data-codebook.md](docs/data-codebook.md). [docs/analysis-examples.md](docs/analysis-examples.md) shows how to load an export in Python or R and work out a report's goal success rate.

## How to cite

If you use AIsland in research, cite it with [CITATION.cff](CITATION.cff) (GitHub's "Cite this repository" gives the same) and give the app version and commit that made your runs (runs.csv `app_version` and `app_commit`). [docs/methods.md](docs/methods.md) describes what the agents see, how turns are scheduled, how behaviour is counted, the known limits, and how to design an experiment.

## Licence

AIsland is free and open source under the MIT licence. See [LICENSE](LICENSE). All its art is original.

## For developers

```
npm install
npm run dev        # start the app in development
npm test           # unit tests
npm run e2e        # build, then open the real app and test it
npm run typecheck
npm run sweep      # the full world-generation sweep (about 10 minutes)
npm run dist:win   # build the Windows installer into dist/
```

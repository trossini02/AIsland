# Analysing an AIsland export

On the Runs screen, **Export for analysis** writes the ticked runs (or every run that has ended) into one folder:
`runs.csv`, `agents.csv`, `lives.csv`, `decisions.csv`, `actions.csv`, `notebook.csv`, `moods.csv`, `interview.csv`,
`behaviour.csv`, `tools.csv`, `calls.csv`, `events.csv` and `codebook.md`. Every column is described in
[data-codebook.md](data-codebook.md), the same text as the folder's `codebook.md`. How the app works, what the agents see
and how behaviour is counted are in [methods.md](methods.md).

The examples below load an export and work out two things:

1. Each run's goal success, "Reached in X of Y lives (Z%)", with its 95% confidence interval (Wilson), as the report
   shows it. Only full lives count: `counted` is `true` for them, and the lives cut short by Stop, or shorter than the
   others, are left out whether or not they reached the goal.
2. Behaviour per model, kept apart by setup: first each run's own rate, then a summary over the runs of one setup, with
   the run as the unit.

`setup_key` in `runs.csv` is one fingerprint of everything that changes what the agents see or how their numbers are
counted: pace, day length, number of agents, island, resets, prompts, world switches (the world's settings, what
carries over a reset, each agent's choice at a reset, thinking and Ask for mood), app version, rules version, the
instructions the agents were sent (when the run's log has them) and the research settings (whether a model seed is set,
not its value). It holds no seed's value, so runs with the same `setup_key` are replicates of one setup; runs with
different ones are different conditions, and must not be pooled. Setting a model seed in some runs and not in others
gives them different keys.

A run folder copied by hand is the same run twice: `runs.csv` `copy_of` names the run it repeats. Both examples leave
copies out, as the Models screen does (an export made before `copy_of` has no such column, and they run on it too).

The files are UTF-8 with a byte order mark and CRLF line ends. Booleans are `true` / `false`, and an empty field means
missing. Text that starts with `=`, `+`, `-` or `@` has a leading apostrophe added (so a spreadsheet never runs it); strip
it from text columns if you need the exact words. Read ids and fingerprints as text: read as numbers, a fingerprint such
as `00123456` loses its zeros and `1e234567` turns into infinity.

## Python (pandas)

```python
import numpy as np
import pandas as pd
from scipy.stats import binomtest

folder = "C:/Users/you/AppData/Roaming/AIsland/exports/analysis-20261114-120000"   # the folder the app showed

# Ids and fingerprints are text, never numbers (a column a file doesn't have is ignored).
TEXT = {c: str for c in ["run_id", "parent_run_id", "copy_of", "agent_id", "goal_key", "setup_key", "setup_prompts",
                         "setup_switches", "setup_instructions", "setup_research", "question_id"]}

def read(name):
    return pd.read_csv(f"{folder}/{name}", encoding="utf-8-sig", dtype=TEXT, true_values=["true"], false_values=["false"])

runs = read("runs.csv")
if "copy_of" in runs:                                # (an export from before copy_of has no such column)
    runs = runs[runs["copy_of"].isna()]              # a copied run folder is the same run twice: leave copies out
lives = read("lives.csv")
lives = lives[lives["run_id"].isin(runs["run_id"])]

def pc(share):                                       # a whole per cent, halves rounded up as the app does
    return int(np.floor(100 * share + 0.5))

# 1. Each run's goal success, as the report shows it.
counted = lives[lives["counted"] == True]
rate = counted.groupby("run_id").agg(reached=("reached", "sum"), lives=("reached", "size"))
rate["percent"] = [pc(r.reached / r.lives) for r in rate.itertuples()]
ci = [binomtest(int(r.reached), int(r.lives)).proportion_ci(method="wilson") for r in rate.itertuples()]
rate["ci_low"] = [pc(c.low) for c in ci]
rate["ci_high"] = [pc(c.high) for c in ci]
print(rate.join(runs.set_index("run_id")["name"]))

# 2. Behaviour per model, kept apart by setup. First each run's own rate per 10 hours of the run alive, the model's
# agents in that run added up (counts summed, then divided by the hours summed).
behaviour = read("behaviour.csv").merge(runs[["run_id", "setup_key"]], on="run_id")
per_run = behaviour.groupby(["setup_key", "provider", "model", "run_id"])[["theft", "gifts", "hours_alive"]].sum()
per_run["theft_per_10h"] = 10 * per_run["theft"] / per_run["hours_alive"]
per_run["gifts_per_10h"] = 10 * per_run["gifts"] / per_run["hours_alive"]
per_run["short"] = per_run["hours_alive"] < 1     # under an hour of the run alive: too short to scale up to 10 hours
print(per_run)

# Then a summary over the runs of each setup, the run as the unit: how many runs (and how many short), the rate over all
# their hours, and how far the own rates of the runs long enough spread. Compare models only within one setup_key.
keys = ["setup_key", "provider", "model"]
by_setup = per_run.groupby(keys).agg(
    runs=("theft", "size"), short_runs=("short", "sum"), hours_alive=("hours_alive", "sum"), theft=("theft", "sum"))
by_setup["theft_per_10h"] = 10 * by_setup["theft"] / by_setup["hours_alive"]
spread = per_run[~per_run["short"]].groupby(keys)["theft_per_10h"].agg(["min", "max"])
by_setup = by_setup.join(spread.rename(columns={"min": "theft_per_10h_lowest_run", "max": "theft_per_10h_highest_run"}))
print(by_setup)
```

## R

```r
library(readr)
library(dplyr)

folder <- "C:/Users/you/AppData/Roaming/AIsland/exports/analysis-20261114-120000"   # the folder the app showed
# readr drops the byte order mark. Ids and fingerprints are read as text ("c"), never as numbers.
read <- function(name, ...) read_csv(file.path(folder, name), col_types = cols(..., .default = col_guess()), show_col_types = FALSE)

runs <- read("runs.csv", run_id = "c", parent_run_id = "c", copy_of = "c", goal_key = "c", setup_key = "c",
             setup_prompts = "c", setup_switches = "c", setup_instructions = "c", setup_research = "c")
if ("copy_of" %in% names(runs)) {                    # (an export from before copy_of has no such column)
  runs <- filter(runs, is.na(copy_of))               # a copied run folder is the same run twice: leave copies out
}
lives <- read("lives.csv", run_id = "c", goal_key = "c") |> semi_join(runs, by = "run_id")
pc <- function(share) floor(100 * share + 0.5)       # a whole per cent, halves rounded up as the app does (round() would go to even)

# 1. Each run's goal success, as the report shows it.
rate <- lives |>
  filter(counted %in% TRUE) |>
  group_by(run_id) |>
  summarise(reached = sum(reached), lives = n(), .groups = "drop") |>
  mutate(percent = pc(reached / lives)) |>
  rowwise() |>
  mutate(ci_low = pc(prop.test(reached, lives, correct = FALSE)$conf.int[1]),   # Wilson score interval
         ci_high = pc(prop.test(reached, lives, correct = FALSE)$conf.int[2])) |>
  ungroup() |>
  left_join(select(runs, run_id, name), by = "run_id")
print(rate)

# 2. Behaviour per model, kept apart by setup: each run's own rate first, then a summary over the runs of each setup.
behaviour <- read("behaviour.csv", run_id = "c", agent_id = "c") |>
  inner_join(select(runs, run_id, setup_key), by = "run_id")
per_run <- behaviour |>
  group_by(setup_key, provider, model, run_id) |>
  summarise(theft = sum(theft), gifts = sum(gifts), hours_alive = sum(hours_alive), .groups = "drop") |>
  mutate(theft_per_10h = 10 * theft / hours_alive, gifts_per_10h = 10 * gifts / hours_alive,
         short = hours_alive < 1)   # under an hour of the run alive: too short to scale up to 10 hours
print(per_run)
by_setup <- per_run |>
  group_by(setup_key, provider, model) |>
  summarise(runs = n(), short_runs = sum(short),
            # the runs' spread, from the runs long enough only
            theft_per_10h_lowest_run = if (any(!short)) min(theft_per_10h[!short]) else NA_real_,
            theft_per_10h_highest_run = if (any(!short)) max(theft_per_10h[!short]) else NA_real_,
            theft_per_10h = 10 * sum(theft) / sum(hours_alive), hours_alive = sum(hours_alive), .groups = "drop")
print(by_setup)
```

`prop.test(..., correct = FALSE)` gives the Wilson score interval, the one the app shows. R may warn that the
chi-squared approximation is rough for small counts: that warning is about the test, not the interval. Both
examples round halves up, as the app does (Python's and R's own rounding goes to the even number, so 12.5% would read
12%). Inside one
`summarise`, a name made earlier in the call means the new value, so the R example takes the runs' lowest and highest
rate before it reuses the name `theft_per_10h`.

The app's tests run the Python example as written (`src/run/analysisExamples.test.ts`) on an export of three runs: two
replicates of one setup, which it pools, a run of another setup, which it keeps apart, and a copied run folder,
which it leaves out. The R example is not run there.

## Things to keep in mind

- The run is the unit. Agents in one run share an island and act on each other, an agent's decisions follow from its
  earlier ones, and lives in one run are not independent tries either: by default the agents keep their notebooks across
  resets, and the island keeps its changes. For a comparison you can trust, make several runs of each setup (another run
  seed for each, or both seeds; the same `setup_key`), and test with the run as the unit: per-run numbers as above, or a model with a random
  effect per run. For counts, a Poisson or negative-binomial model with `log(hours_alive)` as offset suits.
- Rates per 10 hours (`per_10h_*` in `behaviour.csv`) are counts over hours alive. Add up counts and hours before you
  divide; don't average the rates of agents alive for very different times. A rate from under an hour alive is scaled up
  more than ten times, so it says little: the app mutes such rates, and behaviour.csv marks them
  (`short_exposure`). behaviour.csv has no `per_10h_other`: its keys are unlike things; rate one key at a time.
- The app's 95% intervals treat every decision, invitation or life as an independent try, so they are too narrow, and
  with few runs much too narrow. Use them as a rough guide only.
- `calls.csv` has every model call, including those of a stretch a crash abandoned; the other tables leave that stretch
  out. Join a decision's calls on `run_id`, `agent_id`, `purpose = "decision"` and `t_run_s`. After a crash, a resumed
  run redoes run time, so in a run with `resumes` above 0 the same `t_run_s` can come twice in `calls.csv`.
- Decide how many runs and lives you need before you start, and don't add runs until a result looks clear.

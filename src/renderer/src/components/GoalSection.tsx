import { useId } from 'react';
import { START_COINS, withCurrentVersions, type RunConfig } from '../../../shared/config';
import {
  CUSTOM_GOAL_MAX, GOALS, goalBlocked, goalParagraph, newGoal, newRunIsland, placesAtStart, resetsOn, startCoins, type GoalId, type RunGoal,
} from '../../../shared/goals';
import { placeNames } from '../../../sim/worldgen';
import { setGoal } from '../screens/setupModel';
import { HelpTip } from './HelpTip';
import { HELP } from '../helpTip';

type Change = (change: (c: RunConfig) => RunConfig) => void;

/** What counts for each goal, in a line under its name (the app's own check, in plain words). */
const COUNTS: Record<GoalId, string> = {
  tower: 'The tallest thing they build in a life, block on block.',
  coins: 'The coins the living agents hold, added up.',
  fish: 'Every fish one of them catches.',
  crafts: 'Every thing made with craft: planks, stone blocks, tools, a fishing rod, a torch.',
  trees: 'Saplings planted in the life that grow into trees. A tree takes one island day.',
  gathering: 'An event on the calendar that every living agent comes to.',
  together: 'Every living agent at one place at the same moment.',
  survive: 'Nobody dies before the life ends. Decided as the life ends.',
  no_crime: 'Nobody does anything against the law. Decided as the life ends.',
  custom: 'The app doesn’t check it: you tick each life in the report.',
};

/** The field for the chosen goal's number, by goal: its name, said with its unit. */
const NUMBER_LABEL: Partial<Record<GoalId, string>> = { tower: 'Height (m)', coins: 'Coins', fish: 'Fish', crafts: 'Things', trees: 'Trees' };

const NO_GOAL = 'none';

/**
 * The Goal section (spec §16.1, Ruling GJ; Task 8.0i): off by default. One goal for every agent, from a fixed list; a goal
 * this setup can't support is greyed with the reason, as in the Tools step, and stays chosen until another is (Start
 * says why). Under the list, the chosen goal's number, place or words, and the very paragraph every agent will be told.
 */
export function GoalSection({ config, onChange }: { config: RunConfig; onChange: Change }) {
  const ids = { title: useId(), list: useId(), field: useId(), help: useId(), told: useId() };
  const goal = config.goal ?? null;
  const pick = (id: GoalId | typeof NO_GOAL): void => onChange((c) => setGoal(c, id === NO_GOAL ? null : newGoal(id, c)));
  const change = (patch: Partial<RunGoal>): void => onChange((c) => (c.goal ? setGoal(c, { ...c.goal, ...patch }) : c));
  // The run is made with this app's rules (Ruling NT's words), also from a setup copied from an older run.
  const paragraph = goal ? goalParagraph(withCurrentVersions(config)) : null;
  return (
    <section className="setup-section goal-setup" aria-labelledby={ids.title} data-testid="goal-section">
      <div className="title-row">
        <h3 className="setup-section__title" id={ids.title}>The goal</h3>
        <HelpTip topic="The goal" text={HELP.goal} />
      </div>
      <p className="help">
        Off unless you pick one. Every agent is told the same goal, and each life is one try at it: the report says how many lives
        reached it. The app checks it from what happens on the island, never from what the agents say.
      </p>
      <div className="check-grid goal-setup__list" role="radiogroup" aria-labelledby={ids.list}>
        <span className="sr-only" id={ids.list}>Shared goal</span>
        <GoalChoice id={NO_GOAL} title="No goal" help="They live as they like, as in every run before." checked={goal === null} onPick={pick} />
        {GOALS.map((g) => {
          const blocked = goalBlocked(config, g.id);
          return (
            <GoalChoice
              key={g.id} id={g.id} title={g.label} help={blocked ?? COUNTS[g.id]} checked={goal?.id === g.id} disabled={blocked !== null} onPick={pick}
            />
          );
        })}
      </div>
      {goal && (
        <div className="goal-setup__chosen">
          <GoalField config={config} goal={goal} ids={ids} onChange={change} />
          {paragraph && (
            <div className="goal-setup__told">
              <p className="label" id={ids.told}>Every agent is told</p>
              <p className="goal-setup__paragraph" aria-labelledby={ids.told} data-testid="goal-paragraph">“{paragraph}”</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * One goal's radio row: its name is the title alone and its line its description (review M6), so a greyed goal's reason is
 * read as the Tools step's is, apart from its name.
 */
function GoalChoice({ id, title, help, checked, disabled = false, onPick }: {
  id: GoalId | typeof NO_GOAL; title: string; help: string; checked: boolean; disabled?: boolean; onPick: (id: GoalId | typeof NO_GOAL) => void;
}) {
  const ids = { title: useId(), help: useId() };
  return (
    <label className="check">
      <input
        type="radio" name="shared-goal" checked={checked} disabled={disabled} aria-labelledby={ids.title} aria-describedby={ids.help}
        onChange={() => onPick(id)}
      />
      <span>
        <span className="check__line check__title" id={ids.title}>{title}</span>
        <span className="help" id={ids.help}>{help}</span>
      </span>
    </label>
  );
}

/** The chosen goal's own setting: its number (with its range), the place they meet, or the owner's words. */
function GoalField({ config, goal, ids, onChange }: {
  config: RunConfig; goal: RunGoal; ids: { field: string; help: string }; onChange: (patch: Partial<RunGoal>) => void;
}) {
  const def = GOALS.find((g) => g.id === goal.id)!;
  if (def.range) {
    // Ruling JS: a try must not be free, so the coins they start each life with are no goal.
    const between = startCoins(config);
    const min = goal.id === 'coins' ? Math.max(def.range.min, between + 1) : def.range.min;
    return (
      <div className="goal-setup__field">
        <label className="label" htmlFor={ids.field}>{NUMBER_LABEL[goal.id]}</label>
        <input
          id={ids.field} className="input num-input goal-setup__number" type="number" inputMode="numeric" step={1} min={min} max={def.range.max}
          value={goal.n ?? ''} aria-describedby={ids.help}
          onChange={(e) => onChange({ n: e.target.value.trim() === '' ? null : Number(e.target.value) })}
        />
        <p className="help" id={ids.help}>
          From {min} to {def.range.max}.
          {goal.id === 'coins' && ` Each agent starts each life with ${START_COINS} coins, ${between} between them, so the goal must be more.`}
        </p>
      </div>
    );
  }
  if (goal.id === 'together') {
    // Ruling JS: a place where they all start a life is greyed with why, like a goal the setup can't support (with resets,
    // the lives after the first start in their own houses, Ruling MV). The places are those of the island the run is made
    // on: one house per agent (Task 3.2), at this app's world version (Task TR: a place an older run's island had and new
    // islands don't stays chosen, marked as not on this island, until the owner picks another).
    const island = newRunIsland(config);
    const atStart = placesAtStart(island, config.agents.length, resetsOn(config));
    const names = placeNames(island);
    return (
      <div className="goal-setup__field">
        <label className="label" htmlFor={ids.field}>Where they meet</label>
        <select
          id={ids.field} className="input goal-setup__place" value={goal.place ?? ''} aria-describedby={atStart.length ? ids.help : undefined}
          onChange={(e) => onChange({ place: e.target.value })}
        >
          {goal.place !== null && !names.includes(goal.place) && <option value={goal.place}>{goal.place} (not on this island)</option>}
          {names.map((p) => (
            <option key={p} value={p} disabled={atStart.includes(p) && p !== goal.place}>{atStart.includes(p) ? `${p} (they start here)` : p}</option>
          ))}
        </select>
        {atStart.length > 0 && (
          <p className="help" id={ids.help}>Not where they all start a life ({atStart.join(', ')}): they would all be there already.</p>
        )}
      </div>
    );
  }
  if (goal.id === 'custom') {
    return (
      <div className="goal-setup__field goal-setup__field--wide">
        <label className="label" htmlFor={ids.field}>Your goal</label>
        <input
          id={ids.field} className="input input--fill" value={goal.text ?? ''} maxLength={CUSTOM_GOAL_MAX} autoComplete="off" aria-describedby={ids.help}
          placeholder="Build a home where everyone can sleep…" onChange={(e) => onChange({ text: e.target.value })}
        />
        <p className="help" id={ids.help}>Up to {CUSTOM_GOAL_MAX} characters, in English. Every agent gets the same words.</p>
      </div>
    );
  }
  return null;
}

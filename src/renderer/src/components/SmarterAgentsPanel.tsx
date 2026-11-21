import { useId } from 'react';
import type { RunConfig, SmarterPart } from '../../../shared/config';
import { setSmarter } from '../screens/setupModel';
import { TipLegend } from './HelpTip';
import { HELP } from '../helpTip';

type Change = (change: (c: RunConfig) => RunConfig) => void;

/**
 * The parts (Ruling FG), each its first words in bold and one short paragraph of what it does, in plain words. Thinking
 * back is gone (Stage 2 Task 2.6): every agent now looks back on its day as it falls asleep, whatever this switch says.
 */
const PARTS: { part: SmarterPart; lead: string; rest: string; help: string }[] = [
  {
    part: 'dayPlans', lead: 'Day plans:', rest: 'each agent can plan its day',
    help: 'It plans its day in blocks: a time, a place and what it means to do there. While a block is on, it sees it with its to-dos. The report says how often plans were kept.',
  },
  {
    part: 'remember', lead: 'Remembering:', rest: 'it is reminded of what mattered',
    help: 'Before each turn it is reminded of 6 things it saw, heard or did before, picked by how recent, how important and how close to what is happening now.',
  },
];

/**
 * "Smarter agents" (spec §15.3, Task 8.0h, Ruling FG): one switch, on by default since Task 4.7 (Ruling LI P9), with a
 * plain-words panel beside it. The panel says what each part does (each can be ticked while the switch is on; all are
 * ticked to start), what it costs, and that such runs are compared apart. It reads the same whether the switch is on or
 * off, so the owner can decide whether to turn it off.
 */
export function SmarterAgentsPanel({ config, onChange }: { config: RunConfig; onChange: Change }) {
  const ids = { title: useId(), parts: useId(), cost: useId() };
  const s = config.world.smarter;
  return (
    <fieldset className="world-group smarter" data-testid="smarter-panel" data-field="smarter" aria-labelledby={ids.title}>
      <TipLegend id={ids.title} topic="Smarter agents" text={HELP.smarter}>Smarter agents</TipLegend>
      <label className="check">
        <input type="checkbox" checked={s.on} aria-describedby={ids.cost} onChange={(e) => onChange((c) => setSmarter(c, { on: e.target.checked }))} />
        <span>
          <span className="check__line"><strong className="check__title">Smarter agents:</strong> the same two extra helps for every agent</span>
          <span className="help">On by default. Switch it off to see how the agents do without these helps.</span>
        </span>
      </label>
      <div className="smarter__parts" role="group" aria-labelledby={ids.parts}>
        <span className="sr-only" id={ids.parts}>Parts of Smarter agents</span>
        {PARTS.map((p) => (
          <label key={p.part} className="check">
            <input
              // Off, the switch's parts show unticked (audit P2-28): they come back ticked as set once it is on.
              type="checkbox" checked={s.on && s[p.part]} disabled={!s.on}
              onChange={(e) => onChange((c) => setSmarter(c, { [p.part]: e.target.checked }))}
            />
            <span>
              <span className="check__line"><strong className="check__title">{p.lead}</strong> {p.rest}</span>
              <span className="help">{p.help}</span>
            </span>
          </label>
        ))}
        {/* Outside every label, so no control is named by it ("Model" must find the model picker alone). */}
        <p className="help smarter__cost" id={ids.cost}>
          What it costs: a little more text every turn. The estimate shows it.
          Runs with this on are compared separately on the Models screen.
        </p>
      </div>
    </fieldset>
  );
}

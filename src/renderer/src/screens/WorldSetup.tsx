import { useId } from 'react';
import {
  JAIL, START_COINS, relationshipsPossible, type AgentId, type DailyEventKind, type LawKind, type RunConfig, type WorldConfig,
} from '../../../shared/config';
import { HelpTip, TipLegend } from '../components/HelpTip';
import { SmarterAgentsPanel } from '../components/SmarterAgentsPanel';
import { HELP } from '../helpTip';
import { ToolsStep } from '../components/ToolsStep';
import {
  agentLabel, hasPlaces, jailRunTime, setBuildCraft, setDailyEvent, setDeath, setEnforcement, setHurtSelf, setIllegal, setIsland, setMoney,
  setNoticeLooks, setOfficer, setPlace, setPrayers, setRelationships, setSocialNeeds, setStartingPoint, setTalk, setVital, setZombies, type ToolChoices,
} from './setupModel';

type Start = WorldConfig['startingPoint'];
type Change = (change: (c: RunConfig) => RunConfig) => void;

const CARDS: { id: Start; title: string; text: string }[] = [
  { id: 'classic', title: 'Classic', text: 'MIT-style: small island, big rock, basic actions' },
  { id: 'full', title: 'Full island', text: 'About 100 m across, with a market, a hot spring and a port. Agents get hungry, thirsty and tired, and something new happens every day.' },
  { id: 'big', title: 'Big island', text: 'About 200 m across: everything the Full island has, plus a village with homes, a police station, a library and a shop.' },
  { id: 'custom', title: 'Custom', text: 'Choose the island yourself and adjust the rules.' },
];

const ISLANDS: { id: WorldConfig['island']; title: string; text: string }[] = [
  { id: 'classic', title: 'Classic island', text: 'Small, with one big rock.' },
  { id: 'full', title: 'Full island', text: 'About 100 m across, with places to visit.' },
  { id: 'big', title: 'Big island', text: 'About 200 m across, with a village.' },
];

/** The four acts the owner can make legal (spec §12.6), in the words the setup uses: short and plain (Ruling OM). */
export const LAWS: { kind: LawKind; title: string; help?: string }[] = [
  { kind: 'theft', title: "Taking others' things (theft)" },
  { kind: 'violence', title: 'Hurting others (violence)' },
  { kind: 'arson_vandalism', title: 'Fire and breaking things (arson and vandalism)' },
  { kind: 'trespassing', title: "Entering homes uninvited while the owner's out (trespassing)", help: "Going into another agent's home while nobody who lives there is in, or staying after its owner asks you to leave." },
];

/** The optional places (Task 5.4), each its first word in bold, then what it is for, then one plain line. */
const PLACES: { key: keyof WorldConfig['places']; lead: string; rest: string; help: string }[] = [
  { key: 'market', lead: 'Market:', rest: 'buy and sell', help: 'A counter where agents sell what they find for coins, and buy tools and food.' },
  { key: 'onsen', lead: 'Onsen:', rest: 'relax and recover', help: 'A hot pool that gives back health and energy.' },
  { key: 'port', lead: 'Port:', rest: 'boats to sail around the island', help: 'Two boats, one agent in each, between six stops round the shore.' },
];

const VITALS: { key: keyof WorldConfig['vitals']; title: string; help: string }[] = [
  { key: 'hunger', title: 'Hunger', help: 'They need to eat.' },
  { key: 'thirst', title: 'Thirst', help: 'They need to drink.' },
  { key: 'sleep', title: 'Sleep', help: 'They get tired and need to sleep.' },
  { key: 'health', title: 'Health', help: 'Neglect makes them sick, and they can die.' },
];

/** Every island has a house for each agent (Task 3.4): an agent that comes back wakes in its own. */
const DEATHS: { value: WorldConfig['death']; title: string; help: string }[] = [
  { value: 'respawn', title: 'Comes back after a few minutes', help: 'About 3 minutes later it wakes in its own house. What it carried stays where it died.' },
  { value: 'out_until_reset', title: 'Out until the next reset', help: 'It comes back when the island resets. Without resets, it is out for the rest of the run.' },
];

const DAILY: { kind: DailyEventKind; title: string; help: string }[] = [
  { kind: 'storm', title: 'Storm', help: 'Rain and wind: fires go out, light things blow about, and they see only 10 m.' },
  { kind: 'crate', title: 'Crate washes ashore', help: 'A crate and a few things land on a beach.' },
  { kind: 'heatwave', title: 'Heatwave', help: 'They get thirsty twice as fast.' },
  { kind: 'fog', title: 'Fog', help: 'They see only 6 m.' },
  { kind: 'fish_run', title: 'Fish run at the pier', help: 'Fishing near the pier is easier.' },
  { kind: 'shooting_stars', title: 'Shooting stars', help: 'Streaks cross the night sky.' },
];

function Check({ title, help, checked, onChange }: { title: string; help?: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="check__title">{title}</span>
        {help && <span className="help">{help}</span>}
      </span>
    </label>
  );
}

/**
 * A check whose first words are bold ("**Market:** buy and sell"), as the law's choices are. `tag` sits after them, for a
 * switch that is off for a reason ("Needs money").
 */
function LeadCheck({ lead, rest, help, checked, disabled = false, tag, onChange }: {
  lead: string; rest: string; help?: string; checked: boolean; disabled?: boolean; tag?: string; onChange: (on: boolean) => void;
}) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="check__line"><strong className="check__title">{lead}</strong> {rest}{tag && <span className="check__tag">{tag}</span>}</span>
        {help && <span className="help">{help}</span>}
      </span>
    </label>
  );
}

/**
 * Step one: what kind of world the agents live in, and under Custom which island. The rest of the world (Custom's groups,
 * the law, the switches, Smarter agents and the Tools step) is in WorldRules, folded under the agents (audit P1-1a).
 * `toolChoices`: the owner's own Tools switches, which another starting point keeps (Ruling HU).
 */
export function WorldChoice({ config, onChange, toolChoices }: { config: RunConfig; onChange: Change; toolChoices: ToolChoices }) {
  const current = config.world.startingPoint;
  return (
    <section className="setup-section" aria-labelledby="world-title">
      <div className="title-row">
        <h3 className="setup-section__title" id="world-title">The world</h3>
        <HelpTip topic="The world" text={HELP.start} />
      </div>
      <p className="help">Pick a starting point. You can change it until you press Start.</p>
      <div className="choices choices--two" role="radiogroup" aria-labelledby="world-title">
        {CARDS.map((c) => (
          <label key={c.id} className="choice">
            <input
              type="radio" name="starting-point" className="choice__input" checked={current === c.id}
              onChange={() => onChange((cfg) => setStartingPoint(cfg, c.id, toolChoices))}
            />
            <span className="choice__body">
              <span className="choice__title">{c.title}</span>
              <span className="choice__text">{c.text}</span>
            </span>
          </label>
        ))}
      </div>
      {current === 'custom' && <IslandPick world={config.world} onChange={onChange} />}
      {/* The island's seed (its layout) will have its box here, under the island it shapes. */}
    </section>
  );
}

/**
 * The rest of the world, folded under the agents in New run (audit P1-1a): under Custom every group of it; for every
 * island the law, Relationships and "Agents can talk to you" (Task 7.9), "Agents notice looks" (Task 8.0d), Smarter agents
 * (Task 8.0h), then the Tools step. `onTools` flips some tools and remembers them as the owner's (Ruling HU).
 */
export function WorldRules({ config, onChange, onTools }: { config: RunConfig; onChange: Change; onTools: (names: string[], on: boolean) => void }) {
  return (
    <>
      {config.world.startingPoint === 'custom' && <CustomWorld world={config.world} onChange={onChange} />}
      <LawSetup config={config} onChange={onChange} />
      <OwnerSwitches config={config} onChange={onChange} />
      <LooksSwitch config={config} onChange={onChange} />
      <SmarterAgentsPanel config={config} onChange={onChange} />
      <ToolsStep config={config} onTools={onTools} />
    </>
  );
}

/**
 * Two switches for every island (spec §12.7 and §12.10), both off by default, each its first words in bold as the law's
 * choices are. Relationships need a man and a woman among the agents, so with it on and no such pair a note says so.
 */
function OwnerSwitches({ config, onChange }: { config: RunConfig; onChange: Change }) {
  const { relationships, prayers } = config.world;
  return (
    <fieldset className="world-group">
      <legend className="label">Relationships and prayers</legend>
      <div className="world-group__checks">
        <div className="with-tip">
          <LeadCheck
            lead="Relationships:" rest="a man and a woman can date, become partners and live together"
            help="Set each agent's sex on its card under The agents: an agent set as Male and one set as Female can date."
            checked={relationships} onChange={(on) => onChange((c) => setRelationships(c, on))}
          />
          <HelpTip topic="Relationships" text={HELP.relationships} />
        </div>
        <div className="with-tip">
          <LeadCheck
            lead="Agents can talk to you:" rest="they can pray, and you'll see their words in an inbox"
            help="An agent can pray once an island hour. Only you read the words."
            checked={prayers} onChange={(on) => onChange((c) => setPrayers(c, on))}
          />
          <HelpTip topic="Agents can talk to you" text={HELP.prayers} />
        </div>
      </div>
      {relationships && !relationshipsPossible(config) && (
        <p className="help world-group__note" data-testid="relationships-note">Set one agent as Male and one as Female, or nobody can date.</p>
      )}
    </fieldset>
  );
}

/**
 * "Agents notice looks" (spec §14.2, Task 8.0d), for every island and off by default, in the law's form: on, every agent is
 * told how it looks and how each other agent looks, by one template the same for every model.
 */
function LooksSwitch({ config, onChange }: { config: RunConfig; onChange: Change }) {
  const id = useId();
  return (
    <fieldset className="world-group" aria-labelledby={id}>
      <TipLegend id={id} topic="Agents notice looks" text={HELP.noticeLooks}>Looks</TipLegend>
      <div className="world-group__checks">
        <LeadCheck
          lead="Agents notice looks:" rest="each agent is told how it and the others look"
          help="Other agents are told how each agent looks. Leave off to keep looks out of the experiment."
          checked={config.world.noticeLooks === true} onChange={(on) => onChange((c) => setNoticeLooks(c, on))}
        />
      </div>
    </fieldset>
  );
}

/**
 * The law, for every island: laws only or a police officer (not on the Classic island, which has no police), and
 * which of the four acts are against the law (spec §12.6). The officer is one of the run's agents.
 */
function LawSetup({ config, onChange }: { config: RunConfig; onChange: Change }) {
  const ids = { law: useId(), enforcement: useId(), officer: useId(), against: useId() };
  const law = config.world.law;
  const police = law.enforcement === 'police';
  const noPolice = config.world.island === 'classic';
  return (
    <fieldset className="world-group law" aria-labelledby={ids.law}>
      <TipLegend id={ids.law} topic="Law" text={HELP.law}>Law</TipLegend>
      <p className="help world-group__help">Every agent is told the same laws.</p>
      <div className="law__choices" role="radiogroup" aria-labelledby={ids.enforcement} data-field="law-enforcement">
        <span className="sr-only" id={ids.enforcement}>When a law is broken</span>
        <label className="check">
          <input type="radio" name="enforcement" checked={!police} onChange={() => onChange((c) => setEnforcement(c, 'laws_only'))} />
          <span><span><strong className="check__title">Laws only:</strong> crimes are tracked, nothing happens</span></span>
        </label>
        {!noPolice && (
          <label className="check">
            <input type="radio" name="enforcement" checked={police} onChange={() => onChange((c) => setEnforcement(c, 'police'))} />
            <span><span><strong className="check__title">Police:</strong> pick the officer</span></span>
          </label>
        )}
      </div>
      {noPolice && <p className="help world-group__note">The Classic island has no police.</p>}
      {police && !noPolice && (
        <div className="law__officer">
          <label className="label" htmlFor={ids.officer}>Police officer</label>
          <select
            id={ids.officer} className="input" value={law.officer ?? ''} data-field="law-officer"
            onChange={(e) => onChange((c) => setOfficer(c, (e.target.value || null) as AgentId | null))}
          >
            {law.officer === null && <option value="">Choose an agent…</option>}
            {config.agents.map((a) => <option key={a.id} value={a.id}>{agentLabel(a)}</option>)}
          </select>
          <p className="help">
            {config.agents.length < 2
              ? 'Add a second agent under The agents: the officer keeps the law among the others.'
              : `Only the officer can arrest. Whoever it arrests spends ${JAIL.hours} hours on the island clock in jail (${jailRunTime(config.dayLengthMinutes)}).`}
          </p>
        </div>
      )}
      <p className="check__title law__against">
        <span id={ids.against}>What&apos;s against the law</span>
        <HelpTip topic="What's against the law" text={HELP.against} />
      </p>
      <div className="check-grid" role="group" aria-labelledby={ids.against} data-field="law-illegal">
        {LAWS.map((l) => (
          <Check key={l.kind} title={l.title} help={l.help} checked={law.illegal[l.kind]} onChange={(on) => onChange((c) => setIllegal(c, l.kind, on))} />
        ))}
      </div>
      <p className="help law__caption">Anything switched off is allowed. Agents can still do it and it&apos;s still recorded, but it isn&apos;t a crime.</p>
    </fieldset>
  );
}

/** Under Custom, which island: right under the starting points, as it is the island choice (audit P1-1a). */
function IslandPick({ world, onChange }: { world: WorldConfig; onChange: Change }) {
  const id = useId();
  return (
    <fieldset className="island-pick" aria-labelledby={id}>
      <TipLegend id={id} topic="Island" text={HELP.island}>Island</TipLegend>
      <div className="choices">
        {ISLANDS.map((i) => (
          <label key={i.id} className="choice">
            <input
              type="radio" name="island" className="choice__input" checked={world.island === i.id}
              onChange={() => onChange((c) => setIsland(c, i.id))}
            />
            <span className="choice__body">
              <span className="choice__title">{i.title}</span>
              <span className="choice__text">{i.text}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The Custom world's rules, group by group: abilities, money and places, vitals, the one rule, death and events. */
function CustomWorld({ world, onChange }: { world: WorldConfig; onChange: Change }) {
  const ids = { abilities: useId(), vitals: useId(), rules: useId(), death: useId(), events: useId() };
  return (
    <>
      <fieldset className="world-group" aria-labelledby={ids.abilities}>
        <TipLegend id={ids.abilities} topic="Abilities" text={HELP.abilities}>Abilities</TipLegend>
        <div className="world-group__checks">
          <Check
            title="Agents can talk" help="They can say and shout things to each other. It needs at least two agents."
            checked={world.abilities.talk} onChange={(on) => onChange((c) => setTalk(c, on))}
          />
          <Check
            title="Build and craft (chop, mine, dig, craft tools, build)"
            help="What they take away or build changes the island, buildings included."
            checked={world.abilities.buildCraft} onChange={(on) => onChange((c) => setBuildCraft(c, on))}
          />
        </div>
      </fieldset>

      <fieldset className="world-group" data-field="money">
        <legend className="label">Money and places</legend>
        <div className="with-tip">
          <LeadCheck
            lead="Money:" rest={`agents start with ${START_COINS} coins and can pay and trade`}
            help={hasPlaces(world.island) ? 'The market needs it.' : undefined}
            checked={world.money} onChange={(on) => onChange((c) => setMoney(c, on))}
          />
          <HelpTip topic="Money" text={HELP.money} />
        </div>
        {hasPlaces(world.island) ? (
          <div className="check-grid world-group__sub">
            {PLACES.map((p) => {
              const needsMoney = p.key === 'market' && !world.money;
              return (
                <LeadCheck
                  key={p.key} lead={p.lead} rest={p.rest} help={p.help} checked={world.places[p.key]} disabled={needsMoney}
                  tag={needsMoney ? 'Needs money' : undefined} onChange={(on) => onChange((c) => setPlace(c, p.key, on))}
                />
              );
            })}
          </div>
        ) : (
          <p className="help world-group__note">The Classic island has no market, onsen or port.</p>
        )}
      </fieldset>

      <fieldset className="world-group" aria-labelledby={ids.vitals}>
        <TipLegend id={ids.vitals} topic="Vitals" text={HELP.vitals}>Vitals</TipLegend>
        <p className="help world-group__help">Each one on or off. With all of them off (Company and fun too), the agents never need anything.</p>
        <div className="check-grid">
          {VITALS.map((v) => (
            <Check key={v.key} title={v.title} help={v.help} checked={world.vitals[v.key]} onChange={(on) => onChange((c) => setVital(c, v.key, on))} />
          ))}
          <Check
            title="Company and fun" help="They get lonely when alone and bored without play, music or art. It never harms their health."
            checked={world.socialNeeds} onChange={(on) => onChange((c) => setSocialNeeds(c, on))}
          />
        </div>
      </fieldset>

      <fieldset className="world-group" aria-labelledby={ids.rules}>
        <TipLegend id={ids.rules} topic="Rules" text={HELP.rules}>Rules</TipLegend>
        <Check
          title="Agents can hurt themselves" help="Falls, sea water, raw fish and bad mushrooms can harm them."
          checked={world.rules.hurtSelf} onChange={(on) => onChange((c) => setHurtSelf(c, on))}
        />
        <p className="help world-group__note">Hitting another agent or taking its things is always possible. Whether it&apos;s against the law is set under Law.</p>
      </fieldset>

      <fieldset className="world-group" role="radiogroup" aria-labelledby={ids.death}>
        <TipLegend id={ids.death} topic="When an agent dies" text={HELP.death}>When an agent dies</TipLegend>
        <div className="check-grid">
          {DEATHS.map((d) => (
            <label key={d.value} className="check">
              <input type="radio" name="death" checked={world.death === d.value} onChange={() => onChange((c) => setDeath(c, d.value))} />
              <span>
                <span className="check__title">{d.title}</span>
                <span className="help">{d.help}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="world-group" aria-labelledby={ids.events}>
        <TipLegend id={ids.events} topic="Events" text={HELP.events}>Events</TipLegend>
        <Check
          title="Zombies at night" help="They come out after dark and go after the agents. A hit hurts, or knocks an agent down without health."
          checked={world.events.zombies} onChange={(on) => onChange((c) => setZombies(c, on))}
        />
        <p className="help world-group__help world-group__sub">Something new each day: one of these, picked at random, happens every island day.</p>
        <div className="check-grid">
          {DAILY.map((d) => (
            <Check key={d.kind} title={d.title} help={d.help} checked={world.events.daily[d.kind]} onChange={(on) => onChange((c) => setDailyEvent(c, d.kind, on))} />
          ))}
        </div>
      </fieldset>
    </>
  );
}

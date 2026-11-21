/**
 * The help tips of New run (Task 8.1): a "?" beside each World setup and Agents option that opens a short plain-words
 * explanation on a press (click, Enter or Space) and closes on another press, Escape or a press anywhere else. At most
 * two short sentences each. The six the brief words exactly are pinned by helpTip.test.ts.
 */
export const HELP = {
  // The world
  start: 'Pick a ready-made island, or Custom to set every part yourself. You can change it until you press Start.',
  island: 'Classic is small and plain. Full has places to visit, and Big adds a village square, a town hall, a police station, a library and a shop.',
  abilities: 'Talking needs two agents or more. Building lets agents chop, mine, dig, craft and build, which changes the island.',
  money: 'Agents start with 20 coins. They can pay each other, trade, and buy and sell at the market.',
  vitals: 'Each one gives the agents a need to look after. With all of them off (Company and fun too), the agents never need anything.',
  rules: 'On, falls, sea water and bad food can hurt an agent. Hurting others is set under Law.',
  death: 'A dead agent comes back a few minutes later, or waits for the next reset.',
  events: 'Zombies come out at night. One daily event, picked at random, happens each island day.',
  law: 'Laws only counts crimes and nothing more happens. With police, the officer you pick can arrest and jail.',
  // Ruling KH: the caption under the checks keeps the brief's sentence, so the tip adds what a crime means instead.
  against: 'Each act ticked here is a crime when an agent does it. The report counts it against that agent, with who saw it.',
  relationships: 'A man and a woman can date, become partners and live together. Nothing explicit.',
  prayers: "Agents can send you words with pray. You'll see them in the inbox on the Live screen.",
  noticeLooks: 'Off, looks are only how agents are drawn. On, every agent is told how each one looks, in the same words.',
  smarter: 'Two helps for remembering and planning, the same for every agent. They add a little to the cost.',
  tools: 'Switch tools off to take them away from every agent in this run.',
  // The agents
  agents: 'Each agent is one AI model living on the island, in its own colour. A run can have up to ten.',
  provider: 'Where the model runs. Ollama runs on this computer for free; the others need a key in Settings.',
  model: 'The AI model this agent thinks with. Prices are per million tokens, the small pieces of text models read and write.',
  prompt: 'Words only this agent is given, such as who it is. Leave it empty to give it no personality.',
  atReset: 'Keeps notebook: it remembers what it wrote. Starts from scratch: it begins the new life with nothing.',
  sex: 'Male or Female adds one sentence to its prompt. Relationships need one of each.',
  powers: 'Read minds, shoot fire or sway moods. Only this agent gets them, and the report flags it.',
  looks: 'How this agent is drawn on the island. Agents are told about looks only with Agents notice looks on.',
  // The run
  runLength: 'How long the run lasts, from 1 hour to 1 week of the run. Tick Until stopped to go on until you press Stop.',
  dayLength: 'How long one island day and night takes, in time of the run.',
  thinking: 'Lets models think before they answer. It can help them, but it costs more.',
  limit: 'The run pauses once it has cost this much; answers under way finish first. Paid models need a known price; leave it empty for no limit.',
  resets: 'A reset puts the island back as it was and starts a new life for every agent.',
  pace: 'How much island time passes between one decision and the next. Shorter means more decisions and more cost.',
  mood: 'Each decision also says how the agent feels, in its own words. Its face on the island follows that.',
  memory: 'When the run ends, each agent answers a few questions about its time here. The report marks what it got right.',
  goal: 'One goal every agent is told, in the same words. Each life is one try, checked from what happens.',
} as const;

export type HelpKey = keyof typeof HELP;

/** How many sentences a text has: an end mark followed by a capital (or a quote) or by the end. "e.g. a" and "3.5" don't end one. */
export function sentenceCount(text: string): number {
  return (text.match(/[.!?](?=\s+["“A-Z]|\s*$)/g) ?? []).length;
}

/**
 * The tips that share one page (fix round 1, Ruling KH): only one is open at a time, so opening one closes the one before.
 * Each tip passes its own `close`.
 */
export function tipGroup() {
  let current: (() => void) | null = null;
  return {
    opened(close: () => void): void { if (current && current !== close) current(); current = close; },
    closed(close: () => void): void { if (current === close) current = null; },
  };
}
/** The app's one group: every tip on a screen. */
const ALL_TIPS = tipGroup();

/**
 * Whether a help tip is open, and what each press does to it. `show` hears every change. `escape(focusInside)` acts only
 * while the tip is open and focus is in it (its button), and says whether it closed it, so focus goes back to the button
 * only then: an Escape anywhere else belongs to that control (Ruling KH). Focus leaving the tip, or a press outside it,
 * closes it; opening it closes any other tip in its group.
 */
export function helpTipController(show: (on: boolean) => void, group = ALL_TIPS) {
  let open = false;
  const close = (): void => set(false);
  function set(on: boolean): void {
    if (on === open) return;
    open = on;
    if (on) group.opened(close); else group.closed(close);
    show(on);
  }
  return {
    get open(): boolean { return open; },
    press(): void { set(!open); },
    escape(focusInside: boolean): boolean {
      if (!open || !focusInside) return false;
      set(false);
      return true;
    },
    outside(): void { set(false); },
    focusLeft(): void { set(false); },
  };
}

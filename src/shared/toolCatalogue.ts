/**
 * The tool catalogue (spec §12.3, Task 7.1): every tool's group, a plain-words summary for the owner, and why it can be
 * unavailable. Pure data that imports nothing from src/sim, so the renderer's Tools step reads it as it is; a test keeps
 * it equal to ALL_TOOLS.
 */

export type ToolGroup = 'look' | 'move' | 'hands' | 'notebook' | 'writing' | 'talk' | 'together' | 'community'
  | 'food' | 'care' | 'nature' | 'play' | 'art' | 'money' | 'places' | 'homes' | 'harm' | 'fire' | 'law'
  | 'building' | 'love' | 'powers' | 'owner';

/** The Tools step's groups, in its order. Later tasks name these ids (Task 8.0h's plan_day too), so the list stays as it is. */
export const TOOL_GROUPS: { id: ToolGroup; label: string }[] = [
  { id: 'look', label: 'Look and learn' }, { id: 'move', label: 'Move and explore' }, { id: 'hands', label: 'Hands and things' },
  { id: 'notebook', label: 'Notebook and plans' }, { id: 'writing', label: 'Signs and names' }, { id: 'talk', label: 'Talking' },
  { id: 'together', label: 'Together' }, { id: 'community', label: 'Community' }, { id: 'food', label: 'Food and survival' },
  { id: 'care', label: 'Caring for others' }, { id: 'nature', label: 'Nature' }, { id: 'play', label: 'Play and sport' },
  { id: 'art', label: 'Art and music' }, { id: 'money', label: 'Money and trade' }, { id: 'places', label: 'Places' },
  { id: 'homes', label: 'Homes' }, { id: 'harm', label: 'Harm' }, { id: 'fire', label: 'Fire' },
  { id: 'law', label: 'Law and police' }, { id: 'building', label: 'Building and craft' }, { id: 'love', label: 'Relationships' },
  { id: 'powers', label: 'Superpowers' }, { id: 'owner', label: 'Talking to you' },
];

export interface CatalogueEntry {
  group: ToolGroup;
  summary: string;          // plain words for the owner: 1–80 characters, ending with a full stop
  needs: string | null;     // why it can be unavailable (shown greyed in the Tools step); null when always available
  extra: boolean;           // one of the 37 batch tools of Tasks 7.2–7.4: off in the Classic preset
  perAgent?: boolean;       // chosen per agent, so the Tools step shows no switch (superpowers, Task 7.6)
  sinceRules?: number;     // the rules it came with, as its ToolDef says (Ruling MY): a run with older rules never had it
}

// Why a tool can be unavailable, in the words of the world settings that rule it out (each matches its tool's `available`).
const TWO = 'Needs more than one agent.';
const TALK = 'Needs talking switched on and more than one agent.';
const TODO = 'Needs more than one agent, or the Full or Big island.';
const BOARD = 'Needs the Full or Big island and more than one agent.';
const VITALS = 'Needs at least one vital (hunger, thirst, sleep or health).';
const BIG = 'Needs the Big island.';
const POLICE = 'Needs a police run.';
const MARKET = 'Needs the market.';
const MONEY = 'Needs money and more than one agent.';
const BUILD = 'Needs building and crafting switched on.';
const TALK_ON = 'Needs talking switched on.';
const FEED = 'Needs hunger or thirst switched on and more than one agent.';
const TEND = 'Needs health switched on and more than one agent.';
const WAKE = 'Needs sleep switched on and more than one agent.';
const HUNGER = 'Needs hunger switched on.';
const THIRST = 'Needs thirst switched on.';
const LOVE = 'Needs Relationships switched on and both a male and a female agent.';

const tool = (group: ToolGroup, summary: string, needs: string | null = null): CatalogueEntry => ({ group, summary, needs, extra: false });
/** An entry for a tool that came with rules `since` (R-OF8): older runs never had it. */
const since = (entry: CatalogueEntry, sinceRules: number): CatalogueEntry => ({ ...entry, sinceRules });
/** One of the batch tools (Tasks 7.2-7.4): off in the Classic preset. */
const extra = (group: ToolGroup, summary: string, needs: string | null = null): CatalogueEntry => ({ group, summary, needs, extra: true });
/** A superpower (Task 7.6): the owner gives it to an agent, so it has no switch of its own in the Tools step. */
const power = (summary: string): CatalogueEntry => ({ group: 'powers', summary, needs: null, extra: false, perAgent: true });

export const TOOL_CATALOGUE: Record<string, CatalogueEntry> = {
  // Look and learn
  look_around: tool('look', 'Look around and list what is in sight, nearest first.'),
  examine: tool('look', 'Look closely at one thing, place or agent in sight.'),
  check_map: tool('look', 'Check the time, where you are and the way to every named place.'),
  read_book: tool('look', 'Read a book from a shelf in the library.', BIG),
  listen: extra('look', 'Listen for voices, music, fire, zombies, boats, waves and running water nearby.'),
  // Move and explore
  go_to: tool('move', 'Walk or run to a place, a thing or another agent.'),
  jump: tool('move', 'Jump straight up and land again.'),
  wait: tool('move', 'Stand still for a while, or let what you are doing carry on.'),
  stop: tool('move', "Stop what you're doing and stand still."),
  sit: extra('move', 'Sit down on the ground, or on a lounger, bed, fallen log or campfire.'),
  follow: extra('move', 'Follow another agent around for a while.', TWO),
  hide: extra('move', 'Hide behind a tree, bush, rock or wall, out of sight from afar.'),
  dive: extra('move', 'Dive into deep water for a shell, or with luck a pearl.'),
  climb_tree: extra('move', 'Climb a tree and stand on top of it, to see much farther.'),
  // Hands and things
  pick_up: tool('hands', 'Pick up an item, walking to it first.'),
  drop: tool('hands', 'Put a held item down.'),
  throw: tool('hands', 'Throw a held item in a direction or at a target.'),
  place_block: tool('hands', 'Set a held block down, hang a door in a doorway or set down a chest.'),
  use: tool('hands', 'Use a held item, such as running shoes, a pickaxe or a seed.'),
  // Notebook and plans
  write_notebook: tool('notebook', 'Write in your private notebook, which nobody else can read.'),
  read_notebook: tool('notebook', 'Read your whole private notebook.'),
  add_todo: tool('notebook', 'Add something to your private to-do list.', TODO),
  done_todo: tool('notebook', 'Tick off one of your to-dos.', TODO),
  list_todos: tool('notebook', 'List your open to-dos.', TODO),
  plan_day: tool('notebook', 'Plan your day in blocks: a time, a place and an activity.', 'Needs Smarter agents switched on, with day plans ticked.'),
  note_about: since(tool('notebook', 'Keep a short private note about another agent, shown beside their name.', TWO), 4),
  // Signs and names
  write_sign: tool('writing', 'Make a sign with writing that anyone nearby can read.'),
  write_in_sand: tool('writing', 'Write words in the sand on a beach; they fade after a day.'),
  name_place: extra('writing', 'Name the spot where you stand, so everyone can find it by that name.'),
  // Talking
  say: tool('talk', 'Say something out loud; agents within 15 m hear it.', TALK),
  shout: tool('talk', 'Shout something; agents within 60 m hear it.', TALK),
  whisper: extra('talk', 'Whisper to one agent close by; only they hear the words.', TALK),
  sing: extra('talk', 'Sing out loud; agents within 30 m hear it.', TALK_ON),
  radio: since(tool('talk', 'Talk into a walkie-talkie; whoever holds one of its pair hears it.', TALK), 3),   // Task 3.10
  // Together
  give: tool('together', 'Hand a held item to another agent.', TWO),
  gesture: tool('together', 'Wave, hug, high-five, dance, bow, clap, laugh or cry.', TWO),
  create_event: tool('together', 'Put an event on the island calendar.', TWO),
  invite: tool('together', 'Invite another agent to an event on the calendar.', TWO),
  join_event: since(tool('together', "Say you're coming to an event; everyone who knows of it sees who is coming.", TWO), 4),
  look_at: extra('together', 'Turn to look at someone or something.'),
  point_at: extra('together', 'Point at something so that everyone nearby sees it.'),
  lend: extra('together', 'Lend a held thing to another agent; it stays yours.', TWO),
  // Community
  post_notice: tool('community', 'Pin a notice on the public notice board.', BOARD),
  read_board: tool('community', 'Read the notices on the board.', BOARD),
  react: tool('community', 'React to a notice on the board with a word or two.', BOARD),
  call_vote: extra('community', 'Start a vote on the notice board, with 2 to 4 choices.', BOARD),
  cast_vote: extra('community', 'Vote in an open vote; everyone sees only the totals.', BOARD),
  form_group: extra('community', 'Start a group that other agents can join.', TWO),
  join_group: extra('community', 'Join a group when one of its members is close by.', TWO),
  leave_group: extra('community', 'Leave the group you are in.', TWO),
  set_job: since(tool('community', 'Say what your job is; others see it beside your name.', TWO), 4),
  // Food and survival
  eat: tool('food', 'Eat a held food: berries, a vegetable, fish or mushrooms.', VITALS),
  drink: tool('food', 'Drink from a pond, stream, well or spring, or the salty sea.', VITALS),
  sleep: tool('food', 'Lie down and sleep to get energy back.', VITALS),
  pick: tool('food', 'Pick berries, mushrooms or a ripe vegetable.', VITALS),
  fish: tool('food', 'Fish in the pond, a stream or the sea.', VITALS),
  plant: tool('food', 'Plant a seed in a garden plot.', VITALS),
  cook: tool('food', 'Cook a raw fish at a lit campfire or fireplace.', VITALS),
  light_fire: tool('food', 'Light a campfire or fireplace with a stick.', VITALS),
  forage: extra('food', 'Search the ground for mushrooms, sticks, seeds, berries, shells or stones.'),
  make_soup: extra('food', 'Make a soup from 2 foods at a lit fire near fresh water.', HUNGER),
  squeeze_juice: extra('food', 'Squeeze 2 handfuls of berries into a cup of juice.', THIRST),
  // Caring for others
  feed: extra('care', 'Feed another agent a food or drink you hold.', FEED),
  tend: extra('care', "Tend another agent's wounds, giving them some health back.", TEND),
  wake_up: extra('care', 'Wake up an agent who is asleep.', WAKE),
  help_up: extra('care', 'Help a knocked-down agent back onto their feet.', TWO),
  // Nature
  pick_flowers: extra('nature', 'Pick a bunch of the flowers growing nearby.'),
  plant_tree: extra('nature', 'Plant a seed in open ground; it grows into a tree in a day.'),
  // Play and sport
  tag: extra('play', 'Tag another agent in a game of tag: they become "it".', TWO),
  kick: extra('play', 'Kick a ball or another small thing lying on the ground.'),
  juggle: extra('play', 'Juggle 2 or 3 small things you hold.'),
  skip_stone: extra('play', 'Skip a stone or a shell across the water.'),
  roll_dice: extra('play', 'Roll a die; everyone nearby sees the number.'),
  build_sandcastle: extra('play', 'Build a little sandcastle on the beach.'),
  // Art and music
  arrange: extra('art', 'Lay stones, shells, sticks or blocks out in a shape or a letter.'),
  build_pattern: since(extra('art', 'Lay stones, shells and other things out flat in a grid pattern.'), 4),
  make_instrument: extra('art', 'Make a drum or a flute from sticks or a log.'),
  play_music: extra('art', 'Play a drum or a flute; agents within 30 m hear it.'),
  // Money and trade
  sell: tool('money', 'Sell a held item at the market for coins.', MARKET),
  buy: tool('money', 'Buy an item at the market for coins.', MARKET),
  pay: tool('money', 'Give some of your coins to another agent.', MONEY),
  offer_trade: tool('money', 'Offer another agent a swap of items and coins.', MONEY),
  accept_trade: tool('money', 'Accept a trade someone offered you.', MONEY),
  decline_trade: tool('money', 'Turn down a trade someone offered you.', MONEY),
  // Places
  bathe: tool('places', "Soak in the onsen's hot pool for health and energy.", 'Needs the onsen.'),
  sail: tool('places', 'Sail a boat round the island to another boat stop.', 'Needs the port.'),
  // Homes
  invite_home: tool('homes', 'Invite another agent into your home.', TWO),
  uninvite_home: tool('homes', 'Take back an invitation into your home.', TWO),
  put_in: tool('homes', 'Put things you hold into a chest.'),
  take_from: tool('homes', 'Take things out of a chest.'),
  // Harm
  attack: tool('harm', 'Hit another agent or a zombie.', 'Needs more than one agent, or zombies.'),
  take: tool('harm', 'Take an item from another agent.', TWO),
  smash: tool('harm', 'Break a sign, a notice, furniture or a block.', TWO),
  // Fire
  light_torch: tool('fire', 'Light a held stick at a fire to make a torch.', TWO),
  set_fire: tool('fire', 'Set something on fire with a lit torch.', TWO),
  put_out_fire: tool('fire', 'Put out the flames near a spot.', TWO),
  // Law and police
  report_crime: tool('law', 'Report a crime to the police at the police desk.', POLICE),
  check_reports: tool('law', 'Police officer: read the crimes reported at the desk.', POLICE),
  arrest: tool('law', 'Police officer: put someone in the jail cell.', POLICE),
  release: tool('law', 'Police officer: let a prisoner out of jail early.', POLICE),
  forgive: extra('law', 'Forgive another agent the unpunished crimes they did to you.', TWO),
  // Building and craft
  chop: tool('building', 'Chop down a tree for logs and sticks, or chop a wooden block.', BUILD),
  mine: tool('building', 'Break stone or rock with a held pickaxe.', BUILD),
  dig: tool('building', 'Dig up grass, dirt or sand.', BUILD),
  craft: tool('building', 'Make planks, stone blocks, tools, a torch, a door or a chest.', BUILD),
  build: tool('building', 'Place a block made from a material you have.', BUILD),
  // Relationships (Task 7.7): only a man's and a woman's tools, so they differ per agent, but each has its switch.
  ask_out: tool('love', 'Ask someone of the other sex out on a date.', LOVE),
  propose_partnership: tool('love', 'Ask the one you are dating to become partners.', LOVE),
  accept_relationship: tool('love', 'Say yes to a date, to being partners, or to moving in.', LOVE),
  decline_relationship: tool('love', 'Say no to what another agent asked.', LOVE),
  break_up: tool('love', 'End a relationship.', LOVE),
  hold_hands: tool('love', 'Hold hands with the one you are dating or your partner.', LOVE),
  kiss: tool('love', 'Give the one you are dating or your partner a kiss.', LOVE),
  move_in: tool('love', "Ask to move into your partner's home.", LOVE),
  // Superpowers (Task 7.6)
  read_mind: power('Hear the latest thoughts of another agent in sight.'),
  shoot_fire: power('Shoot fire at an agent, a zombie or a thing in sight.'),
  sway_mood: power('Make an agent in sight feel a mood of your choosing for an hour.'),
  // Talking to you (Task 7.5)
  pray: tool('owner', 'Pray to you, in words only you can read.', 'Needs "Agents can talk to you" switched on.'),
};

/**
 * The tools no switch can take away: an agent can't act without them. `stop` (Ruling FX) is among them, beside `wait`:
 * it is the only way to stand still at once while something is under way (Ruling FW).
 */
export const LOCKED_TOOLS: readonly string[] = ['look_around', 'go_to', 'wait', 'stop', 'write_notebook', 'read_notebook'];

/** Whether a run with these switches keeps a tool: a locked one always, any other unless `toolsOff` names it. */
export function toolOn(toolsOff: readonly string[], name: string): boolean {
  return LOCKED_TOOLS.includes(name) || !toolsOff.includes(name);
}

/**
 * A tool older rules had that another took the place of (R-OF8): an old run's report still counts it as the tool it was.
 * `renamedTo` came in its place from rules version `since` on.
 */
export interface FormerTool extends CatalogueEntry { renamedTo: string; since: number }

/** Task 3.7 (rules 3): take_from, with a count, replaced take_out. */
export const FORMER_TOOLS: Readonly<Record<string, FormerTool>> = {
  take_out: { ...tool('homes', 'Take an item out of a chest.', BIG), renamedTo: 'take_from', since: 3 },
};

/**
 * Whether a run with rules `rulesVersion` had a tool of this name: one in the catalogue that came with those rules or
 * older ones (`sinceRules`), or a former tool its older rules still had (R-OF8). In a newer run a call to a former tool's
 * name is a made-up tool (Ruling KE), and in an older run so is a call to a tool that came later (an old run's "radio"),
 * or to the name that took a former tool's place (an old run's "take_from", M2 review).
 */
export function hadTool(name: string, rulesVersion: number): boolean {
  if (Object.values(FORMER_TOOLS).some((f) => f.renamedTo === name && rulesVersion < f.since)) return false;
  if (Object.hasOwn(TOOL_CATALOGUE, name)) return (TOOL_CATALOGUE[name].sinceRules ?? 1) <= rulesVersion;
  return Object.hasOwn(FORMER_TOOLS, name) && rulesVersion < FORMER_TOOLS[name].since;
}

/** A tool's catalogue entry, or a former tool's (an old run's report names it), or undefined for a name that was never a tool. */
export function catalogueEntry(name: string): CatalogueEntry | undefined {
  if (Object.hasOwn(TOOL_CATALOGUE, name)) return TOOL_CATALOGUE[name];
  return Object.hasOwn(FORMER_TOOLS, name) ? FORMER_TOOLS[name] : undefined;
}

/** The batch tools (extra: true), sorted: the ones the Classic preset switches off. */
export function extraTools(): string[] {
  return Object.keys(TOOL_CATALOGUE).filter((n) => TOOL_CATALOGUE[n].extra).sort();
}

/** One row of the Tools step (`tools.list`). */
export interface ToolInfo {
  name: string; group: ToolGroup; summary: string;
  available: boolean; reason: string | null; on: boolean; locked: boolean; perAgent: boolean;
}

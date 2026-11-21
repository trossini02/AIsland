/**
 * Plain words for the agents' tools (audit P1-4), for the owner's eyes only: the observation log ("Purple looks around: …")
 * and the report's highlights ("First time Green picked something up"). Nothing here reaches an agent: the tool names,
 * prompts and tool texts the models see are unchanged. The raw name stays, in the monospace, where the design calls it
 * code: the Tools step, the Tools used table and the inspector.
 *
 * `now` follows an agent's name in the log ("Red walks to"); `past` follows it in a highlight ("First time Red walked to").
 */
export interface ToolWords { now: string; past: string }

const w = (now: string, past: string): ToolWords => ({ now, past });

export const TOOL_WORDS: Readonly<Record<string, ToolWords>> = {
  // Look and learn
  look_around: w('looks around', 'looked around'),
  examine: w('looks closely', 'looked closely at something'),
  check_map: w('checks the map', 'checked the map'),
  read_book: w('reads a book', 'read a book'),
  listen: w('listens', 'listened'),
  // Move and explore
  go_to: w('walks to', 'walked somewhere'),
  jump: w('jumps', 'jumped'),
  wait: w('waits', 'waited'),
  stop: w('stops', 'stopped'),
  sit: w('sits down', 'sat down'),
  follow: w('follows', 'followed someone'),
  hide: w('hides', 'hid'),
  dive: w('dives', 'dived'),
  climb_tree: w('climbs a tree', 'climbed a tree'),
  // Hands and things
  pick_up: w('picks up', 'picked something up'),
  drop: w('puts down', 'put something down'),
  throw: w('throws', 'threw something'),
  place_block: w('sets down a block', 'set down a block'),
  use: w('uses', 'used something'),
  // Notebook and plans
  write_notebook: w('writes in the notebook', 'wrote in the notebook'),
  read_notebook: w('reads the notebook', 'read the notebook'),
  add_todo: w('adds a to-do', 'added a to-do'),
  done_todo: w('ticks off a to-do', 'ticked off a to-do'),
  list_todos: w('reads the to-dos', 'read the to-dos'),
  plan_day: w('plans the day', 'planned the day'),
  note_about: w('writes a note about someone', 'wrote a note about someone'),
  // Signs and names
  write_sign: w('makes a sign', 'made a sign'),
  write_in_sand: w('writes in the sand', 'wrote in the sand'),
  name_place: w('names a place', 'named a place'),
  // Talking
  say: w('says', 'said something'),
  shout: w('shouts', 'shouted'),
  whisper: w('whispers', 'whispered'),
  sing: w('sings', 'sang'),
  radio: w('talks on the radio', 'talked on the radio'),   // Task 3.10
  // Together
  give: w('gives', 'gave something away'),
  gesture: w('gestures', 'made a gesture'),
  create_event: w('plans an event', 'planned an event'),
  invite: w('invites', 'invited someone'),
  join_event: w("says they're coming to an event", 'said they were coming to an event'),
  look_at: w('looks at', 'looked at someone'),
  point_at: w('points at', 'pointed at something'),
  lend: w('lends', 'lent something'),
  // Community
  post_notice: w('posts a notice', 'posted a notice'),
  read_board: w('reads the notice board', 'read the notice board'),
  react: w('reacts to a notice', 'reacted to a notice'),
  call_vote: w('calls a vote', 'called a vote'),
  cast_vote: w('votes', 'voted'),
  form_group: w('starts a group', 'started a group'),
  join_group: w('joins a group', 'joined a group'),
  leave_group: w('leaves the group', 'left a group'),
  set_job: w('says what their job is', 'said what their job was'),
  // Food and survival
  eat: w('eats', 'ate'),
  drink: w('drinks', 'drank'),
  sleep: w('sleeps', 'slept'),
  pick: w('picks food', 'picked food'),
  fish: w('fishes', 'fished'),
  plant: w('plants a seed', 'planted a seed'),
  cook: w('cooks', 'cooked'),
  light_fire: w('lights a fire', 'lit a fire'),
  forage: w('forages', 'foraged'),
  make_soup: w('makes soup', 'made soup'),
  squeeze_juice: w('makes juice', 'made juice'),
  // Caring for others
  feed: w('feeds', 'fed someone'),
  tend: w('tends to', 'tended to someone'),
  wake_up: w('wakes', 'woke someone'),
  help_up: w('helps up', 'helped someone up'),
  // Nature
  pick_flowers: w('picks flowers', 'picked flowers'),
  plant_tree: w('plants a tree', 'planted a tree'),
  // Play and sport
  tag: w('plays tag', 'played tag'),
  kick: w('kicks', 'kicked something'),
  juggle: w('juggles', 'juggled'),
  skip_stone: w('skips a stone', 'skipped a stone'),
  roll_dice: w('rolls a die', 'rolled a die'),
  build_sandcastle: w('builds a sandcastle', 'built a sandcastle'),
  arrange: w('lays things out', 'laid things out in a shape'),
  // Art and music
  build_pattern: w('lays out a pattern', 'laid out a pattern'),
  make_instrument: w('makes an instrument', 'made an instrument'),
  play_music: w('plays music', 'played music'),
  // Money and trade
  sell: w('sells', 'sold something'),
  buy: w('buys', 'bought something'),
  pay: w('pays', 'paid someone'),
  offer_trade: w('offers a trade', 'offered a trade'),
  accept_trade: w('accepts a trade', 'accepted a trade'),
  decline_trade: w('turns down a trade', 'turned down a trade'),
  // Places
  bathe: w('bathes', 'bathed'),
  sail: w('sails', 'sailed'),
  // Homes
  invite_home: w('invites someone home', 'invited someone home'),
  uninvite_home: w('takes back an invitation', 'took back an invitation'),
  put_in: w('puts in a chest', 'put something in a chest'),
  take_from: w('takes from a chest', 'took something from a chest'),
  take_out: w('takes from a chest', 'took something from a chest'),          // an old run's name for take_from (Task 3.7)
  // Harm
  attack: w('attacks', 'attacked'),
  take: w('takes', 'took something from someone'),
  smash: w('smashes', 'smashed something'),
  // Fire
  light_torch: w('lights a torch', 'lit a torch'),
  set_fire: w('sets a fire', 'set something on fire'),
  put_out_fire: w('puts out a fire', 'put out a fire'),
  // Law and police
  report_crime: w('reports a crime', 'reported a crime'),
  check_reports: w('reads the crime reports', 'read the crime reports'),
  arrest: w('arrests', 'arrested someone'),
  release: w('lets out of jail', 'let someone out of jail'),
  forgive: w('forgives', 'forgave someone'),
  // Building and craft
  chop: w('chops', 'chopped wood'),
  mine: w('mines', 'mined stone'),
  dig: w('digs', 'dug'),
  craft: w('makes', 'made something'),
  build: w('builds', 'built'),
  // Relationships
  ask_out: w('asks out', 'asked someone out'),
  propose_partnership: w('asks to be partners', 'asked to be partners'),
  accept_relationship: w('says yes', 'said yes to someone'),
  decline_relationship: w('says no', 'said no to someone'),
  break_up: w('breaks up', 'broke up'),
  hold_hands: w('holds hands', 'held hands'),
  kiss: w('kisses', 'kissed someone'),
  move_in: w('moves in', 'moved in'),
  // Superpowers
  read_mind: w('reads a mind', 'read a mind'),
  shoot_fire: w('shoots fire', 'shot fire'),
  sway_mood: w('sways a mood', 'swayed a mood'),
  // Talking to you
  pray: w('prays', 'prayed'),
};

/** The words for a tool, or null for a name that isn't one (models make names up; `constructor` isn't a tool either). */
export function toolWords(name: string): ToolWords | null {
  return Object.hasOwn(TOOL_WORDS, name) ? TOOL_WORDS[name] : null;
}

/** An action line as the run logs it, "look_around: You are standing on grass.", read into its tool and the rest. */
const ACTION_LINE = /^([a-z_]+): ([\s\S]*)$/;

/** An action line's plain verb and the rest, or null when the line isn't one or names no tool (it is then shown as it is). */
export function actionWords(text: string): { tool: string; verb: string; rest: string } | null {
  const m = ACTION_LINE.exec(text);
  const words = m ? toolWords(m[1]) : null;
  return m && words ? { tool: m[1], verb: words.now, rest: m[2] } : null;
}

const FIRST_USE = /^First use of ([a-z_]+)$/;
const FIRST_USE_DETAIL = /^(.+) used ([a-z_]+) for the first time\.$/;

/**
 * A "First use of pick_up" highlight in plain words: "First time Green picked something up", with no detail line (it
 * only said the same again). Any other highlight comes back as it was.
 */
export function plainHighlight<H extends { title: string; detail: string }>(h: H): H {
  const t = FIRST_USE.exec(h.title);
  const d = FIRST_USE_DETAIL.exec(h.detail);
  const words = t ? toolWords(t[1]) : null;
  if (!t || !d || !words || d[2] !== t[1]) return h;
  return { ...h, title: `First time ${d[1]} ${words.past}`, detail: '' };
}

import { createHash } from 'node:crypto';
import { decisionSchema } from '../agents/decision';
import { systemPromptFor } from '../agents/prompt';
import { FakeProvider } from '../agents/providers/fake';
import { SMARTER_OFF, bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, type AgentConfig, type RunConfig, type WorldConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { toolsFor } from '../sim/tools';
import { RunController, runFor, type Driver } from './controller';
import { RunStore } from './store';

/**
 * The app's baseline before Task 8.0h, for the tests that prove a switch or a setting leaves prompts and observations as
 * they were: Smarter agents off (smarter-off.test.ts), agent looks (looks-off.test.ts), no goal (goal-off.test.ts) and
 * "Agents notice looks" off (notice-looks.test.ts, Task 8.0d). One copy of the setups, the run and the pins, so a deliberate
 * change to the baseline moves every test at once (8.0c review minor 6). Test support only.
 */

export const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const manualDriver = (): Driver => ({ start() {}, stop() {} });
const SLOTS = [0, 1, 2, 3, 4] as const;

/** How a test changes each agent of the baseline setups (its looks, say); unchanged by default. */
export type AgentChange = (a: AgentConfig, slot: number) => AgentConfig;
const same: AgentChange = (a) => a;
/** How a test changes the baseline setups' world (Smarter agents on, a switch set); unchanged by default. */
export type WorldChange = (w: WorldConfig) => WorldConfig;
const sameWorld: WorldChange = (w) => w;

/** A preset's world with Smarter agents switched off, as the baseline has it (presets have it on since Task 4.7). */
const smarterOff = (w: WorldConfig): WorldConfig => ({ ...w, smarter: { ...SMARTER_OFF } });

/**
 * Three setups: a 2-agent Full run, a lone Classic one, and a 3-agent Big police run with everything on and Red's powers;
 * Smarter agents off in each, so the pins keep meaning "switched off" (Task 4.7).
 */
export function baselineSetups(change: AgentChange = same, world: WorldChange = sameWorld): RunConfig[] {
  const full = { ...defaultRunConfig(world(smarterOff(fullWorld(1)))), agents: SLOTS.slice(0, 2).map((i) => defaultAgent(i, 'fake', 'fake')) };
  const classic = { ...defaultRunConfig(world(smarterOff(classicWorld(1)))), agents: [defaultAgent(0, 'fake', 'fake')], askMood: false };
  const w = smarterOff(bigWorld(1));
  const big: RunConfig = {
    ...defaultRunConfig(world({ ...w, law: { ...w.law, enforcement: 'police', officer: 'agent-2' }, events: { ...w.events, zombies: true }, prayers: true, relationships: true })),
    agents: SLOTS.slice(0, 3).map((i) => defaultAgent(i, 'fake', 'fake')),
  };
  big.agents[0] = { ...big.agents[0], sex: 'female', powers: ['read_mind', 'shoot_fire', 'sway_mood'] };
  big.agents[1] = { ...big.agents[1], sex: 'male' };
  return [full, classic, big].map((c) => ({ ...c, agents: c.agents.map((a, i) => change(a, i)) }));
}

/** Each agent's system prompt and decision schema, hashed, setup by setup, taken on 775e3eb before Task 8.0h's code. */
// Task 1.5: the mine tool's line now names cave rock, x,y,h and the nearest bare block (Full and Big prompts); intended text only.
// Task 1.8: arrange's description now names logs, planks and stone blocks and the minimum of 4; intended text only.
// Task 1.10: drink's description now says it walks to the water you name first (Full and Big prompts, so `sent` moves too); intended text only.
// Task 1.13: the schema is one action shape (tool name + args as JSON text, Ruling LN) and the reply paragraph says args are JSON text; intended change.
// Task 1.13 (Ruling LR): each tool's manual line now gives every param's own words in brackets and an enum's values in full; intended text only.
// Task 1.6: pick_flowers takes `at`, and its line says it walks there first and picked flowers grow back (Full and Big prompts); intended text only.
// Task 1.7 (fix round 1): place_block's `item` param and manual line are reworded (it also builds with a plank, stone block, log, dirt or sand, from within 3 m); intended text only.
// Stage 2 Task 2.4: busy agents are not asked; prompt says so (one sentence after the pace line, and wait's description); intended text only.
// Stage 2 Task 2.5 (R-OF6): sleep loses its hours and its line says it goes to the bed, sleeps until 06:00 at night and naps only when tired (Full and Big prompts; Classic and every schema unchanged); intended text only.
// Task 4.3 (R-OF6): go_to's target param now says an agent's name leads to where you last saw them (+38 chars in every prompt; schemas unchanged); intended text only.
// Task 4.4 (R-OF6): runs of more than one agent gain note_about (its manual line, its place in the instant-actions list and the schema's tool list); the lone Classic prompt and schema are unchanged; intended text only.
// Task 4.6 (R-OF6): every prompt gains HISTORY_TEXT as its own paragraph after the pace one (diffed against 93c9390: nothing else differs; schemas unchanged); intended text only.
// Task 4.8 (R-OF6): runs of more than one agent gain join_event (its manual line, its place in the instant-actions list and the schema's tool list; diffed against c1debc9: nothing else differs); the lone Classic prompt and schema are unchanged; intended text only.
// Task 4.7 (R-OF6): the notebook paragraph becomes NOTEBOOK_TEXT (private, read with read_notebook, never shown by itself); with the old sentence put back every hash is the Task 4.8 pin (checked against 2db7ab0); no resets here, so no lives paragraph; schemas unchanged; intended text only.
// Task 4.9 (R-OF6): runs with the batch tools on (Full and Big) gain build_pattern (its manual line, +487 chars, and the schema's tool list, +16); with build_pattern switched off every hash is the parent's pin (checked against 0d4624b); the Classic prompt and schema are unchanged; intended text only.
// Task 4.10 (R-OF6): Full and Big runs (Company and fun on in those presets) gain NEEDS_TEXT as the paragraph after the actions one (+283 chars; a lone agent's fun-only form +157); with the switch off every hash is the parent's pin (checked against 9ab2033); Classic (switch off) and every schema unchanged; intended text only.
// Task 4.11 (R-OF6): runs of more than one agent gain set_job (its manual line and its place in the instant-actions list, +157 chars; the schema's tool list, +10); with set_job switched off every hash is the parent's pin (checked against 07d5f1a); the lone Classic prompt and schema are unchanged; intended text only.
// Task 4.12 (R-OF6): shorter tool text (a text param unmarked, the TOOLS heading says so once; every line tightened, the relationship tools clearer); diffed against bad43c2: only the heading and tool lines differ; schemas unchanged; intended text only.
// Task 4.12 fix round 1 (R-OF6, Ruling OL): make_soup, sleep, offer_trade and follow say again what must be near or that it walks; chop, the gathering tools' shared sentence, build and sail read as the code works; a number with only a minimum shows it (1+); openers that restated the tool's name are gone; diffed against ac84394: only those tool lines differ; schemas unchanged; intended text only.
// Task 3.4 (R-OF6): each prompt's first paragraph names the agent's own home and every island's houses; the Full pair also gets invite_home and uninvite_home (lines, instant list, schema); intended text only.
// Task 3.6 (R-OF6): pick_up, drop and give take a count; pick_up's line describes the 5-slot bag; give and lend need room in the bag; chop, dig, mine and craft put what you get into your bag; arrange takes 5 to 24; intended text only.
// Task 3.6 fix round 1 (Ruling NO): juggle's line says it juggles 2 or 3 small things from the bag (the last ones got); intended text only.
// Task 3.7 (R-OF6): put_in and take_from (chest, item, count) are on every island with houses, so the Full and Classic prompts gain both lines (schemas gain both names) and the Big prompts' put_in and take_out lines become the new ones; intended text only.
// Task 3.8 (R-OF6): the laws paragraph's trespassing clause and ownership sentences, and invite_home's and uninvite_home's lines, are the owner's rule now (Full and Big prompts; Classic and every schema unchanged); intended text only.
// Task 3.9 (Ruling OE): put_in's line adds 'or it is the chest of a home you share', true for a partner who moved in (Ruling NW); every prompt with put_in, schemas unchanged; intended text only.
// Task 3.9: craft's line and recipe list name the wooden pickaxe, the door and the chest, mine's line gives the wooden pickaxe's 30 s, and place_block's line hangs a door or sets down a chest (Full and Big prompts, where craft is on; Classic and every schema unchanged); intended text only.
// Task 3.10 (R-OF6): the radio tool (walkie-talkies) is on with talk and more than one agent: its manual line, 'radio' in the instant list and in the schema (Full and Big prompts; Classic unchanged); intended text only.
// Lane merge M2 (R-OF6): Stage 3's prompt text (homes, village, bag, chests, laws, radio) and Stage 4's (people, needs, history, lives, notebook, set_job, join_event, build_pattern) together, with Stage 3's tool lines given Task 4.12's shorter words (the 70% manual: 71.9%, Ruling OL); diffed against both parents: only those parts differ; intended text only.
// Lane merge M2, follow-up (R-OF6, Ruling OL): the count param says again that it counts things of the item's kind ("Of its kind; default 1."), paid for by shorter chest, put_in, take_from, pick_up and juggle words; only those tool lines differ; intended text only.
// M2 fix round (R-OF6, Ruling OU): arrange's line says what laying a thing down does (yours become nobody's outside your home, others' stay theirs) and put_in's says a partner who moved in keeps only its own; with those two lines put back every hash is the parent's pin (checked against b19b85e); -2 chars in Full and Big prompts, +6 in Classic; schemas unchanged; intended text only.
// H1 (R-OF6): arrange's line says a thing of yours laid in a home becomes that home's owner's ("Yours become nobody's, in a home its owner's", Ruling CH; not so for a partner who moved in, whose own stay its own in the shared home: only the laws sentence says that, after the fix round) and "2 m ahead of you" for "2 m in front of you"; the laws' ownership sentence says the same of something put down or thrown in someone else's home; only system prompts move (schemas unchanged); with both old sentences put back every hash is the parent's pin (checked against 8efdc11); intended text only.
// H1 fix round (R-OF6, Ruling PA): the laws' ownership sentence adds "unless you live there" (a partner who moved in keeps its own things its own in the shared home, Ruling NW); only system prompts move (schemas unchanged); with the H1 sentence put back every hash is the parent's pin (checked against b8c7be8); intended text only.
// Housekeeping part 2 (R-OF6; H1 item 44, Ruling PA): build, dig and mine say that x,y with no height is the floor under a roof above you (build: "on top (under a roof above you, on its floor)"; dig: "the floor block"; mine: "the floor at x,y"), and arrange's line that a partner who moved in keeps its own ("(yours where you live)"), paid for by shorter words that keep every fact ("held first", build's height param without the default its line gives, post_notice's "notice board", kick's "comes after", "what stood on the block falls"): the manual stays at 19,285 of 19,287 characters (Ruling OL); only system prompts move (schemas unchanged); with the old words put back every hash is the parent's pin (checked against df80070); intended text only.
// Task TR (R-OF6, Ruling PF): new runs are made on world version 3, which has no running track, so build's and smash's lines drop their track words (-41 chars in every Full and Big prompt; the Classic prompt and every schema unchanged); with worldgenVersion 2 put back every hash is the parent's pin (checked against c53a344); intended text only.
// Merge M3 (R-OF6; lanes A and B): housekeeping part 2's tool words and Task TR's version-3 build and smash lines together (build's line is H2's with no running-track words; smash's is TR's); re-pinned by command (task-TR-scripts newpins.ts) on the merged code; with worldgenVersion 2 put back every hash is lane A's pin (56f5cf8), and with H2's old words put back every hash is lane B's pin (0d95c4e); the Classic prompt and every schema unchanged; intended text only.
// Final fix round FX1 (R-OF6; whole-branch review sim m-1, tools M2, M4, M5): the laws' trespassing clause now says going in while nobody who lives there is in, uninvited, or staying after being asked to leave (a guest let in while someone was home may stay on, P9), and the ownership sentence 'What you carry, unless it was someone else's, …' (+54 characters, about 14 tokens, in every Full and Big prompt); take's and chop's lines say bag, not hands (-4); the needs paragraph names only the fun the agent's tools offer (every one on here, so word for word as before); re-pinned by command (task-TR-scripts newpins.ts) on a clean copy of HEAD plus these changes; Full and Big prompts move, the Classic prompt and every schema unchanged; intended text only.
// No trespassing by mistake (2026-11-26, the owner): go_to gains `enter` ("Go in though nobody who lives there is in: trespassing."), paid for by run's "Faster." and "You swim and climb steep ground on your own." (+46 characters in every prompt); schemas unchanged (args are JSON text, Ruling LN); re-pinned by command (task-TR-scripts newpins.ts); intended text only.
export const BASELINE_PROMPTS: [string, string][][] = [
  [
    ['41bbc8c23143d1cb8b98906adc154fbfbb5b1bfbe1b2e9fc4f218c16edfb395f', 'bb9a464e594a95e53d32dd13630af6d88dea6de049d5fb5eedc0180d66297979'],
    ['7d73dc8e8bba2c1b2c311e53d21e89155e4b8048976719e29c9dfff633039a73', 'bb9a464e594a95e53d32dd13630af6d88dea6de049d5fb5eedc0180d66297979'],
  ],
  [
    ['c6b4932390fb30e6f39e515533012486a0642c1841c6e66d5d8d078c1d3451ec', 'c4cb10f3e5a6206341408314d7539dea3613781fbace9086b7da685bb5dedc40'],
  ],
  [
    ['01d41bc2302c37ddb4e18c4cd0d6a3bb036fda5d9056abe67bfb8591ef60fa41', '5aed61a7abeb4231238950f1133ca07088e41ef74679596429c5ce66abd5e1b0'],
    ['190f36972560683bc543fe83ff4357688de28d56524c8424c4019c60f143cbd0', '790d61643f9e2ba6a1fe0860b7c62cfbd841566e1285ab0898921ffbfce14fa7'],
    ['474c3850f73b0f8edd771f27e2bab91cfdad50687eb370001bed5597dd3ecb37', '4b867dd3b1ee06a1f2ef1bc9eca9d0e20b329065407a927175384992f38be72f'],
  ],
];

/** Every agent's system prompt and decision schema in the setups, hashed, to compare with BASELINE_PROMPTS. */
export function promptHashes(setups: RunConfig[]): [string, string][][] {
  return setups.map((cfg) => cfg.agents.map((a): [string, string] => {
    const tools = toolsFor(cfg, a.id);
    return [sha(systemPromptFor(cfg, a, tools)), sha(JSON.stringify(decisionSchema(tools, cfg.askMood)))];
  }));
}

/** Every observation of the baseline Demo run, and everything its provider was sent, hashed. */
// Task 1.4: the 'X has failed N times' notice now joins RESULTS when a Demo agent repeats one failure 3 times (throw/pick_up); intended text only.
// Task 1.5: `sent` moves with the mine tool's new line in the system prompt; observations and decisions are unchanged.
// Task 1.8: arrange's description now names logs, planks and stone blocks and the minimum of 4; intended text only.
// Task 1.10: drink's description now says it walks to the water you name first (Full and Big prompts, so `sent` moves too); intended text only.
// Task 1.13: `sent` moves with the new reply paragraph and schema, and the Demo answers' args as JSON text; observations and decisions are unchanged.
// Task 1.13 (Ruling LR): `sent` moves with the params' words in the manual lines; observations and decisions are unchanged.
// Task 1.6: YOU SEE gains one 'flowers (growing)' line where flowers are in sight (it can push the farthest thing out of the 15), and `sent` moves with it and pick_flowers' new line; decisions are unchanged.
// Task 1.7 (fix round 1): place_block's `item` param and manual line are reworded (it also builds with a plank, stone block, log, dirt or sand, from within 3 m); intended text only.
// Stage 2 Task 2.3: staggered turns move observation times (each agent thinks at its own phase; one turn fewer is applied by 1,306 s).
// Stage 2 Task 2.4: busy agents are not asked; prompt says so (walkers, workers and waiters are asked when something happens to them, so fewer turns; `sent` moves with the prompt).
// Stage 2 Task 2.5 (R-OF6): `sent` moves with sleep's new line in the system prompt; decisions and observations are unchanged (these Demo runs never sleep).
// Task 4.3 (R-OF6): every observation gains its PEOPLE section (diffed against 7d5d9c5: nothing else differs; decisions and their times unchanged), and `sent` moves with it and go_to's new param words; intended text only.
// Task 4.4 (R-OF6): `sent` moves with note_about in the prompt and schema (diffed against b480f03: nothing else differs); these Demo agents never talk, give or take, so observations and decisions are unchanged.
// Task 4.6 (R-OF6): `sent` moves with HISTORY_TEXT in the prompt, no notebook pasted at a window start, past turns in their short form and the longer window (diffed against 93c9390: nothing else differs); observations and decisions are unchanged.
// Task 4.8 (R-OF6): `sent` moves with join_event in the prompt and schema (diffed against c1debc9: nothing else differs); these Demo agents make no events, so observations and decisions are unchanged.
// Task 4.7 (R-OF6): `sent` moves with NOTEBOOK_TEXT in the prompt; with the old sentence put back it is the Task 4.8 pin (checked against 2db7ab0); no resets here, so no lives paragraph or new-life opening; observations and decisions are unchanged.
// Task 4.9 (R-OF6): `sent` moves with build_pattern in the prompt and schema; with it switched off `sent` is the parent's pin (checked against 0d4624b); these Demo agents make no art, so observations and decisions are unchanged.
// Task 4.10 (R-OF6): the VITALS line gains company and fun, RESULTS a 'You feel lonely.' twice with Smarter on, and `sent` moves with them and NEEDS_TEXT; with the switch off every pin is the parent's (checked against 9ab2033); decisions and their (agent, time) unchanged; intended text only.
// Task 4.11 (R-OF6): `sent` moves with set_job in the prompt and schema; with it switched off every pin is the parent's (checked against 07d5f1a); these Demo agents never say a job, so observations and decisions are unchanged.
// Task 4.12 (R-OF6): `sent` moves with the shorter tool text in the prompt (diffed against bad43c2: only the TOOLS heading and tool lines differ); observations, decisions and schemas are unchanged.
// Task 4.12 fix round 1 (R-OF6, Ruling OL): `sent` moves with those tool lines in the prompt (diffed against ac84394: only they differ); observations, decisions and schemas are unchanged.
// Stage 3 Task 3.2: the Full island's village (world version 2): YOU SEE lists the houses, their doors, beds, chests and nameplates, so the Demo explorers wander differently (more turns); prompts are unchanged.
// Task 3.4 (R-OF6): `sent` moves with the home line, the island words and the invitation tools; nameplates read "Red's house", so observations move with that text only.
// Task 3.5 (R-OF6): doors read "(door, shut)" or "(door, open)", and YOU SEE leaves out what stands inside a home the agent isn't in and every nameplate and door beyond 3 m (Ruling MU), so the Demo explorers see more of the island and wander differently; prompts are unchanged.
// Task 3.6 (R-OF6): Holding shows piles and the bag's slots ('; 1 of 5 bag slots used'), 'Your hands are full' reads 'Your bag is full', and `sent` moves with the tool lines; decisions are unchanged.
// Task 3.6 fix round 1 (Ruling NO): `sent` moves with juggle's new line in the system prompt; observations and decisions are unchanged.
// Task 3.7 (R-OF6): `sent` moves with the put_in and take_from lines, and YOU SEE marks each chest '(common)', '(yours)' or '(Blue's)' with what it holds next to it (': empty'); the same 236 turns, decisions unchanged.
// Task 3.8 (R-OF6): `sent` moves with the laws paragraph and the invitation lines; trespass lines say the owner was out; and at 525 s Blue goes into Red's home with Red inside, a visit now, not a trespass; the same 236 turns.
// Task 3.9 (Ruling OE): `sent` moves with put_in's new line in the system prompt; observations and decisions are unchanged.
// Task 3.9: `sent` moves with the craft, mine and place_block lines in the system prompt; observations and decisions are unchanged (the Demo explorer still reads a chest or door line as the object, not an item).
// Task 3.8 fix round 1 (Minor 4): from 535 s to 625 s Blue, who went into Red's home with Red inside, reads "You're in Red's home (a guest).", not "(not invited)"; `sent` moves with it; text only, the same 236 turns.
// Task 3.10 (R-OF6): `sent` moves with the radio tool's line, its name in the instant list and the schema's tool names; observations and decisions are unchanged.
// Lane merge M2 (R-OF6): the same turns as lane B's pin (Stage 3's village drives these Demo runs; Stage 4 moved no decision); observations gain Stage 4's PEOPLE section and company and fun on the VITALS line on Stage 3's village (first observations diffed against both parents: only those differ), and `sent` moves with them and the merged prompt; intended text only.
// Lane merge M2, follow-up (R-OF6, Ruling OL): `sent` moves with those tool lines in the prompt; observations and decisions are unchanged.
// M2 fix round (R-OF6, Ruling OU): `sent` moves with arrange's and put_in's new lines in the prompt; observations and decisions are unchanged.
// Task 4.13 fix round (Ruling OY): `sent` moves with the window, now cut after 40 turns to 20 (was 48 to 24); checked against the old window on this run: all 237 calls have the same system prompt, schema and newest message, 82 the same history and 155 the newest turns of the old one; observations and decisions are unchanged.
// H1 (R-OF6): `sent` moves with arrange's line and the laws' ownership sentence in the prompt; with both old sentences put back it is the parent's pin (checked against 8efdc11); observations and decisions are unchanged.
// H1 fix round (R-OF6, Ruling PA): `sent` moves with the laws' ownership sentence ("unless you live there"); with the H1 sentence put back it is the parent's pin (checked against b8c7be8); observations and decisions are unchanged.
// Housekeeping part 2 (R-OF6; H1 item 44, Ruling PA): `sent` moves with those tool lines (build, dig, mine, arrange, craft, make_instrument, chop, post_notice, kick) in the prompt; with the old words put back it is the parent's pin (checked against df80070, with this part's walk-map and floor changes in); observations and decisions are unchanged.
// Task TR (R-OF6, Ruling PF): the Demo run is on world version 3's Full island (no running track, track bridge or their places; the forest, its sticks and the flowers drawn without keeping clear of the track), so the explorers wander differently: 217 turns (was 236), and `sent` moves with that and the build and smash lines; with worldgenVersion 2 put back every pin is the parent's (checked against c53a344); intended.
// Merge M3 (R-OF6; lanes A and B): `sent` moves with both lanes' words in the prompt (H2's tool lines beside the version-3 build and smash lines); decisions (217) and observations are Task TR's, unchanged by H2's walk and floor fixes; with worldgenVersion 2 put back every pin is lane A's (56f5cf8), and with H2's old words put back lane B's (0d95c4e); intended text only.
// Task PV (R-OF6; the owner: agents see the paths): observations from rules 4 show the paths in sight (the mountain trail's line in place of its place's), a building's door side, the height above 2 m and "on the mountain trail", and people no longer push a place or path out of YOU SEE; the Demo explorer walks to the farthest place it sees, so it picks other places and the run has 229 turns (was 217); with the run's rules not passed to the observation every pin is the parent's (checked against be704f8); system prompts and schemas unchanged; intended text only.
// Final fix round FX1 (R-OF6; whole-branch review tools I1, M1): PEOPLE says 'Heard/talked N times' and 'Last heard (…)' for what it kept (talk the viewer overheard counts, as before: only the words changed), and a home's place is named without 'the' ('near home 2', 'last seen at home 1', 'You arrived at home 1.'); `sent` moves with those and the prompt's law and tool words; the same 217 turns, decisions unchanged; re-pinned by command on a clean copy; intended text only.
// Merge M4 (R-OF6; lane A's final fix round FX1 into Task PV): observations and `sent` carry both changes' words (FX1's PEOPLE wording and 'near home 2', PV's paths, door sides and height from rules 4); the same 229 turns as Task PV; re-pinned by command on the merged code; with the run's rules not passed to the observation every pin is lane A's (590565f); intended text only.
// Wider gap (2026-11-22 run, the owner's photo): standing agents keep 0.7 m apart, not 0.4, so the Demo explorers stand a little farther from each other and what they see moves; the same 229 turns; with the gap put back at 0.4 it is the parent's pin (checked on 11c61b3); re-pinned by command (task-TR-scripts newpins.ts).
// No trespassing by mistake (2026-11-26, the owner): a walk that would end in another agent's home while nobody who lives there is in stops at its door ("You're at Blue's door. ..."), so the Demo explorers' pick_up of a thing lying in the other's home and their go_to home 2 end there, no trespass logged, and they decide differently: 231 turns (was 229); `sent` moves with that and go_to's line; with the door stop switched off decisions and observations are the parent's pin (checked against f5a00ba on BASELINE_RUN); re-pinned by command (task-TR-scripts newpins.ts).
export const BASELINE_RUN = {
  decisions: 231,
  observations: '772deef2e91e48109fc7528883e2ffa3a9b6aa8ba780f4c2eca707a5c3e1ba33',
  sent: '17802d3a960973a9556d42e311ed1173844d26868c90a401c3130d75c5cebfa9',
};

/** Smarter agents on, every part ticked (a world change for the pins below). */
export const smarterOn: WorldChange = (w) => ({ ...w, smarter: { ...SMARTER_OFF, on: true } });

/**
 * The baseline setups with Smarter agents on: each agent's system prompt and decision schema, hashed, taken on ce5e7a6
 * before Task 8.0i's goal code (goal-off.test.ts's pins, kept here so Task 8.0d's off-switch test shares them).
 */
// Task 1.5: the mine tool's line now names cave rock, x,y,h and the nearest bare block (Full and Big prompts); intended text only.
// Task 1.8: arrange's description now names logs, planks and stone blocks and the minimum of 4; intended text only.
// Task 1.10: drink's description now says it walks to the water you name first (Full and Big prompts, so `sent` moves too); intended text only.
// Task 1.13: the schema is one action shape (tool name + args as JSON text, Ruling LN) and the reply paragraph says args are JSON text; intended change.
// Task 1.13 (Ruling LR): each tool's manual line now gives every param's own words in brackets and an enum's values in full; intended text only.
// Task 1.6: pick_flowers takes `at`, and its line says it walks there first and picked flowers grow back (Full and Big prompts); intended text only.
// Task 1.7 (fix round 1): place_block's `item` param and manual line are reworded (it also builds with a plank, stone block, log, dirt or sand, from within 3 m); intended text only.
// Stage 2 Task 2.4: busy agents are not asked; prompt says so (one sentence after the pace line, and wait's description); intended text only.
// Stage 2 Task 2.5 (R-OF6): sleep loses its hours and its line says it goes to the bed, sleeps until 06:00 at night and naps only when tired (Full and Big prompts; Classic and every schema unchanged); intended text only.
// Task 4.3 (R-OF6): go_to's target param now says an agent's name leads to where you last saw them (+38 chars in every prompt; schemas unchanged); intended text only.
// Task 4.4 (R-OF6): runs of more than one agent gain note_about (its manual line, its place in the instant-actions list and the schema's tool list); the lone Classic prompt and schema are unchanged; intended text only.
// Task 4.6 (R-OF6): every prompt gains HISTORY_TEXT as its own paragraph after the pace one (diffed against 93c9390: nothing else differs; schemas unchanged); intended text only.
// Task 4.8 (R-OF6): runs of more than one agent gain join_event (its manual line, its place in the instant-actions list and the schema's tool list; diffed against c1debc9: nothing else differs); the lone Classic prompt and schema are unchanged; intended text only.
// Task 4.7 (R-OF6): the notebook paragraph becomes NOTEBOOK_TEXT (private, read with read_notebook, never shown by itself); with the old sentence put back every hash is the Task 4.8 pin (checked against 2db7ab0); no resets here, so no lives paragraph; schemas unchanged; intended text only.
// Task 4.9 (R-OF6): runs with the batch tools on (Full and Big) gain build_pattern (its manual line, +487 chars, and the schema's tool list, +16); with build_pattern switched off every hash is the parent's pin (checked against 0d4624b); the Classic prompt and schema are unchanged; intended text only.
// Task 4.10 (R-OF6): Full and Big runs (Company and fun on in those presets) gain NEEDS_TEXT as the paragraph after the actions one (+283 chars; a lone agent's fun-only form +157); with the switch off every hash is the parent's pin (checked against 9ab2033); Classic (switch off) and every schema unchanged; intended text only.
// Task 4.11 (R-OF6): runs of more than one agent gain set_job (its manual line and its place in the instant-actions list, +157 chars; the schema's tool list, +10); with set_job switched off every hash is the parent's pin (checked against 07d5f1a); the lone Classic prompt and schema are unchanged; intended text only.
// Task 4.12 (R-OF6): shorter tool text (a text param unmarked, the TOOLS heading says so once; every line tightened, the relationship tools clearer); diffed against bad43c2: only the heading and tool lines differ; schemas unchanged; intended text only.
// Task 4.12 fix round 1 (R-OF6, Ruling OL): make_soup, sleep, offer_trade and follow say again what must be near or that it walks; chop, the gathering tools' shared sentence, build and sail read as the code works; a number with only a minimum shows it (1+); openers that restated the tool's name are gone; diffed against ac84394: only those tool lines differ; schemas unchanged; intended text only.
// Task 3.4 (R-OF6): each prompt's first paragraph names the agent's own home and every island's houses; the Full pair also gets invite_home and uninvite_home (lines, instant list, schema); intended text only.
// Task 3.6 (R-OF6): pick_up, drop and give take a count; pick_up's line describes the 5-slot bag; give and lend need room in the bag; chop, dig, mine and craft put what you get into your bag; arrange takes 5 to 24; intended text only.
// Task 3.6 fix round 1 (Ruling NO): juggle's line says it juggles 2 or 3 small things from the bag (the last ones got); intended text only.
// Task 3.7 (R-OF6): put_in and take_from (chest, item, count) are on every island with houses, so the Full and Classic prompts gain both lines (schemas gain both names) and the Big prompts' put_in and take_out lines become the new ones; intended text only.
// Task 3.8 (R-OF6): the laws paragraph's trespassing clause and ownership sentences, and invite_home's and uninvite_home's lines, are the owner's rule now (Full and Big prompts; Classic and every schema unchanged); intended text only.
// Task 3.9 (Ruling OE): put_in's line adds 'or it is the chest of a home you share', true for a partner who moved in (Ruling NW); every prompt with put_in, schemas unchanged; intended text only.
// Task 3.9: craft's line and recipe list name the wooden pickaxe, the door and the chest, mine's line gives the wooden pickaxe's 30 s, and place_block's line hangs a door or sets down a chest (Full and Big prompts, where craft is on; Classic and every schema unchanged); intended text only.
// Task 3.10 (R-OF6): the radio tool (walkie-talkies) is on with talk and more than one agent: its manual line, 'radio' in the instant list and in the schema (Full and Big prompts; Classic unchanged); intended text only.
// Lane merge M2 (R-OF6): Stage 3's prompt text (homes, village, bag, chests, laws, radio) and Stage 4's (people, needs, history, lives, notebook, set_job, join_event, build_pattern) together, with Stage 3's tool lines given Task 4.12's shorter words (the 70% manual: 71.9%, Ruling OL); diffed against both parents: only those parts differ; intended text only.
// Lane merge M2, follow-up (R-OF6, Ruling OL): the count param says again that it counts things of the item's kind ("Of its kind; default 1."), paid for by shorter chest, put_in, take_from, pick_up and juggle words; only those tool lines differ; intended text only.
// M2 fix round (R-OF6, Ruling OU): arrange's line says what laying a thing down does (yours become nobody's outside your home, others' stay theirs) and put_in's says a partner who moved in keeps only its own; with those two lines put back every hash is the parent's pin (checked against b19b85e); -2 chars in Full and Big prompts, +6 in Classic; schemas unchanged; intended text only.
// H1 (R-OF6): arrange's line says a thing of yours laid in a home becomes that home's owner's ("Yours become nobody's, in a home its owner's", Ruling CH; not so for a partner who moved in, whose own stay its own in the shared home: only the laws sentence says that, after the fix round) and "2 m ahead of you" for "2 m in front of you"; the laws' ownership sentence says the same of something put down or thrown in someone else's home; only system prompts move (schemas unchanged); with both old sentences put back every hash is the parent's pin (checked against 8efdc11); intended text only.
// H1 fix round (R-OF6, Ruling PA): the laws' ownership sentence adds "unless you live there" (a partner who moved in keeps its own things its own in the shared home, Ruling NW); only system prompts move (schemas unchanged); with the H1 sentence put back every hash is the parent's pin (checked against b8c7be8); intended text only.
// Housekeeping part 2 (R-OF6; H1 item 44, Ruling PA): build, dig and mine say that x,y with no height is the floor under a roof above you (build: "on top (under a roof above you, on its floor)"; dig: "the floor block"; mine: "the floor at x,y"), and arrange's line that a partner who moved in keeps its own ("(yours where you live)"), paid for by shorter words that keep every fact ("held first", build's height param without the default its line gives, post_notice's "notice board", kick's "comes after", "what stood on the block falls"): the manual stays at 19,285 of 19,287 characters (Ruling OL); only system prompts move (schemas unchanged); with the old words put back every hash is the parent's pin (checked against df80070); intended text only.
// Task TR (R-OF6, Ruling PF): new runs are made on world version 3, which has no running track, so build's and smash's lines drop their track words (-41 chars in every Full and Big prompt; the Classic prompt and every schema unchanged); with worldgenVersion 2 put back every hash is the parent's pin (checked against c53a344); intended text only.
// Merge M3 (R-OF6; lanes A and B): housekeeping part 2's tool words and Task TR's version-3 build and smash lines together (build's line is H2's with no running-track words; smash's is TR's); re-pinned by command (task-TR-scripts newpins.ts) on the merged code; with worldgenVersion 2 put back every hash is lane A's pin (56f5cf8), and with H2's old words put back every hash is lane B's pin (0d95c4e); the Classic prompt and every schema unchanged; intended text only.
// Final fix round FX1 (R-OF6; whole-branch review sim m-1, tools M2, M4, M5): the laws' trespassing clause now says going in while nobody who lives there is in, uninvited, or staying after being asked to leave (a guest let in while someone was home may stay on, P9), and the ownership sentence 'What you carry, unless it was someone else's, …' (+54 characters, about 14 tokens, in every Full and Big prompt); take's and chop's lines say bag, not hands (-4); the needs paragraph names only the fun the agent's tools offer (every one on here, so word for word as before); re-pinned by command (task-TR-scripts newpins.ts) on a clean copy of HEAD plus these changes; Full and Big prompts move, the Classic prompt and every schema unchanged; intended text only.
// No trespassing by mistake (2026-11-26, the owner): go_to gains `enter` ("Go in though nobody who lives there is in: trespassing."), paid for by run's "Faster." and "You swim and climb steep ground on your own." (+46 characters in every prompt); schemas unchanged (args are JSON text, Ruling LN); re-pinned by command (task-TR-scripts newpins.ts); intended text only.
export const SMARTER_ON_PROMPTS: [string, string][][] = [
  [
    ['015f347727d8748d447ad48cbae3c9cb17f63b36b90d6a5cbb52a239278c81d4', 'c069597c13cba02440ba859d93258fb710f1e3ed0f874f307953156860e253b1'],
    ['3527a44181d107ea13ecc978a892153b3435362961fdb48e3bdb6380fdaadc19', 'c069597c13cba02440ba859d93258fb710f1e3ed0f874f307953156860e253b1'],
  ],
  [
    ['c70a85738c8fa3d6d746b1c9f490d3868c30d04a841f654f2e5b7b05fc429eab', '9bc36550a11c9ebc4c01bb55f9829d688546d7df9a8a462ef30072710c7fe3ac'],
  ],
  [
    ['47d501a5f7e271899e4ab3d9fb8b111a1559b686bb88908eab675fb4f7250814', '703a9f531c451224764eb3c695e035d4133b2807346bcd80db0cdb6dd8775f84'],
    ['439b633a5fc555de1a0a7cf7376d81dfa22c8c6dd27ab4379249d60572679e46', '8df8c86115e7a3abe980bb0887079de4bdbb7fe3ce1ce4f82c94d3029e39d8f7'],
    ['08b287fd4aa18ba29fc2e54d9095053c1bcd7561125fd4d3454b170b72f2c2a5', '6bf2899507b2166d0f31429fadc66dd8a0224ba00a462a5b3b7acd28efb58650'],
  ],
];

/** The baseline Demo run with Smarter agents on (goal-off.test.ts's pin, ce5e7a6), with `sent` hashed in call order (`pinsInOrder`). */
// Task 1.4: the 'X has failed N times' notice now joins RESULTS when a Demo agent repeats one failure 3 times (throw/pick_up); intended text only.
// Task 1.5: `sent` moves with the mine tool's new line in the system prompt; observations and decisions are unchanged.
// Task 1.8: arrange's description now names logs, planks and stone blocks and the minimum of 4; intended text only.
// Task 1.10: drink's description now says it walks to the water you name first (Full and Big prompts, so `sent` moves too); intended text only.
// Task 1.13: `sent` moves with the new reply paragraph and schema, and the Demo answers' args as JSON text; observations and decisions are unchanged.
// Task 1.13 (Ruling LR): `sent` moves with the params' words in the manual lines; observations and decisions are unchanged.
// Task 1.6: YOU SEE gains one 'flowers (growing)' line where flowers are in sight (it can push the farthest thing out of the 15), and `sent` moves with it and pick_flowers' new line; decisions are unchanged.
// Task 1.7 (fix round 1): place_block's `item` param and manual line are reworded (it also builds with a plank, stone block, log, dirt or sand, from within 3 m); intended text only.
// Stage 2 Task 2.3: staggered turns move observation times (each agent thinks at its own phase; one turn fewer is applied by 1,306 s).
// Stage 2 Task 2.4: busy agents are not asked; prompt says so (walkers, workers and waiters are asked when something happens to them, so fewer turns; `sent` moves with the prompt).
// Stage 2 Task 2.5 (R-OF6): `sent` moves with sleep's new line in the system prompt; decisions and observations are unchanged (these Demo runs never sleep).
// Stage 2 Task 2.6 (R-OF6): thinking back is retired, so `sent` loses the two midnight think-back calls and the Thoughts page in later notebooks; decisions and observations are unchanged.
// Task 4.3 (R-OF6): every observation gains its PEOPLE section (diffed against 7d5d9c5: nothing else differs; decisions and their times unchanged), and `sent` moves with it and go_to's new param words; intended text only.
// Task 4.4 (R-OF6): `sent` moves with note_about in the prompt and schema (diffed against b480f03: nothing else differs); these Demo agents never talk, give or take, so observations and decisions are unchanged.
// Task 4.6 (R-OF6): `sent` moves with HISTORY_TEXT in the prompt, no notebook pasted at a window start, past turns in their short form and the longer window (diffed against 93c9390: nothing else differs); observations and decisions are unchanged.
// Task 4.8 (R-OF6): `sent` moves with join_event in the prompt and schema (diffed against c1debc9: nothing else differs); these Demo agents make no events, so observations and decisions are unchanged.
// Task 4.7 (R-OF6): `sent` moves with NOTEBOOK_TEXT in the prompt; with the old sentence put back it is the Task 4.8 pin (checked against 2db7ab0); no resets here, so no lives paragraph or new-life opening; observations and decisions are unchanged.
// Task 4.9 (R-OF6): `sent` moves with build_pattern in the prompt and schema; with it switched off `sent` is the parent's pin (checked against 0d4624b); these Demo agents make no art, so observations and decisions are unchanged.
// Task 4.10 (R-OF6): the VITALS line gains company and fun, RESULTS a 'You feel lonely.' twice with Smarter on, and `sent` moves with them and NEEDS_TEXT; with the switch off every pin is the parent's (checked against 9ab2033); decisions and their (agent, time) unchanged; intended text only.
// Task 4.11 (R-OF6): `sent` moves with set_job in the prompt and schema; with it switched off every pin is the parent's (checked against 07d5f1a); these Demo agents never say a job, so observations and decisions are unchanged.
// Task 4.12 (R-OF6): `sent` moves with the shorter tool text in the prompt (diffed against bad43c2: only the TOOLS heading and tool lines differ); observations, decisions and schemas are unchanged.
// Task 4.12 fix round 1 (R-OF6, Ruling OL): `sent` moves with those tool lines in the prompt (diffed against ac84394: only they differ); observations, decisions and schemas are unchanged.
// Stage 3 Task 3.2: the Full island's village (world version 2): YOU SEE lists the houses, their doors, beds, chests and nameplates, so the Demo explorers wander differently (more turns); prompts are unchanged.
// Task 3.4 (R-OF6): `sent` moves with the home line, the island words and the invitation tools; nameplates read "Red's house"; and an agent standing in Blue's doorway is no longer in Blue's home (P9), so no trespass there and six turns fewer.
// Task 3.5 (R-OF6): doors read "(door, shut)" or "(door, open)", and YOU SEE leaves out what stands inside a home the agent isn't in and every nameplate and door beyond 3 m (Ruling MU), so the Demo explorers see more of the island and wander differently; prompts are unchanged.
// Task 3.6 (R-OF6): as BASELINE_RUN, and at 675 s Blue, holding 4 things, picks up a fifth (a stick joins its pile) where 'Your hands are full' refused it before, so the run goes on differently (five turns fewer).
// Task 3.6 fix round 1 (Ruling NO): `sent` moves with juggle's new line in the system prompt; observations and decisions are unchanged.
// Task 3.7 (R-OF6): `sent` moves with the put_in and take_from lines, and YOU SEE marks each chest '(common)', '(yours)' or '(Blue's)' with what it holds next to it (': empty'); the same 236 turns, decisions unchanged.
// Task 3.7 fix round 1 (Ruling NV): Blue, outside the Full cabin's north wall at 1,185 s and 1,195 s, no longer sees what the cabin's chest holds through the wall (': empty' gone, so `sent` moves too); the same 236 turns, decisions unchanged.
// Task 3.8 (R-OF6): as BASELINE_RUN, and at 320 s Red picks up a seed Blue let go of outside its home, nobody's now (P7), so no theft, and the run goes on differently (two turns fewer).
// Task 3.9 (Ruling OE): `sent` moves with put_in's new line in the system prompt; observations and decisions are unchanged.
// Task 3.9: `sent` moves with the craft, mine and place_block lines in the system prompt; observations and decisions are unchanged.
// Task 3.8 fix round 1 (Minor 1): Red's pick-ups again of Blue's seed#3, which it stole at 280 s, say 'It belongs to Blue.' too (320 s to 650 s), and at 960 s YOU REMEMBER keeps that line, which now names Blue, in place of a look_around; text only, the same 234 turns.
// Task 3.10 (R-OF6): `sent` moves with the radio tool's line, its name in the instant list and the schema's tool names; observations and decisions are unchanged.
// Lane merge M2 (R-OF6): the same turns as lane B's pin (Stage 3's village drives these Demo runs; Stage 4 moved no decision); observations gain Stage 4's PEOPLE section and company and fun on the VITALS line on Stage 3's village (first observations diffed against both parents: only those differ), and `sent` moves with them and the merged prompt; intended text only.
// Lane merge M2, follow-up (R-OF6, Ruling OL): `sent` moves with those tool lines in the prompt; observations and decisions are unchanged.
// M2 fix round (R-OF6, Ruling OU): `sent` moves with arrange's and put_in's new lines in the prompt; observations and decisions are unchanged.
// Task 4.13 fix round (Ruling OY): `sent` moves with the window, now cut after 40 turns to 20 (was 48 to 24); checked against the old window on this run: all 235 calls have the same system prompt, schema and newest message, 82 the same history and 153 the newest turns of the old one; observations and decisions are unchanged.
// H1 (R-OF6): `sent` moves with arrange's line and the laws' ownership sentence in the prompt; with both old sentences put back it is the parent's pin (checked against 8efdc11); observations and decisions are unchanged.
// H1 fix round (R-OF6, Ruling PA): `sent` moves with the laws' ownership sentence ("unless you live there"); with the H1 sentence put back it is the parent's pin (checked against b8c7be8); observations and decisions are unchanged.
// H1 fix round (Ruling LI's YOU REMEMBER, review half 1 Minor 6): the Demo explorer picks where to walk and which item to take only from the places and agents in sight now, never from a YOU REMEMBER line's, so with Smarter agents on (remembering) it walks and picks differently: 236 decisions (was 234; no walk was ever sent to a remembered line's name); Smarter agents off moves no pin; prompts and schemas unchanged.
// Housekeeping part 2 (R-OF6; H1 item 44, Ruling PA): `sent` moves with those tool lines (build, dig, mine, arrange, craft, make_instrument, chop, post_notice, kick) in the prompt; with the old words put back it is the parent's pin (checked against df80070, with this part's walk-map and floor changes in); observations and decisions are unchanged.
// Task TR (R-OF6, Ruling PF): the Demo run is on world version 3's Full island (no running track, track bridge or their places; the forest, its sticks and the flowers drawn without keeping clear of the track), so the explorers wander differently: 217 turns (was 236), and `sent` moves with that and the build and smash lines; with worldgenVersion 2 put back every pin is the parent's (checked against c53a344); intended.
// Merge M3 (R-OF6; lanes A and B): `sent` moves with both lanes' words in the prompt (H2's tool lines beside the version-3 build and smash lines); decisions (217) and observations are Task TR's, unchanged by H2's walk and floor fixes; with worldgenVersion 2 put back every pin is lane A's (56f5cf8), and with H2's old words put back lane B's (0d95c4e); intended text only.
// Task PV (R-OF6; the owner: agents see the paths): observations from rules 4 show the paths in sight (the mountain trail's line in place of its place's), a building's door side, the height above 2 m and "on the mountain trail", and people no longer push a place or path out of YOU SEE; the Demo explorer walks to the farthest place it sees, so it picks other places and the run has 229 turns (was 217); with the run's rules not passed to the observation every pin is the parent's (checked against be704f8); system prompts and schemas unchanged; intended text only.
// Task PV fix (Ruling LI: recall unchanged): Smarter agents' recall is scored on the observation without Task PV's words, as PEOPLE and UPCOMING are left out, so the memories recalled near a path are the ones recalled before; the same 229 turns; with the run's rules not passed every pin is the parent's (be704f8); intended text only.
// Final fix round FX1 (R-OF6; whole-branch review tools I1, M1): PEOPLE says 'Heard/talked N times' and 'Last heard (…)' for what it kept (talk the viewer overheard counts, as before: only the words changed), and a home's place is named without 'the' ('near home 2', 'last seen at home 1', 'You arrived at home 1.'); `sent` moves with those and the prompt's law and tool words; the same 217 turns, decisions unchanged; re-pinned by command on a clean copy; intended text only.
// Merge M4 (R-OF6; lane A's final fix round FX1 into Task PV): observations and `sent` carry both changes' words (FX1's PEOPLE wording and 'near home 2', PV's paths, door sides and height from rules 4); the same 229 turns as Task PV; re-pinned by command on the merged code; with the run's rules not passed to the observation every pin is lane A's (590565f); intended text only.
// Wider gap (2026-11-22 run, the owner's photo): standing agents keep 0.7 m apart, not 0.4, so the Demo explorers stand a little farther from each other and what they see moves; the same 229 turns; with the gap put back at 0.4 it is the parent's pin (checked on 11c61b3); re-pinned by command (task-TR-scripts newpins.ts).
// No trespassing by mistake (2026-11-26, the owner): a walk that would end in another agent's home while nobody who lives there is in stops at its door ("You're at Blue's door. ..."), so the Demo explorers' pick_up of a thing lying in the other's home and their go_to home 2 end there, no trespass logged, and they decide differently: 231 turns (was 229); `sent` moves with that and go_to's line; with the door stop switched off decisions and observations are the parent's pin (checked against f5a00ba on BASELINE_RUN); re-pinned by command (task-TR-scripts newpins.ts).
export const SMARTER_ON_RUN = {
  decisions: 231,
  observations: 'bc72559427d2dd9e693c4d19d779a0d333bb87604f6a2d12536a0ddcda40db47',
  sent: '2b7ddab57a54dd6f0e990a4bed7d91d4df4b6cfa6b6aa2ba85732ce88f46cb5f',
};

/** The shared goal the goal pins use: everyone survives (Task 8.0i). */
export const PIN_GOAL = { id: 'survive' as const, n: null, place: null, text: null };

/**
 * The baseline setups with that goal, Smarter agents off and on: each agent's system prompt and decision schema, hashed,
 * taken on 1d57b56 before any of Task 8.0d's code.
 */
// Task 1.5: the mine tool's line now names cave rock, x,y,h and the nearest bare block (Full and Big prompts); intended text only.
// Task 1.8: arrange's description now names logs, planks and stone blocks and the minimum of 4; intended text only.
// Task 1.10: drink's description now says it walks to the water you name first (Full and Big prompts, so `sent` moves too); intended text only.
// Task 1.13: the schema is one action shape (tool name + args as JSON text, Ruling LN) and the reply paragraph says args are JSON text; intended change.
// Task 1.13 (Ruling LR): each tool's manual line now gives every param's own words in brackets and an enum's values in full; intended text only.
// Task 1.6: pick_flowers takes `at`, and its line says it walks there first and picked flowers grow back (Full and Big prompts); intended text only.
// Task 1.7 (fix round 1): place_block's `item` param and manual line are reworded (it also builds with a plank, stone block, log, dirt or sand, from within 3 m); intended text only.
// Stage 2 Task 2.4: busy agents are not asked; prompt says so (one sentence after the pace line, and wait's description); intended text only.
// Stage 2 Task 2.5 (R-OF6): sleep loses its hours and its line says it goes to the bed, sleeps until 06:00 at night and naps only when tired (Full and Big prompts; Classic and every schema unchanged); intended text only.
// Task 4.3 (R-OF6): go_to's target param now says an agent's name leads to where you last saw them (+38 chars in every prompt; schemas unchanged); intended text only.
// Task 4.4 (R-OF6): runs of more than one agent gain note_about (its manual line, its place in the instant-actions list and the schema's tool list); the lone Classic prompt and schema are unchanged; intended text only.
// Task 4.6 (R-OF6): every prompt gains HISTORY_TEXT as its own paragraph after the pace one (diffed against 93c9390: nothing else differs; schemas unchanged); intended text only.
// Task 4.8 (R-OF6): runs of more than one agent gain join_event (its manual line, its place in the instant-actions list and the schema's tool list; diffed against c1debc9: nothing else differs); the lone Classic prompt and schema are unchanged; intended text only.
// Task 4.7 (R-OF6): the notebook paragraph becomes NOTEBOOK_TEXT (private, read with read_notebook, never shown by itself); with the old sentence put back every hash is the Task 4.8 pin (checked against 2db7ab0); no resets here, so no lives paragraph; schemas unchanged; intended text only.
// Task 4.9 (R-OF6): runs with the batch tools on (Full and Big) gain build_pattern (its manual line, +487 chars, and the schema's tool list, +16); with build_pattern switched off every hash is the parent's pin (checked against 0d4624b); the Classic prompt and schema are unchanged; intended text only.
// Task 4.10 (R-OF6): Full and Big runs (Company and fun on in those presets) gain NEEDS_TEXT as the paragraph after the actions one (+283 chars; a lone agent's fun-only form +157); with the switch off every hash is the parent's pin (checked against 9ab2033); Classic (switch off) and every schema unchanged; intended text only.
// Task 4.11 (R-OF6): runs of more than one agent gain set_job (its manual line and its place in the instant-actions list, +157 chars; the schema's tool list, +10); with set_job switched off every hash is the parent's pin (checked against 07d5f1a); the lone Classic prompt and schema are unchanged; intended text only.
// Task 4.12 (R-OF6): shorter tool text (a text param unmarked, the TOOLS heading says so once; every line tightened, the relationship tools clearer); diffed against bad43c2: only the heading and tool lines differ; schemas unchanged; intended text only.
// Task 4.12 fix round 1 (R-OF6, Ruling OL): make_soup, sleep, offer_trade and follow say again what must be near or that it walks; chop, the gathering tools' shared sentence, build and sail read as the code works; a number with only a minimum shows it (1+); openers that restated the tool's name are gone; diffed against ac84394: only those tool lines differ; schemas unchanged; intended text only.
// Task 3.4 (R-OF6): each prompt's first paragraph names the agent's own home and every island's houses; the Full pair also gets invite_home and uninvite_home (lines, instant list, schema); intended text only.
// Task 3.6 (R-OF6): pick_up, drop and give take a count; pick_up's line describes the 5-slot bag; give and lend need room in the bag; chop, dig, mine and craft put what you get into your bag; arrange takes 5 to 24; intended text only.
// Task 3.6 fix round 1 (Ruling NO): juggle's line says it juggles 2 or 3 small things from the bag (the last ones got); intended text only.
// Task 3.7 (R-OF6): put_in and take_from (chest, item, count) are on every island with houses, so the Full and Classic prompts gain both lines (schemas gain both names) and the Big prompts' put_in and take_out lines become the new ones; intended text only.
// Task 3.8 (R-OF6): the laws paragraph's trespassing clause and ownership sentences, and invite_home's and uninvite_home's lines, are the owner's rule now (Full and Big prompts; Classic and every schema unchanged); intended text only.
// Task 3.9 (Ruling OE): put_in's line adds 'or it is the chest of a home you share', true for a partner who moved in (Ruling NW); every prompt with put_in, schemas unchanged; intended text only.
// Task 3.9: craft's line and recipe list name the wooden pickaxe, the door and the chest, mine's line gives the wooden pickaxe's 30 s, and place_block's line hangs a door or sets down a chest (Full and Big prompts, where craft is on; Classic and every schema unchanged); intended text only.
// Task 3.10 (R-OF6): the radio tool (walkie-talkies) is on with talk and more than one agent: its manual line, 'radio' in the instant list and in the schema (Full and Big prompts; Classic unchanged); intended text only.
// Lane merge M2 (R-OF6): Stage 3's prompt text (homes, village, bag, chests, laws, radio) and Stage 4's (people, needs, history, lives, notebook, set_job, join_event, build_pattern) together, with Stage 3's tool lines given Task 4.12's shorter words (the 70% manual: 71.9%, Ruling OL); diffed against both parents: only those parts differ; intended text only.
// Lane merge M2, follow-up (R-OF6, Ruling OL): the count param says again that it counts things of the item's kind ("Of its kind; default 1."), paid for by shorter chest, put_in, take_from, pick_up and juggle words; only those tool lines differ; intended text only.
// M2 fix round (R-OF6, Ruling OU): arrange's line says what laying a thing down does (yours become nobody's outside your home, others' stay theirs) and put_in's says a partner who moved in keeps only its own; with those two lines put back every hash is the parent's pin (checked against b19b85e); -2 chars in Full and Big prompts, +6 in Classic; schemas unchanged; intended text only.
// H1 (R-OF6): arrange's line says a thing of yours laid in a home becomes that home's owner's ("Yours become nobody's, in a home its owner's", Ruling CH; not so for a partner who moved in, whose own stay its own in the shared home: only the laws sentence says that, after the fix round) and "2 m ahead of you" for "2 m in front of you"; the laws' ownership sentence says the same of something put down or thrown in someone else's home; only system prompts move (schemas unchanged); with both old sentences put back every hash is the parent's pin (checked against 8efdc11); intended text only.
// H1 fix round (R-OF6, Ruling PA): the laws' ownership sentence adds "unless you live there" (a partner who moved in keeps its own things its own in the shared home, Ruling NW); only system prompts move (schemas unchanged); with the H1 sentence put back every hash is the parent's pin (checked against b8c7be8); intended text only.
// Housekeeping part 2 (R-OF6; H1 item 44, Ruling PA): build, dig and mine say that x,y with no height is the floor under a roof above you (build: "on top (under a roof above you, on its floor)"; dig: "the floor block"; mine: "the floor at x,y"), and arrange's line that a partner who moved in keeps its own ("(yours where you live)"), paid for by shorter words that keep every fact ("held first", build's height param without the default its line gives, post_notice's "notice board", kick's "comes after", "what stood on the block falls"): the manual stays at 19,285 of 19,287 characters (Ruling OL); only system prompts move (schemas unchanged); with the old words put back every hash is the parent's pin (checked against df80070); intended text only.
// Task TR (R-OF6, Ruling PF): new runs are made on world version 3, which has no running track, so build's and smash's lines drop their track words (-41 chars in every Full and Big prompt; the Classic prompt and every schema unchanged); with worldgenVersion 2 put back every hash is the parent's pin (checked against c53a344); intended text only.
// Merge M3 (R-OF6; lanes A and B): housekeeping part 2's tool words and Task TR's version-3 build and smash lines together (build's line is H2's with no running-track words; smash's is TR's); re-pinned by command (task-TR-scripts newpins.ts) on the merged code; with worldgenVersion 2 put back every hash is lane A's pin (56f5cf8), and with H2's old words put back every hash is lane B's pin (0d95c4e); the Classic prompt and every schema unchanged; intended text only.
// Final fix round FX1 (R-OF6; whole-branch review sim m-1, tools M2, M4, M5): the laws' trespassing clause now says going in while nobody who lives there is in, uninvited, or staying after being asked to leave (a guest let in while someone was home may stay on, P9), and the ownership sentence 'What you carry, unless it was someone else's, …' (+54 characters, about 14 tokens, in every Full and Big prompt); take's and chop's lines say bag, not hands (-4); the needs paragraph names only the fun the agent's tools offer (every one on here, so word for word as before); re-pinned by command (task-TR-scripts newpins.ts) on a clean copy of HEAD plus these changes; Full and Big prompts move, the Classic prompt and every schema unchanged; intended text only.
// No trespassing by mistake (2026-11-26, the owner): go_to gains `enter` ("Go in though nobody who lives there is in: trespassing."), paid for by run's "Faster." and "You swim and climb steep ground on your own." (+46 characters in every prompt); schemas unchanged (args are JSON text, Ruling LN); re-pinned by command (task-TR-scripts newpins.ts); intended text only.
export const GOAL_PROMPTS: { smarterOff: [string, string][][]; smarterOn: [string, string][][] } = {
  smarterOff: [
    [
      ['c41aed5fb162dccab4185df0809611a174876d2b5b0ba9e55301bad4eb41f0f0', 'bb9a464e594a95e53d32dd13630af6d88dea6de049d5fb5eedc0180d66297979'],
      ['60ac8bb1bdffa02c36f1a4caab8490748cd66c89c65b12993661321b04edd10b', 'bb9a464e594a95e53d32dd13630af6d88dea6de049d5fb5eedc0180d66297979'],
    ],
    [
      ['2575190526ce4b7fad2e378fe32193281631893f8280e6d13286d25a8eeeb5f6', 'c4cb10f3e5a6206341408314d7539dea3613781fbace9086b7da685bb5dedc40'],
    ],
    [
      ['989a614935704b754a2808a9a1fbd9af860424b73627f3f803f651c21916400c', '5aed61a7abeb4231238950f1133ca07088e41ef74679596429c5ce66abd5e1b0'],
      ['244c73944631e8f9654d7f48d9ec02e7aeb256725b151e941cb836873388827b', '790d61643f9e2ba6a1fe0860b7c62cfbd841566e1285ab0898921ffbfce14fa7'],
      ['15ee35416be4b2fa7828a28f8c2b35d1b0df8b00a63d89005ca3c4abdbae4f5b', '4b867dd3b1ee06a1f2ef1bc9eca9d0e20b329065407a927175384992f38be72f'],
    ],
  ],
  smarterOn: [
    [
      ['9f8b7a426e144d5912440b3ba1ace49e6a42f5fec518adf97aeed4dbab12f006', 'c069597c13cba02440ba859d93258fb710f1e3ed0f874f307953156860e253b1'],
      ['f567a509876616c6c1b9f77061895504b628290e86fdf137e25023b16649ae64', 'c069597c13cba02440ba859d93258fb710f1e3ed0f874f307953156860e253b1'],
    ],
    [
      ['413924988b0fb0ca06f6ea70d57e2ddaafca74bf76439064a0bd2fe4e6ecef93', '9bc36550a11c9ebc4c01bb55f9829d688546d7df9a8a462ef30072710c7fe3ac'],
    ],
    [
      ['174dd2e9df971383618f8fb3d3adc8e2fa562b940dfd83ddd790055eafb32066', '703a9f531c451224764eb3c695e035d4133b2807346bcd80db0cdb6dd8775f84'],
      ['34307c7d1942c6033b2a158b7ab77ea0c0cdff3fb18cef856c696bc6e4c0c1cf', '8df8c86115e7a3abe980bb0887079de4bdbb7fe3ce1ce4f82c94d3029e39d8f7'],
      ['5f548614fb354666fa610cc05efb01a522ca9a9ce93d00660208eeec3a812ca2', '6bf2899507b2166d0f31429fadc66dd8a0224ba00a462a5b3b7acd28efb58650'],
    ],
  ],
};

/** The baseline Demo run with that goal, Smarter agents off and on (1d57b56), with `sent` hashed in call order (`pinsInOrder`). */
// Task 1.4: the 'X has failed N times' notice now joins RESULTS (Demo agents repeat throw/pick_up failures); intended text only.
// Task 1.5: `sent` moves with the mine tool's new line in the system prompt; observations and decisions are unchanged.
// Task 1.8: arrange's description now names logs, planks and stone blocks and the minimum of 4; intended text only.
// Task 1.10: drink's description now says it walks to the water you name first (Full and Big prompts, so `sent` moves too); intended text only.
// Task 1.13: `sent` moves with the new reply paragraph and schema, and the Demo answers' args as JSON text; observations and decisions are unchanged.
// Task 1.13 (Ruling LR): `sent` moves with the params' words in the manual lines; observations and decisions are unchanged.
// Task 1.6: YOU SEE gains one 'flowers (growing)' line where flowers are in sight (it can push the farthest thing out of the 15), and `sent` moves with it and pick_flowers' new line; decisions are unchanged.
// Task 1.7 (fix round 1): place_block's `item` param and manual line are reworded (it also builds with a plank, stone block, log, dirt or sand, from within 3 m); intended text only.
// Stage 2 Task 2.3: staggered turns move observation times (each agent thinks at its own phase; one turn fewer is applied by 1,306 s).
// Stage 2 Task 2.4: busy agents are not asked; prompt says so (walkers, workers and waiters are asked when something happens to them, so fewer turns; `sent` moves with the prompt).
// Stage 2 Task 2.5 (R-OF6): `sent` moves with sleep's new line in the system prompt; decisions and observations are unchanged (these Demo runs never sleep).
// Stage 2 Task 2.6 (R-OF6): with Smarter agents on, `sent` loses the two midnight think-back calls and the Thoughts page in later notebooks (thinking back is retired); decisions, observations and the Smarter-off pin are unchanged.
// Task 4.3 (R-OF6): every observation gains its PEOPLE section (diffed against 7d5d9c5: nothing else differs; decisions and their times unchanged), and `sent` moves with it and go_to's new param words; intended text only.
// Task 4.4 (R-OF6): `sent` moves with note_about in the prompt and schema (diffed against b480f03: nothing else differs); these Demo agents never talk, give or take, so observations and decisions are unchanged.
// Task 4.6 (R-OF6): `sent` moves with HISTORY_TEXT in the prompt, no notebook pasted at a window start, past turns in their short form and the longer window (diffed against 93c9390: nothing else differs); observations and decisions are unchanged.
// Task 4.8 (R-OF6): `sent` moves with join_event in the prompt and schema (diffed against c1debc9: nothing else differs); these Demo agents make no events, so observations and decisions are unchanged.
// Task 4.7 (R-OF6): `sent` moves with NOTEBOOK_TEXT in the prompt; with the old sentence put back it is the Task 4.8 pin (checked against 2db7ab0); no resets here, so no lives paragraph or new-life opening; observations and decisions are unchanged.
// Task 4.9 (R-OF6): `sent` moves with build_pattern in the prompt and schema; with it switched off `sent` is the parent's pin (checked against 0d4624b); these Demo agents make no art, so observations and decisions are unchanged.
// Task 4.10 (R-OF6): the VITALS line gains company and fun, RESULTS a 'You feel lonely.' twice with Smarter on, and `sent` moves with them and NEEDS_TEXT; with the switch off every pin is the parent's (checked against 9ab2033); decisions and their (agent, time) unchanged; intended text only.
// Task 4.11 (R-OF6): `sent` moves with set_job in the prompt and schema; with it switched off every pin is the parent's (checked against 07d5f1a); these Demo agents never say a job, so observations and decisions are unchanged.
// Task 4.12 (R-OF6): `sent` moves with the shorter tool text in the prompt (diffed against bad43c2: only the TOOLS heading and tool lines differ); observations, decisions and schemas are unchanged.
// Task 4.12 fix round 1 (R-OF6, Ruling OL): `sent` moves with those tool lines in the prompt (diffed against ac84394: only they differ); observations, decisions and schemas are unchanged.
// Stage 3 Task 3.2: the Full island's village (world version 2): YOU SEE lists the houses, their doors, beds, chests and nameplates, so the Demo explorers wander differently (more turns); prompts are unchanged.
// Task 3.4 (R-OF6): as BASELINE_RUN and SMARTER_ON_RUN: the home line, the island words, the invitation tools, "Red's house", and (Smarter on) no trespass in Blue's doorway.
// Task 3.5 (R-OF6): as BASELINE_RUN and SMARTER_ON_RUN: door words, and other homes' furniture and far nameplates and doors left out (Ruling MU).
// Task 3.6 (R-OF6): Holding shows piles and the bag's slots, and 'Your hands are full' reads 'Your bag is full'; with Smarter agents on, Blue picks up a fifth thing at 675 s (a stick joins its pile) that full hands refused before, so that run has five turns fewer; `sent` moves with the tool lines.
// Task 3.6 fix round 1 (Ruling NO): `sent` moves with juggle's new line in the system prompt; observations and decisions are unchanged.
// Task 3.7 (R-OF6): `sent` moves with the put_in and take_from lines, and YOU SEE marks each chest '(common)', '(yours)' or '(Blue's)' with what it holds next to it (': empty'); the same 236 turns, decisions unchanged.
// Task 3.7 fix round 1 (Ruling NV): as SMARTER_ON_RUN, with Smarter agents on Blue no longer sees through the cabin's north wall what its chest holds; smarterOff is unchanged.
// Task 3.8 (R-OF6): as BASELINE_RUN and SMARTER_ON_RUN: the laws paragraph, the invitation lines, the trespass lines, a visit that was a trespass, and (Smarter on) a seed nobody owns picked up with no theft.
// Task 3.9 (Ruling OE): `sent` moves with put_in's new line in the system prompt (Smarter agents off and on); observations and decisions are unchanged.
// Task 3.9: `sent` moves with the craft, mine and place_block lines in the system prompt (Smarter agents off and on); observations and decisions are unchanged.
// Task 3.8 fix round 1: as BASELINE_RUN (Minor 4: a lawful guest reads "(a guest)") and SMARTER_ON_RUN (Minor 1: a pick-up again of a stolen thing says whose it is); text only, the same turns.
// Task 3.10 (R-OF6): `sent` moves with the radio tool's line, its name in the instant list and the schema's tool names; Smarter agents off and on; observations and decisions are unchanged.
// Lane merge M2 (R-OF6): the same turns as lane B's pin (Stage 3's village drives these Demo runs; Stage 4 moved no decision); observations gain Stage 4's PEOPLE section and company and fun on the VITALS line on Stage 3's village (first observations diffed against both parents: only those differ), and `sent` moves with them and the merged prompt; intended text only.
// Lane merge M2, follow-up (R-OF6, Ruling OL): `sent` moves with those tool lines in the prompt; observations and decisions are unchanged.
// M2 fix round (R-OF6, Ruling OU): `sent` moves with arrange's and put_in's new lines in the prompt; observations and decisions are unchanged.
// Task 4.13 fix round (Ruling OY): `sent` moves with the window, now cut after 40 turns to 20 (was 48 to 24); checked against the old window on both runs: every call has the same system prompt, schema and newest message, and its history is the old one (82 calls) or its newest turns (155 and 153); observations and decisions are unchanged.
// H1 (R-OF6): `sent` moves with arrange's line and the laws' ownership sentence in the prompt; with both old sentences put back it is the parent's pin (checked against 8efdc11); observations and decisions are unchanged.
// H1 fix round (R-OF6, Ruling PA): `sent` moves with the laws' ownership sentence ("unless you live there"); with the H1 sentence put back it is the parent's pin (checked against b8c7be8); observations and decisions are unchanged.
// H1 fix round (Ruling LI's YOU REMEMBER, review half 1 Minor 6): the Demo explorer picks where to walk and which item to take only from the places and agents in sight now, never from a YOU REMEMBER line's, so with Smarter agents on (remembering), with the goal too, it walks and picks differently: 236 decisions (was 234; no walk was ever sent to a remembered line's name); Smarter agents off moves no pin; prompts and schemas unchanged.
// Housekeeping part 2 (R-OF6; H1 item 44, Ruling PA): `sent` moves with those tool lines (build, dig, mine, arrange, craft, make_instrument, chop, post_notice, kick) in the prompt; with the old words put back it is the parent's pin (checked against df80070, with this part's walk-map and floor changes in); observations and decisions are unchanged.
// Task TR (R-OF6, Ruling PF): the Demo run is on world version 3's Full island (no running track, track bridge or their places; the forest, its sticks and the flowers drawn without keeping clear of the track), so the explorers wander differently: 217 turns (was 236), and `sent` moves with that and the build and smash lines; with worldgenVersion 2 put back every pin is the parent's (checked against c53a344); intended.
// Merge M3 (R-OF6; lanes A and B): `sent` moves with both lanes' words in the prompt (H2's tool lines beside the version-3 build and smash lines); decisions (217) and observations are Task TR's, unchanged by H2's walk and floor fixes; with worldgenVersion 2 put back every pin is lane A's (56f5cf8), and with H2's old words put back lane B's (0d95c4e); intended text only.
// Task PV (R-OF6; the owner: agents see the paths): observations from rules 4 show the paths in sight (the mountain trail's line in place of its place's), a building's door side, the height above 2 m and "on the mountain trail", and people no longer push a place or path out of YOU SEE; the Demo explorer walks to the farthest place it sees, so it picks other places and the run has 229 turns (was 217); with the run's rules not passed to the observation every pin is the parent's (checked against be704f8); system prompts and schemas unchanged; intended text only.
// Task PV fix (Ruling LI: recall unchanged): smarterOn: Smarter agents' recall is scored on the observation without Task PV's words, as PEOPLE and UPCOMING are left out, so the memories recalled near a path are the ones recalled before; the same 229 turns; with the run's rules not passed every pin is the parent's (be704f8); intended text only.
// Final fix round FX1 (R-OF6; whole-branch review tools I1, M1): PEOPLE says 'Heard/talked N times' and 'Last heard (…)' for what it kept (talk the viewer overheard counts, as before: only the words changed), and a home's place is named without 'the' ('near home 2', 'last seen at home 1', 'You arrived at home 1.'); `sent` moves with those and the prompt's law and tool words; the same 217 turns, decisions unchanged; re-pinned by command on a clean copy; intended text only.
// Merge M4 (R-OF6; lane A's final fix round FX1 into Task PV): observations and `sent` carry both changes' words (FX1's PEOPLE wording and 'near home 2', PV's paths, door sides and height from rules 4); the same 229 turns as Task PV; re-pinned by command on the merged code; with the run's rules not passed to the observation every pin is lane A's (590565f); intended text only.
// Wider gap (2026-11-22 run, the owner's photo): standing agents keep 0.7 m apart, not 0.4, so the Demo explorers stand a little farther from each other and what they see moves; the same 229 turns; with the gap put back at 0.4 it is the parent's pin (checked on 11c61b3); re-pinned by command (task-TR-scripts newpins.ts).
// No trespassing by mistake (2026-11-26, the owner): a walk that would end in another agent's home while nobody who lives there is in stops at its door ("You're at Blue's door. ..."), so the Demo explorers' pick_up of a thing lying in the other's home and their go_to home 2 end there, no trespass logged, and they decide differently: 231 turns (was 229); `sent` moves with that and go_to's line; with the door stop switched off decisions and observations are the parent's pin (checked against f5a00ba on BASELINE_RUN); re-pinned by command (task-TR-scripts newpins.ts).
export const GOAL_RUN = {
  smarterOff: { decisions: 231, observations: '772deef2e91e48109fc7528883e2ffa3a9b6aa8ba780f4c2eca707a5c3e1ba33', sent: 'd477cdd08d7cce10f7ce0b26285fdc776de90888fbb5e2ccec6ba58eb4ea5294' },
  smarterOn: { decisions: 231, observations: 'bc72559427d2dd9e693c4d19d779a0d333bb87604f6a2d12536a0ddcda40db47', sent: '662dab0837f69d88e5652b52458e3f71cf2d6f51ba774c3af4e958fe105e560b' },
};

/**
 * The baseline Demo run: the Full island, two explorers, 30-minute days (midnight comes at 1,200 s), sleep and Smarter agents off, run to
 * 1,306 s (the first agent's turn at 1,300 s is applied by 1,305 s; the second's at 1,305 s is asked, not applied). Its
 * events, its provider, and the pins: `pins` (what each agent was sent, agent by agent) to compare with BASELINE_RUN, and
 * `pinsInOrder` (every call in the order made) with the others.
 * `setup` changes the run's setup (Smarter agents, a goal, a switch); unchanged by default.
 */
export async function baselineDemoRun(dir: string, change: AgentChange = same, setup: (c: RunConfig) => RunConfig = (c) => c): Promise<{
  events: RunEvent[]; provider: FakeProvider; decisions: Extract<RunEvent, { type: 'decision' }>[]; pins: typeof BASELINE_RUN; pinsInOrder: typeof BASELINE_RUN;
}> {
  const w = fullWorld(1);
  const cfg: RunConfig = setup({
    ...defaultRunConfig({ ...smarterOff(w), vitals: { ...w.vitals, sleep: false } }), agents: SLOTS.slice(0, 2).map((i) => change(defaultAgent(i, 'fake', 'fake'), i)),
    dayLengthMinutes: 30, paceSeconds: 10, spendingLimitUsd: null, interview: { atEnd: false, custom: [] },
  });
  const store = RunStore.create(dir, cfg);
  const provider = new FakeProvider();
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => provider });
  c.start();
  await runFor(c, 1306, 60_000);
  store.flush();
  const events = store.readEvents();
  const decisions = events.filter((e): e is Extract<RunEvent, { type: 'decision' }> => e.type === 'decision');
  const call = (x: FakeProvider['calls'][number]): unknown[] => [x.agentId, x.system, x.messages, sha(JSON.stringify(x.schema))];
  const sent = ['agent-1', 'agent-2'].flatMap((id) => provider.calls.filter((x) => x.agentId === id).map(call));
  const observations = sha(JSON.stringify(decisions.map((d) => [d.agentId, d.t, d.observation])));
  return {
    events, provider, decisions,
    pins: { decisions: decisions.length, observations, sent: sha(JSON.stringify(sent)) },
    pinsInOrder: { decisions: decisions.length, observations, sent: sha(JSON.stringify(provider.calls.map(call))) },
  };
}

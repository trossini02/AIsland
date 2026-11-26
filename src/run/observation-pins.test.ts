import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import type { RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { RunController, runFor, type Driver } from './controller';
import { baselineSetups, sha } from './offPins';
import { RunStore } from './store';

/**
 * Agents-shared M6 (Task 8.4): the saved checks on what agents see covered one kind of run in full (offPins.ts: a Full
 * island, two Demo explorers). This pins a second: the Big island with police, zombies, prayers, relationships, sexes and
 * Red's three powers (offPins' third setup), run past island midnight with zombies on. The hashes were taken on
 * cb78a03, before any of Task 8.4's code, and checked again after it; offPins.ts itself is unchanged.
 *
 * The observations hash changed with the stuck-walkers fix (bug check F4, Ruling KW, approved by the owner on
 * 2026-11-14): the pinned run contained a stuck walk, in which agent-1 waited 0.18 m from its walk's end from island
 * time 409.9 s. The fix lets it through at 412 s. Was 76e869619ae88178e358758a4aa06e0e39d37662b5ed68bae2571c3556b8ccb4.
 */
// Task 1.4: the 'X has failed N times' notice joins RESULTS when a Demo agent repeats one failure 3 times; intended text only.
// Task 1.6: YOU SEE gains one 'flowers (growing)' line where flowers are in sight (it can push the farthest thing out of the 15); intended text only.
// Stage 2 Task 2.3: staggered turns move observation times (each agent thinks at its own phase; two turns fewer are applied by 1,306 s).
// Stage 2 Task 2.4: busy agents are not asked; prompt says so (walkers, workers and waiters are asked when something happens to them, so fewer turns).
// Stage 2 Task 2.4 fix round 1 (Rulings LZ, MA, MB, MC): a failed call is news, everyone awake is asked at least every 120 s, and only a drop of 5 health is a hurt, so the asks move.
// Task 4.3 (R-OF6): every observation gains its PEOPLE section (diffed against 7d5d9c5: nothing else differs; 350 decisions at the same times); intended text only.
// Task 4.4 (R-OF6): PEOPLE lines now say what the other did with you; here only "Took from you N times" (Demo agents pick up each other's things), on 138 lines (diffed against b480f03: nothing else differs; 350 decisions at the same times); intended text only.
// Task 4.10 (R-OF6): the VITALS line gains company and fun on every observation (diffed with the switch off: nothing else differs; 350 decisions at the same times); intended text only.
// Stage 3 Task 3.3: the Big and Classic villages (world version 2): YOU SEE also lists the buildings' doors and the common chests by the square (new lines in YOU SEE, no new section).
// Task 3.4: nameplates read "Red's house", and seed#2, lying on Red's roof over its east wall (x 4.84 of 4.75–5, h 5.25: its footprint, not its inside), is nobody's, so Blue picking it up is no theft and the run goes on differently.
// Task 3.5 (R-OF6): doors read "(door, shut)" or "(door, open)", and YOU SEE leaves out what stands inside a home the agent isn't in and every nameplate and door beyond 3 m (Ruling MU), so the Demo agents see more of the village and act differently.
// Task 3.5 (review prep): an agent inside a building also sees that building's door, however far (whether it is shut is what keeps zombies out); text only, the same 368 turns.
// Task 3.6 (R-OF6): Holding shows piles and the bag's slots, and 'Your hands are full' reads 'Your bag is full'; the same 368 turns.
// Task 3.7 (R-OF6): YOU SEE marks each chest '(common)', '(yours)' or '(Blue's)', with what it holds when next to it (': empty'); text only, the same 368 turns.
// Task 3.8 (R-OF6): trespass lines say the owner was out, and at 743 s Green picks up a seed Red let go of outside its home, nobody's now (P7), so no theft, and the police run goes on differently (two turns fewer).
// Task 3.8 fix round 1 (Minor 1): Green's and Blue's pick-ups again of Red's seed#2, each already stolen once, say 'It belongs to Red.' too (746.7 s to 1,230 s); text only, the same 366 turns.
// Lane merge M2 (R-OF6): the same 366 turns as lane B's pin; every observation gains Stage 4's PEOPLE section and company and fun on the VITALS line, on Stage 3's village (first observations diffed against both parents: only those differ); intended text only.
// Task TR (R-OF6, Ruling PF): the run is on world version 3's Big island, which has no running track (no "running track" place, and the ground where the arc ran keeps its own bumps), so what the agents see moves; the same 366 turns; with worldgenVersion 2 put back it is the parent's pin (checked against c53a344); intended.
// Task PV (R-OF6; the owner: agents see the paths): YOU SEE shows the paths in sight (the trail's line in place of its place's) and each building's door side, YOU the height above 2 m, and people no longer push a place or path out of YOU SEE; the same 366 turns; with the run's rules not passed to the observation the pin is the parent's (checked against be704f8); intended text only.
// Final fix round FX1 (R-OF6; whole-branch review tools I1, M1): PEOPLE says 'Heard/talked N times' and 'Last heard (…)', and a home's place is named without 'the' ('near home 2'); the same 366 turns; re-pinned by command on a clean copy; intended text only.
// Merge M4 (R-OF6; lane A's final fix round FX1 into Task PV): observations carry both changes' words (FX1's PEOPLE wording and 'near home 2', PV's paths, door sides and height); the same 366 turns; re-pinned by command on the merged code; with the run's rules not passed to the observation it is lane A's pin (590565f); intended text only.
// Wider gap (2026-11-22 run, the owner's photo): standing agents keep 0.7 m apart, not 0.4, so the Demo explorers stand a little farther from each other and what they see moves; the same 366 turns; with the gap put back at 0.4 it is the parent's pin (checked on 11c61b3); re-pinned by command (task-TR-scripts newpins.ts).
// No trespassing by mistake (2026-11-26, the owner): a walk that would end in another agent's home while nobody who lives there is in stops at its door, so the Demo agents decide differently: 350 turns (was 366); with the door stop switched off it is the parent's pin (checked against f5a00ba); re-pinned by command (task-TR-scripts newpins.ts).
const BIG_RUN = {
  decisions: 350,
  observations: '56b7eb3daa94a9f426ed433e2665da90c7f5b01bfab077dba523f76c0c32f787',
};

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-obs-pin-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });

describe('what agents see on a Big police island with zombies and relationships (agents-shared M6)', () => {
  it('a whole Demo run past island midnight: every observation as it was', { timeout: 120_000 }, async () => {
    const big = baselineSetups()[2];
    const w = big.world;
    const cfg: RunConfig = {
      ...big, world: { ...w, vitals: { ...w.vitals, sleep: false } },
      dayLengthMinutes: 30, paceSeconds: 10, spendingLimitUsd: null, interview: { atEnd: false, custom: [] },
    };
    const store = RunStore.create(root, cfg);
    const provider = new FakeProvider();
    const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => provider });
    c.start();
    await runFor(c, 1306, 100_000);
    store.flush();
    const decisions = store.readEvents(['decision']).filter((e): e is Extract<RunEvent, { type: 'decision' }> => e.type === 'decision');
    expect(c.world.t).toBeGreaterThan(1200);                       // past island midnight, with the zombies' night on
    const observations = sha(JSON.stringify(decisions.map((d) => [d.agentId, d.t, d.observation])));
    expect({ decisions: decisions.length, observations }).toEqual(BIG_RUN);
  });
});

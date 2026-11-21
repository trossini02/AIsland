/**
 * How often are the agents asked? node --import tsx scripts/measure-calls.ts [--agents 5] [--island full|big] [--days 1]
 * (`--agents` takes 1 to 10 since Task 3.11.)
 *
 * Runs N fake-villager agents (they walk, forage, wait and sleep) headless on a 30-minute island day with a 10 s pace, and
 * prints the model calls per island day, split into daytime and bedtime. It loads no env file and calls no paid model.
 * Task 2.1 took the numbers with the old scheduler; Task 2.7 takes them again with the new turns.
 */
import { runFakeDays, DAY_MINUTES, PACE_SECONDS } from './fakeRun';
import { AGENT_LIMIT } from '../src/shared/config';
import { countCalls } from '../src/run/callCounts';
import { SimClock } from '../src/sim/clock';

function flag(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

async function main(): Promise<void> {
  const agents = Number(flag('agents', '5'));
  const island = flag('island', 'full');
  const days = Number(flag('days', '1'));
  if (!Number.isInteger(agents) || agents < 1 || agents > AGENT_LIMIT) throw new Error(`--agents takes 1 to ${AGENT_LIMIT}.`);
  if (island !== 'classic' && island !== 'full' && island !== 'big') throw new Error('--island takes classic, full or big.');
  if (!(days > 0)) throw new Error('--days takes a number above 0.');

  const r = await runFakeDays({ agents, island, days });
  const clock = new SimClock(DAY_MINUTES * 60);
  const n = countCalls(r.calls, clock, agents);
  console.log(`${agents} fake villagers, ${island} island, ${days} island day(s) of ${DAY_MINUTES} min, pace ${PACE_SECONDS} s, status ${r.status}`);
  console.log('| measure | value |');
  console.log('|---|---|');
  console.log(`| island days covered (last call) | ${n.islandDays.toFixed(2)} |`);
  console.log(`| calls, total | ${n.total} |`);
  console.log(`| calls per agent per island day | ${n.perAgentPerDay.toFixed(1)} |`);
  console.log(`| calls by day (06:00-18:59) | ${n.day} |`);
  console.log(`| calls at bedtime (19:00-05:59) | ${n.bedtime} |`);
  for (const [purpose, count] of Object.entries(n.byPurpose)) console.log(`| purpose ${purpose} | ${count} |`);
  console.log(`| real seconds the run took | ${r.seconds.toFixed(1)} |`);
}

main().catch((e: unknown) => { console.error(e instanceof Error ? e.message : String(e)); process.exit(1); });

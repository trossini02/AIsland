/**
 * Headless smoke run: npm run smoke -- --provider ollama|openrouter --model <id> --minutes <n>
 *   --island classic|full|big --agents 1 [--limit <usd>]
 * Several agents, each on its own model: --providers a,b --models x,y (one per agent, or one for all).
 * Also: --talk (agents can talk), --reset-every <hours> (resets, at least 0.25), --day-minutes 30|60|180|1440,
 *   --vitals [all|none|hunger,thirst,...] (default: the island's preset), --zombies (zombies at night),
 *   --police <agent> (a police run with that officer, as agent-2 or Blue; default laws only),
 *   --pace <seconds> per decision (5 to 600; default: the app's 10).
 * Stage 7: --money, --relationships, --prayers; --sex agent-1=female,agent-2=male; --powers agent-3=read_mind+sway_mood;
 *   --legal theft,violence (acts made legal); --tools-off kick,juggle; and, repeatable,
 *   --message <seconds>:<all|agent-n>:<text> (sent when the island clock reaches that second; the text may hold colons).
 * Task 8.0h: --smarter (the app's Smarter agents: day plans and remembering), or --smarter plans or remember alone.
 * --list-models <text> prints the provider's model ids that contain the text.
 * Paid runs (any openrouter agent) need --limit and pass the daily ledger check. The API key is read from
 * the environment and is never printed.
 */
import path from 'node:path';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { OllamaProvider } from '../src/agents/providers/ollama';
import { OpenRouterProvider } from '../src/agents/providers/openrouter';
import { AnthropicProvider } from '../src/agents/providers/anthropic';
import type { Provider } from '../src/agents/providers/types';
import { FastDriver, RunController } from '../src/run/controller';
import { RunStore } from '../src/run/store';
import type { RunEvent } from '../src/shared/events';
import { DAILY_CAP_USD, checkBudget, recordThenStop, spendRecorder } from './ledger';
import { lawSummary } from './smokeLaw';

// Some networks take about 1 s to connect; Node gives up on each address after 0.25 s, so model calls failed at random.
setDefaultAutoSelectFamilyAttemptTimeout(3000);
import { smarterSummary } from './smokeSmarter';
import { endOfDaySummary, tokenSummary } from './smokeTurns';
import { type SmokeProvider, parseArgs, parseSmokeOptions, smokeRunConfig, takeDueMessages, unsentMessagesWarning } from './smokeArgs';

const ROOT = path.resolve('.aisland-dev');
const LEDGER = path.join(ROOT, 'paid-ledger.json');
const PLACEHOLDERS = ['<one word>', '<-5 to 5>'];
/** Further than anyone walks between two saved frames: a reset's respawn, not a walk. */
const TELEPORT_M = 5;

const fail = (msg: string): never => { console.error(msg); process.exit(1); };
type Decision = Extract<RunEvent, { type: 'decision' }>;

function makeProvider(id: SmokeProvider): Provider {
  if (id === 'ollama') return new OllamaProvider();
  if (id === 'anthropic') {
    const key = (process.env.ANTHROPIC_API_KEY ?? '').trim();
    if (!key) fail('ANTHROPIC_API_KEY is empty in .env');
    return new AnthropicProvider({ apiKey: key });
  }
  const apiKey = (process.env.OPENROUTER_API_KEY ?? '').trim();
  if (!apiKey) fail('OPENROUTER_API_KEY is empty in .env');
  return new OpenRouterProvider({ apiKey });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args['list-models']) {
    const id = (args.provider ?? args.providers ?? '').split(',')[0];
    if (id !== 'ollama' && id !== 'openrouter' && id !== 'anthropic') fail('Use --provider ollama, openrouter or anthropic.');
    const needle = args['list-models'].toLowerCase();
    for (const m of (await makeProvider(id as SmokeProvider).listModels()).filter((x) => x.id.toLowerCase().includes(needle))) {
      console.log(`${m.id}  in=${m.price?.input ?? '?'} out=${m.price?.output ?? '?'} cache=${m.price?.cacheRead ?? '?'} per M`);
    }
    return;
  }

  const opts = parseSmokeOptions(args);               // a bad flag throws; main's catch prints the message
  const paid = opts.agents.some((a) => a.provider !== 'ollama');
  const today = new Date().toISOString().slice(0, 10);
  if (paid) {
    const limit = opts.limit!;
    const cap = opts.dailyCap ?? DAILY_CAP_USD;
    const budget = checkBudget(LEDGER, today, limit, cap);
    if (!budget.ok) {
      fail(`Refusing to start: $${budget.spentToday.toFixed(2)} already spent today (UTC) plus a limit of $${limit.toFixed(2)} would pass the $${cap.toFixed(2)} daily cap.`);
    }
  }

  const providers = new Map<SmokeProvider, Provider>();       // one per kind: Ollama runs its calls one at a time
  for (const a of opts.agents) if (!providers.has(a.provider)) providers.set(a.provider, makeProvider(a.provider));
  const cfg = smokeRunConfig(opts);
  const store = RunStore.create(path.join(ROOT, 'runs'), cfg);
  const c = new RunController(cfg, {
    store, driver: new FastDriver(), providerFor: (a) => providers.get(a.provider as SmokeProvider)!, lengthSecondsOverride: opts.minutes * 60,
  });

  let seen = 0;
  const decisions: Decision[] = [];
  const startPos = [...c.world.agents.values()].map((a) => ({ id: a.id, x: a.pos.x, y: a.pos.y }));
  const report = (): void => {
    store.flush();
    const events = store.readEvents();
    for (; seen < events.length; seen++) {
      const e = events[seen];
      if (e.type === 'day_plan') console.log(`t=${e.t.toFixed(0)} ${e.agentId} day plan: ${e.blocks.map((b) => `${b.from}-${b.to} ${b.group} at ${b.place}`).join('; ')}`);
      if (e.type !== 'decision') continue;
      decisions.push(e);
      const tools = e.decision?.actions.map((a) => a.tool).join(',') ?? '-';
      const mood = e.decision?.mood ? `${e.decision.mood.word} ${e.decision.mood.pleasant}/${e.decision.mood.strength}` : '-';
      console.log(`t=${e.t.toFixed(0)} ${e.agentId} life=${e.life} mood=${mood} tools=${tools} cost=$${e.costUsd.toFixed(5)} ${(e.latencyMs / 1000).toFixed(1)}s form=${e.format ?? '-'}${e.endOfDay ? ' end-of-day' : ''}${e.repairs ? ` repairs=${e.repairs}` : ''}${e.skipped ? ` SKIPPED (${e.error ?? ''})` : ''}`);
    }
  };

  console.log(`Run folder: ${store.dir}`);
  const realStart = Date.now();
  const recordSpend = paid ? spendRecorder(LEDGER, today, () => c.liveState().costUsd) : () => {};
  const onSignal = (): void => {
    void recordThenStop(recordSpend, () => c.stop()).catch(() => {}).finally(() => process.exit(130));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const pendingMessages = [...opts.messages];
  const sendDue = (): void => {
    for (const m of takeDueMessages(pendingMessages, c.world.t)) {
      const r = c.sendMessage(m.to, m.text);
      console.log(`owner message at t=${c.world.t.toFixed(0)} (due ${m.atSeconds}) to ${m.to}: ${r.ok ? 'ok' : 'FAILED'} - ${r.message}`);
    }
  };
  c.start();
  try {
    let lastReport = 0;
    while (c.status === 'running') {
      await new Promise((r) => setTimeout(r, 250));
      sendDue();
      if (Date.now() - lastReport >= 1000) { lastReport = Date.now(); report(); }
    }
  } finally {
    try { await recordThenStop(recordSpend, () => c.stop()); } finally { report(); }
  }
  const unsent = unsentMessagesWarning(pendingMessages);
  if (unsent) console.warn(unsent);

  const done = decisions.filter((d) => !d.skipped);
  const raws = decisions.filter((d) => PLACEHOLDERS.some((p) => d.raw.includes(p))).length;
  const frames = store.readFrames(0, c.world.t + 1);
  const moved = startPos.map((s) => {
    let len = 0, prev: { x: number; y: number } = s;
    for (const f of frames) {
      const a = f.agents.find((r) => r[0] === s.id);
      if (!a) continue;
      const step = Math.hypot(a[1] - prev.x, a[2] - prev.y);
      if (step < TELEPORT_M) len += step;
      prev = { x: a[1], y: a[2] };
    }
    return `${s.id}=${len.toFixed(1)}m`;
  });
  const events = store.readEvents();
  const counts = new Map<string, number>();
  for (const e of events) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
  const speeches = events.flatMap((e) => (e.type === 'speech' ? [e] : []));
  const actions = events.flatMap((e) => (e.type === 'action' ? [e] : []));
  const lives = Math.max(1, ...events.flatMap((e) => (e.type === 'life_started' ? [e.life] : [])));

  console.log('--- summary ---');
  console.log(`status: ${c.status}${store.meta.pauseReason ? ` (${store.meta.pauseReason}: ${store.meta.pauseMessage})` : ''}`);
  console.log(`sim minutes reached: ${(c.world.t / 60).toFixed(1)}; wall: ${((Date.now() - realStart) / 60000).toFixed(1)} min`);
  const pct = decisions.length ? ((decisions.length - done.length) / decisions.length) * 100 : 0;
  console.log(`decisions: ${decisions.length}, skipped turns: ${decisions.length - done.length} (${pct.toFixed(0)}%)`);
  for (const a of cfg.agents) {
    const mine = decisions.filter((d) => d.agentId === a.id);
    const acts = actions.filter((x) => x.agentId === a.id);
    console.log(`  ${a.name} (${a.provider} ${a.model}): ${mine.length} decisions, ${mine.filter((d) => d.skipped).length} skipped, ${acts.length} actions (${acts.filter((x) => x.ok).length} ok), avg latency ${(mine.reduce((s, d) => s + d.latencyMs, 0) / Math.max(1, mine.length) / 1000).toFixed(1)} s`);
  }
  console.log(`cost: $${store.meta.costUsd.toFixed(5)}`);
  for (const line of tokenSummary(decisions)) console.log(line);
  console.log(`placeholder replies: ${raws}/${decisions.length}`);
  console.log(`speeches: ${speeches.length}, heard by another agent: ${speeches.filter((s) => s.heardBy.length > 0).length}; lives reached: ${lives}`);
  console.log(`events: ${['gesture', 'give', 'notice', 'todo', 'calendar', 'notebook'].map((k) => `${k} ${counts.get(k) ?? 0}`).join(', ')}`);
  console.log(`distance walked: ${moved.join(' ')}`);
  const okActs = (id: string, tool: string): number => actions.filter((x) => x.agentId === id && x.tool === tool && x.ok).length;
  console.log(`survival: ${cfg.agents.map((a) => `${a.name} drank ${okActs(a.id, 'drink')}, ate ${okActs(a.id, 'eat')}, picked ${okActs(a.id, 'pick')}, slept ${okActs(a.id, 'sleep')}`).join('; ')}`);
  const deaths = events.flatMap((e) => (e.type === 'death' ? [`${e.agentId} t=${e.t.toFixed(0)} (${e.cause})`] : []));
  const attacks = events.flatMap((e) => (e.type === 'attack' ? [e] : []));
  console.log(`deaths: ${deaths.length ? deaths.join(', ') : 'none'}; respawns: ${counts.get('respawn') ?? 0}; zombie hits: ${attacks.filter((a) => a.by === 'zombie').length}; hits by agents: ${attacks.filter((a) => a.by !== 'zombie').length}; crimes: ${counts.get('crime') ?? 0}`);
  const world = new Map<string, number>();
  for (const e of events) if (e.type === 'world_event') world.set(e.kind, (world.get(e.kind) ?? 0) + 1);
  console.log(`world events: ${[...world].map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}`);
  console.log(`law: ${cfg.world.law.enforcement}${cfg.world.law.officer ? `, officer ${cfg.agents.find((a) => a.id === cfg.world.law.officer)?.name}` : ''}`);
  for (const line of lawSummary(events, Object.fromEntries(cfg.agents.map((a) => [a.id, a.name])))) console.log(line);
  for (const line of smarterSummary(events, cfg, c.world.t)) console.log(line);
  for (const line of endOfDaySummary(decisions, cfg.agents)) console.log(line);
  console.log(`run folder: ${store.dir}`);
}

main().catch((e: unknown) => { console.error(e instanceof Error ? e.message : String(e)); process.exit(1); });

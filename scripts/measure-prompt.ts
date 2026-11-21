/**
 * What does each call send? node --import tsx scripts/measure-prompt.ts [--write-baseline] [--estimate]
 *
 * Runs fake-villager agents headless (30-minute island days, pace 10, the preset's tools, 1 island day) in the setups big5,
 * big10 and full2, and prints per setup the average characters (and tokens, chars / 4) of the system prompt, the answer
 * schema, the history, the newest message and its sections, and the cache stand-in (read / write / fresh); then the text of
 * the all-on setup's agent-1. With --write-baseline it saves them as src/run/promptSize.baseline.json (Task 4.1: take it
 * before a stage changes the prompt). It loads no env file and calls no paid model. big10 needs ten agent slots and is left
 * out while the app has fewer.
 *
 * With --estimate (Task 4.13) it also checks the cost estimate (src/agents/pricing.ts) against what runs of hours send,
 * in a few minutes: the setups above with Smarter agents off, beside the baseline; then runs of 4 island days with
 * replies as long as a real model's (600 characters), quiet and chatty, measured once each agent's window has been cut
 * (its calls after the first 48), with their calls day by day; the calls and the cost per island day with 2, 5 and 10
 * agents, with the cache's 5-minute limit; five agents against the app the owner ran; Ruling LE's figures worked out from
 * big5 beside the ones pricing.ts holds; the estimate per agent-hour beside the measured cost; and the largest context an
 * Ollama model can be sent beside its num_ctx.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WINDOW } from '../src/agents/mind';
import { ESTIMATE, INTERVIEW_ESTIMATE, REMEMBER_ESTIMATE, estimateRun } from '../src/agents/pricing';
import { OLLAMA_NUM_CTX } from '../src/agents/providers/ollama';
import { OUTPUT_TOKENS } from '../src/agents/providers/types';
import { AGENT_IDS, SMARTER_OFF, type RunConfig } from '../src/shared/config';
import type { PricePerM } from '../src/shared/agentTypes';
import { countCalls } from '../src/run/callCounts';
import {
  CACHE_TTL_S, CLAUDE, GEMMA, LARGEST_NEWEST_MEASURED, METER, REAL_REPLY_TOKENS, SECTION_HEADS, STEADY_SKIP, allOnConfig, callSizes,
  estimateFigures, expireCache, steadyState, summarize, tokensAs, tokensOf, toolText, type CallSize, type SizeSummary, type TokenRatio,
} from '../src/run/promptSize';
import { SimClock } from '../src/sim/clock';
import { DAY_MINUTES, PACE_SECONDS, runFakeDays } from './fakeRun';

const SETUPS: { name: string; agents: number; island: 'full' | 'big' }[] = [
  { name: 'big5', agents: 5, island: 'big' },
  { name: 'big10', agents: 10, island: 'big' },
  { name: 'full2', agents: 2, island: 'full' },
];

const BASELINE = fileURLToPath(new URL('../src/run/promptSize.baseline.json', import.meta.url));
const round = (n: number): number => Math.round(n * 10) / 10;
const smarterOff = (c: RunConfig): RunConfig => ({ ...c, world: { ...c.world, smarter: { ...SMARTER_OFF } } });

function table(name: string, s: SizeSummary): void {
  console.log(`\n${name}: ${s.calls} calls, largest input ${s.maxInputChars} chars (${tokensOf(s.maxInputChars)} tokens)`);
  console.log('| measure | chars | tokens |');
  console.log('|---|---|---|');
  const keys = ['inputChars', 'systemChars', 'schemaChars', 'historyChars', 'historyTurns', 'replyChars', 'newestChars',
    ...SECTION_HEADS, 'readChars', 'writeChars', 'freshChars'];
  for (const k of keys) console.log(`| ${k} | ${round(s.avg[k])} | ${k === 'historyTurns' ? '-' : tokensOf(s.avg[k])} |`);
}

async function main(): Promise<void> {
  const setups: Record<string, SizeSummary> = {};
  for (const s of SETUPS) {
    if (s.agents > AGENT_IDS.length) { console.log(`\n${s.name}: skipped (the app has ${AGENT_IDS.length} agent slots)`); continue; }
    const r = await runFakeDays({ agents: s.agents, island: s.island, days: 1 });
    const sum = summarize(callSizes(r.calls));
    setups[s.name] = { ...sum, avg: Object.fromEntries(Object.entries(sum.avg).map(([k, v]) => [k, round(v)])) };
    table(s.name, sum);
  }
  const allOn = toolText(allOnConfig(), 'agent-1');
  console.log(`\nallOn (agent-1): system ${allOn.systemChars} chars (${tokensOf(allOn.systemChars)} tokens), tool manual ${allOn.manualChars} chars (${tokensOf(allOn.manualChars)}), schema ${allOn.schemaChars} chars (${tokensOf(allOn.schemaChars)}), ${allOn.tools.length} tools`);
  if (process.argv.includes('--write-baseline')) {
    const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
    fs.writeFileSync(BASELINE, JSON.stringify({ commit, setups, allOn }, null, 2) + '\n');
    console.log(`\nWrote ${path.relative(process.cwd(), BASELINE)} (commit ${commit}).`);
  }
  if (process.argv.includes('--estimate')) await estimateCheck(setups, allOn.systemChars);
}

// ---- --estimate (Task 4.13) ----

/**
 * How the Stage 4 start's 4-day rows were measured (Task 4.13, review Minor 6), so a later task can measure an older
 * commit the same way. The 1-day baseline rows read promptSize.baseline.json; the 4-day real-length rows need the old
 * commit's own app with this commit's RealLengthReplies:
 *   1. git archive 6b8e6c7 | tar -x -C <scratch>   (6b8e6c7 = 32485ee, the Stage 4 start, plus Task 4.1's meter)
 *   2. link node_modules, in PowerShell:
 *      New-Item -ItemType Junction -Path <scratch>\node_modules -Target <this repo>\node_modules
 *   3. copy this commit's scripts/fakeRun.ts to <scratch>/scripts/: 6b8e6c7 has no SlotIndex (use 0 | 1 | 2 | 3 | 4), and
 *      its RunController takes cfg where this one takes store.config
 *   4. in <scratch>, run (node --import tsx) a script that does what measure() below does: runFakeDays({ agents, island,
 *      days: 4, replyChars: 600, chatty }), then summarize() of callSizes() without each agent's first 48 calls (6b8e6c7
 *      has no steadyState: filter them by hand)
 *   5. remove only the link: cmd /c rmdir "<scratch>\node_modules". Never rm -rf or Remove-Item -Recurse a folder that
 *      holds a junction: it deletes through it into this folder's packages.
 * The app the owner ran (3a05bdb) also needs the fake villager and an adapter for its old answer schema ported in; the
 * window sweep did that (window-sweep.txt, "How it was measured"; its scripts in Temp\claude\sweep-scratch\tools\). Its
 * figures are TODAY_FULL5 below.
 */

/**
 * The owner's Sonnet price (its runs' card, per million tokens), and what Anthropic charges for writing to the cache:
 * 1.25 times the input price. The estimate itself counts a write as fresh input (Ruling LE).
 */
const OWNER_SONNET: PricePerM = { input: 2, output: 10, cacheRead: 0.1, reasoning: null };
const CACHE_WRITE = 1.25 * OWNER_SONNET.input;
/**
 * The app the owner ran (3a05bdb: a 16-turn window cut to 6, asked every turn), measured as below by the window sweep
 * (window-sweep.txt: full5, 4 island days, 600-character replies, Smarter on, as Claude counts, this script's prices):
 * calls per island day and cost a call. The owner's own runs asked 705 to 900 calls per 5-agent island day; 760 is
 * Task 2.1's first-day count, the ledger's figure.
 */
const TODAY_FULL5 = { quiet: { callsPerDay: 677.4, perCall: 0.00819 }, chatty: { callsPerDay: 677.4, perCall: 0.01105 }, ledgerCallsPerDay: 760 };
/**
 * A Demo call is cheaper than a real one (the Demo world's observations are shorter): the owner's real Sonnet call
 * ($0.0094, Ruling LE) over the Stage 4 start's Demo call as Claude counts ($0.0072). An indication, not a measurement:
 * it divides calls of two app versions.
 */
const DEMO_TO_REAL = 0.0094 / 0.0072;
const ratioText = (r: TokenRatio): string => `${r.label}: the prompt ${r.system}, the rest ${r.rest} chars a token`;
const REAL_REPLY_CHARS = 600;
const DAYS = 4;

interface Measured {
  name: string; agents: number; smarter: boolean; chatty: boolean; steady: CallSize[]; summary: SizeSummary;
  /** Calls per island day, all agents, over the run and day by day; and the share of an agent's turns it was asked on. */
  callsPerDay: number; perDay: number[]; askedShare: number; maxNewest: number; cfg: RunConfig;
  nightSkips: { from: number; to: number }[];
}

async function measure(name: string, agents: number, island: 'full' | 'big', smarter: boolean, chatty: boolean): Promise<Measured> {
  const r = await runFakeDays({ agents, island, days: DAYS, replyChars: REAL_REPLY_CHARS, chatty, patch: smarter ? undefined : smarterOff });
  const sizes = callSizes(r.calls);
  const daySec = DAY_MINUTES * 60;
  const n = countCalls(r.calls, new SimClock(daySec), agents);
  const perDay = Array.from({ length: DAYS }, (_, d) => r.calls.filter((c) => Math.floor(c.t / daySec) === d).length);
  const steady = steadyState(sizes);
  return {
    name, agents, smarter, chatty, steady, summary: summarize(steady), callsPerDay: n.perAgentPerDay * agents, perDay,
    askedShare: n.perAgentPerDay / (daySec / PACE_SECONDS), maxNewest: sizes.reduce((m, s) => Math.max(m, s.newestChars), 0),
    cfg: r.cfg, nightSkips: r.nightSkips,
  };
}

const pct = (now: number, was: number): string => (was > 0 ? `${now >= was ? '+' : ''}${(((now - was) / was) * 100).toFixed(1)}%` : '-');
const usd = (n: number): string => `$${n.toFixed(n < 0.1 ? 4 : 2)}`;

/**
 * What one call costs at the owner's Sonnet price, from a measure's steady averages: the read characters (the prompt, then
 * the history), the written and the fresh ones at `r`'s characters per token, and a real reply out.
 */
const callCost = (avg: Record<string, number>, r: TokenRatio): number => {
  const readTokens = tokensAs(r, Math.min(avg.readChars, avg.systemChars), Math.max(0, avg.readChars - avg.systemChars));
  return (readTokens * OWNER_SONNET.cacheRead! + (avg.writeChars / r.rest) * CACHE_WRITE + (avg.freshChars / r.rest) * OWNER_SONNET.input
    + REAL_REPLY_TOKENS * OWNER_SONNET.output) / 1e6;
};

async function estimateCheck(on: Record<string, SizeSummary>, allOnSystem: number): Promise<void> {
  // 1. The 1-day setups with Smarter agents off, beside the baseline and the default (on).
  const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as { commit: string; setups: Record<string, SizeSummary> };
  const keys = ['inputChars', 'systemChars', 'schemaChars', 'historyChars', 'historyTurns', 'replyChars', 'newestChars',
    ...SECTION_HEADS, 'readChars', 'writeChars', 'freshChars'];
  for (const s of SETUPS) {
    if (s.agents > AGENT_IDS.length || !on[s.name]) continue;
    const off = summarize(callSizes((await runFakeDays({ agents: s.agents, island: s.island, days: 1, patch: smarterOff })).calls));
    const b = base.setups[s.name];
    console.log(`\n${s.name}, 1 island day: baseline (${base.commit}) beside now, Smarter on (the default) and off`);
    console.log('| measure | baseline | on | off | on vs baseline | off vs baseline |');
    console.log('|---|---|---|---|---|---|');
    console.log(`| calls | ${b?.calls ?? '-'} | ${on[s.name].calls} | ${off.calls} | | |`);
    for (const k of keys) {
      const was = b?.avg[k];
      console.log(`| ${k} | ${was === undefined ? '-' : round(was)} | ${round(on[s.name].avg[k])} | ${round(off.avg[k])} | ${was === undefined ? '-' : pct(on[s.name].avg[k], was)} | ${was === undefined ? '-' : pct(off.avg[k], was)} |`);
    }
  }

  // 2. Runs of hours with real-length replies, each agent's calls after its first 48 (past the window's first cut).
  const runs: Measured[] = [];
  for (const smarter of [true, false]) {
    runs.push(await measure(`big5${smarter ? '' : ' off'}`, 5, 'big', smarter, false));
    for (const n of [2, 5, 10]) runs.push(await measure(`full${n}${smarter ? '' : ' off'}`, n, 'full', smarter, false));
  }
  for (const n of [5, 10]) runs.push(await measure(`full${n} chatty`, n, 'full', true, true));
  const full = runs.filter((x) => x.name.startsWith('full'));
  console.log(`\nRuns of ${DAYS} island days, replies of ${REAL_REPLY_CHARS} characters, each agent's calls after its first ${STEADY_SKIP}; window ${WINDOW.maxTurns}/${WINDOW.keepTurns} turns, ${WINDOW.maxChars}/${WINDOW.keepChars} characters (chars; tokens = chars / 4)`);
  console.log('| setup | calls measured | input | system | history | turns | newest | read | write | fresh | largest input | calls per island day | asked on |');
  console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const m of runs) {
    const a = m.summary.avg;
    console.log(`| ${m.name} | ${m.summary.calls} | ${Math.round(a.inputChars)} | ${Math.round(a.systemChars)} | ${Math.round(a.historyChars)} | ${round(a.historyTurns)} | ${Math.round(a.newestChars)} | ${Math.round(a.readChars)} | ${Math.round(a.writeChars)} | ${Math.round(a.freshChars)} | ${m.summary.maxInputChars} | ${round(m.callsPerDay)} | ${(m.askedShare * 100).toFixed(0)}% of turns |`);
  }
  console.log("\nCalls in each island day of the run (all agents; day 1 starts at the run's start)");
  console.log(`| setup | ${Array.from({ length: DAYS }, (_, d) => `day ${d + 1}`).join(' | ')} | over the run |`);
  console.log(`|---|${'---|'.repeat(DAYS)}---|`);
  for (const m of full.filter((x) => x.agents >= 5 && x.smarter)) console.log(`| ${m.name} | ${m.perDay.join(' | ')} | ${round(m.callsPerDay)} a day |`);

  // 3. Calls and cost per island day (30 minutes) and per hour of the run, at the owner's Sonnet price; with the cache's
  //    time limit (a call more than CACHE_TTL_S after the agent's last one writes its whole prefix again).
  const daysPerHour = 60 / DAY_MINUTES;
  console.log(`\nCalls and cost at the owner's Sonnet price (in $${OWNER_SONNET.input}, out $${OWNER_SONNET.output}, cache read $${OWNER_SONNET.cacheRead}, cache write $${CACHE_WRITE} per M), ${REAL_REPLY_TOKENS} tokens out a call`);
  console.log(`(${ratioText(CLAUDE)}; "cache expiry": the calls more than ${CACHE_TTL_S} s after the same agent's last, priced as full writes; counted in run seconds, then in real seconds at speed 1, the skipped nights taken out)`);
  console.log('| setup | calls per island day | per call (chars / 4) | per call (as Claude counts) | per island day | per hour of the run | calls over 300 s (run s / real s) | cache expiry adds per island day (run s / real s) |');
  console.log('|---|---|---|---|---|---|---|---|');
  for (const m of full) {
    const meter = callCost(m.summary.avg, METER), claude = callCost(m.summary.avg, CLAUDE);
    const expired = (skips: { from: number; to: number }[]): CallSize[] => {
      const cold = expireCache(m.steady, CACHE_TTL_S, skips);
      return m.steady.filter((_, i) => cold[i] !== m.steady[i]);
    };
    const late = (skips: { from: number; to: number }[]): number => expired(skips).length;
    // An expired call's read tokens (the prompt as the prompt counts, the history as the rest) are written instead of read.
    const adds = (skips: { from: number; to: number }[]): number => m.callsPerDay * expired(skips).reduce((usd, s) =>
      usd + tokensAs(CLAUDE, Math.min(s.readChars, s.systemChars), Math.max(0, s.readChars - s.systemChars)) * (CACHE_WRITE - OWNER_SONNET.cacheRead!) / 1e6, 0) / m.steady.length;
    const share = (k: number): string => `${k} (${((k / m.steady.length) * 100).toFixed(1)}%)`;
    const day = m.callsPerDay * claude;
    console.log(`| ${m.name} | ${round(m.callsPerDay)} | ${usd(meter)} | ${usd(claude)} | ${usd(m.callsPerDay * meter)} to ${usd(day)} | ${usd(m.callsPerDay * daysPerHour * meter)} to ${usd(day * daysPerHour)} | ${share(late([]))} / ${share(late(m.nightSkips))} | +${usd(adds([]))} (${pct(day + adds([]), day)}) / +${usd(adds(m.nightSkips))} (${pct(day + adds(m.nightSkips), day)}) |`);
  }

  // 4. Against the app the owner ran (the window sweep's today, full5, Smarter on, as Claude counts).
  console.log(`\nfull5 against the app the owner ran (window-sweep.txt's "today": asked every turn, a 16-turn window), ${ratioText(CLAUDE)}`);
  console.log(`| setup | calls per island day | vs today (${TODAY_FULL5.quiet.callsPerDay} / ledger ${TODAY_FULL5.ledgerCallsPerDay}) | per call | vs today | per island day | vs today (at ${TODAY_FULL5.quiet.callsPerDay} / ${TODAY_FULL5.ledgerCallsPerDay} calls) |`);
  console.log('|---|---|---|---|---|---|---|');
  for (const m of full.filter((x) => x.agents === 5 && x.smarter)) {
    const t = m.chatty ? TODAY_FULL5.chatty : TODAY_FULL5.quiet;
    const perCall = callCost(m.summary.avg, CLAUDE), day = m.callsPerDay * perCall;
    console.log(`| ${m.name} | ${round(m.callsPerDay)} | ${pct(m.callsPerDay, t.callsPerDay)} / ${pct(m.callsPerDay, TODAY_FULL5.ledgerCallsPerDay)} | ${usd(perCall)} | ${pct(perCall, t.perCall)} | ${usd(day)} | ${pct(day, t.callsPerDay * t.perCall)} / ${pct(day, TODAY_FULL5.ledgerCallsPerDay * t.perCall)} |`);
  }

  // 5. Ruling LE's figures worked out from big5 (Smarter on, the default), beside the ones the app holds: Ruling LE's and
  //    JM's, kept until the paid check (Task 4.13, review I1 option a), so they differ on purpose.
  const big5 = runs.find((m) => m.name === 'big5')!;
  const fig = estimateFigures(big5.summary.avg);
  const held = { historyIn: ESTIMATE.historyIn, freshIn: ESTIMATE.freshIn, rememberFreshIn: REMEMBER_ESTIMATE.freshIn, interviewFull: INTERVIEW_ESTIMATE.freshIn.full };
  console.log("\nRuling LE's figures (tokens) from big5 with Demo agents, in the meter's unit (chars / 4), beside src/agents/pricing.ts (Ruling LE's and JM's, kept until the paid check)");
  console.log('| figure | Demo-measured now | pricing.ts | pricing.ts against the measure |');
  console.log('|---|---|---|---|');
  for (const k of Object.keys(fig) as (keyof typeof fig)[]) console.log(`| ${k} | ${fig[k]} | ${held[k]} | ${pct(held[k], fig[k])} |`);
  console.log(`| REMEMBER_ESTIMATE.cachedIn | 0 (YOU REMEMBER never joins the history) | ${REMEMBER_ESTIMATE.cachedIn} | |`);

  // 6. The estimate per agent-hour beside what the runs measured (quiet and chatty, as Claude counts, and that times the
  //    Demo-to-real factor).
  console.log(`\nThe estimate per agent and hour of the run (the owner's Sonnet price; middle, and high = ${ESTIMATE.highFactor}x), beside the measured cost (${ratioText(CLAUDE)}) and that x ${DEMO_TO_REAL.toFixed(2)} (Demo to real)`);
  console.log('| setup | estimate middle | high | measured | x Demo to real | middle / measured | high / measured | middle / (x factor) | high / (x factor) |');
  console.log('|---|---|---|---|---|---|---|---|---|');
  for (const m of full) {
    const cfg: RunConfig = { ...m.cfg, lengthHours: null, agents: m.cfg.agents.map((a) => ({ ...a, provider: 'openrouter' })) };
    const e = estimateRun(cfg, Object.fromEntries(cfg.agents.map((a) => [a.id, OWNER_SONNET])));
    const mid = ((e.perHourUsd ?? 0) + (e.remember?.perHourUsd ?? 0) + (e.endOfDay?.perHourUsd ?? 0)) / m.agents;
    const high = mid * ESTIMATE.highFactor;
    const measured = (m.callsPerDay / m.agents) * daysPerHour * callCost(m.summary.avg, CLAUDE);
    const real = measured * DEMO_TO_REAL;
    console.log(`| ${m.name} | ${usd(mid)} | ${usd(high)} | ${usd(measured)} | ${usd(real)} | ${(mid / measured).toFixed(2)} | ${(high / measured).toFixed(2)} | ${(mid / real).toFixed(2)} | ${(high / real).toFixed(2)} |`);
  }

  // 7. The largest context an Ollama model is sent (Ruling FU: num_ctx 32,768 for every Ollama model; Ruling OY's cap).
  const newest = Math.max(...runs.map((m) => m.maxNewest));
  const rest = WINDOW.maxChars + newest;
  console.log(`\nOllama's largest context: the all-on prompt ${allOnSystem} + the window's cap ${WINDOW.maxChars} + the largest newest message measured ${newest} = ${allOnSystem + rest} characters`);
  if (newest > LARGEST_NEWEST_MEASURED) console.log(`- the largest newest message is longer than LARGEST_NEWEST_MEASURED (${LARGEST_NEWEST_MEASURED}) in src/run/promptSize.ts: raise it there and check its Ollama test`);
  console.log(`(${ratioText(GEMMA)})`);
  for (const [label, out] of [['thinking off', OUTPUT_TOKENS.off], ['thinking low', OUTPUT_TOKENS.low], ['thinking medium', OUTPUT_TOKENS.medium]] as const) {
    const tokens = Math.ceil(tokensAs(GEMMA, allOnSystem, rest));
    const need = tokens + out;
    const breakEven = rest / (OLLAMA_NUM_CTX - out - allOnSystem / GEMMA.system);
    console.log(`- ${label} (${out} tokens to write): ${Math.ceil(tokensAs(METER, allOnSystem, rest))} tokens at 4 chars a token; ${tokens} as Gemma counts, ${need} with the reply: ${need <= OLLAMA_NUM_CTX ? `fits ${OLLAMA_NUM_CTX}, ${OLLAMA_NUM_CTX - need} spare` : `over ${OLLAMA_NUM_CTX} by ${need - OLLAMA_NUM_CTX}`}; it fits while the rest holds at least ${breakEven.toFixed(2)} characters a token`);
  }
}

main().catch((e: unknown) => { console.error(e instanceof Error ? e.message : String(e)); process.exit(1); });

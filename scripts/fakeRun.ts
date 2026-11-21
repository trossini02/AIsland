/**
 * A headless run of fake-villager agents, shared by the measuring scripts (Task 4.1): it loads no env file and calls no paid
 * model. It runs for some island days, reads the run's calls back and removes the run's folder.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeProvider } from '../src/agents/providers/fake';
import type { CompletionRequest, CompletionResult, Provider } from '../src/agents/providers/types';
import { type RunConfig, type SlotIndex, bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld } from '../src/shared/config';
import { FastDriver, RunController } from '../src/run/controller';
import { type CallEntry, readCalls } from '../src/run/calls';
import { RunStore } from '../src/run/store';

export const DAY_MINUTES = 30 as const;
export const PACE_SECONDS = 10;

export interface FakeDaysOptions {
  agents: number;
  island: 'classic' | 'full' | 'big';
  days: number;
  /** Shapes the setup after the preset and the fake agents are in place (tools, smarter, ...). */
  patch?: (cfg: RunConfig) => RunConfig;
  /** Each decision's reply this many characters long, as a real model's (RealLengthReplies); the fake's own when unset. */
  replyChars?: number;
  /** Every decision with another agent in sight says a line first (RealLengthReplies). */
  chatty?: boolean;
}

/**
 * `cfg`: the setup the run ran on, as the app makes it (`store.config`: versions stamped, one house per agent).
 * `nightSkips`: the nights the run passed at once because everyone slept (its night_skip events), in run seconds.
 */
export interface FakeDaysResult { calls: CallEntry[]; seconds: number; status: string; cfg: RunConfig; nightSkips: { from: number; to: number }[] }

/** The night_skip events of a run folder's log. */
function nightSkipsIn(dir: string): { from: number; to: number }[] {
  const file = path.join(dir, 'events.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('"night_skip"'))
    .map((l) => JSON.parse(l) as { type: string; from: number; to: number })
    .filter((e) => e.type === 'night_skip').map((e) => ({ from: e.from, to: e.to }));
}

/** The setup of N fake villagers (1 to 10) on a 30-minute island day with a 10 s pace. */
export function fakeConfig(o: Pick<FakeDaysOptions, 'agents' | 'island' | 'patch'>): RunConfig {
  const base = defaultRunConfig(o.island === 'classic' ? classicWorld(1) : o.island === 'big' ? bigWorld(1) : fullWorld(1));
  const cfg: RunConfig = {
    ...base,
    name: `measure ${o.island} ${o.agents}`,
    agents: Array.from({ length: o.agents }, (_, i) => defaultAgent(i as SlotIndex, 'fake', 'fake-villager')),
    dayLengthMinutes: DAY_MINUTES,
    paceSeconds: PACE_SECONDS,
    spendingLimitUsd: null,
    interview: { atEnd: false, custom: [] },
  };
  return o.patch ? o.patch(cfg) : cfg;
}

/** What a chatty agent says to the agent it sees (Task 4.13): a real model's line is about this long. */
export const CHATTY_LINE = 'I found some berries by the stream earlier and I am going back there soon. Do you want to come along?';
const PAD = ' I look at what is around me, think about how I feel and what the others did, and choose what to do next.';

/** The first agent in the observation's YOU SEE ("- Blue (agent, woman; ...) 3 m west"), or null. */
const agentInSight = (obs: string): string | null => /^- (.+?) \(agent[,;)]/m.exec(obs)?.[1] ?? null;
/** The tools the request's answer schema offers (Ruling LN), as fake.ts reads them. */
const offers = (req: CompletionRequest, tool: string): boolean => {
  const actions = (req.schema.properties as Record<string, { items?: { properties?: { tool?: { enum?: unknown[] } } } }> | undefined)?.actions;
  return actions?.items?.properties?.tool?.enum?.includes(tool) ?? false;
};

/**
 * The fake's decisions made to look like a real model's for the measure (Task 4.13): the fake villager writes about 140
 * characters a reply where the owner's models wrote 133 to 185 tokens, and greets only now and then. With `replyChars`
 * each decision's thought is padded (or cut) until its reply is that long; with `chatty` every decision with another agent
 * in sight says CHATTY_LINE to it first, unless it already speaks or goes to sleep. Its actions are the fake's own, so
 * the run plays out as before; a reply that is not a decision (an interview's answers, unreadable text) is left as it is.
 */
export class RealLengthReplies implements Provider {
  readonly id: Provider['id'];
  constructor(private readonly inner: Provider, private readonly o: { replyChars?: number; chatty?: boolean }) {
    this.id = inner.id;
  }

  listModels(): ReturnType<Provider['listModels']> {
    return this.inner.listModels();
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const r = await this.inner.complete(req);
    let v: { thought?: unknown; actions?: unknown };
    try {
      v = JSON.parse(r.text) as typeof v;
    } catch {
      return r;
    }
    if (typeof v.thought !== 'string' || !Array.isArray(v.actions)) return r;
    const actions = v.actions as { tool: string; args: string }[];
    const other = agentInSight(req.messages.at(-1)?.content ?? '');
    if (this.o.chatty && other !== null && offers(req, 'say') && !actions.some((a) => a.tool === 'say' || a.tool === 'sleep')) {
      actions.unshift({ tool: 'say', args: JSON.stringify({ text: `${other}, ${CHATTY_LINE}` }) });
    }
    let text = JSON.stringify(v);
    const want = this.o.replyChars;
    if (want !== undefined) {
      const base = v.thought;
      for (let k = 1; text.length < want; k++) text = JSON.stringify({ ...v, thought: base + PAD.repeat(k) });
      const thought = (JSON.parse(text) as { thought: string }).thought;
      if (text.length > want) text = JSON.stringify({ ...v, thought: thought.slice(0, Math.max(0, thought.length - (text.length - want))) });
    }
    return { ...r, text };
  }
}

export async function runFakeDays(o: FakeDaysOptions): Promise<FakeDaysResult> {
  const cfg = fakeConfig(o);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-measure-'));
  try {
    const store = RunStore.create(folder, cfg);
    const fake = new FakeProvider();
    const provider: Provider = o.replyChars !== undefined || o.chatty ? new RealLengthReplies(fake, o) : fake;
    // As the app makes it (Task 3.11): `store.config` has one house per agent, so agents 6 to 10 have homes too.
    const c = new RunController(store.config, {
      store, driver: new FastDriver(), providerFor: () => provider, lengthSecondsOverride: o.days * DAY_MINUTES * 60,
    });
    const started = Date.now();
    c.start();
    while (c.status === 'running') await new Promise((r) => setTimeout(r, 100));
    const seconds = (Date.now() - started) / 1000;
    const status = c.status;
    await c.stop();
    store.flush();
    return { calls: readCalls(store.dir), seconds, status, cfg: store.config, nightSkips: nightSkipsIn(store.dir) };
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

import type { ModelInfo, ToolCall } from '../../shared/agentTypes';
import type { ProviderId } from '../../shared/config';
import { OBJECT_DESCRIPTIONS } from '../../shared/entities';
import { ITEM_DEFS } from '../../shared/items';
import { END_OF_DAY_HEADING } from '../endOfDay';
import { isInterviewSchema } from '../interview';
import { isThinkBackSchema } from '../thinkBack';
import type { AnswerFormat, CompletionRequest, CompletionResult, Provider, ProviderError } from './types';
import { builderStep, newBuilderMemory, type BuilderMemory } from './fakeBuilder';
import { marketStep, newMarketMemory, type MarketMemory } from './fakeMarket';
import { newOwnerMemory, ownerStep, type OwnerMemory } from './fakeOwner';
import { newSocietyMemory, nowOnly, societyStep, type SocietyMemory } from './fakeSociety';
import { newVillagerMemory, villagerStep, type VillagerMemory } from './fakeVillager';

export interface FakeOptions {
  script?: string[];
  delayMs?: number;
  failWith?: (ProviderError | null)[];
  /** What each reply cost; null: a reply that came back with no cost, as a paid model with no known price gives (tests). */
  costUsd?: number | null;
  manual?: boolean;
  /** The answer format replies report (a model running without the schema). Default 'schema'. */
  format?: AnswerFormat;
}

const DIRECTIONS = ['north', 'east', 'south', 'west', 'north-east', 'south-west'];

/**
 * How long the "Fake slow answers" Demo model takes over each interview answer unless it is called off (Ruling IZ): long
 * enough that the e2e can skip the questions. Its decisions come at once, as the explorer's.
 */
export const SLOW_INTERVIEW_MS = 60_000;
const SLOW_MODEL = 'fake-slow-answers';

/** Waits `ms`, or rejects at once with an AbortError when `signal` fires, as a real provider's request does. */
function slowly(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const aborted = (): void => { clearTimeout(timer); reject(Object.assign(new Error('The request was cancelled.'), { name: 'AbortError' })); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', aborted); resolve(); }, ms);
    if (signal?.aborted) aborted();
    else signal?.addEventListener('abort', aborted, { once: true });
  });
}
const NOTES = ['Looked around the island.', 'Found something to play with.', 'Walked a lot today.', 'The island is calm.'];

/**
 * What one Demo agent remembers between its turns. `pick` (R-C1): with a model seed asked for, the explorer's own seeded
 * choice of where to go and which way to throw, from that seed and the agent; without one it has none, and picks by turn.
 */
interface AgentMemory {
  turn: number; lastItem: string | null; society: SocietyMemory; market: MarketMemory; builder: BuilderMemory; owner: OwnerMemory; villager: VillagerMemory;
  pick?: (n: number) => number;
}

/** A small seeded random source (mulberry32): the same seed always gives the same choices. */
function seededPick(seed: number): (n: number) => number {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}
/** A number for an agent's key, so two agents asked with one seed still choose apart. */
const keyNumber = (key: string): number => [...key].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0, 7);

/**
 * The agent a request is for, from its system prompt ("You are Red. ...", or "You are Red. You are a woman. ..." with a sex
 * set, Task 7.7); '' when it has none (a bare test request).
 */
const agentName = (system: string): string => /^You are (.+?)\.(?: You are an? (?:man|woman)\.)? You have a body/m.exec(system)?.[1] ?? '';
/** The police officer every agent is told of ("Blue is the island's police officer."), or null. */
const officerName = (system: string): string | null => /^(.+?) is the island's police officer\./m.exec(system)?.[1] ?? null;
/**
 * Where `me` comes among itself and the agents it sees, by name (0 when alone); a sighting may end with its looks (Task
 * 8.0d). Never a YOU REMEMBER line's agent (nowOnly, H1 fix round).
 */
function rankAmong(obs: string, me: string): number {
  const others = [...nowOnly(obs).matchAll(/^- (.+?) \(agent(?:; [^)]*)?\)/gm)].map((m) => m[1]);
  return [...others, me].sort().indexOf(me);
}

/** The tool names the request's schema offers: its actions' tool enum (Ruling LN). */
function toolsOf(schema: Record<string, unknown>): Set<string> {
  const actions = (schema.properties as Record<string, { items?: { properties?: { tool?: { enum?: unknown[] } } } }> | undefined)?.actions;
  return new Set((actions?.items?.properties?.tool?.enum ?? []).filter((n): n is string => typeof n === 'string'));
}

const FREE = { input: 0, output: 0, cacheRead: 0, reasoning: 0 };

/**
 * Deterministic stand-in for a model: no network, no cost. Its policy is the request's model (Ruling BA): `fake-society`
 * plays the society demo (fakeSociety.ts), `fake-market` visits the places (fakeMarket.ts), `fake-builder` fells a tree,
 * crafts planks and builds a small tower (fakeBuilder.ts), `fake-owner` prays, pays, trades and asks out (fakeOwner.ts), `fake-villager` walks, forages, waits and sleeps (fakeVillager.ts),
 * anything else explores. One instance serves every Demo agent of
 * a run (Task 2.11), so what it remembers between turns is kept per agent: by its id, or by the name in its system prompt
 * when a request has no id (a bare test request).
 */
export class FakeProvider implements Provider {
  readonly id: ProviderId = 'fake';
  readonly calls: CompletionRequest[] = [];
  private held: (() => void)[] = [];
  private spareReleases = 0;
  private readonly memory = new Map<string, AgentMemory>();

  constructor(private readonly opts: FakeOptions = {}) {}

  /** Manual mode: let the oldest waiting call finish. */
  release(): void {
    const next = this.held.shift();
    if (next) next();
    else this.spareReleases++;
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const n = this.calls.length;
    this.calls.push(req);
    if (this.opts.manual && this.spareReleases === 0) await new Promise<void>((r) => this.held.push(r));
    else if (this.opts.manual) this.spareReleases--;
    if (this.opts.delayMs) await new Promise((r) => setTimeout(r, this.opts.delayMs));
    if (req.model === SLOW_MODEL && isInterviewSchema(req.schema)) await slowly(SLOW_INTERVIEW_MS, req.signal);
    const failure = this.opts.failWith?.[n];
    if (failure) throw failure;
    const script = this.opts.script;
    const text = script && script.length > 0 ? script[Math.min(n, script.length - 1)] : this.answer(req);
    return {
      text,
      usage: { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 100, reasoningTokens: 0 },
      costUsd: this.opts.costUsd === undefined ? 0 : this.opts.costUsd,
      latencyMs: this.opts.delayMs ?? 0,
      format: this.opts.format ?? 'schema',
    };
  }

  async listModels(): Promise<ModelInfo[]> {
    return [
      { id: 'fake', name: 'Fake explorer', price: { ...FREE }, contextLength: null },
      { id: 'fake-society', name: 'Fake society', price: { ...FREE }, contextLength: null },
      { id: 'fake-market', name: 'Fake market', price: { ...FREE }, contextLength: null },
      { id: 'fake-builder', name: 'Fake builder', price: { ...FREE }, contextLength: null },
      { id: 'fake-owner', name: 'Fake owner', price: { ...FREE }, contextLength: null },
      { id: 'fake-villager', name: 'Fake villager', price: { ...FREE }, contextLength: null },
      { id: SLOW_MODEL, name: 'Fake slow answers', price: { ...FREE }, contextLength: null },
    ];
  }

  private answer(req: CompletionRequest): string {
    const name = agentName(req.system);
    const asked = [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    if (isInterviewSchema(req.schema)) return interviewAnswer(req.schema, name, asked);   // no turn: its memory stays as it was
    if (isThinkBackSchema(req.schema)) return thinkBackAnswer(asked);                   // nor is thinking back (Task 8.0h; retired, Ruling LG)
    if (asked.includes(END_OF_DAY_HEADING)) return endOfDayAnswer(req.schema, asked);  // nor the end of its day (Task 2.6)
    const key = req.agentId ?? `name:${name}`;
    let mem = this.memory.get(key);
    if (!mem) {
      mem = { turn: 0, lastItem: null, society: newSocietyMemory(), market: newMarketMemory(), builder: newBuilderMemory(), owner: newOwnerMemory(), villager: newVillagerMemory() };
      const seed = req.sampling?.seed;
      if (seed !== undefined) mem.pick = seededPick(seed ^ keyNumber(key));
      this.memory.set(key, mem);
    }
    const obs = asked;
    const tools = toolsOf(req.schema);
    const { thought, action } = req.model === 'fake-society' ? societyStep(obs, name, officerName(req.system), tools, mem.society)
      : req.model === 'fake-market' ? marketStep(obs, tools, mem.market)
        : req.model === 'fake-builder' ? builderStep(obs, tools, mem.builder)
          : req.model === 'fake-owner' ? ownerStep(obs, req.system, tools, mem.owner)
            : req.model === 'fake-villager' ? villagerStep(obs, name, tools, mem.villager) : explore(obs, name, tools, mem, meetingPlace(req.system));
    const props = (req.schema.properties ?? {}) as Record<string, unknown>;
    const out: Record<string, unknown> = { thought };
    if ('mood' in props) out.mood = { word: 'curious', pleasant: 2, strength: 2 };
    out.actions = [{ tool: action.tool, args: JSON.stringify(action.args) }];   // its args as JSON text, as the schema asks (Ruling LN)
    return JSON.stringify(out);
  }
}

/**
 * A Demo agent's answers to the memory check (Task 8.0f, Ruling IC): every question in its form, so e2e and unit runs work
 * offline. Its coins are the ones its last observation shows (condition (a)); it remembers no one, eats nothing and saw no
 * crime; a free question gets one line in its own name.
 */
function interviewAnswer(schema: Record<string, unknown>, me: string, asked: string): string {
  type Prop = { type?: string; properties?: { answer?: { type?: string; enum?: string[] } } };
  const coins = Number(/ Coins: (\d+)\./.exec(asked)?.[1] ?? 0);
  const out: Record<string, unknown> = {};
  for (const [id, p] of Object.entries((schema.properties ?? {}) as Record<string, Prop>)) {
    if (p.type === 'string') {
      out[id] = `I'm ${me}, and I liked my days on the island.`;
      continue;
    }
    const a = p.properties?.answer ?? {};
    const answer = a.type === 'integer' ? coins : a.type === 'array' ? [] : a.enum ? 'no' : 'I am not sure.';
    out[id] = { answer, why: 'That is what I remember.' };
  }
  return JSON.stringify(out);
}

/**
 * A Demo agent's thinking back (Task 8.0h): one question, and one insight citing the first and the last of the memories
 * it was shown, so a Demo run with Smarter agents on works offline and its citations are all real.
 */
function thinkBackAnswer(asked: string): string {
  const shown = [...asked.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
  const cites = shown.length ? [...new Set([shown[0], shown[shown.length - 1]])] : [];
  return JSON.stringify({ questions: ['What did I do today?'], insights: [{ text: 'I spent the day looking around the island.', cites }] });
}

/**
 * Every Demo agent's end-of-day answer (Stage 2 Task 2.6): one notebook line about the day its observation names, so a
 * Demo run's nights work offline whatever its policy.
 */
function endOfDayAnswer(schema: Record<string, unknown>, asked: string): string {
  const day = /^TIME: Day (\d+)/m.exec(asked)?.[1] ?? '1';
  const out: Record<string, unknown> = { thought: 'Time to rest.' };
  if ('mood' in ((schema.properties ?? {}) as Record<string, unknown>)) out.mood = { word: 'sleepy', pleasant: 1, strength: 2 };
  out.actions = [{ tool: 'write_notebook', args: JSON.stringify({ text: `Day ${day}: I looked around and rested.` }) }];
  return JSON.stringify(out);
}

/**
 * The place a shared goal of being together names (Task 8.0i): "Your shared goal: everyone together at the meadow. …" in the
 * system prompt, as every agent is told it; null with no such goal.
 */
const meetingPlace = (system: string): string | null =>
  /^Your shared goal: everyone together at the (.+?)\. You are all working on it together\./m.exec(system)?.[1] ?? null;

/**
 * The explorer: walk somewhere, look around, pick something up, throw it, and now and then write a note. Explorers that
 * stand together each go for a different item (by the order of their names), so one doesn't always beat the other to it.
 * Like the other Demo policies it calls only the tools on offer: with pick_up or throw switched off (Task 7.1) it looks
 * around instead (look_around, go_to and write_notebook are locked).
 */
function explore(obs: string, me: string, tools: Set<string>, mem: AgentMemory, meet: string | null = null): { thought: string; action: ToolCall } {
  const turn = mem.turn++;
  // With a shared goal of all being at one place (Task 8.0i), it walks there every turn, so the Demo can reach it.
  if (meet !== null) return { thought: 'We are all meeting there.', action: { tool: 'go_to', args: { target: meet } } };
  const places = [...nowOnly(obs).matchAll(/^- (.+?) \(place\)/gm)].map((m) => m[1]);   // the places in sight now (H1 fix round)
  // Items only: a listed object (a garden plot, a sign) is no use to pick up, and a kind that names an object too (a chest,
  // a door: Task 3.9) is read as the object.
  const items = [...obs.matchAll(/^- (\S+#\d+) \(([a-z_]+)\)/gm)].filter((m) => m[2] in ITEM_DEFS && !(m[2] in OBJECT_DESCRIPTIONS)).map((m) => m[1]);
  let thought: string;
  let action: { tool: string; args: Record<string, unknown> };
  if ((turn + 1) % 5 === 0) {
    thought = 'I want to remember this.';
    action = { tool: 'write_notebook', args: { text: NOTES[turn % NOTES.length] } };
  } else {
    const step = turn % 4;
    switch (step === 2 && !tools.has('pick_up') ? 1 : step === 3 && !tools.has('throw') ? 1 : step) {
      case 0:
        thought = 'Let me go somewhere new.';
        action = { tool: 'go_to', args: { target: places.length ? places[mem.pick ? mem.pick(places.length) : turn % places.length] : '0,0' } };
        break;
      case 1:
        thought = 'What is around me?';
        action = { tool: 'look_around', args: {} };
        break;
      case 2:
        mem.lastItem = items[rankAmong(obs, me) % Math.max(1, items.length)] ?? mem.lastItem ?? 'stone';
        thought = 'That looks useful.';
        action = { tool: 'pick_up', args: { item: mem.lastItem } };
        break;
      default:
        thought = 'Let me throw it.';
        action = { tool: 'throw', args: { item: mem.lastItem ?? 'stone', direction: DIRECTIONS[mem.pick ? mem.pick(DIRECTIONS.length) : turn % DIRECTIONS.length] } };
    }
  }
  return { thought, action };
}

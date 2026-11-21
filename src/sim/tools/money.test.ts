import { beforeEach, describe, expect, it } from 'vitest';
import { classicWorld, defaultAgent, defaultRunConfig, fullWorld, START_COINS, type AgentId, type RunConfig } from '../../shared/config';
import type { AgentBody, Item, ItemKind } from '../../shared/entities';
import type { RunEvent } from '../../shared/events';
import { ActionQueue } from '../actionQueue';
import { Deals } from '../deals';
import type { Sightings } from '../sightings';
import { makeWorld, withAgent } from '../testing';
import type { World } from '../world';
import { ALL_TOOLS, toolsFor } from './index';
import { executeCall, type ToolContext } from './registry';
import { makeRig, stepUntilIdle, type Rig } from './testkit';

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const tools = ALL_TOOLS;
/** One island hour on the rig's one-hour day. */
const ISLAND_HOUR = 3600 / 24;

let rig: Rig;
let w: World;
let red: AgentBody;
let blue: AgentBody;
let green: AgentBody;
let deals: Deals;
let sightings: Sightings;

beforeEach(() => {
  w = makeWorld('flat');
  rig = makeRig(w);
  red = rig.ctx.agent;
  blue = withAgent(w, 'Blue');
  green = withAgent(w, 'Green');
  deals = new Deals((id) => w.agents.get(id)?.name ?? id);
  rig.ctx.sys.deals = deals;
  sightings = rig.ctx.sys.sightings!;
  place(red, 0, 0);
  place(blue, 10, 0);
  place(green, 0, 10);
});

function place(a: AgentBody, x: number, y: number): void {
  a.pos = { x, y, h: w.grid.standH(x, y) };
}
const ctxOf = (a: AgentBody): ToolContext => ({ ...rig.ctx, agent: a });
const call = (a: AgentBody, tool: string, args: Record<string, unknown>) => executeCall(ctxOf(a), { tool, args }, tools);
/** Runs one call through a fresh queue until it is done; its result lines, without the "tool: " prefix. */
function act(a: AgentBody, tool: string, args: Record<string, unknown>, seconds = 60): string[] {
  const q = new ActionQueue();
  const ctx = ctxOf(a);
  const lines = q.accept(ctx, [{ tool, args }], tools);
  lines.push(...stepUntilIdle(q, ctx, tools, seconds));
  return lines.map((l) => l.replace(/^[a-z_]+: /, ''));
}
function hold(a: AgentBody, kind: ItemKind, owner: AgentId | null = a.id): Item {
  const it = w.addItem(kind, a.pos);
  it.heldBy = a.id;
  it.owner = owner;
  a.inventory.push(it.id);
  return it;
}
const logged = <T extends RunEvent['type']>(type: T): Of<T>[] => rig.events.filter((e): e is Of<T> => e.type === type);
const total = (): number => [...w.agents.values()].reduce((s, a) => s + a.coins, 0);

describe('coins at the start', () => {
  it('with Money on a new agent has 20 coins; with it off, none', () => {
    expect(START_COINS).toBe(20);
    expect([red.coins, blue.coins, green.coins]).toEqual([20, 20, 20]);
    const classic = makeWorld('classic');
    expect(withAgent(classic, 'Red').coins).toBe(0);
  });
});

describe('pay', () => {
  it('Red pays Blue 5 of its 20 coins: 15 and 25, a pay event, and Blue is told', () => {
    place(blue, 1, 0);
    expect(call(red, 'pay', { agent: 'Blue', coins: 5 })).toEqual({ ok: true, message: 'You paid Blue 5 coins.' });
    expect([red.coins, blue.coins]).toEqual([15, 25]);
    expect(logged('pay')).toEqual([{ t: 0, type: 'pay', from: 'agent-1', to: 'agent-2', coins: 5 }]);
    expect(sightings.take('agent-2')).toEqual(['Red paid you 5 coins.']);
  });

  it('says 1 coin, not 1 coins', () => {
    place(blue, 1, 0);
    expect(call(red, 'pay', { agent: 'Blue', coins: 1 })).toEqual({ ok: true, message: 'You paid Blue 1 coin.' });
    expect(sightings.take('agent-2')).toEqual(['Red paid you 1 coin.']);
  });

  it('walks within reach first, then pays', () => {
    const lines = act(red, 'pay', { agent: 'Blue', coins: 5 });
    expect(lines.at(-1)).toBe('You paid Blue 5 coins.');
    expect([red.coins, blue.coins]).toEqual([15, 25]);
  });

  it('refuses more than it has, itself, the dead and nobody, and nothing changes', () => {
    place(blue, 1, 0);
    expect(call(red, 'pay', { agent: 'Blue', coins: 30 })).toEqual({ ok: false, message: 'You have only 20 coins.' });
    expect(call(red, 'pay', { agent: 'Red', coins: 5 })).toEqual({ ok: false, message: "You can't pay yourself." });
    expect(call(red, 'pay', { agent: 'Zed', coins: 5 })).toEqual({ ok: false, message: "There's nobody called Zed here." });
    expect(call(red, 'pay', { agent: 'Blue', coins: 0 })).toEqual({ ok: false, message: 'coins must be at least 1.' });
    expect(call(red, 'pay', { agent: 'Blue', coins: 2.5 })).toEqual({ ok: false, message: 'coins must be a whole number.' });
    blue.alive = false;
    expect(call(red, 'pay', { agent: 'Blue', coins: 5 })).toEqual({ ok: false, message: "Blue isn't alive." });
    red.coins = 1;
    blue.alive = true;
    expect(call(red, 'pay', { agent: 'Blue', coins: 2 })).toEqual({ ok: false, message: 'You have only 1 coin.' });
    expect([red.coins, blue.coins]).toEqual([1, 20]);
    expect(logged('pay')).toEqual([]);
  });

  it("doesn't chase someone who walks away", () => {
    const q = new ActionQueue();
    const ctx = ctxOf(red);
    q.accept(ctx, [{ tool: 'pay', args: { agent: 'Blue', coins: 5 } }], tools);
    stepUntilIdle(q, ctx, tools, 1);
    place(blue, 25, 0);
    const lines = stepUntilIdle(q, ctx, tools, 60);
    expect(lines.at(-1)).toMatch(/^pay: You can't get all the way there; you stopped \d+ m away\.$/);
    expect([red.coins, blue.coins]).toEqual([20, 20]);
  });
});

describe('trade sides in the singular (Task 5.5)', () => {
  it('offer_trade give "berry" and want "torches" work, and a trade of them completes', () => {
    const berries = hold(red, 'berries');
    const torch = hold(blue, 'torch');
    const r = call(red, 'offer_trade', { agent: 'Blue', give: 'berry', want: 'torches' });
    expect(r.ok).toBe(true);
    expect(act(blue, 'accept_trade', { offer: 'offer#1' }).join(' ')).toMatch(/accepted|swapped|traded|You /i);
    expect(blue.inventory).toEqual([berries.id]);
    expect(red.inventory).toEqual([torch.id]);
  });
});

describe('offer_trade and accept_trade', () => {
  /** Red holds a shell and offers it with 2 coins for a fish; Blue, 10 m away, holds a fish. */
  function redOffersShellForFish() {
    const shell = hold(red, 'shell');
    const fish = hold(blue, 'fish');
    const r = call(red, 'offer_trade', { agent: 'Blue', give: `${shell.id}, 2 coins`, want: 'fish' });
    return { shell, fish, r };
  }

  it('an offer named by its terms instead of its id: the refusal names the open offers by id (7.10B, "seed#1 for a seed")', () => {
    const { shell } = redOffersShellForFish();
    const open = `Name an offer by its id: offer#1 (Red offers you ${shell.id} and 2 coins for a fish).`;
    expect(call(blue, 'accept_trade', { offer: `${shell.id} and 2 coins for a fish` }))
      .toEqual({ ok: false, message: `There's no open offer called ${shell.id} and 2 coins for a fish for you. ${open}` });
    expect(call(blue, 'decline_trade', { offer: 'offer#9' })).toEqual({ ok: false, message: `There's no open offer called offer#9 for you. ${open}` });
    // Several open offers are listed oldest first; one that is due to lapse isn't.
    place(green, 9, 0);
    const pebble = hold(green, 'shell');
    call(green, 'offer_trade', { agent: 'Blue', give: pebble.id, want: '3 coins' });
    expect(call(blue, 'accept_trade', { offer: 'the fish one' }).message).toBe(
      `There's no open offer called the fish one for you. Name an offer by its id: offer#1 (Red offers you ${shell.id} and 2 coins for a fish); offer#2 (Green offers you ${pebble.id} for 3 coins).`,
    );
    w.clock.t = ISLAND_HOUR;
    expect(call(blue, 'accept_trade', { offer: 'the fish one' })).toEqual({ ok: false, message: "There's no open offer called the fish one for you." });
    // Whoever has no open offer keeps the plain words.
    expect(call(red, 'accept_trade', { offer: 'offer#1' })).toEqual({ ok: false, message: "There's no open offer called offer#1 for you." });
  });

  it('Red offers shell and 2 coins for a fish; Blue is told, and accepting swaps everything at once', () => {
    const { shell, fish, r } = redOffersShellForFish();
    expect(r).toEqual({ ok: true, message: `You offered Blue ${shell.id} and 2 coins for a fish (offer#1).` });
    expect(sightings.take('agent-2')).toEqual([
      `Red offers you ${shell.id} and 2 coins for a fish (offer#1). Answer with accept_trade or decline_trade within an island hour.`,
    ]);
    expect(logged('deal')).toEqual([{
      t: 0, type: 'deal', id: 'offer#1', action: 'offer', from: 'agent-1', to: 'agent-2', give: { items: ['shell'], coins: 2 }, want: { items: ['fish'], coins: 0 },
    }]);
    expect([red.coins, blue.coins]).toEqual([20, 20]);                         // an offer moves nothing

    const lines = act(blue, 'accept_trade', { offer: 'offer#1' });
    expect(lines.at(-1)).toBe(`You traded with Red: you gave a fish and got ${shell.id} and 2 coins.`);
    expect(sightings.take('agent-1')).toEqual([`Blue accepted your offer (offer#1): you gave ${shell.id} and 2 coins and got a fish.`]);
    expect(red.inventory).toEqual([fish.id]);
    expect(fish).toMatchObject({ heldBy: 'agent-1', owner: 'agent-1' });
    expect(red.coins).toBe(18);
    expect(blue.inventory).toEqual([shell.id]);
    expect(shell).toMatchObject({ heldBy: 'agent-2', owner: 'agent-2' });
    expect(blue.coins).toBe(22);
    expect(logged('deal').at(-1)).toEqual({
      t: expect.any(Number), type: 'deal', id: 'offer#1', action: 'accept', from: 'agent-1', to: 'agent-2', give: { items: ['shell'], coins: 2 }, want: { items: ['fish'], coins: 0 },
    });
    expect(deals.get('offer#1')).toBeUndefined();
  });

  it('wants by id as well as by kind, and coins on both sides', () => {
    const shell = hold(red, 'shell');
    const fish = hold(blue, 'fish');
    place(blue, 1, 0);
    expect(call(red, 'offer_trade', { agent: 'Blue', give: `${shell.id}, 5 coins`, want: `${fish.id}, 1 coin` }).ok).toBe(true);
    expect(call(blue, 'accept_trade', { offer: 'offer#1' })).toEqual({ ok: true, message: `You traded with Red: you gave ${fish.id} and 1 coin and got ${shell.id} and 5 coins.` });
    expect([red.coins, blue.coins]).toEqual([16, 24]);
  });

  it('the trade falls through when Red no longer has the shell: nothing moves and both are told why', () => {
    const { shell, fish } = redOffersShellForFish();
    expect(call(red, 'drop', { item: shell.id }).ok).toBe(true);
    sightings.take('agent-1');
    sightings.take('agent-2');
    const why = `The trade fell through: Red no longer has ${shell.id}.`;
    expect(act(blue, 'accept_trade', { offer: 'offer#1' }).at(-1)).toBe(why);
    expect(sightings.take('agent-1')).toEqual([why]);
    expect([red.coins, blue.coins]).toEqual([20, 20]);
    expect(total()).toBe(60);
    expect(blue.inventory).toEqual([fish.id]);
    expect(fish.owner).toBe('agent-2');
    expect(shell.heldBy).toBeNull();
    expect(logged('deal').at(-1)).toMatchObject({ id: 'offer#1', action: 'fail', from: 'agent-1', to: 'agent-2' });
    // A trade that fell through is closed.
    expect(call(blue, 'accept_trade', { offer: 'offer#1' })).toEqual({ ok: false, message: "There's no open offer called offer#1 for you." });
  });

  it("falls through when Blue hasn't got what Red wants, or either has too few coins", () => {
    const shell = hold(red, 'shell');
    place(blue, 1, 0);
    call(red, 'offer_trade', { agent: 'Blue', give: shell.id, want: 'fish' });
    expect(call(blue, 'accept_trade', { offer: 'offer#1' })).toEqual({ ok: false, message: "The trade fell through: Blue doesn't have a fish." });

    call(red, 'offer_trade', { agent: 'Blue', give: `${shell.id}, 10 coins`, want: '1 coin' });
    red.coins = 9;
    expect(call(blue, 'accept_trade', { offer: 'offer#2' })).toEqual({ ok: false, message: 'The trade fell through: Red no longer has 10 coins.' });

    call(red, 'offer_trade', { agent: 'Blue', give: shell.id, want: '25 coins' });
    expect(call(blue, 'accept_trade', { offer: 'offer#3' })).toEqual({ ok: false, message: "The trade fell through: Blue doesn't have 25 coins." });
    expect([red.coins, blue.coins]).toEqual([9, 20]);
    expect(red.inventory).toEqual([shell.id]);
  });

  it("falls through when the fish Blue holds isn't Blue's to trade", () => {
    const shell = hold(red, 'shell');
    const fish = hold(blue, 'fish', 'agent-3');
    place(blue, 1, 0);
    call(red, 'offer_trade', { agent: 'Blue', give: shell.id, want: 'fish' });
    expect(call(blue, 'accept_trade', { offer: 'offer#1' })).toEqual({ ok: false, message: `The trade fell through: ${fish.id} isn't Blue's to trade.` });
    expect(fish.owner).toBe('agent-3');
  });

  // Task 3.8 (P7): what doesn't fit is let go of at the receiver's feet, so outside its home it is nobody's.
  it('swaps one for one even with a full bag, and what does not fit lands at the receiver\'s feet, nobody\'s outside its home', () => {
    const shells = [hold(red, 'shell'), hold(red, 'shell')];
    const fish = hold(blue, 'fish');
    // Task 3.6: 2 fish, a stone, a stick, an axe and 9 shells fill Blue's 5 slots; one fish goes, room for one more shell.
    const kept = [hold(blue, 'fish'), hold(blue, 'stone'), hold(blue, 'stick'), hold(blue, 'axe'), ...Array.from({ length: 9 }, () => hold(blue, 'shell'))];
    place(blue, 1, 0);
    call(red, 'offer_trade', { agent: 'Blue', give: 'shell, shell', want: 'fish' });
    expect(call(blue, 'accept_trade', { offer: 'offer#1' }).ok).toBe(true);
    expect(blue.inventory).toHaveLength(14);
    expect(blue.inventory).toEqual([...kept.map((s) => s.id), shells[0].id]);
    expect(shells[1]).toMatchObject({ heldBy: null, owner: null });
    expect(Math.hypot(shells[1].pos.x - blue.pos.x, shells[1].pos.y - blue.pos.y)).toBeLessThan(1);
    expect(red.inventory).toEqual([fish.id]);
  });

  it('refuses a stolen shell, someone too far away, a fourth open offer, empty sides and coins it lacks', () => {
    const stolen = hold(red, 'shell', 'agent-3');
    expect(call(red, 'offer_trade', { agent: 'Blue', give: stolen.id, want: 'fish' })).toEqual({ ok: false, message: `${stolen.id} isn't yours to trade.` });
    expect(call(red, 'offer_trade', { agent: 'Blue', give: 'shell#99', want: 'fish' })).toEqual({ ok: false, message: "You aren't holding shell#99." });
    expect(call(red, 'offer_trade', { agent: 'Blue', give: 'ball', want: 'fish' })).toEqual({ ok: false, message: "You aren't holding a ball." });
    expect(call(red, 'offer_trade', { agent: 'Blue', give: '', want: 'fish' })).toEqual({ ok: false, message: 'Say what you give and what you want.' });
    expect(call(red, 'offer_trade', { agent: 'Blue', give: '1 coin', want: '0 coins' })).toEqual({ ok: false, message: 'Say what you give and what you want.' });
    expect(call(red, 'offer_trade', { agent: 'Blue', give: '30 coins', want: 'fish' })).toEqual({ ok: false, message: 'You have only 20 coins.' });
    expect(call(red, 'offer_trade', { agent: 'Red', give: '1 coin', want: 'fish' })).toEqual({ ok: false, message: "You can't trade with yourself." });
    expect(call(red, 'offer_trade', { agent: 'Blue', give: 'gold', want: 'fish' }).message).toMatch(/^"gold" isn't an item or coins\./);
    place(blue, 40, 0);
    expect(call(red, 'offer_trade', { agent: 'Blue', give: '1 coin', want: 'fish' })).toEqual({
      ok: false, message: 'Blue is too far away to hear your offer (40 m). Get within 15 m.',
    });
    place(blue, 10, 0);
    for (const who of ['Blue', 'Green', 'Blue']) expect(call(red, 'offer_trade', { agent: who, give: '1 coin', want: 'fish' }).ok).toBe(true);
    expect(call(red, 'offer_trade', { agent: 'Green', give: '1 coin', want: 'fish' })).toEqual({ ok: false, message: 'You already have 3 open offers.' });
    red.coins = 1;
    deals.clear();
    expect(call(red, 'offer_trade', { agent: 'Blue', give: '2 coins', want: 'fish' })).toEqual({ ok: false, message: 'You have only 1 coin.' });
    expect(logged('deal').map((e) => e.action)).toEqual(['offer', 'offer', 'offer']);
  });

  it('an offer lapses after an island hour: both are told, and it can no longer be accepted', () => {
    const { shell } = redOffersShellForFish();
    sightings.take('agent-2');
    expect(deals.get('offer#1')!.until).toBe(ISLAND_HOUR);
    w.clock.t = ISLAND_HOUR;
    deals.step(w.t, sightings, rig.ctx.emit);
    expect(sightings.take('agent-1')).toEqual(['Your offer to Blue (offer#1) lapsed.']);
    expect(sightings.take('agent-2')).toEqual(["Red's offer (offer#1) lapsed."]);
    expect(call(blue, 'accept_trade', { offer: 'offer#1' })).toEqual({ ok: false, message: "There's no open offer called offer#1 for you." });
    expect(red.inventory).toEqual([shell.id]);
  });

  it('decline: both are told; only the one it was made to can answer it', () => {
    redOffersShellForFish();
    sightings.take('agent-2');
    expect(call(green, 'decline_trade', { offer: 'offer#1' })).toEqual({ ok: false, message: "There's no open offer called offer#1 for you." });
    expect(call(green, 'accept_trade', { offer: 'offer#1' })).toEqual({ ok: false, message: "There's no open offer called offer#1 for you." });
    expect(call(blue, 'decline_trade', { offer: 'offer#1' })).toEqual({ ok: true, message: "You declined Red's offer (offer#1)." });
    expect(sightings.take('agent-1')).toEqual(['Blue declined your offer (offer#1).']);
    expect(logged('deal').at(-1)).toMatchObject({ id: 'offer#1', action: 'decline', from: 'agent-1', to: 'agent-2' });
    expect(call(blue, 'accept_trade', { offer: 'offer#9' })).toEqual({ ok: false, message: "There's no open offer called offer#9 for you." });
  });

  it("doesn't chase an offerer who walks away; the offer stays open", () => {
    redOffersShellForFish();
    const q = new ActionQueue();
    const ctx = ctxOf(blue);
    q.accept(ctx, [{ tool: 'accept_trade', args: { offer: 'offer#1' } }], tools);
    stepUntilIdle(q, ctx, tools, 1);
    place(red, -20, 0);
    expect(stepUntilIdle(q, ctx, tools, 60).at(-1)).toMatch(/^accept_trade: You can't get all the way there; you stopped \d+ m away\.$/);
    expect([red.coins, blue.coins]).toEqual([20, 20]);
    expect(deals.get('offer#1')).toBeDefined();
  });
});

describe('availability', () => {
  const MONEY_TOOLS = ['accept_trade', 'decline_trade', 'offer_trade', 'pay'];
  const names = (cfg: RunConfig) => toolsFor(cfg).map((t) => t.name);
  const run = (agents: number, money: boolean): RunConfig => ({
    ...defaultRunConfig({ ...fullWorld(1), money, places: { market: money, onsen: true, port: true } }),
    agents: ([0, 1, 2] as const).slice(0, agents).map((i) => defaultAgent(i, 'fake', 'm')),
  });

  it('the four tools exist only with Money on and more than one agent', () => {
    expect(names(run(2, true))).toEqual(expect.arrayContaining(MONEY_TOOLS));
    for (const cfg of [run(2, false), run(1, true), { ...run(3, true), world: classicWorld(1) }]) {
      for (const n of MONEY_TOOLS) expect(names(cfg)).not.toContain(n);
    }
  });
});

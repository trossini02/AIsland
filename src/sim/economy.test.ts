import { beforeEach, describe, expect, it } from 'vitest';
import { classicWorld, defaultRunConfig, fullWorld } from '../shared/config';
import type { AgentId } from '../shared/config';
import type { Item, ItemKind } from '../shared/entities';
import { MARKET_PRICES } from './economy';
import { makeWorld, withAgent } from './testing';
import { ALL_TOOLS, toolsFor } from './tools/index';
import { executeCall } from './tools/registry';
import { makeRig, stepUntilIdle, type Rig } from './tools/testkit';

const tools = ALL_TOOLS;
let rig: Rig;
beforeEach(() => {
  rig = makeRig(makeWorld('full'));
  rig.ctx.agent.coins = 0;                // these tests count from an empty purse (Money on starts every agent with 20)
});

const call = (tool: string, args: Record<string, unknown> = {}) => executeCall(rig.ctx, { tool, args }, tools);
const act = (tool: string, args: Record<string, unknown> = {}, seconds = 120): string => {
  const lines = rig.q.accept(rig.ctx, [{ tool, args }], tools);
  lines.push(...stepUntilIdle(rig.q, rig.ctx, tools, seconds));
  return lines.join('\n');
};
const hold = (kind: ItemKind, owner: AgentId | null = 'agent-1'): Item => {
  const { world, agent } = rig.ctx;
  const it = world.addItem(kind, agent.pos);
  it.heldBy = agent.id;
  it.owner = owner;
  agent.inventory.push(it.id);
  return it;
};
const atCounter = (): void => {
  const { world, agent } = rig.ctx;
  agent.pos = { x: 20.5, y: 15.5, h: world.grid.standH(20.5, 15.5) };
};
const coins = () => rig.ctx.agent.coins;
const total = () => [...rig.ctx.world.agents.values()].reduce((s, a) => s + a.coins, 0);
const trades = () => rig.events.filter((e) => e.type === 'trade');

describe('sell', () => {
  it('pays the price, removes the item and emits a trade event', () => {
    atCounter();
    const shell = hold('shell');
    const r = call('sell', { item: 'shell' });
    expect(r).toEqual({ ok: true, message: 'You sold shell for 2 coins.' });
    expect(coins()).toBe(2);
    expect(rig.ctx.world.items.has(shell.id)).toBe(false);
    expect(rig.ctx.agent.inventory).toEqual([]);
    expect(trades()).toEqual([{ t: 0, type: 'trade', agentId: 'agent-1', side: 'sell', itemKind: 'shell', coins: 2 }]);
  });

  it('sells by id, and every sellable kind pays its listed price', () => {
    atCounter();
    for (const [kind, price] of Object.entries(MARKET_PRICES.sell)) {
      const before = coins();
      const it = hold(kind as ItemKind);
      expect(call('sell', { item: it.id }).ok).toBe(true);
      expect(coins() - before).toBe(price);
    }
  });

  it('says 1 coin for an item worth 1, and asks which item when none is named', () => {
    atCounter();
    hold('berries');
    expect(call('sell', { item: 'berries' })).toEqual({ ok: true, message: 'You sold berries for 1 coin.' });
    expect(call('sell', { item: '' })).toEqual({ ok: false, message: 'Say which item to sell.' });
    expect(call('sell', { item: '   ' })).toEqual({ ok: false, message: 'Say which item to sell.' });
    expect(coins()).toBe(1);
  });

  it('refuses an item that is not held, and nothing changes', () => {
    atCounter();
    const r = call('sell', { item: 'shell' });
    expect(r).toEqual({ ok: false, message: "You aren't holding shell." });
    expect(coins()).toBe(0);
    expect(trades()).toEqual([]);
  });

  it("refuses what the market doesn't buy, and says what it does buy and for how much (Task 5.4B)", () => {
    atCounter();
    const shoes = hold('running_shoes');
    expect(call('sell', { item: 'running_shoes' })).toEqual({
      ok: false,
      message: "The market doesn't buy running shoes. It buys: shell (2 coins), fish (3 coins), cooked fish (4 coins), berries (1 coin), "
        + 'vegetable (3 coins), mushroom (1 coin), stick (1 coin), stone (1 coin), block (1 coin), log (3 coins), plank (1 coin), stone block (2 coins), '
        + 'pearl (10 coins).',
    });
    expect(rig.ctx.world.items.has(shoes.id)).toBe(true);
    expect(coins()).toBe(0);
  });

  it("buys only the seller's own things (Ruling EL)", () => {
    atCounter();
    const blue = withAgent(rig.ctx.world, 'Blue');
    const stolen = hold('shell', blue.id);
    const r = call('sell', { item: stolen.id });
    expect(r).toEqual({ ok: false, message: "The shell is Blue's. The market buys only your own things." });
    expect(coins()).toBe(0);
    expect(rig.ctx.world.items.has(stolen.id)).toBe(true);
    expect(stolen.owner).toBe(blue.id);
    expect(trades()).toEqual([]);
  });

  it('buys something nobody owns', () => {
    atCounter();
    hold('stick', null);
    expect(call('sell', { item: 'stick' }).ok).toBe(true);
    expect(coins()).toBe(1);
  });

  it('walks to the counter first, then sells', () => {
    const { world, agent } = rig.ctx;
    agent.pos = { x: 14, y: 15.5, h: world.grid.standH(14, 15.5) };
    hold('fish');
    const out = act('sell', { item: 'fish' });
    expect(out).toContain('You sold fish for 3 coins.');
    expect(coins()).toBe(3);
    expect(Math.hypot(agent.pos.x - 22, agent.pos.y - 15.5)).toBeLessThanOrEqual(3.05);
  });

  it('checks again on arrival: an item that is gone by then is not sold', () => {
    const { world, agent } = rig.ctx;
    agent.pos = { x: 14, y: 15.5, h: world.grid.standH(14, 15.5) };
    const it = hold('fish');
    rig.q.accept(rig.ctx, [{ tool: 'sell', args: { item: 'fish' } }], tools);
    agent.inventory = [];
    it.heldBy = null;
    const out = stepUntilIdle(rig.q, rig.ctx, tools, 120).join('\n');
    expect(out).toContain("You aren't holding");
    expect(coins()).toBe(0);
  });

  it('refuses plainly when the run has no market counter', () => {
    for (const o of [...rig.ctx.world.objects.values()]) if (o.kind === 'market_counter') rig.ctx.world.objects.delete(o.id);
    hold('shell');
    expect(call('sell', { item: 'shell' })).toEqual({ ok: false, message: "There's no market counter here." });
    expect(call('buy', { item_kind: 'seed' })).toEqual({ ok: false, message: "There's no market counter here." });
  });
});

describe('buy', () => {
  it('with too few coins refuses with the need-coins message and changes nothing', () => {
    atCounter();
    rig.ctx.agent.coins = 3;
    const r = call('buy', { item_kind: 'running_shoes' });
    expect(r).toEqual({ ok: false, message: 'You need 15 coins; you have 3.' });
    expect(coins()).toBe(3);
    expect(rig.ctx.agent.inventory).toEqual([]);
    expect(trades()).toEqual([]);
  });

  it('with 20 coins buys shoes for 15, leaving 5, owned and in hand', () => {
    atCounter();
    rig.ctx.agent.coins = 20;
    const r = call('buy', { item_kind: 'running_shoes' });
    expect(r).toEqual({ ok: true, message: 'You bought running shoes for 15 coins.' });
    expect(coins()).toBe(5);
    const held = rig.ctx.agent.inventory.map((id) => rig.ctx.world.items.get(id)!);
    expect(held.map((i) => i.kind)).toEqual(['running_shoes']);
    expect(held[0].owner).toBe('agent-1');
    expect(trades()).toEqual([{ t: 0, type: 'trade', agentId: 'agent-1', side: 'buy', itemKind: 'running_shoes', coins: 15 }]);
  });

  it('accepts a display name, and puts the item at the feet when the bag is full', () => {
    atCounter();
    rig.ctx.agent.coins = 20;
    for (const kind of ['stone', 'stick', 'shell', 'axe', 'ball'] as const) hold(kind);
    expect(call('buy', { item_kind: 'Fishing Rod' }).ok).toBe(true);
    const rod = [...rig.ctx.world.items.values()].find((i) => i.kind === 'fishing_rod')!;
    expect(rod.heldBy).toBeNull();
    expect(rod.owner).toBeNull();                                  // Task 3.8 (P7): a market overflow is let go of, nobody's outside its home
    expect(coins()).toBe(12);
  });

  it('a bought torch is lit', () => {
    atCounter();
    rig.ctx.agent.coins = 5;
    expect(call('buy', { item_kind: 'torch' }).ok).toBe(true);
    const torch = [...rig.ctx.world.items.values()].find((i) => i.kind === 'torch')!;
    expect(torch.meta.litT).toBe(rig.ctx.world.t);
  });

  it("refuses what the market doesn't sell, and says what it does sell and for how much (Task 5.4B: Red tried berries, then vegetables)", () => {
    atCounter();
    rig.ctx.agent.coins = 50;
    const sells = 'It sells: running shoes (15 coins), fishing rod (8 coins), seed (2 coins), ball (5 coins), pickaxe (12 coins), '
      + 'cooked fish (6 coins), axe (10 coins), torch (3 coins).';
    expect(call('buy', { item_kind: 'shell' })).toEqual({ ok: false, message: `The market doesn't sell shell. ${sells}` });
    expect(call('buy', { item_kind: 'berries' })).toEqual({ ok: false, message: `The market doesn't sell berries. ${sells}` });
    expect(coins()).toBe(50);
  });

  it('walks to the counter first, then buys', () => {
    const { world, agent } = rig.ctx;
    agent.pos = { x: 14, y: 15.5, h: world.grid.standH(14, 15.5) };
    agent.coins = 10;
    expect(act('buy', { item_kind: 'seed' })).toContain('You bought seed for 2 coins.');
    expect(coins()).toBe(8);
  });
});

describe('coins are never created or lost', () => {
  it('a sell and a buy move exactly their price, and failures move nothing', () => {
    atCounter();
    rig.ctx.agent.coins = 4;
    hold('log');
    call('sell', { item: 'log' });
    expect(coins()).toBe(7);
    call('buy', { item_kind: 'pickaxe' });
    expect(coins()).toBe(7);
    call('buy', { item_kind: 'axe' });
    expect(coins()).toBe(7);
    call('buy', { item_kind: 'ball' });
    expect(coins()).toBe(2);
    expect(total()).toBe(2);
  });
});

describe('availability', () => {
  it('the tools exist with the market on', () => {
    const names = toolsFor(defaultRunConfig(fullWorld(1))).map((t) => t.name);
    expect(names).toContain('sell');
    expect(names).toContain('buy');
  });

  it('the tools are absent when the market is off', () => {
    const w = { ...fullWorld(1), places: { market: false, onsen: true, port: true } };
    const names = toolsFor(defaultRunConfig(w)).map((t) => t.name);
    expect(names).not.toContain('sell');
    expect(names).not.toContain('buy');
    expect(toolsFor(defaultRunConfig(classicWorld(1))).map((t) => t.name)).not.toContain('buy');
  });
});

describe('buyableKind in the singular (Task 5.5)', () => {
  it('reads a plural or a singular of what the market sells', async () => {
    const { buyableKind } = await import('./economy');
    expect(buyableKind('running shoe')).toBe('running_shoes');
    expect(buyableKind('Fishing Rods')).toBe('fishing_rod');
    expect(buyableKind('pickax')).toBeNull();
  });
});

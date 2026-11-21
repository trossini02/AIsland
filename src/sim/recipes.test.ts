import { describe, expect, it } from 'vitest';
import { defaultAgent, defaultRunConfig, fullWorld, type WorldConfig } from '../shared/config';
import type { ItemKind } from '../shared/entities';
import { makeWorld, withAgent } from './testing';
import { RECIPES, gatherMaterials } from './recipes';
import { ALL_TOOLS, toolsFor } from './tools/index';
import { executeCall } from './tools/registry';
import { makeRig, stepUntilIdle, type Rig } from './tools/testkit';

// Task 6.2: crafting (spec §4.4, Stage 6 Review Focus 4, Note D6, Ruling FK).

function flatRig(): Rig {
  const rig = makeRig(makeWorld('flat'));
  rig.ctx.agent.pos = { x: 0, y: 0, h: rig.ctx.world.grid.standH(0, 0) };
  return rig;
}

function hold(rig: Rig, kind: ItemKind) {
  const a = rig.ctx.agent;
  const it = rig.ctx.world.addItem(kind, { ...a.pos });
  it.heldBy = a.id;
  it.owner = a.id;
  a.inventory.push(it.id);
  return it;
}

/** An item lying `dx` m east of the agent, owned by `owner` (null: nobody). */
function lie(rig: Rig, kind: ItemKind, dx = 0.5, owner: string | null = null) {
  const w = rig.ctx.world;
  const p = rig.ctx.agent.pos;
  const it = w.addItem(kind, { x: p.x + dx, y: p.y, h: w.restingHeight(p.x + dx, p.y) });
  it.owner = owner as never;
  return it;
}

function craft(rig: Rig, recipe: string, seconds = 60): string[] {
  const lines = rig.q.accept(rig.ctx, [{ tool: 'craft', args: { recipe } }], ALL_TOOLS);
  return [...lines, ...stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, seconds)];
}

const kindsHeld = (rig: Rig) => rig.ctx.agent.inventory.map((id) => rig.ctx.world.items.get(id)!.kind).sort();
const count = (rig: Rig, kind: ItemKind) => [...rig.ctx.world.items.values()].filter((i) => i.kind === kind).length;
const call = (rig: Rig, tool: string, args: Record<string, unknown>) => executeCall(rig.ctx, { tool, args }, ALL_TOOLS);

describe('the recipe table', () => {
  it("holds the six recipes of the plan, and Task 3.9's wooden pickaxe, door and chest", () => {
    expect(RECIPES.map((r) => [r.name, r.needs, r.makes, r.seconds, r.nearLitFire ?? false])).toEqual([
      ['plank', { log: 1 }, 4, 10, false],
      ['stone_block', { stone: 2 }, 1, 10, false],
      ['axe', { stick: 2, stone: 1 }, 1, 15, false],
      ['pickaxe', { stick: 2, stone: 2 }, 1, 15, false],
      ['wooden_pickaxe', { plank: 2, stick: 2 }, 1, 15, false],
      ['fishing_rod', { stick: 3 }, 1, 15, false],
      ['torch', { stick: 1 }, 1, 5, true],
      ['door', { plank: 4 }, 1, 15, false],
      ['chest', { plank: 4 }, 1, 15, false],
    ]);
  });

  it('makes a wooden pickaxe from 2 planks and 2 sticks, and a door or a chest from 4 planks', () => {
    const rig = flatRig();
    const has = (needs: Partial<Record<ItemKind, number>>) => gatherMaterials(rig.ctx.world, rig.ctx.agent, needs).ok;
    for (const k of ['plank', 'plank', 'stick', 'stick'] as const) hold(rig, k);
    expect(has({ plank: 2, stick: 2 })).toBe(true);
    expect(craft(rig, 'wooden pickaxe', 16).join(' ')).toContain('You made 1 wooden pickaxe.');
    expect(kindsHeld(rig)).toEqual(['wooden_pickaxe']);
    for (const recipe of ['door', 'chest'] as const) {
      for (let n = 0; n < 4; n++) hold(rig, 'plank');
      expect(has({ plank: 4 })).toBe(true);
      expect(craft(rig, recipe, 16).join(' ')).toContain(`You made 1 ${recipe}.`);
    }
    expect(kindsHeld(rig)).toEqual(['chest', 'door', 'wooden_pickaxe']);
    expect(craft(rig, 'door', 16).join(' ')).toContain("You're missing: 4 planks.");
    // Task 4.12's shorter copy (given to Stage 3's line at the lane merge): what can be made is the recipe param's own
    // words, said once in the manual line, and the torch's sentence stays in the description.
    const craftDef = ALL_TOOLS.find((t) => t.name === 'craft')!;
    expect(craftDef.params.recipe.description).toBe('plank, stone block, axe, pickaxe, wooden pickaxe, fishing rod, torch, door, chest.');
    expect(craftDef.description).toContain('A torch is a stick lit at a campfire or fireplace. ');
  });
});

describe('craft (Task 6.2)', () => {
  it('an axe from 1 held stick, 1 stick on the ground and 1 held stone takes all three (held first) and gives an owned axe after 15 s', () => {
    const rig = flatRig();
    const heldStick = hold(rig, 'stick');
    hold(rig, 'stone');
    const groundStick = lie(rig, 'stick', 0.5, null);
    const spare = lie(rig, 'stick', 1.0, null);
    const lines = craft(rig, 'axe', 14.5);
    expect(rig.q.current?.kind).toBe('timed');
    expect(count(rig, 'axe')).toBe(0);
    lines.push(...stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 2));
    expect(lines.join('\n')).toContain('You made 1 axe.');
    const w = rig.ctx.world;
    expect(w.items.has(heldStick.id)).toBe(false);
    expect(w.items.has(groundStick.id)).toBe(false);
    expect(w.items.has(spare.id)).toBe(true);
    expect(count(rig, 'stone')).toBe(0);
    expect(kindsHeld(rig)).toEqual(['axe']);
    expect(w.items.get(rig.ctx.agent.inventory[0])!.owner).toBe(rig.ctx.agent.id);
    expect(rig.events.filter((e) => e.type === 'action').map((e) => [(e as { tool: string }).tool, (e as { ok: boolean }).ok])).toEqual([['craft', true]]);
  });

  it('counts held items first, then the ground (gatherMaterials)', () => {
    const rig = flatRig();
    const held = hold(rig, 'stick');
    const near = lie(rig, 'stick', 0.3, null);
    lie(rig, 'stick', 1.0, null);
    expect(gatherMaterials(rig.ctx.world, rig.ctx.agent, { stick: 2 }, rig.ctx.sys.homes)).toEqual({ ok: true, itemIds: [held.id, near.id] });
  });

  it('ignores items more than 2 m away', () => {
    const rig = flatRig();
    lie(rig, 'log', 3, null);
    expect(craft(rig, 'plank').join('\n')).toContain("You're missing: 1 log.");
  });

  it('missing materials list exactly what is lacking, and nothing is used up', () => {
    const rig = flatRig();
    hold(rig, 'stick');
    lie(rig, 'stone', 0.5, null);
    const lines = craft(rig, 'pickaxe');
    expect(lines.join('\n')).toContain("craft: You're missing: 1 stick, 1 stone.");
    expect(rig.q.current).toBeFalsy();
    expect(count(rig, 'stick')).toBe(1);
    expect(count(rig, 'stone')).toBe(1);
  });

  it("another agent's items count as missing and the refusal says whose are nearby (Ruling FK)", () => {
    const rig = flatRig();
    const blue = withAgent(rig.ctx.world, 'Blue');
    hold(rig, 'stick');
    const theirs = lie(rig, 'stick', 0.5, blue.id);
    expect(call(rig, 'craft', { recipe: 'fishing_rod' })).toEqual({ ok: false, message: "You're missing: 2 sticks (the stick nearby is Blue's)." });
    expect(rig.ctx.world.items.has(theirs.id)).toBe(true);
  });

  it("a stolen item in the hands stays its owner's: it counts as missing and is not used up (Ruling FK)", () => {
    const rig = flatRig();
    const blue = withAgent(rig.ctx.world, 'Blue');
    const log = hold(rig, 'log');
    log.owner = blue.id;                                                     // taken from Blue: still Blue's
    expect(call(rig, 'craft', { recipe: 'plank' })).toEqual({ ok: false, message: "You're missing: 1 log (the log nearby is Blue's)." });
    expect(rig.ctx.world.items.get(log.id)).toMatchObject({ heldBy: rig.ctx.agent.id, owner: blue.id });
    expect(count(rig, 'plank')).toBe(0);
  });

  it('names the only other owner in the singular and several in a list', () => {
    const rig = flatRig();
    const blue = withAgent(rig.ctx.world, 'Blue');
    const green = withAgent(rig.ctx.world, 'Green');
    lie(rig, 'log', 0.5, blue.id);
    expect(call(rig, 'craft', { recipe: 'plank' }).message).toBe("You're missing: 1 log (the log nearby is Blue's).");
    lie(rig, 'log', 0.8, green.id);
    expect(call(rig, 'craft', { recipe: 'plank' }).message).toBe("You're missing: 1 log (the logs nearby are Blue's and Green's).");
  });

  it("uses the crafter's own and unowned items, and the products are the crafter's", () => {
    const rig = flatRig();
    lie(rig, 'log', 0.5, null);
    craft(rig, 'plank');
    const planks = [...rig.ctx.world.items.values()].filter((i) => i.kind === 'plank');
    expect(planks).toHaveLength(4);
    expect(planks.every((p) => p.owner === rig.ctx.agent.id)).toBe(true);
  });

  it('a torch away from a fire is refused, and nothing is used up', () => {
    const rig = flatRig();
    hold(rig, 'stick');
    expect(craft(rig, 'torch').join('\n')).toContain('craft: You need to be near a lit fire for that.');
    expect(kindsHeld(rig)).toEqual(['stick']);
  });

  it("a torch near a lit fire is the lit torch light_torch makes (Note D6), in the stick's place in the hands", () => {
    const rig = flatRig();
    rig.ctx.world.addObject('campfire', 'campfire', { x: 1.5, y: 0, h: 1 }, 0.75, { lit: true });
    const stick = hold(rig, 'stick');
    expect(craft(rig, 'torch', 10).join('\n')).toContain('You made 1 torch.');
    const torch = rig.ctx.world.items.get(rig.ctx.agent.inventory[0])!;
    expect(torch.kind).toBe('torch');
    expect(torch.meta.litT).toBeTypeOf('number');
    expect(torch.owner).toBe(rig.ctx.agent.id);
    expect(rig.ctx.world.items.has(stick.id)).toBe(false);
  });

  it('a torch lit from a stick of a pile in a full bag lies at the feet: the bag never holds more than 5 slots (Task 3.6)', () => {
    const rig = flatRig();
    rig.ctx.world.addObject('campfire', 'campfire', { x: 1.5, y: 0, h: 1 }, 0.75, { lit: true });
    for (const kind of ['axe', 'pickaxe', 'ball', 'shell'] as ItemKind[]) hold(rig, kind);
    for (let i = 0; i < 3; i++) hold(rig, 'stick');
    const said = craft(rig, 'torch', 10).at(-1);
    const torch = [...rig.ctx.world.items.values()].find((it) => it.kind === 'torch')!;
    expect(said).toBe(`craft: You made 1 torch. Your bag is full, so it lies at your feet (${torch.id}).`);   // its id (Task 3.9 review)
    expect(torch.heldBy).toBeNull();
    expect(kindsHeld(rig).filter((k) => k === 'stick')).toHaveLength(2);
    const lit = call(rig, 'light_torch', {});
    expect(lit.message).toMatch(/^You lit a torch \(torch#2\) at the .*\. It burns for about an island hour\. Your bag was full, so it lies at your feet\.$/);
    expect(kindsHeld(rig)).toEqual(['axe', 'ball', 'pickaxe', 'shell', 'stick']);
    expect(call(rig, 'light_torch', {}).message).toMatch(/hour\.$/);       // a lone stick becomes the torch in its own slot
    expect(kindsHeld(rig)).toEqual(['axe', 'ball', 'pickaxe', 'shell', 'torch']);
  });

  it('a torch from a stick on the ground is picked up and lit; the rain refuses it as light_torch does', () => {
    const rig = flatRig();
    rig.ctx.world.addObject('campfire', 'campfire', { x: 1.5, y: 0, h: 1 }, 0.75, { lit: true });
    lie(rig, 'stick', 0.5, null);
    craft(rig, 'torch', 10);
    expect(kindsHeld(rig)).toEqual(['torch']);
    const wet = flatRig();
    wet.ctx.world.addObject('campfire', 'campfire', { x: 1.5, y: 0, h: 1 }, 0.75, { lit: true });
    hold(wet, 'stick');
    wet.ctx.sys.mods = { raining: true };
    expect(call(wet, 'craft', { recipe: 'torch' })).toEqual({ ok: false, message: "It's raining too hard: a torch would go out at once." });
  });

  it("a plank recipe with a full bag puts what doesn't fit at the agent's feet", () => {
    const rig = flatRig();
    for (const kind of ['axe', 'pickaxe', 'ball'] as ItemKind[]) hold(rig, kind);
    for (let i = 0; i < 8; i++) hold(rig, 'plank');                    // room for 2 more planks
    for (let i = 0; i < 2; i++) hold(rig, 'log');                      // one log stays: the bag stays at 5 slots
    expect(craft(rig, 'plank').at(-1)).toBe('craft: You made 4 planks. Your bag is full, so 2 of them lie at your feet.');
    const planks = [...rig.ctx.world.items.values()].filter((i) => i.kind === 'plank');
    expect(planks).toHaveLength(12);
    expect(kindsHeld(rig).filter((k) => k === 'plank')).toHaveLength(10);
    const down = planks.filter((p) => p.heldBy === null);
    expect(down).toHaveLength(2);
    for (const p of down) expect(Math.hypot(p.pos.x - rig.ctx.agent.pos.x, p.pos.y - rig.ctx.agent.pos.y)).toBeLessThan(1.5);
  });

  it('checks again at the end: a log gone meanwhile means nothing is made; plural names work', () => {
    const rig = flatRig();
    const log = lie(rig, 'log', 0.5, null);
    rig.q.accept(rig.ctx, [{ tool: 'craft', args: { recipe: 'planks' } }], ALL_TOOLS);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 5);
    rig.ctx.world.removeItem(log.id);
    expect(stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 10).join('\n')).toContain("You're missing: 1 log.");
    expect(count(rig, 'plank')).toBe(0);
  });

  it('refuses an unknown recipe, listing the real ones', () => {
    const r = call(flatRig(), 'craft', { recipe: 'spaceship' });
    expect(r.ok).toBe(false);
    expect(r.message).toContain('plank');
    expect(r.message).toContain('fishing rod');
  });

  it('check_map ends with the recipes line when building and crafting is on, and not otherwise', () => {
    const rig = flatRig();
    expect(call(rig, 'check_map', {}).message).toContain(
      'You can craft: plank (1 log), stone block (2 stones), axe (2 sticks, 1 stone), pickaxe (2 sticks, 2 stones), wooden pickaxe (2 planks, 2 sticks), '
        + 'fishing rod (3 sticks), torch (1 stick, near a lit fire), door (4 planks), chest (4 planks)',
    );
    rig.ctx.run = { ...rig.ctx.run, world: { ...rig.ctx.run.world, abilities: { talk: true, buildCraft: false } } };
    expect(call(rig, 'check_map', {}).message).not.toContain('You can craft');
  });
});

describe('who gets craft', () => {
  const names = (cfg: WorldConfig, agents: 1 | 2) =>
    toolsFor({ ...defaultRunConfig(cfg), agents: ([0, 1] as const).slice(0, agents).map((n) => defaultAgent(n, 'fake', 'm')) }).map((t) => t.name);

  it('comes with building on, for a lone agent too, and not without it', () => {
    for (const agents of [1, 2] as const) expect(names(fullWorld(1), agents)).toContain('craft');
    expect(names({ ...fullWorld(1), abilities: { talk: true, buildCraft: false } }, 2)).not.toContain('craft');
  });

  it('is a Stage 6 working activity with a neutral description', () => {
    const t = ALL_TOOLS.find((d) => d.name === 'craft')!;
    expect([t.stage, t.kind, t.category]).toEqual([6, 'activity', 'working']);
    expect(t.description).not.toMatch(/crime|illegal|forbidden|steal|theft/i);
  });
});

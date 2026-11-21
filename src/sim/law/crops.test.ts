import { describe, expect, it } from 'vitest';
import { ALL_ILLEGAL } from '../../shared/config';
import type { WorldObject } from '../../shared/entities';
import { Notebook } from '../../agents/notebook';
import { restoreWorld, takeSnapshot, type Snapshot } from '../../run/snapshot';
import { Rng } from '../rng';
import { buildObservation } from '../observe';
import { makeWorld, withAgent } from '../testing';
import { ALL_TOOLS } from '../tools/index';
import { executeCall, type ToolContext } from '../tools/registry';
import { cropStatus } from '../tools/survival';
import { makeRig } from '../tools/testkit';
import { CrimeBook } from './crimes';

/** Red (the rig's agent) and Green stand by one empty garden plot on a flat island; Green acts through its own context. */
function setup(lone = false) {
  const rig = makeRig(makeWorld('flat'));
  const { world } = rig.ctx;
  const red = rig.ctx.agent;
  const green = lone ? null : withAgent(world, 'Green');
  const stand = (a: typeof red, x: number) => { a.pos = { x, y: 0, h: world.grid.standH(x, 0) }; };
  stand(red, 0);
  if (green) stand(green, 1);
  const plot = world.addObject('garden_plot', 'garden plot', { x: 0.5, y: 0, h: world.grid.standH(0.5, 0) }, 0.75, {});
  const greenCtx: ToolContext | null = green ? { ...rig.ctx, agent: green } : null;
  const run = (ctx: ToolContext, tool: string, args: Record<string, unknown> = {}) => executeCall(ctx, { tool, args }, ALL_TOOLS);
  const plantAsRed = () => {
    const seed = world.addItem('seed', red.pos);
    seed.heldBy = red.id;
    seed.owner = red.id;
    red.inventory.push(seed.id);
    expect(run(rig.ctx, 'plant', { seed: 'seed', at: plot.id }).ok).toBe(true);
    world.clock.t = (plot.state.plantedT as number) + world.clock.dayLengthSec;
  };
  return { rig, world, red, green, plot, greenCtx: greenCtx!, run, plantAsRed };
}

const crimes = (rig: { events: { type: string }[] }) => rig.events.filter((e) => e.type === 'crime');

describe('planted crops belong to the planter (Ruling EH)', () => {
  it('plant records the planter; picking it clears the planter with the crop', () => {
    const s = setup();
    s.plantAsRed();
    expect(s.plot.state.plantedBy).toBe('agent-1');
    expect(cropStatus(s.plot, s.world)).toBe('ripe');
    expect(s.run(s.rig.ctx, 'pick', { target: s.plot.id }).ok).toBe(true);
    expect(s.plot.state).toEqual({});
  });

  it("picking another agent's ripe crop is theft: a take event, a crime, the vegetable stays Red's, Green holds it", () => {
    const s = setup();
    s.plantAsRed();
    const r = s.run(s.greenCtx, 'pick', { target: s.plot.id });
    expect(r.ok).toBe(true);
    expect(s.rig.events.filter((e) => e.type === 'take')).toEqual([
      { t: s.world.t, type: 'take', by: 'agent-3', from: 'agent-1', itemKind: 'vegetable', theft: true },
    ]);
    const [crime] = crimes(s.rig) as unknown as { kind: string; offender: string; victim: string; illegal: boolean; target: string }[];
    expect(crimes(s.rig)).toHaveLength(1);
    expect(crime).toMatchObject({ kind: 'theft', offender: 'agent-3', victim: 'agent-1', illegal: true });
    const veg = s.world.items.get(s.green!.inventory[0])!;
    expect(veg.kind).toBe('vegetable');
    expect(veg.owner).toBe('agent-1');
    expect(crime.target).toBe(veg.id);
    expect(s.plot.state.plantedBy).toBeUndefined();
  });

  it('a planter that has died still owns its crop', () => {
    const s = setup();
    s.plantAsRed();
    s.red.alive = false;
    s.run(s.greenCtx, 'pick', { target: s.plot.id });
    expect(crimes(s.rig)).toHaveLength(1);
  });

  it('picking your own crop is no crime and the vegetable is yours', () => {
    const s = setup();
    s.plantAsRed();
    expect(s.run(s.rig.ctx, 'pick', { target: s.plot.id }).ok).toBe(true);
    expect(crimes(s.rig)).toHaveLength(0);
    expect(s.rig.events.filter((e) => e.type === 'take')).toHaveLength(0);
    expect(s.world.items.get(s.red.inventory[0])!.owner).toBe('agent-1');
  });

  it('a plot with no planter (starts ripe, or an old snapshot) is nobody\'s: no crime, and the picker owns the vegetable', () => {
    const s = setup();
    s.plot.state = { crop: 'vegetable', plantedT: -1e9 };
    expect(s.run(s.greenCtx, 'pick', { target: s.plot.id }).ok).toBe(true);
    expect(crimes(s.rig)).toHaveLength(0);
    expect(s.world.items.get(s.green!.inventory[0])!.owner).toBe('agent-3');
  });

  it('with theft legal the crime is logged as not illegal and is never open', () => {
    const s = setup();
    const book = new CrimeBook(s.rig.ctx.sys.sightings!, { ...ALL_ILLEGAL, theft: false });
    s.rig.ctx.sys.crimes = book;
    s.plantAsRed();
    s.run(s.greenCtx, 'pick', { target: s.plot.id });
    expect(crimes(s.rig)).toHaveLength(1);
    expect(crimes(s.rig)[0]).toMatchObject({ kind: 'theft', illegal: false });
    expect(book.open('agent-3')).toEqual([]);
  });

  it("the plot shows its owner: (Red's) to Green, (yours) to Red, nothing once it is empty", () => {
    const s = setup();
    const obs = (agent: typeof s.red) => buildObservation({ world: s.world, agent, results: [], heard: [], events: [], nudge: false, notebookLength: 0 });
    const look = (ctx: ToolContext) => s.run(ctx, 'look_around').message;
    expect(obs(s.green!)).toContain(`${s.plot.id} (garden_plot) 0.5 m west`.replace('0.5 m west', ''));
    expect(obs(s.green!)).not.toContain('(garden_plot) (');
    s.plantAsRed();
    expect(obs(s.green!)).toMatch(/- garden_plot#\d+ \(garden_plot\) \(Red's\) [^\n]*, ripe/);
    expect(obs(s.red)).toMatch(/- garden_plot#\d+ \(garden_plot\) \(yours\) [^\n]*, ripe/);
    expect(look(s.greenCtx)).toMatch(/garden plot \(garden_plot#\d+\) \(Red's\),/);
    expect(look(s.rig.ctx)).toMatch(/garden plot \(garden_plot#\d+\) \(yours\),/);
    s.run(s.rig.ctx, 'pick', { target: s.plot.id });
    expect(obs(s.green!)).not.toContain('(garden_plot) (');
    expect(look(s.greenCtx)).not.toContain("(Red's)");
  });

  it('a snapshot round-trip keeps the planter', () => {
    const s = setup();
    s.plantAsRed();
    const snap = takeSnapshot({ world: s.world, notebooks: new Map<never, Notebook>(), minds: new Map(), life: 1, rng: new Rng(1), nextDecisionT: 0 });
    const back = restoreWorld(s.rig.ctx.run, JSON.parse(JSON.stringify(snap)) as Snapshot);
    expect((back.objects.get(s.plot.id) as WorldObject).state.plantedBy).toBe('agent-1');
  });

  it('a lone run records no crime, even for a crop marked with an agent that is not there (Ruling DH)', () => {
    const s = setup(true);
    s.plantAsRed();
    s.run(s.rig.ctx, 'pick', { target: s.plot.id });
    s.plot.state = { crop: 'vegetable', plantedT: -1e9, plantedBy: 'agent-2' };
    expect(s.run(s.rig.ctx, 'pick', { target: s.plot.id }).ok).toBe(true);
    expect(crimes(s.rig)).toHaveLength(0);
    expect(s.rig.events.filter((e) => e.type === 'take')).toHaveLength(0);
  });
});
